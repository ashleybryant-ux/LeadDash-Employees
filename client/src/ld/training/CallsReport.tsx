import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { fmtDay } from "./shared";
import { CallDetail, clock, type CallView } from "./PracticeCall";

/**
 * The Practice Calls tab of the course report: one learner at a time. Whether
 * they are ready for live calls, the score on each call against the passing
 * score, each skill, the call habits against their targets, what keeps
 * happening, and every call with its recording.
 */

function Chart({ scores, passing }: { scores: { id: number; score: number; startedAt: Date | string }[]; passing: number }) {
  const shown = scores.slice(-10);
  const w = 680;
  const x = (i: number) => (shown.length === 1 ? w / 2 : 50 + (i * (w - 100)) / (shown.length - 1));
  // The chart runs from 30 to 100, where practice scores fall, so the line has room to move.
  const y = (s: number) => 190 - (Math.max(30, Math.min(100, s)) - 30) * 2.3;
  return (
    <svg viewBox={`0 0 ${w} 226`} className="pc-chart" role="img" aria-label={`Score on each call against the passing score of ${passing}`}>
      <line x1="20" y1={y(passing)} x2={w - 20} y2={y(passing)} stroke="var(--ld-red)" strokeWidth="2" strokeDasharray="6 5" />
      <text x="20" y={y(passing) + 17} fontSize="13" fontWeight="700" fill="var(--ld-red)">{`Passing ${passing}`}</text>
      {shown.length > 1 && <polyline points={shown.map((s, i) => `${x(i)},${y(s.score)}`).join(" ")} fill="none" stroke="var(--ld-accent-text)" strokeWidth="3" />}
      {shown.map((s, i) => (
        <g key={s.id}>
          <circle cx={x(i)} cy={y(s.score)} r="6" fill="var(--ld-accent-text)" />
          <text x={x(i)} y={y(s.score) - 14} textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--ld-ink)">{s.score}</text>
          <text x={x(i)} y="216" textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--ld-ink)">{new Date(s.startedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</text>
        </g>
      ))}
    </svg>
  );
}

/** One call habit: the number, a bar with the target marked on it, and the target in words. Red when the target is missed. */
function Habit({ label, value, ok, fill, mark, target }: { label: string; value: string; ok: boolean; fill: number; mark: number; target: string }) {
  return (
    <div className="pc-habit">
      <b>{label}</b>
      <span className={`pc-habit-n ${ok ? "tr-right" : "tr-wrong"}`}>{value}</span>
      <span className="pc-gauge" aria-hidden="true">
        <i className={ok ? "ok" : ""} style={{ width: `${Math.max(0, Math.min(100, fill))}%` }} />
        <u style={{ left: `${Math.max(0, Math.min(100, mark))}%` }} />
      </span>
      <b>{target}</b>
    </div>
  );
}

export default function CallsReport({ orgId, courseId }: { orgId: number; courseId: number }) {
  const [userId, setUserId] = React.useState<number | undefined>(undefined);
  const [moduleId, setModuleId] = React.useState(0);
  const [days, setDays] = React.useState<0 | 7 | 30>(0);
  const q = trpc.training.callReport.useQuery({ organizationId: orgId, courseId, userId, moduleId: moduleId || undefined, days: days || undefined }, { enabled: orgId > 0 && courseId > 0, placeholderData: (prev) => prev });
  const [open, setOpen] = React.useState<{ id: number; seek: number | null } | null>(null);
  const d = q.data;
  if (!d) return <div className="tr-pad">{q.error ? <ErrorLine error={q.error} /> : "Loading..."}</div>;
  if (d.lessons.length === 0) return <div className="ld-empty">No practice calls in this course yet.</div>;
  const h = d.habits;
  const t = h.targets;
  return (
    <div className="pc-report">
      <div className="pc-filters">
        <select className="ld-in" aria-label="Learner" value={d.userId ?? 0} onChange={(e) => { setUserId(Number(e.target.value)); setOpen(null); }}>
          {d.learners.map((l) => <option key={l.userId} value={l.userId}>{l.name}</option>)}
        </select>
        <select className="ld-in" aria-label="Scenario" value={moduleId} onChange={(e) => setModuleId(Number(e.target.value))}>
          <option value={0}>All Scenarios</option>
          {d.lessons.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
        </select>
        <select className="ld-in" aria-label="Dates" value={days} onChange={(e) => setDays(Number(e.target.value) as 0 | 7 | 30)}>
          <option value={0}>All Time</option>
          <option value={7}>Last 7 Days</option>
          <option value={30}>Last 30 Days</option>
        </select>
        {d.cost.cap > 0 && <b className="pc-cost">{`Practice cost this month: about $${d.cost.spent.toFixed(2)} of $${d.cost.cap.toFixed(2)}`}</b>}
      </div>
      {d.total === 0 ? (
        <div className="ld-empty">No practice calls here yet.</div>
      ) : (
        <>
          <div className={`pc-ready ${d.ready ? "yes" : ""}`}>
            <span className="ld-hl">{d.ready ? "Ready for Live Calls" : "Not Ready Yet"}</span>
            <span>{`${d.ready ? "Passed the last 3 calls in a row." : `Passed ${d.passedOfLast3} of the last ${Math.min(3, d.total)}. Ready means 3 passed in a row.`} ${d.total} ${d.total === 1 ? "call" : "calls"}, ${d.minutes} ${d.minutes === 1 ? "minute" : "minutes"} of practice.`}</span>
          </div>
          <div className="pc-two">
            <div>
              <h2 className="tr-h2">Score on Each Call</h2>
              <Chart scores={d.scores} passing={d.passing} />
            </div>
            <div>
              <h2 className="tr-h2">Skills, Latest Call</h2>
              {d.skills.map((s) => (
                <div key={s.name} className="pc-srow">
                  <b>{s.name}</b>
                  <span>{`First call ${s.first}`}</span>
                  <span className="ld-num">{s.latest}</span>
                  <b className={s.latest >= s.first ? "tr-right" : "tr-wrong"}>{`${s.latest >= s.first ? "+" : ""}${s.latest - s.first}`}</b>
                </div>
              ))}
            </div>
          </div>
          <h2 className="tr-h2">{`Call Habits, Last ${h.calls === 1 ? "Call" : `${h.calls} Calls`}`}</h2>
          <div className="pc-habits">
            <Habit label="Share of Talking" value={`${h.talkShare}%`} ok={h.talkShare <= t.talkShare} fill={h.talkShare} mark={t.talkShare} target={`Target: ${t.talkShare}% or less`} />
            <Habit label="Questions Asked" value={String(h.questions)} ok={h.questions >= t.questions} fill={(h.questions / (t.questions * 1.5)) * 100} mark={100 / 1.5} target={`Target: ${t.questions} or more`} />
            <Habit label="Longest Stretch Talking" value={`${h.longest} sec`} ok={h.longest <= t.longest} fill={(h.longest / (t.longest * 2)) * 100} mark={50} target={`Target: ${t.longest} sec or less`} />
            <Habit label="Booked the Next Step" value={`${h.booked} of ${h.calls}`} ok={h.booked === h.calls} fill={h.calls ? (h.booked / h.calls) * 100 : 0} mark={100} target="Target: every call" />
          </div>
          {d.issues.length > 0 && (
            <>
              <h2 className="tr-h2">Keeps Happening</h2>
              <div>
                {d.issues.map((x) => (
                  <div key={x.text} className="pc-issue">
                    <b>{`${x.count} of ${d.total} calls`}</b>
                    <span>{x.text}</span>
                    <button type="button" className="ld-btn sm" style={{ width: 130 }} onClick={() => setOpen({ id: x.callId, seek: x.at })}>Play Example</button>
                  </div>
                ))}
              </div>
            </>
          )}
          <h2 className="tr-h2">Calls</h2>
          <div className="pc-scroll">
            <div className="pc-table">
              <div className="pc-crow pc-chead"><span>Date</span><span>Scenario</span><span>Length</span><span>Score</span><span>Talked</span><span>Questions</span><span>Next Step</span><span /></div>
              {(d.calls as (CallView & { lesson: string })[]).map((c) => (
                <React.Fragment key={c.id}>
                  <div className="pc-crow">
                    <b>{fmtDay(c.startedAt)}</b>
                    <span>{c.lesson}</span>
                    <span>{clock(c.seconds)}</span>
                    <b className={c.passed ? "tr-right" : "tr-wrong"}>{c.score}</b>
                    <span>{`${c.talkShare}%`}</span>
                    <span>{c.questions}</span>
                    <b className={c.booked ? "tr-right" : "tr-wrong"}>{c.booked ? "Booked" : "Missed"}</b>
                    <button type="button" className="ld-btn sm" style={{ width: 110 }} aria-expanded={open?.id === c.id} onClick={() => setOpen(open?.id === c.id ? null : { id: c.id, seek: null })}>{open?.id === c.id ? "Close" : "Open"}</button>
                  </div>
                  {open?.id === c.id && <div className="pc-open"><CallDetail call={c} seek={open.seek} /></div>}
                </React.Fragment>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
