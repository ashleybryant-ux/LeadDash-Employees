import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { Outputs } from "../types";

/**
 * Team Responsibilities, looking back (2026-12-23).
 *
 * TeamHistory: the History tab. One person and one month; a row per day and a
 * column per responsibility. Every mark opens that day's task window (where
 * comments are written), every column name opens the responsibility's page,
 * and Open lists the day in place.
 *
 * RespPage: a responsibility's own page. History (every day it was due, with
 * its recording link, feedback and comments, and a comment box in place), Log
 * (each entry) and Settings (read with Edit, then Save or Cancel).
 */

type Hist = Outputs["pj"]["teamHistory"];
type Resp = Outputs["pj"]["teamResp"];
type State = "done" | "late" | "missed" | "open";
const MARK: Record<State, string> = { done: "✓ Done", late: "▲ Late", missed: "✕ Missed", open: "Due Today" };
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function TeamHistory({ orgId, person, onPerson, onOpenTask, onOpenResp }: { orgId: number; person: number | null; onPerson: (id: number) => void; onOpenTask: (id: number) => void; onOpenResp: (taskId: number) => void }) {
  const [month, setMonth] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const q = trpc.pj.teamHistory.useQuery({ organizationId: orgId, personId: person, month }, { refetchInterval: 60_000, placeholderData: (prev) => prev });
  const d = q.data;
  if (!d)
    return (
      <>
        <ErrorLine error={q.error} />
        {q.isLoading && <p className="ld-muted">Loading</p>}
      </>
    );
  if (!d.people.length) return <div className="gp-hcard"><div className="gp-hempty">Nothing to look back on yet. Add a responsibility on the Responsibilities tab.</div></div>;
  const days = more ? d.days : d.days.slice(0, 10);
  return (
    <>
      <div className="rs-dfilters hs-filters">
        <label htmlFor="hs-who">Person</label>
        <select id="hs-who" className="ld-in" value={d.personId ?? ""} onChange={(e) => { onPerson(Number(e.target.value)); setOpen(null); }}>
          {d.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label htmlFor="hs-month">Month</label>
        <select id="hs-month" className="ld-in" value={d.month} onChange={(e) => { setMonth(e.target.value); setOpen(null); setMore(false); }}>
          {d.months.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
        </select>
        <span className="hs-grow" />
        <button type="button" className="ld-btn hs-print" onClick={() => window.print()}>Print</button>
      </div>
      <div className="rs-dcards">
        <div className="rs-dcard"><b>Days Worked</b><span className="ld-num">{d.cards.days}</span></div>
        <div className="rs-dcard"><b>Done On Time</b><span className="ld-num good">{d.cards.onTime} of {d.cards.decided}</span></div>
        <div className="rs-dcard"><b>Done Late</b><span className={`ld-num ${d.cards.late ? "warn" : ""}`}>{d.cards.late}</span></div>
        <div className="rs-dcard"><b>Missed</b><span className={`ld-num ${d.cards.missed ? "bad" : ""}`}>{d.cards.missed}</span></div>
      </div>
      {d.tasks.length > 0 && (
        <section className="rs-card" aria-label="By Task">
          <div className="hs-sum">
            <b>By Task, {d.months.find((m) => m.v === d.month)?.label}</b>
            {d.tasks.map((t) => (
              <div key={t.sid}>
                <button type="button" className="hs-link" onClick={() => onOpenResp(t.taskId)}>{t.name}</button>
                <span className="rs-dmini wide"><i style={{ width: `${t.of ? Math.round((t.done / t.of) * 100) : 0}%` }} /></span>
                <span>{t.done} of {t.of} days</span>
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="rs-card" aria-label="Days">
        {!d.days.length && <div className="gp-hempty">Nothing was due in this month.</div>}
        {d.days.length > 0 && (
          <div className="rs-scroll">
            <table className="rs-t hs-t">
              <thead>
                <tr>
                  <th>Day</th>
                  {d.tasks.map((t) => <th key={t.sid}><button type="button" className="hs-link" onClick={() => onOpenResp(t.taskId)}>{t.name}</button></th>)}
                  <th aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {days.map((day) => {
                  const on = open === day.ymd;
                  return (
                    <React.Fragment key={day.ymd}>
                      <tr className={on ? "open" : ""}>
                        <td><button type="button" className="hs-link" aria-expanded={on} onClick={() => setOpen(on ? null : day.ymd)}>{day.label}</button></td>
                        {d.tasks.map((t) => {
                          const c = day.cells[t.sid];
                          return <td key={t.sid}>{c ? <button type="button" className={`hs-mark ${c.state}`} aria-label={`${t.name}, ${day.label}: ${MARK[c.state as State]}. Open the task.`} onClick={() => onOpenTask(c.taskId)}>{MARK[c.state as State]}</button> : "Not due"}</td>;
                        })}
                        <td className="rs-dact"><button type="button" className="ld-btn" aria-expanded={on} onClick={() => setOpen(on ? null : day.ymd)}>{on ? "Close" : "Open"}</button></td>
                      </tr>
                      {on && (
                        <tr className="hs-open">
                          <td colSpan={d.tasks.length + 2}>
                            <div className="hs-det">
                              {d.tasks.map((t) => {
                                const c = day.cells[t.sid];
                                if (!c) return null;
                                return (
                                  <div key={t.sid}>
                                    <button type="button" className="hs-link" onClick={() => onOpenTask(c.taskId)}>{t.name}</button>
                                    <span className={c.state === "missed" ? "bad" : c.state === "late" ? "warn" : ""}>{c.line}</span>
                                    <span className="hs-acts">
                                      {c.link && <a className="ld-btn" href={c.link} target="_blank" rel="noreferrer">Open Link</a>}
                                      <button type="button" className="ld-btn" onClick={() => onOpenTask(c.taskId)}>Open Task</button>
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {d.days.length > 10 && !more && <div className="hs-foot"><button type="button" className="ld-btn hs-more" onClick={() => setMore(true)}>Show Earlier Days</button></div>}
      </section>
    </>
  );
}

const DAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY = ["S", "M", "T", "W", "T", "F", "S"];
const TIMES = Array.from({ length: 35 }, (_, i) => {
  const m = 5 * 60 + i * 30;
  const h = Math.floor(m / 60);
  return { v: `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, label: `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
});
const clock = (hm: string | null) => (hm ? TIMES.find((t) => t.v === hm)?.label ?? hm : "None");
const daysText = (d: number[]) => {
  const s = [...d].sort().join(",");
  if (s === "1,2,3,4,5") return "Monday to Friday";
  if (s === "0,1,2,3,4,5,6") return "Every day";
  return d.length ? [...d].sort().map((x) => DAY_NAME[x]).join(", ") : "No days";
};
const TELL: Record<string, string> = { missed: "When it's missed", done: "Each time it's done", both: "Both", none: "No" };
const goalText = (d: Resp) => {
  const r = d.row;
  if (r.goalType === "count") return `${r.count} a day`;
  if (r.goalType === "activity") return `${r.count} a day, logged in ${d.sourceName || "activity"}`;
  if (r.goalType === "link") return "Link each day";
  if (r.goalType === "file") return "File each day";
  if (r.goalType === "text") return "Update each day";
  return "Checkbox each day";
};

/** A day opened in place: notes, comments, and a box to add one. */
function DayOpen({ orgId, taskId, onOpenTask }: { orgId: number; taskId: number; onOpenTask: (id: number) => void }) {
  const utils = trpc.useUtils();
  const q = trpc.pj.teamDay.useQuery({ organizationId: orgId, taskId });
  const [text, setText] = React.useState("");
  const add = trpc.pj.comment.useMutation({ onSuccess: async () => { setText(""); await Promise.all([utils.pj.teamDay.invalidate(), utils.pj.teamResp.invalidate(), utils.pj.task.invalidate()]); } });
  const d = q.data;
  return (
    <div className="hs-day">
      <ErrorLine error={q.error} />
      {!d && q.isLoading && <span className="ld-muted">Loading</span>}
      {d && (
        <>
          {d.update && <div className="hs-note"><b>Update</b><span>{d.update}</span></div>}
          <div className="hs-note"><b>Notes</b><span>{d.notes || "No notes on this day."}</span></div>
          <div className="hs-note">
            <b>Comments</b>
            <span className="hs-cmts">
              {!d.comments.length && <span>No comments yet.</span>}
              {d.comments.map((c) => (
                <span key={c.id} className="hs-cmt"><b>{c.author}</b><small>{when(c.at)}</small><span>{c.body}</span></span>
              ))}
            </span>
          </div>
          <div className="hs-note">
            <label htmlFor={`hs-c-${taskId}`}>Add a Comment</label>
            <span className="hs-add">
              <textarea id={`hs-c-${taskId}`} className="ld-in" rows={2} placeholder="Write a comment. Type @ and a first name to tag someone." value={text} onChange={(e) => setText(e.target.value)} />
              <span className="ld-row">
                <button type="button" className="ld-btn p" disabled={!text.trim() || add.isPending} onClick={() => add.mutate({ organizationId: orgId, taskId, body: text, fileIds: [] })}>{add.isPending ? "Saving" : "Comment"}</button>
                <button type="button" className="ld-btn" onClick={() => onOpenTask(taskId)}>Open Task</button>
              </span>
            </span>
          </div>
          <ErrorLine error={add.error} />
        </>
      )}
    </div>
  );
}

export function RespPage({ orgId, taskId, people, goalOptions, onBack, onOpenTask, onOpenList }: { orgId: number; taskId: number; people: { id: number; name: string }[]; goalOptions: { v: string; label: string }[]; onBack: () => void; onOpenTask: (id: number) => void; onOpenList?: (listId: number) => void }) {
  const utils = trpc.useUtils();
  const [month, setMonth] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<"history" | "log" | "settings">("history");
  const [open, setOpen] = React.useState<number | null>(null);
  const [more, setMore] = React.useState(false);
  const [logging, setLogging] = React.useState(false);
  const [entry, setEntry] = React.useState("");
  const q = trpc.pj.teamResp.useQuery({ organizationId: orgId, taskId, month }, { refetchInterval: 60_000, placeholderData: (prev) => prev });
  const log = trpc.pj.teamLog.useMutation({ onSuccess: async () => { setEntry(""); setLogging(false); await Promise.all([utils.pj.teamResp.invalidate(), utils.pj.team.invalidate(), utils.pj.teamHistory.invalidate()]); } });
  const d = q.data;
  if (!d)
    return (
      <div className="rs-page">
        <div className="rs-head"><h1 className="ld-hl">Team Responsibilities</h1><button type="button" className="ld-btn hs-print" onClick={onBack}>Back</button></div>
        <ErrorLine error={q.error} />
        {q.isLoading && <p className="ld-muted">Loading</p>}
      </div>
    );
  const counted = d.goal !== null;
  const noun = d.row.goalType === "link" ? "Links" : d.row.goalType === "file" ? "Files" : d.row.goalType === "text" ? "Updates" : "Days Done";
  const max = Math.max(d.goal ?? 1, ...(d.chart ?? []).map((c) => c.n), 1);
  const days = more ? d.days : d.days.slice(0, 12);
  const cols = 5 + (counted ? 1 : 0) + (d.row.goalType === "link" || d.row.goalType === "file" ? 1 : 0);
  const hasLink = d.row.goalType === "link" || d.row.goalType === "file";
  return (
    <div className="rs-page">
      <div className="rp-crumb"><button type="button" className="hs-link" onClick={onBack}>Team Responsibilities</button> / {d.name}</div>
      <div className="rs-head">
        <h1 className="ld-hl">{d.name}</h1>
        <button type="button" className="ld-btn hs-print" onClick={onBack}>Back</button>
      </div>
      <div className="rp-meta">
        <span><b>{d.person?.name ?? "No one assigned"}</b></span>
        <span>{daysText(d.row.days)}</span>
        <span>{goalText(d)}</span>
        <span>Due {d.dueBy}</span>
        {d.ended && <span>Ended</span>}
      </div>
      <div className="tp-tabs rs-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "history"} className={tab === "history" ? "on" : ""} onClick={() => setTab("history")}>History</button>
        {d.log && <button type="button" role="tab" aria-selected={tab === "log"} className={tab === "log" ? "on" : ""} onClick={() => setTab("log")}>Log</button>}
        <button type="button" role="tab" aria-selected={tab === "settings"} className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>Settings</button>
      </div>
      {tab !== "settings" && (
        <div className="rs-dfilters hs-filters">
          <label htmlFor="rp-month">Month</label>
          <select id="rp-month" className="ld-in" value={d.month} onChange={(e) => { setMonth(e.target.value); setOpen(null); setMore(false); }}>
            {d.months.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
          </select>
          <span className="hs-grow" />
          {tab === "log" && d.log && <b>{d.log.length} {d.log.length === 1 ? "entry" : "entries"}</b>}
          {tab === "log" && d.row.goalType === "count" && <button type="button" className="ld-btn p hs-print" disabled={!d.canLog} title={d.canLog ? undefined : "Nothing is open for today."} onClick={() => setLogging(true)}>Log Entry</button>}
          {tab === "log" && d.row.goalType === "activity" && d.sourceListId && onOpenList && <button type="button" className="ld-btn hs-more" onClick={() => onOpenList(d.sourceListId!)}>Open {d.sourceName}</button>}
          {tab === "history" && <button type="button" className="ld-btn hs-print" onClick={() => window.print()}>Print</button>}
        </div>
      )}
      {tab === "history" && (
        <>
          <div className="rs-dcards">
            <div className="rs-dcard"><b>{counted ? "Total" : noun}{d.month === "all" ? "" : " This Month"}</b><span className="ld-num">{d.cards.total}</span></div>
            <div className="rs-dcard"><b>Days Done On Time</b><span className="ld-num good">{d.cards.onTime} of {d.cards.decided}</span></div>
            <div className="rs-dcard"><b>Done Late</b><span className={`ld-num ${d.cards.late ? "warn" : ""}`}>{d.cards.late}</span></div>
            <div className="rs-dcard"><b>Missed</b><span className={`ld-num ${d.cards.missed ? "bad" : ""}`}>{d.cards.missed}</span></div>
          </div>
          {d.chart && d.chart.length > 0 && (
            <section className="rs-card" aria-label="Each Day">
              <div className="rp-chart">
                <b>{d.name} Each Day</b>
                <div className="rs-scroll">
                  <div className="rp-bars" style={{ gridTemplateColumns: `repeat(${d.chart.length}, minmax(44px, 1fr))` }}>
                    {d.chart.map((c, i) => (
                      <div key={i}><b>{c.n}</b><i className={c.short ? "miss" : ""} style={{ height: `${Math.max(6, Math.round((c.n / max) * 100))}px` }} /><span>{c.label}</span></div>
                    ))}
                  </div>
                </div>
                <span>Goal: {d.goal} a day</span>
              </div>
            </section>
          )}
          <section className="rs-card" aria-label="Days">
            {!d.days.length && <div className="gp-hempty">Nothing was due in this month.</div>}
            {d.days.length > 0 && (
              <div className="rs-scroll">
                <table className="rs-t hs-t">
                  <thead><tr><th>Day</th><th>Result</th>{counted && <th>Count</th>}<th>Completed</th><th>Feedback</th>{hasLink && <th>{d.row.goalType === "file" ? "File" : "Recording"}</th>}<th aria-label="Open" /></tr></thead>
                  <tbody>
                    {days.map((x) => {
                      const on = open === x.taskId;
                      return (
                        <React.Fragment key={x.taskId}>
                          <tr className={on ? "open" : ""}>
                            <td><button type="button" className="hs-link" onClick={() => onOpenTask(x.taskId)}>{x.label}</button></td>
                            <td><button type="button" className={`hs-mark ${x.state}`} aria-label={`${x.label}: ${MARK[x.state as State]}. Open the task.`} onClick={() => onOpenTask(x.taskId)}>{MARK[x.state as State]}</button></td>
                            {counted && <td>{x.have} of {x.need}</td>}
                            <td>{x.completed}</td>
                            <td>{x.feedback}{x.comments > 0 && <button type="button" className="hs-link hs-cn" onClick={() => setOpen(on ? null : x.taskId)}>{x.comments} {x.comments === 1 ? "comment" : "comments"}</button>}</td>
                            {hasLink && <td className="rs-dact">{x.link && <a className="ld-btn" href={x.link} target="_blank" rel="noreferrer">Open Link</a>}</td>}
                            <td className="rs-dact"><button type="button" className="ld-btn" aria-expanded={on} onClick={() => setOpen(on ? null : x.taskId)}>{on ? "Close" : "Open"}</button></td>
                          </tr>
                          {on && <tr className="hs-open"><td colSpan={cols}><DayOpen orgId={orgId} taskId={x.taskId} onOpenTask={onOpenTask} /></td></tr>}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {d.days.length > 12 && !more && <div className="hs-foot"><button type="button" className="ld-btn hs-more" onClick={() => setMore(true)}>Show Earlier Days</button></div>}
          </section>
        </>
      )}
      {tab === "log" && d.log && (
        <section className="rs-card" aria-label="Log">
          {logging && (
            <div className="hs-logadd">
              <label htmlFor="rp-entry">What are you logging?</label>
              <input id="rp-entry" className="ld-in" maxLength={500} value={entry} onChange={(e) => setEntry(e.target.value)} />
              <button type="button" className="ld-btn" onClick={() => { setLogging(false); setEntry(""); }}>Cancel</button>
              <button type="button" className="ld-btn p" disabled={!entry.trim() || log.isPending} onClick={() => log.mutate({ organizationId: orgId, taskId: d.taskId, text: entry })}>{log.isPending ? "Saving" : "Save"}</button>
            </div>
          )}
          <ErrorLine error={log.error} />
          {!d.log.length && <div className="gp-hempty">Nothing logged in this month.</div>}
          {d.log.length > 0 && (
            <div className="rs-scroll">
              <table className="rs-t hs-t">
                <thead><tr><th>Day</th><th>Time</th><th>Entry</th><th aria-label="Open" /></tr></thead>
                <tbody>
                  {d.log.map((e, i) => (
                    <tr key={`${e.taskId}-${i}`}>
                      <td><b>{e.label}</b></td>
                      <td>{e.time}</td>
                      <td className="hs-wrap"><button type="button" className="hs-link" onClick={() => onOpenTask(e.taskId)}>{e.text}</button></td>
                      <td className="rs-dact"><button type="button" className="ld-btn" onClick={() => onOpenTask(e.taskId)}>Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {tab === "settings" && <Settings d={d} people={people} goalOptions={goalOptions} />}
    </div>
  );
}

type Row = Resp["row"];
const goalValue = (r: Pick<Row, "goalType" | "source">) => (r.goalType === "activity" && r.source ? `activity:${r.source.listId}:${r.source.value}` : r.goalType);

/** Read with Edit; Edit opens the fields with Save and Cancel. */
function Settings({ d, people, goalOptions }: { d: Resp; people: { id: number; name: string }[]; goalOptions: { v: string; label: string }[] }) {
  const utils = trpc.useUtils();
  const [f, setF] = React.useState<Row | null>(null);
  const save = trpc.pj.saveTeam.useMutation({ onSuccess: async () => { setF(null); await Promise.all([utils.pj.teamResp.invalidate(), utils.pj.team.invalidate(), utils.pj.teamHistory.invalidate(), utils.pj.home.invalidate(), utils.pj.view.invalidate()]); } });
  const r = d.row;
  const numbered = (x: Row) => x.goalType === "count" || x.goalType === "activity";
  const setGoal = (v: string) => {
    const m = /^activity:(\d+):(Comment|Post|Reply)$/.exec(v);
    setF((x) => (x ? (m ? { ...x, goalType: "activity", source: { listId: Number(m[1]), value: m[2] } } : { ...x, goalType: v as Row["goalType"], source: null }) : x));
  };
  if (!f)
    return (
      <section className="rs-card" aria-label="Settings">
        <div className="rp-set-h"><b>Settings</b><button type="button" className="ld-btn p hs-print" disabled={d.ended} onClick={() => setF(r)}>Edit</button></div>
        <div className="rp-set">
          <b>Name</b><span>{r.name}</span>
          <b>Assigned To</b><span>{d.person?.name ?? "No one"}</span>
          <b>Daily Goal</b><span>{goalText(d)}</span>
          <b>Days</b><span>{daysText(r.days)}</span>
          <b>Due By</b><span>{clock(r.dueBy)}</span>
          <b>Reminder</b><span>{clock(r.remindAt)}</span>
          <b>Tell Me</b><span>{TELL[r.tell] ?? "No"}</span>
        </div>
        {d.ended && <div className="rs-foot ld-small">This responsibility has ended. Its history stays here.</div>}
      </section>
    );
  const opts = goalOptions.some((o) => o.v === goalValue(f)) ? goalOptions : [...goalOptions, { v: goalValue(f), label: "Current goal" }];
  return (
    <section className="rs-card" aria-label="Settings">
      <div className="rp-set-h">
        <b>Settings</b>
        <span className="ld-row">
          <button type="button" className="ld-btn hs-print" onClick={() => setF(null)}>Cancel</button>
          <button type="button" className="ld-btn p hs-print" disabled={!f.name.trim() || !f.days.length || save.isPending} onClick={() => save.mutate({ rows: [{ orgId: f.orgId, taskId: f.taskId, name: f.name, userId: f.userId, goalType: f.goalType, count: numbered(f) ? Math.max(1, f.count) : 1, source: f.goalType === "activity" ? (f.source as { listId: number; value: "Comment" | "Post" | "Reply" } | null) : null, days: f.days, dueBy: f.dueBy, remindAt: f.remindAt, tell: f.tell }] })}>{save.isPending ? "Saving" : "Save"}</button>
        </span>
      </div>
      <div className="rp-set edit">
        <label htmlFor="rp-name">Name</label><input id="rp-name" className="ld-in xs" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <label htmlFor="rp-who">Assigned To</label>
        <select id="rp-who" className="ld-in xs" value={f.userId} onChange={(e) => setF({ ...f, userId: Number(e.target.value) })}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <label htmlFor="rp-goal">Daily Goal</label>
        <span className="ld-row">
          {numbered(f) && <input className="ld-in xs" style={{ width: 70 }} aria-label="How Many" inputMode="numeric" value={f.count} onChange={(e) => setF({ ...f, count: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })} />}
          <select id="rp-goal" className="ld-in xs" value={goalValue(f)} onChange={(e) => setGoal(e.target.value)}>{opts.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}</select>
        </span>
        <b>Days</b>
        <span className="rs-days" role="group" aria-label="Days">
          {DAY.map((x, i) => {
            const on = f.days.includes(i);
            return <button key={i} type="button" aria-pressed={on} aria-label={DAY_NAME[i]} className={on ? "on" : ""} onClick={() => setF({ ...f, days: on ? f.days.filter((y) => y !== i) : [...f.days, i].sort() })}>{x}</button>;
          })}
        </span>
        <label htmlFor="rp-due">Due By</label>
        <select id="rp-due" className="ld-in xs" value={f.dueBy} onChange={(e) => setF({ ...f, dueBy: e.target.value })}>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select>
        <label htmlFor="rp-rem">Reminder</label>
        <select id="rp-rem" className="ld-in xs" value={f.remindAt ?? ""} onChange={(e) => setF({ ...f, remindAt: e.target.value || null })}><option value="">None</option>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select>
        <label htmlFor="rp-tell">Tell Me</label>
        <select id="rp-tell" className="ld-in xs" value={f.tell} onChange={(e) => setF({ ...f, tell: e.target.value as Row["tell"] })}>
          <option value="missed">When it's missed</option><option value="done">Each time it's done</option><option value="both">Both</option><option value="none">No</option>
        </select>
      </div>
      <ErrorLine error={save.error} />
    </section>
  );
}
