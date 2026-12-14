import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, listMembers } from "../db";
import { trCalls, trCourses, trEnrollments, trModules, trProgress, type TrCourse, type TrModule, type TrProgress } from "../../drizzle/schema";

/**
 * Training: courses a workspace trains its people with. A course is a list
 * of modules. Each module is a lesson (video, steps, a quick check and a
 * practice task) and also one skill on the skill path, which the trainer
 * signs off in three stages: Shown, Done With Help, Done Alone.
 */

export type Quiz = { question: string; options: string[]; answer: number; right: string; wrong: string };
export type Stage = "none" | "shown" | "help" | "alone";
export const STAGES: Stage[] = ["none", "shown", "help", "alone"];
export const STAGE_LABEL: Record<Stage, string> = { none: "Not Started", shown: "Shown", help: "With Help", alone: "Done Alone" };

const parse = <T>(raw: string, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

export function quizOf(m: TrModule): Quiz | null {
  const q = parse<Quiz | null>(m.quiz, null);
  return q && q.question && Array.isArray(q.options) && q.options.length >= 2 ? q : null;
}
export const stepsOf = (m: TrModule) => parse<string[]>(m.steps, []).filter((s) => typeof s === "string" && s.trim());

// ---------- reads ----------

export function courses(orgId: number) {
  return getDb().select().from(trCourses).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.archived, false))).orderBy(asc(trCourses.position), asc(trCourses.id)).all();
}
export function course(orgId: number, id: number) {
  return getDb().select().from(trCourses).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.id, id))).all()[0] ?? null;
}
export function modules(orgId: number, courseId: number) {
  return getDb().select().from(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.courseId, courseId))).orderBy(asc(trModules.position), asc(trModules.id)).all();
}
export function moduleById(orgId: number, id: number) {
  return getDb().select().from(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.id, id))).all()[0] ?? null;
}
export function enrolled(orgId: number, courseId: number) {
  return getDb().select().from(trEnrollments).where(and(eq(trEnrollments.organizationId, orgId), eq(trEnrollments.courseId, courseId))).all().map((e) => e.userId);
}
export function isEnrolled(orgId: number, courseId: number, userId: number) {
  return enrolled(orgId, courseId).includes(userId);
}
function progressFor(orgId: number, userId: number, moduleIds: number[]) {
  if (moduleIds.length === 0) return new Map<number, TrProgress>();
  const rows = getDb().select().from(trProgress).where(and(eq(trProgress.organizationId, orgId), eq(trProgress.userId, userId), inArray(trProgress.moduleId, moduleIds))).all();
  return new Map(rows.map((r) => [r.moduleId, r]));
}

/** A learner's standing on one module, as the screens show it. */
export function standing(p: TrProgress | undefined, hasQuiz: boolean) {
  const lessonDone = !!p?.lessonDoneAt;
  const quizPassed = !!p?.quizPassedAt;
  const complete = lessonDone && (!hasQuiz || quizPassed);
  return { lessonDone, quizPassed, complete, practiceText: p?.practiceText ?? "", practiceAt: p?.practiceAt ?? null, stage: (p?.stage ?? "none") as Stage, signedBy: p?.signedBy ?? "", signedAt: p?.signedAt ?? null };
}

/** One course with a learner's progress on every module. */
export function courseView(orgId: number, c: TrCourse, userId: number) {
  const mods = modules(orgId, c.id);
  const prog = progressFor(orgId, userId, mods.map((m) => m.id));
  const rows = mods.map((m, i) => ({ id: m.id, number: i + 1, title: m.title, summary: m.summary, hasVideo: !!m.videoUrl, hasQuiz: !!quizOf(m), ...standing(prog.get(m.id), !!quizOf(m)) }));
  const done = rows.filter((r) => r.complete).length;
  const signed = rows.filter((r) => r.stage === "alone").length;
  const next = rows.find((r) => !r.complete) ?? null;
  return {
    id: c.id,
    title: c.title,
    blurb: c.blurb,
    word: c.word || c.title,
    color: c.color,
    trainerUserId: c.trainerUserId,
    modules: rows,
    done,
    signed,
    total: rows.length,
    percent: rows.length ? Math.round((done / rows.length) * 100) : 0,
    nextModuleId: next?.id ?? null,
    nextTitle: next?.title ?? "",
    nextNumber: next?.number ?? 0,
  };
}

/** Everyone taking a course, with each person's stage on every skill, for the trainer. */
export async function teamView(orgId: number, c: TrCourse) {
  const mods = modules(orgId, c.id);
  const ids = enrolled(orgId, c.id);
  const members = await listMembers(orgId);
  return ids.map((userId) => {
    const who = members.find((m) => m.userId === userId);
    const v = courseView(orgId, c, userId);
    const waiting = v.modules.filter((m) => m.complete && m.stage !== "alone").length;
    return { userId, name: who?.name || who?.email || "Someone", avatarUrl: who?.avatarUrl ?? null, done: v.done, signed: v.signed, total: mods.length, waiting, modules: v.modules.map((m) => ({ id: m.id, stage: m.stage, complete: m.complete, signedBy: m.signedBy, signedAt: m.signedAt, practiceText: m.practiceText })) };
  });
}

// ---------- learner actions ----------

function touch(orgId: number, moduleId: number, userId: number, set: Partial<TrProgress>) {
  const d = getDb();
  const has = d.select().from(trProgress).where(and(eq(trProgress.moduleId, moduleId), eq(trProgress.userId, userId))).all()[0];
  if (has) d.update(trProgress).set(set).where(eq(trProgress.id, has.id)).run();
  else d.insert(trProgress).values({ organizationId: orgId, moduleId, userId, ...set }).run();
}
export function markLesson(orgId: number, moduleId: number, userId: number) {
  touch(orgId, moduleId, userId, { lessonDoneAt: new Date() });
}
/** Checks the answer on the server. A right answer passes the quick check and finishes the lesson. */
export function answerQuiz(orgId: number, m: TrModule, userId: number, choice: number) {
  const q = quizOf(m);
  if (!q) return { right: true, text: "" };
  const right = choice === q.answer;
  // Every try is counted, and the first try is remembered for the score.
  const had = getDb().select().from(trProgress).where(and(eq(trProgress.moduleId, m.id), eq(trProgress.userId, userId))).all()[0];
  touch(orgId, m.id, userId, { quizTries: (had?.quizTries ?? 0) + 1, ...((had?.quizTries ?? 0) === 0 ? { quizFirstRight: choice === q.answer } : {}) });
  if (right) touch(orgId, m.id, userId, { quizPassedAt: new Date(), lessonDoneAt: new Date() });
  return { right, text: right ? q.right : q.wrong };
}
export function submitPractice(orgId: number, moduleId: number, userId: number, text: string) {
  touch(orgId, moduleId, userId, { practiceText: text.slice(0, 4000), practiceAt: new Date() });
}
export function signOff(orgId: number, moduleId: number, userId: number, stage: Stage, by: string) {
  touch(orgId, moduleId, userId, { stage, signedBy: stage === "none" ? "" : by, signedAt: stage === "none" ? null : new Date() });
}

// ---------- building courses ----------

export type CourseInput = { title: string; blurb: string; word: string; color: string; trainerUserId: number | null };
export type ModuleInput = { title: string; summary: string; videoUrl: string; steps: string[]; quiz: Quiz | null; practice: string; call?: { prospect: string; situation: string; goal: string; skills: string[]; minutes: number; passing: number; voice: "woman" | "man" } | null };

export function createCourse(orgId: number, input: CourseInput, by: string) {
  const position = courses(orgId).length;
  return getDb().insert(trCourses).values({ organizationId: orgId, ...input, position, createdBy: by }).returning().all()[0];
}
export function saveCourse(orgId: number, id: number, input: CourseInput) {
  getDb().update(trCourses).set(input).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.id, id))).run();
}
export function archiveCourse(orgId: number, id: number) {
  getDb().update(trCourses).set({ archived: true }).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.id, id))).run();
}
const moduleRow = (input: ModuleInput) => ({ title: input.title, summary: input.summary, videoUrl: input.videoUrl, steps: JSON.stringify(input.steps.map((s) => s.trim()).filter(Boolean)), quiz: input.quiz ? JSON.stringify(input.quiz) : "", practice: input.practice, ...(input.call === undefined ? {} : { call: input.call ? JSON.stringify(input.call) : "" }) });
export function addModule(orgId: number, courseId: number, input: ModuleInput) {
  const position = modules(orgId, courseId).length;
  return getDb().insert(trModules).values({ organizationId: orgId, courseId, position, ...moduleRow(input) }).returning().all()[0];
}
export function saveModule(orgId: number, id: number, input: ModuleInput) {
  getDb().update(trModules).set(moduleRow(input)).where(and(eq(trModules.organizationId, orgId), eq(trModules.id, id))).run();
}
export function removeModule(orgId: number, id: number) {
  const d = getDb();
  d.delete(trProgress).where(and(eq(trProgress.organizationId, orgId), eq(trProgress.moduleId, id))).run();
  d.delete(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.moduleId, id))).run();
  d.delete(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.id, id))).run();
}
export function moveModule(orgId: number, id: number, dir: -1 | 1) {
  const m = moduleById(orgId, id);
  if (!m) return;
  const list = modules(orgId, m.courseId);
  const i = list.findIndex((x) => x.id === id);
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  const d = getDb();
  list.forEach((x, n) => d.update(trModules).set({ position: n }).where(eq(trModules.id, x.id)).run());
}
export function setEnrolled(orgId: number, courseId: number, userId: number, on: boolean) {
  const d = getDb();
  if (on) {
    if (!isEnrolled(orgId, courseId, userId)) d.insert(trEnrollments).values({ organizationId: orgId, courseId, userId }).run();
  } else d.delete(trEnrollments).where(and(eq(trEnrollments.organizationId, orgId), eq(trEnrollments.courseId, courseId), eq(trEnrollments.userId, userId))).run();
}

// ---------- starter course ----------

const q = (question: string, options: string[], answer: number, right: string, wrong: string): Quiz => ({ question, options, answer, right, wrong });

/** A ready-made front desk and billing course any practice can start from and then edit. No client information. */
export const STARTER: { course: Omit<CourseInput, "trainerUserId">; modules: ModuleInput[] } = {
  course: { title: "Front Desk and Billing", blurb: "Booking, calls, copays, payments, claims and balances.", word: "Front Desk", color: "#0d3b2e" },
  modules: [
    {
      title: "Booking Clients from Outside Sources",
      summary: "An outside booking does not send intake forms",
      videoUrl: "",
      steps: ["Open the booking notice from the outside source.", "Note the client's name, date of birth, contact details and the time held.", "Call the client. No answer: leave a voicemail, then text the same day.", "When they call back, confirm the service and the state they will be in.", "Book the appointment in LeadDash EHR as an initial intake. This sends the forms.", "Add a note on the chart saying what you did."],
      quiz: q("A client booked through an outside source for Saturday. What do you do first in LeadDash EHR?", ["Book it as an initial intake", "Wait for the client to fill in forms", "Email the clinician"], 0, "Correct. Booking it as an initial intake is what sends the forms.", "Not yet. An outside source does not send forms. Try again."),
      practice: "Book the test client as an initial intake in the demo practice, then write the voicemail and the text you would send.",
    },
    {
      title: "Pre-Session Calls",
      summary: "Every new client hears from you before the first session",
      videoUrl: "",
      steps: ["Open tomorrow's schedule and list the first-time clients.", "Check that each one finished the intake forms and has a card on file.", "Call each client. Say who you are and why you are calling before anything else.", "Confirm the time, the place or video link, and the copay.", "Finish what is missing while you are on the phone.", "Add a note on the chart with what was confirmed."],
      quiz: q("What do you say first on a pre-session call?", ["Your name, the practice and why you are calling", "The amount the client owes", "The clinician's schedule"], 0, "Correct. State who you are and the purpose first.", "Not yet. Start with who you are and why you are calling."),
      practice: "Write your opening lines for a pre-session call, then practice them out loud with your coach.",
    },
    {
      title: "Declined Cards and Copays",
      summary: "Collect the copay before the session starts",
      videoUrl: "",
      steps: ["Look at today's sessions and the copay due for each one.", "Charge the card on file before the session.", "If the card is declined, call or text the client for a new card right away.", "Update the card on the chart and charge it again.", "If it is still unpaid at session time, tell the clinician and follow the practice's policy.", "Add a note on the chart."],
      quiz: q("A card is declined an hour before the session. What do you do?", ["Contact the client for a new card now", "Wait until after the session", "Cancel the appointment"], 0, "Correct. Reach the client before the session.", "Not yet. Contact the client for a new card before the session."),
      practice: "On the test client, record a declined card and write the text you would send.",
    },
    {
      title: "Posting ERAs and Payments",
      summary: "Post what the insurer paid the same day it arrives",
      videoUrl: "",
      steps: ["Open the new remittances from the clearinghouse.", "Match each payment to its claim and date of service.", "Post the insurance payment and any adjustment.", "Move what is left to the client when the plan says the client owes it.", "Check that the claim shows as paid.", "List anything that would not post so it can be fixed or reported."],
      quiz: q("After posting an insurance payment, a balance is left that the plan assigns to the client. What do you do?", ["Move it to the client's balance", "Write it off", "Bill the insurer again"], 0, "Correct. What the plan assigns to the client becomes the client's balance.", "Not yet. Move it to the client's balance."),
      practice: "Post the sample payment on the test client's claim in the demo practice.",
    },
    {
      title: "Filing Claims and Member IDs",
      summary: "A claim with the wrong member ID comes back",
      videoUrl: "",
      steps: ["Open the sessions that are ready to bill.", "Check the member ID, date of birth and name against the insurance card.", "Check the diagnosis, the service code and any modifier.", "Submit the claim.", "If a claim is rejected, read the reason, fix the field it names and send it again.", "Add a note on the chart when you change insurance details."],
      quiz: q("A claim is rejected because the member was not found. What do you check first?", ["The member ID and date of birth against the card", "The clinician's license", "The session length"], 0, "Correct. Start with the member ID and date of birth.", "Not yet. Compare the member ID and date of birth with the card."),
      practice: "Fix the member ID on the test client's rejected claim and submit it again.",
    },
    {
      title: "Collecting Balances",
      summary: "Friendly, clear and with a payment plan on offer",
      videoUrl: "",
      steps: ["Open the list of clients with a balance.", "Start with the oldest balances.", "Send a reminder that lists the dates of service and the total.", "Offer a payment plan in every reminder.", "Call when a reminder gets no answer.", "Add a note on the chart after each contact."],
      quiz: q("What belongs in every balance reminder?", ["The dates of service, the total and a payment plan offer", "The diagnosis", "A warning about collections"], 0, "Correct. Dates, total and a payment plan offer.", "Not yet. List the dates of service and the total, and offer a payment plan."),
      practice: "Write a balance reminder for the test client that offers a payment plan.",
    },
    {
      title: "Calling Insurers",
      summary: "Have the facts in front of you before you dial",
      videoUrl: "",
      steps: ["Gather the member ID, date of birth, dates of service and the claim number.", "Call the provider line on the back of the card or on the portal.", "Say who you are, the practice and the reason for the call.", "Ask your questions and write the answers down as you hear them.", "Get a reference number and the name of the person you spoke with.", "Add a note on the chart with the reference number."],
      quiz: q("What do you ask for before you hang up with an insurer?", ["A reference number and the representative's name", "The client's balance", "A fax number"], 0, "Correct. Always leave with a reference number and a name.", "Not yet. Ask for a reference number and the representative's name."),
      practice: "Write the opening of a call to an insurer about a claim, then practice it with your coach.",
    },
    {
      title: "Reporting LeadDash EHR Problems",
      summary: "A clear report gets fixed faster",
      videoUrl: "",
      steps: ["Stop and write down what you were doing when it happened.", "Note the screen, the button you pressed and what you expected.", "Take a screenshot with no client names showing.", "Use initials, never a client's full name, in the report.", "Send it to the person who handles LeadDash EHR problems at your practice.", "Keep working another way until it is fixed, and tell your trainer."],
      quiz: q("What must never be in a problem report?", ["A client's full name", "The screen you were on", "What you expected to happen"], 0, "Correct. Use initials only.", "Not yet. A client's full name never goes in a report. Use initials."),
      practice: "Write a sample problem report about the test client using initials only.",
    },
  ],
};

export function addStarter(orgId: number, by: string, trainerUserId: number | null) {
  const c = createCourse(orgId, { ...STARTER.course, trainerUserId }, by);
  for (const m of STARTER.modules) addModule(orgId, c.id, m);
  return c;
}

// ---------- time, enrollment, documents and the report ----------

/** Adds time on a lesson. The page reports in short beats, so one call can never add more than a minute. */
export function addTime(orgId: number, moduleId: number, userId: number, seconds: number, watch: number) {
  const add = Math.max(0, Math.min(60, Math.round(seconds)));
  const addWatch = Math.max(0, Math.min(60, Math.round(watch)));
  if (!add && !addWatch) return;
  const had = getDb().select().from(trProgress).where(and(eq(trProgress.moduleId, moduleId), eq(trProgress.userId, userId))).all()[0];
  touch(orgId, moduleId, userId, { seconds: (had?.seconds ?? 0) + add, watchSeconds: (had?.watchSeconds ?? 0) + addWatch });
}

export function setAccess(orgId: number, id: number, openEnroll: boolean) {
  getDb().update(trCourses).set({ openEnroll }).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.id, id))).run();
}
export const sopIdsOf = (c: TrCourse) => parse<number[]>(c.sopIds, []).filter((n) => Number.isInteger(n));
export function setDocs(orgId: number, id: number, sopIds: number[]) {
  getDb().update(trCourses).set({ sopIds: JSON.stringify(Array.from(new Set(sopIds)).slice(0, 60)) }).where(and(eq(trCourses.organizationId, orgId), eq(trCourses.id, id))).run();
}

/** What every learner did in a course: modules finished, time, video watched and quick check scores. */
export async function report(orgId: number, c: TrCourse) {
  const mods = modules(orgId, c.id);
  const ids = enrolled(orgId, c.id);
  const members = await listMembers(orgId);
  const quizzes = mods.filter((m) => !!quizOf(m)).length;
  return {
    course: { id: c.id, title: c.title, modules: mods.length, quizzes },
    learners: ids.map((userId) => {
      const who = members.find((m) => m.userId === userId);
      const prog = progressFor(orgId, userId, mods.map((m) => m.id));
      const rows = mods.map((m, i) => {
        const p = prog.get(m.id);
        const st = standing(p, !!quizOf(m));
        return { id: m.id, number: i + 1, title: m.title, complete: st.complete, finishedAt: p?.lessonDoneAt ?? null, seconds: p?.seconds ?? 0, watchSeconds: p?.watchSeconds ?? 0, hasQuiz: !!quizOf(m), quizTries: p?.quizTries ?? 0, quizFirstRight: p?.quizFirstRight ?? null, quizPassed: st.quizPassed, practiceText: st.practiceText };
      });
      const tried = rows.filter((r) => r.hasQuiz && r.quizTries > 0);
      const done = rows.filter((r) => r.complete).length;
      return {
        userId,
        name: who?.name || who?.email || "Someone",
        done,
        total: rows.length,
        percent: rows.length ? Math.round((done / rows.length) * 100) : 0,
        seconds: rows.reduce((n, r) => n + r.seconds, 0),
        watchSeconds: rows.reduce((n, r) => n + r.watchSeconds, 0),
        quizzesTried: tried.length,
        // The score counts a quick check as right only when the first try was right.
        score: tried.length ? Math.round((tried.filter((r) => r.quizFirstRight).length / tried.length) * 100) : null,
        modules: rows,
      };
    }),
  };
}
