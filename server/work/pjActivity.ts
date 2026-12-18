import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { PjTask } from "../../drizzle/schema";
import { todayYmd, zoneOf } from "./goals";
import { LEVEL_RANK, levelFor, type Viewer } from "./pjAccess";
import { addDaysYmd, addField, createTask, parse, saveList, updateTask, type Actor, type Assignee, type Repeat } from "./projects";

/**
 * Facebook Activity (starter template, 2026-12-18): one entry per post,
 * comment or reply someone made in a Facebook group, with the group (typed,
 * suggested from earlier ones), the original post they answered, a link to
 * theirs, their exact words, screenshots with a note each, and the replies,
 * leads and demos it brought. Meta closed its Groups API in 2024, so nothing
 * can be read from Facebook: the person logs it right after posting.
 *
 * The list's field ids are kept in a setting ("activity:<listId>") so the
 * form, the dashboard and the daily goals know which field is which. Its
 * entries stay off Home and Needs attention: they are records, not work.
 */

export const TYPES = ["Comment", "Post", "Reply"] as const;
type Keys = "group" | "type" | "origBy" | "orig" | "link" | "said" | "shots" | "replies" | "leads" | "demo";
export type ActivityConfig = { kind: "facebook"; f: Record<Keys, string> };
export type Shot = { id: number; name: string; url: string; kind: string; note?: string };

const KEY = (listId: number) => `activity:${listId}`;

export function configOf(orgId: number, listId: number): ActivityConfig | null {
  const raw = db.work.setting(orgId, KEY(listId));
  return raw ? parse<ActivityConfig | null>(raw, null) : null;
}

/** Every activity list in the workspace, for the goal sources on Team Responsibilities. */
export function activityLists(orgId: number) {
  return db.work
    .settingsLike(orgId, "activity:")
    .map((r) => ({ listId: Number(r.key.slice(9)), cfg: parse<ActivityConfig | null>(r.value, null) }))
    .filter((x) => x.cfg && db.work.lists.get(orgId, x.listId) && !db.work.lists.get(orgId, x.listId)!.archivedAt)
    .map((x) => ({ listId: x.listId, name: db.work.lists.get(orgId, x.listId)!.name, values: [...TYPES] }));
}

/** List ids whose tasks are activity records, kept off Home and Needs attention. */
export function activityListIds(orgId: number) {
  return new Set(db.work.settingsLike(orgId, "activity:").map((r) => Number(r.key.slice(9))));
}

const shotsOf = (v: unknown): Shot[] => (Array.isArray(v) ? (v as Shot[]).filter((x) => x && typeof x === "object" && x.url) : []);
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const dayIn = (d: Date | string, tz: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: tz });

/** How many entries of a type a person logged on a day (in their time zone). */
export function countFor(orgId: number, listId: number, value: string, userId: number, ymd: string, tz: string) {
  const cfg = configOf(orgId, listId);
  if (!cfg) return 0;
  return db.work.tasks
    .where(orgId, "listId", listId)
    .filter((t) => !t.parentId && parse<Assignee[]>(t.assignees, []).some((a) => a.type === "user" && a.id === userId))
    .filter((t) => String(parse<Record<string, unknown>>(t.fields, {})[cfg.f.type] ?? "") === optionId(orgId, listId, value))
    .filter((t) => (t.dueDate ?? dayIn(t.createdAt, tz)) === ymd).length;
}

/** The dropdown option id that a type name ("Comment") is stored as. */
function optionId(orgId: number, listId: number, name: string) {
  const cfg = configOf(orgId, listId);
  const list = db.work.lists.get(orgId, listId);
  const def = cfg && list ? parse<{ id: string; options?: { id: string; name: string }[] }[]>(list.fields, []).find((f) => f.id === cfg.f.type) : null;
  return def?.options?.find((o) => o.name.toLowerCase() === name.toLowerCase())?.id ?? name;
}
function optionName(orgId: number, listId: number, id: unknown) {
  const cfg = configOf(orgId, listId);
  const list = db.work.lists.get(orgId, listId);
  const def = cfg && list ? parse<{ id: string; options?: { id: string; name: string }[] }[]>(list.fields, []).find((f) => f.id === cfg.f.type) : null;
  return def?.options?.find((o) => o.id === id)?.name ?? String(id ?? "");
}

/**
 * Use Template: makes the Facebook Activity list and its fields, and the
 * daily comment and post goals for the person who posts (on Team
 * Responsibilities). Owners and admins only.
 */
export async function installFacebook(orgId: number, v: Viewer, by: Actor, input: { userId: number; comments: number; posts: number; remindAt: string | null; dueBy: string; tell: "none" | "missed" | "done" | "both" }) {
  if (v.kind !== "member" || (v.role !== "owner" && v.role !== "admin")) throw new TRPCError({ code: "FORBIDDEN", message: "Only owners and admins can use this template." });
  const member = await db.getOrganizationMembership(orgId, input.userId);
  if (!member) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick someone on this workspace's team." });
  const names = new Set(db.work.lists.all(orgId).map((l) => l.name));
  let name = "Facebook Activity";
  for (let i = 2; names.has(name); i++) name = `Facebook Activity ${i}`;
  const list = saveList(orgId, { name, folderId: null, description: "Every Facebook group post, comment and reply, logged right after it's made." });
  const f = (n: string, type: Parameters<typeof addField>[1]["type"], options?: string[]) => addField(orgId, { listId: list.id, scope: "list", name: n, type, options }).id;
  const cfg: ActivityConfig = {
    kind: "facebook",
    f: {
      group: f("Group", "text"),
      type: f("Type", "dropdown", [...TYPES]),
      origBy: f("Original Post By", "text"),
      orig: f("Original Post", "text"),
      link: f("Link", "website"),
      said: f("What They Said", "text"),
      shots: f("Screenshots", "files"),
      replies: f("Replies", "number"),
      leads: f("Leads", "number"),
      demo: f("Demo Booked", "checkbox"),
    },
  };
  db.work.setSetting(orgId, KEY(list.id), JSON.stringify(cfg));
  const resp = await import("./pjResp");
  const base = { orgId, taskId: null, days: [1, 2, 3, 4, 5], dueBy: input.dueBy, remindAt: input.remindAt, tell: input.tell, userId: input.userId };
  const rows = [
    ...(input.comments > 0 ? [{ ...base, name: "Facebook Comments", goalType: "activity" as const, count: input.comments, source: { listId: list.id, value: "Comment" } }] : []),
    ...(input.posts > 0 ? [{ ...base, name: "Facebook Posts", goalType: "activity" as const, count: input.posts, source: { listId: list.id, value: "Post" } }] : []),
  ];
  if (rows.length) await resp.saveRows(v.userId, rows, by);
  return { listId: list.id };
}

type EntryInput = { group: string; type: (typeof TYPES)[number]; origBy?: string; orig?: string; link: string; said: string; shots?: Shot[] };

/** Logs one post, comment or reply for the signed-in person. */
export async function logEntry(orgId: number, v: Viewer, by: Actor, listId: number, input: EntryInput) {
  const list = db.work.lists.get(orgId, listId);
  const cfg = configOf(orgId, listId);
  const level = list ? levelFor(orgId, v, list) : null;
  if (!list || !cfg || !level || LEVEL_RANK[level] < LEVEL_RANK.edit || v.kind !== "member") throw new TRPCError({ code: "NOT_FOUND", message: "That activity list isn't in this workspace." });
  const group = input.group.trim().slice(0, 120);
  const link = input.link.trim().slice(0, 1000);
  const said = input.said.trim().slice(0, 4000);
  const orig = (input.orig ?? "").trim().slice(0, 4000);
  if (!group) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the group's name." });
  if (!/^https?:\/\/\S+$/i.test(link)) throw new TRPCError({ code: "BAD_REQUEST", message: "Paste the link to it (starting with https://)." });
  if (!said) throw new TRPCError({ code: "BAD_REQUEST", message: "Paste what you said." });
  if (input.type !== "Post" && !orig) throw new TRPCError({ code: "BAD_REQUEST", message: "Paste what the original post said." });
  const files = new Map(db.getChatFiles(orgId, (input.shots ?? []).map((s) => s.id)).map((x) => [x.id, x]));
  const shots = (input.shots ?? []).filter((s) => files.has(s.id)).slice(0, 12).map((s) => ({ id: s.id, name: files.get(s.id)!.name, url: files.get(s.id)!.fileUrl, kind: files.get(s.id)!.kind, ...(s.note?.trim() ? { note: s.note.trim().slice(0, 200) } : {}) }));
  const tz = (await db.getUserById(v.userId))?.timezone || (await zoneOf(orgId));
  const t = await createTask(
    orgId,
    {
      listId,
      name: `${input.type} in ${group}`.slice(0, 300),
      dueDate: todayYmd(tz),
      assignees: [{ type: "user", id: v.userId, name: v.name }],
      fields: {
        [cfg.f.group]: group,
        [cfg.f.type]: optionId(orgId, listId, input.type),
        [cfg.f.origBy]: input.type === "Post" ? "" : (input.origBy ?? "").trim().slice(0, 120),
        [cfg.f.orig]: input.type === "Post" ? "" : orig,
        [cfg.f.link]: link,
        [cfg.f.said]: said,
        [cfg.f.shots]: shots,
        [cfg.f.replies]: 0,
        [cfg.f.leads]: 0,
        [cfg.f.demo]: false,
      },
    },
    by,
    { noNotice: true }
  );
  await (await import("./pjDaily")).completeMet(orgId);
  return { id: t.id };
}

/** Adds screenshots to an entry later (more comments came in), or changes their notes. */
export async function setShots(orgId: number, v: Viewer, by: Actor, taskId: number, shots: Shot[]) {
  const t = db.work.tasks.get(orgId, taskId);
  const cfg = t ? configOf(orgId, t.listId) : null;
  const list = t ? db.work.lists.get(orgId, t.listId) : null;
  const level = list ? levelFor(orgId, v, list) : null;
  if (!t || !cfg || !level || LEVEL_RANK[level] < LEVEL_RANK.edit) throw new TRPCError({ code: "NOT_FOUND", message: "That entry isn't in this workspace." });
  const files = new Map(db.getChatFiles(orgId, shots.map((s) => s.id)).map((x) => [x.id, x]));
  const clean = shots.filter((s) => files.has(s.id)).slice(0, 12).map((s) => ({ id: s.id, name: files.get(s.id)!.name, url: files.get(s.id)!.fileUrl, kind: files.get(s.id)!.kind, ...(s.note?.trim() ? { note: s.note.trim().slice(0, 200) } : {}) }));
  await updateTask(orgId, taskId, { fields: { ...parse<Record<string, unknown>>(t.fields, {}), [cfg.f.shots]: clean } }, by);
  return { ok: true };
}

const mondayOf = (ymd: string) => {
  const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  return addDaysYmd(ymd, wd === 0 ? -6 : 1 - wd);
};

/**
 * The activity page: its entries (newest first), group names for the typed
 * Group box, and the dashboard (totals, by group, by type, top entries, ones
 * with no replies, and this week's daily goals).
 */
export async function activityPage(orgId: number, v: Viewer, listId: number, range: "week" | "month" | "90") {
  const list = db.work.lists.get(orgId, listId);
  const cfg = configOf(orgId, listId);
  const level = list ? levelFor(orgId, v, list) : null;
  if (!list || !cfg || !level) throw new TRPCError({ code: "NOT_FOUND", message: "That activity list isn't in this workspace." });
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz);
  const from = range === "week" ? mondayOf(today) : range === "month" ? `${today.slice(0, 7)}-01` : addDaysYmd(today, -89);
  const all = db.work.tasks.where(orgId, "listId", listId).filter((t) => !t.parentId);
  const comments = db.work.comments.all(orgId).filter((c) => c.kind === "comment");
  const entry = (t: PjTask) => {
    const x = parse<Record<string, unknown>>(t.fields, {});
    const who = parse<Assignee[]>(t.assignees, [])[0];
    return {
      id: t.id,
      // The day in the poster's own time zone (set when it was logged).
      day: t.dueDate ?? dayIn(t.createdAt, tz),
      at: new Date(t.createdAt).toISOString(),
      by: who?.name ?? t.createdBy,
      byId: who?.type === "user" ? who.id : 0,
      group: String(x[cfg.f.group] ?? ""),
      type: optionName(orgId, listId, x[cfg.f.type]),
      origBy: String(x[cfg.f.origBy] ?? ""),
      orig: String(x[cfg.f.orig] ?? ""),
      link: String(x[cfg.f.link] ?? ""),
      said: String(x[cfg.f.said] ?? ""),
      shots: shotsOf(x[cfg.f.shots]),
      replies: num(x[cfg.f.replies]),
      leads: num(x[cfg.f.leads]),
      demo: !!x[cfg.f.demo],
      /** Every field as stored, so a change to replies or leads keeps the rest. */
      raw: x,
      feedback: comments.filter((c) => c.taskId === t.id).map((c) => ({ by: c.authorName, body: c.body.replace(/^Feedback: /, ""), at: new Date(c.createdAt).toISOString() })),
    };
  };
  const entries = all.map(entry).sort((a, b) => b.at.localeCompare(a.at));
  // Entries carry the poster's own day, which can be a day ahead of the workspace's.
  const end = addDaysYmd(today, 1);
  const inRange = entries.filter((e) => e.day >= from && e.day <= end);
  const groups = Array.from(new Set(entries.map((e) => e.group).filter(Boolean))).sort((a, b) => a.localeCompare(b));
  const sum = (xs: typeof entries, k: "replies" | "leads") => xs.reduce((n, e) => n + e[k], 0);
  const byGroup = groups
    .map((g) => ({ group: g, count: inRange.filter((e) => e.group === g).length, replies: sum(inRange.filter((e) => e.group === g), "replies"), leads: sum(inRange.filter((e) => e.group === g), "leads") }))
    .filter((g) => g.count)
    .sort((a, b) => b.count - a.count);
  const byType = TYPES.map((k) => {
    const xs = inRange.filter((e) => e.type === k);
    return { type: k, count: xs.length, repliesEach: xs.length ? Math.round((sum(xs, "replies") / xs.length) * 10) / 10 : 0, leads: sum(xs, "leads") };
  }).filter((x) => x.count);
  const top = [...inRange].filter((e) => e.leads || e.replies).sort((a, b) => b.leads - a.leads || b.replies - a.replies).slice(0, 5);
  const noReplies = inRange.filter((e) => !e.replies && e.day < today).slice(0, 5);
  // This week's daily goals: each responsibility counting this list, Monday to Friday.
  const monday = mondayOf(today);
  const goals = db.work.tasks
    .all(orgId)
    .map((t) => ({ t, r: parse<Repeat | null>(t.repeat, null) }))
    .filter((x) => x.r?.goal?.type === "activity" && x.r.goal.source?.listId === listId);
  const seen = new Set<string>();
  const series = goals.filter((x) => {
    const k = `${x.r!.sid ?? x.t.name}:${parse<Assignee[]>(x.t.assignees, [])[0]?.id ?? 0}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // A day's goals: each person's goal for the day against what they logged.
  // Each goal counts from the day its series started, so days before the template existed aren't missed.
  const startOf = new Map(series.map((x) => [x, goals.filter((g) => (g.r!.sid ?? g.t.name) === (x.r!.sid ?? x.t.name)).map((g) => dayIn(g.t.createdAt, tz)).sort()[0] ?? today]));
  const dayGoals = (d: string) =>
    series
      .map((x) => {
        const who = parse<Assignee[]>(x.t.assignees, []).find((a) => a.type === "user");
        if (!who || d < startOf.get(x)! || !(x.r!.days ?? [1, 2, 3, 4, 5]).includes(new Date(`${d}T12:00:00Z`).getUTCDay())) return null;
        const have = entries.filter((e) => e.day === d && e.type === x.r!.goal!.source!.value && e.byId === who.id).length;
        return { label: x.t.name, who: who.name, have, need: x.r!.goal!.count ?? 1 };
      })
      .filter(Boolean) as { label: string; who: string; have: number; need: number }[];
  const stateOf = (d: string, items: { have: number; need: number }[]) => (d > today ? "ahead" : d === today ? "today" : !items.length ? "none" : items.every((x) => x.have >= x.need) ? "met" : "missed");
  const week = [0, 1, 2, 3, 4].map((i) => addDaysYmd(monday, i)).map((d) => {
    const items = dayGoals(d);
    return { day: d, items, state: stateOf(d, items) };
  });
  // Days the goal was met in the range (past days that had a goal).
  let daysMet = 0;
  let daysCounted = 0;
  for (let d = from; d < today; d = addDaysYmd(d, 1)) {
    const st = stateOf(d, dayGoals(d));
    if (st === "met") daysMet++;
    if (st === "met" || st === "missed") daysCounted++;
  }
  return {
    list: { id: list.id, name: list.name },
    canLog: LEVEL_RANK[level] >= LEVEL_RANK.edit && v.kind === "member",
    today,
    range,
    groups,
    entries: entries.slice(0, 300),
    stats: { count: inRange.length, replies: sum(inRange, "replies"), leads: sum(inRange, "leads"), demos: inRange.filter((e) => e.demo).length, daysMet, daysCounted },
    byGroup,
    byType,
    top,
    noReplies,
    week,
    fields: cfg.f,
  };
}
