import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { PjTask } from "../../drizzle/schema";
import { notify } from "../notify";
import { partsIn } from "../employees/schedule";
import { todayYmd, zoneOf } from "./goals";
import { LEVEL_RANK, levelFor, type Viewer } from "./pjAccess";
import { fieldsOf, filled, fmtYmd, missingRequired, orText, parse, updateTask, type Actor, type Assignee, type Repeat } from "./projects";

/**
 * Daily responsibilities: repeating tasks a person does every day (a demo
 * practice call with its recording link, claims sent, an end of day update).
 *
 * - On its due date, at the repeat's notice time in the assignee's own time
 *   zone, the person hears they have it today (one notice for all of them).
 * - At the reminder time, a task whose required field is still empty sends a
 *   reminder.
 * - Owners and admins hear when a day is missed, when one is completed, or both.
 * - A task's series (the same repeating task on earlier days) gives the counts
 *   and earlier recordings on the completed view.
 */

const people = (t: PjTask) => parse<Assignee[]>(t.assignees, []).filter((a) => a.type === "user");
const at = (now: Date, tz: string) => {
  const p = partsIn(now, tz);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
};

/** The workspace's owners and admins (never LeadDash staff who only sign in for support). */
export async function managersOf(orgId: number) {
  return (await db.listMembers(orgId)).filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.userId);
}

/** The time zone a person's notices follow: their device's, else the workspace's. */
async function zoneFor(userId: number, orgTz: string) {
  return (await db.getUserById(userId))?.timezone || orgTz;
}

/** Runs from the Projects checks every few minutes. Each notice goes once. */
/** "15:00" as "3:00 PM". */
export const clock = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export async function dailyTick(orgId: number, now = new Date()) {
  await completeMet(orgId);
  const orgTz = await zoneOf(orgId);
  const lists = new Map(db.work.lists.all(orgId).map((l) => [l.id, l]));
  const tasks = db.work.tasks.all(orgId).filter((t) => t.repeat && t.dueDate && !t.parentId && lists.has(t.listId));
  const morning = new Map<number, PjTask[]>();
  const zones = new Map<number, string>();
  const zone = async (id: number) => {
    if (!zones.has(id)) zones.set(id, await zoneFor(id, orgTz));
    return zones.get(id)!;
  };
  for (const t of tasks) {
    const r = parse<Repeat | null>(t.repeat, null);
    if (!r) continue;
    const list = lists.get(t.listId)!;
    for (const a of people(t)) {
      const tz = await zone(a.id);
      const today = todayYmd(tz, now);
      if (t.dueDate !== today || t.closedAt) continue;
      const hm = at(now, tz);
      if (r.notifyAt && hm >= r.notifyAt && db.work.markOnce(orgId, `daily-notify:${t.id}:${a.id}`)) morning.set(a.id, [...(morning.get(a.id) ?? []), t]);
      if (r.remindAt && hm >= r.remindAt) {
        const counted = r.goal?.type === "count" || r.goal?.type === "activity";
        const missing = counted ? [] : missingRequired(r, parse<Record<string, unknown>>(t.fields, {}), fieldsOf(orgId, list));
        const left = counted ? await goalLeft(orgId, t, r) : null;
        if (left && db.work.markOnce(orgId, `daily-remind:${t.id}:${a.id}`))
          await notify(orgId, "deadline", { title: `${t.name}: ${left}`, body: `${t.name} is due today${r.dueBy ? ` by ${clock(r.dueBy)}` : ""}.`, url: `/projects?task=${t.id}`, tag: `daily-remind-${t.id}` }, { only: [a.id] }).catch(() => null);
        if (missing.length && db.work.markOnce(orgId, `daily-remind:${t.id}:${a.id}`))
          await notify(orgId, "deadline", { title: `${orText(missing)} still needed`, body: `${t.name} is due today. Add the ${orText(missing)} to complete it.`, url: `/projects?task=${t.id}`, tag: `daily-remind-${t.id}` }, { only: [a.id] }).catch(() => null);
      }
    }
    // A missed day: the day ended in the assignee's time zone with the task still open.
    if ((r.tell === "missed" || r.tell === "both") && !t.closedAt) {
      const first = people(t)[0];
      const tz = first ? await zone(first.id) : orgTz;
      if (todayYmd(tz, now) > t.dueDate! && db.work.markOnce(orgId, `daily-missed:${t.id}`)) {
        const who = people(t).map((x) => x.name).join(", ") || "No one";
        const to = (await managersOf(orgId)).filter((id) => !people(t).some((x) => x.id === id));
        if (to.length) await notify(orgId, "deadline", { title: `Missed: ${t.name}`, body: `${who} didn't complete it on ${fmtYmd(t.dueDate!)}.`, url: `/projects?task=${t.id}`, tag: `daily-missed-${t.id}` }, { only: to }).catch(() => null);
      }
    }
  }
  // One morning notice per person, however many tasks they have today.
  for (const [userId, ts] of Array.from(morning.entries())) {
    const title = ts.length === 1 ? "You have a task today" : `You have ${ts.length} tasks today`;
    const body = ts.length === 1 ? `${ts[0].name}, due ${fmtYmd(ts[0].dueDate!)}` : ts.map((t) => t.name).join(", ");
    await notify(orgId, "task_assigned", { title, body: body.slice(0, 220), url: ts.length === 1 ? `/projects?task=${ts[0].id}` : "/projects", tag: `daily-${userId}` }, { only: [userId] }).catch(() => null);
  }
}

/** Owners and admins hear that a daily task was completed (not the person who completed it). */
export async function tellDone(orgId: number, t: PjTask, by: Actor) {
  const to = (await managersOf(orgId)).filter((id) => !(by.type === "user" && by.id === id));
  if (!to.length) return;
  const list = db.work.lists.get(orgId, t.listId);
  const vals = parse<Record<string, unknown>>(t.fields, {});
  const added = list ? fieldsOf(orgId, list).filter((f) => (parse<Repeat | null>(t.repeat, null)?.required ?? []).includes(f.id) && filled(vals[f.id])).map((f) => f.name) : [];
  await notify(orgId, "task_assigned", { title: `${by.name} completed ${t.name}`, body: added.length ? `${orText(added)} added` : `Due ${t.dueDate ? fmtYmd(t.dueDate) : "today"}`, url: `/projects?task=${t.id}` }, { only: to }).catch(() => null);
}

/** The same repeating task on every day: the same responsibility (sid), else the same list and name. Newest first. */
export function seriesOf(orgId: number, t: PjTask) {
  if (!t.repeat) return [];
  const sid = parse<Repeat | null>(t.repeat, null)?.sid;
  return db.work.tasks
    .where(orgId, "listId", t.listId)
    .filter((x) => x.repeat && !x.parentId && (sid ? parse<Repeat | null>(x.repeat, null)?.sid === sid : x.name === t.name))
    .sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? "") || b.id - a.id);
}

/** "comments" for "Comment", "replies" for "Reply". */
export const plural = (word: string, n = 2) => {
  const w = word.trim().toLowerCase();
  if (n === 1) return w;
  return /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`;
};

/**
 * How far a count goal has come today: the number typed in its Count field,
 * or the entries the person logged today in the activity list (Facebook
 * Activity comments or posts). Null for goals that aren't counts.
 */
export async function goalProgress(orgId: number, t: Pick<PjTask, "fields" | "assignees" | "dueDate" | "listId">, r: Repeat) {
  const g = r.goal;
  if (!g || (g.type !== "count" && g.type !== "activity")) return null;
  const need = g.count ?? 1;
  if (g.type === "count") {
    const id = r.required?.[0];
    const have = id ? Number(parse<Record<string, unknown>>(t.fields, {})[id] ?? 0) || 0 : 0;
    return { have, need, unit: "" };
  }
  const who = people(t as PjTask)[0];
  if (!who || !t.dueDate) return { have: 0, need, unit: plural(g.source!.value, need) };
  const tz = await zoneFor(who.id, await zoneOf(orgId));
  const have = (await import("./pjActivity")).countFor(orgId, g.source!.listId, g.source!.value, who.id, t.dueDate, tz);
  return { have, need, unit: plural(g.source!.value, need) };
}

/** What's left before a count goal is met, in words; null when it's met or isn't a count. */
export async function goalLeft(orgId: number, t: Pick<PjTask, "fields" | "assignees" | "dueDate" | "listId">, r: Repeat) {
  const p = await goalProgress(orgId, t, r);
  if (!p || p.have >= p.need) return null;
  const n = p.need - p.have;
  const word = r.goal?.type === "activity" && r.goal.source ? plural(r.goal.source.value, n) : "";
  return `${n} more${word ? ` ${word}` : ""} to reach today's goal.`;
}

/** A daily activity goal that was met is completed on its own. */
export async function completeMet(orgId: number) {
  for (const t of db.work.tasks.all(orgId)) {
    if (t.closedAt || !t.repeat) continue;
    const r = parse<Repeat | null>(t.repeat, null);
    if (r?.goal?.type !== "activity") continue;
    const p = await goalProgress(orgId, t, r);
    if (!p || p.have < p.need) continue;
    const list = db.work.lists.get(orgId, t.listId);
    const done = list ? (parse<{ name: string; type: string }[]>(list.statuses, []).find((s) => s.type === "done") ?? parse<{ name: string; type: string }[]>(list.statuses, []).find((s) => s.type === "closed")) : null;
    if (done) await updateTask(orgId, t.id, { status: done.name }, { type: "system", id: null, name: "Projects" }).catch(() => null);
  }
}

/**
 * The completed view's numbers for a repeating task: this month's completed,
 * missed and on-time days, the days in a row, and the earlier ones with what
 * was added to their required fields (a recording link or file).
 */
export async function seriesSummary(orgId: number, t: PjTask) {
  const list = db.work.lists.get(orgId, t.listId);
  const r = parse<Repeat | null>(t.repeat, null);
  if (!list || !r) return null;
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz);
  const month = today.slice(0, 7);
  const defs = fieldsOf(orgId, list);
  const req = defs.filter((f) => (r.required ?? []).includes(f.id));
  const doneDay = (x: PjTask) => (x.closedAt ? new Date(x.closedAt).toLocaleDateString("en-CA", { timeZone: tz }) : null);
  const all = seriesOf(orgId, t).filter((x) => x.dueDate && x.dueDate <= today);
  const inMonth = all.filter((x) => x.dueDate!.startsWith(month));
  const past = (x: PjTask) => x.dueDate! < today;
  let streak = 0;
  for (const x of all) {
    if (!x.closedAt) {
      if (x.dueDate === today) continue;
      break;
    }
    streak++;
  }
  return {
    completed: inMonth.filter((x) => x.closedAt).length,
    missed: inMonth.filter((x) => !x.closedAt && past(x)).length,
    onTime: inMonth.filter((x) => x.closedAt && doneDay(x)! <= x.dueDate!).length,
    streak,
    earlier: all
      .filter((x) => x.id !== t.id && (!t.dueDate || x.dueDate! < t.dueDate))
      .slice(0, 10)
      .map((x) => {
        const vals = parse<Record<string, unknown>>(x.fields, {});
        const first = req.find((f) => filled(vals[f.id]));
        const v = first ? vals[first.id] : null;
        const link = typeof v === "string" ? v : Array.isArray(v) && v[0] && typeof v[0] === "object" ? String((v[0] as { url?: string }).url ?? "") : null;
        return { id: x.id, dueDate: x.dueDate!, closed: !!x.closedAt, link: link || null };
      }),
  };
}

/** Feedback on a task: a comment that its assignees hear about. */
export async function sendFeedback(orgId: number, v: Viewer, taskId: number, body: string, by: Actor) {
  const t = db.work.tasks.get(orgId, taskId);
  const list = t ? db.work.lists.get(orgId, t.listId) : null;
  const level = t && list ? levelFor(orgId, v, list) : null;
  if (!t || !level || LEVEL_RANK[level] < LEVEL_RANK.comment) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't in this workspace." });
  const text = body.trim().slice(0, 4000);
  if (!text) throw new TRPCError({ code: "BAD_REQUEST", message: "Write the feedback." });
  db.work.comments.insert({ organizationId: orgId, taskId, kind: "comment", authorType: by.type, authorId: by.id, authorName: by.name, body: `Feedback: ${text}` });
  const to = people(t).map((a) => a.id).filter((id) => !(by.type === "user" && by.id === id));
  if (to.length) await notify(orgId, "task_assigned", { title: `${by.name} sent feedback`, body: `${t.name}: ${text.slice(0, 160)}`, url: `/projects?task=${t.id}` }, { only: to }).catch(() => null);
  return { ok: true };
}
