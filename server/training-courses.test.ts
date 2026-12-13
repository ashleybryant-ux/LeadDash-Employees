import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

/**
 * Training: a manager builds a course, a learner takes it, and the trainer
 * signs each skill off in three stages. Learners only reach their own courses.
 */
describe("Training", () => {
  it("adds the starter course, lets a learner finish a lesson by passing the quick check, and the trainer signs the skill off", async () => {
    const { orgId, owner } = await makeWorkspace("training-a");
    const learner = await makeUser("learner@training-a.test", "user", "Casey Learner");
    await db.addOrganizationMember({ organizationId: orgId, userId: learner.id, role: "chat" });
    const boss = caller(owner);
    const me = caller(learner);

    const { id: courseId } = await boss.training.addStarter({ organizationId: orgId });
    let home = await boss.training.home({ organizationId: orgId });
    expect(home.canManage).toBe(true);
    expect(home.courses[0].title).toBe("Front Desk and Billing");
    expect(home.courses[0].total).toBe(8);

    // Not in the course yet: nothing on My Learning and no way into a lesson.
    expect((await me.training.home({ organizationId: orgId })).courses).toEqual([]);
    const first = home.courses[0].modules[0];
    await expect(me.training.lesson({ organizationId: orgId, moduleId: first.id })).rejects.toThrow(/not in this course/);

    await boss.training.enroll({ organizationId: orgId, courseId, userId: learner.id, on: true });
    const lesson = await me.training.lesson({ organizationId: orgId, moduleId: first.id });
    expect(lesson.module.title).toBe("Booking Clients from Outside Sources");
    expect(lesson.module.steps.length).toBe(6);
    // The right answer never reaches the browser.
    expect(JSON.stringify(lesson.module.quiz)).not.toContain("answer");

    const wrong = await me.training.answer({ organizationId: orgId, moduleId: first.id, choice: 1 });
    expect(wrong.right).toBe(false);
    expect((await me.training.lesson({ organizationId: orgId, moduleId: first.id })).mine.complete).toBe(false);
    const right = await me.training.answer({ organizationId: orgId, moduleId: first.id, choice: 0 });
    expect(right.right).toBe(true);
    await me.training.practice({ organizationId: orgId, moduleId: first.id, text: "Booked the test client as an initial intake." });

    const mine = (await me.training.home({ organizationId: orgId })).courses[0];
    expect(mine.done).toBe(1);
    expect(mine.percent).toBe(13);
    expect(mine.nextNumber).toBe(2);

    // A learner cannot sign their own skill off or edit the course.
    await expect(me.training.signOff({ organizationId: orgId, moduleId: first.id, userId: learner.id, stage: "alone" })).rejects.toThrow(/trainer or an admin/);
    await expect(me.training.edit({ organizationId: orgId, courseId })).rejects.toThrow();

    let path = await boss.training.path({ organizationId: orgId, courseId });
    expect(path.people).toHaveLength(1);
    expect(path.people[0].waiting).toBe(1);
    expect(path.people[0].modules[0].practiceText).toMatch(/initial intake/);
    await boss.training.signOff({ organizationId: orgId, moduleId: first.id, userId: learner.id, stage: "alone" });
    path = await me.training.path({ organizationId: orgId, courseId });
    expect(path.canSign).toBe(false);
    expect(path.people[0].signed).toBe(1);
    expect(path.people[0].modules[0].signedBy).toBe(owner.name);
  });

  it("lets a manager edit a course and its modules, and keeps one workspace's courses out of another", async () => {
    const a = await makeWorkspace("training-b");
    const b = await makeWorkspace("training-c");
    const boss = caller(a.owner);
    const { id } = await boss.training.saveCourse({ organizationId: a.orgId, title: "Phones", blurb: "", word: "Phones", color: "#1d4e89", trainerUserId: null });
    const m1 = await boss.training.saveModule({ organizationId: a.orgId, courseId: id, title: "Greeting", summary: "", videoUrl: "", steps: ["Say the practice name.", " "], quiz: null, practice: "" });
    const m2 = await boss.training.saveModule({ organizationId: a.orgId, courseId: id, title: "Transfers", summary: "", videoUrl: "", steps: [], quiz: { question: "Who gets the call?", options: ["The clinician", "Billing"], answer: 1, right: "Yes.", wrong: "No." }, practice: "" });
    await boss.training.moveModule({ organizationId: a.orgId, id: m2.id, dir: -1 });
    let edit = await boss.training.edit({ organizationId: a.orgId, courseId: id });
    expect(edit.modules.map((m) => m.title)).toEqual(["Transfers", "Greeting"]);
    expect(edit.modules[1].steps).toEqual(["Say the practice name."]);
    await boss.training.removeModule({ organizationId: a.orgId, id: m1.id });
    edit = await boss.training.edit({ organizationId: a.orgId, courseId: id });
    expect(edit.modules).toHaveLength(1);

    // The other workspace sees none of it.
    const other = caller(b.owner);
    expect((await other.training.home({ organizationId: b.orgId })).courses).toEqual([]);
    await expect(other.training.edit({ organizationId: b.orgId, courseId: id })).rejects.toThrow(/gone/);
    await expect(other.training.lesson({ organizationId: b.orgId, moduleId: m2.id })).rejects.toThrow(/gone/);
    await expect(other.training.home({ organizationId: a.orgId })).rejects.toThrow(/Access denied/);

    await boss.training.archiveCourse({ organizationId: a.orgId, id });
    expect((await boss.training.home({ organizationId: a.orgId })).courses).toEqual([]);
  });
});
