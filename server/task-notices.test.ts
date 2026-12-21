import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

describe("Task notices are kept until Project Management is opened", () => {
  it("keeps an assignment for the person given the task, in that workspace only, until they read it", async () => {
    const ws = await makeWorkspace("task-notices");
    const other = await makeWorkspace("task-notices-2");
    const me = caller(ws.owner);
    const dana = await makeUser("dana@task-notices.test", "user", "Dana Ruiz");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
    const list = await me.pj.saveList({ organizationId: ws.orgId, name: "Front desk", folderId: null });
    await me.pj.create({ organizationId: ws.orgId, listId: list.id, name: "Order supplies", dueDate: "2026-12-22", assignees: [{ type: "user", id: dana.id, name: "Dana Ruiz" }] });

    const them = caller(dana);
    const mine = await them.account.taskNotices();
    expect(mine.byOrg).toEqual([{ orgId: ws.orgId, unread: 1 }]);
    expect(mine.notices[0]).toMatchObject({ orgId: ws.orgId, body: "Order supplies, due Dec 22, 2026" });
    expect(mine.notices[0].title).toContain("assigned you a task");

    // The person who assigned it has none, and reading another workspace changes nothing.
    expect((await me.account.taskNotices()).byOrg).toEqual([]);
    await them.account.readTaskNotices({ organizationId: other.orgId });
    expect((await them.account.taskNotices()).byOrg).toEqual([{ orgId: ws.orgId, unread: 1 }]);
    // Someone else reading doesn't read Dana's.
    await me.account.readTaskNotices({ organizationId: ws.orgId });
    expect((await them.account.taskNotices()).byOrg).toEqual([{ orgId: ws.orgId, unread: 1 }]);

    await them.account.readTaskNotices({ organizationId: ws.orgId });
    expect(await them.account.taskNotices()).toEqual({ byOrg: [], notices: [] });
  });
});
