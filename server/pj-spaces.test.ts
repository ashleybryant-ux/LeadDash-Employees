import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

/**
 * Spaces group folders in Project Management. A private Space shows only to
 * owners, admins and the people added to it: its folders, lists, tasks, docs
 * and whiteboards stay out of everything for everyone else.
 */
describe("Project Management Spaces", () => {
  it("keeps a private Space to the people added to it", async () => {
    const { orgId, owner } = await makeWorkspace("spaces-a");
    const inn = await makeUser("in@spaces-a.test", "user", "Ina Member");
    const out = await makeUser("out@spaces-a.test", "user", "Otto Member");
    await db.addOrganizationMember({ organizationId: orgId, userId: inn.id, role: "member" });
    await db.addOrganizationMember({ organizationId: orgId, userId: out.id, role: "member" });
    const boss = caller(owner);
    const a = caller(inn);
    const b = caller(out);

    const space = await boss.pj.saveSpace({ organizationId: orgId, name: "Annual Planning", color: "#6b3fa0", private: true, userIds: [inn.id] });
    const folder = await boss.pj.saveFolder({ organizationId: orgId, name: "2027 Plan", color: "#6b3fa0", spaceId: space.id });
    const list = (await boss.pj.saveList({ organizationId: orgId, name: "Revenue Goals", folderId: folder.id }))!;
    await boss.pj.create({ organizationId: orgId, listId: list.id, name: "Set the first quarter number" });
    const doc = await boss.pj.saveDoc({ organizationId: orgId, title: "Planning Notes", folderId: folder.id });
    const board = await boss.pj.saveBoard({ organizationId: orgId, title: "Planning Board", folderId: folder.id });
    const form = await boss.pj.saveForm({ organizationId: orgId, title: "Planning Intake", folderId: folder.id });
    const open = await boss.pj.saveFolder({ organizationId: orgId, name: "Operations", color: "#0d3b2e" });
    await boss.pj.saveList({ organizationId: orgId, name: "Daily Tasks", folderId: open.id });

    // The owner and the person added see the Space and what is in it.
    for (const who of [boss, a]) {
      const t = await who.pj.tree({ organizationId: orgId });
      expect(t.spaces.map((s) => s.name)).toEqual(["Annual Planning"]);
      expect(t.folders.map((f) => f.name).sort()).toEqual(["2027 Plan", "Operations"]);
      expect(t.folders.find((f) => f.name === "2027 Plan")!.spaceId).toBe(space.id);
    }
    expect((await a.pj.view({ organizationId: orgId, listId: list.id, scope: "list" })).tasks.length).toBe(1);

    // Everyone else sees none of it, anywhere.
    const t = await b.pj.tree({ organizationId: orgId });
    expect(t.spaces).toEqual([]);
    expect(t.folders.map((f) => f.name)).toEqual(["Operations"]);
    expect(JSON.stringify(t)).not.toContain("Planning");
    await expect(b.pj.view({ organizationId: orgId, listId: list.id, scope: "list" })).rejects.toThrow();
    await expect(b.pj.overview({ organizationId: orgId, folderId: folder.id })).rejects.toThrow();
    await expect(b.pj.doc({ organizationId: orgId, id: doc.id })).rejects.toThrow();
    await expect(b.pj.board({ organizationId: orgId, id: board.id })).rejects.toThrow();
    await expect(b.pj.form({ organizationId: orgId, id: form.id })).rejects.toThrow();
    await expect(b.pj.formAnswers({ organizationId: orgId, id: form.id })).rejects.toThrow();
    await expect(b.pj.removeForm({ organizationId: orgId, id: form.id })).rejects.toThrow();
    await expect(b.pj.removeBoard({ organizationId: orgId, id: board.id })).rejects.toThrow();
    expect(JSON.stringify(await b.pj.cardChoices({ organizationId: orgId }))).not.toContain("Planning");
    expect(JSON.stringify(await a.pj.cardChoices({ organizationId: orgId }))).toContain("Planning Intake");
    expect((await a.pj.form({ organizationId: orgId, id: form.id })).form.title).toBe("Planning Intake");
    expect(JSON.stringify(await b.pj.allDocs({ organizationId: orgId, q: "" }))).not.toContain("Planning");
    expect(JSON.stringify(await b.pj.view({ organizationId: orgId, listId: null, scope: "everything" }))).not.toContain("first quarter");
    // Only owners and admins make Spaces, move folders or read who is on one.
    await expect(b.pj.saveSpace({ organizationId: orgId, name: "Mine", color: "#0d3b2e", private: false, userIds: [] })).rejects.toThrow();
    await expect(b.pj.spaces({ organizationId: orgId })).rejects.toThrow();
    await expect(b.pj.moveFolder({ organizationId: orgId, folderId: folder.id, spaceId: null })).rejects.toThrow();
    await expect(b.pj.saveFolder({ organizationId: orgId, name: "Sneak", color: "#0d3b2e", spaceId: space.id })).rejects.toThrow();

    // Adding them opens it; making the Space open shows it to the team.
    await boss.pj.saveSpace({ organizationId: orgId, id: space.id, name: "Annual Planning", color: "#6b3fa0", private: true, userIds: [inn.id, out.id] });
    expect((await b.pj.tree({ organizationId: orgId })).folders.length).toBe(2);
    await boss.pj.saveSpace({ organizationId: orgId, id: space.id, name: "Annual Planning", color: "#6b3fa0", private: true, userIds: [] });
    expect((await a.pj.tree({ organizationId: orgId })).folders.length).toBe(1);
    await boss.pj.saveSpace({ organizationId: orgId, id: space.id, name: "Annual Planning", color: "#6b3fa0", private: false, userIds: [] });
    expect((await a.pj.tree({ organizationId: orgId })).folders.length).toBe(2);
  });

  it("moves folders between Spaces, keeps them when a Space is removed, and stays inside one workspace", async () => {
    const { orgId, owner } = await makeWorkspace("spaces-b");
    const other = await makeWorkspace("spaces-c");
    const boss = caller(owner);
    const space = await boss.pj.saveSpace({ organizationId: orgId, name: "Personal", color: "#8a4b08", private: true, userIds: [] });
    const folder = await boss.pj.saveFolder({ organizationId: orgId, name: "House", color: "#8a4b08" });
    expect((await boss.pj.tree({ organizationId: orgId })).folders[0].spaceId).toBeNull();
    await boss.pj.moveFolder({ organizationId: orgId, folderId: folder.id, spaceId: space.id });
    expect((await boss.pj.tree({ organizationId: orgId })).folders[0].spaceId).toBe(space.id);
    const m = await boss.pj.spaces({ organizationId: orgId });
    expect(m.spaces).toEqual([{ id: space.id, name: "Personal", color: "#8a4b08", private: true, userIds: [] }]);

    // Another workspace cannot see, change or fill this Space.
    const them = caller(other.owner);
    expect((await them.pj.tree({ organizationId: other.orgId })).spaces).toEqual([]);
    await expect(them.pj.saveSpace({ organizationId: other.orgId, id: space.id, name: "Taken", color: "#0d3b2e", private: false, userIds: [] })).rejects.toThrow();
    await expect(them.pj.removeSpace({ organizationId: other.orgId, id: space.id })).rejects.toThrow();
    await expect(them.pj.saveFolder({ organizationId: other.orgId, name: "Theirs", color: "#0d3b2e", spaceId: space.id })).rejects.toThrow();
    await expect(them.pj.spaces({ organizationId: orgId })).rejects.toThrow();

    await boss.pj.removeSpace({ organizationId: orgId, id: space.id });
    const t = await boss.pj.tree({ organizationId: orgId });
    expect(t.spaces).toEqual([]);
    expect(t.folders.map((f) => [f.name, f.spaceId])).toEqual([["House", null]]);
  });
});

/** The Activity, Chat and Embed views and Search Everything show only what the person can open. */
describe("Project Management views and search", () => {
  it("keeps chat, activity, embed and search inside what each person can open", async () => {
    const { orgId, owner } = await makeWorkspace("extra-a");
    const other = await makeWorkspace("extra-b");
    const mate = await makeUser("mate@extra-a.test", "user", "Mia Mate");
    await db.addOrganizationMember({ organizationId: orgId, userId: mate.id, role: "member" });
    const boss = caller(owner);
    const m = caller(mate);
    const them = caller(other.owner);

    const open = (await boss.pj.saveList({ organizationId: orgId, name: "Front Desk", folderId: null }))!;
    const space = await boss.pj.saveSpace({ organizationId: orgId, name: "Owners Only", color: "#6b3fa0", private: true, userIds: [] });
    const folder = await boss.pj.saveFolder({ organizationId: orgId, name: "Buyout", color: "#6b3fa0", spaceId: space.id });
    const secret = (await boss.pj.saveList({ organizationId: orgId, name: "Buyout Steps", folderId: folder.id }))!;
    const t1 = await boss.pj.create({ organizationId: orgId, listId: open.id, name: "Order zebra stickers" });
    const t2 = await boss.pj.create({ organizationId: orgId, listId: secret.id, name: "Zebra valuation" });
    await boss.pj.comment({ organizationId: orgId, taskId: t1.id, body: "Zebra order placed" });
    await boss.pj.comment({ organizationId: orgId, taskId: t2.id, body: "Zebra number is ready" });

    // Search finds only what the person can open.
    const mine = await m.pj.search({ organizationId: orgId, q: "zebra" });
    expect(mine.tasks.map((t) => t.name)).toEqual(["Order zebra stickers"]);
    expect(mine.comments.map((c) => c.body)).toEqual(["Zebra order placed"]);
    expect(JSON.stringify(await m.pj.search({ organizationId: orgId, q: "buyout" }))).not.toContain("Buyout");
    expect((await boss.pj.search({ organizationId: orgId, q: "zebra" })).tasks.length).toBe(2);
    expect((await boss.pj.search({ organizationId: orgId, q: "buyout" })).folders.map((f) => f.name)).toEqual(["Buyout"]);
    expect((await them.pj.search({ organizationId: other.orgId, q: "zebra" })).tasks).toEqual([]);
    await expect(them.pj.search({ organizationId: orgId, q: "zebra" })).rejects.toThrow();

    // Activity follows the same lists.
    expect(JSON.stringify(await m.pj.activity({ organizationId: orgId, listId: null }))).not.toContain("valuation");
    expect((await m.pj.activity({ organizationId: orgId, listId: null })).some((r) => r.body === "Zebra order placed")).toBe(true);
    await expect(m.pj.activity({ organizationId: orgId, listId: secret.id })).rejects.toThrow();
    expect((await boss.pj.activity({ organizationId: orgId, listId: secret.id })).some((r) => r.body === "Zebra number is ready")).toBe(true);

    // Chat lives with its list; a list the person cannot open has no chat for them.
    await boss.pj.postChat({ organizationId: orgId, listId: secret.id, body: "Keep this between owners" });
    await m.pj.postChat({ organizationId: orgId, listId: open.id, body: "Stickers arrive Friday" });
    await expect(m.pj.chat({ organizationId: orgId, listId: secret.id })).rejects.toThrow();
    await expect(m.pj.postChat({ organizationId: orgId, listId: secret.id, body: "hello" })).rejects.toThrow();
    const thread = await boss.pj.chat({ organizationId: orgId, listId: open.id });
    expect(thread.map((x) => [x.who, x.body, x.mine])).toEqual([["Mia Mate", "Stickers arrive Friday", false]]);
    expect((await m.pj.chat({ organizationId: orgId, listId: open.id }))[0].mine).toBe(true);
    expect(await boss.pj.chat({ organizationId: orgId, listId: null })).toEqual([]);
    // Another workspace cannot read or delete it; the writer or an admin can delete.
    await expect(them.pj.removeChat({ organizationId: other.orgId, id: thread[0].id })).rejects.toThrow();
    await expect(them.pj.chat({ organizationId: orgId, listId: open.id })).rejects.toThrow();
    const ownersMsg = (await boss.pj.chat({ organizationId: orgId, listId: secret.id }))[0];
    await expect(m.pj.removeChat({ organizationId: orgId, id: ownersMsg.id })).rejects.toThrow();
    await m.pj.removeChat({ organizationId: orgId, id: thread[0].id });
    expect(await boss.pj.chat({ organizationId: orgId, listId: open.id })).toEqual([]);

    // Embed: an https address only, set by someone who can change the list.
    await expect(boss.pj.setEmbed({ organizationId: orgId, listId: open.id, url: "javascript:alert(1)" })).rejects.toThrow(/https/);
    await expect(boss.pj.setEmbed({ organizationId: orgId, listId: open.id, url: "http://example.com" })).rejects.toThrow(/https/);
    await expect(m.pj.setEmbed({ organizationId: orgId, listId: open.id, url: "https://example.com/a" })).rejects.toThrow();
    await boss.pj.setEmbed({ organizationId: orgId, listId: open.id, url: "https://example.com/sheet" });
    expect((await m.pj.embed({ organizationId: orgId, listId: open.id })).url).toBe("https://example.com/sheet");
    await expect(m.pj.embed({ organizationId: orgId, listId: secret.id })).rejects.toThrow();
    expect((await them.pj.embed({ organizationId: other.orgId, listId: null })).url).toBe("");
  });
});

describe("Calendar unscheduled tasks", () => {
  it("lists only my own open tasks that have no time planned, from lists I can open", async () => {
    const { orgId, owner } = await makeWorkspace("unsched-a");
    const mate = await makeUser("mate@unsched-a.test", "user", "Mia Mate");
    await db.addOrganizationMember({ organizationId: orgId, userId: mate.id, role: "member" });
    const boss = caller(owner);
    const m = caller(mate);
    const list = (await boss.pj.saveList({ organizationId: orgId, name: "Front Desk", folderId: null }))!;
    const mine = await boss.pj.create({ organizationId: orgId, listId: list.id, name: "Call the insurer", assignees: [{ type: "user", id: mate.id, name: "Mia Mate" }], dueDate: "2027-01-08" });
    await boss.pj.create({ organizationId: orgId, listId: list.id, name: "Owner only task", assignees: [{ type: "user", id: owner.id, name: "Owner" }] });
    expect((await m.pj.unscheduled({ organizationId: orgId })).map((t) => [t.name, t.dueDate])).toEqual([["Call the insurer", "2027-01-08"]]);
    await m.pj.saveTime({ organizationId: orgId, taskId: mine.id, start: new Date(Date.now() + 86_400_000), minutes: 60 });
    expect(await m.pj.unscheduled({ organizationId: orgId })).toEqual([]);
  });
});
