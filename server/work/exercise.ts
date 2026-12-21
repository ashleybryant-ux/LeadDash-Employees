import { and, asc, eq } from "drizzle-orm";
import { getDb, listMembers } from "../db";
import { trExerciseAttempts, trModules, type TrModule } from "../../drizzle/schema";
import { generateJson, type JsonSchema } from "../_core/llm";

/**
 * Training exercises (2026-12-21): a practice screen inside a lesson where
 * the learner clicks around the way they would in LeadDash EHR, answers the
 * questions it asks along the way, and is graded on what they did.
 *
 * - The screen is a practice copy: tabs to open, fields to edit and save,
 *   buttons to press and a chart note to write. Nothing touches a real
 *   client, and every client in an exercise is made up.
 * - What the learner does is sent as a list of events, in order. Grading
 *   happens here, on the server, from those events: the screen is never sent
 *   the right answers or the checks.
 * - Each check is worth the same. The score is the share passed; passing is
 *   the exercise's own mark (80 unless it says otherwise). Tries are
 *   unlimited, every try is kept, and the best score is the one reported.
 */

export type Field = { key: string; label: string; value: string; edit?: boolean; options?: string[] };
export type Tab = { key: string; label: string; alert?: string; fields?: Field[]; lines?: string[]; actions?: { key: string; label: string }[]; note?: boolean; /** The lines show only once this button has been pressed (a reply that comes after asking). */ after?: string };
export type Question = { key: string; when: "start" | "end" | `action:${string}`; question: string; options: string[]; answer: number };
export type Check =
  | { kind: "opened"; tab: string; beforeEdit?: boolean; afterAction?: string; label: string }
  | { kind: "field"; tab: string; field: string; equals: string; label: string }
  | { kind: "unchanged"; tab: string; field: string; label: string }
  | { kind: "action"; action: string; afterSaves?: boolean; notBefore?: string; label: string }
  | { kind: "noAction"; action: string; label: string }
  | { kind: "note"; any: string[]; label: string }
  | { kind: "question"; question: string; label: string };
export type Exercise = { scenario: string; pass: number; minutes: number; tabs: Tab[]; questions: Question[]; checks: Check[] };

export type Event =
  | { t: "open"; tab: string }
  | { t: "save"; tab: string; field: string; value: string }
  | { t: "action"; action: string }
  | { t: "note"; text: string }
  | { t: "answer"; question: string; option: number };
export type Result = { label: string; ok: boolean; detail: string };

export function exerciseOf(m: Pick<TrModule, "exercise">): Exercise | null {
  try {
    const x = m.exercise ? (JSON.parse(m.exercise) as Exercise) : null;
    return x && typeof x.scenario === "string" && Array.isArray(x.tabs) && x.tabs.length && Array.isArray(x.checks) && x.checks.length ? { ...x, pass: Number(x.pass) || 80, minutes: Number(x.minutes) || 5, questions: Array.isArray(x.questions) ? x.questions : [] } : null;
  } catch {
    return null;
  }
}

/** What the screen gets: the scenario, the tabs and the questions, with no answers and no checks. */
export function screenOf(x: Exercise) {
  return { scenario: x.scenario, pass: x.pass, minutes: x.minutes, checks: x.checks.length, tabs: x.tabs, questions: x.questions.map((q) => ({ key: q.key, when: q.when, question: q.question, options: q.options })) };
}

const norm = (v: string) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export function grade(x: Exercise, events: Event[]): { score: number; passed: boolean; results: Result[] } {
  const fieldOf = (tab: string, key: string) => x.tabs.find((t) => t.key === tab)?.fields?.find((f) => f.key === key) ?? null;
  const saves = events.map((e, i) => ({ e, i })).filter((r): r is { e: Extract<Event, { t: "save" }>; i: number } => r.e.t === "save" && !!fieldOf(r.e.tab, r.e.field)?.edit);
  const firstSave = saves.length ? saves[0].i : Infinity;
  const lastSave = saves.length ? saves[saves.length - 1].i : -1;
  const valueOf = (tab: string, key: string) => [...saves].reverse().find((r) => r.e.tab === tab && r.e.field === key)?.e.value ?? fieldOf(tab, key)?.value ?? "";
  const indexOf = (pred: (e: Event) => boolean, last = false) => {
    const idx = events.map((e, i) => (pred(e) ? i : -1)).filter((i) => i >= 0);
    return idx.length ? (last ? idx[idx.length - 1] : idx[0]) : -1;
  };
  const labelOf = (action: string) => x.tabs.flatMap((t) => t.actions ?? []).find((a) => a.key === action)?.label ?? action;
  const results: Result[] = x.checks.map((c) => {
    if (c.kind === "opened") {
      const at = indexOf((e) => e.t === "open" && e.tab === c.tab);
      const name = x.tabs.find((t) => t.key === c.tab)?.label ?? c.tab;
      if (at < 0) return { label: c.label, ok: false, detail: `You never opened ${name}.` };
      if (c.beforeEdit && at > firstSave) return { label: c.label, ok: false, detail: `You opened ${name} after you had already changed something.` };
      if (c.afterAction) {
        const asked = indexOf((e) => e.t === "action" && e.action === c.afterAction);
        if (asked < 0 || indexOf((e) => e.t === "open" && e.tab === c.tab, true) < asked) return { label: c.label, ok: false, detail: `You did not open ${name} after pressing ${labelOf(c.afterAction)}.` };
      }
      return { label: c.label, ok: true, detail: c.beforeEdit ? `You opened ${name} before changing anything.` : `You opened ${name}.` };
    }
    if (c.kind === "field") {
      const f = fieldOf(c.tab, c.field);
      const now = valueOf(c.tab, c.field);
      const ok = norm(now) === norm(c.equals);
      const from = f?.value ?? "";
      return { label: c.label, ok, detail: ok ? (norm(from) === norm(now) ? `${f?.label ?? c.field} is ${now}.` : `You changed ${from || "the empty field"} to ${now}.`) : `${f?.label ?? c.field} says ${now || "nothing"}. It should be ${c.equals}.` };
    }
    if (c.kind === "unchanged") {
      const f = fieldOf(c.tab, c.field);
      const now = valueOf(c.tab, c.field);
      const ok = norm(now) === norm(f?.value ?? "");
      return { label: c.label, ok, detail: ok ? `You left ${f?.label ?? c.field} alone.` : `You changed ${f?.label ?? c.field} from ${f?.value} to ${now}. Nothing called for that.` };
    }
    if (c.kind === "action") {
      const at = indexOf((e) => e.t === "action" && e.action === c.action, true);
      const name = labelOf(c.action);
      if (at < 0) return { label: c.label, ok: false, detail: `You never pressed ${name}.` };
      if (c.afterSaves && at < lastSave) return { label: c.label, ok: false, detail: `You pressed ${name}, then changed the record again without pressing it after.` };
      if (c.notBefore) {
        const other = indexOf((e) => e.t === "action" && e.action === c.notBefore);
        if (other < 0 || at < other) return { label: c.label, ok: false, detail: `You pressed ${name} before ${labelOf(c.notBefore)}.` };
      }
      return { label: c.label, ok: true, detail: `You pressed ${name}${c.afterSaves && lastSave >= 0 ? " after saving" : ""}.` };
    }
    if (c.kind === "noAction") {
      const at = indexOf((e) => e.t === "action" && e.action === c.action);
      return { label: c.label, ok: at < 0, detail: at < 0 ? `You did not press ${labelOf(c.action)}.` : `You pressed ${labelOf(c.action)}.` };
    }
    if (c.kind === "note") {
      const notes = events.filter((e): e is Extract<Event, { t: "note" }> => e.t === "note").map((e) => e.text.trim()).filter(Boolean);
      const hit = notes.find((n) => n.length >= 10 && c.any.some((w) => norm(n).includes(norm(w))));
      if (hit) return { label: c.label, ok: true, detail: `You wrote: "${hit.slice(0, 160)}"` };
      return { label: c.label, ok: false, detail: notes.length ? `Your note does not say what you did: "${notes[notes.length - 1].slice(0, 120)}"` : "You did not add a chart note." };
    }
    const q = x.questions.find((y) => y.key === c.question);
    const picks = events.filter((e): e is Extract<Event, { t: "answer" }> => e.t === "answer" && e.question === c.question);
    const pick = picks.length ? picks[picks.length - 1].option : -1;
    const ok = !!q && pick === q.answer;
    return { label: c.label, ok, detail: !q || pick < 0 ? "You did not answer." : ok ? `You answered: ${q.options[pick]}.` : `You answered: ${q.options[pick] ?? "nothing"}. The answer is: ${q.options[q.answer]}.` };
  });
  const score = Math.round((results.filter((r) => r.ok).length / results.length) * 100);
  return { score, passed: score >= x.pass, results };
}

// ---------- tries ----------

export function attemptsOf(orgId: number, moduleId: number, userId: number) {
  return getDb().select().from(trExerciseAttempts).where(and(eq(trExerciseAttempts.organizationId, orgId), eq(trExerciseAttempts.moduleId, moduleId), eq(trExerciseAttempts.userId, userId))).orderBy(asc(trExerciseAttempts.id)).all();
}
const parseResults = (raw: string): Result[] => {
  try {
    return JSON.parse(raw) as Result[];
  } catch {
    return [];
  }
};
/** The person's standing on one exercise: how many tries, and the best one. */
export function standing(orgId: number, moduleId: number, userId: number) {
  const all = attemptsOf(orgId, moduleId, userId);
  const best = all.reduce<(typeof all)[number] | null>((b, a) => (!b || a.score > b.score ? a : b), null);
  return { attempts: all.length, best: best ? { score: best.score, passed: best.passed, seconds: best.seconds, at: best.createdAt, results: parseResults(best.results) } : null };
}

export function submit(orgId: number, m: TrModule, userId: number, events: Event[], seconds: number) {
  const x = exerciseOf(m);
  if (!x) return null;
  const g = grade(x, events);
  getDb().insert(trExerciseAttempts).values({ organizationId: orgId, courseId: m.courseId, moduleId: m.id, userId, score: g.score, passed: g.passed, seconds: Math.max(0, Math.min(86_400, Math.round(seconds))), results: JSON.stringify(g.results) }).run();
  return { ...g, pass: x.pass, seconds, attempt: attemptsOf(orgId, m.id, userId).length };
}

/** For the trainer and the workspace's owners and admins: every learner's best try on every exercise in a course. */
export async function resultsFor(orgId: number, courseId: number, learnerIds: number[]) {
  const mods = getDb().select().from(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.courseId, courseId))).orderBy(asc(trModules.position), asc(trModules.id)).all().filter((m) => exerciseOf(m));
  const people = await listMembers(orgId);
  const rows = learnerIds.flatMap((userId) => {
    const who = people.find((p) => p.userId === userId);
    return mods.map((m) => {
      const s = standing(orgId, m.id, userId);
      return { userId, name: who?.name || who?.email || "Someone", moduleId: m.id, lesson: m.title, attempts: s.attempts, score: s.best?.score ?? null, passed: s.best?.passed ?? false, seconds: s.best?.seconds ?? 0, missed: s.best ? s.best.results.filter((r) => !r.ok).map((r) => r.label) : [], results: s.best?.results ?? [] };
    });
  });
  const tried = rows.filter((r) => r.score !== null);
  return { pass: 80, exercises: mods.length, rows, passed: rows.filter((r) => r.passed).length, total: rows.length, average: tried.length ? Math.round(tried.reduce((n, r) => n + (r.score ?? 0), 0) / tried.length) : null, again: tried.filter((r) => !r.passed).length };
}

// ---------- the exercises that come with the app ----------

/** Made-up clients only. Each is matched to a lesson by words in the lesson's title, and added only where a lesson has none. */
export const LIBRARY: { match: RegExp; exercise: Exercise }[] = [
  {
    match: /claim|member id/i,
    exercise: {
      scenario: "Aetna rejected the claim for the test client Jordan Marsh, session Dec 18, 2026. Find out why, fix it, and send the claim again.",
      pass: 80,
      minutes: 5,
      tabs: [
        { key: "claim", label: "Claim", alert: "Rejected by Aetna. Subscriber not found.", fields: [{ key: "payer", label: "Payer", value: "Aetna" }, { key: "memberId", label: "Member ID", value: "W2839104471", edit: true }, { key: "dob", label: "Date of Birth", value: "04/12/1988", edit: true }, { key: "dx", label: "Diagnosis", value: "F41.1", edit: true }, { key: "service", label: "Service", value: "90837, Modifier 95" }, { key: "pos", label: "Place of Service", value: "10" }], actions: [{ key: "resubmit", label: "Resubmit Claim" }] },
        { key: "card", label: "Insurance Card", lines: ["Aetna", "Member: Jordan A. Marsh", "Member ID: W283910447", "Date of Birth: 04/21/1988", "Group: 0086721"] },
        { key: "session", label: "Session", lines: ["Individual Therapy, 53 minutes", "Dec 18, 2026 at 2:00 PM, telehealth", "Signed note on file", "Diagnosis on the note: F41.1"] },
        { key: "notes", label: "Chart Notes", note: true },
      ],
      questions: [
        { key: "first", when: "start", question: "A claim is rejected because the member was not found. What do you check first?", options: ["The member ID and date of birth against the card", "The clinician's license", "The session length"], answer: 0 },
        { key: "again", when: "action:resubmit", question: "The claim is on its way. What goes on the chart now?", options: ["A note saying which insurance details you changed", "Nothing, the claim says it all", "The client's diagnosis again"], answer: 0 },
      ],
      checks: [
        { kind: "question", question: "first", label: "Knew what to check first" },
        { kind: "opened", tab: "card", beforeEdit: true, label: "Looked at the insurance card before changing anything" },
        { kind: "field", tab: "claim", field: "memberId", equals: "W283910447", label: "Fixed the member ID to match the card" },
        { kind: "field", tab: "claim", field: "dob", equals: "04/21/1988", label: "Fixed the date of birth to match the card" },
        { kind: "unchanged", tab: "claim", field: "dx", label: "Left the diagnosis alone" },
        { kind: "action", action: "resubmit", afterSaves: true, label: "Resubmitted the claim after fixing it" },
        { kind: "note", any: ["member", "id", "birth", "insurance", "resubmit", "corrected", "claim"], label: "Added a chart note about the change" },
        { kind: "question", question: "again", label: "Knew what goes on the chart" },
      ],
    },
  },
  {
    match: /declined|copay/i,
    exercise: {
      scenario: "The test client Dana King has a session today at 2:00 PM. It is 1:00 PM and the copay has not been collected. Collect it the way the lesson teaches.",
      pass: 80,
      minutes: 5,
      tabs: [
        { key: "session", label: "Session", fields: [{ key: "client", label: "Client", value: "Dana King" }, { key: "time", label: "Today", value: "2:00 PM, Individual Therapy" }, { key: "copay", label: "Copay Due", value: "$30.00" }, { key: "paid", label: "Paid", value: "$0.00" }], actions: [{ key: "cancel", label: "Cancel Session" }] },
        { key: "billing", label: "Billing", alert: "Card declined at 12:58 PM. Visa ending 4417, insufficient funds.", fields: [{ key: "card", label: "Card on File", value: "Visa ending 4417", edit: true, options: ["Visa ending 4417", "Visa ending 9920", "Mastercard ending 2051"] }], actions: [{ key: "charge", label: "Charge $30.00" }, { key: "ask", label: "Ask for a New Card" }] },
        { key: "messages", label: "Messages", after: "ask", lines: ["1:06 PM, from Dana King: Sorry about that. Please use my Mastercard ending 2051 instead."] },
        { key: "notes", label: "Chart Notes", note: true },
      ],
      questions: [
        { key: "first", when: "start", question: "A card is declined an hour before the session. What do you do?", options: ["Contact the client for a new card now", "Wait until after the session", "Cancel the appointment"], answer: 0 },
        { key: "unpaid", when: "end", question: "It is session time and the copay is still unpaid. What do you do?", options: ["Tell the clinician and follow the practice's policy", "Cancel the session yourself", "Say nothing and bill it later"], answer: 0 },
      ],
      checks: [
        { kind: "question", question: "first", label: "Knew what to do when a card is declined" },
        { kind: "opened", tab: "billing", label: "Opened Billing to see why the copay is unpaid" },
        { kind: "action", action: "ask", label: "Asked the client for a new card" },
        { kind: "opened", tab: "messages", afterAction: "ask", label: "Read the client's reply" },
        { kind: "field", tab: "billing", field: "card", equals: "Mastercard ending 2051", label: "Updated the card on the chart" },
        { kind: "action", action: "charge", afterSaves: true, notBefore: "ask", label: "Charged the new card before the session" },
        { kind: "noAction", action: "cancel", label: "Did not cancel the session" },
        { kind: "note", any: ["declined", "card", "copay", "charged", "client"], label: "Added a chart note" },
        { kind: "question", question: "unpaid", label: "Knew what to do if it is still unpaid" },
      ],
    },
  },
  {
    match: /booking|outside source/i,
    exercise: {
      scenario: "A booking notice came in from an outside source for a new client, Renee Tate. Book her in LeadDash EHR the way the lesson teaches.",
      pass: 80,
      minutes: 6,
      tabs: [
        { key: "notice", label: "Booking Notice", lines: ["From an outside directory, received today at 9:12 AM", "Renee Tate, date of birth 03/09/1991", "Phone 405-555-0142", "Time held: Saturday at 10:00 AM", "Service asked for: individual therapy, first visit", "She will be in Oklahoma"] },
        { key: "calls", label: "Calls", actions: [{ key: "call", label: "Call the Client" }, { key: "voicemail", label: "Leave a Voicemail" }, { key: "text", label: "Send a Text" }], lines: ["No calls yet."] },
        { key: "book", label: "New Appointment", fields: [{ key: "client", label: "Client", value: "Renee Tate" }, { key: "service", label: "Service", value: "Individual Therapy", edit: true, options: ["Individual Therapy", "Initial Intake", "Family Therapy"] }, { key: "day", label: "Day", value: "Monday", edit: true, options: ["Monday", "Friday", "Saturday"] }, { key: "time", label: "Time", value: "9:00 AM", edit: true, options: ["9:00 AM", "10:00 AM", "2:00 PM"] }], actions: [{ key: "bookit", label: "Book Appointment" }] },
        { key: "notes", label: "Chart Notes", note: true },
      ],
      questions: [
        { key: "first", when: "start", question: "A client booked through an outside source for Saturday. What do you do first in LeadDash EHR?", options: ["Book it as an initial intake", "Wait for the client to fill in forms", "Email the clinician"], answer: 0 },
        { key: "why", when: "action:bookit", question: "Why book it as an initial intake?", options: ["That is what sends the intake forms", "It costs the client less", "It is the only service on Saturdays"], answer: 0 },
      ],
      checks: [
        { kind: "question", question: "first", label: "Knew the first step" },
        { kind: "opened", tab: "notice", beforeEdit: true, label: "Read the booking notice before booking" },
        { kind: "action", action: "call", label: "Called the client" },
        { kind: "field", tab: "book", field: "service", equals: "Initial Intake", label: "Booked it as an initial intake" },
        { kind: "field", tab: "book", field: "day", equals: "Saturday", label: "Booked the day that was held" },
        { kind: "field", tab: "book", field: "time", equals: "10:00 AM", label: "Booked the time that was held" },
        { kind: "action", action: "bookit", afterSaves: true, notBefore: "call", label: "Booked the appointment after calling" },
        { kind: "note", any: ["booked", "intake", "called", "voicemail", "text", "outside"], label: "Added a chart note saying what you did" },
        { kind: "question", question: "why", label: "Knew why it is an initial intake" },
      ],
    },
  },
];

// ---------- an exercise written from the lesson ----------

/**
 * Makes an exercise safe to run and to grade: every tab, field, button and
 * question has a key of its own, every check points at something on the
 * screen, and there is somewhere to write the chart note a check asks for.
 * Returns null when what is left is not worth grading (fewer than 3 checks).
 */
export function clean(raw: unknown): Exercise | null {
  const x = raw as Partial<Exercise> | null;
  if (!x || typeof x.scenario !== "string" || !x.scenario.trim() || !Array.isArray(x.tabs)) return null;
  const str = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);
  const key = (v: unknown) => str(v, 40).replace(/[^A-Za-z0-9_]/g, "");
  const seen = new Set<string>();
  const once = (k: string) => (k && !seen.has(k) ? (seen.add(k), true) : false);
  const tabs: Tab[] = [];
  for (const t of x.tabs.slice(0, 6)) {
    const k = key(t?.key);
    if (!once(`t:${k}`) || !str(t?.label)) continue;
    const fields = (Array.isArray(t.fields) ? t.fields : []).slice(0, 8).map((f) => ({ key: key(f?.key), label: str(f?.label, 60), value: str(f?.value, 120), edit: !!f?.edit, options: Array.isArray(f?.options) && f.options.length > 1 ? f.options.slice(0, 6).map((o) => str(o, 120)) : undefined })).filter((f) => f.label && once(`f:${k}:${f.key}`));
    for (const f of fields) if (f.options && !f.options.includes(f.value)) f.options.unshift(f.value);
    const actions = (Array.isArray(t.actions) ? t.actions : []).slice(0, 4).map((a) => ({ key: key(a?.key), label: str(a?.label, 28) })).filter((a) => a.label && once(`a:${a.key}`));
    tabs.push({ key: k, label: str(t.label, 24), alert: str(t.alert, 200) || undefined, fields: fields.length ? fields : undefined, lines: Array.isArray(t.lines) && t.lines.length ? t.lines.slice(0, 8).map((l) => str(l, 200)).filter(Boolean) : undefined, actions: actions.length ? actions : undefined, note: !!t.note || undefined, after: key(t.after) || undefined });
  }
  for (const t of tabs) if (t.after && !seen.has(`a:${t.after}`)) t.after = undefined;
  if (tabs.length < 2) return null;
  const questions: Question[] = (Array.isArray(x.questions) ? x.questions : []).slice(0, 4).map((q) => ({ key: key(q?.key), when: q?.when, question: str(q?.question), options: (Array.isArray(q?.options) ? q.options : []).slice(0, 4).map((o) => str(o, 160)).filter(Boolean), answer: Number(q?.answer) })).filter((q) => q.question && q.options.length >= 2 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length && once(`q:${q.key}`)).map((q) => ({ ...q, when: q.when === "start" || q.when === "end" || (typeof q.when === "string" && q.when.startsWith("action:") && seen.has(`a:${q.when.slice(7)}`)) ? q.when : "end" }));
  const editable = (tab: string, field: string) => !!tabs.find((t) => t.key === tab)?.fields?.find((f) => f.key === field && f.edit);
  const checks = (Array.isArray(x.checks) ? x.checks : []).slice(0, 10).filter((c): c is Check => {
    if (!c || !str((c as Check).label)) return false;
    if (c.kind === "opened") return seen.has(`t:${c.tab}`) && (!c.afterAction || seen.has(`a:${c.afterAction}`));
    if (c.kind === "field") return editable(c.tab, c.field) && !!str(c.equals);
    if (c.kind === "unchanged") return editable(c.tab, c.field);
    if (c.kind === "action") return seen.has(`a:${c.action}`) && (!c.notBefore || seen.has(`a:${c.notBefore}`));
    if (c.kind === "noAction") return seen.has(`a:${c.action}`);
    if (c.kind === "note") return Array.isArray(c.any) && c.any.some((w) => str(w));
    return c.kind === "question" && seen.has(`q:${c.question}`);
  });
  if (checks.some((c) => c.kind === "note") && !tabs.some((t) => t.note)) tabs.push({ key: "notes", label: "Chart Notes", note: true });
  if (checks.length < 3) return null;
  return { scenario: str(x.scenario, 400), pass: Math.min(100, Math.max(50, Number(x.pass) || 80)), minutes: Math.min(20, Math.max(2, Number(x.minutes) || 5)), tabs, questions: questions.filter((q) => checks.some((c) => c.kind === "question" && c.question === q.key)), checks };
}

const text = { type: "string" };
const SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["scenario", "minutes", "tabs", "questions", "checks"],
  properties: {
    scenario: text,
    minutes: { type: "integer" },
    tabs: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "label", "alert", "fields", "lines", "actions", "note", "after"], properties: { key: text, label: text, alert: text, after: text, note: { type: "boolean" }, lines: { type: "array", items: text }, fields: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "label", "value", "edit", "options"], properties: { key: text, label: text, value: text, edit: { type: "boolean" }, options: { type: "array", items: text } } } }, actions: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "label"], properties: { key: text, label: text } } } } } },
    questions: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "when", "question", "options", "answer"], properties: { key: text, when: text, question: text, options: { type: "array", items: text }, answer: { type: "integer" } } } },
    checks: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "label", "tab", "field", "equals", "action", "notBefore", "afterAction", "afterSaves", "beforeEdit", "any", "question"], properties: { kind: { type: "string", enum: ["opened", "field", "unchanged", "action", "noAction", "note", "question"] }, label: text, tab: text, field: text, equals: text, action: text, notBefore: text, afterAction: text, afterSaves: { type: "boolean" }, beforeEdit: { type: "boolean" }, any: { type: "array", items: text }, question: text } } },
  },
};

/** Writes an exercise for a lesson from its own steps. The client is always invented; nothing from a real chart goes in. */
export async function draft(m: Pick<TrModule, "title" | "summary" | "steps" | "quiz" | "practice">): Promise<Exercise | null> {
  const steps = (() => {
    try {
      return (JSON.parse(m.steps) as string[]).filter(Boolean);
    } catch {
      return [];
    }
  })();
  if (steps.length < 2) return null;
  const got = await generateJson<unknown>({
    schemaName: "training_exercise",
    schema: SCHEMA,
    maxTokens: 6000,
    temperature: 0.4,
    timeoutMs: 90_000,
    system: [
      "You write a hands-on practice exercise for one lesson in a staff training course at a therapy practice. The learner works on a practice copy of the practice's record system: tabs they open, fields they edit and save, buttons they press, a chart note they write. The app records what they do, in order, and grades it.",
      "Write a scenario that makes the learner do what the lesson's steps teach, on one made-up client. Invent the client's name and every detail. Never use a real person. Plant the problem in the data (a value on one tab that does not match another tab, a status, a message) and do not point at it in the scenario or the labels.",
      "Tabs: 3 to 5. Each has a short key (letters only), a label of 1 to 3 words in Title Case, and any of: alert (one line shown at the top), fields (label and value; edit true only where the learner may need to change it; options only when the value is picked from a list, and then the list holds the current value, the right value and one or two wrong ones), lines (read-only facts such as an insurance card or a message from the client), actions (buttons, labels of 1 to 3 words in Title Case), after (a button key: the lines stay hidden until that button is pressed, for a reply that only comes after the learner asks). Exactly one tab has note true and nothing else: it is where the learner writes the chart note. Include at least one editable field that should be left alone.",
      "Questions: 1 or 2 multiple-choice questions on judgment the screen cannot show (what to do first, what to do if it still fails). when is start, end, or action:<button key> to ask right after that button is pressed. Three options, one correct, answer is its index from 0. Vary which index is correct.",
      "Checks: 6 to 9, each one thing a trainer would look for. kind is one of: opened (tab; beforeEdit true when it must be read before anything is changed; afterAction: a button key when the tab only matters after that button), field (tab, field, equals: the exact right value), unchanged (tab, field: an editable field that must be left alone), action (action; afterSaves true when it must come after the last change; notBefore: another button key that must be pressed first), noAction (a button that must not be pressed), note (any: 4 to 6 lowercase words, one of which a fair chart note would contain), question (question key). label says what the learner did right in the past tense, under 9 words, and never gives away a value. Fill unused properties with an empty string, false or an empty list.",
      "American English. No dashes used as punctuation. Dates include the year.",
    ].join("\n"),
    prompt: [`Lesson: ${m.title}`, m.summary ? `In one line: ${m.summary}` : "", `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`, m.practice ? `The lesson's practice task: ${m.practice}` : ""].filter(Boolean).join("\n\n"),
  });
  return clean(got);
}

// The right answer sits in a different place in each question, so its position never gives it away.
LIBRARY.forEach((l, i) => {
  l.exercise.questions = l.exercise.questions.map((q, j) => {
    const options = [...q.options];
    const [right] = options.splice(q.answer, 1);
    const at = (i + j + 1) % q.options.length;
    options.splice(at, 0, right);
    return { ...q, options, answer: at };
  });
});

/**
 * Gives every lesson in a course that has none an exercise: one that comes
 * with the app when the lesson's title matches, otherwise one written from
 * the lesson's steps. Lessons with a practice call keep the call instead.
 */
export async function addForCourse(orgId: number, courseId: number) {
  const built = addBuiltIn(orgId, courseId);
  const mods = getDb().select().from(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.courseId, courseId))).orderBy(asc(trModules.position), asc(trModules.id)).all();
  let written = 0;
  const skipped: string[] = [];
  for (const m of mods) {
    if (exerciseOf(m) || m.call) continue;
    let x: Exercise | null = null;
    try {
      x = await draft(m);
    } catch {
      x = null;
    }
    if (!x) {
      skipped.push(m.title);
      continue;
    }
    getDb().update(trModules).set({ exercise: JSON.stringify(x) }).where(and(eq(trModules.organizationId, orgId), eq(trModules.id, m.id))).run();
    written++;
  }
  return { added: built.added + written, skipped, lessons: mods.length };
}

/** Adds the exercises that come with the app to the lessons of a course that have none. Returns how many were added. */
export function addBuiltIn(orgId: number, courseId: number) {
  const mods = getDb().select().from(trModules).where(and(eq(trModules.organizationId, orgId), eq(trModules.courseId, courseId))).all();
  let added = 0;
  for (const m of mods) {
    if (exerciseOf(m)) continue;
    const hit = LIBRARY.find((l) => l.match.test(m.title));
    if (!hit) continue;
    getDb().update(trModules).set({ exercise: JSON.stringify(hit.exercise) }).where(and(eq(trModules.organizationId, orgId), eq(trModules.id, m.id))).run();
    added++;
  }
  return { added, lessons: mods.length };
}
