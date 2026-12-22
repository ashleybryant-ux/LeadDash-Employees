import React from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { OwnerAvatar } from "../goals/shared";
import type { Outputs } from "../types";

/**
 * AI Team, in Project Management (2026-12-22): the employees' work in one
 * place, grouped by what it asks of a person. Needs You is the same queue as
 * Decisions (a row opens below it, with Approve and Send Back where this
 * person may decide), then what each employee is working on now, then what
 * they finished. Pick one employee to see only theirs.
 */
type Out = Outputs["pj"]["aiTeam"];
type Need = Out["need"][number];
type Range = "today" | "week" | "month";
const RANGE_TEXT: Record<Range, string> = { today: "Today", week: "This Week", month: "This Month" };
const DONE_TEXT: Record<Range, string> = { today: "Done Today", week: "Done This Week", month: "Done This Month" };
const DECISIONS = "/chats/inbox/work?tab=decisions";

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
/** "9:05 AM" for today, "Dec 21, 2026" for another day. */
const when = (iso: string, today: string) => (new Date(iso).toLocaleDateString("en-CA") === today ? clock(iso) : day(iso));
const URGENCY: Record<Need["urgency"], string> = { now: "Needed now", today: "Needed today", week: "This week" };

function NeedRow({ orgId, n, open, onToggle }: { orgId: number; n: Need; open: boolean; onToggle: () => void }) {
  const utils = trpc.useUtils();
  const after = () => Promise.all([utils.pj.aiTeam.invalidate(), utils.pj.homeMore.invalidate(), utils.desk.invalidate()]);
  const decide = trpc.desk.decide.useMutation({ onSuccess: after });
  const back = trpc.desk.sendBack.useMutation({ onSuccess: after });
  const here = n.source === "desk" && n.id !== null && n.canDecide && !n.hasOptions;
  const busy = decide.isPending || back.isPending;
  const [note, setNote] = React.useState<string | null>(null);
  return (
    <>
      <div className="hm-row">
        <span className="ai-av" aria-hidden="true">{(n.from[0] ?? "AI").slice(0, 2)}</span>
        <span className="hm-name">
          <b>{n.title}</b>
          <span className="hm-sub gp-ell">{n.from.join(", ") || "The AI team"}</span>
        </span>
        <span className={`hm-when ${n.urgency === "now" ? "late" : ""}`}>{n.dueAt ? `Due ${day(n.dueAt)}` : URGENCY[n.urgency]}</span>
        <button type="button" className="ld-btn hm-btn" aria-expanded={open} onClick={onToggle}>{open ? "Close" : "Open"}</button>
      </div>
      {open && (
        <div className="hm-open">
          <div className="ai-kv">
            {n.why && (<><b>Why</b><span>{n.why}</span></>)}
            <b>From</b><span>{n.from.join(", ") || "The AI team"}</span>
            {n.project && (<><b>Project</b><span>{n.project}</span></>)}
          </div>
          {n.source === "desk" && !n.canDecide && <span className="hm-sub">Only the owner can decide this one.</span>}
          {note !== null ? (
            <>
              <label className="hm-sub" htmlFor={`ai-back-${n.key}`}>What should change?</label>
              <textarea id={`ai-back-${n.key}`} className="ld-ta" rows={3} maxLength={600} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="ld-row" style={{ flexWrap: "wrap" }}>
                <button type="button" className="ld-btn p hm-btn" disabled={busy || !note.trim()} onClick={() => back.mutate({ organizationId: orgId, id: n.id!, note })}>Send Back</button>
                <button type="button" className="ld-btn hm-btn" onClick={() => setNote(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="ld-row" style={{ flexWrap: "wrap" }}>
              {here && <button type="button" className="ld-btn p hm-btn" disabled={busy} onClick={() => decide.mutate({ organizationId: orgId, id: n.id! })}>Approve</button>}
              {here && <button type="button" className="ld-btn hm-btn" disabled={busy} onClick={() => setNote("")}>Send Back</button>}
              {n.source === "desk" && n.hasOptions && <Link href={DECISIONS} className="ld-btn p hm-btn">Decide</Link>}
              {n.source !== "desk" && n.link && <Link href={n.link} className="ld-btn p hm-btn">Review</Link>}
              {n.source === "desk" && n.link && <Link href={n.link} className="ld-btn hm-btn">Open Work</Link>}
            </div>
          )}
          <ErrorLine error={decide.error || back.error} />
        </div>
      )}
    </>
  );
}

export function AiTeamPage({ orgId, onOpenTask }: { orgId: number; onOpenTask: (id: number) => void }) {
  const [range, setRange] = React.useState<Range>("today");
  const [emp, setEmp] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const [showDone, setShowDone] = React.useState(false);
  const q = trpc.pj.aiTeam.useQuery({ organizationId: orgId, range }, { refetchInterval: 30_000 });
  const d = q.data;
  if (!d)
    return (
      <div className="hm">
        <ErrorLine error={q.error} />
        {q.isLoading && <p className="ld-muted">Loading</p>}
      </div>
    );
  const name = d.employees.find((e) => String(e.id) === emp)?.name ?? "";
  const need = d.need.filter((n) => !name || n.from.includes(name));
  const mine = <T extends { employees: { id: number }[] }>(rows: T[]) => rows.filter((r) => !emp || r.employees.some((e) => String(e.id) === emp));
  const working = mine(d.working);
  const done = mine(d.done);
  const faces = (es: Out["working"][number]["employees"]) => (
    <span className="ld-row">{es.slice(0, 2).map((e) => <OwnerAvatar key={e.id} o={{ type: "employee", id: e.id, name: e.name, avatarUrl: e.avatar, kind: e.kind }} size={30} />)}</span>
  );
  return (
    <div className="hm">
      <div className="hm-top">
        <h1 className="ld-hl">AI Team</h1>
        <div className="hm-meta">
          <label htmlFor="ai-emp">Employee</label>
          <select id="ai-emp" className="ld-in" style={{ width: 150 }} value={emp} onChange={(e) => setEmp(e.target.value)}>
            <option value="">Everyone</option>
            {d.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <label htmlFor="ai-range">Dates</label>
          <select id="ai-range" className="ld-in" style={{ width: 130 }} value={range} onChange={(e) => setRange(e.target.value as Range)}>
            {(Object.keys(RANGE_TEXT) as Range[]).map((k) => <option key={k} value={k}>{RANGE_TEXT[k]}</option>)}
          </select>
        </div>
      </div>
      <section className="hm-card" aria-label="Needs You">
        <div className="hm-h pad"><h2 className="ld-hl">Needs You ({need.length})</h2></div>
        <div className="hm-list">
          {need.map((n) => <NeedRow key={n.key} orgId={orgId} n={n} open={open === n.key} onToggle={() => setOpen(open === n.key ? null : n.key)} />)}
          {!need.length && <div className="hm-empty">Nothing is waiting on you.</div>}
        </div>
      </section>
      <section className="hm-card" aria-label="Working Now">
        <div className="hm-h pad"><h2 className="ld-hl">Working Now ({working.length})</h2></div>
        <div className="hm-list">
          {working.map((t) => (
            <div key={t.id} className="hm-row">
              {faces(t.employees)}
              <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
                <b>{t.name}</b>
                <span className="hm-sub gp-ell">{[t.employees.map((e) => e.name).join(", "), t.listName].join(" · ")}</span>
              </button>
              <span className="hm-when">Started {when(t.since, d.today)}</span>
              <button type="button" className="ld-btn hm-btn" onClick={() => onOpenTask(t.id)}>Open</button>
            </div>
          ))}
          {!working.length && <div className="hm-empty">No task is in progress.</div>}
        </div>
      </section>
      <section className="hm-card" aria-label={DONE_TEXT[range]}>
        <div className="hm-h pad">
          <h2 className="ld-hl">{DONE_TEXT[range]} ({done.length})</h2>
          {done.length > 0 && <button type="button" className="ld-btn hm-btn" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>{showDone ? "Hide" : "Show"}</button>}
        </div>
        {showDone && (
          <div className="hm-list">
            {done.map((t) => (
              <div key={t.id} className="hm-row">
                {faces(t.employees)}
                <button type="button" className="hm-name" onClick={() => onOpenTask(t.id)}>
                  <b>{t.name}</b>
                  <span className="hm-sub gp-ell">{[t.employees.map((e) => e.name).join(", "), t.listName].join(" · ")}</span>
                </button>
                <span className="hm-when">Done {when(t.at, d.today)}</span>
                <button type="button" className="ld-btn hm-btn" onClick={() => onOpenTask(t.id)}>Open</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
