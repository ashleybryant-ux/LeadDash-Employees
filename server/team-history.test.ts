import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import type { PjTask } from "../drizzle/schema";
import { day, history, logCount, responsibility } from "./work/pjRespHistory";

const at = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00-06:00`);
const NOW = at("2026-12-21", "14:00");

/** Juniper Row Therapy: Dana has a recording link to add each day and two calls to book. */
async function team(slug: string) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  await db.updateOrganization(ws.orgId, { timezone: "America/Chicago" } as never);
  const dana = await makeUser(`dana@${slug}.test`, "user", "Dana Ruiz");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
  const row = { orgId: ws.orgId, taskId: null, userId: dana.id, days: [1, 2, 3, 4, 5], dueBy: "17:00", remindAt: null, tell: "none" as const, source: null };
  await me.pj.saveTeam({ rows: [{ ...row, name: "Demo Call Practice", goalType: "link", count: 1 }, { ...row, name: "Calls Booked", goalType: "count", count: 2 }] });
  const tasks = db.work.tasks.all(ws.orgId);
  const link = tasks.find((t) => t.name === "Demo Call Practice")!;
  const calls = tasks.find((t) => t.name === "Calls Booked")!;
  const field = (t: PjTask) => JSON.parse(t.repeat).required[0] as string;
  // Today is Monday, Dec 21, 2026: both are due and open.
  db.work.tasks.update(ws.orgId, link.id, { dueDate: "2026-12-21" });
  db.work.tasks.update(ws.orgId, calls.id, { dueDate: "2026-12-21", fields: JSON.stringify({ [field(calls)]: 1 }) });
  const past = (t: PjTask, dueDate: string, closedAt: Date | null, value: unknown) => {
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = t;
    return db.work.tasks.insert({ ...rest, dueDate, closedAt, fields: JSON.stringify(value === null ? {} : { [field(t)]: value }) } as never) as PjTask;
  };
  const fri = past(link, "2026-12-18", at("2026-12-18", "15:00"), "https://example.com/recording-dec-18");
  const thu = past(link, "2026-12-17", at("2026-12-18", "08:15"), "https://example.com/recording-dec-17");
  const wed = past(link, "2026-12-16", null, null);
  past(calls, "2026-12-18", at("2026-12-18", "16:20"), 2);
  return { ...ws, me, dana, link, calls, fri, thu, wed };
}

describe("Team Responsibilities: History and a responsibility's page", () => {
  it("lists one person's month by day with done, late, missed and due today, and every mark carries its task", async () => {
    const { orgId, owner, dana, link, fri, thu, wed } = await team("hist-a");
    const h = await history(owner.id, orgId, {}, NOW);
    expect(h.people).toEqual([{ id: dana.id, name: "Dana Ruiz" }]);
    expect(h.month).toBe("2026-12");
    expect(h.months[0]).toEqual({ v: "2026-12", label: "December 2026" });
    expect(h.tasks.map((t) => t.name)).toEqual(["Calls Booked", "Demo Call Practice"]);
    const col = h.tasks.find((t) => t.name === "Demo Call Practice")!;
    expect(col).toMatchObject({ done: 2, of: 3 });
    expect(h.days.map((d) => d.label)).toEqual(["Mon, Dec 21, 2026", "Fri, Dec 18, 2026", "Thu, Dec 17, 2026", "Wed, Dec 16, 2026"]);
    expect(h.days[0].cells[col.sid]).toMatchObject({ taskId: link.id, state: "open" });
    expect(h.days[1].cells[col.sid]).toMatchObject({ taskId: fri.id, state: "done", link: "https://example.com/recording-dec-18", line: "Link added, completed 3:00 PM" });
    expect(h.days[2].cells[col.sid]).toMatchObject({ taskId: thu.id, state: "late", line: "Link added, completed Dec 18, 2026 at 8:15 AM" });
    expect(h.days[3].cells[col.sid]).toMatchObject({ taskId: wed.id, state: "missed", link: null });
    // Calls Booked was not due on the days it has no task for.
    expect(h.days[3].cells[h.tasks[0].sid]).toBeNull();
    expect(h.cards).toEqual({ days: 2, onTime: 2, decided: 4, late: 1, missed: 1 });
  });

  it("gives a responsibility its own page: each day, its link, the feedback and comments, in one month or all of them", async () => {
    const { orgId, owner, me, link, fri, wed } = await team("hist-b");
    await me.pj.feedback({ organizationId: orgId, taskId: fri.id, body: "Strong open." });
    await me.pj.comment({ organizationId: orgId, taskId: fri.id, body: "Ask about their current system first.", fileIds: [] });
    const p = await responsibility(owner.id, orgId, fri.id, null, NOW);
    // It stands on its earliest open day, the same task the Responsibilities tab edits.
    expect(p).toMatchObject({ name: "Demo Call Practice", taskId: wed.id, ended: false, dueBy: "5:00 PM", goal: null, chart: null, log: null });
    expect(p.person?.name).toBe("Dana Ruiz");
    expect(p.days.map((d) => [d.label, d.state, d.completed, d.link])).toEqual([
      ["Mon, Dec 21, 2026", "open", "Not completed", null],
      ["Fri, Dec 18, 2026", "done", "3:00 PM", "https://example.com/recording-dec-18"],
      ["Thu, Dec 17, 2026", "late", "Dec 18, 2026 at 8:15 AM", "https://example.com/recording-dec-17"],
      ["Wed, Dec 16, 2026", "missed", "Not completed", null],
    ]);
    expect(p.days[1].comments).toBe(2);
    expect(p.days[1].feedback).toMatch(/^Sent [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    expect(p.days[2].feedback).toBe("None yet");
    expect(p.days[3].feedback).toBe("");
    expect(p.cards).toEqual({ total: 2, onTime: 1, decided: 3, late: 1, missed: 1 });
    expect(p.months.at(-1)).toEqual({ v: "all", label: "All Months" });
    expect((await responsibility(owner.id, orgId, link.id, "all", NOW)).days).toHaveLength(4);

    const d = await day(owner.id, orgId, fri.id);
    expect(d.comments.map((c) => c.body)).toEqual(["Feedback: Strong open.", "Ask about their current system first."]);
    expect(d.comments[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("logs one more toward today's count with a few words, and the Log lists it", async () => {
    const { orgId, owner, calls } = await team("hist-c");
    const before = await responsibility(owner.id, orgId, calls.id, null, NOW);
    expect(before).toMatchObject({ goal: 2, canLog: true, log: [] });
    expect(before.days[0]).toMatchObject({ have: 1, need: 2, state: "open" });
    expect(before.chart).toEqual([{ label: "Dec 18", n: 2, short: false }, { label: "Dec 21", n: 1, short: true }]);
    const by = { type: "user" as const, id: owner.id, name: "Owner" };
    expect(await logCount(owner.id, orgId, calls.id, "Demo call booked with Harbor Lane Counseling", by, NOW)).toEqual({ taskId: calls.id, count: 2 });
    const after = await responsibility(owner.id, orgId, calls.id, null, NOW);
    expect(after.days[0]).toMatchObject({ have: 2, need: 2 });
    expect(after.log).toHaveLength(1);
    expect(after.log![0]).toMatchObject({ taskId: calls.id, label: "Mon, Dec 21, 2026", text: "Demo call booked with Harbor Lane Counseling" });
    expect(after.cards.total).toBe(4);
    await expect(logCount(owner.id, orgId, calls.id, "  ", by, NOW)).rejects.toThrow(/Write what/);
  });

  it("is for the workspace's owners and admins only, and never reads another workspace's task", async () => {
    const { orgId, dana, fri, calls } = await team("hist-d");
    const other = await team("hist-e");
    await expect(caller(dana).pj.teamHistory({ organizationId: orgId })).rejects.toThrow();
    await expect(history(dana.id, orgId, {}, NOW)).rejects.toThrow(/owners and admins/);
    await expect(responsibility(dana.id, orgId, fri.id, null, NOW)).rejects.toThrow(/owners and admins/);
    await expect(day(dana.id, orgId, fri.id)).rejects.toThrow(/owners and admins/);
    await expect(logCount(dana.id, orgId, calls.id, "x", { type: "user", id: dana.id, name: "Dana Ruiz" }, NOW)).rejects.toThrow(/owners and admins/);
    // Another workspace's owner, and another workspace's task id.
    await expect(history(other.owner.id, orgId, {}, NOW)).rejects.toThrow(/owners and admins/);
    await expect(responsibility(other.owner.id, other.orgId, fri.id, null, NOW)).rejects.toThrow(/isn't in this workspace/);
    await expect(day(other.owner.id, other.orgId, fri.id)).rejects.toThrow(/isn't in this workspace/);
  });
});
