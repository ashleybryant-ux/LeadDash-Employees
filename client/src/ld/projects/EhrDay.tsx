import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { useAuth } from "@/_core/hooks/useAuth";
import type { Outputs } from "../types";

/**
 * LeadDash EHR tasks on My Day (2026-12-21): a card for each kind of work
 * waiting in LeadDash EHR, with a count and the time it is due. Open drops
 * the list down in place; each line opens the place in LeadDash EHR where it
 * is done. The calendar card shows the next day's sessions with any long gap
 * marked, and asks the person whose calendar it is before it can be completed.
 */
type Ehr = Outputs["pj"]["home"]["ehr"];
type Card = Ehr["cards"][number];

const openEhr = (url: string) => window.open(url, "_blank", "noopener");
const clockOf = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function Sched({ days }: { days: NonNullable<Card["sched"]> }) {
  return (
    <>
      {days.map((d) => (
        <React.Fragment key={d.label}>
          <span className="gp-eh-day">{d.label}</span>
          <div className="gp-eh-sched">
            {d.rows.map((r, i) => (
              <div key={i} className={r.gap ? "gap" : ""}><span>{r.time}</span><span>{r.text}</span></div>
            ))}
          </div>
        </React.Fragment>
      ))}
    </>
  );
}

/**
 * A task's notes and comments, the way a task in a project has them: notes
 * read-only with Edit (then Save or Cancel, with the due time beside them),
 * and a comment thread anyone who works or manages the tasks can add to.
 */
function CardTalk({ orgId, c, onChange }: { orgId: number; c: Card; onChange: () => void }) {
  const { user } = useAuth();
  const [draft, setDraft] = React.useState<{ notes: string; due: string } | null>(null);
  const [text, setText] = React.useState("");
  const save = trpc.pj.ehrNotes.useMutation({ onSuccess: () => { setDraft(null); onChange(); } });
  const add = trpc.pj.ehrComment.useMutation({ onSuccess: () => { setText(""); onChange(); } });
  const del = trpc.pj.ehrUncomment.useMutation({ onSuccess: onChange });
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div className="gp-eh-talk">
      <div className="ld-between">
        <b>Notes</b>
        {draft ? (
          <span className="ld-row">
            <button type="button" className="ld-btn sm" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="ld-btn p sm" disabled={save.isPending} onClick={() => save.mutate({ organizationId: orgId, card: c.key, notes: draft.notes, due: draft.due })}>Save</button>
          </span>
        ) : (
          <button type="button" className="ld-btn sm" onClick={() => setDraft({ notes: c.notes, due: c.dueHm })}>Edit</button>
        )}
      </div>
      {draft ? (
        <>
          <textarea className="ld-ta" rows={3} maxLength={4000} aria-label="Notes" value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
          <label className="gp-eh-due"><span>Due</span><input type="time" className="ld-in xs" value={draft.due} onChange={(e) => setDraft({ ...draft, due: e.target.value })} /></label>
        </>
      ) : (
        <div className="gp-eh-notes">{c.notes || "No notes yet."}</div>
      )}
      <b>{c.comments.length ? `Comments (${c.comments.length})` : "Comments"}</b>
      {c.comments.map((m) => (
        <div key={m.id} className="gp-eh-cm">
          <span><b>{m.by}</b>{` · ${when(m.at)}`}</span>
          <div>{m.text}</div>
          {m.byId === user?.id && <button type="button" className="ld-btn sm" disabled={del.isPending} onClick={() => del.mutate({ organizationId: orgId, card: c.key, id: m.id })}>Delete</button>}
        </div>
      ))}
      <div className="gp-eh-add">
        <textarea className="ld-ta" rows={2} maxLength={2000} aria-label="Write a comment" placeholder="Write a comment" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="button" className="ld-btn p sm" disabled={!text.trim() || add.isPending} onClick={() => add.mutate({ organizationId: orgId, card: c.key, text })}>Comment</button>
      </div>
      <ErrorLine error={save.error ?? add.error ?? del.error} />
    </div>
  );
}

function EhrCard({ orgId, c, zone, view, startOpen, onClose }: { orgId: number; c: Card; zone: string; view?: boolean; startOpen?: boolean; onClose?: () => void }) {
  const utils = trpc.useUtils();
  const refresh = () => utils.pj.home.invalidate();
  const aside = trpc.pj.ehrLine.useMutation({ onSuccess: refresh });
  const act = trpc.pj.ehrDo.useMutation({ onSuccess: refresh });
  const ask = trpc.pj.ehrAsk.useMutation({ onSuccess: refresh });
  const reach = trpc.pj.ehrReach.useMutation({ onSuccess: refresh });
  const mark = trpc.pj.ehrCard.useMutation({ onSuccess: refresh });
  const begin = trpc.pj.ehrStart.useMutation({ onSuccess: refresh });
  // Opening a card the first time is when it was started.
  const openCard = () => { setOpen(true); if (!view && !c.startedAt && !c.done) begin.mutate({ organizationId: orgId, card: c.key }); };
  type LineCard = Parameters<typeof aside.mutate>[0]["card"];
  const complete = c.canComplete && <button type="button" className="ld-btn gp-md-btn" disabled={mark.isPending} onClick={() => mark.mutate({ organizationId: orgId, card: c.key as LineCard, done: true })}>Mark Complete</button>;
  const reopen = c.manual && <button type="button" className="ld-btn gp-md-btn" disabled={mark.isPending} onClick={() => mark.mutate({ organizationId: orgId, card: c.key as LineCard, done: false })}>Reopen</button>;
  const [open, setOpen] = React.useState(!!startOpen);
  // Opened from a row on Home: that is when it was started.
  React.useEffect(() => {
    if (startOpen && !view && !c.startedAt && !c.done) begin.mutate({ organizationId: orgId, card: c.key });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cal = c.key === "calendar";
  const meta = (
    <span className="gp-md-meta">
      LeadDash EHR · {c.late ? <span className="gp-eh-late">Overdue · {c.dueText}</span> : `Due ${c.dueText}`}{zone ? ` ${zone}` : ""}{c.startedAt ? ` · Started ${clockOf(c.startedAt)}` : ""}
    </span>
  );
  if (!open) {
    return (
      <article className={`gp-md-card ${c.done ? "done" : ""}`}>
        {meta}
        <button type="button" className="gp-md-name ld-hl" onClick={openCard}>{c.name}</button>
        {c.done ? (
          <span className="gp-md-ok"><span className="gp-md-sq" />Complete{cal && c.count === 0 ? " · No gaps" : ""}</span>
        ) : (
          <span className="gp-eh-num">{c.count}<small>{c.label}</small></span>
        )}
        <div className="gp-md-acts">
          <button type="button" className="ld-btn p gp-md-btn" onClick={openCard}>Open</button>
          {complete}
          {reopen}
        </div>
        <ErrorLine error={mark.error} />
      </article>
    );
  }
  let group: string | null = null;
  return (
    <article className={`gp-md-card big gp-eh-full ${c.done ? "done" : ""}`}>
      {meta}
      <span className="gp-md-name ld-hl">{c.name}</span>
      {c.sched && <Sched days={c.sched} />}
      {c.lines.length > 0 && (
        <div className={`gp-eh-rows ${c.lines.some((l) => l.act) && !view ? "four" : c.lines.some((l) => l.remove && l.done) ? "three" : c.lines.some((l) => l.remove || l.done) ? "two" : ""}`}>
          {c.lines.map((l) => {
            const head = l.group && l.group !== group ? l.group : null;
            group = l.group;
            return (
              <React.Fragment key={l.id}>
                {head && <span className="gp-eh-day">{head}</span>}
                <div>
                  <span className={l.check ? "gp-eh-ckd" : undefined}>
                    {l.check && <button type="button" className={`gp-ck ${l.checked ? "on" : ""}`} role="checkbox" aria-checked={l.checked} aria-label={`${l.checked ? "Uncheck" : "Check off"} ${l.title}`} disabled={view || aside.isPending} onClick={() => aside.mutate({ organizationId: orgId, card: c.key as LineCard, id: l.id, undo: l.checked })}>{l.checked ? "✓" : ""}</button>}
                    <b className={l.checked ? "gp-eh-struck" : undefined}>{l.title}</b>
                    <small>{l.sub}{l.alert && <>{l.sub ? " · " : ""}<i>{l.alert}</i></>}</small>
                    {l.did && <small className="gp-eh-did">{l.did}</small>}
                    {act.error && act.variables?.id === l.id && <small><i>{act.error.message}</i></small>}
                  </span>
                  {l.act && !view && <button type="button" className="ld-btn p" disabled={act.isPending} onClick={() => act.mutate({ organizationId: orgId, card: c.key as "benefits" | "paperwork", id: l.id })}>{act.isPending && act.variables?.id === l.id ? "Working..." : l.did && c.key === "paperwork" ? "Send Again" : l.did ? "Check Again" : l.act}</button>}
                  <button type="button" className="ld-btn" onClick={() => openEhr(l.url)}>{l.open}</button>
                  {l.done && <button type="button" className="ld-btn" disabled={aside.isPending} onClick={() => aside.mutate({ organizationId: orgId, card: c.key as LineCard, id: l.id })}>{l.done}</button>}
                  {l.remove && <button type="button" className="ld-btn danger" disabled={aside.isPending} onClick={() => window.confirm(`Remove "${l.title}" from this list? It won't come back.`) && aside.mutate({ organizationId: orgId, card: c.key as LineCard, id: l.id, forGood: true })}>Remove</button>}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      )}
      {c.ask && (
        <div className="gp-eh-ans">
          Asked {c.watchName} at {clockOf(c.ask.at)}.{c.ask.answer ? ` ${c.watchName} answered: ${c.ask.answer === "move" ? "Move Them" : "Leave It"}.` : ""}
        </div>
      )}
      {c.ask?.answer === "move" && (
        <div className="gp-eh-rows">
          {c.ask.reach.map((r) => (
            <div key={r.id}>
              <span><b>{r.title}</b><small>{r.sub}</small></span>
              <button type="button" className="ld-btn" disabled={view || r.done || reach.isPending} onClick={() => reach.mutate({ organizationId: orgId, id: r.id })}>{r.done ? "Done" : view ? "Not Done" : "Mark Done"}</button>
            </div>
          ))}
        </div>
      )}
      {c.note && <span className="gp-eh-note">{c.note}</span>}
      <CardTalk orgId={orgId} c={c} onChange={refresh} />
      <div className="gp-md-acts">
        {c.canAsk && <button type="button" className="ld-btn p gp-md-btn" disabled={ask.isPending} onClick={() => ask.mutate({ organizationId: orgId })}>Ask {c.watchName}</button>}
        <button type="button" className={`ld-btn ${c.canAsk ? "" : "p"} gp-md-btn`} onClick={() => (onClose ? onClose() : setOpen(false))}>Close</button>
        {complete}
        {reopen}
      </div>
      <ErrorLine error={aside.error ?? ask.error ?? reach.error ?? mark.error} />
    </article>
  );
}

/** The question to the person whose calendar it is: Move Them or Leave It. */
function Question({ orgId, q }: { orgId: number; q: NonNullable<Ehr["toAnswer"]> }) {
  const utils = trpc.useUtils();
  const answer = trpc.pj.ehrAnswer.useMutation({ onSuccess: () => utils.pj.home.invalidate() });
  return (
    <article className="gp-md-card big">
      <span className="gp-md-meta">From {q.by} · {clockOf(q.at)}</span>
      <span className="gp-md-name ld-hl">{q.name}</span>
      <Sched days={q.sched} />
      {q.offers.map((o) => <span key={o} className="gp-eh-note">{o}</span>)}
      <div className="gp-md-acts">
        <button type="button" className="ld-btn p gp-md-btn" disabled={answer.isPending} onClick={() => answer.mutate({ organizationId: orgId, answer: "move" })}>Move Them</button>
        <button type="button" className="ld-btn gp-md-btn" disabled={answer.isPending} onClick={() => answer.mutate({ organizationId: orgId, answer: "leave" })}>Leave It</button>
      </div>
      <ErrorLine error={answer.error} />
    </article>
  );
}

/** The cards for My Day's grid: the question first, then today's in the order they are due. */
export function EhrToday({ orgId, ehr }: { orgId: number; ehr: Ehr }) {
  return (
    <>
      {ehr.toAnswer && <Question orgId={orgId} q={ehr.toAnswer} />}
      {ehr.cards.filter((c) => c.section === "today").map((c) => <EhrCard key={c.key} orgId={orgId} c={c} zone={ehr.tz} />)}
    </>
  );
}
/** For an owner or admin: the cards of the person working the LeadDash EHR tasks, to look at only. */
export function EhrTeam({ orgId, ehr }: { orgId: number; ehr: Ehr }) {
  const t = ehr.team;
  if (!t) return null;
  const done = t.cards.filter((c) => c.done).length;
  return (
    <section className="gp-md" aria-label="LeadDash EHR Tasks">
      <div className="gp-md-h">
        <div>
          <span className="ld-small gp-md-crumb">LeadDash EHR Tasks</span>
          <h2 className="ld-hl gp-eh-who">{t.name ?? (t.state === "notConnected" ? "Not connected" : "Not assigned yet")}</h2>
        </div>
        {t.cards.length > 0 && (
          <div className="gp-md-prog">
            <b>{done} of {t.cards.length} Done</b>
            <span className="gp-md-bar" aria-hidden="true"><i style={{ width: `${Math.round((done / t.cards.length) * 100)}%` }} /></span>
          </div>
        )}
      </div>
      {t.state === "notConnected" ? (
        <div className="gp-hcard"><div className="gp-hempty">LeadDash EHR is not connected to this workspace. Connect it on Integrations.</div></div>
      ) : t.state === "notRead" ? (
        <div className="gp-hcard"><div className="gp-hempty">LeadDash EHR has not been read yet. Check the connection on Integrations.</div></div>
      ) : !t.name ? (
        <div className="gp-hcard"><div className="gp-hempty">Assign these on Team Responsibilities.</div></div>
      ) : !t.cards.length ? (
        <div className="gp-hcard"><div className="gp-hempty">Nothing waiting in LeadDash EHR today.</div></div>
      ) : (
        <div className="gp-md-grid">
          {t.cards.map((c) => <EhrCard key={c.key} orgId={orgId} c={c} zone={ehr.tz} view />)}
        </div>
      )}
    </section>
  );
}

export function EhrWeek({ orgId, ehr }: { orgId: number; ehr: Ehr }) {
  const week = ehr.cards.filter((c) => c.section === "week");
  if (!week.length) return null;
  return (
    <>
      <div className="gp-eh-sec">This week, on Mondays</div>
      {week.map((c) => <EhrCard key={c.key} orgId={orgId} c={c} zone={ehr.tz} />)}
    </>
  );
}


/** True when Home has something to show for LeadDash EHR: the person's own cards or question, or, for an owner or admin, who works them. */
export const ehrShows = (ehr: Ehr) => ehr.cards.length > 0 || !!ehr.toAnswer || !!ehr.team;

/**
 * LeadDash EHR Tasks as a card of rows on Home (2026-12-22): each task with
 * its status at the right, and Open drops the same card down below the row.
 * The person who works them sees their own; an owner or admin sees that
 * person's, to look at only.
 */
export function EhrPanel({ orgId, ehr, onSetup }: { orgId: number; ehr: Ehr; onSetup?: () => void }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const own = ehr.cards.length > 0 || !!ehr.toAnswer;
  const t = own ? null : ehr.team;
  const cards = own ? ehr.cards : t?.cards ?? [];
  const done = cards.filter((c) => c.done).length;
  const status = (c: Card) => (c.done ? "Done" : c.late ? "Past due" : `Due ${c.dueText}`);
  const rows = (list: Card[]) =>
    list.map((c) => (
      <React.Fragment key={c.key}>
        <div className="hm-row">
          <span className={`gp-ck ${c.done ? "on" : ""}`} aria-hidden="true">{c.done ? "✓" : ""}</span>
          <span className="hm-name"><b>{c.name}</b>{!c.done && c.count > 0 && <span className="hm-sub">{c.count} {c.label}</span>}</span>
          <span className={`hm-when ${!c.done && c.late ? "late" : ""}`}>{status(c)}</span>
          <button type="button" className="ld-btn hm-btn" aria-expanded={open === c.key} onClick={() => setOpen(open === c.key ? null : c.key)}>{open === c.key ? "Close" : "Open"}</button>
        </div>
        {open === c.key && <div className="hm-ehr-open"><EhrCard orgId={orgId} c={c} zone={ehr.tz} view={!own} startOpen onClose={() => setOpen(null)} /></div>}
      </React.Fragment>
    ));
  const week = cards.filter((c) => c.section === "week");
  return (
    <>
      <div className="hm-h">
        <h2 className="ld-hl">LeadDash EHR Tasks</h2>
        {onSetup && <button type="button" className="ld-btn hm-btn" onClick={onSetup}>Open</button>}
      </div>
      {(own || t?.name) && cards.length > 0 && (
        <div className="hm-who">
          <span><b>{own ? "Yours today" : t!.name}</b>{!own && <span className="hm-sub">Works these today</span>}</span>
          <span className="hm-prog"><b>{done} of {cards.length}</b><span className="gp-md-bar" aria-hidden="true"><i style={{ width: `${Math.round((done / cards.length) * 100)}%` }} /></span></span>
        </div>
      )}
      <div className="hm-list">
        {ehr.toAnswer && <div className="hm-ehr-open"><Question orgId={orgId} q={ehr.toAnswer} /></div>}
        {rows(cards.filter((c) => c.section === "today"))}
        {week.length > 0 && <div className="hm-sec"><span>This Week, on Mondays</span></div>}
        {rows(week)}
        {!own && t && !cards.length && (
          <div className="hm-empty">
            {t.state === "notConnected" ? "LeadDash EHR is not connected to this workspace. Connect it on Integrations." : t.state === "notRead" ? "LeadDash EHR has not been read yet. Check the connection on Integrations." : !t.name ? "Not assigned yet. Assign these on Team Responsibilities." : "Nothing waiting in LeadDash EHR today."}
          </div>
        )}
      </div>
    </>
  );
}
