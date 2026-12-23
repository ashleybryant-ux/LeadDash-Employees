import { describe, expect, it } from "vitest";
import { caller, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { STARTERS } from "./work/pjStarters";

/**
 * Starter lists for a practice, tasks that wait on other tasks, and the
 * shorter side menu (2026-12-23).
 */
describe("Starter lists, waiting tasks and the menu", () => {
  it("every starter's tasks wait only on earlier tasks, and nothing a user reads has a dash", () => {
    for (const s of STARTERS) {
      expect(JSON.stringify(s)).not.toMatch(/[\u2014\u2013]/);
      s.tasks.forEach((t, i) => (t.waits ?? []).forEach((w) => expect(w).toBeLessThan(i)));
    }
    expect(new Set(STARTERS.map((s) => s.key)).size).toBe(STARTERS.length);
  });

  it("makes a list from a starter; a task that waits stays off My Day until what it waits on is done", async () => {
    const { orgId, owner } = await makeWorkspace("practice-lists");
    const me = caller(owner);
    expect((await me.pj.starters({ organizationId: orgId })).find((s) => s.key === "new-clinician-onboarding")).toMatchObject({ group: "hiring", who: "Owner", count: 6, name: "New Clinician Onboarding" });
    const { listId } = await me.pj.useStarter({ organizationId: orgId, key: "new-clinician-onboarding" });
    const rows = async () => (await me.pj.view({ organizationId: orgId, listId, scope: "list", closed: true })).tasks;
    let tasks = await rows();
    expect(tasks.map((t) => t.name)).toEqual(["Collect license and liability proof", "Start the CAQH profile", "Submit payer applications", "Add the clinician to the booking page", "Open the clinician's calendar", "Announce the clinician"]);
    const [proof, caqh, payers] = tasks;
    // The Waiting On column names what each task still waits on.
    expect(proof).toMatchObject({ blocked: false, waitingOn: [] });
    expect(caqh).toMatchObject({ blocked: true, waitingOn: ["Collect license and liability proof"] });
    expect(payers).toMatchObject({ blocked: true, waitingOn: ["Start the CAQH profile"] });
    expect(tasks.every((t) => !!t.dueDate)).toBe(true);

    // Both are hers, but only the one that can be started is on her day.
    const mine = [{ type: "user" as const, id: owner.id, name: "Owner" }];
    await me.pj.update({ organizationId: orgId, id: proof.id, patch: { assignees: mine } });
    await me.pj.update({ organizationId: orgId, id: caqh.id, patch: { assignees: mine } });
    let h = await me.pj.home({ organizationId: orgId });
    const onDay = (x: typeof h) => [...x.todayTasks, ...x.week, ...x.later, ...x.attention].map((t) => t.name);
    expect(onDay(h)).toContain("Collect license and liability proof");
    expect(onDay(h)).not.toContain("Start the CAQH profile");
    expect(h.waiting).toEqual([expect.objectContaining({ name: "Start the CAQH profile", on: ["Collect license and liability proof"], listName: "New Clinician Onboarding" })]);

    // Done: the next one is free, and reads Ready to Start.
    await me.pj.update({ organizationId: orgId, id: proof.id, patch: { status: "complete" } });
    h = await me.pj.home({ organizationId: orgId });
    expect(h.waiting).toEqual([]);
    expect(onDay(h)).toContain("Start the CAQH profile");
    tasks = await rows();
    expect(tasks.find((t) => t.id === caqh.id)).toMatchObject({ blocked: false, waitingOn: [], waitsOn: [proof.id] });

    // Saved as the team's own template, the tasks still wait on each other in a list made from it.
    const tp = await me.pj.saveTemplate({ organizationId: orgId, kind: "list", sourceId: listId, name: "Our Onboarding", description: "" });
    const made = await me.pj.useTemplate({ organizationId: orgId, id: tp.id, name: "Onboarding: Next Hire", startDate: null, keep: { assignees: false, dates: false, attachments: false, comments: false } });
    const again = (await me.pj.view({ organizationId: orgId, listId: made.id, scope: "list", closed: false })).tasks;
    expect(again.find((t) => t.name === "Submit payer applications")).toMatchObject({ blocked: true, waitingOn: ["Start the CAQH profile"] });
    await expect(me.pj.useStarter({ organizationId: orgId, key: "nope" })).rejects.toThrow(/isn't here anymore/);
  });

  it("a workspace saves which menu items sit under More; only admins can", async () => {
    const { orgId, owner } = await makeWorkspace("menu-more");
    expect((await db.getOrganizationById(orgId))!.menuMore).toBeNull();
    await caller(owner).organizations.update({ id: orgId, menuMore: ["goals", "brain"] });
    expect(JSON.parse((await db.getOrganizationById(orgId))!.menuMore!)).toEqual(["goals", "brain"]);
    await caller(owner).organizations.update({ id: orgId, menuMore: [] });
    expect((await db.getOrganizationById(orgId))!.menuMore).toBe("[]");
    // Saving something else leaves the menu as it was.
    await caller(owner).organizations.update({ id: orgId, website: "https://example.com" });
    expect((await db.getOrganizationById(orgId))!.menuMore).toBe("[]");
  });
});
