import { and, asc, eq } from "drizzle-orm";
import { getDb, listMembers } from "../db";
import { trCalls, type TrCall, type TrModule } from "../../drizzle/schema";
import { generateJson, type JsonSchema } from "../_core/llm";
import { ENV } from "../_core/env";
import { tokenCost } from "../usage";

/**
 * Practice calls: a learner talks out loud to a made-up prospect on a lesson.
 * The browser hears the learner and sends each thing they say as text; the
 * prospect answers in character and in a voice. When the call ends it is
 * scored on the lesson's skills, and the trainer sees the recording, the
 * transcript and the score in the course report.
 *
 * The prospect is always invented. No client information belongs in a setup.
 */

export type CallSetup = { prospect: string; situation: string; goal: string; skills: string[]; minutes: number; passing: number; voice: "woman" | "man"; /** Made from the lesson for Practice With Coach, when the lesson has no call of its own. */ auto?: boolean; /** The lesson itself, for the AI only: never shown to the learner. */ brief?: string; /** What the coach says before the call starts: who it will play and what the learner should do. */ intro?: string; /** About what this call has cost in AI use, in dollars. */ cost?: number };
export type Turn = { who: "you" | "prospect"; text: string; at: number };
export type SkillScore = { name: string; score: number; note: string; turn: number };

/** What a good call looks like, for the Call Habits measures. One place, so the screens and the report agree. */
export const TARGETS = { talkShare: 50, questions: 8, longest: 45 };
export const MINUTES = [5, 10, 15, 20] as const;
const MAX_TURNS = 80;
const VOICES = { woman: "af_sarah", man: "am_michael" } as const;

const parse = <T>(raw: string, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** The lesson's call setup, or null when the lesson has no practice call. */
export function setupOf(m: Pick<TrModule, "call">): CallSetup | null {
  const c = parse<Partial<CallSetup> | null>(m.call, null);
  if (!c || !c.prospect || !c.goal) return null;
  const skills = (Array.isArray(c.skills) ? c.skills : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 8);
  if (skills.length === 0) return null;
  return {
    prospect: String(c.prospect),
    situation: String(c.situation ?? ""),
    goal: String(c.goal),
    skills,
    minutes: (MINUTES as readonly number[]).includes(Number(c.minutes)) ? Number(c.minutes) : 10,
    passing: Math.max(1, Math.min(100, Math.round(Number(c.passing) || 75))),
    voice: c.voice === "man" ? "man" : "woman",
  };
}

/**
 * Practice With Coach: any lesson can be practiced out loud. When the lesson has no call set up, the call is made
 * from the lesson itself: the coach plays whoever the learner would be talking to, and the lesson's steps are the standard.
 */
export function coachSetup(m: Pick<TrModule, "title" | "summary" | "steps">): CallSetup {
  const steps = parse<string[]>(m.steps, []).filter((x) => typeof x === "string" && x.trim());
  return {
    prospect: "The person you would be talking to in this lesson",
    situation: m.summary || m.title,
    goal: "Handle the conversation the way this lesson teaches",
    skills: ["Following the Lesson's Steps", "Clear and Friendly Wording", "Asking Questions", "Ending With a Clear Next Step"],
    minutes: 10,
    passing: 75,
    voice: "woman",
    auto: true,
    brief: `Lesson: ${m.title}. ${m.summary}\nThe steps the lesson teaches:\n${steps.map((x, i) => `${i + 1}. ${x}`).join("\n")}`.slice(0, 6000),
  };
}
/** The call a lesson gets: its own setup, or one made from the lesson. */
export const setupFor = (m: TrModule): CallSetup => setupOf(m) ?? coachSetup(m);
/** A setup as the learner may see it: without the AI's brief. */
export const shown = (s: CallSetup) => ({ prospect: s.prospect, situation: s.situation, goal: s.goal, skills: s.skills, minutes: s.minutes, passing: s.passing, voice: s.voice, auto: !!s.auto });

export const turnsOf = (c: TrCall) => parse<Turn[]>(c.turns, []);
export const skillsOf = (c: TrCall) => parse<SkillScore[]>(c.skills, []);
const listOf = (raw: string) => parse<string[]>(raw, []).filter((s) => typeof s === "string" && s.trim());

export function callById(orgId: number, id: number) {
  return getDb().select().from(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.id, id))).all()[0] ?? null;
}
function callsOf(orgId: number, courseId: number, userId: number) {
  return getDb().select().from(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.courseId, courseId), eq(trCalls.userId, userId))).orderBy(asc(trCalls.startedAt), asc(trCalls.id)).all();
}

// ---------- what practice costs ----------

/**
 * Practice calls spend only on the small model (never the writing gateway, never a paid voice), and a workspace
 * has a monthly limit: PRACTICE_CALL_CAP dollars, 10 unless set. The owner asked for both on 2026-12-14 so
 * practice can never run up a bill. Cost is worked out from the length of what was sent and returned.
 */
export const CAP = Math.max(0, Number(process.env.PRACTICE_CALL_CAP ?? 10) || 0);
const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };
export function spentThisMonth(orgId: number) {
  const rows = getDb().select({ setup: trCalls.setup, startedAt: trCalls.startedAt }).from(trCalls).where(eq(trCalls.organizationId, orgId)).all();
  const from = monthStart();
  return rows.filter((r) => new Date(r.startedAt).getTime() >= from).reduce((n, r) => n + (Number(parse<{ cost?: number }>(r.setup, {}).cost) || 0), 0);
}
/** One question to the small model for a call. Adds what it cost to the call's setup, which the caller saves. */
async function ask<T>(setup: CallSetup, q: { system: string; prompt: string; schemaName: string; schema: JsonSchema; temperature: number; timeoutMs: number }): Promise<T> {
  const got = await generateJson<T>({ ...q, maxTokens: 4000, quick: true, quickOnly: true });
  const tokens = (text: string) => Math.ceil(text.length / 3.5);
  setup.cost = (setup.cost ?? 0) + tokenCost(ENV.browserModel || "haiku", tokens(q.system) + tokens(q.prompt) + 400, tokens(JSON.stringify(got)));
  return got;
}

// ---------- the prospect ----------

const transcript = (turns: Turn[]) => turns.map((t) => `${t.who === "you" ? "Rep" : "Prospect"}: ${t.text}`).join("\n");

function prospectSystem(s: CallSetup) {
  return [
    "You are playing a prospect on a sales call so a new sales rep can practice. Stay in character the whole call.",
    `Who you are: ${s.prospect}.`,
    s.situation ? `Your situation and your concern: ${s.situation}` : "",
    `What the rep is trying to do: ${s.goal}. You do not know this is their goal.`,
    s.brief ? `For your background only, this is the lesson the rep is practicing. Give them a real chance to use its steps:\n${s.brief}` : "",
    "Rules: Speak as the prospect only, in the first person, one or two short sentences and under 35 words, the way a real person talks on the phone.",
    "Raise your concern early and hold it until the rep earns the answer by asking about your practice and speaking to what you said. Do not give in to a pitch that ignores your concern.",
    "If the rep asks good questions and answers your concern, warm up and agree to the next step when they ask for it. If they never ask for it, do not offer it.",
    "Answer questions with realistic, specific details you make up and keep consistent. Never coach the rep, never mention that this is practice, never use stage directions, lists or symbols.",
  ]
    .filter(Boolean)
    .join("\n");
}

const LINE_SCHEMA: JsonSchema = { type: "object", additionalProperties: false, required: ["line"], properties: { line: { type: "string", description: "What the prospect says next, one or two short spoken sentences, nothing else" } } };

/** The prospect's next line. In tests the AI is not called. */
async function prospectLine(s: CallSetup, turns: Turn[]): Promise<string> {
  if (process.env.NODE_ENV === "test") return turns.length === 0 ? "Hello, this is the prospect." : "I am still not sure about the price.";
  const prompt = turns.length === 0 ? "The rep has just called you. Answer the phone in one short sentence. Do not raise your concern yet." : `The call so far:\n${transcript(turns.slice(-30))}\n\nSay your next line as the prospect.`;
  // A call needs an answer in a second or two, so the line comes from the quick model with no thinking when the server has it.
  // The limit is roomy on purpose: a model that thinks first spent a small limit on thinking and cut the line off mid-word (2026-12-14).
  const got = await ask<{ line: string }>(s, { system: prospectSystem(s), prompt, schemaName: "prospect_line", schema: LINE_SCHEMA, temperature: 0.8, timeoutMs: 30_000 });
  const out = String(got?.line ?? "");
  return out.replace(/^\s*(prospect|caller)\s*:\s*/i, "").replace(/[*_#]/g, "").trim().slice(0, 700) || "Sorry, can you say that again?";
}

/** The line as speech (MP3 as a data link) from LeadDash voices, or null so the browser speaks it instead. */
async function voiceOf(s: CallSetup, text: string): Promise<string | null> {
  if (process.env.NODE_ENV === "test") return null;
  try {
    const { localAudio } = await import("../employees/huddle");
    const buf = await localAudio(VOICES[s.voice], text);
    return buf ? `data:audio/mpeg;base64,${buf.toString("base64")}` : null;
  } catch {
    return null;
  }
}

/**
 * One sentence of the prospect's line as speech. The browser asks sentence by sentence, so the first words play
 * while the rest is still being made (a whole line took 13 seconds to voice, 2026-12-14). Only words the prospect
 * really said on this call are voiced, so this cannot be used to voice anything else.
 */
export async function voice(c: TrCall, text: string) {
  const setup = parse<CallSetup | null>(c.setup, null);
  const said = text.trim();
  if (!setup || !said || !((setup.intro ?? "").includes(said) || turnsOf(c).some((t) => t.who === "prospect" && t.text.includes(said)))) return { audio: null as string | null };
  return { audio: await voiceOf(setup, said) };
}

// ---------- a call ----------

type Scene = { who: string; situation: string; tasks: string[]; hello: string };
const SCENE_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["who", "situation", "tasks", "hello"],
  properties: {
    who: { type: "string", description: "Who you will play, with a made-up first name and a few words on why they are on this call: 'Marcus, a client whose card was declined this morning'. Never a real person." },
    situation: { type: "string", description: "Two sentences of detail for playing this person: their concern or complication, taken from what the lesson's steps are meant to handle" },
    tasks: { type: "array", items: { type: "string" }, description: "The two or three most important things the lesson says to do on this call, each a short instruction starting with a verb" },
    hello: { type: "string", description: "How this person answers the phone, one short sentence" },
  },
};

/** Practice With Coach: the scene for this call, made from the lesson, so the coach can say what is about to happen. */
async function scene(setup: CallSetup): Promise<Scene> {
  if (process.env.NODE_ENV === "test") return { who: "Marcus, a made-up client", situation: "His card was declined.", tasks: ["Call the client", "Ask for a new card"], hello: "Hello, this is the prospect." };
  const system = "You set up a spoken practice call for a new staff member at a therapy practice or its software company. From the lesson, pick the one conversation it is about and who is on the other end (a client, a caller, a prospect or an insurance representative). Everything is made up. No dashes.";
  return ask<Scene>(setup, { system, prompt: setup.brief ?? "", schemaName: "practice_scene", schema: SCENE_SCHEMA, temperature: 0.7, timeoutMs: 30_000 });
}

const lowerFirst = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
const endStop = (x: string) => (/[.!?]$/.test(x.trim()) ? x.trim() : `${x.trim()}.`);

export async function start(orgId: number, m: TrModule, userId: number) {
  if (CAP > 0 && spentThisMonth(orgId) >= CAP) throw new Error("This workspace has used its practice call budget for the month. Practice calls start again on the 1st.");
  const setup = setupFor(m);
  const d = getDb();
  // A call left open (a closed tab) is closed before a new one starts.
  for (const c of d.select().from(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.moduleId, m.id), eq(trCalls.userId, userId), eq(trCalls.status, "live"))).all()) d.update(trCalls).set({ status: "dropped" }).where(eq(trCalls.id, c.id)).run();
  let text: string;
  if (setup.auto) {
    // The coach reads the lesson, picks who to play, and tells the learner before the call starts.
    const sc = await scene(setup);
    setup.prospect = sc.who.trim().slice(0, 200);
    setup.situation = sc.situation.trim().slice(0, 600);
    const tasks = sc.tasks.map((t) => t.trim()).filter(Boolean).slice(0, 3);
    setup.goal = tasks.join("; ").slice(0, 400) || setup.goal;
    setup.intro = `This practice is on the lesson ${m.title}. I will play ${endStop(setup.prospect)} Here is what to do. ${tasks.map(endStop).join(" ")} The call starts when I answer the phone.`;
    text = sc.hello.replace(/[*_#]/g, "").trim().slice(0, 300) || "Hello?";
  } else {
    setup.intro = `In this practice call I will play ${endStop(lowerFirst(setup.prospect))} ${setup.situation ? endStop(setup.situation) : ""} Your goal is to ${endStop(lowerFirst(setup.goal))} You are scored on ${setup.skills.map(lowerFirst).join(", ")}. The call starts when I answer the phone.`.replace(/\s+/g, " ");
    text = await prospectLine(setup, []);
  }
  const turns: Turn[] = [{ who: "prospect", text, at: 0 }];
  const row = d.insert(trCalls).values({ organizationId: orgId, moduleId: m.id, courseId: m.courseId, userId, setup: JSON.stringify(setup), turns: JSON.stringify(turns), startedAt: new Date() }).returning().all()[0];
  return { id: row.id, intro: setup.intro, text, audio: null as string | null, minutes: setup.minutes };
}

const elapsed = (c: TrCall) => Math.max(0, Math.round((Date.now() - new Date(c.startedAt).getTime()) / 1000));

/** The learner said something: it is kept, and the prospect answers. */
export async function turn(c: TrCall, text: string, at: number) {
  const setup = parse<CallSetup>(c.setup, null as unknown as CallSetup);
  if (c.status !== "live" || !setup) throw new Error("That call has ended.");
  const turns = turnsOf(c);
  if (turns.length >= MAX_TURNS || elapsed(c) > setup.minutes * 60 + 120) throw new Error("This call has reached its time limit. End the call to see your feedback.");
  const now = elapsed(c);
  turns.push({ who: "you", text: text.slice(0, 2000), at: Math.max(0, Math.min(now, Math.round(at))) });
  const reply = await prospectLine(setup, turns);
  turns.push({ who: "prospect", text: reply, at: elapsed(c) });
  getDb().update(trCalls).set({ turns: JSON.stringify(turns), setup: JSON.stringify(setup) }).where(eq(trCalls.id, c.id)).run();
  return { text: reply, audio: null as string | null };
}

type Scored = { skills: { name: string; score: number; note: string; turn: number }[]; well: string[]; work: string[]; questions: number; booked: boolean };
const SCORE_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skills", "well", "work", "questions", "booked"],
  properties: {
    skills: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "score", "note", "turn"],
        properties: {
          name: { type: "string", description: "The skill's name, exactly as given" },
          score: { type: "integer", description: "0 to 100. 75 is a call a manager would be comfortable with. Score what was said, not effort." },
          note: { type: "string", description: "One plain sentence on why, naming what the rep said or missed" },
          turn: { type: "integer", description: "The number of the Rep line that best shows this score, from the numbered transcript" },
        },
      },
    },
    well: { type: "array", items: { type: "string" }, description: "Up to two things the rep did well, one short sentence each, addressed to the rep as 'you'" },
    work: { type: "array", items: { type: "string" }, description: "Up to two things to work on next call, one short sentence each, addressed to the rep as 'you', specific to this call" },
    questions: { type: "integer", description: "How many real questions the rep asked the prospect" },
    booked: { type: "boolean", description: "True only if the prospect agreed to the rep's goal on this call" },
  },
};

async function score(setup: CallSetup, turns: Turn[]): Promise<Scored> {
  const mine = turns.filter((t) => t.who === "you");
  if (process.env.NODE_ENV === "test") {
    return { skills: setup.skills.map((name, i) => ({ name, score: mine.some((t) => /\bstrong\b/i.test(t.text)) ? 90 : 60 + i, note: "Test note.", turn: 1 })), well: ["You opened clearly."], work: ["Ask more questions."], questions: mine.filter((t) => t.text.includes("?")).length, booked: mine.some((t) => /\bbook\b/i.test(t.text)) };
  }
  const numbered = turns.map((t, i) => `${i + 1}. ${t.who === "you" ? "Rep" : "Prospect"}: ${t.text}`).join("\n");
  const system = "You are a sales manager scoring a new rep's practice call. Be fair and exact. Praise only what happened. Plain words, no jargon, no dashes.";
  const prompt = `${setup.brief ? `The rep was practicing this lesson, and its steps are the standard to score against:\n${setup.brief}` : `The prospect: ${setup.prospect}\nThe prospect's situation: ${setup.situation}\nThe rep's goal: ${setup.goal}`}\n\nScore each of these skills, in this order, using these exact names:\n${setup.skills.map((s) => `- ${s}`).join("\n")}\n\nThe call (the rep's words came from speech recognition, so ignore missing punctuation and small mishearings):\n${numbered}`;
  return ask<Scored>(setup, { system, prompt, schemaName: "practice_call_score", schema: SCORE_SCHEMA, temperature: 0.2, timeoutMs: 90_000 });
}

/** The call is over: it is scored and the lesson counts as done. Too little said and it is dropped, not scored. */
export async function end(c: TrCall, stats: { talkSeconds: number; longestSeconds: number }) {
  const setup = parse<CallSetup>(c.setup, null as unknown as CallSetup);
  if (c.status !== "live" || !setup) return view(c);
  const turns = turnsOf(c);
  const mine = turns.filter((t) => t.who === "you");
  const d = getDb();
  const seconds = Math.min(elapsed(c), setup.minutes * 60 + 180);
  if (mine.length < 2) {
    d.update(trCalls).set({ status: "dropped", seconds }).where(eq(trCalls.id, c.id)).run();
    return view({ ...c, status: "dropped", seconds });
  }
  const got = await score(setup, turns);
  const byName = new Map(got.skills.map((s) => [s.name.trim().toLowerCase(), s]));
  const skills: SkillScore[] = setup.skills.map((name) => {
    const s = byName.get(name.toLowerCase());
    const line = s ? turns[Math.max(0, Math.min(turns.length - 1, Math.round(s.turn) - 1))] : null;
    return { name, score: Math.max(0, Math.min(100, Math.round(s?.score ?? 0))), note: (s?.note ?? "").trim().slice(0, 300), turn: line ? line.at : 0 };
  });
  const total = Math.round(skills.reduce((n, s) => n + s.score, 0) / skills.length);
  const clamp = (n: number) => Math.max(0, Math.min(seconds, Math.round(n) || 0));
  const set = {
    status: "done" as const,
    seconds,
    talkSeconds: clamp(stats.talkSeconds),
    longestSeconds: clamp(stats.longestSeconds),
    questions: Math.max(0, Math.min(200, Math.round(got.questions) || 0)),
    booked: !!got.booked,
    score: total,
    skills: JSON.stringify(skills),
    well: JSON.stringify(got.well.slice(0, 2).map((s) => s.trim().slice(0, 300))),
    work: JSON.stringify(got.work.slice(0, 2).map((s) => s.trim().slice(0, 300))),
    setup: JSON.stringify(setup),
  };
  d.update(trCalls).set(set).where(eq(trCalls.id, c.id)).run();
  // A lesson's own practice call finishes the lesson. Practice With Coach is extra practice and does not.
  if (!setup.auto) {
    const tr = await import("./training");
    tr.markLesson(c.organizationId, c.moduleId, c.userId);
  }
  return view({ ...c, ...set });
}

export function setAudio(orgId: number, id: number, url: string) {
  getDb().update(trCalls).set({ audioUrl: url }).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.id, id))).run();
}

/** Who talked for how much of the call, as a percent for the learner. */
const share = (c: Pick<TrCall, "seconds" | "talkSeconds">) => (c.seconds > 0 ? Math.round((c.talkSeconds / c.seconds) * 100) : 0);

/** One call as the screens show it. */
export function view(c: TrCall) {
  const setup = parse<CallSetup | null>(c.setup, null);
  return {
    id: c.id,
    moduleId: c.moduleId,
    status: c.status,
    startedAt: c.startedAt,
    seconds: c.seconds,
    score: c.score,
    passed: c.status === "done" && c.score >= (setup?.passing ?? 75),
    passing: setup?.passing ?? 75,
    talkShare: share(c),
    longestSeconds: c.longestSeconds,
    questions: c.questions,
    booked: c.booked,
    skills: skillsOf(c),
    well: listOf(c.well),
    work: listOf(c.work),
    turns: turnsOf(c),
    intro: setup?.intro ?? "",
    audioUrl: c.audioUrl,
  };
}

/** A learner's scored calls on one lesson, newest first. */
export function mine(orgId: number, moduleId: number, userId: number) {
  return getDb().select().from(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.moduleId, moduleId), eq(trCalls.userId, userId), eq(trCalls.status, "done"))).orderBy(asc(trCalls.startedAt)).all().reverse().map(view);
}

// ---------- the report ----------

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

/**
 * The Practice Calls tab of the course report: who has made calls, and for one
 * learner the score on each call, the skills, the call habits against the
 * targets, what keeps happening, and every call.
 */
export async function report(orgId: number, courseId: number, allLessons: { id: number; title: string; own: boolean }[], enrolledIds: number[], opts: { userId?: number; moduleId?: number; days?: number }) {
  const members = await listMembers(orgId);
  const all = getDb().select().from(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.courseId, courseId), eq(trCalls.status, "done"))).all();
  // The scenario list: lessons with a call of their own, and any lesson someone has practiced with the coach.
  const lessons = allLessons.filter((l) => l.own || all.some((c) => c.moduleId === l.id)).map((l) => ({ id: l.id, title: l.title }));
  const ids = Array.from(new Set([...enrolledIds, ...all.map((c) => c.userId)]));
  const learners = ids.map((id) => {
    const who = members.find((u) => u.userId === id);
    return { userId: id, name: who?.name || who?.email || "Someone", calls: all.filter((c) => c.userId === id).length };
  });
  const userId = opts.userId && ids.includes(opts.userId) ? opts.userId : (learners.find((l) => l.calls > 0) ?? learners[0])?.userId ?? null;
  const since = opts.days ? Date.now() - opts.days * 86_400_000 : 0;
  const rows = userId === null ? [] : callsOf(orgId, courseId, userId).filter((c) => c.status === "done" && (!opts.moduleId || c.moduleId === opts.moduleId) && new Date(c.startedAt).getTime() >= since);
  const calls = rows.map(view);
  const title = (id: number) => allLessons.find((l) => l.id === id)?.title ?? "Removed Lesson";
  const last3 = calls.slice(-3);
  const passedInRow = last3.length === 3 && last3.every((c) => c.passed);

  // Skills: the first call against the latest, by name.
  const names: string[] = [];
  for (const c of calls) for (const s of c.skills) if (!names.includes(s.name)) names.push(s.name);
  const skills = names.map((name) => {
    const had = calls.map((c) => c.skills.find((s) => s.name === name)?.score).filter((x): x is number => typeof x === "number");
    return { name, first: had[0] ?? 0, latest: had[had.length - 1] ?? 0 };
  });

  const habits = {
    calls: last3.length,
    talkShare: avg(last3.map((c) => c.talkShare)),
    questions: avg(last3.map((c) => c.questions)),
    longest: avg(last3.map((c) => c.longestSeconds)),
    booked: last3.filter((c) => c.booked).length,
    targets: TARGETS,
  };

  // What keeps happening: a skill under the passing score, or a habit off its target, counted across the calls.
  type Issue = { text: string; count: number; callId: number; at: number };
  const issues: Issue[] = [];
  const add = (text: string, hits: { callId: number; at: number }[]) => {
    if (hits.length >= 2) issues.push({ text, count: hits.length, ...hits[hits.length - 1] });
  };
  for (const name of names) add(`Scores under passing on ${name}.`, calls.filter((c) => (c.skills.find((s) => s.name === name)?.score ?? 100) < c.passing).map((c) => ({ callId: c.id, at: c.skills.find((s) => s.name === name)?.turn ?? 0 })));
  add(`Talks more than ${TARGETS.talkShare}% of the call.`, calls.filter((c) => c.talkShare > TARGETS.talkShare).map((c) => ({ callId: c.id, at: 0 })));
  add(`Asks fewer than ${TARGETS.questions} questions.`, calls.filter((c) => c.questions < TARGETS.questions).map((c) => ({ callId: c.id, at: 0 })));
  add(`Talks more than ${TARGETS.longest} seconds without stopping.`, calls.filter((c) => c.longestSeconds > TARGETS.longest).map((c) => ({ callId: c.id, at: 0 })));
  add("Ends the call without the next step booked.", calls.filter((c) => !c.booked).map((c) => ({ callId: c.id, at: 0 })));
  issues.sort((a, b) => b.count - a.count);

  return {
    learners,
    userId,
    lessons,
    cost: { spent: Math.round(spentThisMonth(orgId) * 100) / 100, cap: CAP },
    total: calls.length,
    minutes: Math.round(calls.reduce((n, c) => n + c.seconds, 0) / 60),
    ready: passedInRow,
    passedOfLast3: last3.filter((c) => c.passed).length,
    passing: calls[calls.length - 1]?.passing ?? 75,
    skills,
    habits,
    issues: issues.slice(0, 4),
    calls: calls.map((c) => ({ ...c, lesson: title(c.moduleId) })).reverse(),
    // Oldest first, for the chart.
    scores: calls.map((c) => ({ id: c.id, score: c.score, startedAt: c.startedAt })),
  };
}

/** Removing a lesson removes its calls with it. */
export function removeFor(orgId: number, moduleId: number) {
  getDb().delete(trCalls).where(and(eq(trCalls.organizationId, orgId), eq(trCalls.moduleId, moduleId))).run();
}
