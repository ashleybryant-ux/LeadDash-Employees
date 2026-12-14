import React from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { Avatar, ErrorLine, FolderTabs, Page, PersonAvatar, UnderlineTabs, useIsMobile } from "../ui";
import type { Outputs } from "../types";

const PLATFORM_NAMES: Record<string, string> = { zoom: "Zoom", meet: "Google Meet", teams: "Teams" };
const PLATFORM_SHORT: Record<string, string> = { zoom: "Zoom", meet: "Meet", teams: "Teams" };

/**
 * Calendar: every connected calendar, the tasks and deadlines in the app, and
 * what the AI team has on, as a Day, Week or Month calendar starting on Sunday.
 * The bar on top joins (or, on Zoom as host, starts) the next meeting.
 * Who's on what lists every person and employee and what they're working on.
 */

type View = "day" | "week" | "month" | "team" | "who";
type RangeOut = Outputs["calendar"]["range"];
type Item = RangeOut["items"][number];
type WhoOut = Outputs["calendar"]["who"];
type WhoRow = WhoOut["rows"][number];

const HOUR = 56;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ==========================================
// Dates (YYYY-MM-DD strings; times shown in the workspace's time zone)
// ==========================================

function ymdLocal(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n, 12));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
function weekday(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}
function partsOf(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  return { y, m, d };
}
/** The wall clock in tz: its date and hours since midnight. */
function inTz(at: Date | string, tz: string) {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at))) p[x.type] = x.value;
  return { ymd: `${p.year}-${p.month}-${p.day}`, hours: (+p.hour % 24) + +p.minute / 60 };
}
function timeText(at: Date | string, tz: string) {
  return new Date(at).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}
function rangeText(a: Date | string, b: Date | string, tz: string) {
  const x = timeText(a, tz);
  const y = timeText(b, tz);
  return x.slice(-2) === y.slice(-2) ? `${x.slice(0, -3)} to ${y}` : `${x} to ${y}`;
}
function longDay(ymd: string) {
  const { y, m, d } = partsOf(ymd);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric", year: "numeric" });
}
function shortDay(ymd: string) {
  const { y, m, d } = partsOf(ymd);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
function dateText(at: Date | string, tz: string) {
  return new Date(at).toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

/** The first day and number of days a view covers. */
function span(view: View, anchor: string) {
  if (view === "day" || view === "team") return { from: anchor, days: 1 };
  if (view === "week" || view === "who") return { from: addDays(anchor, -weekday(anchor)), days: 7 };
  const { y, m } = partsOf(anchor);
  const first = `${y}-${String(m).padStart(2, "0")}-01`;
  const lead = weekday(first);
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: addDays(first, -lead), days: Math.ceil((lead + inMonth) / 7) * 7 };
}

function title(view: View, anchor: string) {
  if (view === "day" || view === "team") return longDay(anchor);
  if (view === "month") {
    const { y, m } = partsOf(anchor);
    return `${MONTHS[m - 1]} ${y}`;
  }
  const s = span("week", anchor).from;
  const e = addDays(s, 6);
  const a = partsOf(s);
  const b = partsOf(e);
  const mon = (n: number) => MONTHS[n - 1].slice(0, 3);
  if (a.y !== b.y) return `${mon(a.m)} ${a.d}, ${a.y} to ${mon(b.m)} ${b.d}, ${b.y}`;
  if (a.m !== b.m) return `${mon(a.m)} ${a.d} to ${mon(b.m)} ${b.d}, ${b.y}`;
  return `${mon(a.m)} ${a.d} to ${b.d}, ${b.y}`;
}

const isHex = (hex: string) => /^#[0-9a-f]{6}$/i.test(hex);

/** A soft fill for an event's color, mixed into the page surface so it works in light and dark. */
function tint(hex: string) {
  return isHex(hex) ? `color-mix(in srgb, ${hex} 16%, var(--ld-surface))` : "var(--ld-line2)";
}

/** An event's color as text: darker in light mode, lighter in dark mode, so it reads on its own fill. */
function inkOf(hex: string) {
  return isHex(hex) ? `color-mix(in srgb, ${hex} 55%, var(--ld-ink))` : "var(--ld-ink)";
}

const readHidden = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem("ld-cal-hidden") || "[]");
  } catch {
    return [];
  }
};

// ==========================================
// Page
// ==========================================

export default function Calendar() {
  const { currentOrgId, currentOrg } = useTenant();
  const mobile = useIsMobile();
  const initial = (): View => {
    const v = new URLSearchParams(window.location.search).get("view");
    if (v === "day" || v === "week" || v === "month" || v === "team" || v === "who") return v;
    return window.matchMedia("(max-width: 760px)").matches ? "day" : "week";
  };
  const [view, setView] = React.useState<View>(initial);
  const [anchor, setAnchor] = React.useState(ymdLocal());
  const [hidden, setHidden] = React.useState<string[]>(readHidden);
  const [sel, setSel] = React.useState<string | null>(null);
  const [hiddenPeople, setHiddenPeople] = React.useState<string[]>([]);
  const [adding, setAdding] = React.useState(false);
  const sp = span(view, anchor);
  const q = trpc.calendar.range.useQuery({ organizationId: currentOrgId, from: sp.from, days: sp.days }, { enabled: currentOrgId > 0 && view !== "who", refetchInterval: 5 * 60_000, placeholderData: (prev) => prev });
  const r = q.data;
  const tz = r?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = r?.today ?? ymdLocal();

  const go = (v: View) => {
    setView(v);
    setSel(null);
    const u = new URL(window.location.href);
    u.searchParams.set("view", v);
    window.history.replaceState(null, "", u.toString());
  };
  const step = (dir: number) => {
    setSel(null);
    if (view === "day" || view === "team") setAnchor(addDays(anchor, dir));
    else if (view === "week") setAnchor(addDays(anchor, 7 * dir));
    else {
      const { y, m } = partsOf(anchor);
      const t = new Date(Date.UTC(y, m - 1 + dir, 1, 12));
      setAnchor(`${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-01`);
    }
  };
  const toggle = (key: string) => {
    const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
    setHidden(next);
    try {
      localStorage.setItem("ld-cal-hidden", JSON.stringify(next));
    } catch {
      /* the choice just isn't remembered */
    }
  };
  const people = Array.from(new Set((r?.items ?? []).map((i) => i.who).filter((w): w is string => !!w))).sort();
  const items = (r?.items ?? []).filter((i) => !hidden.includes(i.source) && !(i.who && hiddenPeople.includes(i.who)));
  const admin = currentOrg?.role === "owner" || currentOrg?.role === "admin";
  const selected = items.find((i) => i.key === sel) ?? null;
  const openDay = (ymd: string) => {
    setAnchor(ymd);
    go("day");
  };

  return (
    <Page rail="calendar">
      <div className="ld-between" style={{ flexWrap: "wrap" }}>
        <h1 className="ld-h1">Calendar</h1>
        {view !== "who" && (
          <div className="ld-row">
            <button type="button" className="ld-btn sm" style={{ width: 80 }} onClick={() => { setAnchor(today); setSel(null); }}>Today</button>
            <button type="button" className="ld-btn sm" style={{ width: 36, padding: 0 }} aria-label="Previous" onClick={() => step(-1)}>‹</button>
            <button type="button" className="ld-btn sm" style={{ width: 36, padding: 0 }} aria-label="Next" onClick={() => step(1)}>›</button>
            <b style={{ fontSize: 15, marginLeft: 6 }}>{title(view, anchor)}</b>
            {admin && r?.connected && <button type="button" className="ld-btn p sm" style={{ marginLeft: 10 }} onClick={() => setAdding(true)}>New Event</button>}
          </div>
        )}
      </div>
      <NextBar />
      <UnderlineTabs<View>
        tabs={[
          { key: "day", label: "Day" },
          { key: "week", label: "Week" },
          { key: "month", label: "Month" },
          { key: "team", label: "Team Day" },
          { key: "who", label: "Who's on What" },
        ]}
        value={view}
        onChange={go}
      />
      {view === "who" ? (
        <WhoView />
      ) : (
        <>
          <ErrorLine error={q.error} />
          {r && !r.connected && (
            <div className="ld-card ld-small" style={{ padding: "12px 16px" }}>
              No calendar is connected yet. <Link href="/integrations">Add your calendars on Integrations</Link> to see your events here.
            </div>
          )}
          {r && r.failed.length > 0 && (
            <p role="alert" className="ld-small" style={{ color: "var(--ld-bad)", margin: 0 }}>
              Couldn't read {r.failed.join(" and ")}. <Link href="/integrations">Reconnect on Integrations</Link>.
            </p>
          )}
          <div className="ld-cal-wrap">
            {!mobile && (
              <aside className="ld-cal-left" aria-label="Calendars and tasks">
                <MiniMonth anchor={anchor} today={today} onDay={(d) => { setAnchor(d); setSel(null); }} />
                <div className="ld-cal-lh">My Calendars</div>
                {(r?.sources ?? []).map((src) => (
                  <label key={src.key} className="ld-cal-src">
                    <input type="checkbox" checked={!hidden.includes(src.key)} onChange={() => toggle(src.key)} />
                    <span className="ld-cal-sq" style={{ background: src.color }} />
                    <span>{src.name}</span>
                  </label>
                ))}
                {people.length > 0 && <div className="ld-cal-lh">People</div>}
                {people.map((name) => (
                  <label key={name} className="ld-cal-src">
                    <input type="checkbox" checked={!hiddenPeople.includes(name)} onChange={() => setHiddenPeople(hiddenPeople.includes(name) ? hiddenPeople.filter((x) => x !== name) : [...hiddenPeople, name])} />
                    <span>{name}</span>
                  </label>
                ))}
                <Unscheduled orgId={currentOrgId} onDone={() => q.refetch()} />
              </aside>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              {mobile && (
                <div className="ld-cal-legend" style={{ marginBottom: 10 }}>
                  {(r?.sources ?? []).map((src) => (
                    <label key={src.key}>
                      <input type="checkbox" checked={!hidden.includes(src.key)} onChange={() => toggle(src.key)} />
                      <span className="ld-cal-sq" style={{ background: src.color }} />
                      {src.name}
                    </label>
                  ))}
                </div>
              )}
              {adding && <NewEvent orgId={currentOrgId} day={anchor} onClose={() => setAdding(false)} onDone={() => { setAdding(false); void q.refetch(); }} />}
              {view === "team" ? (
                <TeamDay ymd={anchor} tz={tz} items={items} onPick={setSel} />
              ) : view === "month" ? (
                <MonthGrid from={sp.from} days={sp.days} anchor={anchor} today={today} tz={tz} items={items} sel={sel} onPick={setSel} onDay={openDay} />
              ) : (
                <TimeGrid days={view === "day" ? [anchor] : Array.from({ length: 7 }, (_, i) => addDays(sp.from, i))} today={today} tz={tz} items={items} sel={sel} onPick={setSel} onDay={openDay} />
              )}
            </div>
            {selected ? (
              <Detail item={selected} tz={tz} onClose={() => setSel(null)} />
            ) : view === "day" && !mobile ? (
              <DaySide ymd={anchor} today={today} tz={tz} items={items} onWho={() => go("who")} onPick={setSel} />
            ) : null}
          </div>
        </>
      )}
    </Page>
  );
}

// ==========================================
// Team Day: one column per person for the day; New Event
// ==========================================

function TeamDay({ ymd, tz, items, onPick }: { ymd: string; tz: string; items: Item[]; onPick: (k: string) => void }) {
  const today = items.filter((i) => onDay(i, ymd, tz));
  const names = Array.from(new Set(today.map((i) => i.who ?? "Everyone"))).sort((a, b) => (a === "Everyone" ? -1 : b === "Everyone" ? 1 : a.localeCompare(b)));
  if (!names.length) return <div className="ld-empty">Nothing is on anyone's calendar this day.</div>;
  return (
    <div className="ld-cal-team">
      {names.map((n) => {
        const rows = today.filter((i) => (i.who ?? "Everyone") === n).sort((a, b) => Number(b.allDay) - Number(a.allDay) || new Date(a.start).getTime() - new Date(b.start).getTime());
        return (
          <section key={n} className="ld-cal-team-c">
            <h3 className="ld-hl">{n}</h3>
            {rows.map((i) => (
              <button key={i.key} type="button" className="ld-cal-team-i" style={{ borderLeftColor: i.color }} onClick={() => onPick(i.key)}>
                <b>{i.title}</b>
                <span>{i.allDay ? "All day" : rangeText(i.start, i.end, tz)}</span>
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function NewEvent({ orgId, day, onClose, onDone }: { orgId: number; day: string; onClose: () => void; onDone: () => void }) {
  const p = partsOf(day);
  const [f, setF] = React.useState({ title: "", date: `${String(p.m).padStart(2, "0")}/${String(p.d).padStart(2, "0")}/${p.y}`, time: "9:00 AM", minutes: 60, notes: "" });
  const save = trpc.calendar.newEvent.useMutation({ onSuccess: onDone });
  return (
    <div className="ld-card ld-cal-new">
      <h3 className="ld-hl" style={{ margin: 0 }}>New Event</h3>
      <div className="ld-cal-new-g">
        <label>Title<input className="ld-in xs" autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
        <label>Date<input className="ld-in xs" placeholder="MM/DD/YYYY" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label>Start<input className="ld-in xs" placeholder="2:00 PM" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></label>
        <label>Length
          <select className="ld-in xs" value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })}>
            {[15, 30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`}</option>)}
          </select>
        </label>
        <label className="wide">Notes<input className="ld-in xs" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      </div>
      <ErrorLine error={save.error} />
      <span className="ld-row">
        <button type="button" className="ld-btn sm" onClick={onClose}>Cancel</button>
        <button type="button" className="ld-btn p sm" disabled={!f.title.trim() || save.isPending} onClick={() => save.mutate({ organizationId: orgId, ...f })}>Save</button>
      </span>
    </div>
  );
}

// ==========================================
// The left panel: a small month, and my tasks with no time planned
// ==========================================


function MiniMonth({ anchor, today, onDay }: { anchor: string; today: string; onDay: (ymd: string) => void }) {
  const a = partsOf(anchor);
  const [ym, setYm] = React.useState({ y: a.y, m: a.m });
  // Follow the big calendar when it moves to another month.
  React.useEffect(() => { setYm({ y: a.y, m: a.m }); }, [a.y, a.m]);
  const first = new Date(Date.UTC(ym.y, ym.m - 1, 1, 12));
  const start = new Date(first.getTime() - first.getUTCDay() * 86_400_000);
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
  const move = (n: number) => {
    const t = new Date(Date.UTC(ym.y, ym.m - 1 + n, 1, 12));
    setYm({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 });
  };
  return (
    <div className="ld-cal-mini">
      <div className="ld-between">
        <b>{`${MONTHS[ym.m - 1]} ${ym.y}`}</b>
        <span className="ld-row" style={{ gap: 4 }}>
          <button type="button" className="ld-cal-mini-nav" aria-label="Previous month" onClick={() => move(-1)}>‹</button>
          <button type="button" className="ld-cal-mini-nav" aria-label="Next month" onClick={() => move(1)}>›</button>
        </span>
      </div>
      <div className="ld-cal-mini-grid">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <span key={i} className="h">{d}</span>)}
        {days.map((d) => (
          <button key={d} type="button" aria-label={longDay(d)} className={`${d === today ? "today" : ""} ${d === anchor ? "on" : ""} ${Number(d.slice(5, 7)) !== ym.m ? "out" : ""}`} onClick={() => onDay(d)}>{Number(d.slice(8))}</button>
        ))}
      </div>
    </div>
  );
}

function Unscheduled({ orgId, onDone }: { orgId: number; onDone: () => void }) {
  const utils = trpc.useUtils();
  const q = trpc.pj.unscheduled.useQuery({ organizationId: orgId }, { enabled: orgId > 0 });
  const [found, setFound] = React.useState<{ taskId: number; start: Date; minutes: number; text: string } | null>(null);
  const [note, setNote] = React.useState<{ taskId: number; text: string } | null>(null);
  const find = trpc.pj.findTime.useMutation({
    onSuccess: (r, input) => {
      if (r.found) { setNote(null); setFound({ taskId: input.taskId, start: new Date(r.start), minutes: r.minutes, text: r.text }); }
      else { setFound(null); setNote({ taskId: input.taskId, text: r.text }); }
    },
  });
  const save = trpc.pj.saveTime.useMutation({ onSuccess: async () => { setFound(null); await utils.pj.unscheduled.invalidate(); onDone(); } });
  const rows = q.data ?? [];
  const dueText = (ymd: string) => `Due ${dateText(new Date(`${ymd}T12:00:00`), Intl.DateTimeFormat().resolvedOptions().timeZone)}`;
  return (
    <>
      <div className="ld-cal-lh">Unscheduled Tasks</div>
      <ErrorLine error={q.error || find.error || save.error} />
      {q.data && !rows.length && <span className="ld-small">Every task of yours has a time.</span>}
      {rows.map((t) => (
        <div key={t.id} className="ld-cal-un">
          <b>{t.name}</b>
          <span className="ld-small">{t.dueDate ? dueText(t.dueDate) : t.list}</span>
          {found?.taskId === t.id ? (
            <>
              <span className="ld-small">{found.text}</span>
              <span className="ld-row">
                <button type="button" className="ld-btn sm" onClick={() => setFound(null)}>Cancel</button>
                <button type="button" className="ld-btn p sm" disabled={save.isPending} onClick={() => save.mutate({ organizationId: orgId, taskId: t.id, start: found.start, minutes: found.minutes })}>Save</button>
              </span>
            </>
          ) : (
            <button type="button" className="ld-btn sm" disabled={find.isPending} onClick={() => find.mutate({ organizationId: orgId, taskId: t.id, minutes: 60, when: "first" })}>Find Time</button>
          )}
          {note?.taskId === t.id && <span className="ld-small" role="alert">{note.text}</span>}
        </div>
      ))}
    </>
  );
}

// ==========================================
// The next meeting
// ==========================================

function useNow(ms: number) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function NextBar() {
  const { currentOrgId } = useTenant();
  const q = trpc.calendar.next.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0, refetchInterval: 60_000 });
  const start = trpc.calendar.start.useMutation();
  const now = useNow(15_000);
  const m = q.data?.meeting;
  if (!m || !m.meeting) return null;
  const tz = q.data!.tz;
  const s = new Date(m.start).getTime();
  const e = new Date(m.end).getTime();
  const mins = Math.round((s - now) / 60_000);
  const sameDay = inTz(m.start, tz).ymd === inTz(new Date(now), tz).ymd;
  const tomorrow = inTz(m.start, tz).ymd === addDays(inTz(new Date(now), tz).ymd, 1);
  const badge = now >= e ? "Ended" : now >= s ? `Started ${Math.max(0, -mins)} min ago` : mins <= 60 ? `Starts in ${Math.max(1, mins)} min` : sameDay ? `Today, ${timeText(m.start, tz)}` : tomorrow ? `Tomorrow, ${timeText(m.start, tz)}` : dateText(m.start, tz);
  const soon = now >= s - 60 * 60_000;
  const platform = PLATFORM_NAMES[m.meeting.platform];
  const avery = m.notes ? (m.notes.status === "in_call" || m.notes.status === "joining" ? "Avery is in the call" : m.notes.status === "scheduled" ? "Avery sits in" : m.notes.choice === "skip" || m.notes.locked ? "Avery skips" : null) : null;
  const facts = [rangeText(m.start, m.end, tz), platform, m.host ? "you're the host" : null, avery].filter(Boolean).join(" · ");
  const startZoom = m.meeting.platform === "zoom" && m.host;
  const label = startZoom ? "Start on Zoom" : `Join on ${PLATFORM_SHORT[m.meeting.platform]}`;
  const open = () => {
    // The tab opens on the click so the browser doesn't block it; the link follows.
    const w = window.open("about:blank", "_blank");
    start.mutate(
      { organizationId: currentOrgId, url: m.meeting!.url },
      {
        onSuccess: (r) => {
          const url = r.url ?? m.meeting!.url;
          if (w) w.location.href = url;
          else window.location.href = url;
        },
        onError: () => {
          if (w) w.location.href = m.meeting!.url;
        },
      }
    );
  };
  return (
    <div className="ld-cal-next">
      <span className="ld-cal-badge" style={soon ? undefined : { background: "#24403a", color: "#fff" }}>{badge}</span>
      <span className="ld-cal-next-text">
        <b>Next meeting: {m.title}</b>
        <span style={{ color: "#e2ece7" }}> · {facts}</span>
      </span>
      <span className="ld-cal-next-btns">
        {m.precallId ? (
          <Link href={`/chats/outreach/work?tab=precall&report=${m.precallId}`} className="ld-btn" style={{ background: "#24403a", borderColor: "#24403a", color: "#fff" }}>
            Pre-Call Report
          </Link>
        ) : null}
        {startZoom ? (
          <button type="button" className="ld-btn p ld-cal-go" disabled={start.isPending} onClick={open}>
            {start.isPending ? "Opening" : label}
          </button>
        ) : (
          <a href={m.meeting.url} target="_blank" rel="noreferrer" className="ld-btn p ld-cal-go">
            {label}
          </a>
        )}
      </span>
    </div>
  );
}

// ==========================================
// Day and Week: hours down the side
// ==========================================

type Placed = { item: Item; top: number; height: number; col: number; cols: number };

/** Overlapping events sit side by side. */
function place(list: Item[], tz: string, ymd: string, first: number): Placed[] {
  const rows = list
    .map((item) => {
      const a = inTz(item.start, tz);
      const b = inTz(item.end, tz);
      const sh = a.ymd < ymd ? 0 : a.hours;
      const eh = b.ymd > ymd ? 24 : b.hours;
      return { item, sh, eh: Math.max(eh, sh + 0.25) };
    })
    .sort((x, y) => x.sh - y.sh || y.eh - x.eh);
  const out: Placed[] = [];
  let group: { r: (typeof rows)[number]; col: number }[] = [];
  let groupEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...group.map((g) => g.col + 1));
    for (const g of group) out.push({ item: g.r.item, top: (g.r.sh - first) * HOUR, height: Math.max(22, (g.r.eh - g.r.sh) * HOUR - 2), col: g.col, cols });
    group = [];
  };
  for (const r of rows) {
    if (group.length && r.sh >= groupEnd) flush();
    const taken = new Set(group.filter((g) => g.r.eh > r.sh).map((g) => g.col));
    let col = 0;
    while (taken.has(col)) col++;
    group.push({ r, col });
    groupEnd = Math.max(groupEnd, r.eh);
  }
  if (group.length) flush();
  return out;
}

function onDay(i: Item, ymd: string, tz: string) {
  const a = inTz(i.start, tz).ymd;
  // An all-day item ends at the next midnight; a timed one belongs to each day it touches.
  const endAt = new Date(new Date(i.end).getTime() - (i.allDay ? 60_000 : 1));
  const b = inTz(endAt, tz).ymd;
  return a <= ymd && b >= ymd;
}

function Chip({ item, sel, onPick }: { item: Item; sel: boolean; onPick: (k: string) => void }) {
  const late = item.late ? { background: "var(--ld-bad-bg)", color: "var(--ld-bad)" } : null;
  return (
    <button
      type="button"
      className={`ld-cal-chip ${sel ? "sel" : ""}`}
      style={late ?? { background: tint(item.color), color: item.kind === "team" ? "var(--ld-text2)" : inkOf(item.color) }}
      title={item.title}
      onClick={() => onPick(item.key)}
    >
      {item.title}
    </button>
  );
}

/** A time set aside for one of my tasks: its checkbox checks the task off in Projects too. */
function TaskTimeEv({ item, task, sel, short, tz, onPick, style }: { item: Item; task: NonNullable<Item["task"]>; sel: boolean; short: boolean; tz: string; onPick: (k: string) => void; style: React.CSSProperties }) {
  const { currentOrgId } = useTenant();
  const utils = trpc.useUtils();
  const done = trpc.pj.update.useMutation({ onSuccess: () => Promise.all([utils.calendar.invalidate(), utils.pj.home.invalidate()]) });
  const closed = task.closed || done.isSuccess;
  return (
    <div className={`ld-cal-ev ld-cal-tt ${sel ? "sel" : ""} ${closed ? "done" : ""}`} style={{ ...style, background: tint(item.color), borderLeftColor: item.color }}>
      <button type="button" className={`gp-ck ${closed ? "on" : ""}`} aria-label={closed ? `${item.title} is done` : `Mark ${item.title} done`} disabled={closed || !task.doneStatus || done.isPending} onClick={() => task.doneStatus && done.mutate({ organizationId: currentOrgId, id: task.id, patch: { status: task.doneStatus } })}>{closed ? "✓" : ""}</button>
      <button type="button" className="ld-cal-tt-b" onClick={() => onPick(item.key)}>
        <b>{item.title}</b>
        {!short && <span>{rangeText(item.start, item.end, tz)}</span>}
      </button>
    </div>
  );
}

function TimeGrid({ days, today, tz, items, sel, onPick, onDay: openDay }: { days: string[]; today: string; tz: string; items: Item[]; sel: string | null; onPick: (k: string) => void; onDay: (ymd: string) => void }) {
  const now = useNow(60_000);
  const timed = items.filter((i) => !i.allDay && days.some((d) => onDay(i, d, tz)));
  let first = 7;
  let last = 19;
  for (const i of timed) {
    const a = inTz(i.start, tz);
    const b = inTz(i.end, tz);
    if (days.includes(a.ymd)) first = Math.min(first, Math.floor(a.hours));
    if (days.includes(b.ymd)) last = Math.max(last, Math.ceil(b.hours));
  }
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  const cols = `64px repeat(${days.length}, minmax(0, 1fr))`;
  const nowAt = inTz(new Date(now), tz);
  return (
    <div className="ld-cal-grid">
      <div className="ld-keep" style={{ display: "grid", gridTemplateColumns: cols }}>
        <div className="ld-cal-dh" style={{ borderLeft: 0 }} />
        {days.map((d) => (
          <button type="button" key={d} className={`ld-cal-dh ${d === today ? "today" : ""}`} onClick={() => days.length > 1 && openDay(d)} style={{ cursor: days.length > 1 ? "pointer" : "default" }}>
            {DAY_NAMES[weekday(d)]}
            <b>{partsOf(d).d}</b>
          </button>
        ))}
        <div className="ld-cal-tl" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", borderBottom: "1px solid var(--ld-line)" }}>All day</div>
        {days.map((d) => (
          <div key={d} className="ld-cal-ad" style={days.length === 1 ? { flexDirection: "row", flexWrap: "wrap" } : undefined}>
            {items
              .filter((i) => i.allDay && onDay(i, d, tz))
              .map((i) => (
                <Chip key={i.key} item={i} sel={sel === i.key} onPick={onPick} />
              ))}
          </div>
        ))}
      </div>
      <div className="ld-keep" style={{ display: "grid", gridTemplateColumns: cols }}>
        <div style={{ position: "relative", height: hours.length * HOUR }}>
          {hours.map((h, n) => (
            <span key={h} className="ld-cal-tl" style={{ position: "absolute", right: 0, top: n * HOUR - 7 }}>
              {n === 0 ? "" : `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`}
            </span>
          ))}
        </div>
        {days.map((d) => (
          <div key={d} className="ld-cal-col" style={{ height: hours.length * HOUR }}>
            {place(timed.filter((i) => onDay(i, d, tz)), tz, d, first).map((p) => {
              const i = p.item;
              const short = p.height < 40;
              if (i.kind === "tasktime" && i.task)
                return <TaskTimeEv key={i.key} item={i} task={i.task} sel={sel === i.key} short={short} tz={tz} onPick={onPick} style={{ top: p.top, height: p.height, left: `calc(${(100 / p.cols) * p.col}% + 3px)`, width: `calc(${100 / p.cols}% - 6px)` }} />;
              return (
                <button
                  type="button"
                  key={i.key}
                  className={`ld-cal-ev ${sel === i.key ? "sel" : ""}`}
                  style={{
                    top: p.top,
                    height: p.height,
                    left: `calc(${(100 / p.cols) * p.col}% + 3px)`,
                    width: `calc(${100 / p.cols}% - 6px)`,
                    background: i.busy || i.kind === "focus" ? "var(--ld-faint2)" : tint(i.color),
                    borderLeftColor: i.color,
                    borderStyle: i.kind === "focus" ? "dashed" : undefined,
                  }}
                  onClick={() => onPick(i.key)}
                >
                  <b>{i.title}</b>
                  {!short && <span>{rangeText(i.start, i.end, tz)}{i.meeting ? ` · ${PLATFORM_SHORT[i.meeting.platform]}` : ""}</span>}
                </button>
              );
            })}
            {d === nowAt.ymd && nowAt.hours >= first && nowAt.hours <= last && <div className="ld-cal-now" style={{ top: (nowAt.hours - first) * HOUR }} />}
          </div>
        ))}
      </div>
    </div>
  );
}

// ==========================================
// Month
// ==========================================

function MonthGrid({ from, days, anchor, today, tz, items, sel, onPick, onDay: openDay }: { from: string; days: number; anchor: string; today: string; tz: string; items: Item[]; sel: string | null; onPick: (k: string) => void; onDay: (ymd: string) => void }) {
  const month = partsOf(anchor).m;
  const cells = Array.from({ length: days }, (_, i) => addDays(from, i));
  return (
    <div className="ld-cal-mo">
      {DAY_NAMES.map((d) => (
        <div key={d} className="ld-cal-moh">{d}</div>
      ))}
      {cells.map((d) => {
        const list = items.filter((i) => onDay(i, d, tz)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || new Date(a.start).getTime() - new Date(b.start).getTime());
        const shown = list.slice(0, 3);
        return (
          <div key={d} className={`ld-cal-mc ${partsOf(d).m !== month ? "out" : ""} ${d === today ? "today" : ""}`}>
            <button type="button" className="ld-cal-mn" onClick={() => openDay(d)} aria-label={longDay(d)}>
              {partsOf(d).d}
            </button>
            {shown.map((i) => (
              <button type="button" key={i.key} className={`ld-cal-dot ${sel === i.key ? "sel" : ""}`} title={i.title} onClick={() => onPick(i.key)}>
                <i style={{ background: i.late ? "var(--ld-bad)" : i.color }} />
                <span className="ld-clip">{i.allDay ? i.title : `${timeText(i.start, tz).replace(/ (AM|PM)$/, "")} ${i.title}`}</span>
              </button>
            ))}
            {list.length > shown.length && (
              <button type="button" className="ld-cal-more" onClick={() => openDay(d)}>
                +{list.length - shown.length} more
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ==========================================
// Side panels
// ==========================================

function Detail({ item, tz, onClose }: { item: Item; tz: string; onClose: () => void }) {
  const { currentOrgId } = useTenant();
  const utils = trpc.useUtils();
  const start = trpc.calendar.start.useMutation();
  const setJoin = trpc.coo.setJoin.useMutation({ onSuccess: () => Promise.all([utils.calendar.range.invalidate(), utils.calendar.next.invalidate()]) });
  const now = Date.now();
  const upcoming = new Date(item.end).getTime() > now;
  const row = (k: string, v: React.ReactNode) =>
    v ? (
      <div className="ld-cal-kv">
        <span className="ld-strong">{k}</span>
        <span>{v}</span>
      </div>
    ) : null;
  const when = item.allDay ? `${dateText(item.start, tz)}, all day` : (
    <>
      {dateText(item.start, tz)}
      <br />
      {rangeText(item.start, item.end, tz)}
    </>
  );
  const where = item.meeting ? PLATFORM_NAMES[item.meeting.platform] : item.location || null;
  const n = item.notes;
  const sitting = n && (n.status === "scheduled" || n.status === "joining" || n.status === "in_call");
  const notesPill = n ? (n.locked ? <span className="ld-pill gray">Never joins this one</span> : sitting ? <span className="ld-pill green">Avery sits in</span> : n.status === "ready" ? <span className="ld-pill green">Notes ready</span> : <span className="ld-pill gray">Avery skips</span>) : null;
  const startZoom = item.meeting?.platform === "zoom" && item.host;
  const go = () => {
    const w = window.open("about:blank", "_blank");
    start.mutate(
      { organizationId: currentOrgId, url: item.meeting!.url },
      {
        onSuccess: (r) => {
          const url = r.url ?? item.meeting!.url;
          if (w) w.location.href = url;
          else window.location.href = url;
        },
        onError: () => {
          if (w) w.location.href = item.meeting!.url;
        },
      }
    );
  };
  return (
    <aside className="ld-cal-side" aria-label="Event">
      <div className="ld-between">
        <span className="ld-pill" style={{ background: tint(item.color), color: inkOf(item.color) }}>{item.calendar}</span>
        <button type="button" className="ld-btn sm" style={{ width: 32, height: 32, padding: 0 }} aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>{item.title}</h2>
      {row("When", when)}
      {row(item.kind === "event" ? "Where" : "", item.kind === "event" ? where : null)}
      {row("Guests", item.guests.length ? item.guests.join(", ") : null)}
      {row(item.kind === "task" ? "Who" : "Whose", item.kind !== "event" && item.who ? item.who : null)}
      {row("Notes", notesPill)}
      {row("Prep", item.precallId ? "The pre-call report is ready" : null)}
      {item.kind === "focus" && <p className="ld-small ld-muted" style={{ margin: 0 }}>From Avery's rules. He keeps meetings out of it.</p>}
      <ErrorLine error={start.error ?? setJoin.error} />
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {item.meeting && upcoming && (startZoom ? (
          <button type="button" className="ld-btn p" style={{ width: "100%" }} disabled={start.isPending} onClick={go}>
            {start.isPending ? "Opening" : "Start on Zoom"}
          </button>
        ) : (
          <a href={item.meeting.url} target="_blank" rel="noreferrer" className="ld-btn p" style={{ width: "100%" }}>
            {`Join on ${PLATFORM_SHORT[item.meeting.platform]}`}
          </a>
        ))}
        {item.precallId ? (
          <Link href={`/chats/outreach/work?tab=precall&report=${item.precallId}`} className="ld-btn" style={{ width: "100%" }}>
            Pre-Call Report
          </Link>
        ) : null}
        {n && !n.locked && upcoming && n.status !== "ready" && (
          <button type="button" className="ld-btn" style={{ width: "100%" }} disabled={setJoin.isPending} onClick={() => setJoin.mutate({ organizationId: currentOrgId, id: n.id, choice: sitting ? "skip" : "join" })}>
            {sitting ? "Skip notes" : "Take notes"}
          </button>
        )}
        {n && n.status === "ready" && (
          <Link href="/chats/coo/work" className="ld-btn" style={{ width: "100%" }}>
            Read the Notes
          </Link>
        )}
        {item.link && item.kind !== "event" && (
          <Link href={item.link} className="ld-btn" style={{ width: "100%" }}>
            Open
          </Link>
        )}
      </div>
    </aside>
  );
}

function DaySide({ ymd, today, tz, items, onWho, onPick }: { ymd: string; today: string; tz: string; items: Item[]; onWho: () => void; onPick: (k: string) => void }) {
  const due = items.filter((i) => i.kind === "task" && onDay(i, ymd, tz));
  const team = items.filter((i) => i.kind === "team" && onDay(i, ymd, tz));
  const line = (i: Item, who: string | null) => (
    <button type="button" key={i.key} className="ld-cal-line" onClick={() => onPick(i.key)}>
      <span className="ld-clip">{i.title}</span>
      {who && <span className={`ld-pill ${i.late ? "red" : "gray"}`}>{firstName(who)}</span>}
    </button>
  );
  return (
    <aside className="ld-cal-side" aria-label="This day">
      <span className="ld-lbl">Due {ymd === today ? "today" : shortDay(ymd)}</span>
      {due.length ? due.map((i) => line(i, i.who)) : <span className="ld-small ld-muted">Nothing due.</span>}
      <span className="ld-lbl" style={{ marginTop: 6 }}>Team</span>
      {team.length ? team.map((i) => line({ ...i, title: i.title.replace(/^[^:]+:\s*/, "") }, i.who)) : <span className="ld-small ld-muted">Nothing scheduled.</span>}
      <button type="button" className="ld-btn" style={{ width: "100%" }} onClick={onWho}>
        Who's on What
      </button>
    </aside>
  );
}

// ==========================================
// Who's on what
// ==========================================

type WhoTab = "all" | "people" | "ai" | "needs";

function WhoView() {
  const { currentOrgId } = useTenant();
  const q = trpc.calendar.who.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0, refetchInterval: 2 * 60_000 });
  const [tab, setTab] = React.useState<WhoTab>("all");
  const [open, setOpen] = React.useState<string | null>(null);
  const rows = q.data?.rows ?? [];
  const needs = rows.filter((r) => r.needsYou > 0 || r.status.label === "Behind");
  const shown = tab === "people" ? rows.filter((r) => r.group === "people") : tab === "ai" ? rows.filter((r) => r.group === "ai") : tab === "needs" ? needs : rows;
  const tz = q.data?.tz ?? "America/Chicago";
  return (
    <>
      <ErrorLine error={q.error} />
      <FolderTabs<WhoTab>
        tabs={[
          { key: "all", label: "Everyone" },
          { key: "people", label: "People" },
          { key: "ai", label: "AI Team" },
          { key: "needs", label: `Needs you (${needs.length})` },
        ]}
        value={tab}
        onChange={(k) => {
          setTab(k);
          setOpen(null);
        }}
      >
        <div className="ld-hd ld-who-cols">
          <span>Who</span>
          <span>Working on now</span>
          <span>Next</span>
          <span>Status</span>
          <span />
        </div>
        {q.isLoading && <div className="ld-rw ld-small ld-muted">Loading</div>}
        {!q.isLoading && !shown.length && <div className="ld-rw ld-small ld-muted">Nobody here right now.</div>}
        {shown.map((r) => (
          <WhoLine key={r.key} r={r} tz={tz} open={open === r.key} onToggle={() => setOpen(open === r.key ? null : r.key)} />
        ))}
      </FolderTabs>
    </>
  );
}

function WhoLine({ r, tz, open, onToggle }: { r: WhoRow; tz: string; open: boolean; onToggle: () => void }) {
  const tone = r.status.tone === "grey" ? "gray" : r.status.tone;
  const kv = (k: string, v: React.ReactNode) => (
    <div className="ld-who-kv">
      <span className="ld-strong">{k}</span>
      <span>{v}</span>
    </div>
  );
  return (
    <>
      <div className={`ld-rw ld-who-cols ${open ? "open" : ""}`}>
        <span className="ld-row" style={{ gap: 10, minWidth: 0 }}>
          {r.group === "ai" ? <Avatar name={r.name} kind={r.kind ?? undefined} src={r.avatarUrl} size={30} /> : <PersonAvatar name={r.name} src={r.avatarUrl} size={30} />}
          <span style={{ minWidth: 0 }}>
            <span className="ld-strong ld-clip" style={{ display: "block", whiteSpace: "nowrap" }}>{r.name}</span>
            <span className="ld-small ld-muted ld-clip" style={{ display: "block", whiteSpace: "nowrap", fontSize: 12 }}>{r.role}</span>
          </span>
        </span>
        <span className="ld-clip">{r.now}</span>
        <span className="ld-muted ld-clip">{r.next}</span>
        <span className={`ld-pill ${tone}`}>{r.status.label}</span>
        <button type="button" className="ld-btn" onClick={onToggle} aria-expanded={open}>
          {open ? "Close" : "Open"}
        </button>
      </div>
      {open && (
        <div className="ld-expand ld-who-open">
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            {kv("Due", r.due.length ? r.due.map((d) => `${shortDayOf(d.at, tz)}: ${d.title}`).join("; ") : "Nothing due")}
            {kv("Waiting on", r.waiting.length ? r.waiting.join("; ") : "Nothing")}
            {kv("Done this week", r.done.length ? `${r.done.join("; ")}${r.doneCount > r.done.length ? `, and ${r.doneCount - r.done.length} more` : ""}` : "Nothing yet")}
            {kv("On the calendar", r.calendar.length ? r.calendar.map((c) => `${new Date(c.at).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}: ${c.title}`).join("; ") : "Nothing scheduled")}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {r.chat && (
              <Link href={r.chat} className="ld-btn p">
                Open Chat
              </Link>
            )}
            {r.work && (
              <Link href={r.work} className="ld-btn">
                See Work
              </Link>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** "Dr. Ashley Bryant" to "Ashley". */
function firstName(n: string) {
  return n.replace(/^(dr|mr|mrs|ms|mx)\.?\s+/i, "").split(" ")[0];
}

function shortDayOf(at: Date | string, tz: string) {
  return new Date(at).toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
