import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

/**
 * Training: a manager builds a course, a learner takes it, and the trainer
 * signs each skill off in three stages. Learners only reach their own courses.
 */
describe("Training", () => {
  it("adds the starter course, lets a learner finish a lesson by passing the quick check, with no sign-off step", async () => {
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

    // A learner cannot edit the course. The old sign-off routes are gone (2026-12-13): the course report replaced them.
    await expect(me.training.edit({ organizationId: orgId, courseId })).rejects.toThrow();
    await expect((me.training as any).signOff({ organizationId: orgId, moduleId: first.id, userId: learner.id, stage: "alone" })).rejects.toThrow(/No procedure/);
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

describe("Training import", () => {
  it("loads courses with their modules and SOPs from one file, for admins only, into one workspace", async () => {
    const { orgId, owner } = await makeWorkspace("import-a");
    const other = await makeWorkspace("import-b");
    const mate = await makeUser("mate@import-a.test", "user", "Mia Mate");
    await db.addOrganizationMember({ organizationId: orgId, userId: mate.id, role: "member" });
    const file = {
      courses: [
        {
          title: "Insurance Calls",
          blurb: "Calling insurers the same way every time.",
          word: "Calls",
          color: "#1d4e89",
          modules: [
            { title: "Before You Dial", summary: "Have the member ID ready.", steps: ["Open the client's coverage card", "Write down the member ID"], quiz: { question: "What do you need first?", options: ["The member ID", "The copay"], answer: 0 }, practice: "Look up the test client." },
            { title: "After the Call", steps: ["Add a note with the reference number"] },
          ],
        },
      ],
      sops: [{ title: "Calling an Insurer", area: "billing" as const, follows: "Front desk", when: "Before a claim is refiled", steps: [{ title: "Find the member ID", detail: "It is on the coverage card." }, { title: "Call the provider line" }] }],
    };
    await expect(caller(mate).training.importFile({ organizationId: orgId, ...file })).rejects.toThrow();
    await expect(caller(other.owner).training.importFile({ organizationId: orgId, ...file })).rejects.toThrow();
    const r = await caller(owner).training.importFile({ organizationId: orgId, ...file });
    expect([r.courses, r.sops]).toEqual([1, 1]);
    const home = await caller(owner).training.home({ organizationId: orgId });
    expect(home.courses.map((c) => [c.title, c.total])).toEqual([["Insurance Calls", 2]]);
    const sops = await caller(owner).sops.list({ organizationId: orgId });
    expect(JSON.stringify(sops)).toContain("Calling an Insurer");
    // Nothing lands in the other workspace.
    expect((await caller(other.owner).training.home({ organizationId: other.orgId })).courses).toEqual([]);
    expect(JSON.stringify(await caller(other.owner).sops.list({ organizationId: other.orgId }))).not.toContain("Calling an Insurer");
    // A quick check that points past its answers is turned away and nothing is added.
    const bad = { courses: [{ title: "Broken", modules: [{ title: "M", quiz: { question: "Q", options: ["a", "b"], answer: 4 } }] }] };
    await expect(caller(owner).training.importFile({ organizationId: orgId, ...bad })).rejects.toThrow(/not there/);
    expect((await caller(owner).training.home({ organizationId: orgId })).courses.length).toBe(1);
  });
});

describe("Courses loaded on deploy", () => {
  it("adds only what a workspace is missing, enrolls nobody, and turns a bad file away whole", async () => {
    const { loadCourseFile } = await import("../deploy/load-courses");
    const { orgId, owner } = await makeWorkspace("deployload-a");
    const other = await makeWorkspace("deployload-b");
    const file = {
      courses: [{ title: "Phone Skills", modules: [{ title: "Answering", steps: ["Say the practice name"], quiz: { question: "First words?", options: ["The practice name", "Hold please"], answer: 0 } }, { title: "Voicemail" }] }],
      sops: [{ title: "Answering the Phone", area: "front_desk", steps: [{ title: "Say the practice name" }] }],
    };
    expect(loadCourseFile(orgId, file)).toEqual({ courses: 1, sops: 1 });
    expect(loadCourseFile(orgId, file)).toEqual({ courses: 0, sops: 0 });
    const home = await caller(owner).training.home({ organizationId: orgId });
    expect(home.courses.map((c) => [c.title, c.total])).toEqual([["Phone Skills", 2]]);
    expect((await caller(owner).training.edit({ organizationId: orgId, courseId: home.courses[0].id })).people.some((p) => p.enrolled)).toBe(false);
    expect((await caller(other.owner).training.home({ organizationId: other.orgId })).courses).toEqual([]);
    // A second file adds its new course and leaves the one already there alone.
    expect(loadCourseFile(orgId, { courses: [...file.courses, { title: "Email Skills", modules: [] }] })).toEqual({ courses: 1, sops: 0 });
    expect(() => loadCourseFile(orgId, { courses: [{ title: "New One", modules: [] }, { title: "Bad", modules: [{ title: "M", quiz: { question: "Q", options: ["a", "b"], answer: 5 } }] }] })).toThrow(/not there/);
    expect((await caller(owner).training.home({ organizationId: orgId })).courses.length).toBe(2);
  });
});

describe("Training report, open enrollment and documents", () => {
  it("tracks time and quick check scores for the report, with no sign-off needed", async () => {
    const { orgId, owner } = await makeWorkspace("report-a");
    const other = await makeWorkspace("report-b");
    const learner = await makeUser("learner@report-a.test", "user", "Lena Learner");
    const mate = await makeUser("mate@report-a.test", "user", "Mia Mate");
    await db.addOrganizationMember({ organizationId: orgId, userId: learner.id, role: "chat" });
    await db.addOrganizationMember({ organizationId: orgId, userId: mate.id, role: "member" });
    const boss = caller(owner);
    const me = caller(learner);
    const { id: courseId } = await boss.training.addStarter({ organizationId: orgId });
    const mods = (await boss.training.home({ organizationId: orgId })).courses[0].modules;

    // By assignment only: nobody can enroll themselves, and the course is not offered.
    expect((await me.training.home({ organizationId: orgId })).catalog).toEqual([]);
    await expect(me.training.enrollSelf({ organizationId: orgId, courseId })).rejects.toThrow(/assignment/);
    // Opened up: it shows as an open course and the person enrolls themselves.
    await expect(caller(mate).training.setAccess({ organizationId: orgId, id: courseId, openEnroll: true })).rejects.toThrow();
    await boss.training.setAccess({ organizationId: orgId, id: courseId, openEnroll: true });
    expect((await me.training.home({ organizationId: orgId })).catalog.map((c) => c.title)).toEqual(["Front Desk and Billing"]);
    await expect(caller(other.owner).training.enrollSelf({ organizationId: orgId, courseId })).rejects.toThrow();
    await me.training.enrollSelf({ organizationId: orgId, courseId });
    expect((await me.training.home({ organizationId: orgId })).courses.length).toBe(1);

    // Time builds up only for the person taking the course, and one beat is capped.
    await me.training.time({ organizationId: orgId, moduleId: mods[0].id, seconds: 20, watch: 12 });
    await me.training.time({ organizationId: orgId, moduleId: mods[0].id, seconds: 20, watch: 0 });
    expect((await boss.training.time({ organizationId: orgId, moduleId: mods[0].id, seconds: 20, watch: 20 })).ok).toBe(false);
    await expect(me.training.time({ organizationId: orgId, moduleId: mods[0].id, seconds: 900, watch: 0 })).rejects.toThrow();
    // First module: wrong, then right. Second module: right the first time.
    await me.training.answer({ organizationId: orgId, moduleId: mods[0].id, choice: 1 });
    await me.training.answer({ organizationId: orgId, moduleId: mods[0].id, choice: 0 });
    await me.training.answer({ organizationId: orgId, moduleId: mods[1].id, choice: 0 });

    const r = await boss.training.report({ organizationId: orgId, courseId });
    expect(r.learners.length).toBe(1);
    const p = r.learners[0];
    expect([p.name, p.done, p.total, p.seconds, p.watchSeconds, p.quizzesTried, p.score]).toEqual(["Lena Learner", 2, 8, 40, 12, 2, 50]);
    expect([p.modules[0].quizTries, p.modules[0].quizFirstRight, p.modules[0].complete]).toEqual([2, false, true]);
    expect([p.modules[1].quizTries, p.modules[1].quizFirstRight]).toEqual([1, true]);
    // The report is for admins and the trainer only, inside this workspace.
    await expect(me.training.report({ organizationId: orgId, courseId })).rejects.toThrow();
    await expect(caller(mate).training.report({ organizationId: orgId, courseId })).rejects.toThrow();
    await expect(caller(other.owner).training.report({ organizationId: orgId, courseId })).rejects.toThrow();

    // Documents: SOPs from this workspace show in the course; one from another workspace is left out.
    const mine = await boss.sops.create({ organizationId: orgId, title: "Answering the Phone", area: "front_desk", steps: [{ title: "Say the practice name", detail: "", imageUrl: null }] });
    const theirs = await caller(other.owner).sops.create({ organizationId: other.orgId, title: "Their Private SOP", area: "front_desk", steps: [{ title: "x", detail: "", imageUrl: null }] });
    await boss.training.setDocs({ organizationId: orgId, id: courseId, sopIds: [mine.id, theirs.id] });
    const home = await me.training.home({ organizationId: orgId });
    expect(home.docs[courseId].map((x) => x.title)).toEqual(["Answering the Phone"]);
    expect(JSON.stringify(home)).not.toContain("Their Private SOP");
  });
  it("lets a manager set who takes a course in one save, and keeps learners and outsiders out", async () => {
    const { orgId, owner } = await makeWorkspace("training-enroll");
    const a = await makeUser("a@training-enroll.test", "user", "Avery One");
    const b = await makeUser("b@training-enroll.test", "user", "Blake Two");
    const stranger = await makeUser("s@training-enroll.test", "user", "Sam Outside");
    await db.addOrganizationMember({ organizationId: orgId, userId: a.id, role: "chat" });
    await db.addOrganizationMember({ organizationId: orgId, userId: b.id, role: "chat" });
    const boss = caller(owner);
    const { id: courseId } = await boss.training.addStarter({ organizationId: orgId });

    let home = await boss.training.home({ organizationId: orgId });
    expect(home.people.map((p) => p.name)).toEqual(expect.arrayContaining(["Avery One", "Blake Two"]));
    expect(home.learnerIds[courseId]).toEqual([]);

    expect(await boss.training.setLearners({ organizationId: orgId, courseId, userIds: [a.id, b.id] })).toEqual({ learners: 2 });
    expect((await caller(a).training.home({ organizationId: orgId })).courses.length).toBe(1);
    // Saving again without one person removes only that person.
    await boss.training.setLearners({ organizationId: orgId, courseId, userIds: [b.id] });
    home = await boss.training.home({ organizationId: orgId });
    expect(home.learnerIds[courseId]).toEqual([b.id]);
    expect((await caller(a).training.home({ organizationId: orgId })).courses).toEqual([]);

    // A learner sees no people list and cannot enroll anyone; someone outside the workspace cannot be added.
    const mine = await caller(b).training.home({ organizationId: orgId });
    expect(mine.people).toEqual([]);
    expect(mine.learnerIds).toEqual({});
    await expect(caller(b).training.setLearners({ organizationId: orgId, courseId, userIds: [a.id] })).rejects.toThrow();
    await expect(boss.training.setLearners({ organizationId: orgId, courseId, userIds: [stranger.id] })).rejects.toThrow(/not in this workspace/);
    expect((await boss.training.home({ organizationId: orgId })).learnerIds[courseId]).toEqual([b.id]);
  });
});
