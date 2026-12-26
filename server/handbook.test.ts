import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { handbookText } from "./employees/handbook";
import { systemPromptFor } from "./employees/tasks";

describe("handbook: the LeadDash base plus each workspace's additions", () => {
  it("every employee's instructions carry the handbook, with this workspace's additions and no one else's", async () => {
    const a = await makeWorkspace("hb-a");
    const b = await makeWorkspace("hb-b");
    const view = await caller(a.owner).handbook.view({ organizationId: a.orgId });
    expect(view.canEdit).toBe(true);
    expect(view.parts.map((p) => p.key)).toContain("autonomy");
    // No rule in the base says what an employee may do or what waits for a yes: each workspace writes its own (2026-12-25).
    expect(view.parts.find((p) => p.key === "autonomy")!.ruleCount).toBe(3);
    const base = (await import("./employees/handbook")).handbookText(a.orgId);
    expect(base).toContain("The workspace sets its own rules");
    for (const gone of ["Four levels of authority", "Ready it, then wait", "without approval", "Never spend money"]) expect(base).not.toContain(gone);
    // What protects other people and the truth stays.
    for (const kept of ["Never write or save a client's name or health information.", "Never invent a fact, source, quote, statistic, client or credential.", "Never contact someone who asked not to be contacted."]) expect(base).toContain(kept);

    await caller(a.owner).handbook.saveAdditions({ organizationId: a.orgId, partKey: "communicate", rules: ["Daily report at 8:00 AM Central, bullets only."] });
    const morgan = (await db.listEmployeesByOrg(a.orgId)).find((e) => e.kind === "grants")!;
    const { system } = await systemPromptFor(morgan, "Find grants.");
    expect(system).toContain("# LeadDash Employees Handbook");
    expect(system).toContain("Part 3: Ownership and autonomy");
    // Cut down on Dec 25, 2026 ("there are too many rules"): the default is to act, and no part teaches an employee to report "Blocked".
    expect(system).toContain("When you are asked for something, do it, all the way through.");
    expect(system).not.toContain("Blocked");
    expect(system).not.toMatch(/When you are stuck, report four things|weekly self-review/i);
    expect(system).toContain("Daily report at 8:00 AM Central, bullets only.");
    expect(handbookText(b.orgId)).not.toContain("Daily report at 8:00 AM Central");

    // Reviewers can read but not change additions.
    await expect(caller(a.reviewer).handbook.saveAdditions({ organizationId: a.orgId, partKey: "communicate", rules: [] })).rejects.toThrow();
    // Members of one workspace cannot read another's.
    await expect(caller(a.owner).handbook.view({ organizationId: b.orgId })).rejects.toThrow();
  });

  it("only LeadDash staff edit the base; every workspace gets the change, and it is logged", async () => {
    const { orgId, owner, staff } = await makeWorkspace("hb-base");
    await expect(caller(owner).handbook.base()).rejects.toThrow();
    const base = await caller(staff).handbook.base();
    const part = base.parts.find((p) => p.key === "never")!;
    await caller(staff).handbook.saveBase({ partKey: "never", part: { title: part.title, lead: part.lead, sections: [{ title: "Never", rules: [...part.sections[0].rules, "Never book travel without approval."] }] } });
    expect(handbookText(orgId)).toContain("Never book travel without approval.");
    const after = await caller(staff).handbook.base();
    expect(after.changes[0]).toMatchObject({ part: "Part 15: What you never do", actorName: "LeadDash Support", summary: "1 rule added" });
    expect(after.parts.find((p) => p.key === "never")!.updatedBy).toBe("LeadDash Support");

    await caller(staff).handbook.resetBase({ partKey: "never" });
    expect(handbookText(orgId)).not.toContain("Never book travel without approval.");
    const other = await makeUser("not-staff@x.test");
    await expect(caller(other).handbook.saveBase({ partKey: "never", part: { title: "x", lead: "", sections: [{ title: "", rules: ["x"] }] } })).rejects.toThrow();
  });

  it("each role reads its own job playbook; staff can edit one and every workspace gets it", async () => {
    const { orgId, staff } = await makeWorkspace("hb-playbooks");
    const emps = await db.listEmployeesByOrg(orgId);
    const by = (k: string) => emps.find((e) => e.kind === k)!;
    const morgan = (await systemPromptFor(by("grants"), "Find grants.")).system;
    expect(morgan).toContain("# Your job playbook: Grant Writer playbook");
    expect(morgan).toContain("compliance checklist");
    expect(morgan).not.toContain("Speaking Agent and Publicist playbook");
    const malik = (await systemPromptFor(by("leads"), "Reply to a lead.")).system;
    expect(malik).toContain("The four pillars of lead nurture");
    expect(malik).toContain("Never use made-up scarcity");
    const simone = (await systemPromptFor(by("coo"), "Write the agenda.")).system;
    expect(simone).not.toContain("# Your job playbook");

    const base = await caller(staff).handbook.base();
    expect(base.playbooks.map((p) => p.kind)).toEqual(["grants", "speaking", "prospecting", "outreach", "leads", "social", "blog", "website", "video", "ads", "projects"]);
    const pb = base.playbooks.find((p) => p.kind === "outreach")!;
    await caller(staff).handbook.saveBase({ partKey: pb.key, part: { title: pb.title, lead: pb.lead, sections: [...pb.sections, { title: "House rule", rules: ["Always mention the free booking-flow review."] }] } });
    const jada = (await systemPromptFor(by("outreach"), "Write a sequence.")).system;
    expect(jada).toContain("Always mention the free booking-flow review.");
    await caller(staff).handbook.resetBase({ partKey: pb.key });
    expect((await systemPromptFor(by("outreach"), "Write a sequence.")).system).not.toContain("free booking-flow review");
  });

  it("Taylor is the Speaking Agent and Publicist", async () => {
    const { orgId } = await makeWorkspace("hb-taylor");
    const taylor = (await db.listEmployeesByOrg(orgId)).find((e) => e.kind === "speaking")!;
    expect(taylor.roleTitle).toBe("Speaking Agent and Publicist");
    expect(taylor.description).toContain("press");
  });
});

describe("Elena is exempt from the handbook (2026-10-16)", () => {
  it("gets the short ground rules instead of the handbook; everyone else still gets the handbook", async () => {
    const { makeWorkspace } = await import("./test/helpers");
    const dbm = await import("./db");
    const tasks = await import("./employees/tasks");
    const w = await makeWorkspace("elena-exempt");
    const elena = (await dbm.getEmployeeByKind(w.orgId, "video"))!;
    const other = (await dbm.getEmployeeByKind(w.orgId, "coo"))!;
    const e = (await tasks.systemPromptFor(elena, "Write a scene.")).system;
    const o = (await tasks.systemPromptFor(other, "Plan the week.")).system;
    expect(e).not.toContain("LeadDash Employees Handbook");
    expect(e).not.toContain("Video Producer playbook");
    expect(e).toMatch(/Struggling with anxiety/);
    expect(e).toMatch(/fragments and all/);
    expect(e).toContain("# Ground rules");
    expect(e).toMatch(/Client information never appears in a video/);
    expect(e).toMatch(/without her approval/);
    expect(o).toContain("LeadDash Employees Handbook");
    // Far less in front of her brief.
    expect(e.length).toBeLessThan(o.length / 2);
  }, 60_000);
});
