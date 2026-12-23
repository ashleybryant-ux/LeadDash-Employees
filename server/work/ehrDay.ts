import { TRPCError } from "@trpc/server";
import * as db from "../db";
import { notify } from "../notify";
import { partsIn } from "../employees/schedule";
import { connection, displayName, forScreen, formName, snapshotOf, type EhrDeskSession, type EhrSnapshot, type NameMode } from "../ehr";
import { todayYmd, zoneOf } from "./goals";
import { clock, managersOf } from "./pjDaily";
import { addDaysYmd, fmtYmd, parse } from "./projects";

/**
 * LeadDash EHR tasks on My Day (2026-12-21).
 *
 * Anything in LeadDash EHR that needs eyes becomes part of one person's day,
 * each card with a time to do it by: today's sessions to charge, reschedule
 * requests, claims to file, benefits to check, paperwork to follow up on, no
 * show fees to charge, denied claims to fix, and the next day's calendar.
 *
 * - The cards are made from the last snapshot read from LeadDash EHR
 *   (ehr.ts). Nothing here changes a chart, files a claim or charges a card:
 *   every line opens the place in LeadDash EHR where a person does it, and
 *   checks off on its own at the next read (about every 15 minutes).
 * - The calendar card looks at one person's sessions (the owner's unless
 *   another is chosen). A gap is two hours or more between two sessions on
 *   the same day. With a gap, the card is completed by asking that person,
 *   who answers Move Them or Leave It on their own My Day.
 * - The person who works the list doesn't work weekends: Friday's cards carry
 *   Saturday's and Sunday's sessions to charge, and the weekend calendar
 *   check is due at noon (the workspace's time zone), covering Saturday,
 *   Sunday and Monday.
 * - Client names follow each person's own Show, Initial or Hide choice.
 *   Notices that leave the app never carry a client's name.
 */

export const CARD_KEYS = ["charge", "resched", "file", "benefits", "paperwork", "fees", "denied", "calendar", "unpaid"] as const;
export type CardKey = (typeof CARD_KEYS)[number];
export const CARD_NAMES: Record<CardKey, string> = {
  charge: "Charge Today's Sessions",
  resched: "Reschedule Requests",
  file: "File Claims",
  benefits: "Check Insurance Benefits",
  paperwork: "Follow Up on Paperwork",
  fees: "Charge No Shows",
  denied: "Fix Denied Claims",
  calendar: "Check Tomorrow's Calendar",
  unpaid: "Unpaid Claims Past 30 Days",
};
const LABELS: Record<CardKey, string> = { charge: "to charge", resched: "to answer", file: "to file", benefits: "to check", paperwork: "still out", fees: "to charge", denied: "to fix", calendar: "to ask about", unpaid: "to follow up" };
export const DEFAULT_TIMES: Record<CardKey | "weekend", string> = { charge: "08:30", resched: "09:00", file: "10:00", benefits: "11:00", paperwork: "12:00", fees: "13:00", denied: "14:00", calendar: "15:00", weekend: "12:00", unpaid: "17:00" };
/** tell: whether the owners and admins hear about a day that ended with a task still open. */
export type Config = { userId: number | null; watchUserId: number | null; times: Record<CardKey | "weekend", string>; gapMinutes: number; off: CardKey[]; tell: "none" | "missed" };

const CFG = "ehrday:cfg";
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function configOf(orgId: number): Config {
  const raw = parse<Partial<Config>>(db.work.setting(orgId, CFG), {});
  const times = { ...DEFAULT_TIMES };
  for (const k of Object.keys(times) as (keyof typeof times)[]) if (HM.test(String(raw.times?.[k] ?? ""))) times[k] = raw.times![k];
  const off = (Array.isArray(raw.off) ? raw.off : []).filter((k): k is CardKey => (CARD_KEYS as readonly string[]).includes(k));
  return { userId: Number(raw.userId) || null, watchUserId: Number(raw.watchUserId) || null, times, gapMinutes: Math.min(480, Math.max(60, Number(raw.gapMinutes) || 120)), off, tell: raw.tell === "none" ? "none" : "missed" };
}

type Member = { userId: number; role: string; name: string; email: string };
async function membersOf(orgId: number): Promise<Member[]> {
  const out: Member[] = [];
  for (const m of await db.listMembers(orgId)) {
    const u = await db.getUserById(m.userId);
    if (u) out.push({ userId: m.userId, role: m.role, name: (u.name || u.email || "").trim(), email: (u.email || "").toLowerCase() });
  }
  return out;
}

/** Who works the list, whose calendar is checked, and the times. Owners and admins only. */
export async function settings(orgId: number, now = new Date()) {
  const cfg = configOf(orgId);
  const people = await membersOf(orgId);
  const owner = people.find((p) => p.role === "owner") ?? null;
  const nameOf = (id: number | null) => people.find((p) => p.userId === id)?.name ?? null;
  const st = await statusFor(orgId, now);
  return {
    connected: !!snapshotOf(orgId),
    userId: cfg.userId,
    userName: nameOf(cfg.userId),
    watchUserId: cfg.watchUserId ?? owner?.userId ?? null,
    watchName: nameOf(cfg.watchUserId ?? owner?.userId ?? null),
    times: cfg.times,
    timeRows: [...CARD_KEYS.map((k) => ({ key: k as CardKey | "weekend", name: CARD_NAMES[k], when: k === "unpaid" ? "Mondays" : k === "calendar" ? "Monday to Thursday" : "Weekdays" })), { key: "weekend" as const, name: "Check the Weekend Calendar", when: "Fridays" }].map((r) => ({ ...r, time: cfg.times[r.key], text: clock(cfg.times[r.key]), on: !cfg.off.includes(r.key === "weekend" ? "calendar" : r.key), canTurnOff: r.key !== "weekend", today: st.rows[r.key] ?? null })),
    tell: cfg.tell,
    today: st.assigned ? { done: st.done, total: st.total } : null,
    people: people.map((p) => ({ id: p.userId, name: p.name })),
  };
}

export async function saveSettings(orgId: number, input: { userId: number | null; watchUserId: number | null; times: Record<string, string>; off?: string[]; tell?: "none" | "missed" }, by?: { id: number; name: string }) {
  const people = await membersOf(orgId);
  const before = configOf(orgId).userId ?? null;
  const ok = (id: number | null) => id === null || people.some((p) => p.userId === id);
  if (!ok(input.userId) || !ok(input.watchUserId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose someone on this workspace's team." });
  const times = { ...DEFAULT_TIMES };
  for (const k of Object.keys(times) as (keyof typeof times)[]) {
    const v = String(input.times?.[k] ?? times[k]);
    if (!HM.test(v)) throw new TRPCError({ code: "BAD_REQUEST", message: "Times look like 9:00 AM." });
    times[k] = v;
  }
  db.work.setSetting(orgId, CFG, JSON.stringify({ userId: input.userId, watchUserId: input.watchUserId, times, gapMinutes: configOf(orgId).gapMinutes, off: input.off ? input.off.filter((k) => (CARD_KEYS as readonly string[]).includes(k)) : configOf(orgId).off, tell: input.tell ?? configOf(orgId).tell }));
  const now = await settings(orgId);
  // The person hears that these are theirs now, once, when they are first given them (2026-12-21).
  // The task names and times only: nothing from a chart. Nobody is told about assigning themselves.
  if (input.userId && input.userId !== before && input.userId !== by?.id) {
    const off = new Set<string>(configOf(orgId).off ?? []);
    const rows = now.timeRows.filter((r) => !off.has(r.key)).map((r) => ({ name: r.name, when: r.when, at: (now.times as Record<string, string>)[r.key] })).filter((r) => r.at);
    if (rows.length) {
      const first = [...rows].sort((a, b) => a.at.localeCompare(b.at))[0];
      const who = by?.name ? String(by.name).trim().split(/\s+/)[0] : "";
      await notify(orgId, "task_assigned", {
        title: who ? `${who} assigned you LeadDash EHR Tasks` : "LeadDash EHR Tasks are assigned to you",
        body: `${rows.length} ${rows.length === 1 ? "task is" : "tasks are"} on your My Day, the first due at ${clock(first.at)}. ${rows.map((r) => `${r.name}: ${r.when}, ${clock(r.at)}`).join(". ")}.`,
        url: "/projects",
        tag: "ehrday-assigned",
      }, { only: [input.userId] }).catch(() => null);
    }
  }
  return now;
}

// ==========================================
// The cards
// ==========================================

/** `done` sets a line aside (for today, or for good where nothing in LeadDash EHR will clear it); `remove` takes it off the list for good. */
export type Line = {
  id: string; title: string; sub: string; alert: string | null; url: string; open: string; done: string | null; remove: boolean; group: string | null;
  /** Whether the person can check the line off themselves, and whether they have today. */
  check: boolean; checked: boolean;
  /** What the person can do on the line without leaving it ("Check Now", "Send Reminder"), and what doing it today came back with. */
  act: string | null; did: string | null;
};
export type CardComment = { id: string; byId: number; by: string; text: string; at: string };
export type Sched = { label: string; rows: { time: string; text: string; gap: boolean }[] };
export type Ask = { at: string; by: string; answer: "move" | "leave" | null; answeredAt: string | null; reach: { id: string; title: string; sub: string; done: boolean }[] };
export type Card = {
  key: CardKey; name: string; meta: string; due: string; dueText: string; late: boolean; done: boolean; count: number; label: string;
  lines: Line[]; note: string | null; sched: Sched[] | null; ask: Ask | null; canAsk: boolean; watchName: string | null; section: "today" | "week";
  /** Marked complete by a person today (Reopen undoes it); and whether Mark Complete is offered. */
  manual: boolean; canComplete: boolean;
  /** Standing notes on the task, its comments (oldest first), and its due time as HH:MM for the editor. */
  notes: string; comments: CardComment[]; dueHm: string;
  /** When the person first opened the card today. */
  startedAt: string | null;
};

const money = (cents: number) => `$${(Math.round(cents) / 100).toFixed(2)}`;
const timeIn = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
const longDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const weekdayOf = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
};
const workday = (ymd: string) => weekdayOf(ymd) >= 1 && weekdayOf(ymd) <= 5;
const clientOf = (url: unknown) => (String(url ?? "").match(/\/patients\/([^/?#]+)/) ?? [])[1] ?? "";
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The days after `today` up to and including the nth working day. */
function daysThrough(today: string, n: number) {
  const out: string[] = [];
  let left = n;
  for (let i = 1; i <= 10 && left > 0; i++) {
    const d = addDaysYmd(today, i);
    out.push(d);
    if (workday(d)) left--;
  }
  return out;
}

/** Lines set aside by a person: for one day ("Followed Up") or for good ("Handled"). */
function setAside(orgId: number, today: string) {
  const keys = new Set(db.work.settingsLike(orgId, "ehrday:x:").map((r) => r.key));
  return { has: (card: CardKey, id: string, forGood = false) => keys.has(`ehrday:x:${forGood ? "all" : today}:${card}:${id}`), any: (card: CardKey, id: string) => keys.has(`ehrday:x:${today}:${card}:${id}`) || keys.has(`ehrday:x:all:${card}:${id}`) };
}

const askKey = (day: string) => `ehrday:ask:${day}`;
const askOf = (orgId: number, day: string) => parse<Ask | null>(db.work.setting(orgId, askKey(day)), null);

type Gap = { day: string; from: string; to: string; minutes: number; prevId: string; nextId: string; offer: string };

/** One person's sessions on the given days, with every gap of `gapMinutes` or more between two of them. */
function scheduleOf(sessions: EhrDeskSession[], days: string[], tz: string, gapMinutes: number, name: (s: { name?: string; initials: string }) => string, watchFirst: string) {
  const gaps: Gap[] = [];
  const sched: Sched[] = days.map((day) => {
    const rows: Sched["rows"] = [];
    const mine = sessions.filter((s) => s.day === day).sort((a, b) => a.start.localeCompare(b.start));
    mine.forEach((s, i) => {
      const prev = mine[i - 1];
      if (prev) {
        const prevEnd = prev.end ? new Date(prev.end).getTime() : new Date(prev.start).getTime() + 50 * 60_000;
        const minutes = Math.round((new Date(s.start).getTime() - prevEnd) / 60_000);
        if (minutes >= gapMinutes) {
          // The open time starts at the next full hour after the earlier session ends.
          const open = new Date(Math.ceil(prevEnd / 3_600_000) * 3_600_000).toISOString();
          const hours = Math.round(((new Date(s.start).getTime() - new Date(open).getTime()) / 3_600_000) * 10) / 10;
          gaps.push({ day, from: open, to: s.start, minutes, prevId: prev.id, nextId: s.id, offer: `${name(s)}|${timeIn(open, tz)}|${timeIn(s.start, tz)}` });
          rows.push({ time: timeIn(open, tz), text: `Open until ${timeIn(s.start, tz)} · ${hours} ${hours === 1 ? "hour" : "hours"}`, gap: true });
        }
      }
      rows.push({ time: timeIn(s.start, tz), text: name(s), gap: false });
    });
    if (!rows.length) rows.push({ time: "", text: "No sessions", gap: false });
    return { label: `${watchFirst} · ${longDay(day)}`, rows };
  });
  return { sched, gaps };
}

/** Everything the cards are made from, worked out once. */
async function build(orgId: number, snap: EhrSnapshot, mode: NameMode, now: Date) {
  const cfg = configOf(orgId);
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz, now);
  const p = partsIn(now, tz);
  const hm = `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
  const aside = setAside(orgId, today);
  const desk = snap.desk ?? { today, toFile: [], sessions: [], fees: [] };
  const name = (r: { name?: string; initials: string }) => displayName(mode, r.name, r.initials) || r.initials;
  const friday = weekdayOf(today) === 5;
  const people = await membersOf(orgId);
  const watch = people.find((x) => x.userId === cfg.watchUserId) ?? people.find((x) => x.role === "owner") ?? null;
  const watched = desk.sessions.filter((s) => watch && ((s.clinicianEmail && s.clinicianEmail === watch.email) || (s.clinician && s.clinician.trim().toLowerCase() === watch.name.toLowerCase())));
  const cards: Card[] = [];
  const marked = new Set(db.work.settingsLike(orgId, `ehrday:done:${today}:`).map((r) => r.key.split(":").pop()));
  const started: Record<string, string> = {};
  for (const r of db.work.settingsLike(orgId, `ehrday:start:${today}:`)) started[r.key.split(":").pop()!] = r.value;
  const add = (key: CardKey, all: Line[], extra: Partial<Card> = {}) => {
    if (cfg.off.includes(key)) return;
    // A removed line is off the list. One checked off today stays, checked, under the ones still to do.
    const kept = all.filter((l) => !aside.has(key, l.id, true)).map((l) => ({ ...l, checked: l.check && aside.has(key, l.id) }));
    const lines = [...kept.filter((l) => !l.checked), ...kept.filter((l) => l.checked)];
    const left = lines.filter((l) => !l.checked).length;
    const due = extra.due ?? cfg.times[key];
    const manual = key !== "calendar" && marked.has(key);
    const auto = extra.done ?? left === 0;
    const done = auto || manual;
    extra = { ...extra, manual, canComplete: key !== "calendar" && !auto && !manual };
    cards.push({ ...talkOf(orgId, key), dueHm: due, key, name: CARD_NAMES[key], meta: "LeadDash EHR", due, dueText: clock(due), late: !done && hm >= due, done, count: left, label: LABELS[key], lines, note: null, sched: null, ask: null, canAsk: false, watchName: watch ? first(watch.name) : null, section: "today", manual: false, canComplete: false, startedAt: started[key] ?? null, ...extra });
  };
  const line = (id: string, title: string, sub: (string | null | false)[], url: string, open: string, x: Partial<Line> = {}): Line => ({ id, title, sub: sub.filter(Boolean).join(" · "), alert: null, url, open, done: null, remove: true, group: null, check: true, checked: false, act: null, did: null, ...x });

  // What was done from a line today, by card and line.
  const did = new Map(db.work.settingsLike(orgId, `ehrday:did:${today}:`).map((r) => [r.key.slice(`ehrday:did:${today}:`.length), r.value ?? ""] as [string, string]));

  // 1. Today's sessions to charge; on a Friday, Saturday's and Sunday's too.
  const chargeDays = [today, ...(friday ? [addDaysYmd(today, 1), addDaysYmd(today, 2)] : [])];
  const toCharge = desk.sessions.filter((s) => chargeDays.includes(s.day) && s.dueCents + s.balanceCents > 0 && !(s.paidTodayCents > 0 && s.paidTodayCents >= s.dueCents)).sort((x, y) => x.start.localeCompare(y.start));
  add("charge", toCharge.map((s) => line(s.id, `Charge ${name(s)}`, [timeIn(s.start, tz), s.dueCents > 0 && `${s.dueKind === "copay" ? "Copay" : "Self-pay"} ${money(s.dueCents)}`, s.balanceCents > 0 && `Past balance ${money(s.balanceCents)}`, s.card, !!s.paidBeforeCents && !!s.paidBeforeDay && `Paid ${money(s.paidBeforeCents)} on ${fmtYmd(s.paidBeforeDay)}`], s.billingUrl, "Open Client", { alert: s.card ? null : "No card on file", group: chargeDays.length > 1 ? `Sessions on ${longDay(s.day)}` : null })), { note: "A line checks off when the payment is recorded.", name: friday ? "Charge Sessions Through Sunday" : CARD_NAMES.charge });

  // 2. Reschedule requests and cancellations from the last seven days, until someone marks each handled.
  const asked = snap.appointments.filter((a) => a.kind === "reschedule_requested" || a.kind === "cancelled");
  add("resched", asked.map((a) => line(a.id, a.kind === "cancelled" ? `${name(a)} cancelled` : `${name(a)} asked to reschedule`, [a.start && `Session ${fmtYmd(todayYmd(tz, new Date(a.start)))} at ${timeIn(a.start, tz)}`, a.reason && `Reason: ${a.reason.slice(0, 80)}`], a.url, "Open Client", { done: "Handled", check: false, remove: false })));

  // 3. Claims to file.
  add("file", desk.toFile.map((c) => line(c.id, `File claim for ${name(c)}`, [`Session ${fmtYmd(c.dos)}`, c.payer], c.url, "Open Claims")), { note: "A line checks off when the claim is filed." });

  // 4. Benefits to check: insured clients with a session in the next two working days, never checked, checked more than 30 days ago, or with a problem on the last check.
  const ahead = daysThrough(today, 2);
  const stale = addDaysYmd(today, -30);
  const seen = new Set<string>();
  const toCheck = desk.sessions.filter((s) => {
    if (s.pay !== "insurance" || !ahead.includes(s.day) || seen.has(s.patientId)) return false;
    seen.add(s.patientId);
    if (s.benefits) return true;
    return !s.lastChecked || s.lastChecked < stale;
  });
  add("benefits", toCheck.map((s) => line(s.patientId, `Check benefits for ${name(s)}`, [`Session ${fmtYmd(s.day)}`, s.payer, !s.benefits && (s.lastChecked ? `Last checked ${fmtYmd(s.lastChecked)}` : "Never checked")], s.insuranceUrl, "Open Client", { alert: s.benefits, act: "Check Now", did: did.get(`benefits:${s.patientId}`) ?? null })), { note: "A line checks off when the check is run." });

  // 5. Paperwork still out, soonest session first.
  const nextBy = new Map<string, string>();
  for (const s of desk.sessions) if (!nextBy.has(s.patientId)) nextBy.set(s.patientId, s.day);
  const forms = snap.paperwork
    .map((f) => ({ f, next: nextBy.get(clientOf(f.url)) ?? null }))
    .sort((a, b) => (a.next ?? "9999").localeCompare(b.next ?? "9999") || b.f.daysOut - a.f.daysOut);
  add("paperwork", forms.map(({ f, next }) => line(f.id, `Follow up with ${name(f)}`, [formName(f), `Sent ${fmtYmd(f.sent)}`, `${f.daysOut} ${f.daysOut === 1 ? "day" : "days"} out`, next && `Session ${fmtYmd(next)}`], f.url, "Open Client", { act: "Send Reminder", did: did.get(`paperwork:${f.id}`) ?? null })), { note: "Soonest session first. A line checks off when the form is finished." });

  // 6. No Show and Late Cancellation fees.
  add("fees", desk.fees.map((f) => line(f.id, `Charge ${f.kind === "No Show" ? "no show" : "late cancel"} fee for ${name(f)}`, [f.kind, `Session ${fmtYmd(f.dos)}`, `Fee ${money(f.cents)}`, f.card], f.url, "Open Client", { alert: f.card ? null : "No card on file" })), { note: "A line checks off when the fee is paid." });

  // 7. Denied and rejected claims.
  add("denied", snap.claims.map((c) => line(c.id, `Fix ${c.status} claim for ${name(c)}`, [`Session ${fmtYmd(c.dos)}`, c.payer, c.reason.slice(0, 90)], c.url, "Open Claim")), { note: "A line checks off when the claim is no longer denied." });

  // 8. The calendar: tomorrow on Monday to Thursday; Saturday, Sunday and Monday on a Friday, due at noon.
  const calDays = friday ? [addDaysYmd(today, 1), addDaysYmd(today, 2), addDaysYmd(today, 3)] : [addDaysYmd(today, 1)];
  const { sched, gaps } = scheduleOf(watched, calDays, tz, cfg.gapMinutes, name, watch ? first(watch.name) : "Calendar");
  const ask = askOf(orgId, today);
  const reachLeft = ask?.answer === "move" ? ask.reach.filter((r) => !r.done).length : 0;
  const calDone = !gaps.length || (!!ask && (ask.answer === "leave" || (ask.answer === "move" && reachLeft === 0)));
  add("calendar", [], {
    name: friday ? "Check the Weekend Calendar" : CARD_NAMES.calendar,
    due: friday ? cfg.times.weekend : cfg.times.calendar,
    done: calDone,
    count: gaps.length,
    label: gaps.length === 1 ? "gap to ask about" : gaps.length ? "gaps to ask about" : "no gaps",
    sched,
    ask,
    canAsk: gaps.length > 0 && !ask,
    note: !watch ? "Choose whose calendar to check on Team Responsibilities." : !gaps.length ? "No gaps of two hours or more." : !ask ? `Ask ${first(watch.name)} to complete this task.` : !ask.answer ? `Waiting on ${first(watch.name)}.` : null,
  });

  // 9. Mondays: unpaid claims past 30 days, by payer.
  if (weekdayOf(today) === 1) {
    add("unpaid", snap.unpaid.map((u) => line(u.payer, `Follow up with ${u.payer}`, [`${u.count} ${u.count === 1 ? "claim" : "claims"}`, `Oldest ${fmtYmd(u.oldest)}`, money(u.amountCents)], u.url, "Open Claims", {  })), { section: "week" });
  }
  return { cfg, tz, today, hm, cards, gaps, sched, watch, calDays };
}

/** The signed-in person's LeadDash EHR cards for today, and any question waiting on them. */
export async function forHome(orgId: number, userId: number, mode: NameMode, now = new Date()) {
  const snap = snapshotOf(orgId)?.data ?? null;
  const cfg = configOf(orgId);
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz, now);
  const mine = cfg.userId === userId && !!snap && workday(today);
  const b = snap ? await build(orgId, snap, mode, now) : null;
  // What was written down when the question was asked carries the clients' names: shown the way this person chose.
  const shown = (a: Ask | null): Ask | null => (a ? { ...a, reach: a.reach.map((r) => ({ ...r, title: forScreen(orgId, mode, r.title) })) } : null);
  // A question to the person whose calendar it is: today's ask, unanswered.
  const ask = askOf(orgId, today);
  const toAnswer = b && ask && !ask.answer && b.watch?.userId === userId ? { day: today, by: ask.by, at: ask.at, name: b.gaps.length === 1 ? `Move ${longDay(b.gaps[0].day).split(",")[0]} Clients?` : "Move Clients?", sched: b.sched.filter((s) => s.rows.some((r) => r.gap)), offers: shown(ask)!.reach.map((r) => `${r.title.replace(/^Reach out to /, "")}: ${r.sub}`) } : null;
  // The cards with nothing in them don't show, except the calendar check, which is done every day.
  const pick = () => b!.cards.filter((c) => c.key === "calendar" || c.lines.length > 0).map((c) => ({ ...c, ask: shown(c.ask) }));
  const cards = mine && b ? pick() : [];
  // An owner or admin sees the same cards on their own Home, under the name of the person working them, to look at only (2026-12-21).
  // With LeadDash EHR read and nobody assigned, Home says so instead of staying empty.
  // A practice workspace where LeadDash EHR is not connected, or has not been read yet, says that too.
  let team: { name: string | null; cards: Card[]; state: "ok" | "unassigned" | "notConnected" | "notRead" } | null = null;
  if (!mine && workday(today) && (await managersOf(orgId)).includes(userId)) {
    const who = cfg.userId ? (await membersOf(orgId)).find((m) => m.userId === cfg.userId)?.name ?? null : null;
    if (b) team = { name: who, state: cfg.userId ? "ok" : "unassigned", cards: cfg.userId ? pick().map((c) => ({ ...c, canAsk: false, canComplete: false, manual: false, lines: c.lines.map((l) => ({ ...l, done: null, remove: false })) })) : [] };
    else if (await connection(orgId)) team = { name: who, state: "notRead", cards: [] };
    else if ((await db.getOrganizationById(orgId))?.orgType === "healthcare") team = { name: who, state: "notConnected", cards: [] };
  }
  return { cards, toAnswer, team, tz: new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortGeneric" }).formatToParts(now).find((x) => x.type === "timeZoneName")?.value ?? "" };
}

// ---------- Notes and comments on a task, the way a task in a project has them (2026-12-23) ----------

const noteKey = (card: CardKey) => `ehrday:note:${card}`;
const commentPrefix = (card: CardKey) => `ehrday:c:${card}:`;
/** A task's standing notes and its last 50 comments, oldest first. They stay with the task from day to day. */
function talkOf(orgId: number, card: CardKey): { notes: string; comments: CardComment[] } {
  const comments = db.work
    .settingsLike(orgId, commentPrefix(card))
    .map((r) => ({ id: r.key.slice(commentPrefix(card).length), ...parse<Omit<CardComment, "id">>(r.value, { byId: 0, by: "", text: "", at: "" }) }))
    .filter((c) => c.text)
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-50);
  return { notes: db.work.setting(orgId, noteKey(card)) ?? "", comments };
}
const isCard = (card: string): card is CardKey => (CARD_KEYS as readonly string[]).includes(card);

/** Edit a task: its notes and its due time. The person who works the tasks, and owners and admins. */
export async function saveCardNotes(orgId: number, userId: number, card: string, input: { notes: string; due?: string }) {
  const cfg = configOf(orgId);
  must(cfg.userId === userId || (await managersOf(orgId)).includes(userId), "These tasks belong to someone else.");
  must(isCard(card), "That task isn't here.");
  const notes = input.notes.trim().slice(0, 4000);
  db.work.setSetting(orgId, noteKey(card), notes || null);
  if (input.due && input.due !== cfg.times[card]) {
    if (!HM.test(input.due)) throw new TRPCError({ code: "BAD_REQUEST", message: "Times look like 9:00 AM." });
    db.work.setSetting(orgId, CFG, JSON.stringify({ ...cfg, times: { ...cfg.times, [card]: input.due } }));
  }
  return { ok: true };
}

/** Leave a comment on a task. Everyone else who works or manages these tasks hears there is one, without its words. */
export async function addCardComment(orgId: number, by: { id: number; name: string }, card: string, text: string, now = new Date()) {
  const cfg = configOf(orgId);
  const managers = await managersOf(orgId);
  must(cfg.userId === by.id || managers.includes(by.id), "These tasks belong to someone else.");
  must(isCard(card), "That task isn't here.");
  const body = text.trim().slice(0, 2000);
  must(body.length > 0, "Write the comment first.");
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`;
  db.work.setSetting(orgId, `${commentPrefix(card)}${id}`, JSON.stringify({ byId: by.id, by: by.name, text: body, at: now.toISOString() }));
  const others = Array.from(new Set([cfg.userId, ...managers].filter((u): u is number => !!u && u !== by.id)));
  // The notice names the task only: a comment can name a client, and a notice can leave the app.
  if (others.length) await notify(orgId, "task_assigned", { title: `${by.name} commented on ${CARD_NAMES[card]}`, body: "Open the task to read it.", url: "/projects" }, { only: others }).catch(() => null);
  return { id };
}

/** Delete a comment: its writer, or an owner or admin. */
export async function removeCardComment(orgId: number, userId: number, card: string, id: string) {
  must(isCard(card) && /^[0-9]+-[a-z0-9]+$/.test(id), "That comment isn't here.");
  const key = `${commentPrefix(card)}${id}`;
  const row = parse<{ byId?: number } | null>(db.work.setting(orgId, key), null);
  must(row, "That comment isn't here.");
  must(row.byId === userId || (await managersOf(orgId)).includes(userId), "Only its writer or an admin can delete a comment.");
  db.work.setSetting(orgId, key, null);
  return { ok: true };
}

function must(ok: unknown, message: string): asserts ok {
  if (!ok) throw new TRPCError({ code: "BAD_REQUEST", message });
}

/** "Followed Up" or "Handled" on a line. */
/**
 * Check Now and Send Reminder on a line (2026-12-23): the work is done in
 * LeadDash EHR as the person signed in here, and what came back stays on the
 * line for the day. The client is taken from the last read, never from what
 * the screen sent, and only the person the tasks are assigned to, or an owner
 * or admin, may press it.
 */
export async function doLine(orgId: number, user: { id: number; email: string; name: string }, manager: boolean, card: "benefits" | "paperwork", id: string, now = new Date()) {
  const cfg = configOf(orgId);
  if (cfg.userId !== user.id && !manager) throw new TRPCError({ code: "FORBIDDEN", message: "These tasks are assigned to someone else." });
  const ehr = await import("../ehr");
  const snap = ehr.snapshotOf(orgId)?.data;
  if (!snap) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "LeadDash EHR has not been read yet." });
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz, now);
  const by = { email: user.email, name: user.name };
  const at = timeIn(now.toISOString(), tz);
  let text: string;
  if (card === "benefits") {
    if (!(snap.desk?.sessions ?? []).some((s) => s.patientId === id)) throw new TRPCError({ code: "NOT_FOUND", message: "That client is not on the list anymore." });
    const r = (await ehr.deskAct(orgId, "check-benefits", { id }, by)) as { check?: { status?: string; copayCents?: number | null; deductibleRemainingCents?: number | null } };
    const c = r.check ?? {};
    const status = c.status === "active" ? "Coverage active" : c.status === "inactive" ? "Coverage not active" : "Could not confirm coverage";
    text = [status, typeof c.copayCents === "number" && `Copay ${money(c.copayCents)}`, typeof c.deductibleRemainingCents === "number" && `Deductible left ${money(c.deductibleRemainingCents)}`, `Checked ${at} by ${user.name}`].filter(Boolean).join(" · ");
  } else {
    const f = snap.paperwork.find((x) => x.id === id);
    const patientId = f ? clientOf(f.url) : "";
    if (!f || !patientId) throw new TRPCError({ code: "NOT_FOUND", message: "That form is not on the list anymore." });
    await ehr.deskAct(orgId, "remind-paperwork", { id: patientId, assignmentId: f.id }, by);
    text = `Reminder sent ${at} by ${user.name}`;
  }
  db.work.setSetting(orgId, `ehrday:did:${today}:${card}:${id}`, text);
  return { text };
}

export async function setLineAside(orgId: number, userId: number, card: CardKey, id: string, now = new Date(), forGood = false, undo = false) {
  const cfg = configOf(orgId);
  must(cfg.userId === userId || (await managersOf(orgId)).includes(userId), "These tasks belong to someone else.");
  must(card !== "calendar" && id.length > 0 && id.length <= 200, "That line can't be marked.");
  const today = todayYmd(await zoneOf(orgId), now);
  // Unchecking a line puts today's check back; a removed or handled line stays gone.
  if (undo) db.work.setSetting(orgId, `ehrday:x:${today}:${card}:${id}`, null);
  else db.work.markOnce(orgId, `ehrday:x:${card === "resched" || forGood ? "all" : today}:${card}:${id}`);
  return { ok: true };
}

/** Mark Complete on a card for today, or Reopen. The calendar check completes by asking, never here. */
export async function setCardDone(orgId: number, userId: number, card: CardKey, done: boolean, now = new Date()) {
  const cfg = configOf(orgId);
  must(cfg.userId === userId || (await managersOf(orgId)).includes(userId), "These tasks belong to someone else.");
  must(card !== "calendar", "Ask about the gaps to complete the calendar check.");
  const today = todayYmd(await zoneOf(orgId), now);
  db.work.setSetting(orgId, `ehrday:done:${today}:${card}`, done ? now.toISOString() : null);
  const snap = snapshotOf(orgId)?.data ?? null;
  if (snap) logDay(orgId, await build(orgId, snap, "hide", now), now);
  return { ok: true };
}

/** Ask the person whose calendar it is whether to move clients into the gaps. */
export async function askAboutGaps(orgId: number, by: { id: number; name: string }, now = new Date()) {
  const snap = snapshotOf(orgId)?.data ?? null;
  must(snap, "LeadDash EHR has not been read yet.");
  const b = await build(orgId, snap, "show", now);
  must(b.cfg.userId === by.id || (await managersOf(orgId)).includes(by.id), "These tasks belong to someone else.");
  must(b.watch, "Choose whose calendar to check on Team Responsibilities.");
  must(b.gaps.length, "There are no gaps to ask about.");
  must(!askOf(orgId, b.today), `${first(b.watch.name)} was already asked today.`);
  const ask: Ask = {
    at: now.toISOString(), by: by.name, answer: null, answeredAt: null,
    reach: b.gaps.map((g) => {
      const [who, open, was] = g.offer.split("|");
      const day = longDay(g.day).split(",")[0];
      return { id: `${g.day}:${g.nextId}`, title: `Reach out to ${who}`, sub: `Offer ${day} at ${open} instead of ${was}`, done: false };
    }),
  };
  db.work.setSetting(orgId, askKey(b.today), JSON.stringify(ask));
  // The notice never names a client.
  const days = Array.from(new Set(b.gaps.map((g) => longDay(g.day).split(",")[0]))).join(" and ");
  await notify(orgId, "task_assigned", { title: `${by.name} asks: move clients on ${days}?`, body: `${b.gaps.length === 1 ? "There is a gap" : `There are ${b.gaps.length} gaps`} of two hours or more on your calendar. Answer Move Them or Leave It.`, url: "/projects", tag: `ehrday-ask-${b.today}` }, { only: [b.watch.userId] }).catch(() => null);
  return { ok: true };
}

/** Move Them or Leave It, from the person whose calendar it is (or an owner or admin). */
export async function answerGaps(orgId: number, by: { id: number; name: string }, answer: "move" | "leave", now = new Date()) {
  const cfg = configOf(orgId);
  const tz = await zoneOf(orgId);
  const today = todayYmd(tz, now);
  const ask = askOf(orgId, today);
  must(ask, "There is no question to answer today.");
  const people = await membersOf(orgId);
  const watch = people.find((x) => x.userId === cfg.watchUserId) ?? people.find((x) => x.role === "owner") ?? null;
  must(watch?.userId === by.id || (await managersOf(orgId)).includes(by.id), "This question is for someone else.");
  must(!ask.answer, "This was already answered.");
  db.work.setSetting(orgId, askKey(today), JSON.stringify({ ...ask, answer, answeredAt: now.toISOString() }));
  if (cfg.userId) await notify(orgId, "task_assigned", { title: `${first(by.name)} answered: ${answer === "move" ? "Move Them" : "Leave It"}`, body: answer === "move" ? "Reach out to move the clients, then mark each one done." : "Nothing to move. The calendar check is complete.", url: "/projects", tag: `ehrday-answer-${today}` }, { only: [cfg.userId] }).catch(() => null);
  return { ok: true };
}

/** A reach-out marked done after Move Them. */
export async function reachDone(orgId: number, userId: number, id: string, now = new Date()) {
  const cfg = configOf(orgId);
  must(cfg.userId === userId || (await managersOf(orgId)).includes(userId), "These tasks belong to someone else.");
  const today = todayYmd(await zoneOf(orgId), now);
  const ask = askOf(orgId, today);
  must(ask?.answer === "move" && ask.reach.some((r) => r.id === id), "That isn't on today's list.");
  db.work.setSetting(orgId, askKey(today), JSON.stringify({ ...ask, reach: ask.reach.map((r) => (r.id === id ? { ...r, done: true } : r)) }));
  return { ok: true };
}

/** At each card's time, the person hears what is still open, once. Counts only: no client is named. */
export async function ehrDayTick(orgId: number, now = new Date()) {
  const cfg = configOf(orgId);
  if (!cfg.userId) return;
  const snap = snapshotOf(orgId)?.data ?? null;
  if (!snap) return;
  const b = await build(orgId, snap, "hide", now);
  await closeDays(orgId, b.today);
  if (!workday(b.today)) return;
  logDay(orgId, b, now);
  for (const c of b.cards) {
    if (!c.late || (c.key !== "calendar" && !c.count)) continue;
    if (!db.work.markOnce(orgId, `ehrday:due:${b.today}:${c.key}`)) continue;
    const body = c.key === "calendar" ? (c.ask ? `Waiting on ${c.watchName ?? "an answer"}.` : `${c.count} ${c.label}.`) : `${c.count} ${c.label}.`;
    await notify(orgId, "deadline", { title: `${c.name} is due now`, body, url: "/projects", tag: `ehrday-${c.key}` }, { only: [cfg.userId] }).catch(() => null);
  }
}

// ==========================================
// Status for the owners and admins: today, and each day that has passed (2026-12-21)
// ==========================================

/**
 * What each day came to, kept as it happens so the Dashboard can look back.
 * Task names, times and whether each was done: no client, no count of clients.
 */
type DayLog = { by: number | null; closed?: boolean; cards: Record<string, { name: string; due: string; doneAt: string | null; open: boolean; startedAt?: string | null }> };
const logKey = (day: string) => `ehrday:log:${day}`;
const logOf = (orgId: number, day: string) => parse<DayLog | null>(db.work.setting(orgId, logKey(day)), null);

function logDay(orgId: number, b: Awaited<ReturnType<typeof build>>, now: Date) {
  if (!b.cfg.userId || !workday(b.today)) return;
  const before = db.work.setting(orgId, logKey(b.today));
  const log = parse<DayLog>(before, { by: b.cfg.userId, cards: {} });
  log.by = b.cfg.userId;
  const seen = new Set<string>();
  for (const c of b.cards) {
    seen.add(c.key);
    const e = log.cards[c.key] ?? { name: c.name, due: c.due, doneAt: null, open: false };
    e.name = c.name;
    e.due = c.due;
    if (!c.done) {
      e.open = true;
      e.doneAt = null;
    } else if (!e.doneAt) {
      const marked = db.work.setting(orgId, `ehrday:done:${b.today}:${c.key}`);
      e.doneAt = marked && marked.includes("T") ? marked : now.toISOString();
    }
    log.cards[c.key] = e;
  }
  // A task turned off during the day is no longer part of it.
  for (const k of Object.keys(log.cards)) if (!seen.has(k)) delete log.cards[k];
  const after = JSON.stringify(log);
  if (after !== before) db.work.setSetting(orgId, logKey(b.today), after);
}

/** A day that has ended is closed once; the owners and admins hear what was left open, when they asked to. */
async function closeDays(orgId: number, today: string) {
  for (const row of db.work.settingsLike(orgId, "ehrday:log:")) {
    const day = row.key.slice("ehrday:log:".length);
    if (day >= today) continue;
    const log = parse<DayLog | null>(row.value, null);
    if (!log || log.closed) continue;
    db.work.setSetting(orgId, row.key, JSON.stringify({ ...log, closed: true }));
    const missed = Object.values(log.cards).filter((c) => !c.doneAt);
    if (!missed.length || configOf(orgId).tell !== "missed" || day < addDaysYmd(today, -4)) continue;
    const who = log.by ? (await db.getUserById(log.by))?.name?.trim().split(/\s+/)[0] || "The person assigned" : "The person assigned";
    const to = (await managersOf(orgId)).filter((id) => id !== log.by);
    if (to.length)
      await notify(orgId, "deadline", { title: `Missed: ${missed.length} LeadDash EHR ${missed.length === 1 ? "task" : "tasks"}`, body: `${who} didn't complete ${missed.map((c) => c.name).join(", ")} on ${fmtYmd(day)}.`, url: "/projects?page=team", tag: `ehrday-missed-${day}` }, { only: to }).catch(() => null);
  }
}

export type TaskStatus = { state: "done" | "late" | "open" | "off"; text: string; detail: string };

/** Today's LeadDash EHR tasks as the owners and admins see them: done, past due or still to come. Counts only, never a client. */
export async function statusFor(orgId: number, now = new Date()) {
  const cfg = configOf(orgId);
  const snap = snapshotOf(orgId)?.data ?? null;
  const rows: Record<string, TaskStatus> = {};
  const none = { assigned: false, userId: cfg.userId, done: 0, total: 0, late: 0, rows, tasks: [] as ({ name: string; due: string; ehr?: CardKey; startedAt?: string | null; completedAt?: string | null } & TaskStatus)[] };
  if (!cfg.userId || !snap) return none;
  const b = await build(orgId, snap, "hide", now);
  const friday = weekdayOf(b.today) === 5;
  const log = logOf(orgId, b.today);
  const notDue: TaskStatus = { state: "off", text: "Not due today", detail: "" };
  const tasks: typeof none.tasks = [];
  let done = 0;
  let total = 0;
  let late = 0;
  for (const key of [...CARD_KEYS, "weekend" as const]) {
    const cardKey: CardKey = key === "weekend" ? "calendar" : key;
    const name = key === "weekend" ? "Check the Weekend Calendar" : CARD_NAMES[key];
    const dueText = key === "unpaid" ? "Mondays" : key === "weekend" ? "Fridays" : clock(cfg.times[key]);
    let st: TaskStatus = notDue;
    const c = workday(b.today) && (key === "weekend" ? friday : key === "calendar" ? !friday : true) ? b.cards.find((x) => x.key === cardKey) : undefined;
    if (cfg.off.includes(cardKey)) st = { state: "off", text: "Off", detail: "" };
    else if (c) {
      total++;
      const waiting = cardKey === "calendar" ? (c.ask && !c.ask.answer ? `Waiting on ${c.watchName ?? "an answer"}` : c.count ? `${c.count} ${c.label}` : "No gaps") : c.count ? `${c.count} ${c.label}` : "Nothing waiting";
      if (c.done) {
        done++;
        const e = log?.cards[cardKey];
        st = { state: "done", text: e?.doneAt && (e.open || c.manual) ? `Done ${timeIn(e.doneAt, b.tz)}` : "Done", detail: c.manual && c.count ? `Marked complete, ${c.count} ${c.label}` : cardKey === "calendar" && c.ask?.answer ? "Answered" : waiting };
      } else if (c.late) {
        late++;
        st = { state: "late", text: "Past due", detail: waiting };
      } else st = { state: "open", text: `Due ${c.dueText}`, detail: waiting };
    }
    rows[key] = st;
    // `ehr` lets the Dashboard open the task in place and list what is waiting (itemsFor).
    if (st.text !== "Off") tasks.push({ name, due: c ? c.dueText : dueText, ...st, ...(c && (c.lines.length || c.sched) ? { ehr: cardKey } : {}), startedAt: c?.startedAt ?? null, completedAt: c?.done && (log?.cards[cardKey]?.open || c.manual || (cardKey === "calendar" && c.ask)) ? log?.cards[cardKey]?.doneAt ?? null : null });
  }
  return { assigned: true, userId: cfg.userId, done, total, late, rows, tasks };
}

/** Each closed or current day in a span: how many tasks there were, how many were done, and how many on time. */
export function daysFor(orgId: number, from: string, to: string, tz: string) {
  const out: { day: string; by: number | null; due: number; done: number; onTime: number; closed: boolean }[] = [];
  for (const row of db.work.settingsLike(orgId, "ehrday:log:")) {
    const day = row.key.slice("ehrday:log:".length);
    if (day < from || day > to) continue;
    const log = parse<DayLog | null>(row.value, null);
    if (!log) continue;
    const cards = Object.values(log.cards);
    const hmOf = (iso: string) => {
      const p = partsIn(new Date(iso), tz);
      return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
    };
    out.push({ day, by: log.by, due: cards.length, done: cards.filter((c) => c.doneAt).length, onTime: cards.filter((c) => c.doneAt && (!c.open || hmOf(c.doneAt) <= c.due)).length, closed: !!log.closed });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** Team Responsibilities: the setup for every workspace this person runs that has LeadDash EHR connected. */
export async function setupFor(userId: number, only?: number) {
  const out = [];
  for (const o of await (await import("./pjResp")).managed(userId, only)) {
    // Every practice workspace gets the section, connected or not, so it can be found and set up ahead (2026-12-21).
    const connected = !!(await connection(o.id));
    if (!connected && (await db.getOrganizationById(o.id))?.orgType !== "healthcare") continue;
    out.push({ orgId: o.id, orgName: o.name, ...(await settings(o.id)), connected });
  }
  return out;
}

/** What is waiting under each LeadDash EHR task today, for the owners and admins on the Dashboard: the same lines the person working them sees. Names follow the viewer's own Show, Initial or Hide choice. */
export async function itemsFor(orgId: number, mode: NameMode, now = new Date()) {
  const snap = snapshotOf(orgId)?.data ?? null;
  if (!snap) return [];
  const b = await build(orgId, snap, mode, now);
  return b.cards.map((c) => ({ key: c.key, lines: c.lines.map((l) => ({ id: l.id, title: l.title, sub: l.sub, alert: l.alert, url: l.url, open: l.open, group: l.group })), sched: c.sched, note: c.key === "calendar" ? c.note : null }));
}

/** The first time the person opens a card today is when it was started. */
export async function startCard(orgId: number, userId: number, card: CardKey, now = new Date()) {
  const cfg = configOf(orgId);
  if (cfg.userId !== userId) return { ok: true };
  const key = `ehrday:start:${todayYmd(await zoneOf(orgId), now)}:${card}`;
  if (!db.work.setting(orgId, key)) db.work.setSetting(orgId, key, now.toISOString());
  return { ok: true };
}
