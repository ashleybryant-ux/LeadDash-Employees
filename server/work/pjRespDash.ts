import * as db from "../db";
import { partsIn } from "../employees/schedule";
import type { PjTask } from "../../drizzle/schema";
import { todayYmd, zoneOf } from "./goals";
import { clock } from "./pjDaily";
import { addDaysYmd, fmtYmd, parse, type Assignee, type Repeat } from "./projects";
import { managed, overview } from "./pjResp";
import { daysFor, statusFor } from "./ehrDay";

/**
 * Team Responsibilities, Dashboard tab (2026-12-21): for every workspace the
 * signed-in person owns or runs as an admin, what each person has done today,
 * what is past due right now, and how the days in a span went.
 *
 * - A daily responsibility counts as done for its day when it was completed
 *   on or before that day (the person's own time zone). A day that ended with
 *   it open is missed, even when it was completed later.
 * - LeadDash EHR Tasks come from what ehrDay.ts wrote down each day, so they
 *   reach back only to the day that started (2026-12-21).
 * - Task names, times and counts only. No client is named and nothing from a
 *   chart is read here.
 */

export const RANGES = ["today", "week", "month", "90"] as const;
export type Range = (typeof RANGES)[number];

const weekdayOf = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
};
const mondayOf = (ymd: string) => addDaysYmd(ymd, -((weekdayOf(ymd) + 6) % 7));
const shortDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
};
const hmIn = (at: Date, tz: string) => {
  const p = partsIn(at, tz);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
};

type Day = { due: number; done: number };
type TaskLine = { /** The responsibility's task, when it is one (opens its page). */ taskId?: number; name: string; due: string; state: "done" | "late" | "open" | "off"; text: string; detail: string; /** A LeadDash EHR task with items to list (ehrDay.itemsFor). */ ehr?: string; /** When it was started and completed today, if it was. */ startedAt?: string | null; completedAt?: string | null };
type Person = {
  key: string; orgId: number; orgName: string; userId: number; name: string;
  today: { done: number; total: number }; pastDue: number;
  /** In the span, through today: how many were due, done on their day, missed, and decided (done or missed). */
  due: number; done: number; missed: number; onTime: number; decided: number;
  days: Map<string, Day>; tasks: TaskLine[];
};

export async function dashboard(userId: number, range: Range, now = new Date(), only?: number) {
  const orgs = await managed(userId, only);
  const me = await db.getUserById(userId);
  const viewTz = me?.timezone || (orgs[0] ? await zoneOf(orgs[0].id) : "America/Chicago");
  const today = todayYmd(viewTz, now);
  const from = range === "today" ? today : range === "week" ? mondayOf(today) : range === "month" ? `${today.slice(0, 8)}01` : addDaysYmd(today, -89);
  const to = range === "week" ? addDaysYmd(from, 6) : today;

  const people = new Map<string, Person>();
  const person = (orgId: number, orgName: string, id: number, name: string) => {
    const key = `${orgId}:${id}`;
    if (!people.has(key)) people.set(key, { key, orgId, orgName, userId: id, name, today: { done: 0, total: 0 }, pastDue: 0, due: 0, done: 0, missed: 0, onTime: 0, decided: 0, days: new Map(), tasks: [] });
    return people.get(key)!;
  };
  const addDay = (p: Person, day: string, due: number, done: number) => {
    const d = p.days.get(day) ?? { due: 0, done: 0 };
    p.days.set(day, { due: d.due + due, done: d.done + done });
  };

  // Today, from the same reading the Responsibilities tab shows.
  const ov = await overview(userId, only);
  for (const s of ov.sections) {
    const p = person(s.orgId, s.orgName, s.userId, s.name);
    const hm = hmIn(now, s.tz);
    p.today.done += s.done;
    p.today.total += s.total;
    for (const r of s.rows) {
      const late = r.state === "late" || ((r.state === "short" || r.state === "need") && hm >= r.dueBy);
      if (late) p.pastDue++;
      p.tasks.push({
        taskId: r.taskId,
        name: r.name,
        due: clock(r.dueBy),
        state: r.state === "done" ? "done" : r.state === "off" ? "off" : late ? "late" : "open",
        text: r.state === "done" ? "Done" : r.state === "off" ? "Not due today" : late ? "Past due" : `Due ${clock(r.dueBy)}`,
        detail: r.state === "done" || r.state === "off" ? "" : r.today.replace(/^Late, /, "").replace(/^./, (c) => c.toUpperCase()),
        startedAt: r.startedAt,
        completedAt: r.completedAt,
      });
    }
  }

  for (const o of orgs) {
    const orgTz = await zoneOf(o.id);
    const members = await db.listMembers(o.id);
    const nameOf = (id: number) => {
      const m = members.find((x) => x.userId === id);
      return m?.name || m?.email || "Team member";
    };
    const zones = new Map<number, string>();
    const zoneFor = async (id: number) => {
      if (!zones.has(id)) zones.set(id, (await db.getUserById(id))?.timezone || orgTz);
      return zones.get(id)!;
    };

    // Daily responsibilities: one task for each day of each series.
    for (const t of db.work.tasks.all(o.id) as PjTask[]) {
      if (t.parentId || !t.repeat || !t.dueDate || t.dueDate < from || t.dueDate > to) continue;
      const r = parse<Repeat | null>(t.repeat, null);
      if (!r?.goal) continue;
      const who = parse<Assignee[]>(t.assignees, []).find((a) => a.type === "user");
      if (!who || !members.some((m) => m.userId === who.id)) continue;
      const tz = await zoneFor(who.id);
      const pToday = todayYmd(tz, now);
      if (t.dueDate > pToday) continue;
      const p = person(o.id, o.name, who.id, nameOf(who.id));
      const closedDay = t.closedAt ? todayYmd(tz, new Date(t.closedAt)) : null;
      const onDay = !!closedDay && closedDay <= t.dueDate;
      const missed = t.dueDate < pToday && !onDay;
      p.due++;
      if (onDay) p.done++;
      if (missed) p.missed++;
      if (onDay) p.onTime++;
      if (onDay || missed) p.decided++;
      addDay(p, t.dueDate, 1, onDay ? 1 : 0);
    }

    // LeadDash EHR Tasks: today as it stands, and each day written down before it.
    const st = await statusFor(o.id, now);
    if (st.assigned && st.userId && members.some((m) => m.userId === st.userId)) {
      const p = person(o.id, o.name, st.userId, nameOf(st.userId));
      const orgToday = todayYmd(orgTz, now);
      p.today.done += st.done;
      p.today.total += st.total;
      p.pastDue += st.late;
      p.tasks.push(...st.tasks);
      if (st.total && orgToday >= from && orgToday <= to) {
        p.due += st.total;
        p.done += st.done;
        p.onTime += st.done;
        p.decided += st.done;
        addDay(p, orgToday, st.total, st.done);
      }
      for (const d of daysFor(o.id, from, to, orgTz)) {
        if (d.day >= orgToday || d.by !== st.userId) continue;
        p.due += d.due;
        p.done += d.done;
        p.missed += d.due - d.done;
        p.onTime += d.onTime;
        p.decided += d.due;
        addDay(p, d.day, d.due, d.done);
      }
    }
  }

  // The chart's columns: each day of a week, or each week of a longer span. Weekend days show only when something was due.
  const list = Array.from(people.values()).sort((a, b) => a.orgName.localeCompare(b.orgName) || a.name.localeCompare(b.name));
  const byWeek = range === "month" || range === "90";
  const columns: { key: string; label: string; future: boolean; today: boolean }[] = [];
  if (range !== "today") {
    for (let d = from; d <= to; d = addDaysYmd(d, 1)) {
      const weekend = weekdayOf(d) === 0 || weekdayOf(d) === 6;
      if (weekend && !list.some((p) => p.days.has(d))) continue;
      const key = byWeek ? mondayOf(d) : d;
      if (columns.some((c) => c.key === key)) continue;
      columns.push({ key, label: byWeek ? `Week of ${fmtYmd(key)}` : shortDay(d), future: !byWeek && d > today, today: !byWeek && d === today });
    }
  }
  return {
    range,
    today: fmtYmd(today),
    // A week reads Monday to Friday unless something was due on the weekend.
    span: `${fmtYmd(from)} to ${fmtYmd(range === "week" && columns.length ? columns[columns.length - 1].key : to)}`,
    columns,
    people: list.map((p) => ({
      key: p.key, orgId: p.orgId, orgName: p.orgName, userId: p.userId, name: p.name, today: p.today, pastDue: p.pastDue,
      due: p.due, done: p.done, missed: p.missed, onTime: p.onTime, decided: p.decided,
      bars: columns.map((c) => {
        let due = 0;
        let done = 0;
        for (const [day, v] of Array.from(p.days.entries())) if ((byWeek ? mondayOf(day) : day) === c.key) { due += v.due; done += v.done; }
        return { due, done };
      }),
      tasks: p.tasks,
    })),
  };
}
