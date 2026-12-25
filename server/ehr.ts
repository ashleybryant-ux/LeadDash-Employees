import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { decryptJson, encryptJson } from "./_core/crypto";
import { notify } from "./notify";
import type { AIEmployee, EmployeeKind } from "../drizzle/schema";

/**
 * LeadDash EHR, read by a healthcare practice's employees.
 *
 * The practice connects its EHR once from Integrations with a key the EHR
 * issued (Practice Settings, LeadDash Employees). Every 15 minutes the app
 * reads one snapshot from the EHR (claims, paperwork, appointments, notes,
 * balances, eligibility), keeps it for the Desk tabs, and compares it to the
 * last one: a claim newly denied goes to Harper, paperwork newly overdue and
 * bookings to Malik, notes newly unsigned to Camille, each in their chat and
 * as a notice to the people who chose to hear about it.
 *
 * Nothing is written to the EHR. Each client row carries the name and the
 * initials: the name is used inside this app and in chat, the initials in
 * anything that leaves it (push notices, emails, texts). The
 * EHR holds the rest behind its own sign-in. Nothing from the snapshot ever
 * goes to web search.
 *
 * THE CONTRACT the EHR serves (its employeesApi.js module), all behind
 * `Authorization: Bearer <key>`:
 *   GET /api/employees/ping      -> { ok, practice, locationId }
 *   GET /api/employees/snapshot  -> EhrSnapshot (below)
 *   GET /api/employees/team      -> { ok, practice, team: EhrTeamMember[] }
 *   POST /api/employees/remind   { userIds, subject, text } -> { ok, sent, skipped }
 * The one thing sent the other way is a reminder to staff a person approved
 * (Camille): a message, never a change to a chart.
 */

export type EhrClaim = { id: string; name?: string; initials: string; dos: string; payer: string; status: "denied" | "rejected"; reason: string; fix: string; amountCents: number; url: string; at: string };
export type EhrUnpaid = { payer: string; count: number; oldest: string; amountCents: number; status: string; url: string };
export type EhrBalance = { id: string; name?: string; initials: string; cents: number; lastPayment: string | null; cardOnFile: boolean; url: string };
export type EhrEligibility = { id: string; name?: string; initials: string; session: string; clinician: string; result: string; ok: boolean; url: string };
export type EhrPaperwork = { id: string; name?: string; initials: string; what: string; packet?: string | null; sent: string; due: string | null; status: string; daysOut: number; url: string };
/** The form by its own name, with the packet it went out in: "Intake Questionnaire (in Your paperwork)". */
export const formName = (p: Pick<EhrPaperwork, "what" | "packet">) => (p.packet && p.packet !== p.what ? `${p.what} (in ${p.packet})` : p.what);
export type EhrAppointment = { id: string; kind: "booked" | "confirmed" | "cancelled" | "reschedule_requested" | "no_show"; name?: string; initials: string; clinician: string; start: string; reason: string; at: string; url: string };
/** An active client with no kept appointment in 30 days and nothing booked ahead. */
export type EhrLapsed = { id: string; name?: string; initials: string; lastSeen: string; days: number; clinician: string; url: string };
export type EhrClinicianDocs = { clinician: string; unsigned: number; oldestUnsigned: string | null; plansDue: number; plansDueSoonest: string | null; measuresOverdue: number; url: string };
/** One session from today through six days on: who holds it, how the client pays, what is due at it, the card on file and the last benefits check. */
export type EhrDeskSession = { id: string; patientId: string; name?: string; initials: string; day: string; start: string; end: string | null; clinician: string; clinicianEmail: string; pay: "insurance" | "self_pay"; payer: string; dueKind: "copay" | "self_pay" | null; dueCents: number; balanceCents: number; paidTodayCents: number; /** What the client paid in the week before today, on the latest day they paid, and that day. */ paidBeforeCents?: number; paidBeforeDay?: string | null; card: string | null; lastChecked: string | null; benefits: string | null; url: string; billingUrl: string; insuranceUrl: string };
/** The front desk's work list (2026-12-21): claims to file, the week's sessions, and No Show and Late Cancellation fees a client still owes. */
export type EhrDesk = {
  today: string;
  toFile: { id: string; name?: string; initials: string; dos: string; payer: string; url: string }[];
  sessions: EhrDeskSession[];
  fees: { id: string; name?: string; initials: string; kind: "No Show" | "Late Cancellation"; dos: string; cents: number; card: string | null; url: string }[];
};
export type EhrSnapshot = {
  generatedAt: string;
  practice: string;
  claims: EhrClaim[];
  unpaid: EhrUnpaid[];
  balances: EhrBalance[];
  eligibility: EhrEligibility[];
  paperwork: EhrPaperwork[];
  appointments: EhrAppointment[];
  lapsed: EhrLapsed[];
  docs: EhrClinicianDocs[];
  /** Absent until the practice's LeadDash EHR sends it. */
  desk?: EhrDesk | null;
  totals: { collectedMonthCents: number; unpaid30Cents: number; balancesCents: number; lapsed: number };
  /** Every client name an employee has seen, from snapshots and reads on request, so it can be shortened or hidden wherever it shows. */
  names: string[];
};

const PROVIDER = "leaddash_ehr" as const;
const EVERY_MS = 15 * 60_000;

function settingsOf(c: { settings: string | null } | null | undefined) {
  try {
    return JSON.parse(c?.settings ?? "{}") as { url?: string; practice?: string; locationId?: string; via?: string };
  } catch {
    return {};
  }
}

function keyOf(c: { secretsEncrypted: string | null }) {
  return decryptJson<{ key: string }>(c.secretsEncrypted)?.key ?? "";
}

/** Hooks tests use in place of the network. */
export const tools = {
  fetchJson: async (url: string, key: string, timeoutMs = 30_000): Promise<unknown> => {
    const res = await fetch(url, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) throw new Error(`LeadDash EHR answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  },
  postJson: async (url: string, key: string, body: unknown, timeoutMs = 60_000): Promise<unknown> => {
    const res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}`, accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let parsed: { error?: string } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!res.ok) throw new Error(parsed?.error || `LeadDash EHR answered ${res.status}: ${text.slice(0, 200)}`);
    return parsed;
  },
};

export function baseUrl(raw: string) {
  const u = raw.trim().replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(u)) throw new TRPCError({ code: "BAD_REQUEST", message: "The EHR address looks like https://api.health.leaddash.io" });
  return u;
}

export async function connect(orgId: number, input: { url: string; key: string }) {
  const url = baseUrl(input.url);
  const key = input.key.trim();
  if (key.length < 20) throw new TRPCError({ code: "BAD_REQUEST", message: "Paste the whole key from LeadDash EHR, Practice Settings, LeadDash Employees." });
  let ping: { ok?: boolean; practice?: string; locationId?: string };
  try {
    ping = (await tools.fetchJson(`${url}/api/employees/ping`, key)) as typeof ping;
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    throw new TRPCError({ code: "BAD_REQUEST", message: /401|403/.test(m) ? "LeadDash EHR did not accept that key. Copy it again from Practice Settings, LeadDash Employees." : `Could not reach LeadDash EHR: ${m}` });
  }
  if (!ping?.ok) throw new TRPCError({ code: "BAD_REQUEST", message: "LeadDash EHR did not answer the way it should. Check the address." });
  await db.upsertExternalConnection({
    organizationId: orgId,
    provider: PROVIDER,
    accountLabel: ping.practice || "LeadDash EHR",
    accountHandle: ping.locationId ?? null,
    status: "connected",
    settings: JSON.stringify({ url, practice: ping.practice ?? "", locationId: ping.locationId ?? "" }),
    secretsEncrypted: encryptJson({ key }),
    connectedAt: new Date(),
    lastCheckedAt: new Date(),
  });
  await refresh(orgId).catch(() => null);
  return { practice: ping.practice ?? "LeadDash EHR" };
}

export async function connection(orgId: number) {
  const c = await db.getConnectionByProvider(orgId, PROVIDER);
  return c && c.status === "connected" ? c : null;
}

/**
 * The last read. A connection whose reads have only failed has a row with an
 * error and no data (saved as "{}" at the epoch): that is no snapshot and no
 * read time, never an empty snapshot dated Dec 31, 1969.
 */
export function snapshotOf(orgId: number): { data: EhrSnapshot | null; fetchedAt: Date | null; error: string | null } | null {
  const row = db.ehr.snapshot(orgId);
  if (!row) return null;
  const read = row.fetchedAt && new Date(row.fetchedAt).getTime() > 0 ? row.fetchedAt : null;
  let data: EhrSnapshot | null = null;
  try {
    const parsed = JSON.parse(row.data) as Partial<EhrSnapshot> | null;
    data = read && parsed && parsed.generatedAt ? normalize(parsed) : null;
  } catch {
    data = null;
  }
  return { data, fetchedAt: data ? read : null, error: row.error };
}

/** What the Desk tabs and the chat see: connected or not, the practice, when it was last read, and the snapshot. */
export async function view(orgId: number) {
  const c = await connection(orgId);
  const snap = snapshotOf(orgId);
  const s = settingsOf(c);
  return { connected: Boolean(c), practice: s.practice || c?.accountLabel || null, url: s.url ?? null, viaEhr: s.via === "ehr", fetchedAt: snap?.fetchedAt ?? null, error: snap?.error ?? null, snapshot: snap?.data ?? null };
}

export async function disconnect(orgId: number) {
  const c = await db.getConnectionByProvider(orgId, PROVIDER);
  if (c) await db.upsertExternalConnection({ organizationId: orgId, provider: PROVIDER, accountLabel: c.accountLabel, status: "disconnected", settings: c.settings, secretsEncrypted: null });
  db.ehr.clear(orgId);
}

// ==========================================
// Reading, and what changed since last time
// ==========================================

const empty = (): EhrSnapshot => ({ generatedAt: "", practice: "", claims: [], unpaid: [], balances: [], eligibility: [], paperwork: [], appointments: [], lapsed: [], docs: [], totals: { collectedMonthCents: 0, unpaid30Cents: 0, balancesCents: 0, lapsed: 0 }, names: [] });

function normalize(raw: unknown): EhrSnapshot {
  const r = (raw ?? {}) as Partial<EhrSnapshot>;
  const base = empty();
  const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    generatedAt: String(r.generatedAt ?? new Date().toISOString()),
    practice: String(r.practice ?? ""),
    claims: arr<EhrClaim>(r.claims),
    unpaid: arr<EhrUnpaid>(r.unpaid),
    balances: arr<EhrBalance>(r.balances),
    eligibility: arr<EhrEligibility>(r.eligibility),
    paperwork: arr<EhrPaperwork>(r.paperwork),
    appointments: arr<EhrAppointment>(r.appointments),
    lapsed: arr<EhrLapsed>(r.lapsed),
    docs: arr<EhrClinicianDocs>(r.docs),
    desk: r.desk && typeof r.desk === "object" ? { today: String(r.desk.today ?? ""), toFile: arr(r.desk.toFile), sessions: arr(r.desk.sessions), fees: arr(r.desk.fees) } : null,
    totals: { ...base.totals, ...(r.totals ?? {}), lapsed: arr<EhrLapsed>(r.lapsed).length },
    names: arr<string>(r.names).filter((n) => typeof n === "string" && n.trim()).slice(0, 5000),
  };
}

// ==========================================
// How client names show: Show, Initial or Hide (2026-10-08)
// ------------------------------------------
// A switch in the employee header, per person. The employees always reason
// over the real names (on providers under the BAA); this changes only what
// reaches the screen: chat, the Work tabs and the chat list. Emails, texts
// and push notices carry initials whatever the switch says.
// ==========================================

export const NAME_MODES = ["show", "initial", "hide"] as const;
export type NameMode = (typeof NAME_MODES)[number];
/** What a hidden name looks like: a small black box, in any font. */
export const HIDDEN = "\u2588\u2588\u2588\u2588";

/** The person's choice, kept with their notice settings. */
export function nameModeOf(raw: string | null | undefined): NameMode {
  try {
    const v = (raw ? JSON.parse(raw) : {})._clientNames;
    return (NAME_MODES as readonly string[]).includes(v) ? (v as NameMode) : "show";
  } catch {
    return "show";
  }
}

/** "Avery Price" as "A. Price". One word stays as it is. */
export function initialForm(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return name.trim();
  return `${parts[0][0].toUpperCase()}. ${parts[parts.length - 1]}`;
}

export function displayName(mode: NameMode, name: string | null | undefined, initials: string) {
  const full = (name ?? "").trim();
  if (mode === "hide") return HIDDEN;
  if (!full) return initials;
  return mode === "initial" ? initialForm(full) : full;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every client name in a text, shortened or hidden. Names are matched whole
 * (word boundaries, any case), longest first so "Ann Lee-Parker" is not cut at
 * "Ann Lee"; the "A. Price" form of each name is matched too, so a reply
 * already shortened hides cleanly, and so is the way people write a client in
 * chat, first name and last initial ("Avery P" or "Avery P.").
 */
export function redactText(mode: NameMode, text: string, names: Iterable<string>) {
  if (mode === "show" || !text) return text;
  const list = Array.from(new Set(Array.from(names).map((n) => n.trim()).filter((n) => n.split(/\s+/).length >= 2))).sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of list) {
    const parts = name.split(/\s+/);
    const forms = [esc(name), esc(initialForm(name)), `${esc(parts[0])}\\s+${esc(parts[parts.length - 1][0])}\\.?`];
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join("|")})(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, mode === "hide" ? HIDDEN : initialForm(name));
  }
  return out;
}

const rowNames = (s: EhrSnapshot | null): string[] =>
  s ? [...s.claims, ...s.balances, ...s.eligibility, ...s.paperwork, ...s.appointments, ...s.lapsed, ...(s.desk?.toFile ?? []), ...(s.desk?.sessions ?? []), ...(s.desk?.fees ?? [])].map((r) => (r.name ?? "").trim()).filter(Boolean) : [];

/** Every client name this workspace's employees have seen. */
export function knownNames(orgId: number): string[] {
  const row = db.ehr.snapshot(orgId);
  if (!row) return [];
  let parsed: Partial<EhrSnapshot> | null = null;
  try {
    parsed = JSON.parse(row.data) as Partial<EhrSnapshot>;
  } catch {
    parsed = null;
  }
  if (!parsed) return [];
  const s = normalize(parsed);
  return Array.from(new Set([...s.names, ...rowNames(s)]));
}

/** Names seen in a read are kept, so a name in an old chat message can still be shortened or hidden later. */
export function rememberNames(orgId: number, names: Iterable<string>) {
  const fresh = Array.from(new Set(Array.from(names).map((n) => (n ?? "").trim()).filter((n) => n.split(/\s+/).length >= 2)));
  if (!fresh.length) return;
  const row = db.ehr.snapshot(orgId);
  let parsed: Record<string, unknown> = {};
  try {
    parsed = row ? (JSON.parse(row.data) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  const had = Array.isArray(parsed.names) ? (parsed.names as string[]) : [];
  const merged = Array.from(new Set([...had, ...fresh])).slice(-5000);
  if (merged.length === had.length && fresh.every((n) => had.includes(n))) return;
  db.ehr.saveData(orgId, JSON.stringify({ ...parsed, names: merged }));
}

/** A text for one person's screen: the workspace's client names shown the way they chose. */
export function forScreen(orgId: number, mode: NameMode, text: string) {
  return mode === "show" ? text : redactText(mode, text, knownNames(orgId));
}

/** The Work tabs for one person: every client row named the way they chose. */
export async function viewFor(orgId: number, mode: NameMode) {
  const v = await view(orgId);
  if (!v.snapshot || mode === "show") return v;
  const s = v.snapshot;
  const name = <T extends { name?: string; initials: string }>(r: T): T => ({ ...r, name: displayName(mode, r.name, r.initials) });
  return { ...v, snapshot: { ...s, claims: s.claims.map(name), balances: s.balances.map(name), eligibility: s.eligibility.map(name), paperwork: s.paperwork.map(name), appointments: s.appointments.map(name), lapsed: s.lapsed.map(name), desk: s.desk ? { ...s.desk, toFile: s.desk.toFile.map(name), sessions: s.desk.sessions.map(name), fees: s.desk.fees.map(name) } : null, names: [] } };
}

export type Changes = {
  claims: EhrClaim[];
  paperwork: EhrPaperwork[];
  appointments: EhrAppointment[];
  eligibility: EhrEligibility[];
  lapsed: EhrLapsed[];
  docs: { clinician: string; unsigned: number; before: number }[];
};

/** What is in the new snapshot that was not in the old one. The first read reports nothing, so a fresh connection does not post weeks of history. */
export function diff(before: EhrSnapshot | null, after: EhrSnapshot): Changes {
  const none: Changes = { claims: [], paperwork: [], appointments: [], eligibility: [], lapsed: [], docs: [] };
  if (!before) return none;
  const had = (list: { id: string }[]) => new Set(list.map((x) => x.id));
  const claims = had(before.claims);
  const lapsed = had(before.lapsed);
  const forms = new Set(before.paperwork.filter((p) => p.status === "overdue").map((p) => p.id));
  const appts = had(before.appointments);
  const elig = new Set(before.eligibility.filter((e) => !e.ok).map((e) => e.id));
  const docsBefore = new Map(before.docs.map((d) => [d.clinician, d.unsigned]));
  return {
    claims: after.claims.filter((c) => !claims.has(c.id)),
    paperwork: after.paperwork.filter((p) => p.status === "overdue" && !forms.has(p.id)),
    appointments: after.appointments.filter((a) => !appts.has(a.id)),
    eligibility: after.eligibility.filter((e) => !e.ok && !elig.has(e.id)),
    lapsed: after.lapsed.filter((l) => !lapsed.has(l.id)),
    docs: after.docs.filter((d) => d.unsigned > (docsBefore.get(d.clinician) ?? 0)).map((d) => ({ clinician: d.clinician, unsigned: d.unsigned, before: docsBefore.get(d.clinician) ?? 0 })),
  };
}

export const money = (cents: number) => `$${(Math.round(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function longDate(ymd: string | null | undefined) {
  if (!ymd) return "";
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : String(ymd);
}
export function whenText(iso: string, tz = "America/Chicago") {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

async function emp(orgId: number, kind: EmployeeKind) {
  return db.getEmployeeByKind(orgId, kind);
}

async function post(e: AIEmployee, content: string) {
  return db.createChatMessage({ organizationId: e.organizationId, employeeId: e.id, role: "employee", authorName: e.name, content, cards: null });
}

/** The client's name for this app and its chat; the initials when the row carries no name. */
export const who = (x: { name?: string; initials: string }) => (x.name && x.name.trim()) || x.initials;

/** Posts what changed, in the right chats (clients by name), and tells the people who chose to hear about it (push notices carry counts, never a client). */
export async function announce(orgId: number, changes: Changes, tz = "America/Chicago") {
  const notes: { kind: EmployeeKind; text: string; title: string; url: string }[] = [];
  const harper = await emp(orgId, "billing");
  if (harper && (changes.claims.length || changes.eligibility.length)) {
    const lines: string[] = [];
    for (const c of changes.claims) lines.push(`- ${who(c)} · ${longDate(c.dos)} · ${c.payer} · ${c.status === "denied" ? "Denied" : "Rejected"}: ${c.reason}${c.fix ? `. Fix: ${c.fix}` : ""}${c.amountCents ? ` (${money(c.amountCents)})` : ""}`);
    for (const e of changes.eligibility) lines.push(`- ${who(e)} · session ${whenText(e.session, tz)} with ${e.clinician} · eligibility: ${e.result}`);
    const head = changes.claims.length ? `${changes.claims.length === 1 ? "A claim" : `${changes.claims.length} claims`} came back ${changes.claims.every((c) => c.status === "rejected") ? "rejected" : "denied or rejected"} from LeadDash EHR.` : `${changes.eligibility.length === 1 ? "An eligibility check" : `${changes.eligibility.length} eligibility checks`} need attention before the session.`;
    await post(harper, `${head}\n${lines.join("\n")}\n\nEach one opens in LeadDash EHR from my Claims tab; the fix happens there.`);
    notes.push({ kind: "billing", title: head, text: `${lines.length} item${lines.length === 1 ? "" : "s"} on Harper's Claims tab.`, url: "/chats/billing/work" });
  }
  const malik = await emp(orgId, "leads");
  if (malik && (changes.paperwork.length || changes.appointments.length || changes.lapsed.length)) {
    const lines: string[] = [];
    for (const p of changes.paperwork) lines.push(`- ${who(p)} · ${formName(p)} sent ${longDate(p.sent)}, ${p.daysOut} day${p.daysOut === 1 ? "" : "s"} out, not finished`);
    for (const a of changes.appointments) {
      const what = a.kind === "booked" ? "booked" : a.kind === "confirmed" ? "confirmed" : a.kind === "cancelled" ? `cancelled${a.reason ? ` (${a.reason})` : ""}` : a.kind === "no_show" ? "did not show" : `asked to reschedule${a.reason ? ` (${a.reason})` : ""}`;
      lines.push(`- ${who(a)} · ${whenText(a.start, tz)} with ${a.clinician} · ${what}`);
    }
    for (const l of changes.lapsed) lines.push(`- ${who(l)} · last seen ${longDate(l.lastSeen)}${l.clinician ? ` with ${l.clinician}` : ""}, ${l.days} days ago, nothing booked`);
    const head = [
      changes.paperwork.length ? `${changes.paperwork.length === 1 ? "One client has" : `${changes.paperwork.length} clients have`} paperwork past due` : "",
      changes.appointments.length ? `${changes.appointments.length} appointment change${changes.appointments.length === 1 ? "" : "s"}` : "",
      changes.lapsed.length ? `${changes.lapsed.length === 1 ? "one client" : `${changes.lapsed.length} clients`} not booked in 30 days` : "",
    ].filter(Boolean).join(" and ");
    await post(malik, `From LeadDash EHR: ${head}.\n${lines.join("\n")}\n\nThe reminders the practice set keep going on their own; tell me if you want me to reach out by name.`);
    notes.push({ kind: "leads", title: `${head[0].toUpperCase()}${head.slice(1)}`, text: `On Malik's Leads tab.`, url: "/chats/leads/work" });
  }
  const camille = await emp(orgId, "compliance");
  if (camille && changes.docs.length) {
    const lines = changes.docs.map((d) => `- ${d.clinician}: ${d.unsigned} unsigned note${d.unsigned === 1 ? "" : "s"} past the limit (was ${d.before})`);
    const head = `${changes.docs.length === 1 ? "A clinician has" : `${changes.docs.length} clinicians have`} more unsigned notes than yesterday.`;
    await post(camille, `${head}\n${lines.join("\n")}\n\nCounts only; I never read a note. Want me to remind ${changes.docs.length === 1 ? "them" : "each of them"}? Say the word here and I'll write it for you to approve.`);
    notes.push({ kind: "compliance", title: head, text: lines.join(" "), url: "/chats/compliance/work" });
  }
  for (const n of notes) await notify(orgId, "ehr", { title: n.title, body: n.text, url: n.url, tag: `ehr-${n.kind}` }).catch(() => null);
  return notes.length;
}

/**
 * A team member's own work from their list (2026-12-23): a benefits check or
 * a paperwork reminder, run in LeadDash EHR as the person signed in here.
 * LeadDash EHR matches them to the practice's team by email and refuses
 * anyone it does not find. No card is charged and no claim is filed this way.
 */
export async function deskAct(orgId: number, what: "check-benefits" | "remind-paperwork", body: { id: string; assignmentId?: string }, by: { email: string; name: string }): Promise<Record<string, unknown>> {
  const c = await connection(orgId);
  if (!c) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect LeadDash EHR on Integrations first." });
  let raw: Record<string, unknown>;
  try {
    raw = ((await tools.postJson(`${settingsOf(c).url}/api/employees/act/${what}`, keyOf(c), { ...body, by: { email: by.email, askedBy: by.name } }, 90_000)) ?? {}) as Record<string, unknown>;
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    throw new TRPCError({ code: "BAD_REQUEST", message: /answered 404|no action called/i.test(why) ? "LeadDash EHR can't do that yet. It needs its latest update deployed." : why });
  }
  // The list changed in LeadDash EHR: read it again, without making the person wait for it.
  void refresh(orgId).catch(() => null);
  return raw;
}

/** Reads one snapshot now, keeps it, and announces what changed. */
export async function refresh(orgId: number) {
  const c = await connection(orgId);
  if (!c) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect LeadDash EHR on Integrations first." });
  const s = settingsOf(c);
  const before = snapshotOf(orgId)?.data ?? null;
  let after: EhrSnapshot;
  try {
    // A large practice's first read pulls a year of calendar events, which can take more than a minute.
    after = normalize(await tools.fetchJson(`${s.url}/api/employees/snapshot`, keyOf(c), 120_000));
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    db.ehr.setError(orgId, why);
    throw new TRPCError({ code: "BAD_GATEWAY", message: `LeadDash EHR could not be read: ${why}` });
  }
  const changes = diff(before, after);
  // Names carry over: a client off this snapshot's lists is still named in older chat messages.
  after.names = Array.from(new Set([...(before?.names ?? []), ...rowNames(before), ...rowNames(after)])).slice(-5000);
  db.ehr.save(orgId, JSON.stringify(after));
  const org = await db.getOrganizationById(orgId);
  // A quiet workspace keeps its snapshot fresh for when someone asks, but nobody posts about the changes.
  const posted = org?.quiet ? 0 : await announce(orgId, changes, org?.timezone || "America/Chicago");
  return { changes, posted, fetchedAt: new Date() };
}

let lastTick = 0;
const busy = new Set<number>();

/** Every 15 minutes, every connected workspace. */
export async function ehrTicks(now = Date.now()) {
  if (now - lastTick < EVERY_MS) return 0;
  lastTick = now;
  let n = 0;
  for (const orgId of await db.listAllOrganizationIds()) {
    if (busy.has(orgId)) continue;
    if (!(await connection(orgId))) continue;
    busy.add(orgId);
    try {
      await refresh(orgId);
      n++;
    } catch (err) {
      console.warn(`[ehr] workspace ${orgId}:`, err instanceof Error ? err.message : err);
    } finally {
      busy.delete(orgId);
    }
  }
  return n;
}

/** A line for the employees' prompts: connected, and what is in the snapshot. */
export async function ehrFacts(orgId: number, kind: EmployeeKind | "" = "") {
  const v = await view(orgId);
  if (!v.connected) return "\nLeadDash EHR: not connected. The practice connects it on Integrations with the key from Practice Settings, LeadDash Employees. Until then there are no claims, paperwork or notes to read.";
  const s = v.snapshot;
  if (!s) return `\nLeadDash EHR: connected as ${v.practice}${v.error ? `, but the last read failed (${v.error})` : ", first read pending"}.`;
  const head = `\nLeadDash EHR: connected as ${v.practice}, read ${v.fetchedAt ? v.fetchedAt.toISOString() : "recently"}. ${s.claims.length} denied or rejected claims, ${s.unpaid.reduce((n, u) => n + u.count, 0)} unpaid past 30 days (${money(s.totals.unpaid30Cents)}), ${s.balances.length} client balances (${money(s.totals.balancesCents)}), ${s.paperwork.filter((p) => p.status === "overdue").length} paperwork past due, ${s.lapsed.length} clients not booked in 30 days, ${s.docs.reduce((n, d) => n + d.unsigned, 0)} unsigned notes. Clients are named here and in chat; use initials in anything that leaves this app. The detail is on the Work tabs and in the EHR.`;
  const detail: string[] = [];
  if (kind === "billing" && s.balances.length) detail.push(`Client balances, largest first: ${s.balances.slice(0, 20).map((b) => `${who(b)} ${money(b.cents)}${b.cardOnFile ? " (card on file)" : ""}${b.lastPayment ? `, last paid ${longDate(b.lastPayment)}` : ""}`).join("; ")}${s.balances.length > 20 ? `; and ${s.balances.length - 20} more on the Balances tab` : ""}.`);
  if (kind === "leads" && s.lapsed.length) detail.push(`Not booked in 30 days, longest first: ${s.lapsed.slice(0, 20).map((l) => `${who(l)} last seen ${longDate(l.lastSeen)}${l.clinician ? ` with ${l.clinician}` : ""} (${l.days} days)`).join("; ")}${s.lapsed.length > 20 ? `; and ${s.lapsed.length - 20} more on the Not booked tab` : ""}. The practice decides who is reached out to; the chart opens in the EHR.`);
  return `${head}${detail.length ? `\n${detail.join("\n")}` : ""}`;
}

// ==========================================
// Reads on request: an employee asked a question reads exactly the days it needs
// ==========================================

export const READS = ["payments", "claims", "appointments", "forecast", "referrals", "retention", "work"] as const;
export type EhrRead = (typeof READS)[number];
/** The most days one read covers, as the EHR allows. */
export const READ_MAX_DAYS: Record<EhrRead, number> = { payments: 400, claims: 400, appointments: 120, forecast: 62, referrals: 400, retention: 400, work: 400 };
/**
 * Reads the EHR works out for the practice (2026-11-14): the revenue forecast
 * with what each service brings in, where clients come from, and who stays.
 * The owner's rule is that an employee reads whatever LeadDash EHR knows that
 * bears on the question, so the answer is a decision and not a shrug.
 */
const MORE: Partial<Record<EhrRead, string>> = {
  work: `The Command center's own lists from LeadDash EHR, as they stand right now (the dates of the read do not matter). Amounts ending in Cents are cents. deniedClaims: every denied or rejected claim with the client, payer, date of service, amount, status and the reason, and canGoOutAgain true on the rejected ones that are complete now. readyToFile: saved claims not sent yet, with passed true on the ones that pass their check and what is missing on the rest. missingInformation: each client whose sessions cannot be billed yet, what is missing, and the sessions. noClaimStarted: every session with no claim, audited against the chart, each with ready true or what it is missing (noSignedNote is named and does not hold a claim). balancesPast60Days: each client, what they owe and for how many days. recoveredThisMonth: what came in on work the team did. When work is null the practice does not have Group Partner.`,
  forecast: `The revenue forecast from LeadDash EHR. Amounts in fields ending in Cents are cents (divide by 100). goal.monthlyCents is the monthly revenue goal the practice set. collectedCents has come in this month, expectedCents is what sessions already held or booked should still bring this month, projectedCents is the two together. weeks is the month week by week. byClinician has each clinician's collected, expected and open hours left this month. ahead is this month and the next two from what is already booked. plan holds what closes the gap: gapCents, what clients owe today (owedByClientsCents, not in the projection), sessions held with no claim sent (unfiled), open hours and what filling them is worth, what an average session brings (perSessionCents), what an insurance and a cash pay session bring and how long payers take (lagDays), and services: for each billing code over the last 90 days, how many sessions were paid, what a paid one brought in on average (perSessionCents), what arrived in the last 14 days (recentCount sessions, recentCents), how long one takes (minutes) and how many more would close the gap (toCloseGap). basis says how much history the figures rest on. No client is named in it.`,
  referrals: `Where new clients came from over the last 12 months, from LeadDash EHR (the chart's Referred by, from the intake form's "How did you hear about us?"), beside what those clients have paid. Amounts ending in Cents are cents. rows: each source with newClients, collectedCents, perClientCents and sessionsPerClient. notOnFile: clients with no source recorded. recent: the newest clients' sources. best: the source whose clients pay the most each; most: the source with the most clients.`,
  retention: `The client retention report from LeadDash EHR for clients whose first session fell in the range: how many came back, how many reached each checkpoint session, at which session the rest stopped, by clinician, and the clients who stopped (trimmed to the first 60). A client counts as stopped after the practice's own number of days with nothing booked.`,
};

const dollars = (cents: number) => `$${(Math.round(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads one range from LeadDash EHR (payments, claims or appointments) and
 * returns it as plain lines for the employee to answer from. Read-only, on the
 * practice's own days. Clients are named: the lines go only to the employee's
 * chat, which runs on providers under a BAA.
 */
export async function read(orgId: number, what: EhrRead, from: string, to: string, opts: { named?: boolean } = {}): Promise<{ text: string; facts: string }> {
  /* named: false is for the employees who do not work with client information
   * (marketing, hiring, operations): the practice's numbers, with every client
   * row and name left out. Their other tools (web search, pictures, voices) run
   * on providers with no BAA, so a client's name must never be in their chat. */
  const named = opts.named !== false;
  const c = await connection(orgId);
  if (!c) return { text: "LeadDash EHR isn't connected yet. Connect it on Integrations with the key from LeadDash EHR, and I can read it.", facts: "" };
  if (!DAY.test(from) || !DAY.test(to)) return { text: "Which days should I read?", facts: "" };
  const [a, b] = from <= to ? [from, to] : [to, from];
  const s = settingsOf(c);
  let raw: Record<string, unknown>;
  try {
    raw = (await tools.fetchJson(`${s.url}/api/employees/${MORE[what] ? `more/${what}` : what}?from=${a}&to=${b}`, keyOf(c), 90_000)) as Record<string, unknown>;
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    return { text: /404/.test(why) ? "LeadDash EHR doesn't have that read yet. It needs its latest update deployed." : `I couldn't read LeadDash EHR: ${why}`, facts: "" };
  }
  if (!raw || raw.ok === false) return { text: `LeadDash EHR said: ${String(raw?.error ?? "no answer")}`, facts: "" };
  if (!named) raw = withoutClients(what, raw);
  else rememberNames(orgId, [...rows(raw.payments), ...rows(raw.refunds), ...rows(raw.claims), ...rows(raw.appointments)].map((r) => String(r.name ?? "")));
  const range = a === b ? longDate(a) : `${longDate(a)} to ${longDate(b)}`;
  if (MORE[what]) {
    // The EHR already worked these out; the employee reads the figures as they are and reasons from them.
    const { ok: _ok, practice: _practice, ...data } = raw as Record<string, unknown>;
    let body = JSON.stringify(data);
    if (body.length > 24_000) body = `${body.slice(0, 24_000)} (cut here: the rest did not fit)`;
    return { text: `I read the ${what === "forecast" ? "revenue forecast" : what === "referrals" ? "referral sources" : what === "work" ? "Command center's lists" : "retention report"} from LeadDash EHR.`, facts: `${MORE[what]}${named ? "" : NO_NAMES}\n${body}` };
  }
  // Sessions carry each client's balance and paperwork still out, from the last snapshot, so one read answers "who tomorrow owes or has forms out".
  const snap = named && what === "appointments" ? (snapshotOf(orgId)?.data ?? null) : null;
  const facts = formatRead(what, raw, range, snap);
  return { text: `I read ${what} for ${range} from LeadDash EHR.`, facts: named ? facts : `${facts.split("\n").filter((l) => !/^No (payments|claims) in this range\.$/.test(l) && !/^Balances and paperwork have not been read/.test(l)).join("\n")}${NO_NAMES}` };
}

/**
 * LOOKING ONE CLIENT UP (2026-11-29, the owner's rule: an employee is not
 * limited to answers somebody planned for; it has LeadDash EHR, so it looks
 * things up and reasons from what it finds).
 *
 * The reads above cover the practice over a range of days. These cover one
 * client: what they owe and why, their claims, their sessions, their
 * paperwork, and where they are on the practice's pipelines. The employee
 * chooses which, and chooses again after seeing what came back.
 *
 * Only for an employee who works with client information: the caller checks.
 * LeadDash EHR returns nothing said in a session (no note content, no
 * diagnosis, no form answers) and writes each lookup to its audit log.
 */
export const LOOKUPS = ["money", "claims", "sessions", "forms", "pipeline"] as const;
export type EhrLookup = (typeof LOOKUPS)[number];
const LOOKUP_HELP = `What LeadDash EHR holds for this client. Amounts in fields ending in Cents are cents (divide by 100). Dates are the practice's own days.
money: owesCents is what the client owes now after creditCents (money paid and not yet applied). invoices are their invoices with what is still due on each. bySession splits each date of service into what is still with the insurance payer (withInsuranceCents) and the client's own part (clientPartCents), with daysOld. payments are the latest payments, from the client or a payer. paymentPlan.running and cardOnFile say whether a plan is running and whether a card is saved. lastClientPayment is the last day the client paid anything.
claims: each claim by date of service with its payer, status, what was billed and paid, when it was submitted and paid, daysSinceSubmitted, and for a denied or rejected claim the reason.
sessions: past (newest first) and coming, each with its status (showed, no show, cancelled, confirmed, booked), clinician and service.
forms: paperwork sent, the day it was sent, sentBy (who sent it: a staff member by name, or the part of LeadDash EHR that sent it on its own), whether it is finished, and daysOut for one still open. When asked who sent a form, answer from sentBy; if it says Not recorded, say the record does not have it. The answers themselves are never included.
pipeline: the cards this client has on the practice's pipelines, the stage, days in that stage, and the last things that happened.
Reason from these the way the practice's own staff would: line the dates up, add the amounts, and say what explains what you see (a claim denied and never resubmitted, a client part nobody was sent a statement for, a plan that stopped, no session since). If what you found raises a question another lookup would answer, look that up before you answer. Give every figure as you read it and say which record it came from. When the records do not hold something, say what is missing; never fill it in.`;

type SharedChart = { id: string; name: string; kind: "couple" | "family" };
type ClientHit = { id: string; name: string; active: boolean; kind: "client" | "couple" | "family"; shared: SharedChart[] };
/** Which of a person's charts is meant: their own, the couple's or family's, or both. "" is not said yet. */
export type WhichChart = "" | "individual" | "shared" | "both";
export function whichChart(raw: string | null | undefined): WhichChart {
  const t = String(raw ?? "").toLowerCase();
  if (/\b(both|all)\b/.test(t)) return "both";
  if (/\b(shared|couple|couples|family|joint)\b/.test(t)) return "shared";
  if (/\b(individual|own|personal|just (him|her|them))\b/.test(t)) return "individual";
  return "";
}
/**
 * The same choice read from the field the employee fills in: one of the
 * exact words and nothing looser, so a stray word in that field ("family
 * paperwork", "both claims") can never pick a chart the person did not name.
 */
export function chartField(raw: string | null | undefined): WhichChart {
  const t = String(raw ?? "").trim().toLowerCase();
  if (t === "individual" || t === "both") return t;
  return t === "shared" || t === "couple" || t === "family" ? "shared" : "";
}
/** The employee's own question about which chart, so the person's next message is read as its answer. */
export const WHICH_ASKED = /Do you want the individual chart, .* or (both|all of them)\?/;
const lookupFailed = (err: unknown) => {
  const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
  return { text: /404/.test(why) && !/not found at this practice/.test(why) ? "LeadDash EHR can't do that yet. It needs its latest update deployed." : `I couldn't reach that in LeadDash EHR: ${why}`, facts: "" };
};
type Asked = { text: string; facts: string; choices?: string[] };
/**
 * The chart or charts a request is about, by name. Never a guess: nobody
 * found, several people found, or a person who also has a couples or family
 * chart with no word yet on which is meant, each come back as what to say.
 * The owner's rule (2026-11-29): when there is a couples or family chart
 * too, ask "individual, couple or both" before doing anything.
 */
async function findClient(orgId: number, who: string, which: WhichChart = "", said = ""): Promise<{ picks: ClientHit[]; url: string; key: string } | Asked> {
  const c = await connection(orgId);
  if (!c) return { text: "LeadDash EHR isn't connected yet. Connect it on Integrations with the key from LeadDash EHR, and I can do that.", facts: "" };
  const s = settingsOf(c);
  const key = keyOf(c);
  const name = String(who ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 2) return { text: "Which client is this for?", facts: "" };
  let hits: ClientHit[];
  try {
    const found = (await tools.fetchJson(`${s.url}/api/employees/lookup/client?q=${encodeURIComponent(name)}`, key, 60_000)) as Record<string, unknown>;
    if (!found || found.ok === false) return { text: `LeadDash EHR said: ${String(found?.error ?? "no answer")}`, facts: "" };
    const kindOf = (v: unknown) => (v === "couple" || v === "family" ? v : "client");
    hits = rows(found.clients).map((r) => ({
      id: String(r.id ?? ""), name: String(r.name ?? ""), active: r.active !== false, kind: kindOf(r.kind) as ClientHit["kind"],
      shared: rows(r.shared).map((x) => ({ id: String(x.id ?? ""), name: String(x.name ?? ""), kind: (x.kind === "family" ? "family" : "couple") as SharedChart["kind"] })).filter((x) => x.id && x.name),
    })).filter((h) => h.id && h.name);
  } catch (err) {
    return lookupFailed(err);
  }
  if (!hits.length) return { text: `I could not find a client named ${name} at this practice.`, facts: `No client of this practice matches "${name}". Do not guess who was meant: say so and ask for the name as it is on the chart.` };
  const exact = hits.filter((h) => h.name.toLowerCase() === name.toLowerCase());
  const pick = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : null;
  rememberNames(orgId, hits.map((h) => h.name));
  if (!pick) {
    return { text: `More than one client matches ${name}.`, facts: `${hits.length} charts at this practice match "${name}": ${hits.map((h) => `${h.name}${h.kind === "client" ? "" : ` (${h.kind} chart)`}${h.active ? "" : " (not active)"}`).join("; ")}. Ask which one is meant, giving these names as the choices. Do nothing else until the person says.`, choices: hits.slice(0, 4).map((h) => h.name) };
  }
  const url = String(s.url ?? "");
  /* Asked for by the couple's or family's own name: that chart, no question. */
  if (pick.kind !== "client" || !pick.shared.length) return { picks: [pick], url, key };
  const joint: ClientHit[] = pick.shared.map((x) => ({ id: x.id, name: x.name, active: true, kind: x.kind, shared: [] }));
  if (which === "individual") return { picks: [pick], url, key };
  if (joint.length === 1) {
    if (which === "shared") return { picks: joint, url, key };
    if (which === "both") return { picks: [pick, ...joint], url, key };
    const word = joint[0].kind;
    return {
      text: `${pick.name} also has a ${word} chart (${joint[0].name}). Do you want the individual chart, the ${word} chart, or both?`,
      facts: `${pick.name} has an individual chart and a ${word} chart (${joint[0].name}). Nothing was done. Ask the person which is meant: individual, ${word}, or both. When they answer, choose the same action again with \`individual\`, \`shared\` or \`both\` in \`topic\`.`,
      choices: ["Individual", word === "couple" ? "Couple" : "Family", "Both"],
    };
  }
  /* In more than one couples or family chart: the person names the one, by its name or its kind when only one is of that kind. */
  if (which === "both") return { picks: [pick, ...joint], url, key };
  const t = said.trim().toLowerCase();
  const byName = t ? joint.filter((x) => x.name.toLowerCase() === t) : [];
  if (byName.length === 1) return { picks: byName, url, key };
  const kind = /\bfamily\b/.test(t) ? "family" : /\bcouples?\b/.test(t) ? "couple" : "";
  const ofKind = kind ? joint.filter((x) => x.kind === kind) : [];
  if (ofKind.length === 1) return { picks: ofKind, url, key };
  const named = joint.map((x) => x.name).join(", ");
  return {
    text: `${pick.name} also has ${joint.length} other charts (${named}). Do you want the individual chart, one of those, or all of them?`,
    facts: `${pick.name} has an individual chart and ${joint.length} couples or family charts (${named}). Nothing was done. Ask the person which is meant. When they name a couples or family chart, choose the same action again with that chart's own name in \`to\`; for the individual chart put \`individual\` in \`topic\`; for all of them put \`both\`.`,
    choices: ["Individual", ...joint.slice(0, 3).map((x) => x.name), "All"],
  };
}
const chartLabel = (h: ClientHit) => (h.kind === "client" ? h.name : `${h.name} (${h.kind} chart)`);

export async function lookup(orgId: number, who: string, wants: readonly string[], which: WhichChart = "", said = ""): Promise<{ text: string; facts: string; choices?: string[] }> {
  const found = await findClient(orgId, who, which, said);
  if (!("picks" in found)) return found;
  const asked = wants.map((w) => String(w).trim().toLowerCase()).filter((w): w is EhrLookup => (LOOKUPS as readonly string[]).includes(w));
  const kinds: EhrLookup[] = asked.length ? Array.from(new Set(asked)) : ["money"];
  const texts: string[] = [];
  const parts: string[] = [];
  for (const pick of found.picks) {
    const got: Record<string, unknown> = {};
    const missed: string[] = [];
    for (const k of kinds) {
      try {
        const raw = (await tools.fetchJson(`${found.url}/api/employees/lookup/${k}?id=${encodeURIComponent(pick.id)}`, found.key, 60_000)) as Record<string, unknown>;
        if (!raw || raw.ok === false) { missed.push(`${k}: ${String(raw?.error ?? "no answer")}`); continue; }
        const { ok: _ok, practice: _practice, client: _client, ...data } = raw;
        got[k] = data;
      } catch (err) {
        missed.push(`${k}: ${lookupFailed(err).text}`);
      }
    }
    if (!Object.keys(got).length) {
      if (found.picks.length === 1) return { text: `I couldn't look ${pick.name} up in LeadDash EHR. ${missed.join(" ")}`.trim(), facts: "" };
      parts.push(`Chart: ${chartLabel(pick)}. Nothing could be read: ${missed.join("; ")}.`);
      continue;
    }
    const list = Object.keys(got);
    texts.push(`I looked up ${list.join(", ")} for ${chartLabel(pick)} in LeadDash EHR.`);
    parts.push(`${found.picks.length > 1 ? "Chart" : "Client"}: ${chartLabel(pick)}${pick.active ? "" : " (not active)"}. Looked up: ${list.join(", ")}.${missed.length ? ` Could not be read: ${missed.join("; ")}.` : ""}\n${JSON.stringify(got)}`);
  }
  if (!texts.length) return { text: "I couldn't look that up in LeadDash EHR.", facts: "" };
  let body = parts.join("\n\n");
  if (body.length > 24_000) body = `${body.slice(0, 24_000)} (cut here: the rest did not fit)`;
  const two = found.picks.length > 1 ? "\nThese are separate charts with separate balances and sessions. Keep them apart in your answer and say which chart each figure is from." : "";
  return { text: texts.join(" "), facts: `${LOOKUP_HELP}${two}\n${body}` };
}

/**
 * DOING ONE THING ON A CHART (2026-11-29). An employee the person told to
 * draft an invoice or a statement, add a note, or send what it drafted.
 * LeadDash EHR does it the way staff do from the chart and records who
 * asked. Whether the person said to is checked by the caller, in the chat.
 */
/**
 * WORK FOR THE WHOLE PRACTICE, CARRIED OUT IN LEADDASH EHR (2026-12-24). The owner: the AI employees are doers; do
 * not restrict their ability to take action. What the Command center's Approve button does, done by the billing
 * employee when a person in its chat says to: send the rejected claims that are complete again, file the saved
 * claims that pass their check, or send a statement to every client past 60 days. LeadDash EHR does each one through
 * its own send and records it; this only asks and reports what came back.
 */
export type EhrWork = "resend" | "file" | "statements" | "start";
export async function work(orgId: number, what: EhrWork, by: ActBy): Promise<{ text: string; facts: string; done: boolean }> {
  const c = await connection(orgId);
  if (!c) return { text: "LeadDash EHR isn't connected yet. Connect it on Integrations with the key from LeadDash EHR, and I can do this.", facts: "", done: false };
  let raw: Record<string, unknown>;
  try {
    raw = ((await tools.postJson(`${settingsOf(c).url}/api/employees/work/${what}`, keyOf(c), { by }, 240_000)) ?? {}) as Record<string, unknown>;
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 240);
    const text = /answered 404/.test(why) ? "LeadDash EHR can't do that yet. It needs its latest update deployed, and the practice needs Group Partner." : why;
    return { text, facts: `LeadDash EHR did not do it: ${text} Tell the person exactly that; do not say it was done.`, done: false };
  }
  if (!raw || raw.ok === false) {
    const text = String(raw?.error ?? "LeadDash EHR did not answer.");
    return { text, facts: `LeadDash EHR did not do it: ${text} Tell the person exactly that; do not say it was done.`, done: false };
  }
  const r = (raw.result ?? {}) as Row;
  const sent = Number(r.sent) || 0;
  const failed = Number(r.failed) || 0;
  const n = (x: number, one: string, many: string) => `${x.toLocaleString("en-US")} ${x === 1 ? one : many}`;
  const why = Array.isArray(r.why) && r.why.length ? ` LeadDash EHR said: ${(r.why as unknown[]).map(String).join(" ")}` : "";
  const person = Number(r.needsPerson) || 0;
  if (what === "start") {
    /* She audited every session with no claim, started and sent the ones with everything on the chart, and says what holds the rest. */
    const held = Number(r.held) || 0;
    const miss = Array.isArray(r.missing) ? (r.missing as Row[]).map((m) => `${String(m.missing)} (${Number(m.sessions) || 0})`).join(", ") : "";
    const text = `I audited ${n(Number(r.audited) || 0, "session", "sessions")} with no claim. I started and sent ${n(sent, "claim", "claims")}, ${usd(r.cents)} billed.${held ? ` ${n(held, "session is", "sessions are")} held because the chart is missing something: ${miss}.` : ""}${failed ? ` ${n(failed, "claim was", "claims were")} not sent.${why}` : ""}`;
    return { text, facts: `${text}\nThis is done in LeadDash EHR and recorded on the Command center. Say exactly these counts; do not say more went than this. Read \`work\` to name which client is missing what.`, done: sent > 0 };
  }
  const text = what === "statements"
    ? `I sent ${n(sent, "statement", "statements")}, ${usd(r.cents)} in balances.${failed ? ` ${n(failed, "client", "clients")} could not be reached and ${failed === 1 ? "needs" : "need"} a call.` : ""}`
    : `I ${what === "resend" ? "sent" : "filed"} ${n(sent, what === "resend" ? "rejected claim again" : "claim", what === "resend" ? "rejected claims again" : "claims")}, ${usd(r.cents)} billed.${failed ? ` ${n(failed, "claim was", "claims were")} not sent.${why}` : ""}${person ? ` ${n(person, "payer denial needs", "payer denials need")} a person: the same claim sent twice is a duplicate to the payer.` : ""}`;
  return { text, facts: `${text}\nThis is done in LeadDash EHR and recorded on the Command center. Say exactly these counts; do not say more went than this.`, done: sent > 0 };
}

export type EhrAct = "note" | "draft-invoice" | "draft-statement" | "send";
export type ActBy = { employee: string; title: string; askedBy: string };
const usd = (cents: unknown) => dollars(Number(cents) || 0);
export async function act(orgId: number, what: EhrAct, who: string, body: Record<string, unknown>, by: ActBy, which: WhichChart = "", said = ""): Promise<{ text: string; facts: string; done: boolean; choices?: string[] }> {
  const found = await findClient(orgId, who, which, said);
  if (!("picks" in found)) return { ...found, done: false };
  const texts: string[] = [];
  const facts: string[] = [];
  let done = false;
  for (const pick of found.picks) {
    const r = await actOn(found.url, found.key, what, pick, body, by);
    texts.push(r.text);
    facts.push(r.facts);
    done = done || r.done;
  }
  return { text: texts.join("\n\n"), facts: facts.join("\n\n"), done };
}
async function actOn(url: string, key: string, what: EhrAct, pick: ClientHit, body: Record<string, unknown>, by: ActBy): Promise<{ text: string; facts: string; done: boolean }> {
  const whose = chartLabel(pick);
  let raw: Record<string, unknown>;
  try {
    raw = ((await tools.postJson(`${url}/api/employees/act/${what}`, key, { ...body, id: pick.id, by })) ?? {}) as Record<string, unknown>;
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 240);
    const text = /answered 404/.test(why) ? "LeadDash EHR can't do that yet. It needs its latest update deployed." : why;
    return { text: `${whose}: ${text}`, facts: `LeadDash EHR did not do it for ${whose}: ${text} Tell the person exactly that; do not say it was done.`, done: false };
  }
  if (!raw || raw.ok === false) {
    const text = String(raw?.error ?? "LeadDash EHR did not answer.");
    return { text: `${whose}: ${text}`, facts: `LeadDash EHR did not do it for ${whose}: ${text} Tell the person exactly that; do not say it was done.`, done: false };
  }
  if (what === "note") {
    return { text: `I added the note to the chart for ${whose}.`, facts: `The administrative note is on the chart for ${whose} now, signed as written by you and asked for by ${by.askedBy || "the person"}.`, done: true };
  }
  if (what === "draft-invoice") {
    const inv = (raw.invoice ?? {}) as Row;
    const lines = rows(inv.lines).map((l) => `${l.date ? `${longDate(String(l.date))}: ` : ""}${String(l.what ?? "Session")}, ${usd(l.amountCents)}`);
    const sessions = Number(raw.sessions) || 0;
    const added = Number(raw.addedLines) || 0;
    const text = `I drafted an invoice for ${whose}: ${[sessions ? `${sessions} ${sessions === 1 ? "session" : "sessions"}` : "", added ? `${added} added ${added === 1 ? "line" : "lines"}` : ""].filter(Boolean).join(" and ")}, ${usd(inv.totalCents)} total, ${usd(inv.dueCents)} due from the client. It is a draft on the Billing tab of the chart. Nothing was issued or sent.`;
    return { text, facts: `${text}\nLines: ${lines.join("; ") || "none listed"}.\nSay what is on it and that it is a draft. Do not send it unless the person says to.`, done: true };
  }
  if (what === "draft-statement") {
    const st = (raw.statement ?? {}) as Row;
    const text = `I drafted a statement for ${whose} for ${longDate(String(st.from ?? ""))} to ${longDate(String(st.to ?? ""))}, showing ${usd(st.dueCents)} due. It is on the Billing tab of the chart. Nothing was sent.`;
    return { text, facts: `${text}\nDo not send it unless the person says to.`, done: true };
  }
  const sent = (raw.sent ?? {}) as Row;
  const kind = sent.kind === "statement" ? "statement" : "invoice";
  const text = `I sent the ${kind}${sent.number ? ` (${String(sent.number)})` : ""} notice for ${whose} by email, to ${String(sent.to ?? "the address on file")}.${kind === "invoice" ? " The invoice is issued now." : ""}`;
  return { text, facts: text, done: true };
}

const NO_NAMES = "\nYou read the practice's totals. No client is named to you and no single client's row is included; answer from the totals and never ask for a client's name.";
/** The same read with every client row taken out: the counts and totals stay. */
export function withoutClients(what: EhrRead, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  if (what === "payments") { out.payments = []; out.refunds = []; }
  if (what === "claims") out.claims = [];
  if (what === "appointments") out.appointments = [];
  // The lists name clients: an employee who does not work with client information gets the counts and totals only.
  if (what === "work" && out.work && typeof out.work === "object") {
    const w = out.work as Record<string, any>;
    out.work = { deniedClaims: { ...(w.deniedClaims || {}), list: [] }, readyToFile: [], missingInformation: [], noClaimStarted: w.noClaimStarted, balancesPast60Days: { ...(w.balancesPast60Days || {}), list: [] }, recoveredThisMonth: w.recoveredThisMonth };
  }
  if (what === "retention" && out.retention && typeof out.retention === "object") {
    const { clients: _clients, ...rest } = out.retention as Record<string, unknown>;
    out.retention = rest;
  }
  return out;
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const n = (v: unknown) => Number(v) || 0;
const named = (r: Row) => String(r.name || "").trim() || String(r.initials || "a client");

/** The client id an EHR link points at, so a session row can be matched to a balance or paperwork row. */
const clientOf = (url: unknown) => (String(url ?? "").match(/\/patients\/([^/?#]+)/) ?? [])[1] ?? "";

/** The read as lines: totals first, then each row, so the employee can add up, compare and name what matters. */
export function formatRead(what: EhrRead, raw: Row, range: string, snap: EhrSnapshot | null = null): string {
  if (what === "payments") {
    const days = rows(raw.days);
    const t = (raw.totals ?? {}) as Row;
    const list = rows(raw.payments);
    const lines = [
      `Money in from LeadDash EHR, ${range} (the practice's days; today is ${longDate(String(raw.today || ""))}). Every receipt counts the day it arrived, applied to a session or not. Net is insurance plus client payments minus refunds and payer takebacks.`,
      `Total: ${dollars(n(t.netCents))} net from ${n(t.payments)} payments (insurance ${dollars(n(t.insuranceCents))}, clients ${dollars(n(t.clientCents))}, refunds ${dollars(n(t.refundsCents))}).`,
      "By day:",
      ...days.map((d) => `- ${d.weekday} ${longDate(String(d.date))}: ${dollars(n(d.netCents))} net (insurance ${dollars(n(d.insuranceCents))}, clients ${dollars(n(d.clientCents))}${n(d.refundsCents) ? `, refunds ${dollars(n(d.refundsCents))}` : ""}), ${n(d.payments)} payments`),
      list.length ? "Each payment, newest first:" : "No payments in this range.",
      ...list.slice(0, 150).map((p) => `- ${longDate(String(p.date))} · ${p.kind === "insurance" ? `Insurance (${p.payer})` : "Client"} · ${named(p)} · ${dollars(n(p.amountCents))}${p.method ? ` · ${p.method}` : ""}${n(p.unappliedCents) > 0 ? ` · ${dollars(n(p.unappliedCents))} not applied yet` : ""}${p.recurring ? " · recurring" : ""}`),
      ...(n(raw.paymentsTotal) > 150 ? [`(and ${n(raw.paymentsTotal) - 150} more; the totals above count all of them)`] : []),
      ...rows(raw.refunds).slice(0, 40).map((r) => `- Refund ${longDate(String(r.date))} · ${r.label} · ${named(r)} · ${dollars(n(r.amountCents))}`),
    ];
    return lines.join("\n");
  }
  if (what === "claims") {
    const list = rows(raw.claims);
    return [
      `Claims from LeadDash EHR by date of service, ${range}: ${n(raw.claimsTotal)} claims.`,
      "By status:",
      ...rows(raw.byStatus).map((s) => `- ${s.status}: ${n(s.count)} claims, billed ${dollars(n(s.billedCents))}, paid ${dollars(n(s.paidCents))}`),
      list.length ? "Each claim, newest date of service first:" : "No claims in this range.",
      ...list.slice(0, 150).map((c) => `- ${longDate(String(c.dos))} · ${named(c)} · ${c.payer} · ${c.status} · billed ${dollars(n(c.billedCents))}${n(c.paidCents) ? `, paid ${dollars(n(c.paidCents))}` : ""}${c.paid ? ` on ${longDate(String(c.paid))}` : ""}${c.reason ? ` · ${c.reason}` : ""}`),
      ...(n(raw.claimsTotal) > 150 ? [`(and ${n(raw.claimsTotal) - 150} more; the counts above include all of them)`] : []),
    ].join("\n");
  }
  const list = rows(raw.appointments);
  const byStatus = Object.entries((raw.byStatus ?? {}) as Record<string, number>);
  const byClin = Object.entries((raw.byClinician ?? {}) as Record<string, number>);
  // What each client on the calendar owes and still has out, from the last snapshot.
  const balanceBy = new Map<string, EhrBalance>();
  const paperBy = new Map<string, EhrPaperwork[]>();
  for (const b of snap?.balances ?? []) balanceBy.set(String(b.id), b);
  for (const p of snap?.paperwork ?? []) {
    const id = clientOf(p.url);
    if (id) paperBy.set(id, [...(paperBy.get(id) ?? []), p]);
  }
  const extras = (x: Row) => {
    const id = clientOf(x.url);
    if (!id || !snap) return "";
    const b = balanceBy.get(id);
    const p = paperBy.get(id) ?? [];
    const parts = [
      b ? `balance ${dollars(n(b.cents))}${b.cardOnFile ? " (card on file)" : ""}` : "no balance",
      p.length ? `paperwork out: ${p.map((f) => `${formName(f)}, sent ${longDate(f.sent)}${f.status === "overdue" ? " (overdue)" : ""}`).join("; ")}` : "no paperwork out",
    ];
    return ` · ${parts.join(" · ")}`;
  };
  const owing = snap ? list.filter((x) => balanceBy.has(clientOf(x.url))) : [];
  const outstanding = snap ? list.filter((x) => paperBy.has(clientOf(x.url))) : [];
  return [
    `Sessions on the calendar from LeadDash EHR, ${range}: ${n(raw.appointmentsTotal)}.`,
    `By status: ${byStatus.map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`,
    `By clinician: ${byClin.map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`,
    snap
      ? `Of these clients, ${owing.length} ${owing.length === 1 ? "has" : "have"} a balance${owing.length ? ` (${dollars(owing.reduce((t, x) => t + n(balanceBy.get(clientOf(x.url))?.cents), 0))} in all)` : ""} and ${outstanding.length} ${outstanding.length === 1 ? "has" : "have"} paperwork sent and not finished, as of the last EHR read${snap.generatedAt ? ` (${longDate(snap.generatedAt.slice(0, 10))})` : ""}.`
      : "Balances and paperwork have not been read from the EHR yet, so they are not on these lines.",
    ...list.slice(0, 150).map((x) => `- ${whenText(String(x.start))} · ${named(x)} · ${x.clinician || "Unassigned"} · ${x.status}${extras(x)}`),
    ...(n(raw.appointmentsTotal) > 150 ? [`(and ${n(raw.appointmentsTotal) - 150} more; the counts above include all of them)`] : []),
  ].join("\n");
}

// ==========================================
// The team, and reminders to it (Camille, 2026-10-12)
// ==========================================

export type EhrLicense = { type: string; state: string; number: string; expires: string | null; primary: boolean };
export type EhrTeamMember = { id: string; name: string; email: string; phone: string; role: string; seesClients: boolean; signsAs: string; npi: string; licenses: EhrLicense[] };

const TEAM_KEEP_MS = 5 * 60_000;
const teamKept = new Map<number, { at: number; team: EhrTeamMember[] }>();

/** The practice's team from LeadDash EHR, kept five minutes. Null when the EHR isn't connected; throws when it can't be read. */
export async function team(orgId: number, fresh = false): Promise<EhrTeamMember[] | null> {
  const c = await connection(orgId);
  if (!c) return null;
  const kept = teamKept.get(orgId);
  if (!fresh && kept && Date.now() - kept.at < TEAM_KEEP_MS) return kept.team;
  const raw = (await tools.fetchJson(`${settingsOf(c).url}/api/employees/team`, keyOf(c))) as { ok?: boolean; team?: EhrTeamMember[]; error?: string };
  if (!raw || raw.ok === false || !Array.isArray(raw.team)) throw new Error(raw?.error || "no answer");
  const list = raw.team.map((m) => ({ ...m, id: String(m.id), name: String(m.name || ""), licenses: Array.isArray(m.licenses) ? m.licenses : [] }));
  teamKept.set(orgId, { at: Date.now(), team: list });
  return list;
}

export function forgetTeam(orgId?: number) {
  if (orgId === undefined) teamKept.clear();
  else teamKept.delete(orgId);
}

export type RemindResult = { sent: { id: string; name: string; email: boolean; push: number }[]; skipped: { id: string; name?: string; reason: string }[] };

/** One team member's open work in LeadDash EHR (notes waiting on a signature, plans due): what an employee checks when told a reminder is completed. */
export async function staffWork(orgId: number, staffId: string): Promise<{ unsignedNotes: number; oldestUnsigned: string | null; plansDue: number } | null> {
  const c = await connection(orgId);
  if (!c) return null;
  const raw = (await tools.fetchJson(`${settingsOf(c).url}/api/employees/staff-work?userId=${encodeURIComponent(staffId)}`, keyOf(c), 30_000)) as { ok?: boolean; unsignedNotes?: number; oldestUnsigned?: string | null; plansDue?: number };
  if (!raw || raw.ok === false) return null;
  return { unsignedNotes: Number(raw.unsignedNotes) || 0, oldestUnsigned: raw.oldestUnsigned || null, plansDue: Number(raw.plansDue) || 0 };
}

/** Sends one reminder through LeadDash EHR to the team members named. */
export async function remind(orgId: number, input: { userIds: string[]; subject: string; text: string; email?: "fallback"; link?: "team-chat"; employeeId?: number }): Promise<RemindResult> {
  const c = await connection(orgId);
  if (!c) throw new Error("LeadDash EHR isn't connected.");
  const raw = (await tools.postJson(`${settingsOf(c).url}/api/employees/remind`, keyOf(c), input)) as Partial<RemindResult> & { ok?: boolean; error?: string };
  if (!raw || raw.ok === false) throw new Error(raw?.error || "no answer");
  return { sent: Array.isArray(raw.sent) ? raw.sent : [], skipped: Array.isArray(raw.skipped) ? raw.skipped : [] };
}
