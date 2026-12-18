import { describe, expect, it } from "vitest";
import { caller, makeUser } from "./test/helpers";
import { makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as pj from "./work/projects";
import { dailyTick } from "./work/pjDaily";
import { projectsTicks } from "./work/pjTicks";
import { pingsFor } from "./notify";

/** A workspace with a Daily Responsibilities list, a Recording Link field and Caroline on the team. */
async function setup(slug: string) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  const caroline = await makeUser(`caroline@${slug}.test`, "user", "Caroline Mukirai");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: caroline.id, role: "member" });
  await db.updateOrganization(ws.orgId, { timezone: "America/Chicago" } as never);
  await db.updateUser(caroline.id, { timezone: "Africa/Nairobi" });
  const list = await me.pj.saveList({ organizationId: ws.orgId, name: "Daily Responsibilities", folderId: null });
  await me.pj.addField({ organizationId: ws.orgId, listId: list.id, scope: "list", name: "Recording Link", type: "website" });
  const field = pj.fieldsOf(ws.orgId, db.work.lists.get(ws.orgId, list.id)!).find((f) => f.name === "Recording Link")!;
  const who = { type: "user" as const, id: caroline.id, name: "Caroline Mukirai" };
  const t = await me.pj.create({ organizationId: ws.orgId, listId: list.id, name: "Daily Demo Call Practice", dueDate: "2026-12-18", assignees: [who] });
  const repeat = { every: 1, unit: "week" as const, days: [1, 2, 3, 4, 5], mode: "schedule" as const, ends: "never" as const, keep: { subtasks: false, checklist: true, assignees: true, comments: false }, fresh: true, required: [field.id], notifyAt: "08:00", remindAt: "15:00", tell: "both" as const };
  await me.pj.update({ organizationId: ws.orgId, id: t.id, patch: { repeat } });
  return { ...ws, me, caroline, list, field, t, who, them: caller(caroline) };
}

const newest = (userId: number) => pingsFor(userId, 0).pings.at(-1);

describe("Daily responsibilities", () => {
  it("can't be completed until the required field is filled", async () => {
    const { orgId, them, t, field } = await setup("daily-req");
    await expect(them.pj.update({ organizationId: orgId, id: t.id, patch: { status: "complete" } })).rejects.toThrow("Add the Recording Link before completing this task.");
    const d = await them.pj.task({ organizationId: orgId, id: t.id });
    expect(d.missing).toEqual(["Recording Link"]);
    await them.pj.update({ organizationId: orgId, id: t.id, patch: { fields: { [field.id]: "https://www.loom.com/share/abc123" } } });
    await them.pj.update({ organizationId: orgId, id: t.id, patch: { status: "complete" } });
    const done = await them.pj.task({ organizationId: orgId, id: t.id });
    expect(done.completed?.by).toBe("Caroline Mukirai");
    expect(done.missing).toEqual([]);
  });

  it("makes the next day empty, tells the person at 8:00 AM their time, reminds at 3:00 PM, and tells owners about a missed day", async () => {
    const { orgId, t, caroline, owner, list, field } = await setup("daily-notices");
    // Friday 00:30 in Chicago: Monday's task is made, with no link carried over and no notice yet.
    const assignedBefore = pingsFor(caroline.id, 0).pings.filter((p) => p.title.includes("assigned you")).length;
    await projectsTicks(new Date("2026-12-18T06:30:00Z"));
    const monday = db.work.tasks.where(orgId, "listId", list.id).find((x) => x.id !== t.id)!;
    expect(monday.dueDate).toBe("2026-12-21");
    expect(pj.parse(monday.fields, {})).toEqual({});
    expect(pingsFor(caroline.id, 0).pings.filter((p) => p.title.includes("assigned you")).length).toBe(assignedBefore);
    // That tick was 9:30 AM in Nairobi on Friday: one notice for today's task, and no second one later.
    expect(newest(caroline.id)).toMatchObject({ title: "You have a task today", body: "Daily Demo Call Practice, due Dec 18, 2026" });
    const before = pingsFor(caroline.id, 0).pings.length;
    await dailyTick(orgId, new Date("2026-12-18T07:10:00Z"));
    expect(pingsFor(caroline.id, 0).pings.length).toBe(before);
    // 3:05 PM in Nairobi with the link still empty: a reminder.
    await dailyTick(orgId, new Date("2026-12-18T12:05:00Z"));
    expect(newest(caroline.id)).toMatchObject({ title: "Recording Link still needed" });
    // Saturday in Nairobi, still open: the owner hears it was missed.
    await dailyTick(orgId, new Date("2026-12-18T22:00:00Z"));
    expect(newest(owner.id)).toMatchObject({ title: "Missed: Daily Demo Call Practice" });
    // Monday's, completed: the owner hears it was completed, with the link.
    await caller(caroline).pj.update({ organizationId: orgId, id: monday.id, patch: { fields: { [field.id]: "https://youtu.be/abcdef12345" } } });
    await caller(caroline).pj.update({ organizationId: orgId, id: monday.id, patch: { status: "complete" } });
    expect(newest(owner.id)).toMatchObject({ title: "Caroline Mukirai completed Daily Demo Call Practice", body: "Recording Link added" });
  });

  it("shows today's cards on Home with what each needs, and the month on the completed task", async () => {
    const { orgId, them, t, field, me } = await setup("daily-home");
    const h = await them.pj.home({ organizationId: orgId });
    const row = [...h.todayTasks, ...h.attention.map((a) => ({ id: a.id }))].find((x) => x.id === t.id);
    expect(row).toBeTruthy();
    const card = h.todayTasks.find((x) => x.id === t.id);
    if (card) {
      expect(card.required.map((f) => f.name)).toEqual(["Recording Link"]);
      expect(card.missing).toEqual(["Recording Link"]);
    }
    await them.pj.update({ organizationId: orgId, id: t.id, patch: { fields: { [field.id]: "https://www.loom.com/share/abc123" }, status: "complete" } });
    const d = await me.pj.task({ organizationId: orgId, id: t.id });
    expect(d.series).toMatchObject({ completed: 1, missed: 0 });
    await me.pj.feedback({ organizationId: orgId, taskId: t.id, body: "Shorter calendar part next time." });
    const after = await me.pj.task({ organizationId: orgId, id: t.id });
    expect(after.comments.some((c) => c.body === "Feedback: Shorter calendar part next time.")).toBe(true);
  });
});
