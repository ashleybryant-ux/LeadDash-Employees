import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";

/**
 * A lesson's exercise: a practice copy of the screen the learner will work
 * on. They open tabs, edit and save fields, press buttons and write a chart
 * note, and answer the questions it asks along the way. Everything they do is
 * kept in order and graded on the server when they finish. Nothing here shows
 * which fields are wrong or what the checks are.
 */

type Field = { key: string; label: string; value: string; edit?: boolean; options?: string[] };
type Tab = { key: string; label: string; alert?: string; fields?: Field[]; lines?: string[]; actions?: { key: string; label: string }[]; note?: boolean; after?: string };
type Question = { key: string; when: string; question: string; options: string[] };
export type Screen = { scenario: string; pass: number; minutes: number; checks: number; tabs: Tab[]; questions: Question[] };
type Result = { label: string; ok: boolean; detail: string };
type Best = { score: number; passed: boolean; seconds: number; results: Result[] } | null;
type Event = { t: "open"; tab: string } | { t: "save"; tab: string; field: string; value: string } | { t: "action"; action: string } | { t: "note"; text: string } | { t: "answer"; question: string; option: number };

export const clock = (sec: number) => `${Math.floor(sec / 60)} min ${String(Math.round(sec % 60)).padStart(2, "0")} sec`;

export function Checks({ results }: { results: Result[] }) {
  return (
    <ul className="ex-checks">
      {results.map((r, i) => (
        <li key={i}>
          <b className={r.ok ? "tr-right" : "tr-wrong"}>{r.ok ? "Passed" : "Missed"}</b>
          <span><b>{r.label}</b><span>{r.detail}</span></span>
        </li>
      ))}
    </ul>
  );
}

function Ask({ q, onPick }: { q: Question; onPick: (i: number) => void }) {
  return (
    <div className="tr-quiz" role="group" aria-label="Question">
      <b>{q.question}</b>
      <div className="tr-opts">
        {q.options.map((o, i) => <button key={i} type="button" className="tr-opt" onClick={() => onPick(i)}>{o}</button>)}
      </div>
    </div>
  );
}

function Run({ screen, onDone, onQuit, busy }: { screen: Screen; onDone: (events: Event[], seconds: number) => void; onQuit: () => void; busy: boolean }) {
  const [events, setEvents] = React.useState<Event[]>([{ t: "open", tab: screen.tabs[0].key }]);
  const [tab, setTab] = React.useState(screen.tabs[0].key);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [draft, setDraft] = React.useState<Record<string, string> | null>(null);
  const [done, setDone] = React.useState<Record<string, string>>({});
  const [notes, setNotes] = React.useState<string[]>([]);
  const [note, setNote] = React.useState("");
  const [asked, setAsked] = React.useState<string[]>([]);
  const [finishing, setFinishing] = React.useState(false);
  const [sec, setSec] = React.useState(0);
  const began = React.useRef(Date.now());
  React.useEffect(() => {
    const t = window.setInterval(() => setSec(Math.round((Date.now() - began.current) / 1000)), 1000);
    return () => window.clearInterval(t);
  }, []);
  const push = (e: Event) => setEvents((all) => [...all, e]);
  const last = events[events.length - 1];
  // The question waiting for an answer: the opening ones, one tied to the button just pressed, or the closing ones.
  const waiting = screen.questions.find((q) => !asked.includes(q.key) && (q.when === "start" || (last?.t === "action" && q.when === `action:${last.action}`) || (finishing && q.when === "end"))) ?? null;
  const send = (all: Event[]) => onDone(all, Math.round((Date.now() - began.current) / 1000));
  const finish = () => {
    if (screen.questions.some((q) => q.when === "end" && !asked.includes(q.key))) setFinishing(true);
    else send(events);
  };
  const pick = (q: Question, i: number) => {
    const all = [...events, { t: "answer", question: q.key, option: i } as Event];
    setEvents(all);
    const now = [...asked, q.key];
    setAsked(now);
    if (finishing && !screen.questions.some((x) => x.when === "end" && !now.includes(x.key))) send(all);
  };
  const t = screen.tabs.find((x) => x.key === tab)!;
  const at = (k: string) => values[`${tab}.${k}`] ?? t.fields?.find((f) => f.key === k)?.value ?? "";
  const open = (k: string) => { setTab(k); setDraft(null); push({ t: "open", tab: k }); };
  const save = () => {
    if (!draft) return;
    const next = { ...values };
    const changed: Event[] = [];
    for (const f of t.fields ?? []) if (f.edit && draft[f.key] !== undefined && draft[f.key].trim() !== at(f.key)) { next[`${tab}.${f.key}`] = draft[f.key].trim(); changed.push({ t: "save", tab, field: f.key, value: draft[f.key].trim() }); }
    setValues(next);
    setEvents((all) => [...all, ...changed]);
    setDraft(null);
  };
  const canEdit = !!t.fields?.some((f) => f.edit);
  return (
    <div className="ex-run">
      <div className="ex-bar">
        <b>LeadDash EHR · Practice Copy</b>
        <span className="ld-num">{clock(sec)}</span>
        <span className="ld-row">
          <button type="button" className="ld-btn sm" style={{ width: 112 }} disabled={busy} onClick={onQuit}>Start Over</button>
          <button type="button" className="ld-btn p sm" style={{ width: 112 }} disabled={busy || !!waiting} onClick={finish}>{busy ? "Grading..." : "Finish"}</button>
        </span>
      </div>
      <div className="ex-scn">{screen.scenario}</div>
      {waiting ? (
        <Ask q={waiting} onPick={(i) => pick(waiting, i)} />
      ) : (
        <div className="ex-win">
          <div className="ld-ftabs" role="tablist">
            {screen.tabs.map((x) => <button key={x.key} type="button" role="tab" aria-selected={tab === x.key} className={`ld-ft ${tab === x.key ? "on" : ""}`} onClick={() => open(x.key)}>{x.label}</button>)}
          </div>
          <div className="ex-pane" role="tabpanel">
            {t.alert && <div className="ex-alert" role="status">{t.alert}</div>}
            {t.fields && (
              <div className="ex-fields">
                {t.fields.map((f) => (
                  <label key={f.key} className="ex-f">
                    <span>{f.label}</span>
                    {draft && f.edit ? (
                      f.options ? (
                        <select className="ld-in" value={draft[f.key] ?? at(f.key)} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}>
                          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input className="ld-in" value={draft[f.key] ?? at(f.key)} maxLength={200} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
                      )
                    ) : (
                      <b>{at(f.key)}</b>
                    )}
                  </label>
                ))}
              </div>
            )}
            {t.lines && (t.after && !done[t.after] ? <div>Nothing here yet.</div> : <ul className="ex-lines">{t.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>)}
            {t.note && (
              <div className="ex-note">
                {notes.length === 0 && <div>No chart notes yet.</div>}
                {notes.map((n, i) => <div key={i} className="tr-answer" style={{ marginTop: 0 }}>{n}</div>)}
                <label className="ld-field">
                  <span className="ld-strong ld-small">New chart note</span>
                  <textarea className="ld-in" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                <div className="ld-row">
                  <button type="button" className="ld-btn p sm" style={{ width: 112 }} disabled={!note.trim()} onClick={() => { setNotes([...notes, note.trim()]); push({ t: "note", text: note.trim() }); setNote(""); }}>Add Note</button>
                </div>
              </div>
            )}
            {(canEdit || t.actions) && (
              <div className="ex-acts">
                {draft ? (
                  <>
                    <button type="button" className="ld-btn p sm" onClick={save}>Save</button>
                    <button type="button" className="ld-btn sm" onClick={() => setDraft(null)}>Cancel</button>
                  </>
                ) : (
                  <>
                    {canEdit && <button type="button" className="ld-btn sm" onClick={() => setDraft({})}>Edit</button>}
                    {t.actions?.map((a) => <button key={a.key} type="button" className="ld-btn sm" onClick={() => { push({ t: "action", action: a.key }); setDone({ ...done, [a.key]: new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) }); }}>{a.label}</button>)}
                  </>
                )}
              </div>
            )}
            {t.actions?.filter((a) => done[a.key]).map((a) => <div key={a.key} className="ex-did">{`${a.label}: done at ${done[a.key]}`}</div>)}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Exercise({ orgId, moduleId, screen, attempts, best, onChange }: { orgId: number; moduleId: number; screen: Screen; attempts: number; best: Best; onChange: () => void }) {
  const [mode, setMode] = React.useState<"card" | "run" | "result">("card");
  const [run, setRun] = React.useState(0);
  const [last, setLast] = React.useState(false);
  const submit = trpc.training.exerciseSubmit.useMutation({ onSuccess: () => { setMode("result"); onChange(); } });
  React.useEffect(() => { setMode("card"); setLast(false); submit.reset(); }, [moduleId]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = submit.data;
  return (
    <section className="ld-card tr-pad ex-card">
      <div className="ld-between" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 320px", minWidth: 0 }}>
          <h2 className="tr-h2">Exercise</h2>
          {mode === "card" && <div>{screen.scenario}</div>}
        </div>
        {mode === "card" && (
          <div className="ld-row">
            {best && <button type="button" className="ld-btn sm" style={{ width: 132 }} aria-expanded={last} onClick={() => setLast(!last)}>{last ? "Hide Result" : "Best Result"}</button>}
            <button type="button" className="ld-btn p sm" style={{ width: 132 }} onClick={() => { submit.reset(); setRun(run + 1); setMode("run"); }}>{attempts ? "Try Again" : "Start Exercise"}</button>
          </div>
        )}
      </div>
      {mode === "card" && (
        <>
          <div className="ex-meta">
            <span><b>{screen.checks}</b> checks</span>
            <span><b>{`${screen.pass}%`}</b> to pass</span>
            <span>About <b>{screen.minutes}</b> min</span>
            {best ? <span className={best.passed ? "tr-right" : "tr-wrong"}><b>{`Best ${best.score}%`}</b>{` · ${best.passed ? "Passed" : "Not passed yet"} · ${attempts} ${attempts === 1 ? "try" : "tries"}`}</span> : <span>Not tried yet</span>}
          </div>
          {last && best && <Checks results={best.results} />}
        </>
      )}
      {mode === "run" && <Run key={run} screen={screen} busy={submit.isPending} onQuit={() => setRun(run + 1)} onDone={(events, seconds) => submit.mutate({ organizationId: orgId, moduleId, events, seconds })} />}
      <ErrorLine error={submit.error} />
      {mode === "result" && r && (
        <div className="ex-result">
          <div className="ex-score">
            <span className={`ld-num ${r.passed ? "tr-right" : "tr-wrong"}`}>{`${r.score}%`}</span>
            <span>
              <b className={r.passed ? "tr-right" : "tr-wrong"}>{r.passed ? "Passed" : `Not yet. ${r.pass}% passes.`}</b>
              <span>{`${r.results.filter((x) => x.ok).length} of ${r.results.length} checks · ${clock(r.seconds)} · Try ${r.attempt}`}</span>
            </span>
            <span className="ld-row">
              <button type="button" className="ld-btn sm" style={{ width: 112 }} onClick={() => setMode("card")}>Done</button>
              <button type="button" className="ld-btn p sm" style={{ width: 112 }} onClick={() => { submit.reset(); setRun(run + 1); setMode("run"); }}>Try Again</button>
            </span>
          </div>
          <Checks results={r.results} />
        </div>
      )}
    </section>
  );
}
