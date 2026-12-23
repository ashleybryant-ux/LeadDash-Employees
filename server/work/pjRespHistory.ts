import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { PjTask } from "../../drizzle/schema";
import { todayYmd, zoneOf } from "./goals";
import { fieldsOf, filled, fmtYmd, parse, updateTask, type Actor, type Assignee, type Repeat } from "./projects";
import { managed } from "./pjResp";
import { clock } from "./pjDaily";

/**
 * Team Responsibilities, looking back (2026-12-23): the History tab (one
 * person, one month, every responsibility by day) and a page for each
 * responsibility (every day it was due, its recording link or count, the
 * feedback and comments on it, its log and its settings).
 *
 * Owners and admins of the workspace only, the same people who see the rest
 * of Team Responsibilities. Every row carries its task id, so each day opens
 * in the task window where comments are written.
 */

type State = "done" | "late" | "missed" | "open";
const FEEDBACK = "Feedback: ";
const LOGGED = "Logged: ";

const userOf = (t: PjTask) => parse<Assignee[]>(t.assignees, []).find((a) => a.type === "user") ?? null;
const repeatOf = (t: PjTask) => parse<Repeat | null>(t.repeat, null);
const sidOf = (t: PjTask) => repeatOf(t)?.sid ?? `t${t.id}`;
const dayIn = (d: Date | string | number, tz: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: tz });
const timeIn = (d: Date | string | number, tz: string) => new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
const longDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const shortDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};
const monthLabel = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1, 12)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
};

async function mustRun(userId: number, orgId: number) {
  const orgs = await managed(userId, orgId);
  if (!orgs.length) throw new TRPCError({ code: "FORBIDDEN", message: "Team Responsibilities is for workspace owners and admins." });
  return orgs[0];
}

/** Every day of every daily responsibility in the workspace (a repeating task with a goal), kept by its series. */
function seriesTasks(orgId: number) {
  return db.work.tasks.all(orgId).filter((t) => !t.parentId && t.repeat && t.dueDate && repeatOf(t)?.goal);
}

function stateOf(t: PjTask, today: string, tz: string): State | null {
  const due = t.dueDate!;
  if (due > today) return null;
  if (t.closedAt) return dayIn(t.closedAt, tz) <= due ? "done" : "late";
  return due < today ? "missed" : "open";
}

/** The link, or the first file's link, in the day's required field. */
function linkOf(orgId: number, t: PjTask) {
  const list = db.work.lists.get(orgId, t.listId);
  const r = repeatOf(t);
  if (!list || !r) return null;
  const vals = parse<Record<string, unknown>>(t.fields, {});
  const first = fieldsOf(orgId, list).filter((f) => (r.required ?? []).includes(f.id)).find((f) => filled(vals[f.id]));
  const v = first ? vals[first.id] : null;
  const link = typeof v === "string" ? v : Array.isArray(v) && v[0] && typeof v[0] === "object" ? String((v[0] as { url?: string }).url ?? "") : "";
  return /^https?:\/\//i.test(link) ? link : null;
}

/** How many of the day's goal were reached (count typed, or entries logged), or null when the goal isn't a count. */
async function haveOf(orgId: number, t: PjTask, userId: number, tz: string) {
  const g = repeatOf(t)?.goal;
  if (!g || (g.type !== "count" && g.type !== "activity")) return null;
  const need = g.count ?? 1;
  if (g.type === "count") {
    const id = repeatOf(t)?.required?.[0];
    return { have: id ? Number(parse<Record<string, unknown>>(t.fields, {})[id] ?? 0) || 0 : 0, need };
  }
  const have = g.source ? (await import("./pjActivity")).countFor(orgId, g.source.listId, g.source.value, userId, t.dueDate!, tz) : 0;
  return { have, need };
}

const completedText = (t: PjTask, tz: string) => {
  if (!t.closedAt) return "Not completed";
  const day = dayIn(t.closedAt, tz);
  return day === t.dueDate ? timeIn(t.closedAt, tz) : `${fmtYmd(day)} at ${timeIn(t.closedAt, tz)}`;
};

/** One line for a day's task: what was done on it, in a few words. */
async function lineFor(orgId: number, t: PjTask, userId: number, tz: string) {
  const g = repeatOf(t)?.goal;
  const n = await haveOf(orgId, t, userId, tz);
  const what = n ? `${n.have} of ${n.need}` : g?.type === "link" ? (linkOf(orgId, t) ? "Link added" : "No link") : g?.type === "file" ? (linkOf(orgId, t) ? "File added" : "No file") : g?.type === "text" ? "Update" : "Checkbox";
  const done = t.closedAt ? `completed ${completedText(t, tz)}` : "not completed";
  return `${what}, ${done}`;
}

/** The History tab: one person, one month, each day they had something due and how each responsibility went. */
export async function history(userId: number, orgId: number, input: { personId?: number | null; month?: string | null } = {}, now = new Date()) {
  await mustRun(userId, orgId);
  const orgTz = await zoneOf(orgId);
  const all = seriesTasks(orgId);
  const members = await db.listMembers(orgId);
  const ids = Array.from(new Set(all.map((t) => userOf(t)?.id).filter((x): x is number => !!x)));
  const people = ids
    .map((id) => ({ id, name: members.find((m) => m.userId === id)?.name || members.find((m) => m.userId === id)?.email || all.map(userOf).find((a) => a?.id === id)?.name || "Team member" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const personId = people.some((p) => p.id === input.personId) ? input.personId! : (people[0]?.id ?? null);
  if (!personId) return { people, personId: null, months: [], month: "", cards: { days: 0, onTime: 0, decided: 0, late: 0, missed: 0 }, tasks: [], days: [] };
  const tz = (await db.getUserById(personId))?.timezone || orgTz;
  const today = todayYmd(tz, now);
  const mine = all.filter((t) => userOf(t)?.id === personId && t.dueDate! <= today);
  const monthsHave = Array.from(new Set([today.slice(0, 7), ...mine.map((t) => t.dueDate!.slice(0, 7))])).sort().reverse();
  const month = input.month && monthsHave.includes(input.month) ? input.month : monthsHave[0];
  const inMonth = mine.filter((t) => t.dueDate!.startsWith(month));

  // One column per responsibility, named as it is named now.
  const bySid = new Map<string, PjTask[]>();
  for (const t of inMonth) bySid.set(sidOf(t), [...(bySid.get(sidOf(t)) ?? []), t]);
  const cols = Array.from(bySid.entries())
    .map(([sid, ts]) => {
      const newest = [...ts].sort((a, b) => b.dueDate!.localeCompare(a.dueDate!) || b.id - a.id)[0];
      const states = ts.map((t) => stateOf(t, today, tz));
      return { sid, taskId: newest.id, name: newest.name, done: states.filter((s) => s === "done" || s === "late").length, of: states.filter((s) => s && s !== "open").length };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const dates = Array.from(new Set(inMonth.map((t) => t.dueDate!))).sort().reverse();
  const days = [];
  for (const ymd of dates) {
    const cells: Record<string, { taskId: number; state: State; line: string; link: string | null } | null> = {};
    for (const c of cols) {
      const t = inMonth.find((x) => x.dueDate === ymd && sidOf(x) === c.sid);
      const st = t ? stateOf(t, today, tz) : null;
      cells[c.sid] = t && st ? { taskId: t.id, state: st, line: await lineFor(orgId, t, personId, tz), link: linkOf(orgId, t) } : null;
    }
    days.push({ ymd, label: longDay(ymd), cells });
  }
  const flat = days.flatMap((d) => Object.values(d.cells).filter((c): c is NonNullable<typeof c> => !!c));
  const decided = flat.filter((c) => c.state !== "open");
  return {
    people,
    personId,
    months: monthsHave.map((v) => ({ v, label: monthLabel(v) })),
    month,
    cards: {
      days: days.filter((d) => Object.values(d.cells).some((c) => c && (c.state === "done" || c.state === "late"))).length,
      onTime: decided.filter((c) => c.state === "done").length,
      decided: decided.length,
      late: decided.filter((c) => c.state === "late").length,
      missed: decided.filter((c) => c.state === "missed").length,
    },
    tasks: cols,
    days,
  };
}

/** A responsibility's own page: every day it was due (in a month, or all of them), its log and its settings. */
export async function responsibility(userId: number, orgId: number, taskId: number, monthIn: string | null | undefined, now = new Date()) {
  await mustRun(userId, orgId);
  const seed = db.work.tasks.get(orgId, taskId);
  if (!seed || !seed.repeat || !repeatOf(seed)?.goal) throw new TRPCError({ code: "NOT_FOUND", message: "That responsibility isn't in this workspace." });
  const sid = sidOf(seed);
  const series = seriesTasks(orgId).filter((t) => sidOf(t) === sid).sort((a, b) => b.dueDate!.localeCompare(a.dueDate!) || b.id - a.id);
  // The task that stands for it now: its open one (earliest), else its newest.
  const open = series.filter((t) => !t.closedAt).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || a.id - b.id);
  const current = open[0] ?? series[0] ?? seed;
  const r = repeatOf(current)!;
  const who = userOf(current);
  const orgTz = await zoneOf(orgId);
  const person = who ? await db.getUserById(who.id) : null;
  const tz = person?.timezone || orgTz;
  const today = todayYmd(tz, now);
  const past = series.filter((t) => t.dueDate! <= today);
  const monthsHave = Array.from(new Set([today.slice(0, 7), ...past.map((t) => t.dueDate!.slice(0, 7))])).sort().reverse();
  const month = monthIn === "all" ? "all" : monthIn && monthsHave.includes(monthIn) ? monthIn : monthsHave[0];
  const shown = past.filter((t) => month === "all" || t.dueDate!.startsWith(month));
  const g = r.goal!;
  const counted = g.type === "count" || g.type === "activity";

  const days = [];
  for (const t of shown) {
    const st = stateOf(t, today, tz)!;
    const comments = db.work.comments.where(orgId, "taskId", t.id).filter((c) => c.kind === "comment");
    const fb = comments.filter((c) => c.body.startsWith(FEEDBACK)).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0];
    const n = await haveOf(orgId, t, userOf(t)?.id ?? 0, tz);
    days.push({
      taskId: t.id,
      ymd: t.dueDate!,
      label: longDay(t.dueDate!),
      short: shortDay(t.dueDate!),
      state: st,
      have: n?.have ?? null,
      need: n?.need ?? null,
      completed: completedText(t, tz),
      feedback: fb ? `Sent ${fmtYmd(dayIn(fb.createdAt, tz))}` : st === "missed" || st === "open" ? "" : "None yet",
      link: linkOf(orgId, t),
      comments: comments.length,
    });
  }
  const decided = days.filter((d) => d.state !== "open");

  // The log: each entry a person logged (activity lists), or each count added with a few words.
  let log: { taskId: number; ymd: string; label: string; time: string; text: string }[] | null = null;
  if (g.type === "activity" && g.source && who) {
    const act = await import("./pjActivity");
    const cfg = act.configOf(orgId, g.source.listId);
    const want = g.source.value.toLowerCase();
    const list = db.work.lists.get(orgId, g.source.listId);
    const typeDef = cfg && list ? parse<{ id: string; options?: { id: string; name: string }[] }[]>(list.fields, []).find((f) => f.id === cfg.f.type) : null;
    const typeName = (id: unknown) => (typeDef?.options?.find((o) => o.id === id)?.name ?? String(id ?? "")).toLowerCase();
    log = db.work.tasks
      .where(orgId, "listId", g.source.listId)
      .filter((t) => !t.parentId && parse<Assignee[]>(t.assignees, []).some((a) => a.type === "user" && a.id === who.id))
      .filter((t) => cfg && typeName(parse<Record<string, unknown>>(t.fields, {})[cfg.f.type]) === want)
      .map((t) => ({ taskId: t.id, ymd: t.dueDate ?? dayIn(t.createdAt, tz), label: "", time: timeIn(t.createdAt, tz), text: t.name, at: +new Date(t.createdAt) }))
      .filter((e) => month === "all" || e.ymd.startsWith(month))
      .sort((a, b) => b.ymd.localeCompare(a.ymd) || b.at - a.at)
      .map(({ at: _at, ...e }) => ({ ...e, label: longDay(e.ymd) }));
  } else if (g.type === "count") {
    log = shown
      .flatMap((t) =>
        db.work.comments
          .where(orgId, "taskId", t.id)
          .filter((c) => c.kind === "comment" && c.body.startsWith(LOGGED))
          .map((c) => ({ taskId: t.id, ymd: t.dueDate!, label: longDay(t.dueDate!), time: timeIn(c.createdAt, tz), text: c.body.slice(LOGGED.length), at: +new Date(c.createdAt) }))
      )
      .sort((a, b) => b.ymd.localeCompare(a.ymd) || b.at - a.at)
      .map(({ at: _at, ...e }) => e);
  }
  const todays = series.find((t) => t.dueDate === today && !t.closedAt);
  const sourceName = g.type === "activity" && g.source ? (db.work.lists.get(orgId, g.source.listId)?.name ?? "") : "";

  return {
    sid,
    taskId: current.id,
    name: current.name,
    ended: !open.length,
    person: who ? { id: who.id, name: person?.name || person?.email || who.name } : null,
    dueBy: clock(r.dueBy ?? "17:00"),
    row: { orgId, taskId: current.id, name: current.name, userId: who?.id ?? 0, goalType: g.type, count: g.count ?? 1, source: g.source ?? null, days: r.days ?? [1, 2, 3, 4, 5], dueBy: r.dueBy ?? "17:00", remindAt: r.remindAt ?? null, tell: r.tell ?? "none" },
    sourceName,
    sourceListId: g.type === "activity" && g.source ? g.source.listId : null,
    months: [...monthsHave.map((v) => ({ v, label: monthLabel(v) })), { v: "all", label: "All Months" }],
    month,
    cards: {
      total: counted ? days.reduce((n, d) => n + (d.have ?? 0), 0) : days.filter((d) => d.state === "done" || d.state === "late").length,
      onTime: decided.filter((d) => d.state === "done").length,
      decided: decided.length,
      late: decided.filter((d) => d.state === "late").length,
      missed: decided.filter((d) => d.state === "missed").length,
    },
    chart: counted ? [...days].reverse().slice(-31).map((d) => ({ label: d.short, n: d.have ?? 0, short: d.state === "missed" || (d.have ?? 0) < (d.need ?? 1) })) : null,
    goal: counted ? (g.count ?? 1) : null,
    days,
    log,
    canLog: g.type === "count" && !!todays,
  };
}

/** A day opened in place: its notes and its comments, oldest first. */
export async function day(userId: number, orgId: number, taskId: number) {
  await mustRun(userId, orgId);
  const t = db.work.tasks.get(orgId, taskId);
  if (!t || !t.repeat || !repeatOf(t)?.goal) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't in this workspace." });
  const list = db.work.lists.get(orgId, t.listId);
  const r = repeatOf(t)!;
  const vals = parse<Record<string, unknown>>(t.fields, {});
  const text = r.goal?.type === "text" && list ? fieldsOf(orgId, list).filter((f) => (r.required ?? []).includes(f.id)).map((f) => vals[f.id]).find((v) => typeof v === "string" && v.trim()) : null;
  return {
    taskId: t.id,
    notes: t.description.trim(),
    update: typeof text === "string" ? text : "",
    comments: db.work.comments
      .where(orgId, "taskId", t.id)
      .filter((c) => c.kind === "comment")
      .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
      .map((c) => ({ id: c.id, author: c.authorName, at: new Date(c.createdAt).toISOString(), body: c.body })),
  };
}

/** Log one more toward today's count, with a few words on what it was. Each entry stays on that day's task. */
export async function logCount(userId: number, orgId: number, taskId: number, text: string, by: Actor, now = new Date()) {
  await mustRun(userId, orgId);
  const seed = db.work.tasks.get(orgId, taskId);
  const r = seed ? repeatOf(seed) : null;
  if (!seed || r?.goal?.type !== "count") throw new TRPCError({ code: "NOT_FOUND", message: "That responsibility isn't in this workspace." });
  const words = text.trim().slice(0, 500);
  if (!words) throw new TRPCError({ code: "BAD_REQUEST", message: "Write what you are logging." });
  const who = userOf(seed);
  const tz = (who ? (await db.getUserById(who.id))?.timezone : null) || (await zoneOf(orgId));
  const today = todayYmd(tz, now);
  const t = seriesTasks(orgId).find((x) => sidOf(x) === sidOf(seed) && x.dueDate === today && !x.closedAt);
  if (!t) throw new TRPCError({ code: "BAD_REQUEST", message: "Nothing is open for today on this responsibility." });
  const id = repeatOf(t)?.required?.[0];
  if (!id) throw new TRPCError({ code: "BAD_REQUEST", message: "This responsibility has no count to add to." });
  const vals = parse<Record<string, unknown>>(t.fields, {});
  const next = (Number(vals[id] ?? 0) || 0) + 1;
  await updateTask(orgId, t.id, { fields: { ...vals, [id]: next } }, by, { quiet: true });
  db.work.comments.insert({ organizationId: orgId, taskId: t.id, kind: "comment", authorType: by.type, authorId: by.id, authorName: by.name, body: `${LOGGED}${words}` });
  return { taskId: t.id, count: next };
}
