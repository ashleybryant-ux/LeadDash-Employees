import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as desk from "./employees/desk";
import { firstName, rangeStart } from "./work/pjHomeMore";

/** A workspace with the owner, Dana (a member), one list and Dana's name as an assignee. */
async function office(slug: string) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  const dana = await makeUser(`dana@${slug}.test`, "user", "Dana Ruiz");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
  const list = await me.pj.saveList({ organizationId: ws.orgId, name: "Front Desk", folderId: null });
  const danaWho = { type: "user" as const, id: dana.id, name: "Dana Ruiz" };
  const meWho = { type: "user" as const, id: ws.owner.id, name: ws.owner.name ?? "" };
  return { ...ws, me, dana, danaAs: caller(dana), list, danaWho, meWho };
}

describe("Home: what I finished, what I gave to others, my note", () => {
  it("counts the range from its first day", () => {
    expect(rangeStart("today", "2026-12-22")).toBe("2026-12-22");
    expect(rangeStart("week", "2026-12-22")).toBe("2026-12-20");
    expect(rangeStart("week", "2026-12-20")).toBe("2026-12-20");
    expect(rangeStart("month", "2026-12-22")).toBe("2026-12-01");
  });

  it("greets a person by first name, past a title", () => {
    expect(firstName("Dr. Ashley Bryant")).toBe("Ashley");
    expect(firstName("Priya Shah")).toBe("Priya");
    expect(firstName("Mrs Dana Ruiz")).toBe("Dana");
    expect(firstName("Dr.")).toBe("Dr.");
    expect(firstName("")).toBe("");
  });

  it("shows my completed tasks, the open tasks I gave to someone else, and a note only I see", async () => {
    const { orgId, me, danaAs, list, danaWho, meWho } = await office("home-more");
    const mine = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Renew the liability policy", assignees: [meWho] });
    await me.pj.update({ organizationId: orgId, id: mine.id, patch: { status: "complete" } });
    const given = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Call the copier vendor", dueDate: "2026-12-01", assignees: [danaWho] });
    await me.pj.create({ organizationId: orgId, listId: list.id, name: "Order chairs", assignees: [meWho] });

    const h = await me.pj.homeMore({ organizationId: orgId, range: "today" });
    expect(h.completedCount).toBe(1);
    expect(h.completed.map((t) => t.name)).toEqual(["Renew the liability policy"]);
    expect(h.assigned.rows.map((t) => t.id)).toEqual([given.id]);
    expect(h.peopleWorking).toBe(2);
    expect(h.manager).toBe(true);

    await me.pj.saveNote({ organizationId: orgId, text: "Ask Dana about the copier lease." });
    expect((await me.pj.homeMore({ organizationId: orgId })).note).toBe("Ask Dana about the copier lease.");
    // Dana sees her own Home: no note of the owner's, nothing she gave away, and no count from the decisions queue.
    await desk.raiseDecision(orgId, { fromKind: "projects", title: "Pick the flyer date" });
    const d = await danaAs.pj.homeMore({ organizationId: orgId });
    expect(d.note).toBe("");
    expect(d.assigned.rows).toEqual([]);
    expect(d.manager).toBe(false);
    expect(d.aiNeed).toBe(0);
    expect((await me.pj.homeMore({ organizationId: orgId })).aiNeed).toBe(1);
    // Somebody from another workspace gets nothing.
    const other = await makeWorkspace("home-more-other");
    await expect(caller(other.owner).pj.homeMore({ organizationId: orgId })).rejects.toThrow();
    await expect(caller(other.owner).pj.saveNote({ organizationId: orgId, text: "x" })).rejects.toThrow();
  });

  it("puts AI Team under My Tasks in the menu, and keeps it off once a person removes it", async () => {
    const { orgId, danaAs } = await office("home-nav");
    const nav = await danaAs.pj.nav({ organizationId: orgId });
    expect(nav.shown.slice(0, 3)).toEqual(["home", "mine", "ai"]);
    const cut = await danaAs.pj.setNav({ organizationId: orgId, shown: ["home", "mine"] });
    expect(cut.shown).toEqual(["home", "mine"]);
    expect((await danaAs.pj.nav({ organizationId: orgId })).shown).toEqual(["home", "mine"]);
  });
});

describe("AI Team", () => {
  it("lists what waits on a person, what an employee is working on and what it finished", async () => {
    const { orgId, me, danaAs, list } = await office("ai-team");
    const nora = (await db.listEmployeesByOrg(orgId))[0];
    const noraWho = { type: "employee" as const, id: nora.id, name: nora.name };
    // Given to the employee in the database, so the test doesn't start the employee working.
    const give = (id: number) => db.work.tasks.update(orgId, id, { assignees: JSON.stringify([noraWho]) });
    const doing = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Draft the referral newsletter", status: "in progress" });
    give(doing.id);
    const done = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Schedule this week's posts", status: "complete" });
    give(done.id);
    give((await me.pj.create({ organizationId: orgId, listId: list.id, name: "Not started" })).id);
    await desk.raiseDecision(orgId, { fromKind: nora.kind as never, title: "Pick the flyer date", why: "The flyer waits on it." });

    const a = await me.pj.aiTeam({ organizationId: orgId, range: "today" });
    expect(a.working.map((t) => t.name)).toEqual(["Draft the referral newsletter"]);
    expect(a.working[0].employees[0].name).toBe(nora.name);
    expect(a.done.map((t) => t.name)).toEqual(["Schedule this week's posts"]);
    const need = a.need.find((n) => n.title === "Pick the flyer date")!;
    expect(need).toMatchObject({ source: "desk", title: "Pick the flyer date", why: "The flyer waits on it.", hasOptions: false, canDecide: true });
    expect(a.employees.some((e) => e.id === nora.id)).toBe(true);
    // A member sees the same work; whether they may decide follows the rules Decisions uses.
    const m = await danaAs.pj.aiTeam({ organizationId: orgId });
    expect(m.working).toHaveLength(1);
    expect(typeof m.need.find((n) => n.title === "Pick the flyer date")!.canDecide).toBe("boolean");
    const other = await makeWorkspace("ai-team-other");
    await expect(caller(other.owner).pj.aiTeam({ organizationId: orgId })).rejects.toThrow();
  });
});

describe("The task menu", () => {
  it("duplicates a task with its subtasks and leaves the comments behind", async () => {
    const { orgId, me, list, danaWho } = await office("task-dup");
    const t = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Post the January flyer", dueDate: "2026-12-23", assignees: [danaWho] });
    await me.pj.update({ organizationId: orgId, id: t.id, patch: { tags: ["flyer"], checklist: [{ text: "Proof it", done: true }], status: "in progress" } });
    await me.pj.create({ organizationId: orgId, listId: list.id, parentId: t.id, name: "Print 20 copies" });
    await me.pj.comment({ organizationId: orgId, taskId: t.id, body: "Use the green version." });

    const { id } = await me.pj.duplicate({ organizationId: orgId, id: t.id });
    const d = await me.pj.task({ organizationId: orgId, id });
    expect(d.task).toMatchObject({ name: "Post the January flyer (copy)", dueDate: "2026-12-23", status: "to do", tags: ["flyer"] });
    expect(d.task.assignees).toEqual([danaWho]);
    expect(d.task.checklistItems).toEqual([{ text: "Proof it", done: false }]);
    expect(d.subtasks.map((s) => s.name)).toEqual(["Print 20 copies"]);
    expect(d.comments.filter((c) => c.kind === "comment")).toEqual([]);
    // The original is untouched.
    expect((await me.pj.task({ organizationId: orgId, id: t.id })).subtasks).toHaveLength(1);
  });

  it("makes a follow-up for the same people, linked to the task it follows", async () => {
    const { orgId, me, list, danaWho } = await office("task-follow");
    const t = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Call the copier vendor", assignees: [danaWho] });
    const { id } = await me.pj.followUp({ organizationId: orgId, id: t.id });
    const d = await me.pj.task({ organizationId: orgId, id });
    expect(d.task.name).toBe("Follow up: Call the copier vendor");
    expect(d.task.assignees).toEqual([danaWho]);
    expect(d.links.linked.map((l) => l.id)).toEqual([t.id]);
  });

  it("merges a duplicate into the task kept: comments, subtasks, people and tags move, and the duplicate is gone", async () => {
    const { orgId, me, list, danaWho, meWho } = await office("task-merge");
    const keep = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Update holiday hours", assignees: [meWho] });
    const other = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Holiday hours on the website", dueDate: "2026-12-18", assignees: [danaWho] });
    await me.pj.update({ organizationId: orgId, id: other.id, patch: { description: "Closed Dec 24 and 25.", tags: ["website"] } });
    await me.pj.comment({ organizationId: orgId, taskId: other.id, body: "Also change the voicemail." });
    await me.pj.create({ organizationId: orgId, listId: list.id, parentId: other.id, name: "Check the Google listing" });
    const third = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Print the door sign" });
    await me.pj.addLink({ organizationId: orgId, taskId: third.id, otherId: other.id, kind: "waits" });

    await me.pj.merge({ organizationId: orgId, id: keep.id, otherId: other.id });
    const d = await me.pj.task({ organizationId: orgId, id: keep.id });
    expect(d.task.assignees).toEqual([meWho, danaWho]);
    expect(d.task.tags).toEqual(["website"]);
    expect(d.task.dueDate).toBe("2026-12-18");
    expect(d.task.description).toContain("Closed Dec 24 and 25.");
    expect(d.comments.some((c) => c.kind === "comment" && c.body === "Also change the voicemail.")).toBe(true);
    expect(d.subtasks.map((s) => s.name)).toEqual(["Check the Google listing"]);
    expect(d.links.blocking.map((l) => l.id)).toEqual([third.id]);
    await expect(me.pj.task({ organizationId: orgId, id: other.id })).rejects.toThrow();
    await expect(me.pj.merge({ organizationId: orgId, id: keep.id, otherId: keep.id })).rejects.toThrow();
    // Another workspace's owner can't merge, copy or follow up here.
    const out = caller((await makeWorkspace("task-merge-other")).owner);
    await expect(out.pj.merge({ organizationId: orgId, id: keep.id, otherId: third.id })).rejects.toThrow();
    await expect(out.pj.duplicate({ organizationId: orgId, id: keep.id })).rejects.toThrow();
    await expect(out.pj.followUp({ organizationId: orgId, id: keep.id })).rejects.toThrow();
  });

  it("offers only the lists a person may change when moving a task", async () => {
    const { orgId, me, list } = await office("task-move");
    const second = await me.pj.saveList({ organizationId: orgId, name: "Office Move", folderId: null });
    const lists = await me.pj.movableLists({ organizationId: orgId });
    expect(lists.map((l) => l.id).sort()).toEqual([list.id, second.id].sort());
    const t = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Order chairs" });
    await me.pj.update({ organizationId: orgId, id: t.id, patch: { listId: second.id } });
    const mine = await me.pj.view({ organizationId: orgId, listId: second.id, scope: "list", closed: false });
    expect(mine.tasks.map((x) => x.name)).toEqual(["Order chairs"]);
    expect(mine.tasks[0].createdBy).toBeTruthy();
  });
});
