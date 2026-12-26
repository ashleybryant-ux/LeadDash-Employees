import type { Express, Request, Response } from "express";
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { readChatToken, seat, type ChatToken } from "./ehrChat";
import { rosterEntry } from "./employees/roster";
import type { EmployeeKind } from "../drizzle/schema";

/**
 * The Group Partner team in LeadDash EHR (2026-11-11).
 *
 * A Group Partner practice talks to its LeadDash employees from inside
 * LeadDash EHR ("Your LeadDash team"), with no second sign-in. The screen is
 * drawn in the EHR; the employees, their chats and their work stay here. The
 * EHR's server asks for one person with the same short-lived signed token
 * Team chat uses (ehrChat.ts): it names the practice and the person, and the
 * workspace is always the one that practice is linked to. Nothing in a
 * request body can choose another workspace or another person.
 *
 * WHO
 * Only someone who administers the practice in the EHR (the token says so).
 * Whether they read every message in an employee's chat or only their own
 * follows their seat here: owners and admins of the workspace read all of
 * it, as they do in this app; anyone else reads their own conversation.
 *
 * WHICH EMPLOYEES
 * The ten a Group Partner practice gets (the owner, 2026-12-24): Simone the
 * COO, Devon the CFO, Harper, Tanya, Avery, Malik, Camille, Quinn, Naomi the
 * Practice Growth Manager and Nora the Project Manager. No other employee in the
 * workspace can be listed, read or messaged through this door.
 *
 * WHERE THE EMPLOYEES ARE OFF
 * A workspace made for Team chat alone has no employees. Every call here
 * answers that the team is not turned on, and nothing is created.
 *
 * A SEND DOES NOT WAIT FOR A LONG JOB
 * An employee can take a minute over several steps. The send answers within
 * a few seconds either way; the EHR reads the chat again until the reply is
 * there. The work goes on here whether or not anyone is still asking.
 */

/** The Group Partner team, in the order the practice sees them (ten since 2026-12-24, the coordinator first). */
export const PARTNER_TEAM: { kind: EmployeeKind; area: string; does: string }[] = [
  { kind: "coo", area: "Operations", does: "Runs the weekly rhythm: agendas, action items, goals and the scorecard, and keeps the rest of the team moving." },
  { kind: "cfo", area: "Finance", does: "Reads the practice's money: collected against the goal, what is owed, payer mix, and what a hire or fewer no shows would be worth." },
  { kind: "billing", area: "Billing and collections", does: "Claims, rejections, balances and cards on file. Keeps money coming in and tells you what is stuck." },
  { kind: "receptionist", area: "Phone", does: "Answers the practice line as an automated assistant, checks who is calling in LeadDash EHR, and books from your booking page." },
  { kind: "inbox", area: "Front office", does: "Fills open slots from the waitlist, chases unconfirmed sessions and finds clients who have gone quiet." },
  { kind: "leads", area: "Intake", does: "Answers new client inquiries within minutes, books the first session and gets the paperwork out." },
  { kind: "compliance", area: "Compliance", does: "Licenses, unsigned notes, consents and supervision. Keeps the practice audit-ready without a binder." },
  { kind: "hiring", area: "People", does: "Posts the job, screens and checks licenses, onboards each clinician, offboards right." },
  { kind: "growth", area: "Growth", does: "Reads where new clients come from, open hours and who stops coming, and turns them into three moves a month." },
  { kind: "projects", area: "Projects", does: "Plans each project back from its date with one owner per task, checks the work and chases what slips." },
];
const KINDS = new Set<string>(PARTNER_TEAM.map((p) => p.kind));
const NOT_ON = "Your LeadDash employees are not turned on for this practice yet.";
const WAIT_MS = 6_000;

type SendFn = (opts: { organizationId: number; employeeId: number; text: string; authorName: string; userId: number | null; visible?: "all" | (number | null)[]; readFirst?: string }) => Promise<unknown>;
let sender: SendFn | null = null;
/** Tests stand in for the employee's reply; the app uses the real chat engine. */
export function setSenderForTests(fn: SendFn | null) {
  sender = fn;
}

const int = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new TRPCError({ code: "BAD_REQUEST", message: "That request is missing a number it needs." });
  return n;
};

/** Titles of the cards under a message (a report, a draft), so the EHR can say one is there without drawing it. */
function cardTitles(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const cards = JSON.parse(raw) as { type?: string; title?: string }[];
    return (Array.isArray(cards) ? cards : []).filter((c) => c && c.type !== "choices" && typeof c.title === "string" && c.title.trim()).map((c) => String(c.title).trim().slice(0, 160)).slice(0, 6);
  } catch {
    return [];
  }
}

/** The buttons under an employee's message (a question with fixed answers), so the EHR can offer them. */
function choicesOf(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const cards = JSON.parse(raw) as { type?: string; options?: unknown }[];
    const c = (Array.isArray(cards) ? cards : []).find((x) => x && x.type === "choices" && Array.isArray(x.options));
    return c ? (c.options as unknown[]).map((o) => String(o).trim().slice(0, 60)).filter(Boolean).slice(0, 4) : [];
  } catch {
    return [];
  }
}

export async function teamCall(t: ChatToken, name: string, raw: unknown) {
  if (String(t.user.role || "").toLowerCase() !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Your LeadDash team is for practice administrators." });
  // Looked up before anyone is seated: a practice with no workspace gets nothing made for it here.
  const linked = await db.getOrganizationByEhrLocation(t.loc);
  if (!linked || linked.chatOnly) throw new TRPCError({ code: "PRECONDITION_FAILED", message: NOT_ON });
  const { org, user, me } = await seat(t);
  const o = org.id;
  const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seatHere = (await db.listMembers(o)).find((m) => m.userId === user.id);
  const visible: "all" | (number | null)[] = seatHere && (seatHere.role === "owner" || seatHere.role === "admin") ? "all" : [user.id];

  /** One of the five, in this workspace; anything else is not found. */
  const employee = async (id: number) => {
    const emp = await db.getEmployeeForOrg(id, o);
    if (!emp || !KINDS.has(emp.kind)) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not on your LeadDash team." });
    return emp;
  };

  if (name === "team") {
    const bench = await import("./employees/bench");
    /* Group Partner means the five are on the team (the owner's rule, 2026-11-14):
     * one still on the bench, and not away, is brought on here, so nobody
     * is shown "not on your team yet" with nothing to press. */
    for (const e of await db.listAllEmployeesByOrg(o)) {
      if (!KINDS.has(e.kind) || e.status !== "paused") continue;
      try { await bench.bringOn(o, e.id, { partner: true }); await db.logAction({ organizationId: o, actorType: "system", actorName: e.name, action: "Employee brought onto the team", details: `${e.name}, with Group Partner` }); }
      catch (err) { /* away (vacation, or not rehirable yet): shown as away */ }
    }
    const v = await bench.benchView(o, { partner: true });
    const summaries = await db.chatSummaries(o, user.id, visible).catch(() => [] as { employeeId: number; unread?: number; content?: string; role?: string; createdAt?: Date }[]);
    return {
      practice: org.name,
      team: PARTNER_TEAM.map((p) => {
        const e = v.employees.find((x) => x.kind === p.kind);
        if (!e) return null;
        const s = (summaries as { employeeId: number; unread?: number; content?: string; role?: string; createdAt?: Date }[]).find((x) => x.employeeId === e.id);
        return {
          id: e.id,
          kind: e.kind,
          name: e.name,
          area: p.area,
          does: p.does,
          // What the employee does, from the roster: the same lines the Employees app shows on their page.
          supports: (rosterEntry(e.kind as Exclude<EmployeeKind, "custom">)?.capabilities ?? []).slice(0, 5),
          // A path on this server: the EHR's server puts this server's address in front of it.
          avatar: e.avatar || `/avatars/${e.kind}.webp`,
          onTeam: e.onTeam,
          canBringOn: e.canBringOn,
          away: e.away ? { kind: e.away.kind, canReturn: e.away.canReturn } : null,
          unread: Number(s?.unread) || 0,
          // The newest line this person may read in that chat, for the list on the Chat screen.
          last: s && s.createdAt && !((db.chatClearedAt(o, e.id, user.id)?.getTime() ?? -1) >= new Date(s.createdAt).getTime()) ? { text: String(s.content || "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim().slice(0, 120), at: s.createdAt, mine: s.role === "user" } : null,
        };
      }).filter(Boolean),
    };
  }

  if (name === "messages") {
    const emp = await employee(int(i.employeeId));
    const rows = await db.listChatMessages(o, emp.id, 120, visible, db.chatClearedAt(o, emp.id, user.id));
    await db.markChatRead(o, emp.id, user.id);
    const { workingOn } = await import("./employees/chat");
    const w = await workingOn(o, emp).catch(() => ({ busy: false, what: "" }));
    const nudges = await import("./nudges");
    const lastId = rows.length ? rows[rows.length - 1].id : 0;
    return {
      employee: { id: emp.id, name: emp.name },
      working: w,
      messages: rows.map((m) => ({ id: m.id, from: m.role === "user" ? "person" : m.role === "employee" ? "employee" : "note", author: m.authorName, mine: m.role === "user" && m.userId === user.id, text: m.content, cards: cardTitles(m.cards), at: m.createdAt,
        // Only the newest message keeps its buttons: an answered question does not ask again.
        choices: m.role === "employee" && m.id === lastId ? choicesOf(m.cards) : [],
        // Under "Sent to ...": whether each person has read it, said it is completed, and what the check found.
        standing: m.role === "employee" ? nudges.standing(o, emp.id, m.createdAt, m.content) : [],
      })),
    };
  }

  /* Clear chat: this person starts over with this employee. Hidden for them and left out of what the employee is given; nothing is deleted. */
  if (name === "clearChat") {
    const emp = await employee(int(i.employeeId));
    await db.clearChatFor(o, emp.id, user.id);
    // An email or invitation laid out before the clear is not sent by a later "send it".
    (await import("./employees/inbox")).forgetLaid(o, user.id);
    (await import("./employees/partnerCalendar")).forgetLaid(o, user.id);
    return { cleared: true };
  }

  /* Reminders the employees have sent the team: who each went to and where it stands. No client is ever named in one. */
  if (name === "nudges") {
    const nudges = await import("./nudges");
    const names = new Map<number, string>();
    for (const e of await db.listAllEmployeesByOrg(o)) if (KINDS.has(e.kind)) names.set(e.id, e.name);
    return { reminders: nudges.board(o).filter((n) => names.has(n.employeeId)).map((n) => ({ ...n, from: names.get(n.employeeId) })) };
  }

  if (name === "send") {
    const emp = await employee(int(i.employeeId));
    const text = String(i.text ?? "").trim().slice(0, 8000);
    if (!text) throw new TRPCError({ code: "BAD_REQUEST", message: "Type a message." });
    if (emp.status === "paused") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${emp.name} is not on your team yet. Bring them on first.` });
    const send: SendFn = sender ?? (async (opts) => (await import("./employees/chat")).sendChatMessage(opts));
    const job = send({ organizationId: o, employeeId: emp.id, text, authorName: me.name, userId: user.id, visible });
    let failed = "";
    const done = await Promise.race([
      job.then(() => true, (err) => { failed = err instanceof TRPCError ? err.message : "That message did not go through. Try again."; if (!(err instanceof TRPCError)) console.error("[ehr-team] send failed:", err instanceof Error ? err.message : err); return true; }),
      new Promise<boolean>((r) => setTimeout(() => r(false), WAIT_MS)),
    ]);
    if (failed) throw new TRPCError({ code: "BAD_REQUEST", message: failed });
    return { answered: done };
  }

  /* Work handed to the practice's Certified VA, kept as tasks in LeadDash's own workspace (ehrVa.ts). */
  if (name === "vaWork" || name === "vaDelegate" || name === "vaTakeBack") {
    const v = await import("./ehrVa");
    const who = { orgId: o, name: me.name, practice: String(org.name || t.practice || ""), tz: t.tz };
    if (name === "vaDelegate") await v.vaDelegate(who, i);
    else if (name === "vaTakeBack") await v.vaTakeBack(who, i.id);
    return v.vaBoard(who);
  }
  /* Hiring in People operations (2026-12-25, ehrHiring.ts): listings, the careers page and applicants, all kept and run here. */
  if (name.startsWith("hiring")) {
    const h = await import("./ehrHiring");
    const call = (h.HIRING_CALLS as Record<string, (orgId: number, input: Record<string, unknown>) => Promise<unknown>>)[name];
    if (!Object.prototype.hasOwnProperty.call(h.HIRING_CALLS, name) || !call) throw new TRPCError({ code: "NOT_FOUND", message: "Not found." });
    return call(o, i);
  }

  /* Work handed to an employee from the Command center, and where each piece stands (ehrDelegate.ts). */
  if (name === "delegations" || name === "delegate" || name === "markDone" || name === "sendBack" || name === "takeBack") {
    const d = await import("./ehrDelegate");
    const emps = (await db.listAllEmployeesByOrg(o)).filter((e) => KINDS.has(e.kind));
    const who = { orgId: o, userId: user.id, name: me.name, visible };
    const send: SendFn = sender ?? (async (opts) => (await import("./employees/chat")).sendChatMessage(opts));
    if (name === "delegate") await d.delegate(who, emps, i, send);
    else if (name === "markDone") await d.markDone(who, i.id);
    else if (name === "sendBack") await d.sendBack(who, emps, i.id, send);
    else if (name === "takeBack") await d.takeBack(who, i.id);
    const { workingOn } = await import("./employees/chat");
    return d.board(o, emps, async (emp) => (await workingOn(o, emp)).busy);
  }

  if (name === "bringOn") {
    const emp = await employee(int(i.employeeId));
    const bench = await import("./employees/bench");
    await bench.bringOn(o, emp.id, { partner: true });
    await db.logAction({ organizationId: o, actorType: "human_user", actorName: me.name, action: "Employee brought onto the team", details: `${emp.name}, from LeadDash EHR` });
    return { ok: true };
  }

  /* Avery's Inbox, Calendar and Rules tabs: the administrator's own Google mailbox and calendar (ehrDesk.ts). */
  const { DESK_CALLS, deskCall } = await import("./ehrDesk");
  if (DESK_CALLS.has(name)) return deskCall({ orgId: o, user, name: me.name, tz: t.tz || org.timezone || "America/Chicago" }, name, i);

  throw new TRPCError({ code: "NOT_FOUND", message: "Your LeadDash team does not have that." });
}

const STATUS: Record<string, number> = { BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, PRECONDITION_FAILED: 412, TOO_MANY_REQUESTS: 429 };

export function registerEhrTeam(app: Express) {
  // The EHR's server calls for one person. The token rides in a header, never in the address.
  app.post("/api/ehr-team/:name", async (req: Request, res: Response) => {
    const read = readChatToken(String(req.headers["x-ehr-chat"] || ""));
    if ("error" in read) return res.status(401).json({ ok: false, error: read.error });
    try {
      const result = await teamCall(read.token, String(req.params.name || ""), req.body);
      res.json({ ok: true, result: result ?? null });
    } catch (err) {
      if (err instanceof TRPCError) return res.status(STATUS[err.code] ?? 400).json({ ok: false, error: err.message, code: err.code });
      console.error("[ehr-team] call failed:", err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, error: "Your LeadDash team could not do that. Try again." });
    }
  });
}
