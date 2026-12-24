import { describe, expect, it } from "vitest";
import * as db from "./db";

/** Sample projects for a Group Partner practice: loaded once, assigned to nobody, and never brought back. */
describe("Sample projects in Projects and tasks", () => {
  it("loads three sample lists the first time and never again", async () => {
    const { seedSamples, SAMPLE_FOLDER } = await import("./work/pjStarters");
    const org = await db.createOrganization({ name: "Juniper Row Therapy", slug: "juniper-samples-test" } as any);
    expect(await seedSamples(org.id, "2026-12-24")).toBe(true);
    const folder = db.work.folders.all(org.id).find((f) => f.name === SAMPLE_FOLDER)!;
    const lists = db.work.lists.where(org.id, "folderId", folder.id);
    expect(lists.map((l) => l.name).sort()).toEqual(["Month-End Billing", "New Client Intake", "New Clinician Onboarding"].sort());
    const tasks = db.work.tasks.all(org.id);
    expect(tasks.length).toBeGreaterThan(10);
    expect(tasks.every((t) => t.assignees === "[]")).toBe(true);
    expect(tasks.every((t) => !!t.dueDate && t.dueDate >= "2026-12-24")).toBe(true);
    // Deleting them does not bring them back.
    for (const t of tasks) db.work.tasks.remove(org.id, t.id);
    expect(await seedSamples(org.id, "2026-12-25")).toBe(false);
    expect(db.work.tasks.all(org.id)).toHaveLength(0);
  });
  it("keeps to its own workspace", async () => {
    const { seedSamples } = await import("./work/pjStarters");
    const other = await db.createOrganization({ name: "Maple Crest Counseling", slug: "maple-samples-test" } as any);
    expect(db.work.tasks.all(other.id)).toHaveLength(0);
    expect(await seedSamples(other.id, "2026-12-24")).toBe(true);
  });
});
