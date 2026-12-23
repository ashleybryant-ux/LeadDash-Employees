import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { OwnerAvatar } from "../goals/shared";
import { dueText } from "./bits";
import { FieldInput } from "./fields";
import { EhrPanel, ehrShows } from "./EhrDay";
import { repeatText } from "./TaskModal";
import type { Outputs } from "../types";
import type { Where } from "../pages/Projects";

/**
 * Home, the landing page of Project Management (laid out 2026-12-22): a
 * greeting with what the person finished, one line when the AI team has
 * something waiting, then cards: My Tasks (Upcoming, Overdue, Completed, each
 * row opening the task; a task that needs a link, a file or a count opens its
 * fields below the row), the LeadDash EHR tasks, the projects, the tasks the
 * person gave to others (owners and admins), and a private note.
 */
type HomeOut = Outputs["pj"]["home"];
type Row = HomeOut["todayTasks"][number];

const LENGTHS = [{ m: 15, label: "15 min" }, { m: 30, label: "30 min" }, { m: 60, label: "1 hour" }, { m: 120, label: "2 hours" }] as const;
const WHENS = [{ k: "first", label: "First Open Time" }, { k: "tomorrow", label: "Tomorrow" }, { k: "next_week", label: "Next Week" }] as const;
type When = (typeof WHENS)[number]["k"];

/** Find time, open below a row: how long and when, the time found, then Save. */
function FindTime({ orgId, taskId, hasTime, defaultMinutes, onDone }: { orgId: number; taskId: number; hasTime: boolean; defaultMinutes: number; onDone: () => void }) {
  const utils = trpc.useUtils();
  const [minutes, setMinutes] = React.useState(defaultMinutes);
  const [when, setWhen] = React.useState<When>("first");
  const find = trpc.pj.findTime.useMutation();
  const save = trpc.pj.saveTime.useMutation({ onSuccess: async () => { await Promise.all([utils.pj.home.invalidate(), utils.calendar.invalidate()]); onDone(); } });
  const clear = trpc.pj.clearTime.useMutation({ onSuccess: async () => { await Promise.all([utils.pj.home.invalidate(), utils.calendar.invalidate()]); onDone(); } });
  const look = (m: number, w: When, after: Date | null = null) => find.mutate({ organizationId: orgId, taskId, minutes: m, when: w, after });
  React.useEffect(() => { look(minutes, when); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const r = find.data;
  return (
    <div className="gp-ft" onClick={(e) => e.stopPropagation()}>
      <div className="gp-ft-f">
        <span className="ld-lbl">How long</span>
        <span className="gp-ft-c" role="radiogroup" aria-label="How Long">
          {LENGTHS.map((x) => (
            <button key={x.m} type="button" role="radio" aria-checked={minutes === x.m} className={`ld-chip ${minutes === x.m ? "on" : ""}`} onClick={() => { setMinutes(x.m); look(x.m, when); }}>{x.label}</button>
          ))}
        </span>
        <span className="ld-lbl">When</span>
        <span className="gp-ft-c" role="radiogroup" aria-label="When">
          {WHENS.map((x) => (
            <button key={x.k} type="button" role="radio" aria-checked={when === x.k} className={`ld-chip ${when === x.k ? "on" : ""}`} onClick={() => { setWhen(x.k); look(minutes, x.k); }}>{x.label}</button>
          ))}
        </span>
        <div className="gp-ft-found" aria-live="polite">
          {find.isPending ? <span className="ld-muted">Looking for an open time...</span> : r?.found ? (<><b>{r.text}</b><span>{r.why}</span></>) : r ? <span>{r.text}</span> : null}
        </div>
        <ErrorLine error={find.error || save.error || clear.error} />
      </div>
      <div className="gp-ft-b">
        <button type="button" className="ld-btn p" disabled={!r?.found || save.isPending} onClick={() => r?.found && save.mutate({ organizationId: orgId, taskId, start: new Date(r.start), minutes: r.minutes })}>Save</button>
        <button type="button" className="ld-btn" disabled={!r?.found || find.isPending} onClick={() => r?.found && look(minutes, when, new Date(r.start))}>Another Time</button>
        {hasTime && <button type="button" className="ld-btn" disabled={clear.isPending} onClick={() => clear.mutate({ organizationId: orgId, taskId })}>Remove Time</button>}
        <button type="button" className="ld-btn" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}


/** "Every Weekday" for Monday to Friday, else the repeat in words. */
export function repeatShort(r: NonNullable<Row["repeat"]>) {
  if (r.unit === "day" && r.every === 1) return "Every Day";
  return repeatText(r);
}
const fmtDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtShort = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** A card's required fields: typed or uploaded right on the card, then Save. */
function CardFields({ orgId, t, onSaved }: { orgId: number; t: Row; onSaved: () => Promise<unknown> }) {
  const [vals, setVals] = React.useState<Record<string, unknown>>(() => ({ ...t.fields }));
  const up = trpc.pj.update.useMutation({ onSuccess: onSaved });
  const changed = t.required.some((f) => JSON.stringify(vals[f.id] ?? null) !== JSON.stringify(t.fields[f.id] ?? null));
  const save = (next = vals) => up.mutate({ organizationId: orgId, id: t.id, patch: { fields: { ...t.fields, ...Object.fromEntries(t.required.map((f) => [f.id, next[f.id] ?? null])) } } });
  return (
    <div className="gp-md-fields" onClick={(e) => e.stopPropagation()}>
      {t.required.map((f) =>
        f.type === "files" ? (
          <div key={f.id} className="gp-md-drop">
            <span className="ld-lbl">{f.name}</span>
            <FieldInput f={f} value={vals[f.id]} people={[]} tasks={[]} orgId={orgId} onChange={(v) => { const next = { ...vals, [f.id]: v }; setVals(next); save(next); }} />
          </div>
        ) : (
          <label key={f.id} className="gp-md-row">
            <span className="ld-lbl">{f.name}</span>
            <span className="gp-md-in">
              <FieldInput f={f} value={vals[f.id]} people={[]} tasks={[]} orgId={orgId} onChange={(v) => setVals({ ...vals, [f.id]: v })} />
              <button type="button" className="ld-btn p gp-md-btn" disabled={!changed || up.isPending} onClick={() => save()}>{up.isPending ? "Saving" : f.type === "website" ? "Save Link" : "Save"}</button>
            </span>
          </label>
        )
      )}
      <ErrorLine error={up.error} />
    </div>
  );
}


type Att = HomeOut["attention"][number];
type Range = "today" | "week" | "month";
const PROJECTS_SHOWN = 8;
const RANGE_TEXT: Record<Range, string> = { today: "Today", week: "This Week", month: "This Month" };
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};
/** An attention row in the shape of a task row, so both draw the same way. */
const asRow = (a: Att): Row => ({ ...a, closed: false, closedAt: null, startedAt: null, repeat: null, fields: {}, required: [], missing: [], last: null, goal: null });

/** A task that asks for something before it can be completed: its fields, its count, then Mark Complete. */
function DayBody({ orgId, t, canEdit, fin, onOpenTask, onPick, refresh }: { orgId: number; t: Row; canEdit: boolean; fin: { name: string } | null; onOpenTask: (id: number) => void; onPick: (w: Where) => void; refresh: () => Promise<unknown> }) {
  const up = trpc.pj.update.useMutation({ onSuccess: refresh });
  const start = trpc.pj.start.useMutation({ onSuccess: refresh });
  const activity = t.goal?.type === "activity" && t.goal.listId ? t.goal.listId : null;
  return (
    <div className="hm-open" onClick={(e) => e.stopPropagation()}>
      {t.required.length > 0 && <CardFields key={`${t.id}:${JSON.stringify(t.fields)}`} orgId={orgId} t={t} onSaved={refresh} />}
      {t.goal && (
        <div className="gp-md-goal">
          <span>Today</span>
          <span className="gp-md-gbar"><i className={t.goal.have >= t.goal.need ? "met" : ""} style={{ width: `${Math.min(100, Math.round((t.goal.have / t.goal.need) * 100))}%` }} /></span>
          <span>{t.goal.have} of {t.goal.need}</span>
        </div>
      )}
      {t.missing.length > 0 && <span className="gp-md-need">Add the {t.missing.join(" or ")} to complete this task.</span>}
      {t.goal?.left && <span className="gp-md-left">{t.goal.left}</span>}
      {t.startedAt && <span className="gp-eh-note">Started {clock(t.startedAt)}</span>}
      {t.last && <span className="ld-small gp-md-last">Last one: <a className="gp-link" href={t.last.url} target="_blank" rel="noreferrer">{fmtShort(t.last.dueDate)}</a></span>}
      <div className="ld-row" style={{ flexWrap: "wrap" }}>
        {activity ? (
          <>
            <button type="button" className="ld-btn p hm-btn" onClick={() => onPick({ scope: "activity", listId: activity, log: true })}>Log a Post</button>
            <button type="button" className="ld-btn hm-btn" onClick={() => onPick({ scope: "activity", listId: activity })}>Open List</button>
          </>
        ) : (
          <button type="button" className="ld-btn p hm-btn" disabled={!fin || !canEdit || t.missing.length > 0 || !!t.goal?.left || up.isPending} onClick={() => fin && up.mutate({ organizationId: orgId, id: t.id, patch: { status: fin.name } })}>Mark Complete</button>
        )}
        {!t.startedAt && <button type="button" className="ld-btn hm-btn" disabled={!canEdit || start.isPending} onClick={() => start.mutate({ organizationId: orgId, id: t.id })}>Start</button>}
        <button type="button" className="ld-btn hm-btn" onClick={() => onOpenTask(t.id)}>Open Task</button>
      </div>
      <ErrorLine error={up.error || start.error} />
    </div>
  );
}

/** The private note: read with an Edit button; Edit opens the box with Save and Cancel. */
function Note({ orgId, note }: { orgId: number; note: string }) {
  const utils = trpc.useUtils();
  const [text, setText] = React.useState<string | null>(null);
  const save = trpc.pj.saveNote.useMutation({ onSuccess: async () => { await utils.pj.homeMore.invalidate(); setText(null); } });
  return (
    <section className="hm-card" aria-label="Private Notes">
      <div className="hm-h">
        <h2 className="ld-hl">Private Notes</h2>
        {text === null ? (
          <button type="button" className="ld-btn hm-btn" onClick={() => setText(note)}>Edit</button>
        ) : (
          <span className="ld-row">
            <button type="button" className="ld-btn p hm-btn" disabled={save.isPending} onClick={() => save.mutate({ organizationId: orgId, text })}>Save</button>
            <button type="button" className="ld-btn hm-btn" onClick={() => setText(null)}>Cancel</button>
          </span>
        )}
      </div>
      <div className="hm-pad">
        <span className="hm-sub">Only you see this.</span>
        {text === null ? (
          <div className="hm-note">{note || "Nothing written yet."}</div>
        ) : (
          <textarea className="ld-ta" rows={6} maxLength={5000} aria-label="Private Notes" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
        )}
        <ErrorLine error={save.error} />
      </div>
    </section>
  );
}

export function HomePage({ orgId, onOpenTask, onPick, onNewTask, onNewList }: { orgId: number; onOpenTask: (id: number) => void; onPick: (w: Where) => void; onNewTask: () => void; onNewList?: () => void }) {
  const utils = trpc.useUtils();
  const [range, setRange] = React.useState<Range>("week");
  const h = trpc.pj.home.useQuery({ organizationId: orgId }, { refetchInterval: 30_000 });
  const more = trpc.pj.homeMore.useQuery({ organizationId: orgId, range }, { refetchInterval: 60_000 });
  const fav = trpc.pj.favorites.useQuery({ organizationId: orgId });
  const refresh = () => Promise.all([utils.pj.home.invalidate(), utils.pj.homeMore.invalidate(), utils.pj.view.invalidate(), utils.pj.tree.invalidate(), utils.pj.task.invalidate()]);
  const up = trpc.pj.update.useMutation({ onSuccess: refresh });
  const fix = trpc.pj.fixAttention.useMutation({ onSuccess: refresh });
  const [skipped, setSkipped] = React.useState<Set<number>>(new Set());
  const [later, setLater] = React.useState(false);
  const [finding, setFinding] = React.useState<number | null>(null);
  const [opened, setOpened] = React.useState<number | null>(null);
  const [tab, setTab] = React.useState<"up" | "over" | "wait" | "done">("up");
  const [which, setWhich] = React.useState<"all" | "starred" | "late">("all");
  const [allProjects, setAllProjects] = React.useState(false);
  const settings = trpc.pj.findTimeSettings.useQuery({ organizationId: orgId });
  const d = h.data;
  const m = more.data;
  if (!d)
    return (
      <div className="hm">
        <ErrorLine error={h.error} />
        {h.isLoading && <p className="ld-muted">Loading</p>}
      </div>
    );
  const doneStatus = (listId: number) => {
    const l = d.lists.find((x) => x.id === listId);
    return l?.statuses.find((s) => s.type === "done") ?? l?.statuses.find((s) => s.type === "closed") ?? null;
  };
  const canEdit = (listId: number) => {
    const lv = d.lists.find((x) => x.id === listId)?.level;
    return lv === "edit" || lv === "full";
  };
  /** One task: the circle completes it, the name opens it, and the button opens what it needs below the row. */
  const row = (t: Row, why?: string) => {
    const late = t.dueDate && t.dueDate < d.today && !t.closed;
    const done = doneStatus(t.listId);
    const time = t.time;
    const big = !t.closed && (t.required.length > 0 || !!t.goal);
    const isFinding = finding === t.id;
    const isOpen = opened === t.id;
    const timeDay = time && time.day !== d.today ? dueText(time.day, d.today) : null;
    return (
      <React.Fragment key={t.id}>
        <div className="hm-row">
          <button type="button" className={`gp-ck ${t.closed ? "on" : ""}`} aria-label={t.closed ? `${t.name} is done` : `Mark ${t.name} done`} disabled={t.closed || big || !done || !canEdit(t.listId) || up.isPending} onClick={() => done && up.mutate({ organizationId: orgId, id: t.id, patch: { status: done.name } })}>{t.closed ? "✓" : ""}</button>
          <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
            <b>{t.name}</b>
            <span className="hm-sub gp-ell">{[t.listName, why, t.goal ? `${t.goal.have} of ${t.goal.need}` : "", time ? `${timeDay ? `${timeDay}, ` : ""}${time.text}` : "", time?.movedFrom ? `Moved from ${time.movedFrom}` : ""].filter(Boolean).join(" · ")}</span>
          </button>
          <span className={`hm-when ${late ? "late" : ""}`}>{t.dueDate ? dueText(t.dueDate, d.today) : "No date"}</span>
          {big ? (
            <button type="button" className="ld-btn hm-btn" aria-expanded={isOpen} onClick={() => { setFinding(null); setOpened(isOpen ? null : t.id); }}>{isOpen ? "Close" : "Complete"}</button>
          ) : (
            <button type="button" className="ld-btn hm-btn" aria-expanded={isFinding} onClick={() => { setOpened(null); setFinding(isFinding ? null : t.id); }}>{isFinding ? "Close" : time ? "Change Time" : "Find Time"}</button>
          )}
        </div>
        {isOpen && <DayBody orgId={orgId} t={t} canEdit={canEdit(t.listId)} fin={doneStatus(t.listId)} onOpenTask={onOpenTask} onPick={onPick} refresh={refresh} />}
        {isFinding && <FindTime orgId={orgId} taskId={t.id} hasTime={!!time} defaultMinutes={settings.data?.minutes ?? 60} onDone={() => setFinding(null)} />}
      </React.Fragment>
    );
  };
  const need = d.attention.filter((t) => !skipped.has(t.id));
  const overdueA = need.filter((a) => a.reasons.includes("overdue"));
  const undatedA = need.filter((a) => !a.reasons.includes("overdue"));
  const todayOpen = d.todayTasks.filter((t) => !t.closed);
  const lateToday = todayOpen.filter((t) => t.dueDate && t.dueDate < d.today && !overdueA.some((a) => a.id === t.id));
  const dueToday = todayOpen.filter((t) => !(t.dueDate && t.dueDate < d.today));
  const overdueN = overdueA.length + lateToday.length;
  const suggest = (rows: Att[]) => {
    const fixable = rows.filter((t) => t.suggestion);
    if (!fixable.length) return null;
    return (
      <div className="gp-hsug">
        <span style={{ minWidth: 0 }}>
          <b>Nora suggests</b>
          {fixable.slice(0, 3).map((t) => (
            <span key={t.id} className="gp-hsl"><span className="gp-ell">{t.name}</span>: {t.suggestion!.say}</span>
          ))}
          {fixable.length > 3 && <span className="gp-hsl">and {fixable.length - 3} more</span>}
        </span>
        <span className="ld-row">
          <button type="button" className="ld-btn p sm" disabled={fix.isPending} onClick={() => fix.mutate({ organizationId: orgId, ids: fixable.map((t) => t.id) })}>Apply All</button>
          <button type="button" className="ld-btn sm" onClick={() => setSkipped(new Set(Array.from(skipped).concat(fixable.map((t) => t.id))))}>Skip</button>
        </span>
      </div>
    );
  };
  const sec = (label: string, n: number, extra?: React.ReactNode) => <div className="hm-sec"><span>{label} <span className="hm-n">{n}</span></span>{extra}</div>;
  const starred = new Set((fav.data ?? []).filter((f) => f.listId).map((f) => f.listId));
  const picked = d.projects.filter((p) => (which === "starred" ? starred.has(p.id) : which === "late" ? p.overdue > 0 : true));
  // A workspace with many lists shows the first few, so Home stays the same length in every workspace.
  const projects = allProjects ? picked : picked.slice(0, PROJECTS_SHOWN);
  const showEhr = ehrShows(d.ehr);
  const nothing = !dueToday.length && !d.week.length && !d.later.length && !undatedA.length;
  return (
    <div className="hm">
      <div className="hm-top">
        <div>
          <div className="hm-date">{fmtDay(d.today)}</div>
          <h1 className="ld-hl">{greeting()}{m?.first ? `, ${m.first}` : ""}</h1>
        </div>
        <div className="hm-meta">
          <select className="ld-in" style={{ width: 130 }} aria-label="Dates" value={range} onChange={(e) => setRange(e.target.value as Range)}>
            {(Object.keys(RANGE_TEXT) as Range[]).map((k) => <option key={k} value={k}>{RANGE_TEXT[k]}</option>)}
          </select>
          {m && <span>{m.completedCount} {m.completedCount === 1 ? "task" : "tasks"} completed</span>}
          {m && <span>{m.peopleWorking} {m.peopleWorking === 1 ? "person" : "people"} working</span>}
          <button type="button" className="ld-btn p hm-btn" onClick={onNewTask}>+ Task</button>
        </div>
      </div>
      {!!m?.aiNeed && (
        <div className="hm-ai">
          <b>AI team: {m.aiNeed} {m.aiNeed === 1 ? "needs" : "need"} you</b>
          <button type="button" className="ld-btn hm-btn" onClick={() => onPick({ scope: "ai" })}>Open</button>
        </div>
      )}
      <div className="hm-grid">
        <section className={`hm-card ${showEhr ? "" : "wide"}`} aria-label="My Tasks">
          <div className="hm-h">
            <h2 className="ld-hl">My Tasks</h2>
            <button type="button" className="ld-btn hm-btn" onClick={() => onPick({ scope: "mine" })}>Open</button>
          </div>
          <div className="hm-tabs" role="tablist" aria-label="My Tasks">
            <button type="button" role="tab" aria-selected={tab === "up"} className={tab === "up" ? "on" : ""} onClick={() => setTab("up")}>Upcoming</button>
            <button type="button" role="tab" aria-selected={tab === "over"} className={tab === "over" ? "on" : ""} onClick={() => setTab("over")}>Overdue{overdueN ? ` (${overdueN})` : ""}</button>
            {d.waiting.length > 0 && <button type="button" role="tab" aria-selected={tab === "wait"} className={tab === "wait" ? "on" : ""} onClick={() => setTab("wait")}>{`Waiting (${d.waiting.length})`}</button>}
            <button type="button" role="tab" aria-selected={tab === "done"} className={tab === "done" ? "on" : ""} onClick={() => setTab("done")}>Completed</button>
          </div>
          <div className="hm-list">
            {tab === "up" && (
              <>
                {dueToday.length > 0 && sec("Today", dueToday.length)}
                {dueToday.map((t) => row(t))}
                {d.week.length > 0 && sec("Next 7 Days", d.week.length)}
                {d.week.map((t) => row(t))}
                {d.later.length > 0 && sec("Later", d.later.length, <button type="button" className="gp-link" onClick={() => setLater((v) => !v)}>{later ? "Hide" : "Show"}</button>)}
                {later && d.later.map((t) => row(t))}
                {undatedA.length > 0 && sec("Needs a Date", undatedA.length)}
                {undatedA.map((a) => row({ ...asRow(a), time: a.time }, a.why === "No date" ? undefined : a.why))}
                {suggest(undatedA)}
                {nothing && (
                  <div className="hm-empty">
                    {overdueN ? `Nothing coming up. ${overdueN} overdue.` : `Nothing is assigned to you yet.${d.manager ? " Everyone's tasks are on All Tasks." : ""}`}
                  </div>
                )}
              </>
            )}
            {tab === "over" && (
              <>
                {overdueA.map((a) => row({ ...asRow(a), time: a.time }))}
                {lateToday.map((t) => row(t))}
                {suggest(overdueA)}
                {d.attentionTotal > d.attention.length && <button type="button" className="gp-addrow" onClick={() => onPick({ scope: "mine" })}>See all in My Tasks</button>}
                {!overdueN && <div className="hm-empty">Nothing is overdue.</div>}
              </>
            )}
            {tab === "wait" && (
              <>
                {d.waiting.map((t) => (
                  <div key={t.id} className="hm-row">
                    <span className="gp-ck" aria-hidden="true" />
                    <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
                      <b>{t.name}</b>
                      <span className="hm-sub gp-ell">{`Waiting on ${t.on.join(", ")}`}</span>
                    </button>
                    <span className="hm-when">{t.dueDate ? `Due ${fmtShort(t.dueDate)}` : ""}</span>
                    <button type="button" className="ld-btn hm-btn" onClick={() => onOpenTask(t.id)}>Open</button>
                  </div>
                ))}
              </>
            )}
            {tab === "done" && (
              <>
                {(m?.completed ?? []).map((t) => (
                  <div key={t.id} className="hm-row">
                    <span className="gp-ck on" aria-hidden="true">✓</span>
                    <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
                      <b>{t.name}</b>
                      <span className="hm-sub gp-ell">{t.listName}</span>
                    </button>
                    <span className="hm-when">{t.closedAt ? `Done ${fmtShort(new Date(t.closedAt).toLocaleDateString("en-CA"))}` : ""}</span>
                    <button type="button" className="ld-btn hm-btn" onClick={() => onOpenTask(t.id)}>Open</button>
                  </div>
                ))}
                {m && !m.completed.length && <div className="hm-empty">Nothing completed yet.</div>}
              </>
            )}
            <ErrorLine error={fix.error || up.error || more.error} />
          </div>
        </section>
        {showEhr && (
          <section className="hm-card" aria-label="LeadDash EHR Tasks">
            <EhrPanel orgId={orgId} ehr={d.ehr} onSetup={d.manager ? () => onPick({ scope: "team" }) : undefined} />
          </section>
        )}
        <section className="hm-card wide" aria-label="Projects">
          <div className="hm-h">
            <h2 className="ld-hl">Projects</h2>
            <select className="ld-in" style={{ width: 130 }} aria-label="Which Projects" value={which} onChange={(e) => setWhich(e.target.value as typeof which)}>
              <option value="all">All</option>
              <option value="starred">Starred</option>
              <option value="late">Running Late</option>
            </select>
          </div>
          <div className="hm-proj">
            {onNewList && <button type="button" onClick={onNewList}><i className="new" aria-hidden="true">+</i><span><b>New List</b></span></button>}
            {projects.map((p) => (
              <button key={p.id} type="button" onClick={() => onPick({ scope: "list", listId: p.id })}>
                <i style={{ background: p.folderColor ?? "#475569" }} aria-hidden="true">≡</i>
                <span>
                  <b className="gp-ell">{p.name}</b>
                  <span className={`hm-sub ${p.overdue ? "late" : ""}`}>{p.done} of {p.total} done{p.overdue ? `, ${p.overdue} late` : ""}</span>
                </span>
              </button>
            ))}
          </div>
          {picked.length > PROJECTS_SHOWN && (
            <div className="hm-pad" style={{ paddingTop: 0 }}>
              <button type="button" className="ld-btn hm-btn" aria-expanded={allProjects} onClick={() => setAllProjects((v) => !v)}>{allProjects ? "Show Fewer" : `Show All (${picked.length})`}</button>
            </div>
          )}
          {!projects.length && <div className="hm-empty">{which === "starred" ? "No starred lists." : which === "late" ? "No list is running late." : "No lists with tasks yet."}</div>}
        </section>
        {m?.manager && (
          <section className="hm-card" aria-label="Tasks I Assigned">
            <div className="hm-h">
              <h2 className="ld-hl">Tasks I Assigned</h2>
              <button type="button" className="ld-btn hm-btn" onClick={() => onPick({ scope: "all" })}>Open</button>
            </div>
            <div className="hm-list">
              {m.assigned.rows.map((t) => (
                <div key={t.id} className="hm-row three">
                  <span className="ld-row">{t.assignees.slice(0, 2).map((a) => <OwnerAvatar key={`${a.type}:${a.id}:${a.name}`} o={d.people.find((p) => p.type === a.type && p.id === a.id) ?? { type: "name", id: 0, name: a.name }} size={26} />)}</span>
                  <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
                    <b>{t.name}</b>
                    <span className="hm-sub gp-ell">{[t.assignees.map((a) => a.name.split(" ")[0]).join(", "), t.listName].filter(Boolean).join(" · ")}</span>
                  </button>
                  <span className={`hm-when ${t.dueDate && t.dueDate < d.today ? "late" : ""}`}>{t.dueDate ? fmtShort(t.dueDate) : "No date"}</span>
                </div>
              ))}
              {m.assigned.total > m.assigned.rows.length && <button type="button" className="gp-addrow" onClick={() => onPick({ scope: "all" })}>See all {m.assigned.total} on All Tasks</button>}
              {!m.assigned.rows.length && <div className="hm-empty">Nothing you gave to someone else is open.</div>}
            </div>
          </section>
        )}
        {m && <Note orgId={orgId} note={m.note} />}
      </div>
    </div>
  );
}
