import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { PjTask } from "../../drizzle/schema";
import { todayYmd, zoneOf } from "./goals";
import { LEVEL_RANK, mustMember, visibleLists, type Viewer } from "./pjAccess";
import { activity, addLink, createTask, parse, removeTask, statusesOf, updateTask, type Actor, type Assignee, type CheckItem } from "./projects";

/**
 * The rest of Home in Project Management (2026-12-22): what the person
 * completed and handed to others, their private notes, and the AI Team page
 * (what waits on a person, what each employee is on, what they finished).
 * Also the task menu's Duplicate, Follow-up and Merge.
 */

export const RANGES = ["today", "week", "month"] as const;
export type Range = (typeof RANGES)[number];

const who = (t: PjTask) => parse<Assignee[]>(t.assignees, []);
const dayIn = (d: Date | string, tz: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: tz });

/** The first day of the range: today, the Sunday that starts this week, or the first of this month. */
export function rangeStart(range: Range, today: string) {
  if (range === "today") return today;
  if (range === "month") return `${today.slice(0, 8)}01`;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

/** The name a greeting uses: the first name, past a title such as Dr. or Mrs. */
export function firstName(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const rest = parts.filter((p, i) => !(i === 0 && /^(dr|mr|mrs|ms|miss|mx|prof|rev)\.?$/i.test(p)));
  return (rest[0] ?? parts[0] ?? "").replace(/,$/, "");
}

const NOTE_KEY = "home-note";
const NOTE_MAX = 5000;

/** What Home shows beside the person's own tasks. Only their own completed tasks, the tasks they gave to others, and their own note. */
export async function extras(orgId: number, v: Viewer, range: Range) {
  mustMember(v);
  if (v.kind !== "member") throw new TRPCError({ code: "FORBIDDEN", message: "Sign in to see that." });
  const tz = (await db.getUserById(v.userId))?.timezone || (await zoneOf(orgId));
  const today = todayYmd(tz);
  const from = rangeStart(range, today);
  const records = (await import("./pjActivity")).activityListIds(orgId);
  const vis = visibleLists(orgId, v).filter((x) => !records.has(x.list.id));
  const lists = new Map(vis.map((x) => [x.list.id, x.list]));
  const all = db.work.tasks.all(orgId).filter((t) => lists.has(t.listId) && !t.parentId);
  const mine = (t: PjTask) => who(t).some((a) => a.type === "user" && a.id === v.userId);
  const row = (t: PjTask) => ({ id: t.id, name: t.name, listId: t.listId, listName: lists.get(t.listId)!.name, dueDate: t.dueDate, closedAt: t.closedAt ? new Date(t.closedAt).toISOString() : null, assignees: who(t) });
  const done = all.filter((t) => t.closedAt && mine(t)).sort((a, b) => new Date(b.closedAt!).getTime() - new Date(a.closedAt!).getTime());
  const inRange = done.filter((t) => dayIn(t.closedAt!, tz) >= from);
  // People with open work in the lists this person can see, themselves included.
  const working = new Set<number>();
  for (const t of all) if (!t.closedAt) for (const a of who(t)) if (a.type === "user") working.add(a.id);
  // Tasks this person made for somebody else. The maker is kept by name, so a namesake's tasks would show too.
  const given = all
    .filter((t) => !t.closedAt && t.createdBy === v.name && who(t).length > 0 && !mine(t))
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.id - b.id);
  const note = db.work.prefs.where(orgId, "userId", v.userId).find((p) => p.key === NOTE_KEY)?.value ?? "";
  const manager = v.role === "owner" || v.role === "admin";
  return {
    today,
    first: firstName(v.name),
    completedCount: inRange.length,
    peopleWorking: working.size,
    completed: done.slice(0, 20).map(row),
    assigned: { rows: given.slice(0, 8).map(row), total: given.length },
    note,
    /** How many things the AI team has waiting on a person. Owners and admins only: the queue is theirs to decide. */
    aiNeed: manager ? (await (await import("../employees/desk")).queue(orgId)).length : 0,
    manager,
  };
}

/** The person's private note on Home. Kept for them alone in this workspace. */
export function saveNote(orgId: number, v: Viewer, text: string) {
  if (v.kind !== "member") throw new TRPCError({ code: "FORBIDDEN", message: "Sign in to keep a note." });
  const value = text.slice(0, NOTE_MAX);
  const row = db.work.prefs.where(orgId, "userId", v.userId).find((p) => p.key === NOTE_KEY);
  if (row) db.work.prefs.update(orgId, row.id, { value });
  else db.work.prefs.insert({ organizationId: orgId, userId: v.userId, key: NOTE_KEY, value });
  return { note: value };
}

/**
 * The AI Team page: what waits on a person (the same queue as Decisions),
 * what each employee is working on, and what they finished in the range.
 * Task names, employee names and times only.
 */
export async function aiTeam(orgId: number, v: Viewer, range: Range, may: (who: string) => boolean) {
  mustMember(v);
  const tz = (v.kind === "member" ? (await db.getUserById(v.userId))?.timezone : null) || (await zoneOf(orgId));
  const today = todayYmd(tz);
  const from = rangeStart(range, today);
  const desk = await import("../employees/desk");
  await desk.syncFromNora(orgId).catch(() => null);
  const emps = (await db.listEmployeesByOrg(orgId)).filter((e) => e.status !== "paused");
  const empOf = new Map(emps.map((e) => [e.id, e]));
  const vis = visibleLists(orgId, v);
  const lists = new Map(vis.map((x) => [x.list.id, x.list]));
  const all = db.work.tasks.all(orgId).filter((t) => lists.has(t.listId) && !t.parentId);
  const empsOn = (t: PjTask) => who(t).filter((a) => a.type === "employee" && empOf.has(a.id));
  const person = (a: Assignee) => ({ id: a.id, name: empOf.get(a.id)!.name, kind: empOf.get(a.id)!.kind as string, avatar: empOf.get(a.id)!.avatar ?? null });
  const working = all
    .filter((t) => !t.closedAt && empsOn(t).length > 0 && statusesOf(lists.get(t.listId)!).find((s) => s.name === t.status)?.type === "active")
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 50)
    .map((t) => ({ id: t.id, name: t.name, listName: lists.get(t.listId)!.name, employees: empsOn(t).map(person), since: new Date(t.startedAt ?? t.updatedAt).toISOString() }));
  const done = all
    .filter((t) => t.closedAt && empsOn(t).length > 0 && dayIn(t.closedAt, tz) >= from)
    .sort((a, b) => new Date(b.closedAt!).getTime() - new Date(a.closedAt!).getTime())
    .slice(0, 100)
    .map((t) => ({ id: t.id, name: t.name, listName: lists.get(t.listId)!.name, employees: empsOn(t).map(person), at: new Date(t.closedAt!).toISOString() }));
  const need = (await desk.queue(orgId)).map((d) => ({
    key: d.key,
    source: d.source,
    id: d.id,
    title: d.title,
    why: d.why,
    from: d.from,
    project: d.project,
    link: d.link,
    urgency: d.urgency,
    dueAt: d.dueAt ? d.dueAt.toISOString() : null,
    hasOptions: d.options.length > 0,
    canDecide: may(d.who),
  }));
  return { today, need, working, done, employees: emps.map((e) => ({ id: e.id, name: e.name })) };
}

// ==========================================
// The task menu: Duplicate, Follow-up, Merge
// ==========================================

/** A copy of a task in the same list: its details, checklist (unticked) and subtasks. Comments, files, time and the repeat stay with the original. */
export async function duplicateTask(orgId: number, id: number, by: Actor) {
  const t = db.work.tasks.get(orgId, id);
  if (!t) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't here." });
  const list = db.work.lists.get(orgId, t.listId)!;
  const open = statusesOf(list)[0].name;
  const copy = (x: PjTask, parentId: number | null, name: string) =>
    createTask(
      orgId,
      {
        listId: x.listId,
        parentId,
        name,
        description: x.description,
        status: open,
        priority: x.priority,
        startDate: x.startDate,
        dueDate: x.dueDate,
        timeEstimate: x.timeEstimate,
        tags: parse<string[]>(x.tags, []),
        assignees: who(x),
        watchers: parse<Assignee[]>(x.watchers, []),
        fields: parse<Record<string, unknown>>(x.fields, {}),
        checklist: parse<CheckItem[]>(x.checklist, []).map((c) => ({ text: c.text, done: false })),
        goalId: x.goalId,
      },
      by,
      { quiet: true, noNotice: true }
    );
  const made = await copy(t, t.parentId, `${t.name} (copy)`.slice(0, 300));
  for (const s of db.work.tasks.where(orgId, "parentId", id).sort((a, b) => a.sort - b.sort || a.id - b.id)) await copy(s, made.id, s.name);
  activity(orgId, made.id, by, `${by.name} made this as a copy of "${t.name}"`);
  return { id: made.id };
}

/** A follow-up: a new task in the same list for the same people, linked to the one it follows. */
export async function followUp(orgId: number, id: number, by: Actor) {
  const t = db.work.tasks.get(orgId, id);
  if (!t) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't here." });
  const made = await createTask(orgId, { listId: t.listId, name: `Follow up: ${t.name}`.slice(0, 300), assignees: who(t), goalId: t.goalId }, by, { quiet: true });
  addLink(orgId, made.id, t.id, "link", by);
  activity(orgId, made.id, by, `${by.name} made this to follow up on "${t.name}"`);
  return { id: made.id };
}

/**
 * Two tasks that are the same work become one. The task kept takes the
 * other's comments, files, time, subtasks, links, people and tags, and the
 * other's description is added below its own. Then the other is removed.
 */
export async function mergeTasks(orgId: number, keepId: number, otherId: number, by: Actor) {
  const keep = db.work.tasks.get(orgId, keepId);
  const other = db.work.tasks.get(orgId, otherId);
  if (!keep || !other) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't here." });
  if (keep.id === other.id) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a different task to merge." });
  if (keep.parentId === other.id || other.parentId === keep.id) throw new TRPCError({ code: "BAD_REQUEST", message: "A task can't be merged with its own subtask." });
  for (const c of db.work.comments.where(orgId, "taskId", other.id)) db.work.comments.update(orgId, c.id, { taskId: keep.id });
  for (const f of db.work.files.all(orgId).filter((x) => x.itemType === "task" && x.itemId === other.id)) db.work.files.update(orgId, f.id, { itemId: keep.id });
  for (const e of db.work.time.where(orgId, "taskId", other.id)) db.work.time.update(orgId, e.id, { taskId: keep.id });
  for (const s of db.work.tasks.where(orgId, "parentId", other.id)) db.work.tasks.update(orgId, s.id, { parentId: keep.id, listId: keep.listId });
  const links = db.work.links.all(orgId);
  const has = (a: number, b: number, kind: string) => links.some((l) => l.kind === kind && l.taskId === a && l.otherId === b);
  for (const l of links.filter((x) => x.taskId === other.id || x.otherId === other.id)) {
    const a = l.taskId === other.id ? keep.id : l.taskId;
    const b = l.otherId === other.id ? keep.id : l.otherId;
    // A link between the two, or one the kept task already has, goes away with the other task.
    if (a === b || has(a, b, l.kind)) db.work.links.remove(orgId, l.id);
    else db.work.links.update(orgId, l.id, { taskId: a, otherId: b });
  }
  const same = (x: Assignee, y: Assignee) => x.type === y.type && x.id === y.id && x.name === y.name;
  const join = (a: Assignee[], b: Assignee[]) => [...a, ...b.filter((y) => !a.some((x) => same(x, y)))];
  const description = other.description.trim() ? [keep.description.trim(), `From "${other.name}":\n${other.description.trim()}`].filter(Boolean).join("\n\n") : keep.description;
  await updateTask(
    orgId,
    keep.id,
    {
      description,
      assignees: join(who(keep), who(other)).slice(0, 20),
      watchers: join(parse<Assignee[]>(keep.watchers, []), parse<Assignee[]>(other.watchers, [])).slice(0, 30),
      tags: Array.from(new Set([...parse<string[]>(keep.tags, []), ...parse<string[]>(other.tags, [])])).slice(0, 20),
      checklist: [...parse<CheckItem[]>(keep.checklist, []), ...parse<CheckItem[]>(other.checklist, [])].slice(0, 100),
      ...(keep.dueDate ? {} : { dueDate: other.dueDate }),
    },
    by,
    { quiet: true }
  );
  removeTask(orgId, other.id);
  activity(orgId, keep.id, by, `${by.name} merged "${other.name}" into this task`);
  return { id: keep.id };
}

/** Lists this person may put a task in, for the task menu's Move to List. */
export function movableLists(orgId: number, v: Viewer) {
  const folders = new Map(db.work.folders.all(orgId).map((f) => [f.id, f.name]));
  return visibleLists(orgId, v)
    .filter((x) => LEVEL_RANK[x.level] >= LEVEL_RANK.edit && !x.list.archivedAt)
    .map((x) => ({ id: x.list.id, name: x.list.name, folderName: x.list.folderId ? folders.get(x.list.folderId) ?? null : null }));
}
