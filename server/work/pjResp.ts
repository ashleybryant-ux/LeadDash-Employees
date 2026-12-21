import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { PjList, PjTask } from "../../drizzle/schema";
import { todayYmd, zoneOf } from "./goals";
import { addDaysYmd, addField, createTask, fieldsOf, parse, removeTask, saveList, updateTask, type Actor, type Assignee, type Goal, type Repeat } from "./projects";

/**
 * Team Responsibilities (2026-12-18): every person's daily responsibilities
 * and goals on one page, across every workspace the signed-in person owns or
 * runs as an admin, read with one Edit for all of it.
 *
 * Each row is a repeating task (one series, kept together by its sid). Saving
 * changes the open task of the series (its name, person, goal, days, times),
 * makes a new series, or ends one. The tasks live in each workspace's
 * "Daily Responsibilities" list, made when the first one is added.
 *
 * Only workspaces where the person is an owner or admin member are read or
 * changed; LeadDash staff's support access to every workspace doesn't count.
 */

export const LIST_NAME = "Daily Responsibilities";
type GoalType = Goal["type"];
const FIELD_FOR: Partial<Record<GoalType, { name: string; type: "website" | "files" | "text" | "number" }>> = {
  link: { name: "Link", type: "website" },
  file: { name: "File", type: "files" },
  text: { name: "Update", type: "text" },
  count: { name: "Count", type: "number" },
};

export type Row = {
  orgId: number;
  taskId: number | null;
  remove?: boolean;
  name: string;
  userId: number;
  goalType: GoalType;
  count: number;
  source?: { listId: number; value: string } | null;
  days: number[];
  dueBy: string;
  remindAt: string | null;
  tell: "none" | "missed" | "done" | "both";
};

/** The workspaces this person runs (owner or admin member). */
/** The workspaces this person runs. With `only`, just that one: each business keeps its own Team Responsibilities (2026-12-21). */
export async function managed(userId: number, only?: number) {
  const orgs = (await db.listOrganizationsForUser(userId)).filter((o) => !only || o.id === only);
  const out: { id: number; name: string }[] = [];
  for (const o of orgs) {
    const m = await db.getOrganizationMembership(o.id, userId);
    if (m && (m.role === "owner" || m.role === "admin")) out.push({ id: o.id, name: o.name });
  }
  return out;
}
async function mustManage(orgId: number, userId: number) {
  const m = await db.getOrganizationMembership(orgId, userId);
  if (!m || (m.role !== "owner" && m.role !== "admin")) throw new TRPCError({ code: "FORBIDDEN", message: "Only owners and admins can change responsibilities." });
}

const user = (t: PjTask) => parse<Assignee[]>(t.assignees, []).find((a) => a.type === "user") ?? null;
const sidOf = (t: PjTask) => parse<Repeat | null>(t.repeat, null)?.sid ?? `t${t.id}`;
const newSid = () => `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/** Each series' task that stands for it now: its open one (earliest), else its newest. */
function currentOf(orgId: number) {
  const bySid = new Map<string, PjTask[]>();
  for (const t of db.work.tasks.all(orgId)) {
    if (t.parentId || !t.repeat) continue;
    const r = parse<Repeat | null>(t.repeat, null);
    if (!r?.goal) continue;
    const k = sidOf(t);
    bySid.set(k, [...(bySid.get(k) ?? []), t]);
  }
  return Array.from(bySid.values()).map((ts) => {
    const open = ts.filter((t) => !t.closedAt).sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || a.id - b.id);
    return open[0] ?? ts.sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? "") || b.id - a.id)[0];
  });
}

/** The page: a section per person per workspace, with today's progress on each row. */
export async function overview(userId: number, only?: number) {
  const daily = await import("./pjDaily");
  const act = await import("./pjActivity");
  const orgs = await managed(userId, only);
  const workspaces = [];
  const sections = [];
  for (const o of orgs) {
    const orgTz = await zoneOf(o.id);
    const members = (await db.listMembers(o.id)).filter((m) => m.role === "owner" || m.role === "admin" || m.role === "member");
    const people = await Promise.all(members.map(async (m) => ({ id: m.userId, name: m.name || m.email, tz: (await db.getUserById(m.userId))?.timezone || null })));
    workspaces.push({ orgId: o.id, name: o.name, people: people.map((p) => ({ id: p.id, name: p.name })), sources: act.activityLists(o.id) });
    const rows = [];
    for (const t of currentOf(o.id)) {
      const r = parse<Repeat>(t.repeat, {} as Repeat);
      const who = user(t);
      if (!who) continue;
      const p = people.find((x) => x.id === who.id);
      const tz = p?.tz || orgTz;
      const today = todayYmd(tz);
      const list = db.work.lists.get(o.id, t.listId);
      const due = t.dueDate ?? "";
      let todayText: string;
      // The task today's times are read from: this one, or today's finished one when the next is already made.
      let at: typeof t = t;
      let state: "done" | "short" | "need" | "off" | "late";
      if (due > today) {
        // Already done today and the next one is made: today reads done.
        const was = daily.seriesOf(o.id, t).find((x) => x.dueDate === today && x.closedAt);
        const doneToday = !!was;
        if (was) at = was;
        todayText = doneToday ? "Done" : "Not today";
        state = doneToday ? "done" : "off";
      } else if (t.closedAt) {
        todayText = "Done";
        state = "done";
      } else {
        const prog = await daily.goalProgress(o.id, t, r);
        const missing = list ? (await import("./projects")).missingRequired(r, parse<Record<string, unknown>>(t.fields, {}), fieldsOf(o.id, list)) : [];
        if (prog) {
          todayText = `${prog.have} of ${prog.need}`;
          state = "short";
        } else if (missing.length) {
          todayText = `${missing[0]} needed`;
          state = "need";
        } else {
          todayText = "Not done yet";
          state = "short";
        }
        if (due < today) {
          todayText = `Late, ${todayText.toLowerCase()}`;
          state = "late";
        }
      }
      rows.push({
        orgId: o.id,
        taskId: t.id,
        name: t.name,
        userId: who.id,
        goalType: r.goal!.type,
        count: r.goal!.count ?? 1,
        source: r.goal!.source ?? null,
        days: r.days ?? [1, 2, 3, 4, 5],
        dueBy: r.dueBy ?? "17:00",
        remindAt: r.remindAt ?? null,
        tell: r.tell ?? "none",
        today: todayText,
        state,
        startedAt: state === "off" || !at.startedAt ? null : new Date(at.startedAt).toISOString(),
        completedAt: state === "done" && at.closedAt ? new Date(at.closedAt).toISOString() : null,
        listName: list?.name ?? "",
      });
    }
    for (const p of people) {
      const mine = rows.filter((r) => r.userId === p.id).sort((a, b) => a.name.localeCompare(b.name));
      if (!mine.length) continue;
      const counted = mine.filter((r) => r.state !== "off");
      sections.push({ orgId: o.id, orgName: o.name, userId: p.id, name: p.name, tz: p.tz || orgTz, ownTz: !!p.tz, rows: mine, done: counted.filter((r) => r.state === "done").length, total: counted.length });
    }
  }
  return { workspaces, sections };
}

function ensureList(orgId: number): PjList {
  const found = db.work.lists.all(orgId).find((l) => l.name === LIST_NAME && !l.archivedAt);
  if (found) return found;
  return saveList(orgId, { name: LIST_NAME, folderId: null, description: "Daily responsibilities, managed on Team Responsibilities." });
}
function ensureField(orgId: number, list: PjList, type: GoalType) {
  const want = FIELD_FOR[type];
  if (!want) return null;
  const have = fieldsOf(orgId, list).find((f) => f.name === want.name && f.type === want.type);
  return have ? have.id : addField(orgId, { listId: list.id, scope: "list", name: want.name, type: want.type }).id;
}
const nextDay = (from: string, days: number[]) => {
  for (let i = 0; i < 8; i++) {
    const d = addDaysYmd(from, i);
    if (days.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) return d;
  }
  return from;
};
const hm = (s: string | null | undefined) => (s && /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : undefined);

/** Save All: every row that changed, in one go. Each workspace is checked on its own. */
export async function saveRows(userId: number, rows: Row[], by: Actor) {
  let made = 0;
  let changed = 0;
  let removed = 0;
  for (const row of rows) {
    await mustManage(row.orgId, userId);
    const orgId = row.orgId;
    if (row.remove) {
      if (!row.taskId) continue;
      const t = db.work.tasks.get(orgId, row.taskId);
      if (!t) continue;
      const sid = sidOf(t);
      // Its open days go; the finished ones stay as history, and none makes another.
      for (const x of db.work.tasks.all(orgId).filter((x) => x.repeat && sidOf(x) === sid)) {
        if (!x.closedAt) removeTask(orgId, x.id);
        else db.work.tasks.update(orgId, x.id, { repeat: JSON.stringify({ ...parse<Repeat>(x.repeat, {} as Repeat), spawned: true }) });
      }
      removed++;
      continue;
    }
    const m = await db.getOrganizationMembership(orgId, row.userId);
    if (!m) throw new TRPCError({ code: "BAD_REQUEST", message: "Assign each responsibility to someone on that workspace's team." });
    const person = await db.getUserById(row.userId);
    const who: Assignee = { type: "user", id: row.userId, name: person?.name || person?.email || "Team member" };
    const name = row.name.trim().slice(0, 300);
    if (!name) throw new TRPCError({ code: "BAD_REQUEST", message: "Name each responsibility." });
    const days = Array.from(new Set(row.days.filter((d) => d >= 0 && d <= 6))).sort();
    if (!days.length) throw new TRPCError({ code: "BAD_REQUEST", message: `Pick at least one day for ${name}.` });
    if (row.goalType === "activity" && !row.source) throw new TRPCError({ code: "BAD_REQUEST", message: `Pick what ${name} counts.` });
    const current = row.taskId ? db.work.tasks.get(orgId, row.taskId) : null;
    const list = current ? db.work.lists.get(orgId, current.listId)! : ensureList(orgId);
    const fieldId = ensureField(orgId, list, row.goalType);
    const old = current ? parse<Repeat>(current.repeat, {} as Repeat) : null;
    const repeat: Repeat = {
      every: 1,
      unit: "week",
      days,
      mode: "schedule",
      ends: "never",
      keep: { subtasks: false, checklist: true, assignees: true, comments: false },
      made: old?.made ?? 1,
      spawned: old?.spawned ?? false,
      fresh: true,
      required: fieldId ? [fieldId] : [],
      notifyAt: old?.notifyAt ?? "08:00",
      remindAt: hm(row.remindAt),
      dueBy: hm(row.dueBy) ?? "17:00",
      tell: row.tell,
      sid: old?.sid ?? newSid(),
      goal: { type: row.goalType, count: row.count, ...(row.goalType === "activity" && row.source ? { source: row.source } : {}) },
    };
    const tz = person?.timezone || (await zoneOf(orgId));
    const today = todayYmd(tz);
    if (!current) {
      await createTask(orgId, { listId: list.id, name, dueDate: nextDay(today, days), assignees: [who], repeat }, by);
      made++;
      continue;
    }
    const patch: Parameters<typeof updateTask>[2] = { name, repeat };
    const before = user(current);
    if (!before || before.id !== who.id) patch.assignees = [who];
    // An open day that's no longer one of its days moves to the next one.
    if (!current.closedAt && current.dueDate && !days.includes(new Date(`${current.dueDate}T12:00:00Z`).getUTCDay())) patch.dueDate = nextDay(current.dueDate < today ? today : current.dueDate, days);
    await updateTask(orgId, current.id, patch, by);
    // The days still ahead of this series follow the change too.
    for (const x of db.work.tasks.all(orgId).filter((x) => x.id !== current.id && !x.closedAt && x.repeat && sidOf(x) === repeat.sid)) await updateTask(orgId, x.id, { name, repeat: { ...repeat, made: parse<Repeat>(x.repeat, {} as Repeat).made, spawned: parse<Repeat>(x.repeat, {} as Repeat).spawned }, ...(patch.assignees ? { assignees: [who] } : {}) }, by, { quiet: true });
    changed++;
  }
  return { made, changed, removed };
}

