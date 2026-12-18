import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { Outputs } from "../types";

/**
 * Facebook Activity (2026-12-18): the list of every post, comment and reply
 * someone made in a Facebook group, each opening in place with the original
 * post, what they said, screenshots of the comments with a note each, and
 * replies, leads and demo; a dashboard of what works; and Log a Post, the
 * form used right after posting (also from a phone).
 */

type Page = Outputs["pj"]["fbPage"];
type Entry = Page["entries"][number];
type Shot = { id: number; name: string; url: string; kind: string; note?: string };
const TYPES = ["Comment", "Post", "Reply"] as const;

const fmtDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtWeekday = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtAt = (iso: string) => {
  const x = new Date(iso);
  return `${x.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} at ${x.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
};

/** Screenshots picked or dropped, each with a note under it. */
function ShotPicker({ orgId, value, onChange }: { orgId: number; value: Shot[]; onChange: (s: Shot[]) => void }) {
  const [busy, setBusy] = React.useState(false);
  const add = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    const { uploadFile } = await import("../meta");
    const added: Shot[] = [];
    for (const file of files.slice(0, 12 - value.length)) {
      try {
        const r = await uploadFile("work", file, { organizationId: orgId, employeeId: 0 });
        added.push({ id: r.id, name: r.name, url: r.url, kind: r.kind, note: "" });
      } catch {
        // Skipped.
      }
    }
    setBusy(false);
    onChange([...value, ...added]);
  };
  return (
    <div className="fa-shots-pick" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void add(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"))); }}>
      {value.length > 0 && (
        <div className="fa-thumbs">
          {value.map((s, i) => (
            <div key={s.id} className="fa-thumb">
              <img src={s.url} alt={s.note || s.name} />
              <input className="ld-in xs" aria-label="Note" placeholder="Add a note" value={s.note ?? ""} onChange={(e) => onChange(value.map((x, k) => (k === i ? { ...x, note: e.target.value } : x)))} />
              <button type="button" className="fa-thumb-x" aria-label="Remove Screenshot" onClick={() => onChange(value.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
        </div>
      )}
      <label className="ld-btn fa-wide">
        {busy ? "Uploading" : "Add Screenshots"}
        <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; void add(f); }} />
      </label>
    </div>
  );
}

/** Log a Post: right after posting. A Comment or Reply asks for the original post. */
export function LogPost({ orgId, listId, groups, onClose, onSaved }: { orgId: number; listId: number; groups: string[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = React.useState({ group: "", type: "Comment" as (typeof TYPES)[number], origBy: "", orig: "", link: "", said: "" });
  const [shots, setShots] = React.useState<Shot[]>([]);
  const [origShot, setOrigShot] = React.useState<Shot[]>([]);
  const [suggest, setSuggest] = React.useState(false);
  const log = trpc.pj.fbLog.useMutation({ onSuccess: onSaved });
  const typed = f.group.trim().toLowerCase();
  const matches = groups.filter((g) => !typed || g.toLowerCase().includes(typed)).slice(0, 6);
  const isNew = !!typed && !groups.some((g) => g.toLowerCase() === typed);
  const answering = f.type !== "Post";
  const ok = f.group.trim() && /^https?:\/\/\S+$/i.test(f.link.trim()) && f.said.trim() && (!answering || f.orig.trim());
  const save = () => log.mutate({ organizationId: orgId, listId, ...f, shots: [...origShot.map((s) => ({ ...s, note: s.note || "The original post" })), ...shots] });
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="Log a Post" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fa-log">
        <h2 className="ld-hl">Log a Post</h2>
        <div className="fa-f fa-ta">
          <label className="fa-lbl" htmlFor="fa-group">Group *</label>
          <input id="fa-group" className="ld-in" autoComplete="off" placeholder="Type the group's name" value={f.group} onFocus={() => setSuggest(true)} onBlur={() => setTimeout(() => setSuggest(false), 150)} onChange={(e) => { setF({ ...f, group: e.target.value }); setSuggest(true); }} />
          {suggest && (matches.length > 0 || isNew) && (
            <div className="fa-ta-list" role="listbox">
              {matches.map((g) => (
                <button key={g} type="button" role="option" aria-selected={g === f.group} onMouseDown={(e) => e.preventDefault()} onClick={() => { setF({ ...f, group: g }); setSuggest(false); }}>{g}</button>
              ))}
              {isNew && <span className="fa-ta-new">New group: "{f.group.trim()}"</span>}
            </div>
          )}
        </div>
        <div className="fa-f">
          <span className="fa-lbl">Type</span>
          <span className="fa-seg" role="radiogroup" aria-label="Type">
            {TYPES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={f.type === t} className={f.type === t ? "on" : ""} onClick={() => setF({ ...f, type: t })}>{t}</button>
            ))}
          </span>
        </div>
        {answering && (
          <div className="fa-orig">
            <b>The Original Post</b>
            <div className="fa-f"><label className="fa-lbl" htmlFor="fa-oby">Who Posted It</label><input id="fa-oby" className="ld-in" value={f.origBy} onChange={(e) => setF({ ...f, origBy: e.target.value })} /></div>
            <div className="fa-f"><label className="fa-lbl" htmlFor="fa-orig">What It Said *</label><textarea id="fa-orig" className="ld-in fa-ta2" value={f.orig} onChange={(e) => setF({ ...f, orig: e.target.value })} /></div>
            <div className="fa-f"><span className="fa-lbl">Screenshot of It</span><ShotPicker orgId={orgId} value={origShot} onChange={setOrigShot} /></div>
          </div>
        )}
        <div className="fa-f"><label className="fa-lbl" htmlFor="fa-link">{answering ? `Link to Your ${f.type}` : "Link to Your Post"} *</label><input id="fa-link" className="ld-in" inputMode="url" placeholder="https://" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} /></div>
        <div className="fa-f"><label className="fa-lbl" htmlFor="fa-said">What You Said *</label><textarea id="fa-said" className="ld-in fa-ta2" value={f.said} onChange={(e) => setF({ ...f, said: e.target.value })} /></div>
        <div className="fa-f"><span className="fa-lbl">Screenshots of Comments</span><ShotPicker orgId={orgId} value={shots} onChange={setShots} /></div>
        <ErrorLine error={log.error} />
        <div className="fa-foot">
          <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ld-btn p" disabled={!ok || log.isPending} onClick={save}>{log.isPending ? "Saving" : "Save Post"}</button>
        </div>
      </div>
    </div>
  );
}

/** One entry opened in place: the original post, what was said, screenshots, results and feedback. */
function EntryDetail({ orgId, e, fields, manager, canEdit, refresh }: { orgId: number; e: Entry; fields: Page["fields"]; manager: boolean; canEdit: boolean; refresh: () => Promise<unknown> }) {
  const [editing, setEditing] = React.useState(false);
  const [r, setR] = React.useState({ replies: String(e.replies), leads: String(e.leads), demo: e.demo });
  const [adding, setAdding] = React.useState<Shot[] | null>(null);
  const [text, setText] = React.useState("");
  const up = trpc.pj.update.useMutation({ onSuccess: async () => { setEditing(false); await refresh(); } });
  const shots = trpc.pj.fbShots.useMutation({ onSuccess: async () => { setAdding(null); await refresh(); } });
  const fb = trpc.pj.feedback.useMutation({ onSuccess: async () => { setText(""); await refresh(); } });
  const saveResults = () => up.mutate({ organizationId: orgId, id: e.id, patch: { fields: { ...(e.raw as Record<string, unknown>), [fields.replies]: Number(r.replies) || 0, [fields.leads]: Number(r.leads) || 0, [fields.demo]: r.demo } } });
  return (
    <div className="fa-detail">
      <div className="fa-dl">
        <div className="fa-meta"><b>{e.by}</b> · {fmtAt(e.at)} · {e.type} in {e.group} · <a className="gp-link" href={e.link} target="_blank" rel="noreferrer">Open on Facebook</a></div>
        {e.type !== "Post" && (
          <>
            <b className="fa-h">The Original Post{e.origBy ? `, by ${e.origBy}` : ""}</b>
            <div className="fa-quote o">{e.orig || "Not added."}</div>
          </>
        )}
        <b className="fa-h">What {e.by.split(" ")[0]} Said</b>
        <div className="fa-quote">{e.said}</div>
        <div className="ld-between" style={{ marginTop: 10 }}>
          <b className="fa-h" style={{ margin: 0 }}>Screenshots · {e.shots.length}</b>
          {canEdit && adding === null && <button type="button" className="ld-btn" onClick={() => setAdding([])}>Add Screenshots</button>}
        </div>
        {adding !== null && (
          <div className="fa-adding">
            <ShotPicker orgId={orgId} value={adding} onChange={setAdding} />
            <div className="ld-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="ld-btn" onClick={() => setAdding(null)}>Cancel</button>
              <button type="button" className="ld-btn p" disabled={!adding.length || shots.isPending} onClick={() => shots.mutate({ organizationId: orgId, taskId: e.id, shots: [...(e.shots as Shot[]), ...adding] })}>Save</button>
            </div>
          </div>
        )}
        {e.shots.length > 0 ? (
          <div className="fa-gallery">
            {(e.shots as Shot[]).map((s) => (
              <a key={s.id} className="fa-shot" href={s.url} target="_blank" rel="noreferrer">
                <img src={s.url} alt={s.note || s.name} />
                {s.note && <span><b>{e.by.split(" ")[0]}'s note</b>{s.note}</span>}
              </a>
            ))}
          </div>
        ) : adding === null ? <p className="ld-small">No screenshots yet.</p> : null}
        <ErrorLine error={shots.error} />
      </div>
      <div className="fa-dr">
        <div className="ld-between"><b className="fa-h" style={{ margin: 0 }}>Results</b>{canEdit && !editing && <button type="button" className="ld-btn sm" onClick={() => setEditing(true)}>Edit</button>}</div>
        {!editing ? (
          <div className="fa-res">
            <span>Replies</span><b>{e.replies}</b>
            <span>Leads</span><b>{e.leads}</b>
            <span>Demo Booked</span><b>{e.demo ? "Yes" : "No"}</b>
          </div>
        ) : (
          <div className="fa-res">
            <label htmlFor={`rp${e.id}`}>Replies</label><input id={`rp${e.id}`} className="ld-in xs" inputMode="numeric" value={r.replies} onChange={(x) => setR({ ...r, replies: x.target.value.replace(/\D/g, "") })} />
            <label htmlFor={`ld${e.id}`}>Leads</label><input id={`ld${e.id}`} className="ld-in xs" inputMode="numeric" value={r.leads} onChange={(x) => setR({ ...r, leads: x.target.value.replace(/\D/g, "") })} />
            <label htmlFor={`dm${e.id}`}>Demo Booked</label><input id={`dm${e.id}`} type="checkbox" className="gp-cbx" checked={r.demo} onChange={(x) => setR({ ...r, demo: x.target.checked })} />
            <span />
            <span className="ld-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="ld-btn sm" onClick={() => { setEditing(false); setR({ replies: String(e.replies), leads: String(e.leads), demo: e.demo }); }}>Cancel</button>
              <button type="button" className="ld-btn p sm" disabled={up.isPending} onClick={saveResults}>Save</button>
            </span>
          </div>
        )}
        <ErrorLine error={up.error} />
        <b className="fa-h">Feedback</b>
        {e.feedback.length ? e.feedback.map((x, i) => <div key={i} className="fa-fb"><b>{x.by}</b>: {x.body}<span className="ld-small"> · {fmtAt(x.at)}</span></div>) : <p className="ld-small">No feedback yet.</p>}
        {manager && (
          <>
            <input className="ld-in" aria-label="Feedback" placeholder={`Write feedback. ${e.by.split(" ")[0]} gets a notice.`} value={text} onChange={(x) => setText(x.target.value)} />
            <button type="button" className="ld-btn p" style={{ width: 140, marginTop: 8 }} disabled={!text.trim() || fb.isPending} onClick={() => fb.mutate({ organizationId: orgId, taskId: e.id, body: text })}>Send Feedback</button>
            <ErrorLine error={fb.error} />
          </>
        )}
      </div>
    </div>
  );
}

export function ActivityPage({ orgId, listId, startLog, onOpenList }: { orgId: number; listId: number; startLog?: boolean; onOpenList: () => void }) {
  const [range, setRange] = React.useState<"week" | "month" | "90">("month");
  const [tab, setTab] = React.useState<"list" | "dash">("list");
  const [logging, setLogging] = React.useState(!!startLog);
  const [open, setOpen] = React.useState<number | null>(null);
  const [copied, setCopied] = React.useState(false);
  const q = trpc.pj.fbPage.useQuery({ organizationId: orgId, listId, range }, { refetchInterval: 60_000 });
  const me = trpc.pj.me.useQuery({ organizationId: orgId });
  const utils = trpc.useUtils();
  const refresh = () => Promise.all([utils.pj.fbPage.invalidate(), utils.pj.home.invalidate(), utils.pj.team.invalidate()]);
  const d = q.data;
  const manager = me.data?.role === "owner" || me.data?.role === "admin";
  if (!d) return <div className="fa-page"><ErrorLine error={q.error} />{q.isLoading && <p className="ld-muted">Loading</p>}</div>;
  const share = () => {
    void navigator.clipboard?.writeText(`${window.location.origin}/projects?activity=${listId}&log=1`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const maxGroup = Math.max(1, ...d.byGroup.map((g) => g.count));
  const maxLeads = Math.max(1, ...d.byGroup.map((g) => g.leads));
  return (
    <div className="fa-page">
      <div className="fa-headrow">
        <h1 className="ld-hl">{d.list.name}</h1>
        <span className="ld-row">
          <button type="button" className="ld-btn" onClick={onOpenList}>Open as List</button>
          <button type="button" className="ld-btn" onClick={share}>{copied ? "Link Copied" : "Share Form"}</button>
          {d.canLog && <button type="button" className="ld-btn p" onClick={() => setLogging(true)}>Log a Post</button>}
        </span>
      </div>
      <div className="fa-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "list"} className={tab === "list" ? "on" : ""} onClick={() => setTab("list")}>List</button>
        <button type="button" role="tab" aria-selected={tab === "dash"} className={tab === "dash" ? "on" : ""} onClick={() => setTab("dash")}>Dashboard</button>
        <select className="ld-in xs fa-range" aria-label="Range" value={range} onChange={(e) => setRange(e.target.value as typeof range)}>
          <option value="week">This Week</option>
          <option value="month">This Month</option>
          <option value="90">Last 90 Days</option>
        </select>
      </div>
      {tab === "list" ? (
        <div className="fa-card">
          {!d.entries.length ? (
            <div className="gp-hempty">Nothing logged yet. Log a Post right after posting or commenting.</div>
          ) : (
            <div className="fa-scroll">
              <table className="fa-t">
                <thead><tr><th style={{ width: 100 }}>Date</th><th style={{ width: 140 }}>Group</th><th style={{ width: 78 }}>Type</th><th>Original Post</th><th>What They Said</th><th style={{ width: 64 }}>Replies</th><th style={{ width: 54 }}>Leads</th><th style={{ width: 54 }}>Demo</th><th style={{ width: 56 }}>Shots</th></tr></thead>
                <tbody>
                  {d.entries.map((e) => (
                    <React.Fragment key={e.id}>
                      <tr className={`fa-row ${open === e.id ? "on" : ""}`} role="button" tabIndex={0} aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)} onKeyDown={(k) => k.key === "Enter" && setOpen(open === e.id ? null : e.id)}>
                        <td>{fmtDay(e.day)}</td>
                        <td>{e.group}</td>
                        <td>{e.type}</td>
                        <td>{e.type === "Post" ? "None (own post)" : <><b className="fa-by">{e.origBy}</b><span className="fa-clamp">{e.orig}</span></>}</td>
                        <td><span className="fa-clamp">{e.said}</span></td>
                        <td>{e.replies}</td>
                        <td>{e.leads}</td>
                        <td>{e.demo ? "✓" : ""}</td>
                        <td>{e.shots.length || "None"}</td>
                      </tr>
                      {open === e.id && (
                        <tr className="fa-open"><td colSpan={9}><EntryDetail orgId={orgId} e={e} fields={d.fields} manager={manager} canEdit={d.canLog} refresh={refresh} /></td></tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="fa-card fa-pad">
            <h3 className="ld-hl fa-h3">Daily Goals, Week of {fmtDay(d.week[0].day)}</h3>
            <div className="fa-week">
              {d.week.map((w) => (
                <div key={w.day} className={`fa-day ${w.state}`}>
                  <b>{fmtWeekday(w.day)}</b>
                  {w.items.length ? w.items.map((x, i) => (
                    <div key={i} className="fa-goal">
                      <span>{x.label.replace(/^Facebook /, "")}{d.week.some((y) => y.items.some((z) => z.who !== x.who)) ? ` (${x.who.split(" ")[0]})` : ""}</span>
                      <span className="fa-gbar"><i className={x.have >= x.need ? "met" : ""} style={{ width: `${Math.min(100, Math.round((x.have / x.need) * 100))}%` }} /></span>
                      <span>{x.have}/{x.need}</span>
                    </div>
                  )) : <span className="ld-small">No goal</span>}
                  <span className={`fa-dstate ${w.state}`}>{w.state === "met" ? "Goal met" : w.state === "missed" ? "Missed" : w.state === "today" ? "Today" : w.state === "ahead" ? "Coming up" : ""}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="fa-stats">
            <div className="fa-card fa-stat"><span>Days Goal Met</span><b className="ld-num">{d.stats.daysMet} of {d.stats.daysCounted}</b></div>
            <div className="fa-card fa-stat"><span>Posts and Comments</span><b className="ld-num">{d.stats.count}</b></div>
            <div className="fa-card fa-stat"><span>Replies</span><b className="ld-num">{d.stats.replies}</b></div>
            <div className="fa-card fa-stat"><span>Leads</span><b className="ld-num">{d.stats.leads}</b></div>
            <div className="fa-card fa-stat"><span>Demos Booked</span><b className="ld-num">{d.stats.demos}</b></div>
          </div>
          <div className="fa-dgrid">
            <div className="fa-card fa-pad">
              <h3 className="ld-hl fa-h3">By Group</h3>
              <div className="fa-legend"><span><i className="a" /> Posts and comments</span><span><i className="b" /> Leads</span></div>
              {d.byGroup.length ? d.byGroup.map((g) => (
                <div key={g.group} className="fa-bg">
                  <span className="fa-bgn">{g.group}</span>
                  <span className="fa-bars"><span className="fa-gbar"><i style={{ width: `${Math.round((g.count / maxGroup) * 100)}%` }} /></span><span className="fa-gbar b"><i style={{ width: `${Math.round((g.leads / maxLeads) * 100)}%` }} /></span></span>
                  <span className="fa-bgv">{g.count} logged · {g.replies} replies · {g.leads} lead{g.leads === 1 ? "" : "s"}</span>
                </div>
              )) : <p className="ld-small">Nothing in this range.</p>}
              <h3 className="ld-hl fa-h3" style={{ marginTop: 14 }}>By Type</h3>
              <table className="fa-t"><thead><tr><th>Type</th><th>Count</th><th>Replies Each</th><th>Leads</th></tr></thead><tbody>{d.byType.map((t) => <tr key={t.type}><td>{t.type}</td><td>{t.count}</td><td>{t.repliesEach}</td><td>{t.leads}</td></tr>)}</tbody></table>
            </div>
            <div className="fa-card fa-pad">
              <h3 className="ld-hl fa-h3">Top Posts</h3>
              {d.top.length ? (
                <table className="fa-t"><thead><tr><th>What They Said</th><th style={{ width: 70 }}>Replies</th><th style={{ width: 60 }}>Leads</th></tr></thead><tbody>{d.top.map((e) => <tr key={e.id}><td><span className="fa-clamp">{e.said}</span>{e.type !== "Post" && e.origBy && <span className="fa-on">On {e.origBy}'s post</span>}</td><td>{e.replies}</td><td>{e.leads}</td></tr>)}</tbody></table>
              ) : <p className="ld-small">No replies or leads in this range yet.</p>}
              <h3 className="ld-hl fa-h3" style={{ marginTop: 14 }}>No Replies</h3>
              {d.noReplies.length ? (
                <table className="fa-t"><thead><tr><th>What They Said</th><th style={{ width: 150 }}>Group</th></tr></thead><tbody>{d.noReplies.map((e) => <tr key={e.id}><td><span className="fa-clamp">{e.said}</span></td><td>{e.group}</td></tr>)}</tbody></table>
              ) : <p className="ld-small">Every entry in this range got a reply.</p>}
            </div>
          </div>
        </>
      )}
      {logging && <LogPost orgId={orgId} listId={listId} groups={d.groups} onClose={() => setLogging(false)} onSaved={() => { setLogging(false); void refresh(); }} />}
    </div>
  );
}
