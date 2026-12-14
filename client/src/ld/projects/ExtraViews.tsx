import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { PjCtx, Where } from "../pages/Projects";

/**
 * Three more views on a list (Activity, Chat, Embed) and Search Everything.
 * Each one asks the server, which shows only what this person can open.
 */

const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function stamp(iso: string) {
  const d = new Date(iso);
  const h = d.getHours();
  return `${MO[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** What changed on these tasks, newest first. */
export function ActivityView({ c }: { c: PjCtx }) {
  const q = trpc.pj.activity.useQuery({ organizationId: c.orgId, listId: c.listId }, { enabled: c.orgId > 0, refetchInterval: 30_000 });
  const [only, setOnly] = React.useState<"all" | "comment" | "activity">("all");
  const rows = (q.data ?? []).filter((r) => only === "all" || r.kind === only);
  return (
    <div className="gp-xv">
      <div className="gp-xv-tabs" role="tablist" aria-label="Show">
        {([["all", "Everything"], ["comment", "Comments"], ["activity", "Changes"]] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={only === k} className={only === k ? "on" : ""} onClick={() => setOnly(k)}>{label}</button>
        ))}
      </div>
      <ErrorLine error={q.error} />
      {q.isLoading && <div className="ld-empty">Loading...</div>}
      {q.data && !rows.length && <div className="ld-empty">Nothing has happened here yet.</div>}
      <div className="gp-xv-feed">
        {rows.map((r) => (
          <div key={r.id} className="gp-xv-row">
            <div className="gp-xv-main">
              <b>{r.who}</b>
              <span>{r.body}</span>
              <span className="gp-xv-meta">{`${r.task}${c.listId ? "" : ` · ${r.list}`} · ${stamp(r.at)}`}</span>
            </div>
            <button type="button" className="ld-btn sm gp-xv-btn" onClick={() => c.open(r.taskId)}>Open Task</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A conversation that lives with the list. */
export function ChatView({ c }: { c: PjCtx }) {
  const utils = trpc.useUtils();
  const q = trpc.pj.chat.useQuery({ organizationId: c.orgId, listId: c.listId }, { enabled: c.orgId > 0, refetchInterval: 8_000 });
  const [text, setText] = React.useState("");
  const again = () => utils.pj.chat.invalidate();
  const post = trpc.pj.postChat.useMutation({ onSuccess: async () => { setText(""); await again(); } });
  const remove = trpc.pj.removeChat.useMutation({ onSuccess: again });
  const end = React.useRef<HTMLDivElement>(null);
  const n = q.data?.length ?? 0;
  React.useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [n]);
  const canPost = c.listId ? c.level !== "view" : true;
  const send = () => { if (text.trim() && !post.isPending) post.mutate({ organizationId: c.orgId, listId: c.listId, body: text }); };
  return (
    <div className="gp-xv gp-xv-chat">
      <ErrorLine error={q.error || post.error || remove.error} />
      <div className="gp-xv-feed">
        {q.data && !n && <div className="ld-empty">No messages yet. Start the conversation about this work.</div>}
        {(q.data ?? []).map((m) => (
          <div key={m.id} className="gp-xv-row">
            <div className="gp-xv-main">
              <span><b>{m.who}</b> <span className="gp-xv-meta">{stamp(m.at)}</span></span>
              <span style={{ whiteSpace: "pre-wrap" }}>{m.body}</span>
            </div>
            {m.mine && <button type="button" className="ld-btn sm gp-xv-btn" disabled={remove.isPending} onClick={() => { if (window.confirm("Delete this message?")) remove.mutate({ organizationId: c.orgId, id: m.id }); }}>Delete</button>}
          </div>
        ))}
        <div ref={end} />
      </div>
      {canPost && (
        <div className="gp-xv-compose">
          <textarea className="ld-in" rows={2} aria-label="Message" placeholder="Write a message" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <button type="button" className="ld-btn p" disabled={!text.trim() || post.isPending} onClick={send}>Send</button>
        </div>
      )}
    </div>
  );
}

/** A web page shown beside the work: a sheet, a form, a report. */
export function EmbedView({ c }: { c: PjCtx }) {
  const utils = trpc.useUtils();
  const q = trpc.pj.embed.useQuery({ organizationId: c.orgId, listId: c.listId }, { enabled: c.orgId > 0 });
  const [editing, setEditing] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const save = trpc.pj.setEmbed.useMutation({ onSuccess: async () => { setEditing(false); await utils.pj.embed.invalidate(); } });
  const have = q.data?.url ?? "";
  const canEdit = c.listId ? c.level === "full" : true;
  return (
    <div className="gp-xv">
      <div className="gp-xv-bar">
        <b>Web Address</b>
        {editing ? (
          <>
            <input className="ld-in xs" style={{ flex: 1, minWidth: 200 }} autoFocus aria-label="Web address" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button type="button" className="ld-btn sm" onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className="ld-btn p sm" disabled={save.isPending} onClick={() => save.mutate({ organizationId: c.orgId, listId: c.listId, url })}>Save</button>
          </>
        ) : (
          <>
            <span className="gp-ell" style={{ flex: 1 }}>{have || "None yet"}</span>
            {have && <a className="ld-btn sm" href={have} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>Open in New Tab</a>}
            {canEdit && <button type="button" className="ld-btn sm" onClick={() => { setUrl(have); setEditing(true); }}>Edit</button>}
          </>
        )}
      </div>
      <ErrorLine error={q.error || save.error} />
      {have ? (
        <iframe className="gp-xv-frame" title="Embedded page" src={have} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />
      ) : (
        q.data && <div className="ld-empty">Add a web address to show a page here. Some sites do not allow being shown inside another app; use Open in New Tab for those.</div>
      )}
    </div>
  );
}

/** Search Everything: tasks, lists, folders, docs and comments. */
export function SearchEverything({ orgId, onPick, onClose }: { orgId: number; onPick: (w: Where) => void; onClose: () => void }) {
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  const r = trpc.pj.search.useQuery({ organizationId: orgId, q }, { enabled: orgId > 0 && q.length >= 2 });
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const go = (w: Where) => { onPick(w); onClose(); };
  const task = (listId: number, id: number) => { window.location.assign(`/projects?list=${listId}&task=${id}`); };
  const d = r.data;
  const none = d && !d.tasks.length && !d.lists.length && !d.folders.length && !d.docs.length && !d.comments.length;
  const group = (title: string, rows: React.ReactNode[]) => (rows.length ? <div className="gp-sx-g"><h3 className="ld-hl">{title}</h3>{rows}</div> : null);
  return (
    <div className="gp-sx-back" role="dialog" aria-modal="true" aria-label="Search Everything" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gp-sx">
        <div className="gp-sx-top">
          <input className="ld-in" autoFocus aria-label="Search" placeholder="Search tasks, lists, folders, docs and comments" value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" className="ld-btn" onClick={onClose}>Close</button>
        </div>
        <ErrorLine error={r.error} />
        <div className="gp-sx-body">
          {q.length < 2 && <div className="ld-empty">Type at least two letters.</div>}
          {r.isLoading && q.length >= 2 && <div className="ld-empty">Searching...</div>}
          {none && <div className="ld-empty">{`Nothing matches "${q}".`}</div>}
          {d && group("Tasks", d.tasks.map((t) => (
            <button key={`t${t.id}`} type="button" className="gp-sx-row" onClick={() => task(t.listId, t.id)}><b className={t.done ? "done" : ""}>{t.name}</b><span>{`${t.list} · ${t.status}`}</span></button>
          )))}
          {d && group("Lists", d.lists.map((l) => (
            <button key={`l${l.id}`} type="button" className="gp-sx-row" onClick={() => go({ scope: "list", listId: l.id })}><b>{l.name}</b></button>
          )))}
          {d && group("Folders", d.folders.map((f) => (
            <button key={`f${f.id}`} type="button" className="gp-sx-row" onClick={() => go({ scope: "folder", folderId: f.id, tab: "overview" })}><b>{f.name}</b></button>
          )))}
          {d && group("Docs", d.docs.map((x) => (
            <button key={`d${x.id}`} type="button" className="gp-sx-row" onClick={() => go({ scope: "doc", id: x.id })}><b>{x.name}</b></button>
          )))}
          {d && group("Comments", d.comments.map((x) => (
            <button key={`c${x.id}`} type="button" className="gp-sx-row" onClick={() => { const t = d.tasks.find((y) => y.id === x.taskId); if (t) task(t.listId, t.id); else window.location.assign(`/projects?task=${x.taskId}`); }}><b>{x.task}</b><span>{`${x.who}: ${x.body}`}</span></button>
          )))}
        </div>
      </div>
    </div>
  );
}
