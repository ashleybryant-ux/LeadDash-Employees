import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { zoneName } from "../meta";
import { EhrSetup } from "./EhrSetup";
import { TeamDash } from "./TeamDash";
import { RespPage, TeamHistory } from "./TeamHistory";
import type { Outputs } from "../types";

/**
 * Team Responsibilities (2026-12-18): every person's daily responsibilities
 * and goals, across every workspace this person runs, on one page. Read view
 * with today's progress; one Edit opens every row (Save All or Cancel); Add a
 * Responsibility gives one to one or more people at once.
 */

type Out = Outputs["pj"]["team"];
type Section = Out["sections"][number];
type GoalType = "check" | "count" | "link" | "file" | "text" | "activity";
type Tell = "none" | "missed" | "done" | "both";
type Draft = {
  key: string;
  /** The section it shows in while editing (its person when Edit opened), so a reassigned row stays in view. */
  home: number;
  orgId: number;
  taskId: number | null;
  remove?: boolean;
  name: string;
  userId: number;
  goalType: GoalType;
  count: number;
  source: { listId: number; value: "Comment" | "Post" | "Reply" } | null;
  days: number[];
  dueBy: string;
  remindAt: string | null;
  tell: Tell;
};

const DAY = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TIMES = Array.from({ length: 35 }, (_, i) => {
  const m = 5 * 60 + i * 30;
  const h = Math.floor(m / 60);
  return { v: `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, label: `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
});
const clock = (hm: string | null) => (hm ? TIMES.find((t) => t.v === hm)?.label ?? hm : "None");
const daysText = (d: number[]) => {
  const s = [...d].sort().join(",");
  if (s === "1,2,3,4,5") return "Mon to Fri";
  if (s === "0,1,2,3,4,5,6") return "Every day";
  return d.length ? [...d].sort().map((x) => DAY_NAME[x]).join(", ") : "No days";
};
const TYPE_LABEL: Record<GoalType, string> = { check: "Checkbox", count: "Count", link: "Link", file: "File", text: "Text", activity: "Activity" };
const unitWord = (r: { goalType: GoalType; count: number; source: Draft["source"] }) => {
  const n = r.count;
  if (r.goalType === "activity" && r.source) {
    const w = r.source.value.toLowerCase();
    return `${n} ${n === 1 ? w : w === "reply" ? "replies" : `${w}s`}`;
  }
  if (r.goalType === "count") return String(n);
  return TYPE_LABEL[r.goalType];
};

/** "Needs to Complete" and the goal choices: plain types, then each activity list's Comments, Posts and Replies. */
function goalOptions(sources: Out["workspaces"][number]["sources"]) {
  return [
    { v: "check", label: "Checkbox" },
    { v: "count", label: "Count" },
    { v: "link", label: "Link" },
    { v: "file", label: "File" },
    { v: "text", label: "Text" },
    // With one activity list the choice reads "Comments Logged"; with more, its name leads.
    ...sources.flatMap((s) => (["Comment", "Post", "Reply"] as const).map((x) => ({ v: `activity:${s.listId}:${x}`, label: `${sources.length > 1 ? `${s.name}: ` : ""}${x === "Reply" ? "Replies" : `${x}s`} Logged` }))),
  ];
}
const goalValue = (r: Pick<Draft, "goalType" | "source">) => (r.goalType === "activity" && r.source ? `activity:${r.source.listId}:${r.source.value}` : r.goalType);
const fromGoalValue = (v: string): Pick<Draft, "goalType" | "source"> => {
  const m = /^activity:(\d+):(Comment|Post|Reply)$/.exec(v);
  return m ? { goalType: "activity", source: { listId: Number(m[1]), value: m[2] as "Comment" | "Post" | "Reply" } } : { goalType: v as GoalType, source: null };
};
const needsText = (r: Section["rows"][number], sources: Out["workspaces"][number]["sources"]) => {
  if (r.goalType === "activity" && r.source) return `Logged in ${sources.find((s) => s.listId === r.source!.listId)?.name ?? "activity"}`;
  return TYPE_LABEL[r.goalType as GoalType];
};
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
const COLORS = ["#7c3aed", "#0e7490", "#b45309", "#1b6b4a", "#2563eb", "#c2253c"];

function Days({ value, onChange }: { value: number[]; onChange?: (d: number[]) => void }) {
  return (
    <span className="rs-days" role="group" aria-label="Days">
      {DAY.map((x, i) => {
        const on = value.includes(i);
        return (
          <button key={i} type="button" aria-pressed={on} aria-label={DAY_NAME[i]} className={on ? "on" : ""} disabled={!onChange} onClick={() => onChange?.(on ? value.filter((y) => y !== i) : [...value, i].sort())}>
            {x}
          </button>
        );
      })}
    </span>
  );
}

const toDraft = (r: Section["rows"][number]): Draft => ({ key: `t${r.taskId}`, home: r.userId, orgId: r.orgId, taskId: r.taskId, name: r.name, userId: r.userId, goalType: r.goalType as GoalType, count: r.count, source: (r.source as Draft["source"]) ?? null, days: r.days, dueBy: r.dueBy, remindAt: r.remindAt, tell: r.tell as Tell });
const same = (a: Draft, b: Draft) => JSON.stringify({ ...a, key: 0, home: 0 }) === JSON.stringify({ ...b, key: 0, home: 0 });

export function TeamRespPage({ orgId, onOpenTask, onOpenList }: { orgId: number; onOpenTask: (id: number) => void; onOpenList?: (listId: number) => void }) {
  const utils = trpc.useUtils();
  // Only the workspace that is open: each business keeps its own responsibilities.
  const q = trpc.pj.team.useQuery({ organizationId: orgId }, { refetchInterval: 60_000 });
  const save = trpc.pj.saveTeam.useMutation({ onSuccess: async () => { setEditing(null); await Promise.all([utils.pj.team.invalidate(), utils.pj.home.invalidate(), utils.pj.view.invalidate()]); } });
  const [editing, setEditing] = React.useState<Draft[] | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [extra, setExtra] = React.useState<{ orgId: number; userId: number }[]>([]);
  const [addPerson, setAddPerson] = React.useState(false);
  const [tab, setTab] = React.useState<"dash" | "resp" | "hist">("dash");
  // A responsibility's own page (its history, log and settings), opened from its name anywhere here.
  const [page, setPage] = React.useState<number | null>(null);
  const [histPerson, setHistPerson] = React.useState<number | null>(null);
  React.useEffect(() => { setPage(null); setHistPerson(null); }, [orgId]);
  const d = q.data;
  if (!d)
    return (
      <div className="rs-page">
        <ErrorLine error={q.error} />
        {q.isLoading && <p className="ld-muted">Loading</p>}
      </div>
    );
  if (page !== null) {
    const w = d.workspaces.find((x) => x.orgId === orgId);
    return <RespPage orgId={orgId} taskId={page} people={w?.people ?? []} goalOptions={goalOptions(w?.sources ?? [])} onBack={() => setPage(null)} onOpenTask={onOpenTask} onOpenList={onOpenList} />;
  }
  const ws = (orgId: number) => d.workspaces.find((w) => w.orgId === orgId)!;
  const personName = (orgId: number, id: number) => ws(orgId)?.people.find((p) => p.id === id)?.name ?? "Team member";
  // Sections: everyone with a responsibility, plus anyone added on this visit.
  const sections: { orgId: number; orgName: string; userId: number; name: string; meta: string; done: number; total: number }[] = [
    ...d.sections.map((s) => ({ orgId: s.orgId, orgName: s.orgName, userId: s.userId, name: s.name, meta: `${s.orgName} · ${s.ownTz ? zoneName(s.tz) + " time" : "Workspace time zone"} · ${s.rows.length} responsibilit${s.rows.length === 1 ? "y" : "ies"}`, done: s.done, total: s.total })),
    ...extra.filter((x) => !d.sections.some((s) => s.orgId === x.orgId && s.userId === x.userId)).map((x) => ({ orgId: x.orgId, orgName: ws(x.orgId).name, userId: x.userId, name: personName(x.orgId, x.userId), meta: `${ws(x.orgId).name} · No responsibilities yet`, done: 0, total: 0 })),
  ];
  const startEdit = () => setEditing(d.sections.flatMap((s) => s.rows.map(toDraft)));
  const original = new Map<string, Draft>(d.sections.flatMap((s) => s.rows.map((r) => [`t${r.taskId}`, toDraft(r)] as [string, Draft])));
  const changes = (editing ?? []).filter((r) => !r.taskId || r.remove || !same(r, original.get(r.key)!));
  const put = (key: string, patch: Partial<Draft>) => setEditing((e) => (e ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = (orgId: number, userId: number) => setEditing((e) => [...(e ?? []), { key: `n${Date.now()}${Math.random()}`, home: userId, orgId, taskId: null, name: "", userId, goalType: "check", count: 1, source: null, days: [1, 2, 3, 4, 5], dueBy: "17:00", remindAt: null, tell: "none" }]);
  const copyFrom = (orgId: number, toUser: number, fromKey: string) => {
    const [fo, fu] = fromKey.split(":").map(Number);
    const rows = (editing ?? []).filter((r) => r.orgId === fo && r.home === fu && !r.remove);
    setEditing((e) => [...(e ?? []), ...rows.map((r) => ({ ...r, key: `n${Date.now()}${Math.random()}`, home: toUser, taskId: null, orgId, userId: toUser, source: r.orgId === orgId ? r.source : null, goalType: r.orgId === orgId || r.goalType !== "activity" ? r.goalType : ("check" as GoalType) }))]);
  };
  const saveAll = () =>
    save.mutate({
      rows: changes.map((r) => ({ orgId: r.orgId, taskId: r.taskId, remove: r.remove, name: r.name, userId: r.userId, goalType: r.goalType, count: r.goalType === "count" || r.goalType === "activity" ? Math.max(1, r.count) : 1, source: r.goalType === "activity" ? r.source : null, days: r.days, dueBy: r.dueBy, remindAt: r.remindAt, tell: r.tell })),
    });
  const color = (i: number) => COLORS[i % COLORS.length];
  return (
    <div className="rs-page">
      {editing ? (
        <div className="rs-editbar">
          <span>Editing all responsibilities{changes.length ? ` · ${changes.length} change${changes.length === 1 ? "" : "s"}` : ""}</span>
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={() => setEditing(null)}>Cancel</button>
            <button type="button" className="ld-btn rs-save" disabled={!changes.length || save.isPending} onClick={saveAll}>{save.isPending ? "Saving" : "Save All"}</button>
          </span>
        </div>
      ) : null}
      <div className="rs-head">
        <h1 className="ld-hl">Team Responsibilities</h1>
        {!editing && tab === "resp" && (
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={() => setAddPerson(true)}>Add Person</button>
            <button type="button" className="ld-btn" onClick={() => setAdding(true)}>Add Responsibility</button>
            <button type="button" className="ld-btn p" disabled={!sections.length} onClick={startEdit}>Edit</button>
          </span>
        )}
      </div>
      {!editing && (
        <div className="tp-tabs rs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "dash"} className={tab === "dash" ? "on" : ""} onClick={() => setTab("dash")}>Dashboard</button>
          <button type="button" role="tab" aria-selected={tab === "resp"} className={tab === "resp" ? "on" : ""} onClick={() => setTab("resp")}>Responsibilities</button>
          <button type="button" role="tab" aria-selected={tab === "hist"} className={tab === "hist" ? "on" : ""} onClick={() => setTab("hist")}>History</button>
        </div>
      )}
      <ErrorLine error={save.error} />
      {tab === "dash" && !editing && <TeamDash orgId={orgId} onOpenResp={setPage} onPerson={(id) => { setHistPerson(id); setTab("hist"); }} />}
      {tab === "hist" && !editing && <TeamHistory orgId={orgId} person={histPerson} onPerson={setHistPerson} onOpenTask={onOpenTask} onOpenResp={setPage} />}
      {(tab === "resp" || editing) && (
      <>
      {!editing && <EhrSetup orgId={orgId} />}
      {!d.workspaces.length && <div className="gp-hcard"><div className="gp-hempty">Team Responsibilities is for workspace owners and admins.</div></div>}
      {d.workspaces.length > 0 && !sections.length && (
        <div className="gp-hcard"><div className="gp-hempty">No daily responsibilities yet. Add one to start.</div></div>
      )}
      {sections.map((s, i) => {
        const w = ws(s.orgId);
        const rows = d.sections.find((x) => x.orgId === s.orgId && x.userId === s.userId)?.rows ?? [];
        const drafts = (editing ?? []).filter((r) => r.orgId === s.orgId && r.home === s.userId);
        const opts = goalOptions(w.sources);
        return (
          <section key={`${s.orgId}:${s.userId}`} className="rs-card" aria-label={s.name}>
            <div className="rs-person">
              <span className="rs-av" style={{ background: color(i) }}>{initials(s.name)}</span>
              <span className="rs-who">{editing ? <b>{s.name}</b> : <button type="button" className="hs-link" onClick={() => { setHistPerson(s.userId); setTab("hist"); }}>{s.name}</button>}<span>{s.meta}</span></span>
              {!editing && s.total > 0 && (
                <span className="rs-today">Today {s.done} of {s.total}<span className="rs-bar"><i style={{ width: `${Math.round((s.done / s.total) * 100)}%` }} /></span></span>
              )}
            </div>
            {!editing ? (
              rows.length ? (
                <div className="rs-scroll">
                  <table className="rs-t">
                    <thead><tr><th style={{ width: "24%" }}>Responsibility</th><th>Daily Goal</th><th>Needs to Complete</th><th>Days</th><th>Due By</th><th>Reminder</th><th>Today</th></tr></thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.taskId}>
                          <td><button type="button" className="hs-link" onClick={() => setPage(r.taskId)}>{r.name}</button></td>
                          <td>{unitWord({ goalType: r.goalType as GoalType, count: r.count, source: (r.source as Draft["source"]) ?? null })}</td>
                          <td>{needsText(r, w.sources)}</td>
                          <td>{daysText(r.days)}</td>
                          <td>{clock(r.dueBy)}</td>
                          <td>{clock(r.remindAt)}</td>
                          <td><button type="button" className={`hs-mark rs-st ${r.state}`} aria-label={`${r.name}: ${r.today}. Open the task.`} onClick={() => onOpenTask(r.taskId)}>{r.today}{r.state === "done" ? " ✓" : ""}</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="gp-hempty">No responsibilities yet. Click Edit, then + Add Row.</div>
              )
            ) : (
              <>
                <div className="rs-scroll">
                  <table className="rs-t edit">
                    <thead><tr><th style={{ width: "17%" }}>Responsibility</th><th style={{ width: "14%" }}>Assigned To</th><th style={{ width: "7%" }}>Daily Goal</th><th style={{ width: "15%" }}>Needs to Complete</th><th style={{ width: "19%" }}>Days</th><th style={{ width: "10%" }}>Due By</th><th style={{ width: "11%" }}>Reminder</th><th style={{ width: "7%" }} /></tr></thead>
                    <tbody>
                      {drafts.map((r) => {
                        const changed = !r.taskId || r.remove || !same(r, original.get(r.key)!);
                        return (
                          <tr key={r.key} className={`${changed ? "changed" : ""} ${r.remove ? "gone" : ""}`}>
                            <td><input className="ld-in xs" aria-label="Responsibility" placeholder="Name it" value={r.name} disabled={r.remove} onChange={(e) => put(r.key, { name: e.target.value })} /></td>
                            <td>
                              <select className="ld-in xs" aria-label="Assigned To" value={r.userId} disabled={r.remove} onChange={(e) => put(r.key, { userId: Number(e.target.value) })}>
                                {w.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                            </td>
                            <td><input className="ld-in xs" aria-label="Daily Goal" inputMode="numeric" disabled={r.remove || (r.goalType !== "count" && r.goalType !== "activity")} value={r.goalType === "count" || r.goalType === "activity" ? r.count : 1} onChange={(e) => put(r.key, { count: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })} /></td>
                            <td>
                              <select className="ld-in xs" aria-label="Needs to Complete" value={goalValue(r)} disabled={r.remove} onChange={(e) => put(r.key, fromGoalValue(e.target.value))}>
                                {opts.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
                              </select>
                            </td>
                            <td><Days value={r.days} onChange={r.remove ? undefined : (days) => put(r.key, { days })} /></td>
                            <td>
                              <select className="ld-in xs" aria-label="Due By" value={r.dueBy} disabled={r.remove} onChange={(e) => put(r.key, { dueBy: e.target.value })}>
                                {TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                              </select>
                            </td>
                            <td>
                              <select className="ld-in xs" aria-label="Reminder" value={r.remindAt ?? ""} disabled={r.remove} onChange={(e) => put(r.key, { remindAt: e.target.value || null })}>
                                <option value="">None</option>
                                {TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                              </select>
                            </td>
                            <td>
                              {r.taskId ? (
                                <button type="button" className="ld-btn xs rs-x" aria-label={r.remove ? `Keep ${r.name}` : `Remove ${r.name}`} onClick={() => put(r.key, { remove: !r.remove })}>{r.remove ? "Keep" : "✕"}</button>
                              ) : (
                                <button type="button" className="ld-btn xs rs-x" aria-label="Remove row" onClick={() => setEditing((e) => (e ?? []).filter((x) => x.key !== r.key))}>✕</button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="rs-addrow">
                  <button type="button" className="ld-btn" onClick={() => addRow(s.orgId, s.userId)}>+ Add Row</button>
                  <select className="ld-in xs" style={{ width: 230 }} aria-label="Copy From" value="" onChange={(e) => e.target.value && copyFrom(s.orgId, s.userId, e.target.value)}>
                    <option value="">Copy from another person</option>
                    {sections.filter((x) => !(x.orgId === s.orgId && x.userId === s.userId)).map((x) => <option key={`${x.orgId}:${x.userId}`} value={`${x.orgId}:${x.userId}`}>{x.name} ({x.orgName})</option>)}
                  </select>
                </div>
              </>
            )}
            {!editing && rows.length > 0 && <div className="rs-foot ld-small">Tells you: {Array.from(new Set(rows.map((r) => r.tell))).map((t) => (t === "missed" ? "when a day is missed" : t === "done" ? "each time it's done" : t === "both" ? "missed and done" : "no")).join(", ")}</div>}
          </section>
        );
      })}
      </>
      )}
      {adding && <AddResp d={d} onClose={() => setAdding(false)} />}
      {addPerson && <AddPerson d={d} onPick={(orgId, userId) => { setExtra((x) => [...x, { orgId, userId }]); setAddPerson(false); }} onClose={() => setAddPerson(false)} />}
    </div>
  );
}

function AddPerson({ d, onPick, onClose }: { d: Out; onPick: (orgId: number, userId: number) => void; onClose: () => void }) {
  const [v, setV] = React.useState("");
  const choices = d.workspaces.flatMap((w) => w.people.filter((p) => !d.sections.some((s) => s.orgId === w.orgId && s.userId === p.id)).map((p) => ({ v: `${w.orgId}:${p.id}`, label: `${p.name} (${w.name})` })));
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="Add Person" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rs-modal">
        <h2 className="ld-hl">Add Person</h2>
        <select className="ld-in" aria-label="Person" value={v} onChange={(e) => setV(e.target.value)}>
          <option value="">Pick someone on a team</option>
          {choices.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
        </select>
        {!choices.length && <p className="ld-small">Everyone on your teams already has a section.</p>}
        <div className="rs-mfoot">
          <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ld-btn p" disabled={!v} onClick={() => { const [o, u] = v.split(":").map(Number); onPick(o, u); }}>Add</button>
        </div>
      </div>
    </div>
  );
}

function AddResp({ d, onClose }: { d: Out; onClose: () => void }) {
  const utils = trpc.useUtils();
  const save = trpc.pj.saveTeam.useMutation({ onSuccess: async () => { await Promise.all([utils.pj.team.invalidate(), utils.pj.home.invalidate()]); onClose(); } });
  const [orgId, setOrgId] = React.useState(d.workspaces[0]?.orgId ?? 0);
  const w = d.workspaces.find((x) => x.orgId === orgId);
  const [people, setPeople] = React.useState<number[]>([]);
  const [f, setF] = React.useState<Omit<Draft, "key" | "home" | "orgId" | "taskId" | "userId">>({ name: "", goalType: "check", count: 1, source: null, days: [1, 2, 3, 4, 5], dueBy: "17:00", remindAt: null, tell: "missed" });
  if (!w) return null;
  const add = () => save.mutate({ rows: people.map((userId) => ({ orgId, taskId: null, name: f.name, userId, goalType: f.goalType, count: f.goalType === "count" || f.goalType === "activity" ? f.count : 1, source: f.goalType === "activity" ? f.source : null, days: f.days, dueBy: f.dueBy, remindAt: f.remindAt, tell: f.tell })) });
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="Add a Responsibility" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rs-modal">
        <h2 className="ld-hl">Add a Responsibility</h2>
        <div className="rs-r2"><label htmlFor="ar-name">Name</label><input id="ar-name" className="ld-in" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        {d.workspaces.length > 1 && (
          <div className="rs-r2"><label htmlFor="ar-ws">Workspace</label>
            <select id="ar-ws" className="ld-in" value={orgId} onChange={(e) => { setOrgId(Number(e.target.value)); setPeople([]); setF({ ...f, goalType: f.goalType === "activity" ? "check" : f.goalType, source: null }); }}>
              {d.workspaces.map((x) => <option key={x.orgId} value={x.orgId}>{x.name}</option>)}
            </select>
          </div>
        )}
        <div className="rs-r2"><span className="rs-lbl">Assign to</span>
          <span className="rs-checks">
            {w.people.map((p) => (
              <label key={p.id} className="ld-row"><input type="checkbox" className="gp-cbx" checked={people.includes(p.id)} onChange={() => setPeople(people.includes(p.id) ? people.filter((x) => x !== p.id) : [...people, p.id])} /> {p.name}</label>
            ))}
          </span>
        </div>
        <div className="rs-r2"><label htmlFor="ar-goal">Daily goal</label>
          <span className="ld-row">
            {(f.goalType === "count" || f.goalType === "activity") && <input className="ld-in xs" style={{ width: 70 }} aria-label="How Many" inputMode="numeric" value={f.count} onChange={(e) => setF({ ...f, count: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })} />}
            <select id="ar-goal" className="ld-in" value={goalValue(f)} onChange={(e) => setF({ ...f, ...fromGoalValue(e.target.value) })}>
              {goalOptions(w.sources).map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
            </select>
          </span>
        </div>
        <div className="rs-r2"><span className="rs-lbl">Days</span><Days value={f.days} onChange={(days) => setF({ ...f, days })} /></div>
        <div className="rs-r2"><label htmlFor="ar-due">Due by</label>
          <select id="ar-due" className="ld-in" style={{ width: 150 }} value={f.dueBy} onChange={(e) => setF({ ...f, dueBy: e.target.value })}>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select>
        </div>
        <div className="rs-r2"><label htmlFor="ar-rem">Reminder</label>
          <select id="ar-rem" className="ld-in" style={{ width: 150 }} value={f.remindAt ?? ""} onChange={(e) => setF({ ...f, remindAt: e.target.value || null })}><option value="">None</option>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select>
        </div>
        <div className="rs-r2"><label htmlFor="ar-tell">Tell me</label>
          <select id="ar-tell" className="ld-in" style={{ width: 240 }} value={f.tell} onChange={(e) => setF({ ...f, tell: e.target.value as Tell })}>
            <option value="missed">When it's missed</option>
            <option value="done">Each time it's done</option>
            <option value="both">Both</option>
            <option value="none">No</option>
          </select>
        </div>
        <ErrorLine error={save.error} />
        <div className="rs-mfoot">
          <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ld-btn p" disabled={!f.name.trim() || !people.length || !f.days.length || save.isPending} onClick={add}>Add</button>
        </div>
      </div>
    </div>
  );
}
