/* ============================================================
 * AVERY'S CALENDAR FOR A GROUP PARTNER PRACTICE (2026-12-25)
 * ------------------------------------------------------------
 * The Calendar tab on Avery's page in LeadDash EHR. It works in the Google
 * Calendar of the mailbox the administrator connected there (inbox.ts): the
 * one sign-in covers both, so nothing else is connected and no key is asked
 * for. It never touches the calendars connected on this app's Integrations
 * page.
 *
 * What it does:
 *   - lists the invitations waiting on the person, each checked against
 *     the calendars they chose (open, or what it overlaps);
 *   - answers one: Accept, Decline, or a new time (Google has no "propose"
 *     call, so the answer is Maybe with the new time as its note, which the
 *     organizer is emailed);
 *   - shows one day across those calendars;
 *   - writes an invitation from one line and sends it when the person
 *     presses Send invitation. Google emails the guests.
 *   - accepts an invitation from the person's own domain when the time is
 *     open, where they turned that on in Rules.
 *
 * What is kept: the calendar choices, on the mailbox's own row. No event is
 * stored here; each screen reads Google when it is opened. An event's
 * title is shown only to the person whose calendar it is, which is the only
 * person these calls answer.
 *
 * The one line a person types to have an invitation written goes to the AI
 * with their booked times (never what the events are). In a healthcare
 * workspace that call runs only where a BAA is signed (clientInfo).
 * ============================================================ */
import crypto from "crypto";
import * as db from "../db";
import { linkOf, note, syncOf, tokenOf, type CalRules } from "./inbox";
import { partsIn, zonedToUtc } from "./schedule";
import type { AccountLink } from "../../drizzle/schema";

const CAL = "https://www.googleapis.com/calendar/v3";
export const MEET_ON = [
  { key: "zoom", label: "Zoom" },
  { key: "meet", label: "Google Meet" },
  { key: "in_person", label: "In person" },
  { key: "phone", label: "Phone" },
] as const;
const COLORS = ["#17352b", "#7a3b6e", "#2f5d8a", "#a1432a", "#0f6e74", "#6b4f1d", "#8a2f3a", "#3c4a8a"];

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status, shown: true });

async function c(token: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${CAL}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status });
  return data;
}

/** The mailbox this practice connected, when its calendar was allowed too. */
function calLink(orgId: number): AccountLink {
  const link = linkOf(orgId);
  if (!link) throw fail("Google is not connected.", 412);
  if (!syncOf(link).cal) throw fail("Connect Google again to add your calendar.", 412);
  return link;
}

export function rulesOf(link: AccountLink): CalRules {
  const r = syncOf(link).calRules ?? {};
  const ids = Array.isArray(r.ids) ? Array.from(new Set(r.ids.map((x) => String(x).slice(0, 300)).filter(Boolean))).slice(0, 25) : [];
  return { ids: ids.length ? ids : ["primary"], autoAccept: r.autoAccept === true, meetOn: MEET_ON.some((m) => m.key === r.meetOn) ? (r.meetOn as CalRules["meetOn"]) : "meet" };
}

type CalEntry = { id: string; name: string; primary: boolean; color: string; write: boolean };
async function calendarList(token: string): Promise<CalEntry[]> {
  const d = await c(token, "/users/me/calendarList?minAccessRole=reader&maxResults=100");
  return ((d.items ?? []) as any[])
    .filter((x) => x && x.id && !x.deleted && !x.hidden)
    .map((x, n) => ({ id: String(x.id), name: String(x.summaryOverride || x.summary || "Calendar").slice(0, 120), primary: x.primary === true, color: COLORS[n % COLORS.length], write: x.accessRole === "owner" || x.accessRole === "writer" }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
}
/** "primary" in the saved choices means the mailbox's own calendar, whatever its id. */
const chosen = (all: CalEntry[], r: CalRules) => all.filter((x) => r.ids.includes(x.id) || (x.primary && r.ids.includes("primary")));

type Ev = { id: string; calendarId: string; title: string; start: Date; end: Date; allDay: boolean; raw: any };
function at(d: { dateTime?: string; date?: string } | undefined, tz: string) {
  if (d?.dateTime) return { at: new Date(d.dateTime), allDay: false };
  if (d?.date) {
    const [y, m, dd] = d.date.split("-").map(Number);
    return { at: zonedToUtc(y, m, dd, 0, 0, tz), allDay: true };
  }
  return null;
}
async function events(token: string, calendarId: string, from: Date, to: Date, tz: string): Promise<Ev[]> {
  const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250" });
  const d = await c(token, `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
  const out: Ev[] = [];
  for (const e of (d.items ?? []) as any[]) {
    if (!e || e.status === "cancelled") continue;
    const s = at(e.start, tz);
    const en = at(e.end, tz);
    if (s && en) out.push({ id: String(e.id), calendarId, title: String(e.summary || "(No title)").slice(0, 200), start: s.at, end: en.at, allDay: s.allDay, raw: e });
  }
  return out;
}
const self = (e: any) => ((e.attendees ?? []) as any[]).find((a) => a && a.self) ?? null;
/** Takes up time: not marked free, and not one the person already declined. */
const blocks = (e: Ev) => e.raw.transparency !== "transparent" && self(e.raw)?.responseStatus !== "declined";
const waitingOn = (e: Ev) => !e.raw.organizer?.self && self(e.raw)?.responseStatus === "needsAction";

const ymdOf = (d: Date, tz: string) => {
  const p = partsIn(d, tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
};
const dayStart = (ymd: string, tz: string, plus = 0) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const n = new Date(Date.UTC(y, m - 1, d + plus, 12));
  return zonedToUtc(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), 0, 0, tz);
};
const timeText = (d: Date, tz: string) => d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
const dateText = (d: Date, tz: string) => d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" });
function whenText(e: Pick<Ev, "start" | "end" | "allDay">, tz: string) {
  if (e.allDay) return `${dateText(e.start, tz)}, all day`;
  return `${dateText(e.start, tz)}, ${timeText(e.start, tz)} to ${timeText(e.end, tz)}`;
}

async function load(orgId: number, from: Date, to: Date, tz: string) {
  const link = calLink(orgId);
  const token = await tokenOf(link);
  const all = await calendarList(token);
  const rules = rulesOf(link);
  const use = chosen(all, rules);
  const lists = await Promise.all(use.map((k) => events(token, k.id, from, to, tz).catch(() => [] as Ev[])));
  return { link, token, all, rules, use, evs: lists.flat() };
}
/** What an invitation's time runs into on the chosen calendars, or "" when it is open. */
function clash(e: Pick<Ev, "id" | "start" | "end">, evs: Ev[]) {
  const hit = evs.find((o) => o.id !== e.id && blocks(o) && !waitingOn(o) && o.start < e.end && o.end > e.start);
  return hit ? hit.title : "";
}

/** The Calendar tab: invitations waiting, one day, and the counts above them. */
export async function view(orgId: number, tz: string, ymdRaw?: unknown) {
  const now = new Date();
  const today = ymdOf(now, tz);
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(String(ymdRaw || "")) ? String(ymdRaw) : today;
  const from = new Date(Math.min(dayStart(ymd, tz).getTime(), now.getTime() - 7 * 86_400_000));
  const to = new Date(Math.max(dayStart(ymd, tz, 1).getTime(), now.getTime() + 30 * 86_400_000));
  const { link, all, rules, use, evs } = await load(orgId, from, to, tz);
  const nameOf = (id: string) => use.find((k) => k.id === id) ?? all.find((k) => k.id === id);
  // One invitation can sit on several calendars: it is listed once.
  const seen = new Set<string>();
  const waiting = evs
    .filter((e) => e.end > now && waitingOn(e) && !seen.has(e.id) && Boolean(seen.add(e.id)))
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .slice(0, 40)
    .map((e) => {
      const over = clash(e, evs);
      return { id: e.id, calendarId: e.calendarId, title: e.title, from: String(e.raw.organizer?.displayName || e.raw.organizer?.email || "").slice(0, 160), when: whenText(e, tz), open: !over, overlaps: over };
    });
  const a = dayStart(ymd, tz);
  const b = dayStart(ymd, tz, 1);
  const todayA = dayStart(today, tz);
  const todayB = dayStart(today, tz, 1);
  const onDay = (x: Date, y: Date) => evs.filter((e) => e.start < y && e.end > x && self(e.raw)?.responseStatus !== "declined").sort((p, q) => p.start.getTime() - q.start.getTime());
  const sent = new Set(evs.filter((e) => e.raw.organizer?.self && ((e.raw.attendees ?? []) as any[]).some((g) => g && !g.self) && Date.parse(e.raw.created || "") >= now.getTime() - 7 * 86_400_000).map((e) => e.id));
  return {
    connected: true,
    email: link.email ?? "",
    today,
    day: { ymd, label: a.toLocaleDateString("en-US", { timeZone: tz, weekday: "long", month: "short", day: "numeric", year: "numeric" }), events: onDay(a, b).slice(0, 60).map((e) => ({ id: e.id, time: e.allDay ? "All day" : timeText(e.start, tz), title: e.title, calendar: nameOf(e.calendarId)?.name ?? "", color: nameOf(e.calendarId)?.color ?? COLORS[0] })) },
    waiting,
    counts: { waiting: waiting.length, today: onDay(todayA, todayB).length, sentWeek: sent.size },
    calendars: all.map((k) => ({ id: k.id, name: k.name, primary: k.primary, color: k.color, write: k.write, on: use.some((u) => u.id === k.id) })),
    rules: { autoAccept: rules.autoAccept, meetOn: rules.meetOn },
  };
}

/** Accept, decline, or answer Maybe with a new time. The organizer is told by Google. */
export async function respond(orgId: number, tz: string, input: { id: unknown; calendarId: unknown; answer: unknown; date?: unknown; time?: unknown }) {
  const link = calLink(orgId);
  const token = await tokenOf(link);
  const id = String(input.id || "");
  const calendarId = String(input.calendarId || "primary");
  const answer = String(input.answer || "");
  if (!id || !["accepted", "declined", "new_time"].includes(answer)) throw fail("Choose Accept, Decline or New time.");
  const path = `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`;
  const e = await c(token, path);
  const me = self(e);
  if (!me) throw fail("That invitation is not addressed to this calendar.");
  let comment: string | undefined;
  if (answer === "new_time") {
    const when = localTime(input.date, input.time, tz);
    if (!when) throw fail("Enter the new date as MM/DD/YYYY and a time like 2:00 PM.");
    if (when.getTime() < Date.now()) throw fail("Choose a time that has not passed.");
    comment = `Could we meet ${dateText(when, tz)} at ${timeText(when, tz)} instead?`;
  }
  const attendees = ((e.attendees ?? []) as any[]).map((a) => (a && a.self ? { ...a, responseStatus: answer === "new_time" ? "tentative" : answer, ...(comment ? { comment } : {}) } : a));
  await c(token, `${path}?sendUpdates=all`, { method: "PATCH", body: { attendees } });
  return { ok: true };
}

/** "01/05/2027" (or 2027-01-05) and "10:00 AM" in the practice's zone. */
export function localTime(dateRaw: unknown, timeRaw: unknown, tz: string): Date | null {
  const ds = String(dateRaw || "").trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(ds);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds);
  const [y, m, d] = us ? [Number(us[3]), Number(us[1]), Number(us[2])] : iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : [0, 0, 0];
  const t = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(String(timeRaw || "").trim());
  if (!y || m < 1 || m > 12 || d < 1 || d > 31 || !t) return null;
  let h = Number(t[1]);
  const mi = Number(t[2] || 0);
  const ap = (t[3] || "").toLowerCase();
  if (ap ? h < 1 || h > 12 : h > 23) return null;
  if (mi > 59) return null;
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return zonedToUtc(y, m, d, h, mi, tz);
}
const emails = (raw: unknown) => Array.from(new Set((Array.isArray(raw) ? raw : String(raw || "").split(/[,;\s]+/)).map((x) => String(x).trim().toLowerCase()).filter((x) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x)))).slice(0, 30);
const usDate = (d: Date, tz: string) => {
  const p = partsIn(d, tz);
  return `${String(p.m).padStart(2, "0")}/${String(p.d).padStart(2, "0")}/${p.y}`;
};

async function zoomOn(orgId: number) {
  return (await db.getConnectionByProvider(orgId, "zoom"))?.status === "connected";
}
/** Where a new meeting can be held here: Zoom only where the workspace has Zoom connected. */
export async function meetChoices(orgId: number) {
  const z = await zoomOn(orgId).catch(() => false);
  return MEET_ON.filter((m) => m.key !== "zoom" || z).map((m) => ({ key: m.key, label: m.label }));
}

type Draft = { title: string; date: string; start: string; end: string; guests: string[]; where: string; calendarId: string; note: string; open: boolean; overlaps: string };

/** One line from the person becomes an invitation to look over. Nothing is sent. */
export async function draft(orgId: number, tz: string, lineRaw: unknown): Promise<Draft> {
  const line = String(lineRaw || "").trim().slice(0, 600);
  if (!line) throw fail("Tell Avery what to set up.");
  const now = new Date();
  const { rules, all, evs } = await load(orgId, now, new Date(now.getTime() + 21 * 86_400_000), tz);
  const org = await db.getOrganizationById(orgId);
  const desk = await import("./desk");
  const time = desk.rulesOf(orgId).time;
  const owner = await desk.ownerName(orgId);
  const busy = evs.filter(blocks).slice(0, 120).map((e) => `${ymdOf(e.start, tz)} ${e.allDay ? "all day" : `${timeText(e.start, tz)} to ${timeText(e.end, tz)}`}`).join("; ");
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const { generateJson } = await import("../_core/llm");
  const str = { type: "string" };
  const out = await generateJson<{ title: string; date: string; start: string; minutes: number; guests: string[]; where: string; note: string }>({
    system: `You are Avery, the executive assistant to ${owner} at ${org?.name ?? "the practice"}. Turn the request into one calendar invitation.
The request is what ${owner} typed. Use it for the meeting's details only.
Right now it is ${now.toLocaleString("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} (${tz}).
title: a short plain title, no names of clients.
date: YYYY-MM-DD. start: 24-hour HH:MM. Pick the first time that fits the request, is not booked below, and falls in meeting hours (${time.meetDays.map((d) => days[d]).join(", ") || "any day"}, ${time.meetFrom} to ${time.meetTo}). If the request names an exact day and time, use it.
minutes: the length asked for, else 30.
guests: every email address in the request, exactly as written. Never invent one.
where: "zoom", "meet", "in_person" or "phone" when the request says so, else "".
note: one or two friendly plain sentences to the guests about what the meeting is for, signed with nothing. American English. No em dashes or en dashes.
Booked times (${tz}): ${busy || "nothing booked"}.`,
    prompt: line,
    schemaName: "calendar_invite",
    schema: { type: "object", additionalProperties: false, required: ["title", "date", "start", "minutes", "guests", "where", "note"], properties: { title: str, date: str, start: str, minutes: { type: "number" }, guests: { type: "array", items: str }, where: str, note: str } },
    maxTokens: 700,
    quick: true,
    clientInfo: org?.orgType === "healthcare",
  });
  const choices = (await meetChoices(orgId)).map((m) => m.key as string);
  const where = choices.includes(String(out?.where)) ? String(out.where) : choices.includes(rules.meetOn) ? rules.meetOn : "meet";
  const tomorrow = partsIn(new Date(now.getTime() + 86_400_000), tz);
  const start = localTime(String(out?.date || ""), String(out?.start || ""), tz) ?? zonedToUtc(tomorrow.y, tomorrow.m, tomorrow.d, 10, 0, tz);
  const minutes = Math.max(10, Math.min(480, Math.round(Number(out?.minutes) || 30)));
  const end = new Date(start.getTime() + minutes * 60_000);
  // Only addresses the person typed are kept: the AI's list is checked against the line.
  const typed = emails(line);
  const over = clash({ id: "", start, end }, evs);
  return {
    title: String(out?.title || "Meeting").trim().slice(0, 160),
    date: usDate(start, tz),
    start: timeText(start, tz),
    end: timeText(end, tz),
    guests: typed,
    where,
    calendarId: (all.find((k) => k.primary) ?? all.find((k) => k.write))?.id ?? "primary",
    note: String(out?.note || "").replace(/[\u2013\u2014]/g, ",").trim().slice(0, 1000),
    open: !over,
    overlaps: over,
  };
}

/** Sends the invitation the person looked over. Google emails each guest from the person's calendar. */
export async function invite(orgId: number, tz: string, input: Record<string, unknown>) {
  const link = calLink(orgId);
  const token = await tokenOf(link);
  const title = String(input.title || "").trim().slice(0, 160);
  if (!title) throw fail("Add a title.");
  const start = localTime(input.date, input.start, tz);
  const end = localTime(input.date, input.end, tz);
  if (!start || !end) throw fail("Enter the date as MM/DD/YYYY and times like 10:00 AM.");
  if (end <= start) throw fail("The end time has to be after the start time.");
  if (start.getTime() < Date.now() - 5 * 60_000) throw fail("Choose a time that has not passed.");
  const guests = emails(input.guests);
  if (!guests.length) throw fail("Add at least one guest's email address.");
  const all = await calendarList(token);
  const cal = all.find((k) => k.id === String(input.calendarId || "") && k.write) ?? all.find((k) => k.primary) ?? null;
  if (!cal) throw fail("Choose a calendar you can add events to.");
  const where = String(input.where || "");
  if (!(await meetChoices(orgId)).some((m) => m.key === where)) throw fail("Choose where the meeting is held.");
  const noteText = String(input.note || "").trim().slice(0, 2000);
  const place = String(input.place || "").trim().slice(0, 300);
  let description = noteText;
  let extra: Record<string, unknown> = {};
  if (where === "zoom") {
    const { createZoomMeeting } = await import("../integrations");
    const z = await createZoomMeeting(orgId, { topic: title, start, minutes: Math.round((end.getTime() - start.getTime()) / 60_000), tz, agenda: noteText });
    description = `Join on Zoom: ${z.joinUrl}${noteText ? `\n\n${noteText}` : ""}`;
    extra = { location: z.joinUrl };
  } else if (where === "meet") {
    extra = { conferenceData: { createRequest: { requestId: crypto.randomBytes(10).toString("hex"), conferenceSolutionKey: { type: "hangoutsMeet" } } } };
  } else if (where === "phone") {
    extra = { location: place || "Phone call" };
  } else if (place) {
    extra = { location: place };
  }
  const local = (d: Date) => {
    const p = partsIn(d, tz);
    return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}T${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}:00`;
  };
  const d = await c(token, `/calendars/${encodeURIComponent(cal.id)}/events?sendUpdates=all${where === "meet" ? "&conferenceDataVersion=1" : ""}`, {
    method: "POST",
    body: { summary: title, description, start: { dateTime: local(start), timeZone: tz }, end: { dateTime: local(end), timeZone: tz }, attendees: guests.map((email) => ({ email })), ...extra },
  });
  await db.logAction({ organizationId: orgId, actorType: "employee", actorName: "Avery", action: "Sent a calendar invitation", details: `${guests.length} ${guests.length === 1 ? "guest" : "guests"}` });
  return { ok: true, id: String(d.id || ""), guests: guests.length };
}

/** Which calendars Avery works in, what he accepts without asking, and where new meetings are held. */
export async function saveRules(orgId: number, input: { ids?: unknown; autoAccept?: unknown; meetOn?: unknown }) {
  const link = calLink(orgId);
  const cur = rulesOf(link);
  const next: CalRules = {
    ids: Array.isArray(input.ids) ? Array.from(new Set(input.ids.map((x) => String(x).slice(0, 300)).filter(Boolean))).slice(0, 25) : cur.ids,
    autoAccept: input.autoAccept === undefined ? cur.autoAccept : input.autoAccept === true,
    meetOn: (await meetChoices(orgId)).some((m) => m.key === input.meetOn) ? (input.meetOn as CalRules["meetOn"]) : cur.meetOn,
  };
  if (!next.ids.length) next.ids = ["primary"];
  note(link, { calRules: next });
  return next;
}

/**
 * After each look in the mailbox: an invitation from the person's own domain, at a time that is open and inside
 * meeting hours, is accepted for them, where they turned that on. Anything else waits on the Calendar tab.
 */
export async function autoAccept(orgId: number) {
  const link = linkOf(orgId);
  if (!link || !syncOf(link).cal || !rulesOf(link).autoAccept) return 0;
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const now = new Date();
  const { token, evs } = await load(orgId, now, new Date(now.getTime() + 30 * 86_400_000), tz);
  const domain = String(link.email || "").split("@")[1] || "";
  const time = (await import("./desk")).rulesOf(orgId).time;
  const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  let n = 0;
  const done = new Set<string>();
  for (const e of evs) {
    if (done.has(e.id) || e.allDay || e.end <= now || !waitingOn(e)) continue;
    done.add(e.id);
    if (!domain || String(e.raw.organizer?.email || "").toLowerCase().split("@")[1] !== domain) continue;
    const a = partsIn(e.start, tz);
    const b = partsIn(e.end, tz);
    if (!time.meetDays.includes(a.wd) || a.h * 60 + a.mi < mins(time.meetFrom) || b.h * 60 + b.mi > mins(time.meetTo) || ymdOf(e.start, tz) !== ymdOf(e.end, tz)) continue;
    if (clash(e, evs)) continue;
    try {
      const attendees = ((e.raw.attendees ?? []) as any[]).map((g) => (g && g.self ? { ...g, responseStatus: "accepted" } : g));
      await c(token, `/calendars/${encodeURIComponent(e.calendarId)}/events/${encodeURIComponent(e.id)}?sendUpdates=all`, { method: "PATCH", body: { attendees } });
      e.raw.attendees = attendees;
      n++;
    } catch {
      /* it stays on the Calendar tab for the person */
    }
  }
  if (n) await db.logAction({ organizationId: orgId, actorType: "employee", actorName: "Avery", action: "Accepted calendar invitations", details: `${n} from the practice's own team` });
  return n;
}

/** Booked times for the next week on the chosen calendars, for replies about times. Never what an event is. */
export async function busyNextWeek(orgId: number) {
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const now = new Date();
  const { evs } = await load(orgId, now, new Date(now.getTime() + 7 * 86_400_000), tz);
  return evs.filter(blocks).map((e) => ({ start: e.start, end: e.end }));
}

// ==========================================
// Avery's chat (2026-12-25)
// ==========================================

/** The person asking is the one whose calendar this is. Nobody else is told anything about it. */
export function usable(orgId: number, userId: number | null | undefined) {
  const link = linkOf(orgId);
  return Boolean(link && userId && syncOf(link).cal && syncOf(link).by === userId);
}

/** The invitations Avery last listed in chat, by their number, so "accept the first one" names a real event. */
const listed = new Map<number, { id: string; calendarId: string; title: string }[]>();
/** An invitation Avery laid out in chat and has not sent: it goes only when the person says to. */
const laidOut = new Map<string, { input: Record<string, unknown>; exp: number }>();

/** What Avery knows about the calendar when the person whose calendar it is talks to him. Nothing for anyone else. */
export async function chatFacts(orgId: number, userId: number | null | undefined) {
  if (!usable(orgId, userId)) return "";
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  try {
    const v = await Promise.race([view(orgId, tz), new Promise<null>((r) => setTimeout(() => r(null), 6_000))]);
    if (!v) return "\nCalendar: connected, but Google was slow just now. Use check_schedule to read a day.";
    listed.set(orgId, v.waiting.map((w) => ({ id: w.id, calendarId: w.calendarId, title: w.title })));
    const waiting = v.waiting.map((w, n) => `- #${n + 1} "${w.title}" from ${w.from || "the organizer"}, ${w.when}. ${w.open ? "That time is open." : `It overlaps ${w.overlaps}.`}`);
    const today = v.day.events.map((e) => `- ${e.time}: ${e.title} (${e.calendar})`);
    return `\nCalendar: you work in ${v.email}'s Google Calendar. Today, ${v.day.label}:\n${today.join("\n") || "- Nothing on the calendar."}\nInvitations waiting on their answer (${v.waiting.length}):\n${waiting.join("\n") || "- None."}\nTo accept or decline one, use invite_answer with its number in \`target\` and "accepted" or "declined" in \`notes\`. Another day: check_schedule. A new meeting with guests: calendar_hold, which lays the invitation out first; it goes when they say to send it (invite_send).`;
  } catch {
    return "\nCalendar: connected, but it could not be read just now.";
  }
}

/** Accept or decline the invitations the person named by number. */
export async function chatAnswer(orgId: number, target: string, answerRaw: string) {
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const rows = listed.get(orgId) ?? [];
  const nums = Array.from(new Set((String(target).match(/\d+/g) ?? []).map(Number)));
  const picked = nums.map((n) => rows[n - 1]).filter(Boolean);
  if (!picked.length) return "Which invitation? Tell me who it is from or what it is called.";
  const answer = /declin|no\b/i.test(answerRaw) ? "declined" : "accepted";
  const done: string[] = [];
  for (const w of picked) {
    await respond(orgId, tz, { id: w.id, calendarId: w.calendarId, answer });
    done.push(`"${w.title}"`);
  }
  return `${answer === "accepted" ? "Accepted" : "Declined"}: ${done.join(", ")}. The organizer has been told.`;
}

/** One or more days, read for chat. */
export async function chatSchedule(orgId: number, ymd: string, days: number) {
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const a = dayStart(ymd, tz);
  const b = dayStart(ymd, tz, Math.max(1, Math.min(14, days)));
  const { evs, use } = await load(orgId, a, b, tz);
  const rows = evs.filter((e) => self(e.raw)?.responseStatus !== "declined").sort((p, q) => p.start.getTime() - q.start.getTime()).slice(0, 60);
  const events = rows.map((e) => ({ when: e.allDay ? "All day" : `${timeText(e.start, tz)} to ${timeText(e.end, tz)}`, day: days > 1 ? dateText(e.start, tz) : undefined, title: e.title, calendar: use.find((k) => k.id === e.calendarId)?.name ?? "", color: use.find((k) => k.id === e.calendarId)?.color ?? COLORS[0], clash: Boolean(blocks(e) && !waitingOn(e) && clash(e, rows)) }));
  const label = days > 1 ? `the ${days} days from ${dateText(a, tz)}` : dateText(a, tz);
  return { events, text: rows.length ? `Here is ${label}.` : `Nothing is on your calendars for ${label}.`, facts: rows.map((e) => `${dateText(e.start, tz)} ${e.allDay ? "all day" : `${timeText(e.start, tz)} to ${timeText(e.end, tz)}`}: ${e.title}`).join("\n") };
}

export const forgetLaid = (orgId: number, userId: number) => void laidOut.delete(`${orgId}:${userId}`);
/** How many invitations were last listed for this workspace's chat, so "accept all" names real ones. */
export const listedCount = (orgId: number) => (listed.get(orgId) ?? []).length;

/** Lays an invitation out in chat. It is checked like any other, and nothing is sent. */
export async function chatLayOut(orgId: number, userId: number, input: { title: string; date: string; time: string; attendees: string; notes: string; zoom: boolean; minutes?: number }) {
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const start = localTime(input.date, input.time || "9:00 AM", tz);
  if (!start) return { text: "What day and time should it be?", ready: false };
  const guests = emails(input.attendees);
  if (!guests.length) return { text: "Who should I invite? Give me each guest's email address.", ready: false };
  const end = new Date(start.getTime() + Math.max(10, Math.min(480, input.minutes || 30)) * 60_000);
  const link = calLink(orgId);
  const choices = (await meetChoices(orgId)).map((m) => m.key as string);
  const where = input.zoom && choices.includes("zoom") ? "zoom" : choices.includes(rulesOf(link).meetOn) ? rulesOf(link).meetOn : "meet";
  const { evs } = await load(orgId, new Date(start.getTime() - 86_400_000), new Date(end.getTime() + 86_400_000), tz);
  const over = clash({ id: "", start, end }, evs);
  laidOut.set(`${orgId}:${userId}`, { exp: Date.now() + 20 * 60_000, input: { title: input.title || "Meeting", date: usDate(start, tz), start: timeText(start, tz), end: timeText(end, tz), guests, where, calendarId: "", note: input.notes || "" } });
  const whereWords = MEET_ON.find((m) => m.key === where)?.label ?? "Google Meet";
  return { text: `Here is the invitation: "${input.title || "Meeting"}" on ${dateText(start, tz)}, ${timeText(start, tz)} to ${timeText(end, tz)}, on ${whereWords}, to ${guests.join(", ")}. ${over ? `That time overlaps ${over}.` : "That time is open on your calendars."} Should I send it?`, ready: true };
}

/** Sends the invitation Avery last laid out for this person. */
export async function chatSend(orgId: number, userId: number) {
  const key = `${orgId}:${userId}`;
  const h = laidOut.get(key);
  if (!h || h.exp < Date.now()) return "I don't have an invitation waiting to send. Tell me who to invite and when.";
  const org = await db.getOrganizationById(orgId);
  const r = await invite(orgId, org?.timezone || "America/Chicago", h.input);
  laidOut.delete(key);
  return `Sent. Google emailed the invitation to ${r.guests} ${r.guests === 1 ? "guest" : "guests"}.`;
}
