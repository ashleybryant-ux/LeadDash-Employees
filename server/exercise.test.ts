import { beforeEach, describe, expect, it, vi } from "vitest";

let drafted: any = null;
vi.mock("./_core/llm", async (orig) => {
  const actual: any = await orig();
  return { ...actual, generateJson: vi.fn(async (opts: any) => (opts.schemaName === "training_exercise" ? drafted : {})) };
});

import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { LIBRARY, clean, grade, type Event } from "./work/exercise";

/**
 * Training exercises: a learner works a practice screen inside a lesson and
 * is graded on what they did, in order. The answers stay on the server.
 */
const claim = LIBRARY[0].exercise;
const perfect: Event[] = [
  { t: "answer", question: "first", option: 1 },
  { t: "open", tab: "claim" },
  { t: "open", tab: "card" },
  { t: "open", tab: "claim" },
  { t: "save", tab: "claim", field: "memberId", value: " w283910447 " },
  { t: "save", tab: "claim", field: "dob", value: "04/21/1988" },
  { t: "action", action: "resubmit" },
  { t: "answer", question: "again", option: 2 },
  { t: "note", text: "Corrected the member ID and date of birth to match the card, then resubmitted." },
];

describe("Training exercises", () => {
  beforeEach(() => { drafted = null; });

  it("grades what was done and the order it was done in", () => {
    expect(grade(claim, perfect)).toMatchObject({ score: 100, passed: true });

    // Changed the claim before ever looking at the card, left the date of birth wrong, and touched the diagnosis.
    const sloppy: Event[] = [
      { t: "answer", question: "first", option: 0 },
      { t: "open", tab: "claim" },
      { t: "save", tab: "claim", field: "memberId", value: "W283910447" },
      { t: "save", tab: "claim", field: "dx", value: "F32.1" },
      { t: "open", tab: "card" },
      { t: "action", action: "resubmit" },
      { t: "answer", question: "again", option: 2 },
    ];
    const g = grade(claim, sloppy);
    const by = Object.fromEntries(g.results.map((r) => [r.label, r]));
    expect(by["Looked at the insurance card before changing anything"]).toMatchObject({ ok: false, detail: "You opened Insurance Card after you had already changed something." });
    expect(by["Fixed the member ID to match the card"].ok).toBe(true);
    expect(by["Fixed the date of birth to match the card"]).toMatchObject({ ok: false, detail: "Date of Birth says 04/12/1988. It should be 04/21/1988." });
    expect(by["Left the diagnosis alone"].ok).toBe(false);
    expect(by["Resubmitted the claim after fixing it"].ok).toBe(true);
    expect(by["Added a chart note about the change"]).toMatchObject({ ok: false, detail: "You did not add a chart note." });
    expect(by["Knew what to check first"].detail).toContain("The answer is: The member ID and date of birth against the card.");
    expect(g).toMatchObject({ score: 38, passed: false });

    // Resubmitting and then fixing the claim does not count as resubmitting the fixed claim.
    const early = perfect.filter((e) => e.t !== "action");
    early.splice(4, 0, { t: "action", action: "resubmit" });
    expect(grade(claim, early).results.find((r) => r.label === "Resubmitted the claim after fixing it")).toMatchObject({ ok: false });
    // A reply only counts as read once it has been asked for.
    const card = LIBRARY[1].exercise;
    const tooSoon: Event[] = [{ t: "open", tab: "messages" }, { t: "action", action: "ask" }];
    expect(grade(card, tooSoon).results.find((r) => r.label === "Read the client's reply")).toMatchObject({ ok: false, detail: "You did not open Messages after pressing Ask for a New Card." });
    expect(grade(card, [...tooSoon, { t: "open", tab: "messages" }]).results.find((r) => r.label === "Read the client's reply")!.ok).toBe(true);
    // A field that cannot be edited on the screen cannot be changed by sending a save for it.
    expect(grade(claim, [...perfect, { t: "save", tab: "claim", field: "payer", value: "Cigna" }]).score).toBe(100);
  });

  it("every exercise that comes with the app can be passed, uses no dashes, and survives its own clean-up", () => {
    for (const { exercise: x } of LIBRARY) {
      expect(JSON.stringify(x)).not.toMatch(/[\u2014\u2013]/);
      expect(clean(x)!.checks).toEqual(x.checks);
      expect(clean(x)!.tabs.map((t) => t.key)).toEqual(x.tabs.map((t) => t.key));
      expect(clean(x)!.questions).toEqual(x.questions);
      expect(x.checks.length).toBeGreaterThanOrEqual(6);
      expect(grade(x, []).passed).toBe(false);
      expect(new Set(x.questions.map((q) => q.answer)).size).toBe(x.questions.length);
    }
  });

  it("a learner takes the exercise in a lesson; the screen never gets the answers; the trainer sees the best try", async () => {
    const { orgId, owner } = await makeWorkspace("exercise-a");
    const learner = await makeUser("learner@exercise-a.test", "user", "Casey Learner");
    await db.addOrganizationMember({ organizationId: orgId, userId: learner.id, role: "chat" });
    const boss = caller(owner);
    const me = caller(learner);
    const { id: courseId } = await boss.training.addStarter({ organizationId: orgId });
    await boss.training.enroll({ organizationId: orgId, courseId, userId: learner.id, on: true });
    const mods = (await boss.training.home({ organizationId: orgId })).courses[0].modules;
    const lessonId = mods.find((m) => m.title === "Filing Claims and Member IDs")!.id;

    const lesson = await me.training.lesson({ organizationId: orgId, moduleId: lessonId });
    expect(lesson.exercise).toMatchObject({ attempts: 0, best: null });
    expect(lesson.exercise!.screen).toMatchObject({ checks: 8, pass: 80 });
    const sent = JSON.stringify(lesson.exercise);
    expect(sent).not.toContain("equals");
    expect(sent).not.toContain('"answer"');
    expect(sent).not.toContain("Fixed the member ID");

    const first = await me.training.exerciseSubmit({ organizationId: orgId, moduleId: lessonId, seconds: 200, events: perfect.filter((e) => e.t !== "note" && !(e.t === "save" && e.field === "dob")) });
    expect(first).toMatchObject({ score: 75, passed: false, attempt: 1 });
    const second = await me.training.exerciseSubmit({ organizationId: orgId, moduleId: lessonId, seconds: 140, events: perfect });
    expect(second).toMatchObject({ score: 100, passed: true, attempt: 2 });
    await me.training.exerciseSubmit({ organizationId: orgId, moduleId: lessonId, seconds: 30, events: [] });
    expect((await me.training.lesson({ organizationId: orgId, moduleId: lessonId })).exercise).toMatchObject({ attempts: 3, best: { score: 100, passed: true, seconds: 140 } });

    // Only the trainer and admins see the report. Someone outside the course cannot send a try.
    await expect(me.training.exerciseReport({ organizationId: orgId, courseId })).rejects.toThrow(/Only the trainer and admins/);
    const outsider = await makeUser("other@exercise-a.test", "user", "Pat Outside");
    await db.addOrganizationMember({ organizationId: orgId, userId: outsider.id, role: "chat" });
    await expect(caller(outsider).training.exerciseSubmit({ organizationId: orgId, moduleId: lessonId, seconds: 1, events: [] })).rejects.toThrow(/not in this course/);
    const rep = await boss.training.exerciseReport({ organizationId: orgId, courseId });
    expect(rep).toMatchObject({ exercises: 3, lessons: 8, passed: 1, total: 3, average: 100, again: 0 });
    expect(rep.rows.find((r) => r.moduleId === lessonId)).toMatchObject({ name: "Casey Learner", score: 100, attempts: 3, passed: true, missed: [] });
    expect(rep.without).toBe(5);
  });

  it("writes an exercise for a lesson that has none, and throws out the parts that could not be graded", async () => {
    const { orgId, owner } = await makeWorkspace("exercise-b");
    const boss = caller(owner);
    const { id: courseId } = await boss.training.addStarter({ organizationId: orgId });
    drafted = {
      scenario: "The test client Morgan Hale has a balance from two sessions. Send the reminder the lesson teaches.",
      minutes: 4,
      tabs: [
        { key: "balance", label: "Balance", alert: "", note: false, lines: ["Nov 3, 2026: $40.00", "Nov 10, 2026: $40.00"], fields: [{ key: "plan", label: "Payment Plan", value: "None", edit: true, options: ["Offered", "Declined"] }], actions: [{ key: "remind", label: "Send Reminder" }] },
        { key: "balance", label: "Duplicate", alert: "", note: false, lines: [], fields: [], actions: [] },
        { key: "notes", label: "Chart Notes", alert: "", note: true, lines: [], fields: [], actions: [] },
      ],
      questions: [{ key: "what", when: "action:nothing", question: "What belongs in every balance reminder?", options: ["The dates, the total and a plan offer", "The diagnosis"], answer: 0 }],
      checks: [
        { kind: "field", label: "Offered a payment plan", tab: "balance", field: "plan", equals: "Offered", action: "", notBefore: "", afterSaves: false, beforeEdit: false, any: [], question: "" },
        { kind: "action", label: "Sent the reminder", tab: "", field: "", equals: "", action: "remind", notBefore: "", afterSaves: true, beforeEdit: false, any: [], question: "" },
        { kind: "action", label: "Pressed a button that is not there", tab: "", field: "", equals: "", action: "ghost", notBefore: "", afterSaves: false, beforeEdit: false, any: [], question: "" },
        { kind: "note", label: "Added a chart note", tab: "", field: "", equals: "", action: "", notBefore: "", afterSaves: false, beforeEdit: false, any: ["reminder", "balance"], question: "" },
        { kind: "question", label: "Knew what a reminder holds", tab: "", field: "", equals: "", action: "", notBefore: "", afterSaves: false, beforeEdit: false, any: [], question: "what" },
      ],
    };
    const got = await boss.training.addExercises({ organizationId: orgId, courseId });
    expect(got).toMatchObject({ added: 5, skipped: [], lessons: 8 });
    const mods = (await boss.training.home({ organizationId: orgId })).courses[0].modules;
    const wrote = (await boss.training.lesson({ organizationId: orgId, moduleId: mods.find((m) => /Balance/i.test(m.title))!.id })).exercise!.screen;
    expect(wrote.tabs.map((t) => t.label)).toEqual(["Balance", "Chart Notes"]);
    expect(wrote.checks).toBe(4);
    expect(wrote.tabs[0].fields![0].options).toEqual(["None", "Offered", "Declined"]);
    // The question was tied to a button that does not exist, so it is asked at the end instead.
    expect(wrote.questions).toEqual([{ key: "what", when: "end", question: "What belongs in every balance reminder?", options: ["The dates, the total and a plan offer", "The diagnosis"] }]);

    // Nothing usable back from the model: the lesson is named, and nothing is saved for it.
    const { orgId: org2, owner: owner2 } = await makeWorkspace("exercise-c");
    const { id: course2 } = await caller(owner2).training.addStarter({ organizationId: org2 });
    drafted = { scenario: "", tabs: [] };
    const none = await caller(owner2).training.addExercises({ organizationId: org2, courseId: course2 });
    expect(none.added).toBe(0);
    expect(none.skipped).toHaveLength(5);
  });
});
