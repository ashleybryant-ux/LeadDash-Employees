import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as pj from "./work/projects";
import { completeMet } from "./work/pjDaily";

async function setup(slug: string) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  const caroline = await makeUser(`caroline@${slug}.test`, "user", "Caroline Mukirai");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: caroline.id, role: "member" });
  await db.updateOrganization(ws.orgId, { timezone: "America/Chicago" } as never);
  return { ...ws, me, caroline, them: caller(caroline) };
}

const base = { taskId: null, days: [0, 1, 2, 3, 4, 5, 6], dueBy: "17:00", remindAt: "15:00", tell: "missed" as const };

describe("Team Responsibilities", () => {
  it("adds, changes, moves and ends responsibilities in one save, and shows today's progress", async () => {
    const { orgId, me, caroline, owner } = await setup("team-save");
    await me.pj.saveTeam({
      rows: [
        { ...base, orgId, name: "Demo Call Practice", userId: caroline.id, goalType: "link", count: 1 },
        { ...base, orgId, name: "Calls Booked", userId: caroline.id, goalType: "count", count: 2 },
        { ...base, orgId, name: "End of Day Update", userId: caroline.id, goalType: "check", count: 1 },
      ],
    });
    let page = await me.pj.team();
    const sec = page.sections.find((s) => s.userId === caroline.id)!;
    expect(sec.rows.map((r) => r.name)).toEqual(["Calls Booked", "Demo Call Practice", "End of Day Update"]);
    expect(sec.rows.find((r) => r.name === "Calls Booked")!.today).toBe("0 of 2");
    expect(sec.rows.find((r) => r.name === "Demo Call Practice")!.today).toBe("Link needed");
    // Every one lives in the Daily Responsibilities list, with the fields its goal needs.
    const list = db.work.lists.all(orgId).find((l) => l.name === "Daily Responsibilities")!;
    expect(pj.fieldsOf(orgId, list).map((f) => f.name).sort()).toEqual(["Count", "Link"]);
    // A count goal can't be completed short.
    const calls = sec.rows.find((r) => r.name === "Calls Booked")!;
    const countField = pj.fieldsOf(orgId, list).find((f) => f.name === "Count")!;
    await expect(caller(caroline).pj.update({ organizationId: orgId, id: calls.taskId, patch: { fields: { [countField.id]: 1 }, status: "complete" } })).rejects.toThrow("1 more to reach today's goal.");
    // One save: raise a goal, move one to the owner, end another.
    const demo = sec.rows.find((r) => r.name === "Demo Call Practice")!;
    const eod = sec.rows.find((r) => r.name === "End of Day Update")!;
    await me.pj.saveTeam({
      rows: [
        { ...base, orgId, taskId: calls.taskId, name: "Calls Booked", userId: caroline.id, goalType: "count", count: 3 },
        { ...base, orgId, taskId: demo.taskId, name: "Demo Call Practice", userId: owner.id, goalType: "link", count: 1 },
        { ...base, orgId, taskId: eod.taskId, remove: true, name: "End of Day Update", userId: caroline.id, goalType: "check", count: 1 },
      ],
    });
    page = await me.pj.team();
    expect(page.sections.find((s) => s.userId === caroline.id)!.rows.map((r) => `${r.name} ${r.today}`)).toEqual(["Calls Booked 0 of 3"]);
    expect(page.sections.find((s) => s.userId === owner.id)!.rows.map((r) => r.name)).toEqual(["Demo Call Practice"]);
    expect(db.work.tasks.get(orgId, eod.taskId)).toBeFalsy();
  });

  it("only shows and changes workspaces the person runs", async () => {
    const a = await setup("team-a");
    const b = await setup("team-b");
    await a.me.pj.saveTeam({ rows: [{ ...base, orgId: a.orgId, name: "Submit Claims", userId: a.caroline.id, goalType: "check", count: 1 }] });
    expect((await b.me.pj.team()).sections.some((s) => s.orgId === a.orgId)).toBe(false);
    await expect(b.me.pj.saveTeam({ rows: [{ ...base, orgId: a.orgId, name: "Sneaky", userId: a.caroline.id, goalType: "check", count: 1 }] })).rejects.toThrow("Only owners and admins");
    await expect(a.them.pj.saveTeam({ rows: [{ ...base, orgId: a.orgId, name: "Mine", userId: a.caroline.id, goalType: "check", count: 1 }] })).rejects.toThrow("Only owners and admins");
    // Someone from another workspace can't be assigned.
    await expect(a.me.pj.saveTeam({ rows: [{ ...base, orgId: a.orgId, name: "Outside", userId: b.caroline.id, goalType: "check", count: 1 }] })).rejects.toThrow("someone on that workspace's team");
  });
});

describe("Facebook Activity", () => {
  it("installs the list and daily goals, logs entries, counts them and completes the goal when met", async () => {
    const { orgId, me, caroline, them } = await setup("fb-act");
    const { listId } = await me.pj.fbInstall({ organizationId: orgId, userId: caroline.id, comments: 2, posts: 1, remindAt: "15:00", dueBy: "17:00", tell: "missed" });
    const sec = (await me.pj.team()).sections.find((s) => s.userId === caroline.id)!;
    expect(sec.rows.map((r) => `${r.name} ${r.goalType} ${r.count}`).sort()).toEqual(["Facebook Comments activity 2", "Facebook Posts activity 1"]);
    // Due today for this check: put the series on today (it's every weekday).
    const comments = sec.rows.find((r) => r.name === "Facebook Comments")!;
    const todayChicago = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    db.work.tasks.update(orgId, comments.taskId, { dueDate: todayChicago });
    // A comment needs the original post.
    await expect(them.pj.fbLog({ organizationId: orgId, listId, group: "Group Practice Owners", type: "Comment", link: "https://www.facebook.com/groups/1/posts/2", said: "We switched in two hours." })).rejects.toThrow("original post");
    for (const n of [1, 2]) await them.pj.fbLog({ organizationId: orgId, listId, group: n === 1 ? "Group Practice Owners" : "Private Practice Startup", type: "Comment", origBy: "Keisha R.", orig: "Has anyone switched EHRs?", link: `https://www.facebook.com/groups/1/posts/${n}`, said: "We switched in two hours." });
    await completeMet(orgId);
    expect(db.work.tasks.get(orgId, comments.taskId)!.closedAt).toBeTruthy();
    const page = await me.pj.fbPage({ organizationId: orgId, listId, range: "month" });
    expect(page.groups).toEqual(["Group Practice Owners", "Private Practice Startup"]);
    expect(page.entries[0]).toMatchObject({ type: "Comment", origBy: "Keisha R.", orig: "Has anyone switched EHRs?", by: "Caroline Mukirai" });
    expect(page.stats.count).toBe(2);
    expect(page.byType).toEqual([{ type: "Comment", count: 2, repliesEach: 0, leads: 0 }]);
    // Entries never show on Home or Needs attention.
    const home = await them.pj.home({ organizationId: orgId });
    expect([...home.todayTasks, ...home.attention].some((t) => t.listId === listId)).toBe(false);
  });
});
