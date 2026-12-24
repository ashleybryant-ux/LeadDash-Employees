/**
 * Certified VA work from LeadDash EHR (2026-12-24).
 *
 * A Group Partner practice presses "Delegate to VA" in LeadDash EHR. The work becomes a task in LeadDash's own
 * workspace, in a folder named "VA work", in a list named for the practice. The VA is told the way anyone assigned
 * a task is told, starts and stops the timer on it, and moves it to "ready to check". A workspace owner or admin
 * (the owner and Caroline) checks it and moves it to "checked". The practice sees where it stands and the time on it.
 *
 * What crosses from LeadDash EHR is a kind of work, a count and a total, worked out on the EHR server. No client is
 * named in the task, in what is kept, in a log line or in what is answered; the VA opens that practice's LeadDash EHR
 * to see who. What goes back to the practice is the title this file wrote, a state, minutes and first names.
 *
 * Time is the timer's own minutes, not rounded (the owner, 2026-12-24).
 */
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { createTask, statusesOf, parse, type Assignee, type StatusDef } from "./work/projects";

/* Every kind of work on the practice's board can go to its VA (the owner, 2026-12-24: "va delegation should not be
 * limited. vas need to be able to do claims payments and billing"). */
const KINDS = {
  denied: { one: "denied claim", many: "denied claims", verb: "Follow up on", plain: "Follow up on denied claims" },
  balances: { one: "client balance", many: "client balances", verb: "Collect", plain: "Collect client balances" },
  unstarted: { one: "session with no claim", many: "sessions with no claim", verb: "File claims for", plain: "File claims for sessions with no claim" },
  blocked: { one: "session that cannot be billed yet", many: "sessions that cannot be billed yet", verb: "Fix", plain: "Fix sessions that cannot be billed yet" },
  ready: { one: "claim that is ready", many: "claims that are ready", verb: "File", plain: "File claims that are ready" },
  paperwork: { one: "client with paperwork to finish", many: "clients with paperwork to finish", verb: "Remind", plain: "Remind clients to complete paperwork" },
} as const;
export type VaKind = keyof typeof KINDS;
export const VA_STATUSES: StatusDef[] = [
  { name: "to do", color: "#87909e", type: "open" },
  { name: "in progress", color: "#1090e0", type: "active" },
  { name: "ready to check", color: "#b45309", type: "active" },
  { name: "checked", color: "#008844", type: "done" },
];
const FOLDER = "VA work";
const LISTS = "va-lists"; // in LeadDash's workspace: { [practiceOrgId]: listId }
const WORK = "ehr-va-work"; // in the practice's workspace: what it delegated
const KEEP = 80;
const SYS = { type: "system" as const, id: null, name: "LeadDash EHR" };

type Row = { id: number; kind: VaKind; count: number; cents: number; title: string; taskId: number; at: string; by: string; takenBack?: boolean; limitMinutes?: number };
type Who = { orgId: number; name: string; practice: string; tz?: string };
export type VaState = "waiting" | "in_progress" | "checking" | "done" | "taken_back" | "removed";

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
/** With a count when the practice's board has one; plain when it does not (paperwork has no count on the board). */
export const vaTitle = (kind: VaKind, count: number, cents: number) => (count > 0 ? `${KINDS[kind].verb} ${count} ${count === 1 ? KINDS[kind].one : KINDS[kind].many}${cents > 0 ? `, ${dollars(cents)}` : ""}` : KINDS[kind].plain);
/** The hours a practice may authorize for one request: fixed choices, as the owner's VA support screen has them. */
export const VA_LIMITS = [60, 120, 180, 300, 600];

/** LeadDash's own workspace, where VAs work. Named in the server's environment; without it VA work is off. */
export async function vaHome() {
  const slug = String(process.env.VA_WORKSPACE_SLUG || "leaddash").trim().toLowerCase();
  const org = slug ? await db.getOrganizationBySlug(slug) : null;
  if (!org) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Certified VA work is not set up yet." });
  return org;
}
const listMap = (homeId: number) => parse<Record<string, number>>(db.work.setting(homeId, LISTS), {});
/** The list ids VA work lives in, for the rule on who may mark it checked. */
export const vaListIds = (orgId: number) => Object.values(listMap(orgId));

/** The practice's list in "VA work", made the first time it is needed. */
function listFor(homeId: number, practiceOrgId: number, practice: string) {
  const map = listMap(homeId);
  const known = map[String(practiceOrgId)] ? db.work.lists.get(homeId, map[String(practiceOrgId)]) : null;
  if (known && !known.archivedAt) return known;
  const folder = db.work.folders.all(homeId).find((f) => f.name === FOLDER && !f.archivedAt) ?? db.work.folders.insert({ organizationId: homeId, name: FOLDER, color: "#155c3e", sort: Date.now() % 1_000_000_000 });
  const list = db.work.lists.insert({ organizationId: homeId, folderId: folder.id, name: (practice || "Practice").slice(0, 120), description: "Certified VA work delegated from this practice's LeadDash EHR. Keep client names out of tasks.", statuses: JSON.stringify(VA_STATUSES), sort: Date.now() % 1_000_000_000 });
  map[String(practiceOrgId)] = list.id;
  db.work.setSetting(homeId, LISTS, JSON.stringify(map));
  return list;
}
const rowsOf = (orgId: number) => parse<Row[]>(db.work.setting(orgId, WORK), []);
const keep = (orgId: number, rows: Row[]) => db.work.setSetting(orgId, WORK, JSON.stringify(rows.slice(0, KEEP)));
const timed = (homeId: number, taskId: number) => db.work.time.where(homeId, "taskId", taskId).filter((x) => typeof x.minutes === "number");
const monthIn = (tz?: string) => { try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Chicago", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7); } catch { return new Date().toISOString().slice(0, 7); } };

/** Who a new task goes to: whoever holds this practice's latest VA task, else LeadDash's owners and admins, who hand it on. */
async function assigneesFor(homeId: number, listId: number): Promise<Assignee[]> {
  const last = db.work.tasks.where(homeId, "listId", listId).sort((a, b) => b.id - a.id).map((t) => parse<Assignee[]>(t.assignees, []).filter((a) => a.type === "user")).find((a) => a.length > 0);
  if (last) return last;
  return (await db.listMembers(homeId)).filter((m) => m.role === "owner" || m.role === "admin").map((m) => ({ type: "user" as const, id: m.userId, name: m.name || m.email }));
}

export async function vaDelegate(who: Who, raw: Record<string, unknown>) {
  const kind = String(raw.kind || "") as VaKind;
  if (!KINDS[kind]) throw new TRPCError({ code: "BAD_REQUEST", message: "That kind of work cannot be given to your VA from here." });
  const count = Number(raw.count);
  const cents = Number(raw.cents ?? 0);
  if (!Number.isInteger(count) || count < 0 || count > 5000 || !Number.isInteger(cents) || cents < 0 || cents > 5_000_000_00) throw new TRPCError({ code: "BAD_REQUEST", message: "There is nothing there to delegate right now." });
  const limitMinutes = VA_LIMITS.includes(Number(raw.limitMinutes)) ? Number(raw.limitMinutes) : 60;
  const home = await vaHome();
  const rows = rowsOf(who.orgId);
  const open = (await vaBoard(who)).work.find((w) => w.kind === kind && (w.state === "waiting" || w.state === "in_progress" || w.state === "checking"));
  if (open) throw new TRPCError({ code: "CONFLICT", message: "Your VA already has this. Wait for it to be checked." });
  const list = listFor(home.id, who.orgId, who.practice);
  const title = vaTitle(kind, count, cents);
  const task = await createTask(home.id, {
    listId: list.id,
    name: title,
    description: `Delegated from ${who.practice || "the practice"}'s Command center in LeadDash EHR. Open that practice's LeadDash EHR to see which. Start the timer when you begin and stop it when you finish. Move this to ready to check when it is done. Keep client names out of this task.`,
    assignees: await assigneesFor(home.id, list.id),
    // The time the practice authorized for this request, in the task's own estimate (minutes).
    timeEstimate: limitMinutes,
  }, SYS);
  const id = rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;
  keep(who.orgId, [{ id, kind, count, cents, title, taskId: task.id, at: new Date().toISOString(), by: who.name, limitMinutes }, ...rows]);
  console.log(`[ehr-va] delegated: workspace ${who.orgId}, kind ${kind}, count ${count}`);
}

/** Before the VA has started only: the task is removed. After that, the practice asks LeadDash. */
export async function vaTakeBack(who: Who, id: unknown) {
  const home = await vaHome();
  const rows = rowsOf(who.orgId);
  const row = rows.find((r) => r.id === Number(id) && !r.takenBack);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That work is no longer there." });
  const task = db.work.tasks.get(home.id, row.taskId);
  if (task) {
    const st = statusesOf(db.work.lists.get(home.id, task.listId)!).find((s) => s.name === task.status);
    if (st?.type !== "open" || task.startedAt || db.work.time.where(home.id, "taskId", task.id).length > 0) throw new TRPCError({ code: "CONFLICT", message: "Your VA has started this, so it cannot be taken back here." });
    db.work.tasks.remove(home.id, task.id);
  }
  row.takenBack = true;
  keep(who.orgId, rows);
}

export async function vaBoard(who: Who) {
  const home = await vaHome();
  const map = listMap(home.id);
  const listId = map[String(who.orgId)] ?? null;
  const cut = Date.now() - 30 * 86_400_000;
  const work = rowsOf(who.orgId).filter((r) => new Date(r.at).getTime() > cut).map((r) => {
    const task = r.takenBack ? null : db.work.tasks.get(home.id, r.taskId);
    // Only a task still in this practice's own list counts: one moved elsewhere is no longer this practice's to see.
    const mine = task && listId !== null && task.listId === listId ? task : null;
    const minutes = mine ? timed(home.id, mine.id).reduce((t, x) => t + (x.minutes || 0), 0) : 0;
    let state: VaState = r.takenBack ? "taken_back" : "removed";
    if (mine) {
      const st = statusesOf(db.work.lists.get(home.id, mine.listId)!).find((s) => s.name === mine.status);
      state = st?.type === "done" || st?.type === "closed" ? "done" : mine.status === "ready to check" ? "checking" : st?.type === "active" || mine.startedAt || minutes > 0 ? "in_progress" : "waiting";
    }
    const withWho = mine ? parse<Assignee[]>(mine.assignees, []).filter((a) => a.type === "user").map((a) => String(a.name || "").trim().split(/\s+/)[0]).filter(Boolean) : [];
    return { id: r.id, kind: r.kind, title: r.title, at: r.at, by: r.by, state, minutes, limitMinutes: r.limitMinutes ?? 60, with: withWho, doneAt: mine?.closedAt ? new Date(mine.closedAt).toISOString() : null };
  });
  const month = monthIn(who.tz);
  const usedMinutes = listId === null ? 0 : db.work.tasks.where(home.id, "listId", listId).reduce((t, task) => t + timed(home.id, task.id).filter((x) => String(x.day).startsWith(month)).reduce((a, x) => a + (x.minutes || 0), 0), 0);
  return { work, hours: { month, usedMinutes } };
}

/** VA work is checked by a workspace owner or admin: nobody else may move it to a done status. */
export async function mayCheck(orgId: number, listId: number, by: { type: string; id: number | null }) {
  if (by.type !== "user" || by.id === null) return true;
  if (vaListIds(orgId).indexOf(listId) === -1) return true;
  const m = (await db.listMembers(orgId)).find((x) => x.userId === by.id);
  return !!m && (m.role === "owner" || m.role === "admin");
}
