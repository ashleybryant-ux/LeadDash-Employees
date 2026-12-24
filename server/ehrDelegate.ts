import { TRPCError } from "@trpc/server";
import * as db from "./db";
import type { AIEmployee, EmployeeKind } from "../drizzle/schema";

/**
 * WORK HANDED TO AN EMPLOYEE FROM THE COMMAND CENTER (2026-12-24)
 *
 * In LeadDash EHR a Group Partner practice sees what needs attention:
 * denied claims, sessions with no claim started, sessions that cannot be
 * billed yet, balances past 60 days. An administrator presses Delegate on
 * one of them and the employee whose job it is gets the work here, in her
 * own chat, the same way a typed message would reach her. LeadDash EHR is
 * then told where that piece of work stands:
 *
 *   in progress   she is working on it
 *   ready         she has answered; a person has not looked yet
 *   done          a person at the practice said it is done
 *   sent back     (shown as in progress) a person asked her to do it again
 *   taken back    the practice took it back
 *   not finished  she could not answer (an error, or the server restarted)
 *
 * NOTHING IS MARKED DONE ON ITS OWN. An employee answering is "ready",
 * never "done": only a person at the practice makes it done.
 *
 * WHAT AN EMPLOYEE CAN DO. She reads LeadDash EHR. She does not send,
 * change or resubmit anything there, and what she is asked says so.
 *
 * WHAT CROSSES. LeadDash EHR's server sends which kind of work, how many
 * and a total. No client is named in a request, in what is kept here, in a
 * log line or in what is answered. Her reply (which may name clients, since
 * she reads the practice's own records) stays in her chat, where the
 * practice's administrators already read it.
 *
 * WHICH KINDS, AND WHO. Fixed here. A request cannot name another kind,
 * another employee, or words of its own.
 */

export type DelegateKind = "denied" | "unstarted" | "blocked" | "balances";
export type DelegateState = "in_progress" | "ready" | "done" | "taken_back" | "failed";

type Def = { employee: EmployeeKind; one: string; many: string; money: boolean; ask: (n: string) => string };
const NO_CHANGES = "Do not send, change or resubmit anything in LeadDash EHR. This is for my review.";
export const KINDS: Record<DelegateKind, Def> = {
  denied: {
    employee: "billing", one: "denied claim", many: "denied claims", money: true,
    ask: (n) => `From the Command center: ${n} waiting. Read them in LeadDash EHR, group them by the reason each was denied or rejected, and tell me what to correct on each one and in what order. ${NO_CHANGES}`,
  },
  unstarted: {
    employee: "billing", one: "session with no claim started", many: "sessions with no claim started", money: true,
    ask: (n) => `From the Command center: ${n}. Read them in LeadDash EHR and tell me which are ready to bill as they stand and what each of the others is missing. ${NO_CHANGES}`,
  },
  blocked: {
    employee: "billing", one: "session that cannot be billed yet", many: "sessions that cannot be billed yet", money: true,
    ask: (n) => `From the Command center: ${n}. Read them in LeadDash EHR and list what is missing on each one (a diagnosis, an insurance card, a signed note) and who at the practice can fix it. ${NO_CHANGES}`,
  },
  balances: {
    employee: "billing", one: "balance past 60 days", many: "balances past 60 days", money: true,
    ask: (n) => `From the Command center: ${n}. Read them in LeadDash EHR, put them in order from the most owed, and draft what to say to each client. ${NO_CHANGES} Send nothing to a client.`,
  },
};
const LEAD_ASK = "I am leaving this one to you: say who on the team should take it and why, then get it prepared.";
const SEND_BACK = "Sent back from the Command center: check this again and prepare it once more. Do not send, change or resubmit anything.";
const KEY = "ehr-delegations";
const KEEP = 80;
/** In progress with no answer after this long, and she is not working: it did not finish. */
const STALE_MS = 20 * 60_000;
const SHOW_DAYS = 14;

export type Delegation = {
  id: number;
  kind: DelegateKind;
  title: string;
  employeeId: number;
  employeeName: string;
  by: string;
  at: string;
  state: DelegateState;
  readyAt?: string;
  doneAt?: string;
  doneBy?: string;
  sentBack?: number;
};

function readAll(orgId: number): Delegation[] {
  try {
    const v = JSON.parse(db.work.setting(orgId, KEY) || "[]");
    return Array.isArray(v) ? (v as Delegation[]).filter((d) => d && typeof d.id === "number" && typeof d.kind === "string") : [];
  } catch {
    return [];
  }
}
function writeAll(orgId: number, rows: Delegation[]) {
  const open = rows.filter((d) => d.state === "in_progress" || d.state === "ready" || d.state === "failed");
  const closed = rows.filter((d) => !open.includes(d)).slice(-(KEEP - Math.min(open.length, KEEP)));
  db.work.setSetting(orgId, KEY, JSON.stringify([...closed, ...open].sort((a, b) => a.id - b.id)));
}
/** One change to one row, read fresh so two answers arriving together do not undo each other. */
function patch(orgId: number, id: number, fn: (d: Delegation) => void) {
  const rows = readAll(orgId);
  const d = rows.find((x) => x.id === id);
  if (!d) return null;
  fn(d);
  writeAll(orgId, rows);
  return d;
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export function titleOf(kind: DelegateKind, count: number, cents: number) {
  const k = KINDS[kind];
  return `${count} ${count === 1 ? k.one : k.many}${k.money && cents > 0 ? `, ${dollars(cents)}` : ""}`;
}

type SendFn = (opts: { organizationId: number; employeeId: number; text: string; authorName: string; userId: number | null; visible?: "all" | (number | null)[] }) => Promise<unknown>;
type Who = { orgId: number; userId: number; name: string; visible: "all" | (number | null)[] };

/** Her answer arriving (or not) moves the row; a row taken back meanwhile stays taken back. */
function follow(orgId: number, id: number, job: Promise<unknown>) {
  void job.then(
    () => patch(orgId, id, (d) => { if (d.state === "in_progress") { d.state = "ready"; d.readyAt = new Date().toISOString(); } }),
    (err) => {
      console.error("[ehr-delegate] the employee did not finish:", err instanceof TRPCError ? err.code : err instanceof Error ? err.name : "error");
      patch(orgId, id, (d) => { if (d.state === "in_progress") d.state = "failed"; });
    },
  );
}

export async function delegate(who: Who, emps: AIEmployee[], raw: Record<string, unknown>, send: SendFn) {
  const kind = String(raw.kind || "") as DelegateKind;
  const def = KINDS[kind];
  if (!def) throw new TRPCError({ code: "BAD_REQUEST", message: "That kind of work cannot be delegated from here." });
  const count = Number(raw.count);
  const cents = Number(raw.cents ?? 0);
  if (!Number.isInteger(count) || count < 1 || count > 5000 || !Number.isInteger(cents) || cents < 0 || cents > 5_000_000_00) throw new TRPCError({ code: "BAD_REQUEST", message: "There is nothing there to delegate right now." });
  /* "Let the Chief Operating Officer decide" (2026-12-24): the same work goes to the coordinator, who says who on
   * the team should take it and gets it prepared. Only that one word is read from the request; it names no one. */
  const toLead = raw.to === "lead";
  const emp = emps.find((e) => e.kind === (toLead ? "coo" : def.employee));
  if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: toLead ? "Your Chief Operating Officer is not on your LeadDash team." : "That employee is not on your LeadDash team." });
  if (emp.status === "paused") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${emp.name} is not on your team yet. Bring them on first.` });
  const rows = readAll(who.orgId);
  const already = rows.find((d) => d.kind === kind && (d.state === "in_progress" || d.state === "ready"));
  if (already) throw new TRPCError({ code: "CONFLICT", message: `${already.employeeName} already has this.` });
  const title = titleOf(kind, count, cents);
  const row: Delegation = { id: rows.reduce((m, d) => Math.max(m, d.id), 0) + 1, kind, title, employeeId: emp.id, employeeName: emp.name, by: who.name, at: new Date().toISOString(), state: "in_progress" };
  writeAll(who.orgId, [...rows, row]);
  await db.logAction({ organizationId: who.orgId, actorType: "human_user", actorName: who.name, action: "Work delegated from LeadDash EHR", details: `${def.many}, to ${emp.name}` });
  follow(who.orgId, row.id, send({ organizationId: who.orgId, employeeId: emp.id, text: toLead ? `${LEAD_ASK} ${def.ask(title)}` : def.ask(title), authorName: who.name, userId: who.userId, visible: who.visible }));
  return view(row);
}

const mine = (orgId: number, id: unknown) => {
  const n = Number(id);
  const d = Number.isInteger(n) ? readAll(orgId).find((x) => x.id === n) : undefined;
  if (!d) throw new TRPCError({ code: "NOT_FOUND", message: "That piece of work is not here." });
  return d;
};

export async function markDone(who: Who, id: unknown) {
  const d = mine(who.orgId, id);
  if (d.state !== "ready") throw new TRPCError({ code: "CONFLICT", message: "Only work that is ready for you can be marked done." });
  const out = patch(who.orgId, d.id, (x) => { x.state = "done"; x.doneAt = new Date().toISOString(); x.doneBy = who.name; })!;
  await db.logAction({ organizationId: who.orgId, actorType: "human_user", actorName: who.name, action: "Delegated work marked done", details: KINDS[d.kind].many });
  return view(out);
}

export async function sendBack(who: Who, emps: AIEmployee[], id: unknown, send: SendFn) {
  const d = mine(who.orgId, id);
  if (d.state !== "ready" && d.state !== "failed") throw new TRPCError({ code: "CONFLICT", message: "Only work that is ready for you, or that did not finish, can be sent back." });
  const emp = emps.find((e) => e.id === d.employeeId);
  if (!emp || emp.status === "paused") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${d.employeeName} is not on your team right now.` });
  const out = patch(who.orgId, d.id, (x) => { x.state = "in_progress"; x.readyAt = undefined; x.sentBack = (x.sentBack || 0) + 1; })!;
  await db.logAction({ organizationId: who.orgId, actorType: "human_user", actorName: who.name, action: "Delegated work sent back", details: KINDS[d.kind].many });
  follow(who.orgId, d.id, send({ organizationId: who.orgId, employeeId: emp.id, text: `${SEND_BACK} (${d.title}.)`, authorName: who.name, userId: who.userId, visible: who.visible }));
  return view(out);
}

export async function takeBack(who: Who, id: unknown) {
  const d = mine(who.orgId, id);
  if (d.state === "done" || d.state === "taken_back") throw new TRPCError({ code: "CONFLICT", message: "That piece of work is already closed." });
  const out = patch(who.orgId, d.id, (x) => { x.state = "taken_back"; x.doneAt = new Date().toISOString(); x.doneBy = who.name; })!;
  await db.logAction({ organizationId: who.orgId, actorType: "human_user", actorName: who.name, action: "Delegated work taken back", details: KINDS[d.kind].many });
  return view(out);
}

const view = (d: Delegation) => ({ id: d.id, kind: d.kind, title: d.title, employeeId: d.employeeId, employeeName: d.employeeName, by: d.by, at: d.at, state: d.state, readyAt: d.readyAt ?? null, doneAt: d.doneAt ?? null, doneBy: d.doneBy ?? null, sentBack: d.sentBack || 0 });

/** Where each piece of delegated work stands, with the work hours the practice has used this month. */
export async function board(orgId: number, emps: AIEmployee[], busy: (emp: AIEmployee) => Promise<boolean>) {
  const rows = readAll(orgId);
  // Work left in progress by a restart or a lost answer is said plainly, not left looking busy.
  for (const d of rows.filter((x) => x.state === "in_progress" && Date.now() - Date.parse(x.at) > STALE_MS)) {
    const emp = emps.find((e) => e.id === d.employeeId);
    if (emp && (await busy(emp).catch(() => false))) continue;
    patch(orgId, d.id, (x) => { if (x.state === "in_progress") x.state = "failed"; });
  }
  const since = Date.now() - SHOW_DAYS * 86_400_000;
  const fresh = readAll(orgId).filter((d) => d.state === "in_progress" || d.state === "ready" || d.state === "failed" || Date.parse(d.doneAt || d.at) >= since);
  const limits = await import("./aiLimits");
  const minutes = await limits.workspaceMinutesNow(orgId).catch(() => null);
  // The workspace's own monthly limit, when it has one, so LeadDash EHR can say "21 of 120".
  const included = await limits.limitsFor(orgId).then((l) => l.defaultMinutes, () => null);
  return { work: fresh.map(view).reverse(), hours: { usedMinutes: minutes, includedMinutes: included } };
}
