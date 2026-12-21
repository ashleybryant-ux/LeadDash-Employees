import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { ENV } from "../_core/env";
import { sendEmail } from "../_core/email";
import * as S from "./store";
import * as db from "../db";

/**
 * Who may use Content Studio, and their sign-in (2026-12-20).
 *
 * Content Studio is for LeadDash Growth members and runs on this server only,
 * at /studio, added to the LeadDash platform menu. Nothing about it is on the
 * LeadDash EHR server.
 *
 * A member is the practice owner whose contact in LeadDash's own platform
 * sub-account carries the "growth customer" tag (LeadDash EHR puts it on when
 * a practice goes onto Growth, and takes it off when it leaves; see
 * growthPlanTags.js there). LeadDash staff in ADMIN_EMAILS may use it too.
 * The lookup uses the LeadDash sub-account's own connection
 * (PLAYBOOK_PLATFORM_TOKEN, contacts read), the same one the Full Caseload
 * Playbook uses.
 *
 * Signing in is the email and a six-digit code, sent by email. The code is
 * kept hashed in memory for ten minutes, five tries. The session is a pass
 * signed on this server (use "studio-session", 30 days) the screen keeps and
 * sends as a Bearer token, which works when the page is embedded in the
 * LeadDash platform. Whether the member is still on Growth is checked again
 * at least once an hour; a member who left is signed out.
 *
 * Each member's Content Studio is their own, keyed by their contact
 * ("ld-<contact id>"; staff "ld-staff-<hash>"): scripts, videos and
 * connections never cross from one member to another.
 *
 * In the Employees app (2026-12-21, Ashley: "just add to the employees app"):
 * Content Studio is in the Employees app's menu, and a person signed in there
 * opens it with no second sign-in. Their Content Studio is their own too,
 * keyed by their Employees user ("emp-u<id>"). They stay in for as long as
 * they are a person in the Employees app (a member of a workspace, or LeadDash
 * staff); the Growth tag is not asked of them.
 */

export const GROWTH_TAG = "growth customer";
const CODE_MINUTES = 10;
const SESSION_DAYS = 30;
const API = "https://services.leadconnectorhq.com";

export type Member = { key: string; email: string; name: string; contactId: string };

/** The signing key for Content Studio's sessions and connector tokens, made from this server's SECRETS_KEY. */
export const studioKey = (label: string) => crypto.createHash("sha256").update(`leaddash-studio-${label}:${ENV.secretsKey}`).digest("hex");

const low = (s: unknown) => String(s || "").trim().toLowerCase();
const staffKey = (email: string) => `ld-staff-${crypto.createHash("sha256").update(low(email)).digest("hex").slice(0, 16)}`;

/** The member for this email, or null. Throws when the LeadDash platform could not be asked. */
export async function lookupMember(email: string, fetcher: typeof fetch = fetch): Promise<Member | null> {
  const e = low(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  if (ENV.adminEmails.map(low).includes(e)) return { key: staffKey(e), email: e, name: "LeadDash", contactId: "" };
  if (!ENV.playbookPlatformToken) throw new Error("PLAYBOOK_PLATFORM_TOKEN is not set");
  const r = await fetcher(`${API}/contacts/search/duplicate?locationId=${encodeURIComponent(ENV.playbookLocationId)}&email=${encodeURIComponent(e)}`, {
    headers: { authorization: `Bearer ${ENV.playbookPlatformToken}`, version: "2021-07-28", accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`LeadDash platform answered ${r.status}`);
  const d: any = await r.json().catch(() => ({}));
  const c = d && (d.contact || (Array.isArray(d.contacts) ? d.contacts[0] : null));
  if (!c || !c.id || low(c.email) !== e) return null;
  const tags: string[] = Array.isArray(c.tags) ? c.tags.map(low) : [];
  if (!tags.includes(GROWTH_TAG)) return null;
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || String(c.contactName || c.companyName || e);
  return { key: `ld-${c.id}`, email: e, name: name.slice(0, 120), contactId: String(c.id) };
}

/* ---------------- people in the Employees app ---------------- */
const EMP = /^emp-u(\d+)$/;
export const isEmployeeKey = (key: unknown) => EMP.test(String(key || ""));
/** The Content Studio member for a person in the Employees app, or null when they are no longer one. */
export async function employeeMember(userId: number): Promise<Member | null> {
  const u = await db.getUserById(Number(userId));
  if (!u || !u.email) return null;
  if (u.role !== "admin" && (await db.countMembershipsForUser(u.id)) === 0) return null;
  return { key: `emp-u${u.id}`, email: low(u.email), name: String(u.name || u.email).slice(0, 120), contactId: "" };
}
/** The member as they stand now: a person in the Employees app by their user, anyone else by the Growth tag. */
export async function memberNow(key: string, email: string, lookup: typeof lookupMember = lookupMember): Promise<Member | null> {
  const m = EMP.exec(String(key || ""));
  return m ? employeeMember(Number(m[1])) : lookup(email);
}

/* ---------------- codes ---------------- */
const codes = new Map<string, { hash: string; at: number; tries: number; member: Member }>();
const hash = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const hits = new Map<string, { n: number; at: number }>();
export function tooMany(key: string, max: number) {
  const now = Date.now();
  const h = hits.get(key) || { n: 0, at: now };
  if (now - h.at > 15 * 60_000) { h.n = 0; h.at = now; }
  h.n += 1;
  hits.set(key, h);
  if (hits.size > 20_000) hits.clear();
  return h.n > max;
}

/** Sends a code when the email belongs to a member. The answer is the same either way, so the page never says who is a customer. */
export async function sendCode(email: string, deps: { lookup?: typeof lookupMember; mail?: typeof sendEmail } = {}) {
  const member = await (deps.lookup || lookupMember)(email);
  if (!member) return;
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  codes.set(member.email, { hash: hash(`${member.email}:${code}`), at: Date.now(), tries: 0, member });
  await (deps.mail || sendEmail)(member.email, `Your Content Studio code: ${code}`, `Your LeadDash Content Studio sign-in code is ${code}.\n\nIt works for ${CODE_MINUTES} minutes. If you did not ask for it, you can ignore this email.\n\nLeadDash`);
}

/** The session for a right code, or null. */
export function verifyCode(email: string, code: string): string | null {
  const e = low(email);
  const c = codes.get(e);
  if (!c) return null;
  if (Date.now() - c.at > CODE_MINUTES * 60_000 || c.tries >= 5) { codes.delete(e); return null; }
  c.tries += 1;
  const a = Buffer.from(c.hash);
  const b = Buffer.from(hash(`${e}:${String(code || "").trim()}`));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  codes.delete(e);
  return sessionFor(c.member);
}

export function sessionFor(m: Member) {
  const now = Math.floor(Date.now() / 1000);
  return S.signPass({ use: "studio-session", key: m.key, email: m.email, name: m.name, contactId: m.contactId, iat: now, exp: now + SESSION_DAYS * 86400 }, studioKey("session"));
}
export function readSession(token: string): Member | null {
  if (!ENV.secretsKey) return null;
  const t = S.readPass<Member>(token, "studio-session", studioKey("session"));
  return t && t.key && t.email ? { key: t.key, email: t.email, name: t.name, contactId: t.contactId } : null;
}

/* ---------------- still a member? ---------------- */
const checked = new Map<string, { at: number; ok: boolean }>();
/** Still on Growth, asked at most once an hour. If the platform cannot be asked, the last answer stands (a member is not locked out by an outage). */
export async function stillMember(m: Member, lookup: typeof lookupMember = lookupMember) {
  const at = isEmployeeKey(m.key) ? m.key : m.email;
  const had = checked.get(at);
  if (had && Date.now() - had.at < 3600_000) return had.ok;
  try {
    const now = await memberNow(m.key, m.email, lookup);
    const ok = !!now && now.key === m.key;
    checked.set(at, { at: Date.now(), ok });
    return ok;
  } catch {
    return had ? had.ok : true;
  }
}
export const forgetChecks = () => checked.clear();

export type StudioRequest = Request & { member?: Member };
/** For /studio/api routes: the signed-in member, still on Growth. */
export function requireMember(lookup?: typeof lookupMember) {
  return async (req: StudioRequest, res: Response, next: NextFunction) => {
    const h = String(req.headers.authorization || "");
    const m = h.startsWith("Bearer ") ? readSession(h.slice(7)) : null;
    if (!m) return res.status(401).json({ success: false, error: "Sign in to Content Studio.", code: "SIGN_IN" });
    if (!(await stillMember(m, lookup))) return res.status(403).json({ success: false, error: isEmployeeKey(m.key) ? "This sign-in to the Employees app has ended. Sign in there again." : "Content Studio is part of the LeadDash Growth plan, and this account does not have it right now.", code: "NOT_GROWTH" });
    req.member = m;
    next();
  };
}
