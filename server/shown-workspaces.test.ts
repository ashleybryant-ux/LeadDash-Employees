import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

/**
 * LeadDash staff can open every workspace, so their switcher would fill with
 * every customer's. It lists only the ones they keep: the workspaces with a
 * logo to begin with, then whatever they add or remove.
 */
describe("The workspaces a LeadDash staff member lists", () => {
  it("starts with the workspaces that have a logo, and they add or remove the rest", async () => {
    const a = await makeWorkspace("shown-a");
    const b = await makeWorkspace("shown-b");
    await db.updateOrganization(a.orgId, { logoUrl: "/files/logo-a.png" });
    const staff = await makeUser("staff@shown.test", "admin", "Staff Person");
    const me = caller(staff);
    const listed = async () => Object.fromEntries((await caller((await db.getUserById(staff.id))!).organizations.list()).map((o) => [o.id, (o as { listed?: boolean }).listed]));

    // Every workspace still comes back, so any of them can be opened; only the logo one is listed.
    expect(await listed()).toMatchObject({ [a.orgId]: true, [b.orgId]: false });
    await me.organizations.setListed({ id: b.orgId, on: true });
    expect(await listed()).toMatchObject({ [a.orgId]: true, [b.orgId]: true });
    await caller((await db.getUserById(staff.id))!).organizations.setListed({ id: a.orgId, on: false });
    expect(await listed()).toMatchObject({ [a.orgId]: false, [b.orgId]: true });

    // A workspace they make by hand is listed right away, and their earlier choices stay.
    const made = await caller((await db.getUserById(staff.id))!).organizations.create({ name: "Made By Hand", slug: "shown-made-by-hand", plan: "growth", orgType: "business" });
    expect(await listed()).toMatchObject({ [a.orgId]: false, [b.orgId]: true, [made.id!]: true });

    // Everyone else sees only their own workspaces, as before, and cannot change a list.
    const mine = await caller(b.owner).organizations.list();
    expect(mine.map((o) => o.id)).toEqual([b.orgId]);
    await expect(caller(b.owner).organizations.setListed({ id: a.orgId, on: true })).rejects.toThrow(/Only LeadDash staff/);
  });
});
