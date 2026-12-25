import type { Express, Request, Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { ENV } from "./_core/env";
import { encryptJson } from "./_core/crypto";
import { startSession } from "./_core/auth";
import { ensureRoster } from "./employees/roster-sync";
import { ROSTER } from "./employees/roster";
import { saveRosterPortrait } from "./employees/files";

/**
 * The door from LeadDash EHR (2026-10-09).
 *
 * A practice never pastes a key. LeadDash EHR turns LeadDash Employees on for
 * a practice from its agency screen, and the practice's Settings then shows
 * one button: Open LeadDash Employees. Pressing it sends the person here with
 * a short-lived pass the EHR signed with a secret the two servers share. The
 * pass carries the practice (location id, name, time zone), the EHR address,
 * the employees key the EHR minted, and who is opening (email, name, EHR
 * role). From it this app finds or makes the workspace, puts the person on
 * it, stores the key as the EHR connection, and signs them in.
 *
 * The same secret lets the EHR's agency screen read and change how the roster
 * employees look and sound in every workspace (portraits and voices).
 */

const PASS_MAX_AGE_S = 5 * 60;

export type EhrPass = {
  loc: string;
  practice: string;
  tz?: string;
  url: string;
  key: string;
  user: { email: string; name?: string; role?: string };
  /** The practice's staff who may open Projects and tasks (LeadDash EHR, Settings, Team). Sent when Project Management is opened. */
  projects?: string[];
  iat: number;
  exp: number;
};

const b64url = (buf: Buffer) => buf.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Checks an HS256 token the EHR signed with the shared secret. Returns the payload, or the reason it is refused. */
export function readPass(token: string, secret = ENV.ehrLinkSecret, now = Date.now()): { pass: EhrPass } | { error: string } {
  if (!secret) return { error: "This app has no link to LeadDash EHR yet (EHR_LINK_SECRET is not set)." };
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return { error: "That link is not a LeadDash EHR pass." };
  const [h, p, sig] = parts;
  const expected = b64url(createHmac("sha256", secret).update(`${h}.${p}`).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { error: "That link was not signed by LeadDash EHR." };
  let header: { alg?: string };
  let pass: EhrPass;
  try {
    header = JSON.parse(fromB64url(h).toString("utf8"));
    pass = JSON.parse(fromB64url(p).toString("utf8"));
  } catch {
    return { error: "That link is not a LeadDash EHR pass." };
  }
  if (header.alg !== "HS256") return { error: "That link is not a LeadDash EHR pass." };
  if (!pass.exp || pass.exp * 1000 < now) return { error: "That link has expired. Open LeadDash Employees from the EHR again." };
  if (pass.iat && pass.exp - pass.iat > PASS_MAX_AGE_S * 2) return { error: "That link is not a LeadDash EHR pass." };
  if (!pass.loc || !pass.practice || !pass.url || !pass.key || !pass.user?.email) return { error: "That link is missing what it needs. Open LeadDash Employees from the EHR again." };
  return { pass };
}

/** Signs a pass the way the EHR does. Used by tests and by a local EHR. */
export function signPass(payload: Omit<EhrPass, "iat" | "exp">, secret = ENV.ehrLinkSecret, ttlS = PASS_MAX_AGE_S) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(Buffer.from(JSON.stringify({ ...payload, iat: now, exp: now + ttlS })));
  const sig = b64url(createHmac("sha256", secret).update(`${h}.${p}`).digest());
  return `${h}.${p}.${sig}`;
}

/**
 * The EHR role, as the workspace role. Administrators own or administer. Staff an administrator let into Projects and
 * tasks (role "staff", 2026-12-24) get the chat role: Project Management and Team chat, never the AI employees.
 * Everyone else the EHR lets in is a member.
 */
export function roleFor(ehrRole: string | undefined, hasOwner: boolean): "owner" | "admin" | "member" | "chat" {
  const r = String(ehrRole || "").toLowerCase();
  if (r === "admin") return hasOwner ? "admin" : "owner";
  if (r === "staff") return "chat";
  return "member";
}

const slugOf = (name: string, loc: string) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "practice";
  return `${base}-${loc.slice(-6).toLowerCase()}`;
};

/**
 * Finds or makes the workspace for a pass, puts the person on it, and stores
 * the EHR connection. Returns the workspace and whether it was just made.
 */
export async function openFromEhr(pass: EhrPass) {
  let org = await db.getOrganizationByEhrLocation(pass.loc);
  let created = false;
  if (!org) {
    let slug = slugOf(pass.practice, pass.loc);
    if (await db.getOrganizationBySlug(slug)) slug = `${slug}-${Date.now().toString(36)}`;
    org = await db.createOrganization({ name: pass.practice, slug, plan: "growth", orgType: "healthcare", timezone: pass.tz || "America/Chicago", ehrLocationId: pass.loc });
    await ensureRoster(org.id);
    created = true;
  } else {
    if (org.orgType !== "healthcare") await db.updateOrganization(org.id, { orgType: "healthcare" });
    // The practice had Team chat only until now: the employees join, and its channels and history stay.
    if (org.chatOnly) {
      await db.updateOrganization(org.id, { chatOnly: false });
      await ensureRoster(org.id);
      org = (await db.getOrganizationById(org.id)) ?? org;
    }
  }
  const email = pass.user.email.trim().toLowerCase();
  let user = await db.getUserByEmail(email);
  if (!user) user = await db.createUser({ email, role: "user", name: pass.user.name?.trim() || null });
  else if (!user.name && pass.user.name?.trim()) user = (await db.updateUser(user.id, { name: pass.user.name.trim() })) ?? user;
  const members = await db.listMembers(org.id);
  const mine = members.find((m) => m.userId === user!.id);
  if (!mine) {
    const hasOwner = members.some((m) => m.role === "owner");
    await db.addOrganizationMember({ organizationId: org.id, userId: user.id, role: roleFor(pass.user.role, hasOwner), title: pass.user.role === "admin" ? "Administrator" : "Staff" });
  }
  const existing = await db.getConnectionByProvider(org.id, "leaddash_ehr");
  const settings = { ...(existing?.settings ? safeJson(existing.settings) : {}), url: pass.url.replace(/\/+$/, ""), practice: pass.practice, locationId: pass.loc, via: "ehr" };
  await db.upsertExternalConnection({ organizationId: org.id, provider: "leaddash_ehr", accountLabel: pass.practice, status: "connected", settings: JSON.stringify(settings), secretsEncrypted: encryptJson({ key: pass.key }) });
  if (created) {
    await db.logAction({ organizationId: org.id, actorType: "human_user", actorName: pass.user.name?.trim() || email, action: "Workspace created", details: `Opened from LeadDash EHR as ${pass.practice}, with ${ROSTER.length} employees and the EHR connected.` });
  }
  return { org, user, created };
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** The EHR's agency screen calls with the shared secret in a header. */
function fromEhrServer(req: Request) {
  const given = String(req.headers["x-leaddash-link"] || "");
  if (!ENV.ehrLinkSecret || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(ENV.ehrLinkSecret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The portrait chosen for a kind in every workspace, or null when the bundled one stands. */
export function portraitFor(kind: string) {
  return db.rosterDefaults.get(kind)?.avatarUrl ?? null;
}

/** An employee as the app shows it: a workspace's own photo first, then the portrait chosen for everyone, then nothing (the bundled file). */
export function withPortrait<T extends { kind: string; avatar: string | null }>(emp: T): T {
  if (emp.avatar) return emp;
  const chosen = portraitFor(emp.kind);
  return chosen ? { ...emp, avatar: chosen } : emp;
}

/** Every roster employee with the portrait and voice chosen for all workspaces. */
export function rosterView() {
  const defaults = new Map(db.rosterDefaults.list().map((r) => [r.kind, r]));
  return ROSTER.map((r) => {
    const kind = r.kind;
    const d = defaults.get(kind);
    return { kind, name: r.name, roleTitle: r.roleTitle, avatarUrl: d?.avatarUrl ?? null, bundledAvatar: `/avatars/${kind}.webp`, voiceId: d?.voiceId ?? null, voiceName: d?.voiceName ?? null, updatedBy: d?.updatedBy ?? null, updatedAt: d?.updatedAt ?? null };
  });
}

type MorningSend = (opts: { organizationId: number; employeeId: number; text: string; authorName: string; userId: number | null; visible?: "all" | (number | null)[] }) => Promise<unknown>;
let morningSender: MorningSend | null = null;
/** Tests stand in for the employee's reply to the morning run; the app uses the real chat engine. */
export function setMorningSenderForTests(fn: MorningSend | null) {
  morningSender = fn;
}

export function registerEhrLink(app: Express) {
  // The person arrives from the EHR's Open button.
  app.get("/from-ehr", async (req: Request, res: Response) => {
    const read = readPass(String(req.query.pass || ""));
    if ("error" in read) return res.status(400).send(page("Could not open LeadDash Employees", read.error));
    try {
      const staff = String(read.pass.user.role || "").toLowerCase() === "staff";
      // A staff pass opens Project Management and nothing else.
      if (staff && String(req.query.to || "") !== "projects") return res.status(403).send(page("Could not open LeadDash Employees", "Your sign-in opens Projects and tasks only. Open it from LeadDash EHR."));
      const { org, user, created } = await openFromEhr(read.pass);
      // Who on the practice's staff may open Project Management, as LeadDash EHR has it right now (ehrProjectsAccess.ts).
      if (Array.isArray(read.pass.projects)) (await import("./ehrProjectsAccess")).setFor(org.id, read.pass.projects);
      await db.updateUser(user.id, { lastSignedIn: new Date() });
      // Projects and tasks is shown in a frame inside LeadDash EHR: it gets a sign-in of its own, so the app's sign-in in this browser stays whoever it was.
      await startSession(user.id, req, res, { embed: String(req.query.to || "") === "projects" });
      // Projects and tasks in LeadDash EHR opens Project Management itself, as the embedded view (client/src/ld/embed.ts).
      if (String(req.query.to || "") === "projects") {
        // Never an empty screen: sample projects are loaded the first time, once (pjStarters.ts). A failure here never stops the open.
        try {
          const today = new Intl.DateTimeFormat("en-CA", { timeZone: org.timezone || "America/Chicago" }).format(new Date());
          await (await import("./work/pjStarters")).seedSamples(org.id, today);
        } catch (err) {
          console.error("[ehr-link] sample projects were not loaded:", err instanceof Error ? err.name : "error");
        }
        // tab=1: LeadDash EHR opened it in a tab of its own, which keeps the frame's separate sign-in and look.
        return res.redirect(`/projects?org=${org.id}&embed=ehr${String(req.query.tab || "") === "1" ? "&alone=1" : ""}`);
      }
      res.redirect(created ? `/welcome?org=${org.id}` : `/chats?org=${org.id}`);
    } catch (err) {
      console.error("[ehr-link] open failed:", err);
      res.status(500).send(page("Could not open LeadDash Employees", "Something went wrong setting up the workspace. Try again from LeadDash EHR, or write to info@leaddash.io."));
    }
  });

  /**
   * WHO MAY OPEN PROJECT MANAGEMENT, SENT BY LEADDASH EHR (2026-12-24)
   * A practice administrator saved the list in LeadDash EHR. Only the EHR's server can call this, with the shared
   * secret; the practice is the one it names, and a practice with no workspace yet has nothing to keep.
   */
  app.post("/api/ehr-link/projects-access", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    const body = (req.body ?? {}) as { loc?: unknown; emails?: unknown };
    const loc = String(body.loc || "").trim();
    if (!loc || !Array.isArray(body.emails)) return res.status(400).json({ ok: false, error: "Send the practice and the list." });
    try {
      const org = await db.getOrganizationByEhrLocation(loc);
      if (!org) return res.json({ ok: true, kept: 0, workspace: false });
      const kept = (await import("./ehrProjectsAccess")).setFor(org.id, body.emails);
      res.json({ ok: true, kept: kept.length, workspace: true });
    } catch (err) {
      console.error("[ehr-link] projects access failed:", err instanceof Error ? err.name : "error");
      res.status(500).json({ ok: false, error: "The list could not be kept." });
    }
  });

  /**
   * THE MORNING RUN AND THE WEEKLY BRIEF, FROM LEADDASH EHR (2026-12-24)
   * Each weekday morning LeadDash EHR's server sends the rows on a Group Partner practice's board (a kind, a count and
   * a total each) and the team prepares them, so the owner opens the Command center to batches ready to approve. On
   * Monday it asks for the week's counts for the owner's brief. Only the EHR's server can call these, with the shared
   * secret; the practice is the one it names; a practice whose employees are not on gets nothing started. No client
   * is named in what arrives or in what is answered.
   */
  const partnerTeam = async (loc: string) => {
    const org = await db.getOrganizationByEhrLocation(loc);
    if (!org || org.chatOnly) return null;
    const { PARTNER_TEAM } = await import("./ehrTeam");
    const kinds = new Set<string>(PARTNER_TEAM.map((p) => p.kind));
    const emps = (await db.listAllEmployeesByOrg(org.id)).filter((e) => kinds.has(e.kind));
    return { org, emps };
  };
  app.post("/api/ehr-link/morning", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    const body = (req.body ?? {}) as { loc?: unknown; items?: unknown };
    const loc = String(body.loc || "").trim();
    if (!loc || !Array.isArray(body.items)) return res.status(400).json({ ok: false, error: "Send the practice and its rows." });
    try {
      const t = await partnerTeam(loc);
      if (!t) return res.json({ ok: true, started: [], workspace: false });
      const d = await import("./ehrDelegate");
      const { sendChatMessage } = await import("./employees/chat");
      const started = await d.morning(t.org.id, t.emps, body.items, morningSender ?? (async (opts) => sendChatMessage(opts)));
      const lead = t.emps.find((e) => e.kind === "coo" && e.status !== "paused");
      res.json({ ok: true, started, workspace: true, lead: lead ? lead.name : null });
    } catch (err) {
      console.error("[ehr-link] morning run failed:", err instanceof Error ? err.name : "error");
      res.status(500).json({ ok: false, error: "The morning run could not start." });
    }
  });
  app.post("/api/ehr-link/brief", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    const loc = String(((req.body ?? {}) as { loc?: unknown }).loc || "").trim();
    if (!loc) return res.status(400).json({ ok: false, error: "Send the practice." });
    try {
      const t = await partnerTeam(loc);
      if (!t) return res.json({ ok: true, done: 0, waiting: 0, vaMinutes: null, lead: null, workspace: false });
      const week = (await import("./ehrDelegate")).weekOf(t.org.id);
      let vaMinutes: number | null = null;
      try {
        const v = await (await import("./ehrVa")).vaBoard({ orgId: t.org.id, name: "", practice: String(t.org.name || ""), tz: t.org.timezone || "America/Chicago" });
        vaMinutes = v.hours.usedMinutes;
      } catch { vaMinutes = null; }
      const lead = t.emps.find((e) => e.kind === "coo" && e.status !== "paused");
      res.json({ ok: true, done: week.done, waiting: week.waiting, vaMinutes, lead: lead ? lead.name : null, workspace: true });
    } catch (err) {
      console.error("[ehr-link] brief counts failed:", err instanceof Error ? err.name : "error");
      res.status(500).json({ ok: false, error: "The week could not be read." });
    }
  });

  /**
   * GROUP PARTNER TURNS THE EMPLOYEES ON (2026-11-14)
   * A Group Partner practice was told "Your LeadDash employees are not turned
   * on for this practice yet" until an administrator pressed Open LeadDash
   * Employees once. Having Group Partner is the reason to have them, so the
   * EHR's server now turns them on itself the first time the practice opens
   * Your LeadDash team: it sends the same pass the Open button makes, from
   * its own server, with the shared secret. The workspace is found or made,
   * the employees join (a Team chat only workspace keeps its channels and
   * history), the EHR connection is stored, and the Group Partner five are
   * brought onto the team. Nobody is signed in by this. Only the EHR's
   * server can call it, and the practice is the one the signed pass names.
   */
  app.post("/api/ehr-link/turn-on", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    const read = readPass(String(((req.body ?? {}) as { pass?: string }).pass || ""));
    if ("error" in read) return res.status(400).json({ ok: false, error: read.error });
    try {
      const { org, created } = await openFromEhr(read.pass);
      const { PARTNER_TEAM } = await import("./ehrTeam");
      const bench = await import("./employees/bench");
      const emps = await db.listAllEmployeesByOrg(org.id);
      let broughtOn = 0;
      for (const p of PARTNER_TEAM) {
        const emp = emps.find((e) => e.kind === p.kind);
        if (!emp || emp.status !== "paused") continue;
        // One who cannot come on today (away, or the plan's limit) is left for the practice to bring on.
        try { await bench.bringOn(org.id, emp.id, { partner: true }); broughtOn += 1; } catch (err) { console.error("[ehr-link] turn-on could not bring on %s: %s", p.kind, err instanceof Error ? err.message : err); }
      }
      await db.logAction({ organizationId: org.id, actorType: "system", actorName: "LeadDash EHR", action: "Employees turned on", details: `Group Partner, from LeadDash EHR${broughtOn ? `, ${broughtOn} brought onto the team` : ""}` });
      res.json({ ok: true, created, broughtOn });
    } catch (err) {
      console.error("[ehr-link] turn-on failed:", err);
      res.status(500).json({ ok: false, error: "The employees could not be turned on." });
    }
  });

  app.get("/api/ehr-link/roster", (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    res.json({ ok: true, roster: rosterView() });
  });

  app.get("/api/ehr-link/voices", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    try {
      const huddle = await import("./employees/huddle");
      res.json({ ok: true, voices: await huddle.listVoices() });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/ehr-link/roster/:kind", async (req, res) => {
    if (!fromEhrServer(req)) return res.status(401).json({ ok: false, error: "Not from LeadDash EHR" });
    const kind = String(req.params.kind || "");
    if (!ROSTER.some((r) => r.kind === kind)) return res.status(404).json({ ok: false, error: "No such employee" });
    const body = (req.body ?? {}) as { voiceId?: string | null; voiceName?: string | null; portrait?: string | null; clearPortrait?: boolean; by?: string };
    const patch: { avatarUrl?: string | null; voiceId?: string | null; voiceName?: string | null } = {};
    try {
      if (typeof body.portrait === "string" && body.portrait) patch.avatarUrl = (await saveRosterPortrait(kind, body.portrait)).url;
      if (body.clearPortrait) patch.avatarUrl = null;
      if ("voiceId" in body) {
        patch.voiceId = body.voiceId ? String(body.voiceId).slice(0, 120) : null;
        patch.voiceName = body.voiceId ? String(body.voiceName || "").slice(0, 120) || null : null;
      }
      db.rosterDefaults.set(kind, patch, String(body.by || "LeadDash staff").slice(0, 120));
      if ("voiceId" in body) (await import("./employees/huddle")).forgetVoices();
      res.json({ ok: true, employee: rosterView().find((r) => r.kind === kind) });
    } catch (err) {
      const msg = err instanceof TRPCError ? err.message : err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });
}

function page(title: string, text: string) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="font-family:system-ui,sans-serif;background:#f8fafb;color:#14221c;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="background:#fff;border:1px solid #e3e9e6;border-radius:12px;padding:28px 32px;max-width:460px"><h1 style="font-size:20px;margin:0 0 10px">${esc(title)}</h1><p style="margin:0;font-size:15px;line-height:1.5">${esc(text)}</p></div></body></html>`;
}
