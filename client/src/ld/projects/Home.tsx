import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { fmtAt, OwnerAvatar } from "../goals/shared";
import { dueText } from "./bits";
import { FieldInput } from "./fields";
import { EhrTeam, EhrToday, EhrWeek } from "./EhrDay";
import { repeatText } from "./TaskModal";
import type { Outputs } from "../types";
import type { Where } from "../pages/Projects";

/**
 * Home, the landing page of Projects: the signed-in person's own tasks (what
 * needs them, with Nora's fix ready to apply, then by when), each with Find
 * time to put it on their calendar, what each AI employee is on, and each
 * project's health. Everyone's tasks are on All tasks for owners and admins.
 */
type HomeOut = Outputs["pj"]["home"];
type Row = HomeOut["todayTasks"][number];

const HEALTH_TEXT = { on: "On track", risk: "At risk", off: "Off track", done: "Done" } as const;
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

/**
 * My Day, the top of Home: today's tasks for the signed-in person as cards,
 * with a daily task that needs a link or file biggest and asking for it right
 * on the card, and how many are done (Option B, 2026-12-18).
 */
function MyDay({ orgId, d, onOpenTask, onPick, doneStatus, openStatus, canEdit }: { orgId: number; d: HomeOut; onOpenTask: (id: number) => void; onPick: (w: Where) => void; doneStatus: (listId: number) => { name: string } | null; openStatus: (listId: number) => { name: string } | null; canEdit: (listId: number) => boolean }) {
  const utils = trpc.useUtils();
  const refresh = () => Promise.all([utils.pj.home.invalidate(), utils.pj.view.invalidate(), utils.pj.task.invalidate()]);
  const up = trpc.pj.update.useMutation({ onSuccess: refresh });
  const start = trpc.pj.start.useMutation({ onSuccess: refresh });
  const rank = (t: Row) => (t.closed ? 2 : t.required.length || t.goal ? 0 : 1);
  const all = [...d.todayTasks].sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || a.id - b.id);
  // LeadDash EHR tasks (EhrDay.tsx) count toward the day with the person's own.
  const ehr = d.ehr;
  const ehrN = ehr.cards.length + (ehr.toAnswer ? 1 : 0);
  const total = all.length + ehrN;
  const done = all.filter((t) => t.closed).length + ehr.cards.filter((c) => c.done).length;
  // Goals counted from the same activity list (Facebook comments and posts) share one card.
  const groups = new Map<number, Row[]>();
  for (const t of all) if (t.goal?.type === "activity" && t.goal.listId && !t.closed) groups.set(t.goal.listId, [...(groups.get(t.goal.listId) ?? []), t]);
  const grouped = new Set(Array.from(groups.values()).flat().map((t) => t.id));
  const cards = all.filter((t) => !grouped.has(t.id));
  const groupCard = (listId: number, ts: Row[]) => {
    const first = ts[0].name.split(" ")[0];
    const shared = ts.every((t) => t.name.split(" ")[0] === first) && ts.length > 1;
    const label = (t: Row) => (shared ? t.name.split(" ").slice(1).join(" ") : ts.length === 1 ? "Today" : t.name);
    const title = shared ? `${first} ${ts.map(label).join(" and ")}` : ts.map((t) => t.name).join(" and ");
    const lefts = ts.map((t) => t.goal?.left).filter(Boolean);
    return (
      <article key={`g${listId}`} className="gp-md-card big">
        <span className="gp-md-meta">{ts[0].repeat ? `⟳ ${repeatShort(ts[0].repeat)}` : ts[0].listName}</span>
        <span className="gp-md-name ld-hl">{title}</span>
        {ts.map((t) => (
          <div key={t.id} className="gp-md-goal">
            <span>{label(t)}</span>
            <span className="gp-md-gbar"><i className={t.goal!.have >= t.goal!.need ? "met" : ""} style={{ width: `${Math.min(100, Math.round((t.goal!.have / t.goal!.need) * 100))}%` }} /></span>
            <span>{t.goal!.have} of {t.goal!.need}{t.goal!.have >= t.goal!.need ? " ✓" : ""}</span>
          </div>
        ))}
        {lefts.length > 0 && <span className="gp-md-left">{lefts.join(" ")}</span>}
        <div className="gp-md-acts">
          <button type="button" className="ld-btn p gp-md-btn" onClick={() => onPick({ scope: "activity", listId, log: true })}>Log a Post</button>
          <button type="button" className="ld-btn gp-md-btn" onClick={() => onPick({ scope: "activity", listId })}>Open List</button>
        </div>
      </article>
    );
  };
  return (
    <section className="gp-md" aria-label="My Day">
      <div className="gp-md-h">
        <div>
          <span className="ld-small gp-md-crumb">My Day</span>
          <h1 className="ld-hl gp-md-date">{fmtDay(d.today)}</h1>
        </div>
        {total > 0 && (
          <div className="gp-md-prog">
            <b>{done} of {total} Done</b>
            <span className="gp-md-bar" aria-hidden="true"><i style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>
          </div>
        )}
      </div>
      {!total ? (
        <div className="gp-hcard"><div className="gp-hempty">Nothing due today.</div></div>
      ) : (
        <div className="gp-md-grid">
          {ehr.cards.length > 0 && <div className="gp-eh-sec">Today, in order</div>}
          <EhrToday orgId={orgId} ehr={ehr} />
          {Array.from(groups.entries()).map(([listId, ts]) => groupCard(listId, ts))}
          {cards.map((t) => {
            const late = !t.closed && t.dueDate && t.dueDate < d.today;
            const fin = doneStatus(t.listId);
            const back = openStatus(t.listId);
            const big = !t.closed && (t.required.length > 0 || !!t.goal);
            const counting = !t.closed && t.goal;
            const meta = [t.repeat ? `⟳ ${repeatShort(t.repeat)}` : t.listName, late ? `Late, due ${fmtShort(t.dueDate!)}` : t.time && !t.closed ? t.time.text : ""].filter(Boolean).join(" · ");
            return (
              <article key={t.id} className={`gp-md-card ${big ? "big" : ""} ${t.closed ? "done" : ""}`}>
                <span className={`gp-md-meta ${late ? "late" : ""}`}>{meta}</span>
                <button type="button" className="gp-md-name ld-hl" onClick={() => onOpenTask(t.id)}>{t.name}</button>
                {t.closed ? (
                  <span className="gp-md-ok"><span className="gp-md-sq" />{t.startedAt ? `Started ${clock(t.startedAt)} · ` : ""}Complete{t.closedAt ? ` at ${clock(t.closedAt)}` : ""}</span>
                ) : big ? (
                  <>
                    <CardFields key={`${t.id}:${JSON.stringify(t.fields)}`} orgId={orgId} t={t} onSaved={refresh} />
                    {counting && (
                      <div className="gp-md-goal">
                        <span>Today</span>
                        <span className="gp-md-gbar"><i className={t.goal!.have >= t.goal!.need ? "met" : ""} style={{ width: `${Math.min(100, Math.round((t.goal!.have / t.goal!.need) * 100))}%` }} /></span>
                        <span>{t.goal!.have} of {t.goal!.need}</span>
                      </div>
                    )}
                    {t.missing.length > 0 && <span className="gp-md-need">Add the {t.missing.join(" or ")} to complete this task.</span>}
                    {counting && t.goal!.left && <span className="gp-md-left">{t.goal!.left}</span>}
                  </>
                ) : null}
                {!t.closed && t.startedAt && <span className="gp-eh-note">Started {clock(t.startedAt)}</span>}
                {big && t.last && (
                  <span className="ld-small gp-md-last">Last one: <a className="gp-link" href={t.last.url} target="_blank" rel="noreferrer">{fmtShort(t.last.dueDate)}</a></span>
                )}
                <div className="gp-md-acts">
                  {t.closed ? (
                    <>
                      <button type="button" className="ld-btn gp-md-btn" onClick={() => onOpenTask(t.id)}>Open</button>
                      <button type="button" className="ld-btn gp-md-btn" disabled={!back || !canEdit(t.listId) || up.isPending} onClick={() => back && up.mutate({ organizationId: orgId, id: t.id, patch: { status: back.name } })}>Undo</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="ld-btn p gp-md-btn" disabled={!fin || !canEdit(t.listId) || t.missing.length > 0 || !!t.goal?.left || up.isPending} onClick={() => fin && up.mutate({ organizationId: orgId, id: t.id, patch: { status: fin.name } })}>Mark Complete</button>
                      {!t.startedAt && <button type="button" className="ld-btn gp-md-btn" disabled={!canEdit(t.listId) || start.isPending} onClick={() => start.mutate({ organizationId: orgId, id: t.id })}>Start</button>}
                      <button type="button" className="ld-btn gp-md-btn" onClick={() => onOpenTask(t.id)}>Open</button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
          <EhrWeek orgId={orgId} ehr={ehr} />
        </div>
      )}
      <ErrorLine error={up.error} />
    </section>
  );
}

export function HomePage({ orgId, onOpenTask, onPick, onNewTask }: { orgId: number; onOpenTask: (id: number) => void; onPick: (w: Where) => void; onNewTask: () => void }) {
  const utils = trpc.useUtils();
  const h = trpc.pj.home.useQuery({ organizationId: orgId }, { refetchInterval: 30_000 });
  const refresh = () => Promise.all([utils.pj.home.invalidate(), utils.pj.view.invalidate(), utils.pj.tree.invalidate(), utils.pj.task.invalidate()]);
  const up = trpc.pj.update.useMutation({ onSuccess: refresh });
  const fix = trpc.pj.fixAttention.useMutation({ onSuccess: refresh });
  const [skipped, setSkipped] = React.useState<Set<number>>(new Set());
  const [later, setLater] = React.useState(false);
  const [weekAll, setWeekAll] = React.useState(false);
  const [finding, setFinding] = React.useState<number | null>(null);
  const settings = trpc.pj.findTimeSettings.useQuery({ organizationId: orgId });
  const d = h.data;
  if (!d)
    return (
      <div className="gp-home">
        <ErrorLine error={h.error} />
        {h.isLoading && <p className="ld-muted">Loading</p>}
      </div>
    );
  const doneStatus = (listId: number) => {
    const l = d.lists.find((x) => x.id === listId);
    return l?.statuses.find((s) => s.type === "done") ?? l?.statuses.find((s) => s.type === "closed") ?? null;
  };
  const openStatus = (listId: number) => d.lists.find((x) => x.id === listId)?.statuses.find((s) => s.type !== "done" && s.type !== "closed") ?? null;
  const canEdit = (listId: number) => {
    const lv = d.lists.find((x) => x.id === listId)?.level;
    return lv === "edit" || lv === "full";
  };
  const row = (t: Row, attention?: HomeOut["attention"][number]) => {
    const late = t.dueDate && t.dueDate < d.today && !t.closed;
    const done = doneStatus(t.listId);
    const back = openStatus(t.listId);
    const time = t.time;
    const isFinding = finding === t.id;
    const timeDay = time && time.day !== d.today ? dueText(time.day, d.today) : null;
    return (
      <React.Fragment key={t.id}>
        <div className={`gp-hrw ${t.closed ? "done" : ""}`} role="button" tabIndex={0} onClick={() => onOpenTask(t.id)} onKeyDown={(e) => e.key === "Enter" && onOpenTask(t.id)}>
          <button type="button" className={`gp-ck ${t.closed ? "on" : ""}`} aria-label={t.closed ? `${t.name} is done` : `Mark ${t.name} done`} disabled={t.closed || !done || !canEdit(t.listId) || up.isPending} onClick={(e) => { e.stopPropagation(); if (done) up.mutate({ organizationId: orgId, id: t.id, patch: { status: done.name } }); }}>{t.closed ? "✓" : ""}</button>
          <span className="gp-hrn">
            <span className="gp-ell">{t.name}</span>
            <span className="gp-chip">{t.listName}</span>
            {attention && <span className="gp-chip warn">{attention.why}</span>}
          </span>
          <span className={`gp-hrd ${late ? "late" : t.dueDate === d.today ? "now" : ""}`}>
            {t.dueDate ? dueText(t.dueDate, d.today) : <span className="ld-muted">No date</span>}
            {t.closed ? <span className="gp-slot">Done</span> : time && <span className="gp-slot">{timeDay ? `${timeDay}, ` : ""}{time.text}</span>}
            {!t.closed && time?.movedFrom && <span className="gp-moved">Moved from {time.movedFrom}, not done</span>}
          </span>
          {t.closed ? (
            <button type="button" className="ld-btn gp-hbtn" disabled={!back || !canEdit(t.listId) || up.isPending} onClick={(e) => { e.stopPropagation(); if (back) up.mutate({ organizationId: orgId, id: t.id, patch: { status: back.name } }); }}>Undo</button>
          ) : (
            <button type="button" className="ld-btn gp-hbtn" aria-expanded={isFinding} onClick={(e) => { e.stopPropagation(); setFinding(isFinding ? null : t.id); }}>{isFinding ? "Close" : time ? "Change time" : "Find time"}</button>
          )}
        </div>
        {isFinding && <FindTime orgId={orgId} taskId={t.id} hasTime={!!time} defaultMinutes={settings.data?.minutes ?? 60} onDone={() => setFinding(null)} />}
      </React.Fragment>
    );
  };
  const need = d.attention.filter((t) => !skipped.has(t.id));
  const fixable = need.filter((t) => t.suggestion);
  const week = weekAll ? d.week : d.week.slice(0, 5);
  return (
    <div className="gp-homewrap">
    <MyDay orgId={orgId} d={d} onOpenTask={onOpenTask} onPick={onPick} doneStatus={doneStatus} openStatus={openStatus} canEdit={canEdit} />
    <EhrTeam orgId={orgId} ehr={d.ehr} />
    <div className="gp-home">
      <div className="gp-home-l">
        {need.length > 0 && (
          <section className="gp-hcard attn" aria-label="Needs Attention">
            <div className="gp-hch">
              <b>Needs attention <span className="ld-muted">{d.attentionTotal}</span></b>
              <span className="ld-small ld-muted">Your tasks with no date, past due, or moved 3 times</span>
            </div>
            {need.map((t) => row({ ...t, closed: false, closedAt: null, startedAt: null, repeat: null, fields: {}, required: [], missing: [], last: null, goal: null }, t))}
            {fixable.length > 0 && (
              <div className="gp-hsug">
                <span style={{ minWidth: 0 }}>
                  <b>Nora suggests</b>
                  {fixable.slice(0, 3).map((t) => (
                    <span key={t.id} className="gp-hsl"><span className="gp-ell">{t.name}</span>: {t.suggestion!.say}</span>
                  ))}
                  {fixable.length > 3 && <span className="gp-hsl ld-muted">and {fixable.length - 3} more</span>}
                </span>
                <span className="ld-row">
                  <button type="button" className="ld-btn p sm" disabled={fix.isPending} onClick={() => fix.mutate({ organizationId: orgId, ids: fixable.map((t) => t.id) })}>Apply All</button>
                  <button type="button" className="ld-btn sm" onClick={() => setSkipped(new Set(Array.from(skipped).concat(fixable.map((t) => t.id))))}>Skip</button>
                </span>
              </div>
            )}
            {d.attentionTotal > d.attention.length && (
              <button type="button" className="gp-addrow" onClick={() => onPick({ scope: "mine" })}>See all {d.attentionTotal} in My tasks</button>
            )}
            <ErrorLine error={fix.error || up.error} />
          </section>
        )}
        <section className="gp-hcard" aria-label="Next 7 Days">
          <div className="gp-hch"><b>Next 7 days <span className="ld-muted">{d.week.length}</span></b></div>
          {d.week.length ? week.map((t) => row(t)) : <div className="gp-hempty">Nothing else due in the next 7 days.</div>}
          {d.week.length > 5 && <button type="button" className="gp-addrow" onClick={() => setWeekAll((v) => !v)}>{weekAll ? "Show fewer" : `${d.week.length - 5} more`}</button>}
        </section>
        <section className="gp-hcard" aria-label="Later">
          <div className="gp-hch">
            <b>Later <span className="ld-muted">{d.later.length}</span>{d.undated > 0 && <span className="ld-small ld-muted"> · {d.undated} with no date</span>}</b>
            <button type="button" className="gp-link" onClick={() => setLater((v) => !v)}>{later ? "Collapse" : "Show"}</button>
          </div>
          {later && (d.later.length ? d.later.map((t) => row(t)) : <div className="gp-hempty">Nothing further out.</div>)}
        </section>
        {!d.todayTasks.length && !d.week.length && !d.later.length && !need.length && (
          <div className="gp-hempty" style={{ textAlign: "center" }}>
            Nothing is assigned to you yet.{d.manager ? " Everyone's tasks are on All tasks." : ""} <button type="button" className="gp-link" onClick={onNewTask}>+ Task</button>
          </div>
        )}
      </div>
      <div className="gp-home-r">
        <section className="gp-hcard" aria-label="AI Team Today">
          <div className="gp-hch"><b>AI team today</b></div>
          {d.team.filter((e) => e.active).map((e) => (
            <div key={e.id} className="gp-hteam">
              <OwnerAvatar o={{ type: "employee", id: e.id, name: e.name, avatarUrl: e.avatar, kind: e.kind }} size={30} />
              <span style={{ minWidth: 0 }}>
                <b>{e.name}</b>
                <span className="gp-hline">{e.taskId ? <button type="button" className="gp-link" style={{ textAlign: "left" }} onClick={() => onOpenTask(e.taskId!)}>{e.line}</button> : e.line}</span>
                <span className="ld-small ld-muted">{e.working ? "Working now" : e.at ? fmtAt(e.at) : ""}</span>
              </span>
            </div>
          ))}
          {d.team.some((e) => !e.active) && <div className="gp-hempty">{d.team.filter((e) => !e.active).length} {d.team.some((e) => e.active) ? "others have" : "employees have"} nothing in Projects yet today.</div>}
          {!d.team.length && <div className="gp-hempty">No AI employees yet.</div>}
        </section>
        <section className="gp-hcard" aria-label="Projects">
          <div className="gp-hch">
            <b>Projects</b>
            <span className="ld-small ld-muted">
              {(["on", "risk", "off"] as const).map((k) => ({ k, n: d.projects.filter((p) => p.health === k).length })).filter((x) => x.n).map((x) => `${HEALTH_TEXT[x.k].toLowerCase()} ${x.n}`).join(" · ")}
            </span>
          </div>
          {d.projects.map((p) => (
            <button key={p.id} type="button" className="gp-hproj" onClick={() => onPick({ scope: "list", listId: p.id })}>
              <span className="gp-fi" style={{ background: p.folderColor ?? "#475569" }} />
              <span className="gp-hpn">
                <span className="gp-ell">{p.name}</span>
                {p.due && <span className="ld-small ld-muted">{dueText(p.due, d.today)}</span>}
              </span>
              <span className="gp-hbar" aria-label={`${p.done} of ${p.total} done`}><i style={{ width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%`, background: p.health === "off" ? "var(--ld-red)" : p.health === "risk" ? "var(--ld-warn)" : "var(--ld-accent)" }} /></span>
              <span className={`gp-health ${p.health}`}>{HEALTH_TEXT[p.health]}</span>
            </button>
          ))}
          {!d.projects.length && <div className="gp-hempty">No lists with tasks yet.</div>}
        </section>
      </div>
    </div>
    </div>
  );
}
