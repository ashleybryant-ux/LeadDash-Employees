import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { roleFor } from "./ehrLink";
import * as access from "./ehrProjectsAccess";

/**
 * Practice staff let into Projects and tasks from LeadDash EHR: the chat role,
 * which opens Project Management only while the practice has them on its list.
 */
describe("Projects and tasks for practice staff", () => {
  it("gives staff from LeadDash EHR the chat role, never a member's", () => {
    expect(roleFor("staff", true)).toBe("chat");
    expect(roleFor("admin", true)).toBe("admin");
    expect(roleFor("admin", false)).toBe("owner");
    expect(roleFor(undefined, true)).toBe("member");
  });

  it("opens Project Management for staff on the practice's list, and nothing else", async () => {
    const { orgId, owner } = await makeWorkspace("staff-pm");
    const on = await makeUser("on@staff-pm.test", "user", "Olive Staff");
    const off = await makeUser("off@staff-pm.test", "user", "Omar Staff");
    await db.addOrganizationMember({ organizationId: orgId, userId: on.id, role: "chat" });
    await db.addOrganizationMember({ organizationId: orgId, userId: off.id, role: "chat" });
    const boss = caller(owner);
    const a = caller(on);
    const b = caller(off);
    const folder = await boss.pj.saveFolder({ organizationId: orgId, name: "Front Desk", color: "#0d3b2e" });
    const list = (await boss.pj.saveList({ organizationId: orgId, name: "Daily Tasks", folderId: folder.id }))!;

    // No list has been sent: the chat role opens Team chat only, as before.
    expect(access.listFor(orgId)).toBeNull();
    await expect(a.pj.tree({ organizationId: orgId })).rejects.toThrow();

    // LeadDash EHR sends the list: the person on it gets Project Management.
    expect(access.setFor(orgId, ["On@Staff-PM.test", "not an email", "on@staff-pm.test"])).toEqual(["on@staff-pm.test"]);
    expect((await a.pj.tree({ organizationId: orgId })).folders.map((f) => f.name)).toEqual(["Front Desk"]);
    expect((await a.pj.me({ organizationId: orgId })).role).toBe("chat");
    const task = await a.pj.create({ organizationId: orgId, listId: list.id, name: "Confirm tomorrow's appointments" });
    expect(task).toBeTruthy();
    // The person left off is still refused, and so is anything outside Project Management for both.
    await expect(b.pj.tree({ organizationId: orgId })).rejects.toThrow();
    await expect(a.employees.list({ organizationId: orgId })).rejects.toThrow();
    // Owner-and-admin work inside Project Management stays theirs.
    await expect(a.pj.saveSpace({ organizationId: orgId, name: "Mine", color: "#0d3b2e", private: false, userIds: [] })).rejects.toThrow();

    // Taken off the list: refused at once.
    access.setFor(orgId, []);
    await expect(a.pj.tree({ organizationId: orgId })).rejects.toThrow();
    // Members and owners were never on the list and are not touched by it.
    expect((await boss.pj.tree({ organizationId: orgId })).folders.length).toBe(1);
  });
});
