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
