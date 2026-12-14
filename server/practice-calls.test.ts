import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";

/**
 * Practice calls: a learner talks to a lesson's made-up prospect, the call is
 * scored, and the trainer sees it in the course report. The AI is not called in tests.
 */
const CALL = { prospect: "Solo therapist who uses another EHR", situation: "Likes the demo. Says the price is too high.", goal: "Book the onboarding call", skills: ["Opening", "Discovery Questions"], minutes: 10 as const, passing: 75, voice: "woman" as const };

describe("Practice calls", () => {
  it("runs a call from start to score, counts the lesson done, and shows it to the trainer only", async () => {
    const { orgId, owner } = await makeWorkspace("practice-a");
    const learner = await makeUser("learner@practice-a.test", "user", "Casey Learner");
    const other = await makeUser("other@practice-a.test", "user", "Olive Other");
    await db.addOrganizationMember({ organizationId: orgId, userId: learner.id, role: "chat" });
    await db.addOrganizationMember({ organizationId: orgId, userId: other.id, role: "chat" });
    const boss = caller(owner);
    const me = caller(learner);
    const { id: courseId } = await boss.training.saveCourse({ organizationId: orgId, title: "Sales Calls", blurb: "", word: "Sales", color: "#0d3b2e", trainerUserId: null });
    const { id: moduleId } = await boss.training.saveModule({ organizationId: orgId, courseId, title: "The Price Objection", summary: "", videoUrl: "", steps: ["Ask first."], quiz: null, practice: "", call: CALL });

    // Saving the lesson again without the call leaves the call as it was.
    await boss.training.saveModule({ organizationId: orgId, courseId, id: moduleId, title: "The Price Objection", summary: "", videoUrl: "", steps: ["Ask first."], quiz: null, practice: "" });
    expect((await boss.training.edit({ organizationId: orgId, courseId })).modules[0].call?.goal).toBe("Book the onboarding call");

    // Not enrolled: no way in.
    await expect(me.training.callStart({ organizationId: orgId, moduleId })).rejects.toThrow(/not in this course/);
    await boss.training.setLearners({ organizationId: orgId, courseId, userIds: [learner.id, other.id] });
    expect((await me.training.lesson({ organizationId: orgId, moduleId })).module.call.skills).toEqual(["Opening", "Discovery Questions"]);

    const started = await me.training.callStart({ organizationId: orgId, moduleId });
    expect(started.text).toContain("prospect");
    // The call opens with instructions made from the lesson's setup.
    expect(started.intro).toContain("I will play solo therapist who uses another EHR.");
    expect(started.intro).toContain("Your goal is to book the onboarding call.");
    // Someone else cannot speak on, end or see my call.
    await expect(caller(other).training.callTurn({ organizationId: orgId, callId: started.id, text: "Hi", at: 1 })).rejects.toThrow(/gone/);
    await expect(caller(other).training.callEnd({ organizationId: orgId, callId: started.id, talkSeconds: 1, longestSeconds: 1 })).rejects.toThrow(/gone/);

    const a = await me.training.callTurn({ organizationId: orgId, callId: started.id, text: "Thanks for your time. What do you pay now?", at: 3 });
    expect(a.text).toMatch(/price/);
    // Only the caller gets the prospect's voice, and only for words the prospect said (no voice in tests, so null).
    expect(await me.training.callVoice({ organizationId: orgId, callId: started.id, text: a.text })).toEqual({ audio: null });
    await expect(caller(other).training.callVoice({ organizationId: orgId, callId: started.id, text: a.text })).rejects.toThrow(/gone/);
    await me.training.callTurn({ organizationId: orgId, callId: started.id, text: "That is a strong reason. Can we book your onboarding call?", at: 20 });
    const done = await me.training.callEnd({ organizationId: orgId, callId: started.id, talkSeconds: 30, longestSeconds: 12 });
    expect(done.status).toBe("done");
    expect(done.score).toBe(90);
    expect(done.passed).toBe(true);
    expect(done.questions).toBe(2);
    expect(done.booked).toBe(true);
    expect(done.turns.length).toBe(5);
    expect(done.skills.map((s) => s.name)).toEqual(["Opening", "Discovery Questions"]);
    // A finished call cannot be added to.
    await expect(me.training.callTurn({ organizationId: orgId, callId: started.id, text: "One more thing", at: 40 })).rejects.toThrow(/ended/);

    // The lesson counts as done, and the call is on my list but not on anyone else's.
    expect((await me.training.lesson({ organizationId: orgId, moduleId })).mine.lessonDone).toBe(true);
    expect((await me.training.calls({ organizationId: orgId, moduleId })).length).toBe(1);
    expect(await caller(other).training.calls({ organizationId: orgId, moduleId })).toEqual([]);

    // A call with almost nothing said is dropped, not scored.
    const short = await me.training.callStart({ organizationId: orgId, moduleId });
    expect((await me.training.callEnd({ organizationId: orgId, callId: short.id, talkSeconds: 0, longestSeconds: 0 })).status).toBe("dropped");
    expect((await me.training.calls({ organizationId: orgId, moduleId })).length).toBe(1);

    // The trainer's report: the learner's calls, skills and habits. A learner cannot open it.
    const rep = await boss.training.callReport({ organizationId: orgId, courseId });
    expect(rep.userId).toBe(learner.id);
    expect(rep.total).toBe(1);
    expect(rep.ready).toBe(false);
    expect(rep.passedOfLast3).toBe(1);
    expect(rep.skills).toEqual([{ name: "Opening", first: 90, latest: 90 }, { name: "Discovery Questions", first: 90, latest: 90 }]);
    expect(rep.habits.questions).toBe(2);
    expect(rep.calls[0].lesson).toBe("The Price Objection");
    expect((await boss.training.callReport({ organizationId: orgId, courseId, userId: other.id })).total).toBe(0);
    await expect(me.training.callReport({ organizationId: orgId, courseId })).rejects.toThrow(/Only the trainer/);

    // Another workspace cannot reach the call or the report.
    const { orgId: org2, owner: owner2 } = await makeWorkspace("practice-b");
    await expect(caller(owner2).training.callReport({ organizationId: org2, courseId })).rejects.toThrow(/gone/);
    await expect(caller(owner2).training.callTurn({ organizationId: org2, callId: started.id, text: "Hi", at: 1 })).rejects.toThrow(/gone/);

    // Removing the lesson removes its calls.
    await boss.training.removeModule({ organizationId: orgId, id: moduleId });
    expect((await boss.training.callReport({ organizationId: orgId, courseId })).total).toBe(0);
  });

  it("lets any lesson be practiced out loud with the coach, recorded and scored, without finishing the lesson", async () => {
    const { orgId, owner } = await makeWorkspace("practice-d");
    const boss = caller(owner);
    const { id: courseId } = await boss.training.saveCourse({ organizationId: orgId, title: "Front Desk", blurb: "", word: "Desk", color: "#0d3b2e", trainerUserId: null });
    const { id: moduleId } = await boss.training.saveModule({ organizationId: orgId, courseId, title: "Declined Cards", summary: "What to do when a card is declined.", videoUrl: "", steps: ["Call the client.", "Ask for a new card."], quiz: null, practice: "" });
    const lesson = await boss.training.lesson({ organizationId: orgId, moduleId });
    expect(lesson.module.call.auto).toBe(true);
    // The AI's brief (the lesson's steps) never goes to the browser with the setup.
    expect(JSON.stringify(lesson.module.call)).not.toContain("brief");
    const c = await boss.training.callStart({ organizationId: orgId, moduleId });
    // The coach says which lesson this is, who it plays and what to do, and its voice covers those words.
    expect(c.intro).toContain("This practice is on the lesson Declined Cards.");
    expect(c.intro).toContain("Ask for a new card.");
    expect(await boss.training.callVoice({ organizationId: orgId, callId: c.id, text: "Here is what to do." })).toEqual({ audio: null });
    await boss.training.callTurn({ organizationId: orgId, callId: c.id, text: "Hello, I am calling about your card.", at: 2 });
    await boss.training.callTurn({ organizationId: orgId, callId: c.id, text: "Do you have a new card we can use?", at: 15 });
    const done = await boss.training.callEnd({ organizationId: orgId, callId: c.id, talkSeconds: 10, longestSeconds: 5 });
    expect(done.status).toBe("done");
    expect(done.skills.length).toBe(4);
    expect((await boss.training.lesson({ organizationId: orgId, moduleId })).mine.lessonDone).toBe(false);
    // It shows in the report, and the lesson is listed as a scenario because it has a call.
    const rep = await boss.training.callReport({ organizationId: orgId, courseId, userId: owner.id });
    expect(rep.total).toBe(1);
    expect(rep.lessons.map((l) => l.title)).toEqual(["Declined Cards"]);
    expect(rep.cost.cap).toBe(10);
    expect(rep.calls[0].intro).toContain("I will play Marcus, a made-up client.");
    // Once the month's practice spend reaches the limit, no new call starts in this workspace.
    const { getDb } = await import("./db");
    const { trCalls } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    getDb().update(trCalls).set({ setup: JSON.stringify({ cost: 10.5 }) }).where(eq(trCalls.id, c.id)).run();
    expect((await boss.training.callReport({ organizationId: orgId, courseId, userId: owner.id })).cost.spent).toBe(10.5);
    await expect(boss.training.callStart({ organizationId: orgId, moduleId })).rejects.toThrow(/practice call budget/);
  });

  it("shows what keeps happening once it shows up on two calls", async () => {
    const { orgId, owner } = await makeWorkspace("practice-c");
    const boss = caller(owner);
    const { id: courseId } = await boss.training.saveCourse({ organizationId: orgId, title: "Sales Calls", blurb: "", word: "Sales", color: "#0d3b2e", trainerUserId: null });
    const { id: moduleId } = await boss.training.saveModule({ organizationId: orgId, courseId, title: "Demo Call", summary: "", videoUrl: "", steps: [], quiz: null, practice: "", call: CALL });
    for (let i = 0; i < 2; i++) {
      const c = await boss.training.callStart({ organizationId: orgId, moduleId });
      await boss.training.callTurn({ organizationId: orgId, callId: c.id, text: "Let me tell you about the product", at: 2 });
      await boss.training.callTurn({ organizationId: orgId, callId: c.id, text: "It does a lot of things", at: 30 });
      await boss.training.callEnd({ organizationId: orgId, callId: c.id, talkSeconds: 50, longestSeconds: 48 });
    }
    const rep = await boss.training.callReport({ organizationId: orgId, courseId, userId: owner.id });
    expect(rep.total).toBe(2);
    expect(rep.calls[0].passed).toBe(false);
    const texts = rep.issues.map((x) => x.text);
    expect(texts).toContain("Scores under passing on Opening.");
    expect(texts.join(" ")).toMatch(/Asks fewer than 8 questions|next step/);
    expect(rep.issues.every((x) => x.count === 2)).toBe(true);
  });
});
