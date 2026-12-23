import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { getDb } from "./db";
import { userNotices } from "../drizzle/schema";
import { eq } from "drizzle-orm";

describe("The bell keeps each person's notices for 30 days", () => {
  it("lists a person's own notices newest first, counts the unread, and reads one or all", async () => {
    const ws = await makeWorkspace("bell");
    const me = caller(ws.owner);
    const dana = await makeUser("dana@bell.test", "user", "Dana Ruiz");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
    const list = await me.pj.saveList({ organizationId: ws.orgId, name: "Front desk", folderId: null });
    await me.pj.create({ organizationId: ws.orgId, listId: list.id, name: "Order supplies", dueDate: "2026-12-22", assignees: [{ type: "user", id: dana.id, name: "Dana Ruiz" }] });
    await me.pj.create({ organizationId: ws.orgId, listId: list.id, name: "Call the landlord", dueDate: "2026-12-23", assignees: [{ type: "user", id: dana.id, name: "Dana Ruiz" }] });

    const them = caller(dana);
    const first = await them.account.bell();
    expect(first.unread).toBe(2);
    expect(first.notices.map((n) => n.body)).toEqual(["Call the landlord, due Dec 23, 2026", "Order supplies, due Dec 22, 2026"]);
    expect(first.notices[0]).toMatchObject({ orgId: ws.orgId, read: false });
    expect(first.notices[0].url.startsWith("/")).toBe(true);

    // The person who assigned the tasks has none of them, and cannot read Dana's.
    expect((await me.account.bell()).notices.filter((n) => n.body.includes("Order supplies"))).toEqual([]);
    await me.account.bellRead({ id: first.notices[0].id });
    await me.account.bellRead({});
    expect((await them.account.bell()).unread).toBe(2);

    await them.account.bellRead({ id: first.notices[0].id });
    const second = await them.account.bell();
    expect(second.unread).toBe(1);
    expect(second.notices.map((n) => n.read)).toEqual([true, false]);

    await them.account.bellRead({});
    expect((await them.account.bell()).unread).toBe(0);
    // Reading the bell leaves the count on Project Management alone.
    expect((await them.account.taskNotices()).byOrg).toEqual([{ orgId: ws.orgId, unread: 2 }]);
  });

  it("drops a notice once it is more than 30 days old", async () => {
    const ws = await makeWorkspace("bell-old");
    db.addUserNotices(ws.orgId, [ws.owner.id], { event: "approval", title: "Old notice", body: "Long ago.", url: "/approvals" });
    getDb().update(userNotices).set({ createdAt: new Date(Date.now() - 31 * 864e5) }).where(eq(userNotices.userId, ws.owner.id)).run();
    expect((await caller(ws.owner).account.bell()).notices.filter((n) => n.title === "Old notice")).toEqual([]);
    // The next notice to come in clears it from the table.
    db.addUserNotices(ws.orgId, [ws.owner.id], { event: "approval", title: "New notice", body: "Just now.", url: "/approvals" });
    const left = getDb().select().from(userNotices).where(eq(userNotices.userId, ws.owner.id)).all();
    expect(left.map((n) => n.title)).toEqual(["New notice"]);
  });
});
