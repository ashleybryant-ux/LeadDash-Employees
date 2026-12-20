/* ============================================================
 * CONTENT STUDIO (2026-12-20)
 * ------------------------------------------------------------
 * For LeadDash Growth members, drawn to the approved mockup in the
 * product's dark green: Write (hooks, script, outline, written in the
 * member's own ChatGPT or Claude through the LeadDash connector, or
 * pasted in), Copy to teleprompter, Videos (kept 30 days, with a
 * countdown), Edit (trim, filler words, long pauses, captions, logo,
 * size) and Settings (ChatGPT and Claude connections, storage,
 * teleprompter).
 *
 * At /studio on the LeadDash Employees server, added to the LeadDash
 * platform menu; StudioApp.tsx signs the member in first. Videos go
 * straight from the browser to storage through signed links
 * (server/studio/routes.ts). The edited copy is rendered here in the
 * browser, so no video is processed on the server. The transcript for
 * captions is made on the server's side and this screen checks back
 * until it is ready.
 * Marketing only: the screen tells members to keep client information
 * out of scripts and videos.
 * ============================================================ */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const API_URL = '';
/** The member's Content Studio session (account.ts on the server), kept in this browser. */
export const SESSION_KEY = 'ld-studio-session';
const PROMPTER_LINK = 'leaddash-prompter://import';

type Kind = { key: string; label: string; sub: string; length: string };
type Tone = { key: string; label: string; words: string };
type Outline = { title: string; detail: string };
type Script = { id: string; title: string; kind: string; topic: string; hooks: string[]; script: string; outline: Outline[]; savedAt: string; savedBy: string; source?: string };
type Edit = { trimStart: number; trimEnd: number; removeFillers: boolean; removePauses: boolean; captions: 'bold' | 'clean' | 'boxed' | 'off'; logo: 'top-left' | 'top-right' | 'off'; size: 'wide' | 'tall' | 'square' };
type Video = { id: string; name: string; size: number; type: string; status: string; durationSec: number; width: number; height: number; uploadedAt: string | null; by: string; deletesAt: string | null; daysLeft: number; edited: { size: number; type: string; at: string } | null; edit: Edit | null; hasWords: boolean; transcript: string };
type Settings = { emailReminders: boolean; captionsReady: boolean };
type Conn = { id: string; app: 'chatgpt' | 'claude' | 'other'; appLabel: string; userName: string; mine: boolean; connectedAt: string; lastUsedAt: string | null };
type Data = { admin: boolean; kinds: Kind[]; tones: Tone[]; settings: Settings; connectorUrl: string; connections: Conn[]; scripts: Script[]; videos: Video[]; storage: { ready: boolean; used: number; cap: number; keepDays: number } };
type Word = { word: string; start: number; end: number };
type Tab = 'write' | 'videos' | 'edit' | 'settings';

const auth = (): Record<string, string> => { let t = ''; try { t = localStorage.getItem(SESSION_KEY) || ''; } catch { /* storage blocked */ } return t ? { Authorization: `Bearer ${t}` } : {}; };
async function request(path: string, method = 'GET', body?: unknown): Promise<any> {
  const r = await fetch(`${API_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...auth() },
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(body || {}) }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && d.code === 'SIGN_IN') { try { localStorage.removeItem(SESSION_KEY); } catch { /* storage blocked */ } window.dispatchEvent(new Event('ld-studio-signed-out')); }
  if (!r.ok || d.success === false) { const e: any = new Error(d.error || 'That could not be done. Try again.'); e.code = d.code; throw e; }
  return d;
}
/* A PUT straight to storage, with progress. */
function upload(url: string, file: Blob, type: string, onPct: (n: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', type);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error('The upload did not finish. Try again.')));
    x.onerror = () => reject(new Error('The upload did not finish. Check the connection and try again.'));
    x.send(file);
  });
}

export const day = (iso: string | null) => { const x = iso ? new Date(iso) : null; return !x || isNaN(x.getTime()) ? '' : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
const gb = (n: number) => (n / (1024 * 1024 * 1024)).toFixed(1);
const clock = (s: number) => { const t = Math.max(0, Math.round(s)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
const countdownColor = (d: number) => (d <= 2 ? '#b91c1c' : d <= 7 ? '#b45309' : '#14573f');
const wordsIn = (s: string) => (s.match(/\S+/g) || []).length;
const FILLER = ['um', 'uh', 'erm', 'er', 'ah', 'hmm', 'mm', 'umm', 'uhh'];
const norm = (w: string) => w.toLowerCase().replace(/[^a-z']/g, '');
const DEFAULT_EDIT: Edit = { trimStart: 0, trimEnd: 0, removeFillers: true, removePauses: true, captions: 'bold', logo: 'off', size: 'wide' };

/* The parts the edited video keeps (same rules as contentStudio.js). */
function cutsFor(words: Word[], edit: Edit): { start: number; end: number }[] {
  const cuts: { start: number; end: number }[] = [];
  if (edit.removeFillers) words.forEach((w) => { if (FILLER.indexOf(norm(w.word)) !== -1) cuts.push({ start: Math.max(0, w.start - 0.05), end: w.end + 0.05 }); });
  if (edit.removePauses) for (let i = 1; i < words.length; i++) { const g = words[i].start - words[i - 1].end; if (g >= 1.2) cuts.push({ start: words[i - 1].end + 0.25, end: words[i].start - 0.25 }); }
  return cuts;
}
function kept(duration: number, edit: Edit, words: Word[]) {
  const a = Math.min(Math.max(0, edit.trimStart), duration);
  const b = Math.max(a, Math.min(duration, edit.trimEnd > 0 ? edit.trimEnd : duration));
  const cs = cutsFor(words, edit).map((c) => ({ s: Math.max(a, c.start), e: Math.min(b, c.end) })).filter((c) => c.e > c.s).sort((x, y) => x.s - y.s);
  const out: { start: number; end: number }[] = [];
  let at = a;
  cs.forEach((c) => { if (c.s > at) out.push({ start: at, end: c.s }); at = Math.max(at, c.e); });
  if (b > at) out.push({ start: at, end: b });
  return out.filter((r) => r.end - r.start > 0.05);
}
/* Caption lines: up to six words, broken at a pause. */
function captionLines(words: Word[], edit: Edit) {
  const skip = new Set<number>();
  if (edit.removeFillers) words.forEach((w, i) => { if (FILLER.indexOf(norm(w.word)) !== -1) skip.add(i); });
  const lines: { start: number; end: number; text: string }[] = [];
  let cur: Word[] = [];
  const flush = () => { if (cur.length) lines.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.word.trim()).join(' ') }); cur = []; };
  words.forEach((w, i) => {
    if (skip.has(i)) return;
    if (cur.length && (cur.length >= 6 || w.start - cur[cur.length - 1].end > 0.7)) flush();
    cur.push(w);
  });
  flush();
  return lines;
}
const lineAt = (lines: { start: number; end: number; text: string }[], t: number) => { const l = lines.filter((x) => t >= x.start - 0.05 && t <= x.end + 0.35)[0]; return l ? l.text : ''; };

/* ---------------- rendering the edited video ---------------- */
const SIZES: Record<Edit['size'], [number, number]> = { wide: [1280, 720], tall: [720, 1280], square: [1080, 1080] };
async function render(src: string, edit: Edit, words: Word[], duration: number, logo: HTMLImageElement | null, onPct: (n: number) => void): Promise<Blob> {
  const ranges = kept(duration, edit, words);
  if (!ranges.length) throw new Error('Nothing is left to keep. Check the trim points.');
  const total = ranges.reduce((n, r) => n + r.end - r.start, 0);
  const [W, H] = SIZES[edit.size];
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous'; video.src = src; video.playsInline = true; video.preload = 'auto';
  await new Promise<void>((res, rej) => { video.onloadedmetadata = () => res(); video.onerror = () => rej(new Error('The video could not be opened for rendering.')); });
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  const AC: any = (window as any).AudioContext || (window as any).webkitAudioContext;
  const actx = new AC();
  const node = actx.createMediaElementSource(video);
  const dest = actx.createMediaStreamDestination();
  node.connect(dest);
  const stream: MediaStream = (canvas as any).captureStream(30);
  dest.stream.getAudioTracks().forEach((t: MediaStreamTrack) => stream.addTrack(t));
  const mime = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].filter((m) => (window as any).MediaRecorder && MediaRecorder.isTypeSupported(m))[0];
  if (!mime) throw new Error('This browser cannot save video. Use Chrome or Edge on a computer.');
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const lines = captionLines(words, edit);
  const draw = () => {
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const vw = video.videoWidth || W; const vh = video.videoHeight || H;
    const scale = Math.max(W / vw, H / vh);
    const dw = vw * scale; const dh = vh * scale;
    g.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh);
    if (logo && edit.logo !== 'off') {
      const lh = Math.round(H * 0.08); const lw = Math.round(logo.width * (lh / logo.height));
      g.drawImage(logo, edit.logo === 'top-left' ? 28 : W - lw - 28, 28, lw, lh);
    }
    const t = lineAt(lines, video.currentTime);
    if (t && edit.captions !== 'off') {
      const size = Math.round(Math.min(W, H) * (edit.captions === 'bold' ? 0.065 : 0.05));
      g.font = `${edit.captions === 'bold' ? 800 : edit.captions === 'boxed' ? 700 : 600} ${size}px Inter, Arial, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const y = H - Math.round(H * 0.14);
      const tw = g.measureText(t).width;
      if (edit.captions === 'boxed') { g.fillStyle = '#6EE7B7'; const p = size * 0.4; g.fillRect(W / 2 - tw / 2 - p, y - size * 0.75, tw + p * 2, size * 1.5); g.fillStyle = '#06291D'; g.fillText(t, W / 2, y); }
      else { g.lineWidth = Math.max(4, size * 0.14); g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(t, W / 2, y); g.fillStyle = '#ffffff'; g.fillText(t, W / 2, y); }
    }
  };
  const seek = (s: number) => new Promise<void>((res) => { video.onseeked = () => res(); video.currentTime = s; });
  let done = 0;
  rec.start(1000); rec.pause();
  for (const r of ranges) {
    await seek(r.start);
    draw();
    rec.resume();
    await video.play();
    await new Promise<void>((res) => {
      const step = () => {
        draw();
        onPct(Math.min(99, Math.round(((done + Math.max(0, video.currentTime - r.start)) / total) * 100)));
        if (video.currentTime >= r.end || video.ended) { video.pause(); rec.pause(); res(); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    done += r.end - r.start;
  }
  const out: Blob = await new Promise((res) => { rec.onstop = () => res(new Blob(chunks, { type: mime.split(';')[0] })); rec.resume(); rec.stop(); });
  try { actx.close(); } catch (e) { /* closed */ }
  onPct(100);
  return out;
}

/* ============================================================ */
export default function ContentStudio() {
  const [data, setData] = useState<Data | null>(null);
  const [problem, setProblem] = useState('');
  const [tab, setTab] = useState<Tab>('write');
  const [editId, setEditId] = useState<string>('');
  const load = useCallback(async () => {
    try { const d = await request('/studio/api'); setData(d); setProblem(''); }
    catch (e: any) { setProblem(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const openEdit = (id: string) => { setEditId(id); setTab('edit'); };

  if (problem && !data) return <div className="cs"><style>{CSS}</style><h2 className="cs-title">Content Studio</h2><p className="cs-note">{problem}</p></div>;
  if (!data) return <div className="cs"><style>{CSS}</style><h2 className="cs-title">Content Studio</h2><p>Loading...</p></div>;
  const tabs: [Tab, string][] = [['write', 'Write'], ['videos', 'Videos'], ['edit', 'Edit'], ['settings', 'Settings']];
  const mineApps = ['ChatGPT', 'Claude'].filter((l) => data.connections.some((c) => c.mine && c.appLabel === l));
  return (
    <div className="cs">
      <style>{CSS}</style>
      <div className="cs-head">
        <h2 className="cs-title">Content Studio</h2>
        <div className={'cs-status' + (mineApps.length ? ' on' : '')}><span />{mineApps.length ? `${mineApps.join(' and ')} connected` : 'ChatGPT and Claude not connected'}</div>
      </div>
      <div className="cs-tabs" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={'cs-tab' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div className="cs-panel">
        {tab === 'write' && <WriteTab data={data} reload={load} />}
        {tab === 'videos' && <VideosTab data={data} reload={load} openEdit={openEdit} />}
        {tab === 'edit' && <EditTab data={data} reload={load} videoId={editId} pick={setEditId} goVideos={() => setTab('videos')} />}
        {tab === 'settings' && <SettingsTab data={data} reload={load} />}
      </div>
    </div>
  );
}

/* ---------------- Write ---------------- */
const APPS: { key: 'chatgpt' | 'claude'; label: string; open: (q: string) => string }[] = [
  { key: 'chatgpt', label: 'ChatGPT', open: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}` },
  { key: 'claude', label: 'Claude', open: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}` },
];
/* The ask, for ChatGPT or Claude. With the connector they read the
 * LeadDash writing guide and save; without it they answer under three
 * headings that Paste a script reads back. */
function promptFor(kind: Kind | undefined, tone: Tone | undefined, topic: string, audience: string) {
  return [
    `Write a ${kind ? kind.label.toLowerCase() : 'video'} script for my practice: ${kind ? kind.length : 'a short video'}.`,
    `Topic and goal: ${topic.trim()}`,
    audience.trim() ? `Who it is for: ${audience.trim()}` : '',
    `Tone: ${tone ? tone.words : 'warm'}.`,
    'Use the LeadDash Content Studio connector: read the LeadDash writing guide first, then give me 5 hooks, the script and an outline. Save it to my Content Studio when I say I like it.',
    'If you cannot use the connector, answer under three headings, HOOKS (numbered), SCRIPT, and OUTLINE (numbered, each "title: one sentence"), so I can paste it into Content Studio. Do not use em dashes.',
  ].filter(Boolean).join('\n');
}
/* What ChatGPT or Claude wrote, pasted, read back into hooks, script and outline. */
export function readPasted(raw: string): { hooks: string[]; script: string; outline: Outline[] } {
  const clean = (t: string) => t.replace(/\s*\u2014\s*/g, ', ').replace(/\*\*/g, '').trim();
  const lines = String(raw || '').replace(/\r/g, '').split('\n');
  const head = (l: string) => { const m = /^\s*(?:#+\s*)?(?:\*\*)?\s*(hooks?|script|outline)\s*(?:\*\*)?\s*:?\s*(?:\*\*)?\s*$/i.exec(l); return m ? m[1].toLowerCase().replace(/s$/, '') : ''; };
  const parts: Record<string, string[]> = { hook: [], script: [], outline: [] };
  let at = '';
  lines.forEach((l) => { const h = head(l); if (h) { at = h; return; } if (at) parts[at].push(l); });
  if (!at) return { hooks: [], script: clean(raw), outline: [] };
  const item = (l: string) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim();
  const hooks = parts.hook.map(item).map(clean).filter(Boolean).slice(0, 20);
  const script = clean(parts.script.join('\n').replace(/\n{3,}/g, '\n\n'));
  const outline = parts.outline.map(item).map(clean).filter(Boolean).slice(0, 12).map((l) => {
    const m = /^(.{1,160}?)\s*(?::|\s-\s)\s*(.*)$/.exec(l);
    return m ? { title: m[1].trim(), detail: m[2].trim() } : { title: l, detail: '' };
  });
  return { hooks, script, outline };
}
function ConnectSteps({ app, url }: { app: 'chatgpt' | 'claude'; url: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { setCopied(await copyText(url)); setTimeout(() => setCopied(false), 2000); };
  const link = <div className="cs-linkbox"><input className="cs-in" readOnly value={url} aria-label="Connector link" onFocus={(e) => e.target.select()} /><button className="cs-btn sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button></div>;
  return app === 'chatgpt' ? (
    <ol className="cs-steps">
      <li>In ChatGPT on the web, open Plugins, press +, then Add custom MCP server. If yours shows Settings, Apps instead, turn on Developer mode under Advanced settings and press Create.</li>
      <li>Name it LeadDash and paste this link:{link}</li>
      <li>Set Authentication to OAuth, check the box, and press Create.</li>
      <li>Sign in with your Content Studio email and the code, then press Allow.</li>
      <li>Press Write in ChatGPT here, or type @ in any chat and pick LeadDash.</li>
      <li className="cs-stepnote">OpenAI lets ChatGPT save to a connector on Business, Enterprise and Education plans. On Plus or Pro it may only read; if it cannot save, press Paste a script.</li>
    </ol>
  ) : (
    <ol className="cs-steps">
      <li>In Claude, open Customize, then Connectors, and press Add custom connector.</li>
      <li>Name it LeadDash and paste this link:{link}</li>
      <li>Press Add, then Connect.</li>
      <li>Sign in with your Content Studio email and the code, then press Allow.</li>
      <li>Press Write in Claude here, or ask Claude in any chat.</li>
      <li className="cs-stepnote">Works on every Claude plan; the free plan allows one custom connector. On Team and Enterprise, an owner adds it first in Organization settings, Connectors.</li>
    </ol>
  );
}
function WriteTab({ data, reload }: { data: Data; reload: () => void }) {
  const [kind, setKind] = useState('ad');
  const [tone, setTone] = useState('warm');
  const [topic, setTopic] = useState('');
  const [audience, setAudience] = useState('');
  const [how, setHow] = useState<'' | 'chatgpt' | 'claude'>('');
  const [hooks, setHooks] = useState<string[]>([]);
  const [script, setScript] = useState('');
  const [outline, setOutline] = useState<Outline[]>([]);
  const [view, setView] = useState<'hooks' | 'script' | 'outline'>('hooks');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [savedId, setSavedId] = useState('');
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [copyOpen, setCopyOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [flash, setFlash] = useState('');
  const newest = useRef<string>(data.scripts[0] ? data.scripts[0].id : '');
  const connected = (k: string) => data.connections.some((c) => c.mine && c.app === k);
  const theKind = data.kinds.filter((k) => k.key === kind)[0];
  const theTone = data.tones.filter((t) => t.key === tone)[0];

  const openSaved = useCallback((id: string) => {
    const s = data.scripts.filter((x) => x.id === id)[0]; if (!s) return;
    setSavedId(s.id); setTitle(s.title); setKind(s.kind); setTopic(s.topic); setHooks(s.hooks); setScript(s.script); setOutline(s.outline); setView(s.script ? 'script' : 'hooks'); setEditing(false);
  }, [data.scripts]);
  /* Scripts saved from ChatGPT or Claude show up here by themselves. */
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 15000);
    return () => clearInterval(t);
  }, [reload]);
  useEffect(() => {
    const top = data.scripts[0];
    if (!top || top.id === newest.current) return;
    newest.current = top.id;
    if (top.source && top.source !== 'screen' && !editing && (!(hooks.length || script) || savedId)) {
      openSaved(top.id);
      setFlash(`New script from ${top.source === 'claude' ? 'Claude' : top.source === 'chatgpt' ? 'ChatGPT' : 'your AI'}: ${top.title}`);
    }
  }, [data.scripts]); // eslint-disable-line react-hooks/exhaustive-deps

  const writeIn = async (app: typeof APPS[number]) => {
    const q = promptFor(theKind, theTone, topic, audience);
    await copyText(q);
    window.open(app.open(q), '_blank', 'noopener');
    setFlash(`Opened ${app.label}. The ask is copied too, if it is not already there.`);
  };
  const usePasted = () => {
    const r = readPasted(pasted);
    if (!r.script && !r.hooks.length) { setProblem('Nothing to add. Paste the hooks and script from ChatGPT or Claude.'); return; }
    setHooks(r.hooks); setScript(r.script); setOutline(r.outline); setSavedId(''); setTitle(topic.slice(0, 60) || (r.hooks[0] || 'Pasted script').slice(0, 60));
    setView(r.script ? 'script' : 'hooks'); setPasteOpen(false); setPasted(''); setProblem('');
  };
  const useHook = (h: string) => { setScript((s) => (s.indexOf(h) === 0 ? s : `${h}\n\n${s}`.trim())); setView('script'); };
  const save = async () => {
    setBusy('save'); setProblem('');
    try {
      const body = { title: title || topic.slice(0, 60) || 'Untitled script', kind, topic, hooks, script, outline };
      const d = savedId ? await request(`/studio/api/scripts/${savedId}`, 'PUT', body) : await request('/studio/api/scripts', 'POST', body);
      setSavedId(d.script.id); newest.current = d.script.id; setFlash('Script saved.'); reload();
    } catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const removeSaved = async () => {
    if (!savedId || !window.confirm('Delete this saved script?')) return;
    try { await request(`/studio/api/scripts/${savedId}`, 'DELETE'); setSavedId(''); setHooks([]); setScript(''); setOutline([]); reload(); } catch (e: any) { setProblem(e.message); }
  };
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(''), 4000); return () => clearTimeout(t); }, [flash]);
  const kindLabel = theKind ? theKind.label : '';
  const fromLabel = (s: Script) => (s.source === 'claude' ? ', from Claude' : s.source === 'chatgpt' ? ', from ChatGPT' : '');

  return (
    <div className="cs-write">
      <section className="cs-card cs-form">
        <div className="cs-lab">Write with</div>
        <div className="cs-apps">
          {APPS.map((a) => (
            <div key={a.key} className="cs-app">
              <b>{a.label}</b>
              <span className={connected(a.key) ? 'ok' : ''}>{connected(a.key) ? 'Connected' : 'Not connected'}</span>
              <button className="cs-btn sm" onClick={() => setHow(how === a.key ? '' : a.key)}>{how === a.key ? 'Hide steps' : 'How to connect'}</button>
            </div>
          ))}
        </div>
        {how && <ConnectSteps app={how} url={data.connectorUrl} />}
        <div className="cs-lab">What is it for?</div>
        <div className="cs-tiles">
          {data.kinds.map((k) => <button key={k.key} className={'cs-tile' + (kind === k.key ? ' on' : '')} aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>{k.label}<span>{k.sub}</span></button>)}
        </div>
        <label className="cs-lab" htmlFor="cs-topic">What do you want it to say?</label>
        <textarea id="cs-topic" className="cs-area" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Couples counseling at our practice. Help couples who keep having the same fight book a first session." />
        <label className="cs-lab" htmlFor="cs-aud">Who is it for?</label>
        <input id="cs-aud" className="cs-in" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="Couples in their 30s and 40s" />
        <div className="cs-lab">Tone</div>
        <div className="cs-segs">
          {data.tones.map((t) => <button key={t.key} className={'cs-seg' + (tone === t.key ? ' on' : '')} aria-pressed={tone === t.key} onClick={() => setTone(t.key)}>{t.label}</button>)}
        </div>
        <p className="cs-small">Keep client names and details out of scripts and videos.</p>
        <div className="cs-two">
          {APPS.map((a) => <button key={a.key} className="cs-btn go" disabled={topic.trim().length < 8} onClick={() => writeIn(a)}>Write in {a.label}</button>)}
        </div>
        <button className="cs-btn full" onClick={() => { setProblem(''); setPasteOpen(true); }}>Paste a script</button>
      </section>

      <section className="cs-results">
        <div className="cs-reshead">
          <div className="cs-ftabs">
            {(['hooks', 'script', 'outline'] as const).map((k) => <button key={k} className={'cs-ftab' + (view === k ? ' on' : '')} onClick={() => setView(k)}>{k === 'hooks' ? 'Hooks' : k === 'script' ? 'Script' : 'Outline'}</button>)}
          </div>
          {data.scripts.length > 0 && (
            <label className="cs-saved">Saved scripts
              <select className="cs-in" value={savedId} onChange={(e) => openSaved(e.target.value)}>
                <option value="">Choose one</option>
                {data.scripts.map((s) => <option key={s.id} value={s.id}>{s.title} ({day(s.savedAt)}{fromLabel(s)})</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="cs-card cs-resbody">
          {problem && <p className="cs-note">{problem}</p>}
          {!hooks.length && !script && <p className="cs-empty">Press Write in ChatGPT or Write in Claude. Scripts you save there show up here, or press Paste a script.</p>}
          {view === 'hooks' && hooks.length > 0 && hooks.map((h, i) => (
            <div key={i} className="cs-hook">
              <span className="cs-num">{i + 1}</span>
              <p>{h}</p>
              <button className="cs-btn line" onClick={() => useHook(h)}>Use hook</button>
            </div>
          ))}
          {view === 'script' && script && (
            <>
              <div className="cs-rowhead">
                <span className="cs-meta">{kindLabel} · about {wordsIn(script)} words</span>
                {!editing ? <button className="cs-btn" onClick={() => { setDraft(script); setEditing(true); }}>Edit</button>
                  : <span className="cs-acts"><button className="cs-btn" onClick={() => setEditing(false)}>Cancel</button><button className="cs-btn go" onClick={() => { setScript(draft); setEditing(false); }}>Save</button></span>}
              </div>
              {editing ? <textarea className="cs-area tall" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Script" />
                : <div className="cs-script">{script.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>)}</div>}
            </>
          )}
          {view === 'outline' && outline.length > 0 && outline.map((o, i) => (
            <div key={i} className="cs-out"><span className="cs-outn">{String(i + 1).padStart(2, '0')}</span><div><b>{o.title}</b><p>{o.detail}</p></div></div>
          ))}
          {view !== 'hooks' && !(view === 'script' ? script : outline.length) && (hooks.length > 0 || script) && <p className="cs-empty">{view === 'script' ? 'No script yet. Choose Use hook to start one, or Edit to write it.' : 'No outline came with this script.'}</p>}
        </div>
        {(hooks.length > 0 || script) && (
          <div className="cs-foot">
            <label className="cs-inline">Name<input className="cs-in" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            {savedId && <button className="cs-btn danger" onClick={removeSaved}>Delete</button>}
            <button className="cs-btn" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? 'Saving...' : 'Save script'}</button>
            <button className="cs-btn go wide" disabled={!script} onClick={() => setCopyOpen(true)}>Copy to teleprompter</button>
          </div>
        )}
        {flash && <p className="cs-flash">{flash}</p>}
      </section>
      {copyOpen && <CopyModal text={script} label={`${kindLabel} · about ${wordsIn(script)} words`} onClose={() => setCopyOpen(false)} />}
      {pasteOpen && (
        <div className="cs-lb" role="dialog" aria-modal="true" aria-label="Paste a script">
          <div className="cs-lbdim" onClick={() => setPasteOpen(false)} />
          <div className="cs-lbbox wide">
            <h3>Paste what ChatGPT or Claude wrote</h3>
            <textarea className="cs-area tall" value={pasted} onChange={(e) => setPasted(e.target.value)} aria-label="What ChatGPT or Claude wrote" placeholder={'HOOKS\n1. ...\n\nSCRIPT\n...\n\nOUTLINE\n1. Title: one sentence'} />
            {problem && <p className="cs-note">{problem}</p>}
            <div className="cs-acts end"><button className="cs-btn" onClick={() => setPasteOpen(false)}>Cancel</button><button className="cs-btn go" disabled={!pasted.trim()} onClick={usePasted}>Add it</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    document.body.removeChild(a); return ok;
  }
}
async function prompterDownload(os: string) {
  try { const d = await request(`/studio/api/prompter/${os}`); window.open(d.url, '_blank', 'noopener'); }
  catch (e: any) { window.alert(e.message); }
}
function CopyModal({ text, label, onClose }: { text: string; label: string; onClose: () => void }) {
  const [msg, setMsg] = useState('');
  const open = async () => {
    const ok = await copyText(text);
    setMsg(ok ? 'Copied. The teleprompter opens with this script.' : 'The script could not be copied. Select it and copy it by hand.');
    if (ok) window.location.href = PROMPTER_LINK;
  };
  const only = async () => { const ok = await copyText(text); setMsg(ok ? 'Copied. Paste it into the teleprompter.' : 'The script could not be copied.'); };
  return (
    <div className="cs-lb" role="dialog" aria-modal="true" aria-label="Copy to teleprompter">
      <div className="cs-lbdim" onClick={onClose} />
      <div className="cs-lbbox">
        <div className="cs-lbicon"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#14573f" strokeWidth="2" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M7 8h10M7 12h6M12 16v4M8 20h8" /></svg></div>
        <h3>Copy this script to the teleprompter?</h3>
        <p className="cs-meta">{label}</p>
        <button className="cs-btn go full" onClick={open}>Open in teleprompter</button>
        <button className="cs-btn full" onClick={only}>Copy text only</button>
        {msg && <p className="cs-flash inline">{msg}</p>}
        <div className="cs-lbfoot">
          <b>No teleprompter yet?</b>
          <span className="cs-acts">
            <button className="cs-btn line" onClick={() => prompterDownload('mac')}>Mac</button>
            <button className="cs-btn line" onClick={() => prompterDownload('windows')}>Windows</button>
          </span>
        </div>
        <button className="cs-link center" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

/* ---------------- Videos ---------------- */
function VideosTab({ data, reload, openEdit }: { data: Data; reload: () => void; openEdit: (id: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [problem, setProblem] = useState('');
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setProblem('');
    try {
      const meta = await new Promise<{ d: number; w: number; h: number }>((res) => {
        const v = document.createElement('video'); v.preload = 'metadata';
        v.onloadedmetadata = () => { res({ d: v.duration || 0, w: v.videoWidth, h: v.videoHeight }); URL.revokeObjectURL(v.src); };
        v.onerror = () => res({ d: 0, w: 0, h: 0 });
        v.src = URL.createObjectURL(f);
      });
      const start = await request('/studio/api/videos/start', 'POST', { name: f.name.replace(/\.[^.]+$/, ''), size: f.size, type: f.type });
      setPct(0);
      await upload(start.uploadUrl, f, f.type, setPct);
      await request(`/studio/api/videos/${start.videoId}/ready`, 'POST', { durationSec: meta.d, width: meta.w, height: meta.h });
      reload();
    } catch (e: any) { setProblem(e.message); } finally { setPct(null); if (file.current) file.current.value = ''; }
  };
  const download = async (v: Video) => {
    try { const d = await request(`/studio/api/videos/${v.id}/url?download=1${v.edited ? '&which=edited' : ''}`); window.open(d.url, '_blank', 'noopener'); } catch (e: any) { setProblem(e.message); }
  };
  const remove = async (v: Video) => {
    if (!window.confirm(`Delete "${v.name}"? It cannot be brought back.`)) return;
    try { await request(`/studio/api/videos/${v.id}`, 'DELETE'); reload(); } catch (e: any) { setProblem(e.message); }
  };
  const s = data.storage;
  return (
    <div>
      <div className="cs-rowhead">
        <h3>Videos</h3>
        <span>
          <input ref={file} type="file" accept="video/mp4,video/quicktime,video/webm,video/x-m4v" hidden onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} />
          <button className="cs-btn go wide" disabled={pct !== null || !s.ready} onClick={() => file.current && file.current.click()}>{pct !== null ? `Uploading ${pct}%` : 'Upload video'}</button>
        </span>
      </div>
      {!s.ready && <p className="cs-note">Video storage is not set up yet, so uploads are off for now.</p>}
      {problem && <p className="cs-note">{problem}</p>}
      <div className="cs-stats">
        <div className="cs-stat dark"><span>Storage used</span><b>{gb(s.used)} <small>of {gb(s.cap)} GB</small></b><i><em style={{ width: `${Math.min(100, (s.used / s.cap) * 100)}%` }} /></i></div>
        <div className="cs-stat"><span>Videos</span><b>{data.videos.length}</b></div>
        <div className="cs-stat"><span>Kept for</span><b>{s.keepDays} days</b></div>
      </div>
      {!data.videos.length ? <p className="cs-empty">No videos yet. Record with the teleprompter, then upload the video here.</p> : (
        <div className="cs-grid">
          {data.videos.map((v) => (
            <article key={v.id} className="cs-vid">
              <div className="cs-thumb"><span className="cs-play" aria-hidden="true">▶</span><span className="cs-len">{clock(v.durationSec)}</span></div>
              <div className="cs-vbody">
                <b title={v.name}>{v.name}</b>
                <span>Recorded {day(v.uploadedAt)}</span>
                <span className="cs-due" style={{ color: countdownColor(v.daysLeft) }}>Deletes in {v.daysLeft} {v.daysLeft === 1 ? 'day' : 'days'}</span>
                {v.edited && <span className="cs-tag">Edited copy saved</span>}
                <div className="cs-vacts">
                  <button className="cs-btn go" onClick={() => openEdit(v.id)}>Edit</button>
                  <button className="cs-btn" onClick={() => download(v)}>Download</button>
                  <button className="cs-btn icon" aria-label={`Delete ${v.name}`} onClick={() => remove(v)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" strokeWidth="2" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg></button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Edit ---------------- */
function EditTab({ data, reload, videoId, pick, goVideos }: { data: Data; reload: () => void; videoId: string; pick: (id: string) => void; goVideos: () => void }) {
  const video = data.videos.filter((v) => v.id === videoId)[0] || null;
  const [src, setSrc] = useState('');
  const [edit, setEdit] = useState<Edit>(DEFAULT_EDIT);
  const [words, setWords] = useState<Word[]>([]);
  const [now, setNow] = useState(0);
  const [step, setStep] = useState('');
  const [pct, setPct] = useState<number | null>(null);
  const [problem, setProblem] = useState('');
  const [flash, setFlash] = useState('');
  const [logo, setLogo] = useState<HTMLImageElement | null>(null);
  const [logoUrl, setLogoUrl] = useState('');
  const player = useRef<HTMLVideoElement>(null);
  const duration = video ? video.durationSec || 0 : 0;

  useEffect(() => {
    setSrc(''); setWords([]); setProblem(''); setFlash('');
    if (!video) return;
    setEdit(Object.assign({}, DEFAULT_EDIT, video.edit || {}, (!video.edit || !video.edit.trimEnd) ? { trimEnd: video.durationSec || 0 } : {}));
    request(`/studio/api/videos/${video.id}/url`).then((d) => setSrc(d.url)).catch((e) => setProblem(e.message));
    if (video.hasWords) request(`/studio/api/videos/${video.id}/words`).then((d) => setWords(d.words || [])).catch(() => { /* none yet */ });
  }, [videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveEdit = useCallback(async (next: Edit, w?: Word[]) => {
    if (!video) return;
    try { await request(`/studio/api/videos/${video.id}/edit`, 'PUT', Object.assign({}, next, w ? { words: w } : {})); } catch (e) { /* kept on screen; saved with the next change */ }
  }, [video]);
  const change = (patch: Partial<Edit>) => { const next = Object.assign({}, edit, patch); setEdit(next); saveEdit(next); };
  const lines = useMemo(() => captionLines(words, edit), [words, edit]);
  const ranges = useMemo(() => (duration ? kept(duration, edit, words) : []), [duration, edit, words]);
  const keptSec = ranges.reduce((n, r) => n + r.end - r.start, 0);
  const fillerCount = words.filter((w) => FILLER.indexOf(norm(w.word)) !== -1).length;
  const pauseCount = words.reduce((n, w, i) => n + (i > 0 && w.start - words[i - 1].end >= 1.2 ? 1 : 0), 0);

  /* The transcript is made on the server's side; check back until it is ready. */
  const alive = useRef(0);
  const [working, setWorking] = useState(false);
  const waitForWords = useCallback(async (id: string) => {
    const run = ++alive.current;
    setWorking(true); setStep('Writing the transcript...');
    try {
      for (let tries = 0; ; tries++) {
        if (tries > 900) { setProblem('The transcript is taking too long. Try Get transcript again later.'); break; }
        const d = await request(`/studio/api/videos/${id}/words`);
        if (run !== alive.current) return;
        if (d.status === 'ready' || (d.words && d.words.length)) { setWords(d.words || []); reload(); break; }
        if (d.status === 'error') { setProblem('The transcript could not be made. Try again.'); break; }
        if (d.status !== 'working') break;
        await new Promise((r) => setTimeout(r, 4000));
        if (run !== alive.current) return;
      }
    } catch (e: any) { if (run === alive.current) setProblem(e.message || 'The transcript could not be made.'); }
    if (run === alive.current) { setWorking(false); setStep(''); }
  }, [reload]);
  useEffect(() => {
    alive.current++; setWorking(false);
    if (video && video.transcript === 'working') waitForWords(video.id);
    return () => { alive.current++; };
  }, [videoId]); // eslint-disable-line react-hooks/exhaustive-deps
  const transcribe = async () => {
    if (!video) return;
    setProblem('');
    try { await request(`/studio/api/videos/${video.id}/transcribe`, 'POST'); await waitForWords(video.id); }
    catch (e: any) { setProblem(e.message || 'The transcript could not be made.'); }
  };
  const pickLogo = (f: File | undefined) => {
    if (!f) return;
    const url = URL.createObjectURL(f); const img = new Image();
    img.onload = () => { setLogo(img); setLogoUrl(url); if (edit.logo === 'off') change({ logo: 'top-right' }); };
    img.src = url;
  };
  const saveVideo = async () => {
    if (!video || !src) return;
    setProblem(''); setPct(0);
    try {
      const blob = await render(src, edit, words, duration, edit.logo !== 'off' ? logo : null, setPct);
      setStep('Saving the edited video...');
      const start = await request(`/studio/api/videos/${video.id}/edited/start`, 'POST', { type: blob.type, size: blob.size });
      await upload(start.uploadUrl, blob, blob.type, () => { /* quick next to rendering */ });
      await request(`/studio/api/videos/${video.id}/edited/ready`, 'POST');
      setFlash('Edited video saved.'); reload();
    } catch (e: any) { setProblem(e.message || 'The video could not be saved.'); } finally { setPct(null); setStep(''); }
  };

  const download = async () => {
    if (!video) return;
    try { const d = await request(`/studio/api/videos/${video.id}/url?download=1${video.edited ? '&which=edited' : ''}`); window.open(d.url, '_blank', 'noopener'); } catch (e: any) { setProblem(e.message); }
  };
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(''), 3000); return () => clearTimeout(t); }, [flash]);

  if (!video) {
    return (
      <div>
        <h3>Edit video</h3>
        {!data.videos.length ? <p className="cs-empty">Upload a video first. <button className="cs-link" onClick={goVideos}>Go to Videos</button></p> : (
          <label className="cs-inline">Choose a video
            <select className="cs-in" value="" onChange={(e) => pick(e.target.value)}>
              <option value="">Choose one</option>
              {data.videos.map((v) => <option key={v.id} value={v.id}>{v.name} ({day(v.uploadedAt)})</option>)}
            </select>
          </label>
        )}
      </div>
    );
  }
  const capText = lineAt(lines, now);
  const shape = edit.size === 'tall' ? '9 / 16' : edit.size === 'square' ? '1 / 1' : '16 / 9';
  const seg = (k: keyof Edit, opts: [string, string][]) => (
    <div className="cs-segs">{opts.map(([v, l]) => <button key={v} className={'cs-seg' + (edit[k] === v ? ' on' : '')} aria-pressed={edit[k] === v} onClick={() => change({ [k]: v } as Partial<Edit>)}>{l}</button>)}</div>
  );
  const pctOf = (t: number) => (duration ? `${(t / duration) * 100}%` : '0%');
  return (
    <div>
      <div className="cs-rowhead">
        <div>
          <h3>{video.name}</h3>
          <span className="cs-meta">{clock(duration)} · Recorded {day(video.uploadedAt)} · <b style={{ color: countdownColor(video.daysLeft) }}>Deletes in {video.daysLeft} days</b></span>
        </div>
        <span className="cs-acts">
          <button className="cs-btn" onClick={() => pick('')}>Other video</button>
          <button className="cs-btn" onClick={download}>Download</button>
          <button className="cs-btn go wide" disabled={pct !== null || !src} onClick={saveVideo}>{pct !== null ? `Rendering ${pct}%` : 'Save edited video'}</button>
        </span>
      </div>
      {problem && <p className="cs-note">{problem}</p>}
      {(step || flash) && <p className="cs-flash inline">{step || flash}</p>}
      <div className="cs-editor">
        <div className="cs-left">
          <div className="cs-stage" style={{ aspectRatio: shape }}>
            {src ? <video ref={player} src={src} crossOrigin="anonymous" controls playsInline onTimeUpdate={(e) => setNow((e.target as HTMLVideoElement).currentTime)} /> : <p className="cs-empty light">Loading the video...</p>}
            {logoUrl && edit.logo !== 'off' && <img className={'cs-logo ' + edit.logo} src={logoUrl} alt="" />}
            {capText && edit.captions !== 'off' && <span className={'cs-cap ' + edit.captions}>{capText}</span>}
          </div>
          <div className="cs-card">
            <div className="cs-rowhead small"><span>{clock(edit.trimStart)}</span><span>Kept {clock(keptSec)} of {clock(duration)}</span><span>{clock(edit.trimEnd || duration)}</span></div>
            <div className="cs-line" aria-hidden="true">
              <div className="cs-keep" style={{ left: pctOf(edit.trimStart), width: `calc(${pctOf((edit.trimEnd || duration) - edit.trimStart)})` }} />
              {duration > 0 && cutsFor(words, edit).map((c, i) => <div key={i} className="cs-cut" style={{ left: pctOf(c.start), width: pctOf(Math.max(0.05, c.end - c.start)) }} />)}
              <div className="cs-now" style={{ left: pctOf(now) }} />
            </div>
          </div>
          <div className="cs-card cs-trans">
            <div className="cs-rowhead small"><b>Transcript</b>{!words.length && <button className="cs-btn" disabled={!!step || working || !data.settings.captionsReady} onClick={transcribe}>{working ? 'Working...' : 'Get transcript'}</button>}</div>
            {!data.settings.captionsReady && <p className="cs-small">Captions are not set up yet. LeadDash has been told.</p>}
            {words.length > 0 ? <p className="cs-words">{words.map((w, i) => { const f = FILLER.indexOf(norm(w.word)) !== -1 && edit.removeFillers; return <span key={i} className={f ? 'cut' : ''}>{w.word.trim()} </span>; })}</p>
              : data.settings.captionsReady && !working && <p className="cs-small">Get transcript to add captions and find filler words and long pauses.</p>}
          </div>
        </div>
        <aside className="cs-tools">
          <div className="cs-card">
            <b>Trim</b>
            <div className="cs-trim">
              <label>Start<input className="cs-in sm" type="number" min={0} step={0.1} value={Number(edit.trimStart.toFixed(1))} onChange={(e) => change({ trimStart: Math.max(0, Math.min(Number(e.target.value) || 0, (edit.trimEnd || duration) - 0.5)) })} /></label>
              <label>End<input className="cs-in sm" type="number" min={0} step={0.1} value={Number((edit.trimEnd || duration).toFixed(1))} onChange={(e) => change({ trimEnd: Math.min(duration, Math.max(Number(e.target.value) || 0, edit.trimStart + 0.5)) })} /></label>
            </div>
            <div className="cs-acts"><button className="cs-btn sm" onClick={() => change({ trimStart: Math.min(now, (edit.trimEnd || duration) - 0.5) })}>Start here</button><button className="cs-btn sm" onClick={() => change({ trimEnd: Math.max(now, edit.trimStart + 0.5) })}>End here</button></div>
          </div>
          <div className="cs-card">
            <b>Clean up</b>
            <label className="cs-check">Remove filler words ({fillerCount})<input type="checkbox" checked={edit.removeFillers} disabled={!words.length} onChange={(e) => change({ removeFillers: e.target.checked })} /></label>
            <label className="cs-check">Remove long pauses ({pauseCount})<input type="checkbox" checked={edit.removePauses} disabled={!words.length} onChange={(e) => change({ removePauses: e.target.checked })} /></label>
          </div>
          <div className="cs-card"><b>Captions</b>{seg('captions', [['bold', 'Bold'], ['clean', 'Clean'], ['boxed', 'Boxed'], ['off', 'Off']])}</div>
          <div className="cs-card">
            <b>Logo</b>
            {seg('logo', [['top-left', 'Top left'], ['top-right', 'Top right'], ['off', 'Off']])}
            <label className="cs-btn sm file">{logo ? 'Change logo' : 'Add logo'}<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pickLogo(e.target.files ? e.target.files[0] : undefined)} /></label>
          </div>
          <div className="cs-card"><b>Size</b>{seg('size', [['wide', '16:9'], ['tall', '9:16'], ['square', '1:1']])}</div>
        </aside>
      </div>
    </div>
  );
}

/* ---------------- Settings ---------------- */
function SettingsTab({ data, reload }: { data: Data; reload: () => void }) {
  const st = data.settings;
  const [editing, setEditing] = useState(false);
  const [emailReminders, setEmailReminders] = useState(st.emailReminders);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState(false);
  const start = () => { setEmailReminders(st.emailReminders); setProblem(''); setEditing(true); };
  const save = async () => {
    setBusy(true); setProblem('');
    try { await request('/studio/api/settings', 'PUT', { emailReminders }); setEditing(false); reload(); }
    catch (e: any) { setProblem(e.message); } finally { setBusy(false); }
  };
  const disconnect = async (c: Conn) => {
    if (!window.confirm(c.mine ? `Disconnect ${c.appLabel}? It stops saving to Content Studio until you connect it again.` : `Disconnect ${c.appLabel} for ${c.userName}?`)) return;
    try { await request(`/studio/api/connections/${c.id}`, 'DELETE'); reload(); } catch (e: any) { setProblem(e.message); }
  };
  const copy = async () => { setCopied(await copyText(data.connectorUrl)); setTimeout(() => setCopied(false), 2000); };
  return (
    <div className="cs-settings">
      {problem && <p className="cs-note">{problem}</p>}
      <section className="cs-card">
        <h3>ChatGPT and Claude</h3>
        <div><span className="cs-lab">Connector link</span>
          <div className="cs-linkbox"><input className="cs-in" readOnly value={data.connectorUrl} aria-label="Connector link" onFocus={(e) => e.target.select()} /><button className="cs-btn sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button></div>
        </div>
        {!data.connections.length ? <p className="cs-small">{data.admin ? 'No one at the practice has connected ChatGPT or Claude yet.' : 'You have not connected ChatGPT or Claude yet. The steps are on the Write tab.'}</p> : (
          <div className="cs-conns">
            {data.connections.map((c) => (
              <div key={c.id} className="cs-conn">
                <b>{c.appLabel}</b>
                <span>{c.userName}{c.mine ? ' (you)' : ''}</span>
                <span className="cs-when">Connected {day(c.connectedAt)} · {c.lastUsedAt ? `Last used ${day(c.lastUsedAt)}` : 'Not used yet'}</span>
                <button className="cs-btn danger" onClick={() => disconnect(c)}>Disconnect</button>
              </div>
            ))}
          </div>
        )}
        <p className="cs-small">A connection reaches Content Studio only: scripts, video names and transcripts. It cannot see anything else in your LeadDash accounts.</p>
      </section>
      <section className="cs-card">
        <div className="cs-rowhead"><h3>Video storage</h3>{!data.admin ? null : editing
          ? <span className="cs-acts"><button className="cs-btn" onClick={() => setEditing(false)}>Cancel</button><button className="cs-btn go" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save'}</button></span>
          : <button className="cs-btn" onClick={start}>Edit</button>}</div>
        {!editing ? (
          <div className="cs-kv">
            <span>Videos kept for</span><b>{data.storage.keepDays} days</b>
            <span>Reminders</span><b>7 days and 2 days before</b>
            <span>Reminder by email</span><b>{st.emailReminders ? 'On' : 'Off'}</b>
            <span>Storage used</span><b>{gb(data.storage.used)} of {gb(data.storage.cap)} GB</b>
          </div>
        ) : (
          <div className="cs-kv">
            <span>Videos kept for</span><b>{data.storage.keepDays} days</b>
            <label htmlFor="cs-rem">Reminder by email</label><input id="cs-rem" type="checkbox" className="cs-box" checked={emailReminders} onChange={(e) => setEmailReminders(e.target.checked)} />
          </div>
        )}
      </section>
      <section className="cs-card">
        <h3>Teleprompter app</h3>
        <div className="cs-acts wrap">
          <button className="cs-btn go dl" onClick={() => prompterDownload('mac')}>Mac (Apple chip)</button>
          <button className="cs-btn go dl" onClick={() => prompterDownload('mac-intel')}>Mac (Intel)</button>
          <button className="cs-btn go dl" onClick={() => prompterDownload('windows')}>Windows</button>
        </div>
      </section>
    </div>
  );
}

const CSS = `
.cs{color:#000;font-size:14px;max-width:1240px}
.cs *{box-sizing:border-box}
.cs p{margin:0}
.cs h3{font-size:17px;font-weight:700;margin:0;color:#0b1f17}
.cs-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}
.cs-title{font-size:24px;font-weight:700;margin:0;color:#0b1f17}
.cs-status{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:#000}
.cs-status span{width:8px;height:8px;border-radius:50%;background:#b91c1c}
.cs-status.on{color:#14573f}.cs-status.on span{background:#16a34a}
.cs-tabs{display:flex;gap:6px;padding-left:10px}
.cs-tab{height:42px;padding:0 22px;border-radius:12px 12px 0 0;border:1px solid #d5dcd8;border-bottom:0;background:#eef2f1;color:#000;font-weight:700;font-size:14px;cursor:pointer}
.cs-tab.on{background:#0b1f17;color:#fff;border-color:#0b1f17}
.cs-panel{border-top:3px solid #0b1f17;padding-top:18px}
.cs-card{background:#fff;border:1px solid #d5dcd8;border-radius:16px;padding:16px 18px;display:flex;flex-direction:column;gap:10px}
.cs-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:38px;min-width:124px;padding:0 14px;border-radius:10px;border:1px solid #c9d3ce;background:#fff;color:#000;font-weight:700;font-size:13.5px;cursor:pointer;white-space:nowrap;flex:none;font-family:inherit}
.cs-btn:hover{border-color:#0b1f17}
.cs-btn.go{background:#14573f;border-color:#14573f;color:#fff}
.cs-btn.go:hover{background:#0f4532}
.cs-btn.line{border-color:#14573f;color:#14573f;min-width:110px}
.cs-btn.danger{border-color:#b91c1c;color:#b91c1c}
.cs-btn.wide{min-width:190px}.cs-btn.dl{min-width:150px}.cs-btn.full{width:100%;height:46px;font-size:15px}
.cs-btn.sm{height:32px;min-width:96px;font-size:12.5px}
.cs-btn.icon{min-width:38px;width:38px;padding:0}
.cs-btn.file{cursor:pointer}
.cs-btn:disabled{background:#dfe5e2;border-color:#dfe5e2;color:#000;cursor:default}
.cs-link{background:none;border:0;padding:0;color:#14573f;font-weight:700;text-decoration:underline;cursor:pointer;font-size:inherit}
.cs-link.center{align-self:center;color:#000}
.cs-lab{font-size:13px;font-weight:700;color:#000}
.cs-in{height:38px;border:1px solid #b9c5bf;border-radius:10px;padding:0 12px;font-size:14px;color:#000;background:#fff;font-family:inherit;width:100%}
.cs-in.sm{height:32px;width:96px}
.cs-area{min-height:84px;border:1px solid #b9c5bf;border-radius:10px;padding:10px 12px;font:14px/1.5 inherit;color:#000;resize:vertical;width:100%;font-family:inherit}
.cs-area.tall{min-height:320px}
.cs-small{font-size:12.5px;color:#000}
.cs-note{background:#fde3e3;border:1px solid #eaa7a7;border-radius:10px;padding:10px 14px;font-weight:600;margin:0 0 12px!important}
.cs-warn{background:#fff4e5;border:1px solid #f0c27b;border-radius:10px;padding:10px 12px;font-weight:600}
.cs-flash{color:#14573f;font-weight:700;margin-top:8px!important}
.cs-flash.inline{margin:0 0 10px!important}
.cs-empty{font-size:14px;padding:6px 0}
.cs-empty.light{color:#fff}
.cs-meta{font-size:13px;font-weight:600;color:#14573f}
.cs-rowhead{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px;flex-wrap:wrap}
.cs-rowhead.small{margin:0;font-size:12.5px;font-weight:600}
.cs-acts{display:inline-flex;gap:8px;flex-wrap:wrap}
.cs-acts.wrap{flex-wrap:wrap}
.cs-inline{display:flex;align-items:center;gap:8px;font-weight:700;font-size:13px}
.cs-inline .cs-in{width:240px}
.cs-write{display:flex;gap:22px;align-items:flex-start;flex-wrap:wrap}
.cs-form{width:380px;flex:none}
.cs-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.cs-tile{height:68px;border-radius:12px;border:1px solid #c9d3ce;background:#fff;color:#000;cursor:pointer;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;padding:0 12px;font:700 14px inherit;font-family:inherit;text-align:left}
.cs-tile span{font-size:12px;font-weight:500}
.cs-tile.on{background:#14573f;border-color:#14573f;color:#fff}
.cs-segs{display:flex;gap:6px}
.cs-seg{flex:1;height:36px;border-radius:10px;border:1px solid #c9d3ce;background:#fff;color:#000;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit;padding:0 6px}
.cs-seg.on{background:#14573f;border-color:#14573f;color:#fff}
.cs-results{flex:1;min-width:420px}
.cs-reshead{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap}
.cs-ftabs{display:flex;gap:6px;padding-left:12px}
.cs-ftab{height:40px;padding:0 20px;border-radius:12px 12px 0 0;border:1px solid #d5dcd8;border-bottom:0;background:#eef2f1;color:#000;font-weight:700;cursor:pointer;font-family:inherit}
.cs-ftab.on{background:#fff;color:#14573f}
.cs-saved{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;margin-bottom:6px}
.cs-saved .cs-in{width:260px;height:34px}
.cs-resbody{min-height:420px;border-top-left-radius:0}
.cs-hook{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #d5dcd8;border-radius:12px}
.cs-hook p{flex:1;font-size:15px;line-height:1.45;font-weight:500}
.cs-num{width:30px;height:30px;border-radius:9px;background:#fdebdc;color:#9a4a0c;font-weight:800;display:flex;align-items:center;justify-content:center;flex:none}
.cs-script{display:flex;flex-direction:column;gap:12px;font-size:16px;line-height:1.7}
.cs-out{display:flex;gap:14px;padding:12px 0;border-bottom:1px solid #e3e8e5}
.cs-out p{margin-top:4px!important}
.cs-outn{font-size:22px;font-weight:800;color:#14573f;width:36px;flex:none}
.cs-foot{display:flex;justify-content:flex-end;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}
.cs-lb{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center}
.cs-lbdim{position:absolute;inset:0;background:rgba(11,31,23,.55)}
.cs-lbbox{position:relative;width:500px;max-width:calc(100vw - 32px);background:#fff;border-radius:22px;padding:28px;display:flex;flex-direction:column;gap:12px;box-shadow:0 30px 80px rgba(0,0,0,.35)}
.cs-lbbox h3{font-size:22px}
.cs-lbicon{width:50px;height:50px;border-radius:15px;background:#e7f1ec;display:flex;align-items:center;justify-content:center}
.cs-lbfoot{border-top:1px solid #e3e8e5;padding-top:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.cs-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:0 0 16px}
.cs-stat{background:#fff;border:1px solid #d5dcd8;border-radius:16px;padding:14px 18px;display:flex;flex-direction:column;gap:4px}
.cs-stat span{font-size:13px;font-weight:700}
.cs-stat b{font-size:28px;font-weight:800;color:#0b1f17}
.cs-stat b small{font-size:15px}
.cs-stat.dark{background:#0b1f17;border-color:#0b1f17}
.cs-stat.dark span,.cs-stat.dark b{color:#fff}
.cs-stat i{display:block;height:8px;background:#14573f;border-radius:4px;margin-top:6px}
.cs-stat i em{display:block;height:8px;background:#e88a3a;border-radius:4px}
.cs-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.cs-vid{background:#fff;border:1px solid #d5dcd8;border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
.cs-thumb{aspect-ratio:16/9;background:#0b3b2a;position:relative;display:flex;align-items:center;justify-content:center}
.cs-play{width:42px;height:42px;border-radius:50%;background:rgba(255,255,255,.92);color:#0b1f17;display:flex;align-items:center;justify-content:center;font-size:15px;padding-left:3px}
.cs-len{position:absolute;right:10px;bottom:10px;background:rgba(0,0,0,.78);color:#fff;font-size:12px;font-weight:700;padding:2px 7px;border-radius:6px}
.cs-vbody{padding:12px 14px;display:flex;flex-direction:column;gap:5px;font-size:12.5px}
.cs-vbody b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cs-due{font-weight:800}
.cs-tag{font-weight:700;color:#14573f}
.cs-vacts{display:flex;gap:8px;margin-top:6px}
.cs-vacts .cs-btn{min-width:0;flex:1}
.cs-vacts .cs-btn.icon{flex:none}
.cs-editor{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}
.cs-left{flex:1;min-width:440px;display:flex;flex-direction:column;gap:12px}
.cs-stage{position:relative;background:#06140e;border-radius:18px;overflow:hidden;display:flex;align-items:center;justify-content:center;max-height:560px;margin:0 auto;width:100%}
.cs-stage video{width:100%;height:100%;object-fit:cover;background:#000}
.cs-logo{position:absolute;top:16px;max-height:44px;max-width:140px;pointer-events:none}
.cs-logo.top-left{left:16px}.cs-logo.top-right{right:16px}
.cs-cap{position:absolute;left:50%;transform:translateX(-50%);bottom:64px;text-align:center;pointer-events:none;max-width:90%}
.cs-cap.bold{font-weight:800;font-size:30px;color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.85)}
.cs-cap.clean{font-weight:600;font-size:24px;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,.8)}
.cs-cap.boxed{font-weight:700;font-size:24px;color:#06291d;background:#6ee7b7;padding:5px 12px;border-radius:8px}
.cs-line{position:relative;height:42px;background:#f3d1d1;border-radius:10px;overflow:hidden}
.cs-keep{position:absolute;top:0;bottom:0;background:#14573f}
.cs-cut{position:absolute;top:0;bottom:0;background:#f3b4b4}
.cs-now{position:absolute;top:0;bottom:0;width:3px;background:#e88a3a}
.cs-words{font-size:15px;line-height:1.75}
.cs-words .cut{color:#b91c1c;text-decoration:line-through}
.cs-tools{width:320px;flex:none;display:flex;flex-direction:column;gap:10px}
.cs-tools b{color:#0b1f17}
.cs-trim{display:flex;gap:14px}
.cs-trim label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:700}
.cs-check{display:flex;align-items:center;justify-content:space-between;font-size:14px;gap:10px}
.cs-check input,.cs-box{width:20px;height:20px;accent-color:#14573f}
.cs-settings{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:16px;align-items:start}
.cs-kv{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));row-gap:12px;column-gap:12px;align-items:center;font-size:14px}
.cs-kv span,.cs-kv label{font-size:13px;font-weight:700}
.cs-kv b{font-weight:500}
.cs-kv b.ok{color:#14573f;font-weight:700}
.cs-kv .cs-in{max-width:280px}
@media (max-width:900px){.cs-form,.cs-tools{width:100%}.cs-results,.cs-left{min-width:0;width:100%}.cs-stats{grid-template-columns:1fr}}
.cs-apps{display:flex;flex-direction:column;gap:8px}
.cs-app{display:grid;grid-template-columns:68px 1fr auto;align-items:center;gap:10px;border:1px solid #d5dcd8;border-radius:12px;padding:8px 10px}
.cs-app b{font-size:14px;color:#0b1f17}
.cs-app span{font-size:13px;font-weight:700;color:#b91c1c;white-space:nowrap}
.cs-app span.ok{color:#14573f}
.cs-app .cs-btn.sm{width:136px;min-width:136px}
.cs-steps{margin:0;padding:12px 14px 12px 30px;background:#eef2f1;border-radius:12px;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.45}
.cs-steps li.cs-stepnote{list-style:none;margin-left:-16px;font-weight:600}
.cs-linkbox{display:flex;gap:8px;align-items:center;margin-top:6px}
.cs-linkbox .cs-in{height:32px;font-size:12.5px;flex:1;min-width:0}
.cs-two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.cs-two .cs-btn{min-width:0;height:46px;font-size:14.5px}
.cs-lbbox.wide{width:640px}
.cs-acts.end{justify-content:flex-end}
.cs-conns{display:flex;flex-direction:column;gap:8px}
.cs-conn{display:grid;grid-template-columns:70px minmax(0,1fr) 124px;grid-template-rows:auto auto;column-gap:12px;row-gap:2px;align-items:center;border:1px solid #d5dcd8;border-radius:12px;padding:10px 12px;font-size:13.5px}
.cs-conn b{grid-row:1 / span 2}.cs-conn .cs-btn{grid-column:3;grid-row:1 / span 2}.cs-conn .cs-when{grid-column:2;font-size:12.5px}
.cs-conn b{color:#0b1f17}
`;
