import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { Where } from "../pages/Projects";

/** Templates: saved tasks, lists and docs to reuse. */

const pad = (n: number) => String(n).padStart(2, "0");
const todayMdy = () => {
  const d = new Date();
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
};
const fromMdy = (s: string) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  return m ? `${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))}` : null;
};
const KIND = { task: "Task", list: "List", doc: "Doc" } as const;

export function TemplatesPage({ orgId, onPick, onOpenTask, refresh }: { orgId: number; onPick: (w: Where) => void; onOpenTask: (id: number) => void; refresh: () => Promise<unknown> }) {
  const q = trpc.pj.templates.useQuery({ organizationId: orgId });
  const tree = trpc.pj.tree.useQuery({ organizationId: orgId });
  const [kind, setKind] = React.useState<"" | "task" | "list" | "doc">("");
  const [using, setUsing] = React.useState<number | null>(null);
  const [editing, setEditing] = React.useState<{ id: number; name: string; description: string } | null>(null);
  const update = trpc.pj.updateTemplate.useMutation({ onSuccess: () => { setEditing(null); void q.refetch(); } });
  const remove = trpc.pj.removeTemplate.useMutation({ onSuccess: () => { setEditing(null); void q.refetch(); } });
  const shown = (q.data ?? []).filter((t) => !kind || t.kind === kind);
  const tp = q.data?.find((t) => t.id === using);
  const [tab, setTab] = React.useState<"starter" | "saved">("starter");
  const [fb, setFb] = React.useState(false);
  const fbLists = trpc.pj.fbLists.useQuery({ organizationId: orgId });
  const starters = trpc.pj.starters.useQuery({ organizationId: orgId });
  const [group, setGroup] = React.useState<"practice" | "billing" | "hiring" | "team">("practice");
  const useStarter = trpc.pj.useStarter.useMutation({ onSuccess: async (r) => { await refresh(); onPick({ scope: "list", listId: r.listId }); } });
  return (
    <>
      <div className="gp-head" style={{ paddingBottom: 14 }}>
        <div className="gp-hrow">
          <span className="gp-ttl" style={{ fontSize: 18 }}>Templates</span>
        </div>
      </div>
      <div className="tp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "starter"} className={tab === "starter" ? "on" : ""} onClick={() => setTab("starter")}>Starter Templates</button>
        <button type="button" role="tab" aria-selected={tab === "saved"} className={tab === "saved" ? "on" : ""} onClick={() => setTab("saved")}>Saved by Your Team</button>
      </div>
      {tab === "starter" ? (
        <div className="gp-canvas" style={{ display: "block" }}>
          <div className="ld-ftabs" role="tablist" aria-label="Kind of template">
            {([["practice", "Practice"], ["billing", "Billing"], ["hiring", "Hiring"], ["team", "Team"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={group === k} className={`ld-ft ${group === k ? "on" : ""}`} onClick={() => setGroup(k)}>{label}</button>
            ))}
          </div>
          <ErrorLine error={starters.error || useStarter.error} />
          {group !== "team" && (
            <div className="tp-grid" style={{ marginTop: 14 }}>
              {(starters.data ?? []).filter((s) => s.group === group).map((s) => (
                <div key={s.key} className="tp-card">
                  <span className="tp-meta">{`${s.who} · ${s.count} tasks`}</span>
                  <b className="ld-hl tp-name">{s.name}</b>
                  <ul>{s.steps.map((x) => <li key={x}>{x}</li>)}</ul>
                  <span className="tp-acts"><button type="button" className="ld-btn p" disabled={useStarter.isPending} onClick={() => useStarter.mutate({ organizationId: orgId, key: s.key })}>Use Template</button></span>
                </div>
              ))}
            </div>
          )}
          {group === "team" && (
          <div className="tp-grid" style={{ marginTop: 14 }}>
            <div className="tp-card hl">
              <span className="tp-meta">List · Form · Dashboard · Daily Goals</span>
              <b className="ld-hl tp-name">Facebook Activity</b>
              <ul>
                <li>One row per post or comment</li>
                <li>Group, original post, link, exact words, replies, leads</li>
                <li>Screenshots of comments, each with a note</li>
                <li>Daily goals for comments and posts</li>
                <li>Dashboard of what's working</li>
              </ul>
              <span className="tp-acts">
                <button type="button" className="ld-btn p" onClick={() => setFb(true)}>Use Template</button>
                {(fbLists.data ?? []).length > 0 && <button type="button" className="ld-btn" onClick={() => onPick({ scope: "activity", listId: fbLists.data![0].listId })}>Open</button>}
              </span>
            </div>
            <div className="tp-card">
              <span className="tp-meta">Repeating Tasks · Goals</span>
              <b className="ld-hl tp-name">Daily Responsibilities</b>
              <ul>
                <li>Repeating weekday tasks per person</li>
                <li>A link, file, count or checkbox to complete</li>
                <li>8:00 AM notice and an optional reminder</li>
              </ul>
              <span className="tp-acts"><button type="button" className="ld-btn p" onClick={() => onPick({ scope: "team" })}>Set Up</button></span>
            </div>
          </div>
          )}
        </div>
      ) : (
      <>
      <div className="gp-tool">
        <span className="gp-tool-l">
          {(["", "list", "task", "doc"] as const).map((k) => (
            <button key={k || "all"} type="button" className={`gp-fb ${kind === k ? "sel" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k ? `${KIND[k]}s` : "All"}
            </button>
          ))}
        </span>
        <span className="ld-small ld-muted">Save any task, list or doc as a template from its ··· menu.</span>
      </div>
      <div className="gp-canvas" style={{ display: "block" }}>
        <ErrorLine error={q.error || update.error || remove.error} />
        <div className="gp-tpls">
          {shown.map((t) =>
            editing?.id === t.id ? (
              <div key={t.id} className="gp-tpl">
                <input className="ld-in xs" aria-label="Template Name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                <textarea className="ld-ta" rows={2} aria-label="Description" placeholder="What it's for" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
                <span className="ld-row">
                  <button type="button" className="ld-btn sm" onClick={() => setEditing(null)}>Cancel</button>
                  <button type="button" className="ld-btn p sm" disabled={update.isPending} onClick={() => update.mutate({ organizationId: orgId, ...editing })}>Save</button>
                </span>
                <button type="button" className="gp-link danger" style={{ alignSelf: "flex-start" }} onClick={() => window.confirm(`Delete the template "${t.name}"?`) && remove.mutate({ organizationId: orgId, id: t.id })}>Delete Template</button>
              </div>
            ) : (
              <div key={t.id} className="gp-tpl">
                <span className="ld-between">
                  <span className="gp-chip">{KIND[t.kind]}</span>
                  <span className="ld-small ld-muted">{t.folderName}</span>
                </span>
                <b>{t.name}</b>
                <span className="ld-small ld-muted">{t.description || t.summary}</span>
                <span className="ld-row" style={{ marginTop: 4 }}>
                  <button type="button" className="ld-btn sm" onClick={() => setUsing(t.id)}>Use</button>
                  <button type="button" className="ld-btn sm" onClick={() => setEditing({ id: t.id, name: t.name, description: t.description })}>Edit</button>
                </span>
              </div>
            )
          )}
        </div>
        {q.data && !shown.length && <div className="gp-gl gp-empty">No templates yet. Open a task or a list and pick "Save as a template" from its ··· menu.</div>}
      </div>
      </>
      )}
      {fb && <UseFacebook orgId={orgId} onClose={() => setFb(false)} onMade={(listId) => { setFb(false); void fbLists.refetch(); void refresh(); onPick({ scope: "activity", listId }); }} />}
      {tp && (
        <UseTemplate
          orgId={orgId}
          t={tp}
          folders={tree.data?.folders.map((f) => ({ id: f.id, name: f.name })) ?? []}
          lists={[...(tree.data?.folders ?? []).flatMap((f) => f.lists.map((l) => ({ id: l.id, name: `${f.name} › ${l.name}` }))), ...(tree.data?.loose ?? []).map((l) => ({ id: l.id, name: l.name }))]}
          onClose={() => setUsing(null)}
          onMade={async (r) => {
            setUsing(null);
            await refresh();
            if (r.kind === "list") onPick({ scope: "list", listId: r.id });
            else if (r.kind === "doc") onPick({ scope: "doc", id: r.id });
            else {
              onPick({ scope: "list", listId: r.listId! });
              onOpenTask(r.id);
            }
          }}
        />
      )}
    </>
  );
}

type Tpl = { id: number; kind: "task" | "list" | "doc"; name: string };
function UseTemplate({ orgId, t, folders, lists, onClose, onMade }: { orgId: number; t: Tpl; folders: { id: number; name: string }[]; lists: { id: number; name: string }[]; onClose: () => void; onMade: (r: { kind: string; id: number; listId: number | null }) => void }) {
  const use = trpc.pj.useTemplate.useMutation({ onSuccess: onMade });
  const [name, setName] = React.useState(t.kind === "list" ? `${t.name}: 2` : t.kind === "doc" ? t.name : "");
  const [folderId, setFolderId] = React.useState<number | null>(folders[0]?.id ?? null);
  const [listId, setListId] = React.useState<number | null>(lists[0]?.id ?? null);
  const [start, setStart] = React.useState(todayMdy());
  const [keep, setKeep] = React.useState({ assignees: true, dates: true, attachments: true, comments: false });
  const [err, setErr] = React.useState<string | null>(null);
  const go = () => {
    const startDate = start.trim() ? fromMdy(start) : null;
    if (start.trim() && !startDate) return setErr("Type the start date as MM/DD/YYYY.");
    setErr(null);
    use.mutate({ organizationId: orgId, id: t.id, name, folderId, listId: listId ?? undefined, startDate, keep });
  };
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label={`Use ${t.name}`}>
      <div className="gp-mbox" style={{ width: 640 }}>
        <div className="ld-between gp-mhead">
          <b style={{ fontSize: 17 }}>Use "{t.name}"</b>
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
            <button type="button" className="ld-btn p" disabled={use.isPending || (t.kind === "task" && !listId)} onClick={go}>Make It</button>
          </span>
        </div>
        <div className="gp-xedit" style={{ padding: "4px 20px 20px" }}>
          <label htmlFor="ut-name">{t.kind === "list" ? "New list name" : t.kind === "doc" ? "Doc title" : "Task name"}</label>
          <input id="ut-name" className="ld-in xs" placeholder={t.kind === "task" ? "Same as the template" : ""} value={name} onChange={(e) => setName(e.target.value)} />
          {t.kind === "task" ? (
            <>
              <label htmlFor="ut-list">List</label>
              <select id="ut-list" className="ld-in xs" value={listId ?? ""} onChange={(e) => setListId(Number(e.target.value))}>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </>
          ) : (
            <>
              <label htmlFor="ut-folder">Folder</label>
              <select id="ut-folder" className="ld-in xs" value={folderId ?? ""} onChange={(e) => setFolderId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">No folder</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </>
          )}
          {t.kind !== "doc" && (
            <>
              <label htmlFor="ut-start">Start date</label>
              <input id="ut-start" className="ld-in xs" style={{ width: 140 }} placeholder="MM/DD/YYYY" value={start} onChange={(e) => setStart(e.target.value)} />
            </>
          )}
          {t.kind === "list" && (
            <>
              <span>Keep</span>
              <span className="ld-row ld-small" style={{ flexWrap: "wrap", gap: 14 }}>
                <label className="ld-row"><input type="checkbox" className="gp-cbx" checked={keep.assignees} onChange={(e) => setKeep({ ...keep, assignees: e.target.checked })} /> Assignees</label>
                <label className="ld-row"><input type="checkbox" className="gp-cbx" checked={keep.dates} onChange={(e) => setKeep({ ...keep, dates: e.target.checked })} /> Due dates, moved to the start date</label>
                <label className="ld-row"><input type="checkbox" className="gp-cbx" checked={keep.attachments} onChange={(e) => setKeep({ ...keep, attachments: e.target.checked })} /> Attachments</label>
                <label className="ld-row"><input type="checkbox" className="gp-cbx" checked={keep.comments} onChange={(e) => setKeep({ ...keep, comments: e.target.checked })} /> Comments</label>
              </span>
            </>
          )}
        </div>
        <div style={{ padding: "0 20px 16px" }}>
          <ErrorLine error={err ? { message: err } : use.error} />
        </div>
      </div>
    </div>
  );
}

/** Save a task, list or doc as a template. */
export function SaveTemplate({ orgId, kind, sourceId, name, onClose }: { orgId: number; kind: "task" | "list" | "doc"; sourceId: number; name: string; onClose: () => void }) {
  const utils = trpc.useUtils();
  const save = trpc.pj.saveTemplate.useMutation({ onSuccess: async () => { await utils.pj.templates.invalidate(); setDone(true); } });
  const [n, setN] = React.useState(name);
  const [desc, setDesc] = React.useState("");
  const [done, setDone] = React.useState(false);
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="Save as a Template">
      <div className="gp-mbox" style={{ width: 560 }}>
        <div className="ld-between gp-mhead">
          <b style={{ fontSize: 17 }}>{done ? "Saved" : `Save this ${kind} as a template`}</b>
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={onClose}>{done ? "Close" : "Cancel"}</button>
            {!done && <button type="button" className="ld-btn p" disabled={save.isPending} onClick={() => save.mutate({ organizationId: orgId, kind, sourceId, name: n, description: desc })}>Save</button>}
          </span>
        </div>
        {done ? (
          <p className="ld-small" style={{ padding: "0 20px 20px", margin: 0 }}>It's in Templates. Use it from there, or from "+ Task ▾".</p>
        ) : (
          <div className="gp-xedit" style={{ padding: "4px 20px 20px" }}>
            <label htmlFor="st-name">Name</label>
            <input id="st-name" className="ld-in xs" placeholder="Same as now" value={n} onChange={(e) => setN(e.target.value)} />
            <label htmlFor="st-desc">What it's for</label>
            <input id="st-desc" className="ld-in xs" value={desc} onChange={(e) => setDesc(e.target.value)} />
            <span />
            <span className="ld-small ld-muted">{kind === "list" ? "Keeps its statuses, fields and tasks, with dates counted from the start." : kind === "task" ? "Keeps its subtasks, checklist, fields and how it repeats." : "Keeps the doc's pages and words."}</span>
            <ErrorLine error={save.error} />
          </div>
        )}
      </div>
    </div>
  );
}

/** "+ Task ▾ → From a template": pick a task template and a list. */
export function UseTaskTemplate({ orgId, listId, lists, onClose, onMade }: { orgId: number; listId: number | null; lists: { id: number; name: string }[]; onClose: () => void; onMade: (taskId: number) => void }) {
  const q = trpc.pj.templates.useQuery({ organizationId: orgId });
  const use = trpc.pj.useTemplate.useMutation({ onSuccess: (r) => onMade(r.id) });
  const tasks = (q.data ?? []).filter((t) => t.kind === "task");
  const [id, setId] = React.useState<number | null>(null);
  const [list, setList] = React.useState<number | null>(listId);
  React.useEffect(() => { if (!id && tasks[0]) setId(tasks[0].id); }, [tasks, id]);
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="New task from a template">
      <div className="gp-mbox" style={{ width: 560 }}>
        <div className="ld-between gp-mhead">
          <b style={{ fontSize: 17 }}>New task from a template</b>
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
            <button type="button" className="ld-btn p" disabled={!id || !list || use.isPending} onClick={() => id && list && use.mutate({ organizationId: orgId, id, listId: list })}>Make It</button>
          </span>
        </div>
        <div className="gp-xedit" style={{ padding: "4px 20px 20px" }}>
          {q.data && !tasks.length ? (
            <span className="ld-small ld-muted" style={{ gridColumn: "1 / -1" }}>No task templates yet. Open a task and pick "Save as a template" from its ··· menu.</span>
          ) : (
            <>
              <label htmlFor="ut-t">Template</label>
              <select id="ut-t" className="ld-in xs" value={id ?? ""} onChange={(e) => setId(Number(e.target.value))}>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <label htmlFor="ut-l">List</label>
              <select id="ut-l" className="ld-in xs" value={list ?? ""} onChange={(e) => setList(Number(e.target.value))}>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </>
          )}
          <ErrorLine error={use.error} />
        </div>
      </div>
    </div>
  );
}

const TIMES = Array.from({ length: 35 }, (_, i) => {
  const m = 5 * 60 + i * 30;
  const h = Math.floor(m / 60);
  return { v: `${pad(h)}:${pad(m % 60)}`, label: `${h % 12 || 12}:${pad(m % 60)} ${h < 12 ? "AM" : "PM"}` };
});

/** Use Facebook Activity: who posts, daily goals, the reminder and what you hear about. */
function UseFacebook({ orgId, onClose, onMade }: { orgId: number; onClose: () => void; onMade: (listId: number) => void }) {
  const team = trpc.pj.team.useQuery();
  const people = team.data?.workspaces.find((w) => w.orgId === orgId)?.people ?? [];
  const [f, setF] = React.useState({ userId: 0, comments: "10", posts: "1", remindAt: "15:00", dueBy: "17:00", tell: "missed" as "none" | "missed" | "done" | "both" });
  const make = trpc.pj.fbInstall.useMutation({ onSuccess: (r) => onMade(r.listId) });
  const who = f.userId || people[0]?.id || 0;
  return (
    <div className="gp-modal" role="dialog" aria-modal="true" aria-label="Use Facebook Activity" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rs-modal">
        <h2 className="ld-hl">Use Facebook Activity</h2>
        {!team.isLoading && !people.length && <p className="ld-small">Only owners and admins can use this template.</p>}
        <div className="rs-r2"><label htmlFor="fb-who">Who posts</label>
          <select id="fb-who" className="ld-in" value={who} onChange={(e) => setF({ ...f, userId: Number(e.target.value) })}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </div>
        <div className="rs-r2"><span className="rs-lbl">Daily goals</span>
          <span className="ld-row" style={{ flexWrap: "wrap" }}>
            <input className="ld-in xs" style={{ width: 64 }} aria-label="Comments a Day" inputMode="numeric" value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value.replace(/\D/g, "") })} /> comments
            <input className="ld-in xs" style={{ width: 64 }} aria-label="Posts a Day" inputMode="numeric" value={f.posts} onChange={(e) => setF({ ...f, posts: e.target.value.replace(/\D/g, "") })} /> posts, weekdays
          </span>
        </div>
        <div className="rs-r2"><span className="rs-lbl">Groups</span><span className="ld-small">Typed when each post is logged. Groups used before come up as you type.</span></div>
        <div className="rs-r2"><label htmlFor="fb-due">Goal by</label><select id="fb-due" className="ld-in" style={{ width: 150 }} value={f.dueBy} onChange={(e) => setF({ ...f, dueBy: e.target.value })}>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select></div>
        <div className="rs-r2"><label htmlFor="fb-rem">Reminder</label><select id="fb-rem" className="ld-in" style={{ width: 150 }} value={f.remindAt} onChange={(e) => setF({ ...f, remindAt: e.target.value })}><option value="">None</option>{TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select></div>
        <div className="rs-r2"><label htmlFor="fb-tell">Tell me</label>
          <select id="fb-tell" className="ld-in" style={{ width: 260 }} value={f.tell} onChange={(e) => setF({ ...f, tell: e.target.value as typeof f.tell })}>
            <option value="missed">When a day misses its goal</option>
            <option value="done">Each time a goal is met</option>
            <option value="both">Both</option>
            <option value="none">No</option>
          </select>
        </div>
        <div className="tp-makes"><b>This makes:</b> a Facebook Activity list with its fields, the Log a Post form, a dashboard, and daily comment and post goals on Team Responsibilities.</div>
        <ErrorLine error={make.error || team.error} />
        <div className="rs-mfoot">
          <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ld-btn p" disabled={!who || make.isPending} onClick={() => make.mutate({ organizationId: orgId, userId: who, comments: Number(f.comments) || 0, posts: Number(f.posts) || 0, remindAt: f.remindAt || null, dueBy: f.dueBy, tell: f.tell })}>{make.isPending ? "Creating" : "Create"}</button>
        </div>
      </div>
    </div>
  );
}
