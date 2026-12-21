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
import AiVideoStudio, { SocialPlannerPanel } from './AiVideoStudio';

const API_URL = '';
/** The member's Content Studio session (account.ts on the server), kept in this browser. */
export const SESSION_KEY = 'ld-studio-session';
const THEME_KEY = 'ld-studio-theme';
const PROMPTER_LINK = 'leaddash-prompter://import';

/* Line icons, drawn here so the page needs no icon library. */
const ICON: Record<string, string> = {
  pen: 'm14 5 5 5M4 20l4-1 13-13-4-4L4 15zM12 20h9',
  film: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
  scissors: 'M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8.1 8.1 21 21M8.1 15.9 21 3',
  sliders: 'M3 6h7m4 0h7M3 18h11m4 0h3M12 4v4M16 16v4',
  chev: 'm9 18 6-6-6-6',
  sparkle: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
  clipboard: 'M9 4h6v3H9zM7 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h6',
  brief: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M10 4v4M16 10v4M8 16v4',
  shield: 'm12 3 8 3v5c0 5-3 8-8 10-5-2-8-5-8-10V6zM8 12l3 3 5-6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  download: 'M12 4v12m-5-5 5 5 5-5M4 16v4h16v-4',
  drive: 'M3 13h18v7H3zM3 13l3-8h12l3 8M7 16.5h.01M11 16.5h.01',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  camera: 'M3 8a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 10l5-3v10l-5-3',
  monitor: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 16v5M8 21h8',
  megaphone: 'M3 10h4l12-6v16L7 14H3zM7 14l2 6h3l-2-5',
  slides: 'M3 4h18v12H3zM12 16v5M8 21l4-5 4 5M7 8h10M7 12h6',
  cap: 'm2 10 10-5 10 5-10 5zM6 12v5c4 3 8 3 12 0v-5M22 10v6',
  phone: 'M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 18h2',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 3v4M8 3v4M3 10h18',
  mail: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 7l9 7 9-7',
  plug: 'M8 2v5M16 2v5M5 7h14v3a7 7 0 0 1-7 7v5M12 17a7 7 0 0 1-7-7',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  out: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4M6 12h10',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10z',
  wand: 'm15 4 5 5M3 21l11-11M14 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM19 13l.7 1.3L21 15l-1.3.7L19 17l-.7-1.3L17 15l1.3-.7z',
  users: 'M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 20v-2a6 6 0 0 1 12 0v2M16 4a3 3 0 0 1 0 6M21 20v-2a5 5 0 0 0-3-4',
  check: 'm5 12 4 4 10-10',
  play: 'M7 4v16l13-8z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  image: 'M4 5h16v14H4zM4 15l4-4 5 5M14 13l2-2 4 4M15 9h.01',
  share: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4',
  redo: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  frame: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
};
const KIND_ICON: Record<string, string> = { ad: 'megaphone', webinar: 'slides', course: 'cap', social: 'phone', booking: 'calendar', email: 'mail' };
export function Icon({ n, s = 17 }: { n: string; s?: number }) {
  return <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none' }}><path d={ICON[n] || ''} /></svg>;
}
function Heading({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return <div className="cs-heading"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children && <div className="cs-acts">{children}</div>}</div>;
}

type Kind = { key: string; label: string; sub: string; length: string };
type Tone = { key: string; label: string; words: string };
type Outline = { title: string; detail: string };
type Ad = { primary: string; headline: string; description: string; button: string };
type Caption = { text: string; hashtags: string };
type ScriptImage = { shape: string; at: string; from: string; url: string; download: string };
type Script = { id: string; title: string; kind: string; topic: string; hooks: string[]; script: string; outline: Outline[]; savedAt: string; savedBy: string; source?: string; ad?: Ad | null; caption?: Caption | null; image?: ScriptImage | null; planner?: { at: string } | null };
type Planner = { ready: boolean; linked: { name: string; at: string } | null; draft: boolean };
type Edit = { trimStart: number; trimEnd: number; removeFillers: boolean; removePauses: boolean; captions: 'bold' | 'clean' | 'boxed' | 'off'; logo: 'top-left' | 'top-right' | 'off'; size: 'wide' | 'tall' | 'square' };
type Video = { id: string; name: string; size: number; type: string; status: string; durationSec: number; width: number; height: number; uploadedAt: string | null; by: string; deletesAt: string | null; daysLeft: number; edited: { size: number; type: string; at: string } | null; edit: Edit | null; hasWords: boolean; transcript: string };
type Settings = { emailReminders: boolean; captionsReady: boolean };
type Conn = { id: string; app: 'chatgpt' | 'claude' | 'other'; appLabel: string; userName: string; mine: boolean; connectedAt: string; lastUsedAt: string | null };
type VoiceKey = 'sound' | 'audience' | 'use' | 'avoid' | 'close';
type Voice = Record<VoiceKey, string> & { source: string; updatedAt: string };
type Data = { admin: boolean; kinds: Kind[]; tones: Tone[]; settings: Settings; connectorUrl: string; voice: Voice | null; voiceFields: { key: VoiceKey; label: string }[]; writesLeft: number; connections: Conn[]; scripts: Script[]; planner: Planner; shapes: { key: string; label: string }[]; videos: Video[]; storage: { ready: boolean; used: number; cap: number; keepDays: number } };
type Word = { word: string; start: number; end: number };
type Tab = 'write' | 'ai' | 'videos' | 'edit' | 'settings';

const auth = (): Record<string, string> => { let t = ''; try { t = localStorage.getItem(SESSION_KEY) || ''; } catch { /* storage blocked */ } return t ? { Authorization: `Bearer ${t}` } : {}; };
export async function request(path: string, method = 'GET', body?: unknown): Promise<any> {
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
export default function ContentStudio({ member, onSignOut, embedded, dark }: { member?: { name: string; email: string; employees?: boolean }; onSignOut?: () => void; /** Inside the Employees app: no sidebar of its own, its menu as tabs, and the Employees Light or Dark. */ embedded?: boolean; dark?: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [problem, setProblem] = useState('');
  // Back from the LeadDash platform's Social Planner sign-in, or opened from a member's platform menu: start on Settings or AI Video Studio.
  const [tab, setTab] = useState<Tab>(() => { try { const q = new URLSearchParams(window.location.search); return q.get('platform') ? 'settings' : q.get('tab') === 'ai' ? 'ai' : 'write'; } catch { return 'write'; } });
  const [editId, setEditId] = useState<string>('');
  /* Light or dark, the member's choice, kept in this browser. Light unless they pick Dark. */
  const [theme, setTheme] = useState<'light' | 'dark'>(() => { try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } });
  const pickTheme = (t: 'light' | 'dark') => { setTheme(t); try { localStorage.setItem(THEME_KEY, t); } catch { /* storage blocked */ } };
  const load = useCallback(async () => {
    try { const d = await request('/studio/api'); setData(d); setProblem(''); }
    catch (e: any) { setProblem(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  /* Opened from the member's LeadDash platform menu (?location=<sub-account>): that sub-account is where Social Planner posts go. */
  useEffect(() => {
    let loc = '';
    try { loc = new URLSearchParams(window.location.search).get('location') || ''; } catch { /* no address */ }
    if (!/^[A-Za-z0-9]{10,40}$/.test(loc)) return;
    request('/studio/api/ai').then((d) => {
      if (d.platform && d.platform.ready && (!d.platform.linked || d.platform.linked.locationId !== loc)) return request('/studio/api/ai/platform/link', 'POST', { locationId: loc });
    }).catch(() => { /* shown on Settings */ });
  }, []);
  const openEdit = (id: string) => { setEditId(id); setTab('edit'); };

  const nav: [Tab, string, string][] = [['write', 'Write', 'pen'], ['ai', 'AI Video Studio', 'wand'], ['videos', 'Videos', 'film'], ['edit', 'Edit video', 'scissors'], ['settings', 'Settings', 'sliders']];
  const name = (member && (member.name || member.email)) || '';
  const initials = name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'LD';
  return (
    <div className={'cs' + ((embedded ? dark : theme === 'dark') ? ' dark' : '') + (embedded ? ' embed' : '')}>
      <style>{CSS}</style>
      <div className="cs-shell">
        {!embedded && <aside className="cs-side">
          <div className="cs-brand"><img src="/brand/leaddash-logo.svg" alt="LeadDash" /></div>
          <div className="cs-navlabel">Content Studio</div>
          <nav className="cs-navs" aria-label="Content Studio">
            {nav.map(([k, l, i]) => <button key={k} className={'cs-nav' + (tab === k ? ' on' : '')} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}><Icon n={i} />{l}</button>)}
          </nav>
          <div className="cs-sidefoot">
            <div className="cs-theme" role="group" aria-label="Look">
              {(['light', 'dark'] as const).map((t) => <button key={t} className={theme === t ? 'on' : ''} aria-pressed={theme === t} onClick={() => pickTheme(t)}><Icon n={t === 'light' ? 'sun' : 'moon'} s={14} />{t === 'light' ? 'Light' : 'Dark'}</button>)}
            </div>
            <div className="cs-plan"><Icon n="sparkle" s={15} />Growth plan</div>
            {member && <div className="cs-account"><span className="cs-avatar">{initials}</span><div><b>{member.name || member.email}</b><small>{member.email}</small></div></div>}
            {member && member.employees ? <a className="cs-signout" href="/chats" style={{ textDecoration: 'none' }}><Icon n="back" s={15} />Employees app</a>
              : onSignOut && <button className="cs-signout" onClick={onSignOut}><Icon n="out" s={15} />Sign out</button>}
          </div>
        </aside>}
        <main className="cs-main">
          <header className="cs-top">
            {embedded
              ? <nav className="cs-tabs" aria-label="Content Studio">{nav.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{l}</button>)}</nav>
              : <div className="cs-crumb">Content Studio <Icon n="chev" s={14} /><b>{nav.filter((x) => x[0] === tab)[0][1]}</b></div>}
            {data && <button className={'cs-status' + (data.voice ? ' on' : '')} onClick={() => setTab('settings')}><span />{data.voice ? 'Voice ready' : 'Voice not set up'}<Icon n="chev" s={13} /></button>}
          </header>
          <div className="cs-content">
            {!data ? (problem ? <p className="cs-note">{problem}</p> : <p className="cs-loading">Loading...</p>) : (
              <>
                {tab === 'write' && <WriteTab data={data} reload={load} goAi={() => setTab('ai')} />}
                {tab === 'ai' && <AiVideoStudio goSettings={() => setTab('settings')} goVideos={() => { load(); setTab('videos'); }} />}
                {tab === 'videos' && <VideosTab data={data} reload={load} openEdit={openEdit} goSettings={() => setTab('settings')} />}
                {tab === 'edit' && <EditTab data={data} reload={load} videoId={editId} pick={setEditId} goVideos={() => setTab('videos')} />}
                {tab === 'settings' && <SettingsTab data={data} reload={load} />}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

/* ---------------- Write ---------------- */
const APPS: { key: 'chatgpt' | 'claude'; label: string; open: (q: string) => string }[] = [
  { key: 'chatgpt', label: 'ChatGPT', open: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}` },
  { key: 'claude', label: 'Claude', open: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}` },
];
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
/* How to connect ChatGPT or Claude, in a lightbox, with the app switch on top. */
function ConnectDialog({ first, url, onClose }: { first: 'chatgpt' | 'claude'; url: string; onClose: () => void }) {
  const [app, setApp] = useState<'chatgpt' | 'claude'>(first);
  return (
    <div className="cs-lb" role="dialog" aria-modal="true" aria-label="Connect ChatGPT or Claude">
      <div className="cs-lbdim" onClick={onClose} />
      <div className="cs-lbbox wide">
        <h3>Connect your AI</h3>
        <div className="cs-ptabs flat">{APPS.map((a) => <button key={a.key} className={'cs-ptab' + (app === a.key ? ' on' : '')} onClick={() => setApp(a.key)}>{a.label}</button>)}</div>
        <ConnectSteps app={app} url={url} />
        <div className="cs-acts end"><button className="cs-btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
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
type Piece = 'script' | 'ad' | 'caption';
const PIECE_LIST: [Piece, string][] = [['script', 'Script'], ['ad', 'Ad copy'], ['caption', 'Caption']];
const AD_FIELDS: [keyof Ad, string][] = [['primary', 'Primary text'], ['headline', 'Headline'], ['description', 'Description'], ['button', 'Button']];
const REDO_WAYS: [string, string][] = [['shorter', 'Shorter'], ['direct', 'More direct'], ['warmer', 'Warmer'], ['again', 'Try again']];
const NO_AD: Ad = { primary: '', headline: '', description: '', button: '' };
const NO_CAP: Caption = { text: '', hashtags: '' };
function WriteTab({ data, reload, goAi }: { data: Data; reload: () => void; goAi: () => void }) {
  const [kind, setKind] = useState('ad');
  const [tone, setTone] = useState('warm');
  const [topic, setTopic] = useState('');
  const [audience, setAudience] = useState('');
  const [hooks, setHooks] = useState<string[]>([]);
  const [script, setScript] = useState('');
  const [outline, setOutline] = useState<Outline[]>([]);
  const [view, setView] = useState<'hooks' | 'script' | 'outline'>('hooks');
  /* What is written from one brief (2026-12-21): the script, the ad copy and the caption, each on its own tab, each piece redone on its own. */
  const [want, setWant] = useState<Piece[]>(['script']);
  const [ad, setAd] = useState<Ad | null>(null);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [piece, setPiece] = useState<Piece | 'image'>('script');
  const [redo, setRedo] = useState('');
  const [fix, setFix] = useState<'' | 'ad' | 'caption'>('');
  const [adDraft, setAdDraft] = useState<Ad>(NO_AD);
  const [capDraft, setCapDraft] = useState<Caption>(NO_CAP);
  const [asset, setAsset] = useState<'' | 'video' | 'image' | 'none'>('');
  const [shape, setShape] = useState('1:1');
  const [choices, setChoices] = useState<{ locationId: string; name: string }[] | null>(null);
  const [subId, setSubId] = useState('');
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
  const theKind = data.kinds.filter((k) => k.key === kind)[0];

  const openSaved = useCallback((id: string) => {
    const s = data.scripts.filter((x) => x.id === id)[0]; if (!s) return;
    setSavedId(s.id); setTitle(s.title); setKind(s.kind); setTopic(s.topic); setHooks(s.hooks); setScript(s.script); setOutline(s.outline); setView(s.script ? 'script' : 'hooks'); setEditing(false);
    setAd(s.ad || null); setCaption(s.caption || null); setFix(''); setRedo(''); setPiece(s.script || s.hooks.length ? 'script' : s.ad ? 'ad' : s.caption ? 'caption' : 'script');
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

  /* Written here, in the member's voice. Shorter, More direct and Write again ask for another go on what is on the screen. */
  const [wrote, setWrote] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const write = async (change = '') => {
    setBusy(change || 'write'); setProblem('');
    try {
      const d = await request('/studio/api/write', 'POST', { kind, tone, topic, audience, change, previous: change ? script : '', want: change ? ['script'] : want });
      const w = d.written;
      if (change) { setHooks(w.hooks || []); setScript(w.script || ''); setOutline(w.outline || []); }
      else { setHooks(w.hooks || []); setScript(w.script || ''); setOutline(w.outline || []); setAd(w.ad || null); setCaption(w.caption || null); setSavedId(''); setAsset(''); setPiece(want[0]); }
      setTitle(w.title || topic.slice(0, 60)); setEditing(false); setFix(''); setRedo('');
      setView((w.hooks || []).length ? 'hooks' : 'script'); setWrote(true);
    } catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const writing = busy === 'write' || busy === 'shorter' || busy === 'direct' || busy === 'again';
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
      const body = { title: title || topic.slice(0, 60) || 'Untitled script', kind, topic, hooks, script, outline, ad, caption };
      const d = savedId ? await request(`/studio/api/scripts/${savedId}`, 'PUT', body) : await request('/studio/api/scripts', 'POST', body);
      setSavedId(d.script.id); newest.current = d.script.id; setFlash('Saved.'); reload();
      return d.script.id as string;
    } catch (e: any) { setProblem(e.message); return ''; } finally { setBusy(''); }
  };
  /* Redo one piece, one of the fixed ways. Only that piece changes. */
  const current = (k: string) => (k === 'script' ? script : k.startsWith('ad.') ? (ad ? ad[k.slice(3) as keyof Ad] : '') : caption ? caption[k.slice(8) as keyof Caption] : '');
  const redoPiece = async (k: string, how: string) => {
    setBusy(`redo:${k}`); setProblem('');
    try {
      const d = await request('/studio/api/rewrite', 'POST', { piece: k, how, current: current(k), topic, audience, tone });
      if (k === 'script') setScript(d.text);
      else if (k.startsWith('ad.')) setAd({ ...(ad || NO_AD), [k.slice(3)]: d.text });
      else setCaption({ ...(caption || NO_CAP), [k.slice(8)]: d.text });
      setRedo('');
    } catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const copyText = async (t: string) => { try { await navigator.clipboard.writeText(t); setFlash('Copied.'); } catch { setProblem('Copy did not work in this browser. Select the words and copy them.'); } };
  const saved = data.scripts.filter((x) => x.id === savedId)[0];
  const image = saved ? saved.image || null : null;
  const planner = data.planner;
  /* The image is made in the member's ChatGPT. The tab is opened on the click itself, so the browser lets it through. */
  const makeImage = async () => {
    const tab = window.open('', '_blank');
    const id = (await save()) || '';
    if (!id) { if (tab) tab.close(); return; }
    try { const d = await request(`/studio/api/scripts/${id}/image-ask`, 'POST', { shape }); if (tab) tab.location.href = d.url; else window.location.assign(d.url); setFlash('ChatGPT is making the image. It shows up here when it is saved.'); }
    catch (e: any) { if (tab) tab.close(); setProblem(e.message); }
  };
  const plannerMode = async (draft: boolean) => { try { await request('/studio/api/planner/mode', 'PUT', { draft }); reload(); } catch (e: any) { setProblem(e.message); } };
  const plannerConnect = async (locationId = '') => {
    setBusy('planner'); setProblem('');
    try { const d = await request('/studio/api/planner/connect', 'POST', { locationId }); setChoices(d.linked ? null : d.choices || []); if (d.linked) { setSubId(''); setFlash('Social Planner connected.'); } reload(); }
    catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const sendDraft = async () => {
    setBusy('draft'); setProblem('');
    try { const id = (await save()) || ''; if (id) { await request(`/studio/api/scripts/${id}/draft`, 'POST', {}); setFlash('Draft saved in Social Planner.'); reload(); } }
    catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  useEffect(() => { if (image && piece !== 'image' && asset === 'image') { setPiece('image'); setAsset(''); } }, [image && image.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const has = { script: hooks.length > 0 || !!script, ad: !!ad, caption: !!caption };
  const tabs = (['script', 'ad', 'caption'] as Piece[]).filter((k) => has[k]);
  const anything = has.script || has.ad || has.caption;
  const show: Piece | 'image' = piece === 'image' ? (image ? 'image' : tabs[0] || 'script') : has[piece] ? piece : tabs[0] || 'script';
  const redoRow = (k: string) => redo === k && (
    <div className="cs-redo"><b>Redo how?</b>{REDO_WAYS.map(([key, label]) => <button key={key} className="cs-seg" disabled={busy === `redo:${k}`} onClick={() => redoPiece(k, key)}>{label}</button>)}{busy === `redo:${k}` && <span className="cs-meta">Writing...</span>}</div>
  );
  const line = (k: string, label: string, value: string) => (
    <div key={k}><span>{label}</span><p>{value || 'Not written'}</p><button className="cs-btn sm" disabled={!value} onClick={() => setRedo(redo === k ? '' : k)}>Redo</button><button className="cs-btn sm" disabled={!value} onClick={() => copyText(value)}>Copy</button>{redoRow(k)}</div>
  );
  const removeSaved = async () => {
    if (!savedId || !window.confirm('Delete this saved script?')) return;
    try { await request(`/studio/api/scripts/${savedId}`, 'DELETE'); setSavedId(''); setHooks([]); setScript(''); setOutline([]); setAd(null); setCaption(null); reload(); } catch (e: any) { setProblem(e.message); }
  };
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(''), 4000); return () => clearTimeout(t); }, [flash]);
  const kindLabel = theKind ? theKind.label : '';

  const fromApp = (s: Script) => (s.source === 'claude' ? 'Claude' : s.source === 'chatgpt' ? 'ChatGPT' : '');

  return (
    <>
      <Heading title="Create your next script" sub="Write it here, then record it with the teleprompter.">
        <button className="cs-btn" onClick={() => { setProblem(''); setPasteOpen(true); }}><Icon n="clipboard" />Paste script</button>
      </Heading>
      {!data.voice && (
        <div className="cs-callout top"><Icon n="sparkle" />Set up your voice so scripts sound like you.<button className="cs-btn sm go" onClick={() => setVoiceOpen(true)}>Set up voice</button></div>
      )}
      <div className="cs-write">
        <section className="cs-panel cs-form">
          <div className="cs-ptop"><Icon n="brief" /><h2>Content brief</h2></div>
          <div className="cs-pad">
            <div className="cs-lab">Content type</div>
            <div className="cs-tiles">
              {data.kinds.map((k) => <button key={k.key} className={'cs-tile' + (kind === k.key ? ' on' : '')} aria-pressed={kind === k.key} onClick={() => setKind(k.key)}><Icon n={KIND_ICON[k.key] || 'file'} /><span>{k.label}<small>{k.sub}</small></span></button>)}
            </div>
            <div className="cs-lab">What are we writing?</div>
            <div className="cs-segs">
              {PIECE_LIST.map(([k, l]) => <button key={k} className={'cs-seg' + (want.includes(k) ? ' on' : '')} aria-pressed={want.includes(k)} onClick={() => setWant(want.includes(k) ? (want.length > 1 ? want.filter((x) => x !== k) : want) : PIECE_LIST.map((x) => x[0]).filter((x) => x === k || want.includes(x)))}>{l}</button>)}
            </div>
            <label className="cs-lab" htmlFor="cs-topic">What's your message?</label>
            <textarea id="cs-topic" className="cs-area" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Couples counseling at our practice. Help couples who keep having the same fight book a first session." />
            <label className="cs-lab" htmlFor="cs-aud">Who is it for?</label>
            <input id="cs-aud" className="cs-in" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="Couples in their 30s and 40s" />
            <div className="cs-lab">Tone</div>
            <div className="cs-segs">
              {data.tones.map((t) => <button key={t.key} className={'cs-seg' + (tone === t.key ? ' on' : '')} aria-pressed={tone === t.key} onClick={() => setTone(t.key)}>{t.label}</button>)}
            </div>
            <p className="cs-privacy"><Icon n="shield" s={15} />Keep client names and details out of your content.</p>
            <button className="cs-btn go full" disabled={topic.trim().length < 8 || writing} onClick={() => write()}><Icon n="sparkle" s={15} />{busy === 'write' ? 'Writing...' : 'Write it'}</button>
          </div>
        </section>

        <section className="cs-panel cs-results">
          <div className="cs-ptop">
            <Icon n="file" /><h2>Workspace</h2>
            {data.scripts.length > 0 && (
              <select className="cs-in cs-pick" aria-label="Saved scripts" value={savedId} onChange={(e) => openSaved(e.target.value)}>
                <option value="">Saved scripts ({data.scripts.length})</option>
                {data.scripts.map((s) => <option key={s.id} value={s.id}>{s.title} ({day(s.savedAt)}{fromApp(s) ? `, ${fromApp(s)}` : ''})</option>)}
              </select>
            )}
          </div>
          {(tabs.length > 1 || image || has.ad || has.caption) && (
            <div className="cs-wtabs" role="tablist">
              {tabs.map((k) => <button key={k} role="tab" aria-selected={show === k} className={show === k ? 'on' : ''} onClick={() => setPiece(k)}>{k === 'script' ? 'Script' : k === 'ad' ? 'Ad copy' : 'Caption'}</button>)}
              {image && <button role="tab" aria-selected={show === 'image'} className={show === 'image' ? 'on' : ''} onClick={() => setPiece('image')}>Image</button>}
            </div>
          )}
          {show === 'script' && (
            <div className="cs-ptabs" role="tablist">
              {(['hooks', 'script', 'outline'] as const).map((k) => <button key={k} role="tab" aria-selected={view === k} className={'cs-ptab' + (view === k ? ' on' : '')} onClick={() => setView(k)}>{k === 'hooks' ? 'Hooks' : k === 'script' ? 'Script' : 'Outline'}</button>)}
            </div>
          )}
          <div className="cs-draft">
            {problem && <p className="cs-note">{problem}</p>}
            {!anything && (
              <div className="cs-emptybox">
                <span className="cs-emptyicon"><Icon n="pen" s={28} /></span>
                <h2>Your script shows up here</h2>
                <p>{writing ? 'Writing...' : 'Fill in the brief and select Write it.'}</p>
                <button className="cs-btn" onClick={() => { setProblem(''); setPasteOpen(true); }}><Icon n="clipboard" />Paste script</button>
              </div>
            )}
            {show === 'script' && view === 'hooks' && hooks.length > 0 && (
              <div className="cs-rowhead">
                <div><h3>Opening hooks</h3><span className="cs-meta">{hooks.length} to choose from{wrote && data.voice ? ', written in your voice' : ''}</span></div>
                {wrote && !savedId && script && (
                  <span className="cs-acts">
                    <button className="cs-btn sm" disabled={writing} onClick={() => write('shorter')}>{busy === 'shorter' ? 'Writing...' : 'Shorter'}</button>
                    <button className="cs-btn sm" disabled={writing} onClick={() => write('direct')}>{busy === 'direct' ? 'Writing...' : 'More direct'}</button>
                    <button className="cs-btn sm" disabled={writing} onClick={() => write('again')}>{busy === 'again' ? 'Writing...' : 'Write again'}</button>
                  </span>
                )}
              </div>
            )}
            {show === 'script' && view === 'hooks' && hooks.length > 0 && hooks.map((h, i) => (
              <div key={i} className="cs-hook">
                <span className="cs-num">{i + 1}</span>
                <p>{h}</p>
                <button className="cs-btn sm" onClick={() => useHook(h)}>Use hook</button>
              </div>
            ))}
            {show === 'script' && view === 'script' && script && (
              <>
                <div className="cs-rowhead">
                  <div><h3>{title || 'Script'}</h3><span className="cs-meta">{kindLabel} · about {wordsIn(script)} words</span></div>
                  {!editing ? <span className="cs-acts"><button className="cs-btn sm" onClick={() => setRedo(redo === 'script' ? '' : 'script')}>Redo</button><button className="cs-btn sm" onClick={() => { setDraft(script); setEditing(true); }}>Edit</button></span>
                    : <span className="cs-acts"><button className="cs-btn sm" onClick={() => setEditing(false)}>Cancel</button><button className="cs-btn go sm" onClick={() => { setScript(draft); setEditing(false); }}>Save</button></span>}
                </div>
                {redo === 'script' && !editing && <div className="cs-copyrows"><div className="only">{redoRow('script')}</div></div>}
                {editing ? <textarea className="cs-area tall" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Script" />
                  : <div className="cs-script">{script.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>)}</div>}
              </>
            )}
            {show === 'script' && view === 'outline' && outline.length > 0 && <div className="cs-rowhead"><h3>Video outline</h3></div>}
            {show === 'script' && view === 'outline' && outline.length > 0 && outline.map((o, i) => (
              <div key={i} className="cs-out"><span className="cs-outn">{String(i + 1).padStart(2, '0')}</span><div><b>{o.title}</b><p>{o.detail}</p></div></div>
            ))}
            {show === 'ad' && ad && (
              <>
                <div className="cs-rowhead">
                  <div><h3>{title || 'Ad copy'}</h3><span className="cs-meta">Ad copy · Meta ad</span></div>
                  {fix !== 'ad' ? <button className="cs-btn sm" onClick={() => { setAdDraft(ad); setFix('ad'); setRedo(''); }}>Edit</button>
                    : <span className="cs-acts"><button className="cs-btn sm" onClick={() => setFix('')}>Cancel</button><button className="cs-btn go sm" onClick={() => { setAd(adDraft); setFix(''); }}>Save</button></span>}
                </div>
                {fix === 'ad' ? (
                  <div className="cs-fixrows">
                    {AD_FIELDS.map(([k, l]) => <label key={k}>{l}<input className="cs-in" value={adDraft[k]} onChange={(e) => setAdDraft({ ...adDraft, [k]: e.target.value })} /></label>)}
                  </div>
                ) : <div className="cs-copyrows">{AD_FIELDS.map(([k, l]) => line(`ad.${k}`, l, ad[k]))}</div>}
              </>
            )}
            {show === 'caption' && caption && (
              <>
                <div className="cs-rowhead">
                  <div><h3>{title || 'Caption'}</h3><span className="cs-meta">Caption · {caption.text.length} characters</span></div>
                  {fix !== 'caption' ? <button className="cs-btn sm" onClick={() => { setCapDraft(caption); setFix('caption'); setRedo(''); }}>Edit</button>
                    : <span className="cs-acts"><button className="cs-btn sm" onClick={() => setFix('')}>Cancel</button><button className="cs-btn go sm" onClick={() => { setCaption(capDraft); setFix(''); }}>Save</button></span>}
                </div>
                {fix === 'caption' ? (
                  <div className="cs-fixrows">
                    <label>Caption<textarea className="cs-area" value={capDraft.text} onChange={(e) => setCapDraft({ ...capDraft, text: e.target.value })} /></label>
                    <label>Hashtags<input className="cs-in" value={capDraft.hashtags} onChange={(e) => setCapDraft({ ...capDraft, hashtags: e.target.value })} /></label>
                  </div>
                ) : <div className="cs-copyrows">{line('caption.text', 'Caption', caption.text)}{line('caption.hashtags', 'Hashtags', caption.hashtags)}</div>}
              </>
            )}
            {show === 'image' && image && (
              <>
                <div className="cs-rowhead">
                  <div><h3>{title || 'Image'}</h3><span className="cs-meta">Image · {(data.shapes.filter((x) => x.key === image.shape)[0] || { label: image.shape }).label}</span></div>
                  <span className="cs-acts cs-two"><button className="cs-btn sm" onClick={() => { setShape(image.shape); makeImage(); }}>Redo in ChatGPT</button><a className="cs-btn sm" href={image.download} download>Download</a></span>
                </div>
                <div className="cs-img">
                  <img src={image.url} alt={`Image for ${title}`} />
                  <div className="cs-facts">
                    <div><span>Made</span><div>In ChatGPT · {day(image.at)}</div></div>
                    <div><span>Goes with</span><div>{caption ? 'The caption on the Caption tab' : 'This script'}</div></div>
                    <div><span>Social Planner</span><div>{saved && saved.planner ? `Draft saved · ${day(saved.planner.at)}` : planner.linked ? <button className="cs-btn sm" disabled={busy === 'draft'} onClick={sendDraft}>{busy === 'draft' ? 'Sending...' : 'Send draft'}</button> : 'Not connected'}</div></div>
                  </div>
                </div>
              </>
            )}
            {show === 'script' && view !== 'hooks' && !(view === 'script' ? script : outline.length) && (hooks.length > 0 || script) && <p className="cs-empty">{view === 'script' ? 'No script yet. Choose Use hook to start one, or Edit to write it.' : 'No outline came with this script.'}</p>}
          </div>
          {anything && (
            <div className="cs-foot">
              <label className="cs-inline">Name<input className="cs-in" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              <span className="cs-acts">
                {savedId && <button className="cs-btn danger" onClick={removeSaved}>Delete</button>}
                <button className="cs-btn" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? 'Saving...' : 'Save'}</button>
                <button className="cs-btn go wide" disabled={!script} onClick={() => setCopyOpen(true)}><Icon n="monitor" s={15} />Copy to teleprompter</button>
              </span>
            </div>
          )}
          {anything && (
            <div className="cs-asset">
              <div className="cs-asset-row"><b>Create the asset too?</b>
                <span className="cs-asset-pick">{([['video', 'Video'], ['image', 'Image'], ['none', 'Not now']] as const).map(([k, l]) => <button key={k} className={'cs-seg' + (asset === k ? ' on' : '')} aria-pressed={asset === k} onClick={() => setAsset(k)}>{l}</button>)}</span>
              </div>
              {asset === 'video' && (
                <div className="cs-asset-row"><b>How</b>
                  <span className="cs-asset-pick"><button className="cs-seg" disabled={!script} onClick={() => setCopyOpen(true)}>Record it</button><button className="cs-seg" onClick={goAi}>AI video</button></span>
                </div>
              )}
              {asset === 'image' && (
                <div className="cs-asset-row"><b>Shape</b>
                  <span className="cs-asset-pick">{data.shapes.map((x) => <button key={x.key} className={'cs-seg' + (shape === x.key ? ' on' : '')} aria-pressed={shape === x.key} onClick={() => setShape(x.key)}>{x.label}</button>)}</span>
                </div>
              )}
              {(asset === 'image' || asset === 'video') && planner.ready && (
                <div className="cs-asset-row"><b>When it is done</b>
                  <span className="cs-asset-pick"><button className={'cs-seg' + (planner.draft ? ' on' : '')} aria-pressed={planner.draft} onClick={() => plannerMode(true)}>Draft in Social Planner</button><button className={'cs-seg' + (!planner.draft ? ' on' : '')} aria-pressed={!planner.draft} onClick={() => plannerMode(false)}>Keep it here</button></span>
                </div>
              )}
              {(asset === 'image' || asset === 'video') && planner.ready && planner.draft && !planner.linked && (
                <div className="cs-asset-row"><b>Social Planner</b>
                  {choices === null ? <button className="cs-btn sm" disabled={busy === 'planner'} onClick={() => plannerConnect()}>{busy === 'planner' ? 'Connecting...' : 'Connect Social Planner'}</button>
                    : choices.length ? <span className="cs-asset-pick">{choices.map((c) => <button key={c.locationId} className="cs-seg" disabled={busy === 'planner'} onClick={() => plannerConnect(c.locationId)}>{c.name}</button>)}</span>
                    : <span className="cs-asset-pick"><input className="cs-in" aria-label="Sub-account ID" placeholder="Sub-account ID" value={subId} onChange={(e) => setSubId(e.target.value)} /><button className="cs-btn sm" disabled={!subId.trim() || busy === 'planner'} onClick={() => plannerConnect(subId.trim())}>Connect</button></span>}
                </div>
              )}
              {(asset === 'image' || asset === 'video') && planner.linked && planner.draft && <p className="cs-meta">Drafts go to {planner.linked.name}.</p>}
              {asset === 'image' && <div className="cs-asset-row"><button className="cs-btn go" disabled={busy === 'save'} onClick={makeImage}>Make in ChatGPT</button></div>}
            </div>
          )}
          {flash && <p className="cs-flash">{flash}</p>}
        </section>
      </div>
      {voiceOpen && <VoiceDialog data={data} reload={reload} onClose={() => setVoiceOpen(false)} />}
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
    </>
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
        <button className="cs-btn full" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

/* ---------------- Videos ---------------- */
function VideosTab({ data, reload, openEdit, goSettings }: { data: Data; reload: () => void; openEdit: (id: string) => void; goSettings: () => void }) {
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
    <>
      <input ref={file} type="file" accept="video/mp4,video/quicktime,video/webm,video/x-m4v" hidden onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} />
      <Heading title="Video library" sub={`Videos are kept ${s.keepDays} days, with reminders 7 and 2 days before.`}>
        <button className="cs-btn go wide" disabled={pct !== null || !s.ready} onClick={() => file.current && file.current.click()}><Icon n="upload" s={15} />{pct !== null ? `Uploading ${pct}%` : 'Upload video'}</button>
      </Heading>
      {!s.ready && <p className="cs-warn">Video storage is not set up yet, so uploads are off for now.</p>}
      {problem && <p className="cs-note">{problem}</p>}
      <div className="cs-stats">
        <div className="cs-panel cs-stat"><span><Icon n="drive" s={15} />Storage used</span><b>{gb(s.used)} <small>of {gb(s.cap)} GB</small></b><i><em style={{ width: `${Math.min(100, (s.used / s.cap) * 100)}%` }} /></i></div>
        <div className="cs-panel cs-stat"><span><Icon n="film" s={15} />Videos</span><b>{data.videos.length}</b></div>
        <div className="cs-panel cs-stat"><span><Icon n="clock" s={15} />Kept for</span><b>{s.keepDays} days</b></div>
      </div>
      {!data.videos.length ? (
        <section className="cs-panel">
          <div className="cs-ptop"><h2>All videos</h2></div>
          <div className="cs-emptybox">
            <span className="cs-emptyicon"><Icon n="camera" s={28} /></span>
            <h2>Your first video starts here</h2>
            <p>Record with the LeadDash teleprompter, then upload the video here.</p>
            <span className="cs-acts">
              <button className="cs-btn go" disabled={pct !== null || !s.ready} onClick={() => file.current && file.current.click()}><Icon n="upload" s={15} />Upload video</button>
              <button className="cs-btn" onClick={goSettings}><Icon n="monitor" s={15} />Get teleprompter</button>
            </span>
          </div>
        </section>
      ) : (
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
                  <button className="cs-btn icon danger" aria-label={`Delete ${v.name}`} onClick={() => remove(v)}><Icon n="trash" s={16} /></button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </>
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
      <>
        <Heading title="Edit video" sub="Trim it, cut filler words and pauses, add captions and your logo.">
          <button className="cs-btn" onClick={goVideos}><Icon n="film" s={15} />Video library</button>
        </Heading>
        <section className="cs-panel">
          <div className="cs-stagebox">
            <span className="cs-emptyicon dark"><Icon n="camera" s={28} /></span>
            <h2>{data.videos.length ? 'Choose a video to edit' : 'No video yet'}</h2>
            {!data.videos.length ? (
              <><p>Upload a recording first.</p><button className="cs-btn go" onClick={goVideos}><Icon n="upload" s={15} />Go to Videos</button></>
            ) : (
              <select className="cs-in cs-pick" aria-label="Choose a video" value="" onChange={(e) => pick(e.target.value)}>
                <option value="">Choose one</option>
                {data.videos.map((v) => <option key={v.id} value={v.id}>{v.name} ({day(v.uploadedAt)})</option>)}
              </select>
            )}
          </div>
        </section>
      </>
    );
  }
  const capText = lineAt(lines, now);
  const shape = edit.size === 'tall' ? '9 / 16' : edit.size === 'square' ? '1 / 1' : '16 / 9';
  const seg = (k: keyof Edit, opts: [string, string][]) => (
    <div className="cs-segs">{opts.map(([v, l]) => <button key={v} className={'cs-seg' + (edit[k] === v ? ' on' : '')} aria-pressed={edit[k] === v} onClick={() => change({ [k]: v } as Partial<Edit>)}>{l}</button>)}</div>
  );
  const pctOf = (t: number) => (duration ? `${(t / duration) * 100}%` : '0%');
  return (
    <>
      <div className="cs-heading">
        <div>
          <h1>{video.name}</h1>
          <p>{clock(duration)} · Recorded {day(video.uploadedAt)} · <b style={{ color: countdownColor(video.daysLeft) }}>Deletes in {video.daysLeft} days</b></p>
        </div>
        <span className="cs-acts">
          <button className="cs-btn" onClick={() => pick('')}>Other video</button>
          <button className="cs-btn" onClick={download}><Icon n="download" s={15} />Download</button>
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
    </>
  );
}

/* ---------------- Voice profile (2026-12-21) ----------------
 * The member's ChatGPT or Claude is opened once, to write their voice profile
 * and save it here through the connector. Or they type it themselves. Every
 * script after that is written on the Write tab. */
const VOICE_ASK = [
  'Use the LeadDash Content Studio connector.',
  'From what you already know about me, my practice and how I write and talk, write my voice profile: how I sound on camera, who I talk to, words I use, words I avoid, and how I end a video.',
  'Show it to me, then save it to my Content Studio with save_voice_profile.',
  'Leave out anything about a client. Do not use em dashes.',
].join('\n');
const blankVoice = (v: Voice | null): Record<VoiceKey, string> => ({ sound: v?.sound || '', audience: v?.audience || '', use: v?.use || '', avoid: v?.avoid || '', close: v?.close || '' });
const voiceFrom = (v: Voice) => `${v.source === 'chatgpt' ? 'ChatGPT' : v.source === 'claude' ? 'Claude' : 'Typed here'}, ${day(v.updatedAt)}`;
function VoiceFields({ fields, value, onChange }: { fields: Data['voiceFields']; value: Record<VoiceKey, string>; onChange: (v: Record<VoiceKey, string>) => void }) {
  return (
    <>
      {fields.map((f) => (
        <div key={f.key}><label htmlFor={`cs-voice-${f.key}`}>{f.label}</label><input id={`cs-voice-${f.key}`} className="cs-in cs-voicein" maxLength={600} value={value[f.key]} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} /></div>
      ))}
    </>
  );
}
function VoiceDialog({ data, reload, onClose }: { data: Data; reload: () => void; onClose: () => void }) {
  const mine = (k: string) => data.connections.filter((c) => c.mine && c.app === k)[0];
  const [tab, setTab] = useState<'chatgpt' | 'claude' | 'own'>(mine('chatgpt') ? 'chatgpt' : mine('claude') ? 'claude' : 'chatgpt');
  const [own, setOwn] = useState(blankVoice(data.voice));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [opened, setOpened] = useState(false);
  const had = useRef(data.voice ? data.voice.updatedAt : '');
  /* The profile ChatGPT or Claude saves shows up here by itself. */
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 5000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { if (data.voice && data.voice.updatedAt !== had.current) onClose(); }, [data.voice]); // eslint-disable-line react-hooks/exhaustive-deps
  const app = APPS.filter((a) => a.key === tab)[0];
  const conn = app ? mine(app.key) : undefined;
  const open = async () => { if (!app) return; await copyText(VOICE_ASK); window.open(app.open(VOICE_ASK), '_blank', 'noopener'); setOpened(true); };
  const save = async () => {
    setBusy(true); setProblem('');
    try { await request('/studio/api/voice', 'PUT', own); reload(); onClose(); } catch (e: any) { setProblem(e.message); setBusy(false); }
  };
  return (
    <div className="cs-lb" role="dialog" aria-modal="true" aria-label="Set up your voice">
      <div className="cs-lbdim" onClick={onClose} />
      <div className="cs-lbbox wide">
        <h3>Set up your voice</h3>
        <div className="cs-ptabs flat">
          <button className={'cs-ptab' + (tab === 'chatgpt' ? ' on' : '')} onClick={() => setTab('chatgpt')}>From ChatGPT</button>
          <button className={'cs-ptab' + (tab === 'claude' ? ' on' : '')} onClick={() => setTab('claude')}>From Claude</button>
          <button className={'cs-ptab' + (tab === 'own' ? ' on' : '')} onClick={() => setTab('own')}>Write my own</button>
        </div>
        {problem && <p className="cs-note">{problem}</p>}
        {app ? (
          <>
            <ol className="cs-steps">
              <li>Connect {app.label} to Content Studio. {conn ? <b className="cs-okword">Connected {day(conn.connectedAt)}</b> : <b>Not connected yet.</b>}</li>
              <li>Select Open {app.label}. It writes your voice profile from what it knows about you and saves it here.</li>
              <li>Come back to this page. You only do this once.</li>
            </ol>
            {!conn && <ConnectSteps app={app.key} url={data.connectorUrl} />}
            {opened && <p className="cs-flash inline">Opened {app.label}. This closes when your profile arrives.</p>}
            <p className="cs-privacy"><Icon n="shield" s={15} />Your voice profile holds how you write. It never holds client details.</p>
            <div className="cs-acts end"><button className="cs-btn" onClick={onClose}>Close</button><button className="cs-btn go" disabled={!conn} onClick={open}>Open {app.label}</button></div>
          </>
        ) : (
          <>
            <div className="cs-rows cs-voiceedit"><VoiceFields fields={data.voiceFields} value={own} onChange={setOwn} /></div>
            <p className="cs-privacy"><Icon n="shield" s={15} />Your voice profile holds how you write. It never holds client details.</p>
            <div className="cs-acts end"><button className="cs-btn" onClick={onClose}>Cancel</button><button className="cs-btn go" disabled={busy || !Object.values(own).some((x) => x.trim())} onClick={save}>{busy ? 'Saving...' : 'Save'}</button></div>
          </>
        )}
      </div>
    </div>
  );
}
function VoicePanel({ data, reload }: { data: Data; reload: () => void }) {
  const v = data.voice;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(blankVoice(v));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [open, setOpen] = useState(false);
  const save = async () => {
    setBusy(true); setProblem('');
    try { await request('/studio/api/voice', 'PUT', draft); setEditing(false); reload(); } catch (e: any) { setProblem(e.message); } finally { setBusy(false); }
  };
  return (
    <section className="cs-panel">
      <div className="cs-ptop"><Icon n="sparkle" /><h2>Voice profile</h2>
        {editing ? <span className="cs-acts"><button className="cs-btn sm" onClick={() => setEditing(false)}>Cancel</button><button className="cs-btn go sm" disabled={busy || !Object.values(draft).some((x) => x.trim())} onClick={save}>{busy ? 'Saving...' : 'Save'}</button></span>
          : v ? <span className="cs-acts"><button className="cs-btn sm" onClick={() => setOpen(true)}>Update</button><button className="cs-btn sm" onClick={() => { setDraft(blankVoice(v)); setProblem(''); setEditing(true); }}>Edit</button></span>
            : <button className="cs-btn sm go" onClick={() => setOpen(true)}>Set up voice</button>}
      </div>
      <div className="cs-pad">
        {problem && <p className="cs-note">{problem}</p>}
        {editing ? <div className="cs-rows cs-voiceedit">{v && <div><span>From</span><b>{voiceFrom(v)}</b></div>}<VoiceFields fields={data.voiceFields} value={draft} onChange={setDraft} /></div>
          : v ? <div className="cs-rows cs-voice"><div><span>From</span><b>{voiceFrom(v)}</b></div>{data.voiceFields.filter((f) => v[f.key]).map((f) => <div key={f.key}><span>{f.label}</span><b>{v[f.key]}</b></div>)}</div>
            : <p className="cs-small">Not set up. Scripts are written in the tone you pick.</p>}
      </div>
      {open && <VoiceDialog data={data} reload={reload} onClose={() => setOpen(false)} />}
    </section>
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
  const [how, setHow] = useState<'' | 'chatgpt' | 'claude'>('');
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
  const mine = (k: string) => data.connections.filter((c) => c.mine && c.app === k)[0];
  return (
    <>
      <Heading title="Settings" sub="Voice, AI connections, video storage and the teleprompter." />
      {problem && <p className="cs-note">{problem}</p>}
      <div className="cs-settings">
        <div className="cs-col">
          <VoicePanel data={data} reload={reload} />
          <section className="cs-panel">
            <div className="cs-ptop"><Icon n="plug" /><h2>AI connections</h2></div>
            <div className="cs-pad">
              {APPS.map((a) => {
                const c = mine(a.key);
                return (
                  <div key={a.key} className="cs-provider">
                    <span className="cs-picon"><Icon n="sparkle" /></span>
                    <div><b>{a.label}</b><span className={'cs-dot' + (c ? ' on' : '')}>{c ? `Connected ${day(c.connectedAt)}` : 'Not connected'}</span></div>
                    {c ? <button className="cs-btn sm danger" onClick={() => disconnect(c)}>Disconnect</button> : <button className="cs-btn sm" onClick={() => setHow(a.key)}>Connect</button>}
                  </div>
                );
              })}
              <label className="cs-lab" htmlFor="cs-link">Connector link</label>
              <div className="cs-linkbox"><input id="cs-link" className="cs-in" readOnly value={data.connectorUrl} onFocus={(e) => e.target.select()} /><button className="cs-btn sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button></div>
              <p className="cs-privacy"><Icon n="shield" s={15} />A connection reaches Content Studio only: scripts, voice profile, video names and transcripts.</p>
            </div>
          </section>
          <section className="cs-panel">
            <div className="cs-ptop"><Icon n="monitor" /><h2>Teleprompter app</h2></div>
            <div className="cs-pad cs-dls">
              <button className="cs-btn" onClick={() => prompterDownload('mac')}>Mac (Apple chip)<Icon n="download" s={15} /></button>
              <button className="cs-btn" onClick={() => prompterDownload('mac-intel')}>Mac (Intel)<Icon n="download" s={15} /></button>
              <button className="cs-btn" onClick={() => prompterDownload('windows')}>Windows<Icon n="download" s={15} /></button>
            </div>
          </section>
        </div>
        <div className="cs-col">
        <section className="cs-panel">
          <div className="cs-ptop"><Icon n="drive" /><h2>Video storage</h2>{data.admin && (editing
            ? <span className="cs-acts"><button className="cs-btn sm" onClick={() => setEditing(false)}>Cancel</button><button className="cs-btn go sm" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save'}</button></span>
            : <button className="cs-btn sm" onClick={start}>Edit</button>)}</div>
          <div className="cs-pad">
            <div className="cs-big">{gb(data.storage.used)} <small>of {gb(data.storage.cap)} GB</small></div>
            <i className="cs-track"><em style={{ width: `${Math.min(100, (data.storage.used / data.storage.cap) * 100)}%` }} /></i>
            <div className="cs-rows">
              <div><span>Videos kept for</span><b>{data.storage.keepDays} days</b></div>
              <div><span>Reminders</span><b>7 and 2 days before</b></div>
              <div><span>Reminder by email</span>{editing ? <input type="checkbox" className="cs-box" aria-label="Reminder by email" checked={emailReminders} onChange={(e) => setEmailReminders(e.target.checked)} /> : <b className={st.emailReminders ? 'ok' : ''}>{st.emailReminders ? 'On' : 'Off'}</b>}</div>
            </div>
          </div>
        </section>
        <SocialPlannerPanel />
        </div>
      </div>
      {how && <ConnectDialog first={how} url={data.connectorUrl} onClose={() => setHow('')} />}
    </>
  );
}

const CSS = `
.cs{--ink:#0b1f17;--text:#1c2f28;--soft:#2f4a40;--paper:#ffffff;--bg:#f5f7f5;--line:#d7e1db;--line2:#e7ede9;--brand:#14573f;--brand2:#0f4532;--tint:#e8f3ec;--bt:#14573f;--orange:#e8732a;--red:#b42318;--amber:#c97a12;
  color:var(--text);font:14px/1.5 Inter,-apple-system,"Segoe UI",Arial,sans-serif;background:var(--bg);min-height:100vh}
.cs.dark{--ink:#ffffff;--text:#f2f8f5;--soft:#d3e4dc;--paper:#14241f;--bg:#0c1814;--line:#2f4a40;--line2:#22382f;--brand:#1f8a63;--brand2:#25a073;--tint:#183a2d;--bt:#8ff0c2;--red:#ff6b5e;--amber:#f2b13c}
.cs *{box-sizing:border-box}
.cs p{margin:0}
.cs h1{font-size:26px;line-height:1.2;letter-spacing:-.6px;font-weight:750;margin:0;color:var(--ink)}
.cs h2{font-size:16px;font-weight:700;letter-spacing:-.2px;margin:0;color:var(--ink)}
.cs h3{font-size:15px;font-weight:700;margin:0;color:var(--ink)}
.cs-shell{display:grid;grid-template-columns:232px minmax(0,1fr);min-height:100vh}
.cs-side{background:#0f3d2e;color:#fff;padding:18px 14px;display:flex;flex-direction:column;gap:18px;position:sticky;top:0;height:100vh}
.cs-brand{background:#fff;border-radius:12px;padding:10px 12px;display:flex;align-items:center;justify-content:center}
.cs-brand img{display:block;width:100%;max-width:170px;height:auto}
.cs-navlabel{font-size:12px;font-weight:700;color:#cfe6da;padding:0 10px;margin-bottom:-10px}
.cs-navs{display:grid;gap:4px}
.cs-nav{display:flex;align-items:center;gap:11px;width:100%;padding:11px 12px;border-radius:10px;border:0;background:transparent;color:#e6f3ec;font:600 14px inherit;font-family:inherit;cursor:pointer;text-align:left}
.cs-nav:hover{background:#1a5440;color:#fff}
.cs-nav.on{background:#236b52;color:#fff;box-shadow:inset 3px 0 #f08a45}
.cs-sidefoot{margin-top:auto;border-top:1px solid #2f6553;padding-top:14px;display:flex;flex-direction:column;gap:10px}
.cs-theme{display:grid;grid-template-columns:1fr 1fr;gap:4px;background:#0a2c21;border:1px solid #2f6553;border-radius:10px;padding:3px}
.cs-theme button{display:flex;align-items:center;justify-content:center;gap:6px;height:30px;border:0;border-radius:7px;background:transparent;color:#e6f3ec;font:600 12.5px inherit;font-family:inherit;cursor:pointer}
.cs-theme button.on{background:#fff;color:#0f3d2e}
.cs-plan{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:#ffd2b3;padding:0 6px}
.cs-account{display:flex;align-items:center;gap:10px;padding:2px 6px;min-width:0}
.cs-account div{min-width:0}
.cs-account b{display:block;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cs-account small{display:block;font-size:11.5px;color:#d6e9df;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cs-avatar{width:34px;height:34px;flex:none;border-radius:50%;background:#f3e6d0;color:#0f3d2e;display:grid;place-items:center;font-weight:800;font-size:13px}
.cs-signout{display:flex;align-items:center;gap:8px;justify-content:center;height:36px;border-radius:9px;border:1px solid #3c7461;background:transparent;color:#fff;font:600 13px inherit;font-family:inherit;cursor:pointer}
.cs-signout:hover{background:#1a5440}
.cs-main{min-width:0;display:flex;flex-direction:column}
.cs-top{height:62px;background:var(--paper);border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 28px;position:sticky;top:0;z-index:5}
.cs-crumb{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--soft)}
.cs-crumb b{color:var(--ink)}
.cs-status{display:flex;align-items:center;gap:8px;height:34px;padding:0 12px;border-radius:9px;border:1px solid var(--line);background:var(--bg);color:var(--text);font:600 12.5px inherit;font-family:inherit;cursor:pointer}
.cs-status span{width:8px;height:8px;border-radius:50%;background:var(--amber)}
.cs-status.on span{background:#22a06b}
.cs-content{padding:30px 32px 40px;max-width:1400px;width:100%}
.cs-loading{font-weight:600}
/* Write: a tab a piece, Redo on every piece, the asset choice and the image (2026-12-21). */
.cs-wtabs{display:flex;gap:4px;padding:14px 18px 0;border-bottom:1px solid var(--line);flex-wrap:wrap}
.cs-wtabs button{padding:9px 18px;border:1px solid var(--line);border-bottom:0;border-radius:10px 10px 0 0;background:var(--bg);color:var(--ink);font-family:inherit;font-weight:600;font-size:13.5px;cursor:pointer}
.cs-wtabs button.on{background:var(--brand);border-color:var(--brand);color:#fff}
.cs-copyrows{display:grid;gap:10px;padding:4px 0 8px}
.cs-copyrows>div{display:grid;grid-template-columns:110px minmax(0,1fr) 76px 76px;gap:10px;align-items:start;border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.cs-copyrows>div.only{grid-template-columns:minmax(0,1fr)}
.cs-copyrows>div>span{font-size:12.5px;font-weight:700;color:var(--soft)}
.cs-copyrows p{margin:0!important;font-size:15px;line-height:1.6;color:var(--ink);overflow-wrap:anywhere}
.cs-copyrows>div>button{width:76px!important;min-width:0!important;padding-left:0!important;padding-right:0!important;box-sizing:border-box;justify-content:center}
.cs-redo{grid-column:2 / -1;display:flex;align-items:center;gap:8px;border-top:1px solid var(--line);padding-top:10px;flex-wrap:wrap}
.cs-copyrows>div.only .cs-redo{grid-column:1 / -1;border-top:0;padding-top:0}
.cs-redo b{font-size:13px;margin-right:4px}
.cs-redo button{min-width:96px}
.cs-fixrows{display:grid;gap:8px;padding:4px 0 8px}
.cs-fixrows label{display:grid;grid-template-columns:110px minmax(0,1fr);gap:10px;align-items:center;font-size:12.5px;font-weight:700;color:var(--soft)}
.cs-fixrows .cs-area{min-height:86px}
.cs-two .cs-btn{width:150px!important;min-width:0!important;padding-left:0!important;padding-right:0!important;text-align:center;text-decoration:none;justify-content:center;box-sizing:border-box}
.cs-img{display:grid;grid-template-columns:280px minmax(0,1fr);gap:22px;padding:6px 0 10px;align-items:start}
.cs-img img{width:100%;border-radius:12px;display:block;background:#13251f}
.cs-facts{display:grid;gap:10px;min-width:0}
.cs-facts>div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:10px;font-size:14px;border:1px solid var(--line);border-radius:10px;padding:11px 14px;align-items:center}
.cs-facts span{font-size:12.5px;font-weight:700;color:var(--soft)}
.cs-asset{margin:0 18px 18px;border:1px solid var(--line);border-radius:12px;padding:14px 16px;display:grid;gap:12px;background:var(--bg)}
.cs-asset-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.cs-asset-row>b{font-size:14px;min-width:150px}
.cs-asset-pick{display:flex;gap:8px;flex:1;flex-wrap:wrap}
.cs-asset-pick button{min-width:96px;flex:1}
.cs-asset-pick .cs-in{flex:2;min-width:160px}
@media (max-width:760px){.cs-copyrows>div{grid-template-columns:minmax(0,1fr) 76px 76px}.cs-copyrows>div>span{grid-column:1 / -1}.cs-redo{grid-column:1 / -1}.cs-img{grid-template-columns:minmax(0,1fr)}}
/* Inside the Employees app (2026-12-21): the Employees sidebar is the only sidebar; this menu is folder tabs. */
.cs.embed .cs-shell{grid-template-columns:minmax(0,1fr)}
.cs.embed .cs-top{height:auto;align-items:flex-end;padding:14px 28px 0;position:static}
.cs.embed .cs-status{margin-bottom:8px}
.cs-tabs{display:flex;gap:4px;flex-wrap:wrap}
.cs-tabs button{padding:10px 16px;border:1px solid var(--line);border-bottom:0;border-radius:10px 10px 0 0;background:var(--bg);color:var(--ink);font-family:inherit;font-weight:600;font-size:13.5px;cursor:pointer;white-space:nowrap}
.cs-tabs button.on{background:var(--brand);border-color:var(--brand);color:#fff}
.cs-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;margin:0 0 20px;flex-wrap:wrap}
.cs-heading p{margin-top:6px!important;color:var(--soft);font-size:14px}
.cs-panel{background:var(--paper);border:1px solid var(--line);border-radius:14px;box-shadow:0 1px 2px rgba(16,61,46,.05);min-width:0}
.cs-ptop{display:flex;align-items:center;gap:9px;padding:14px 18px;border-bottom:1px solid var(--line2);color:var(--bt)}
.cs-ptop h2{flex:1;white-space:nowrap}
.cs-pad{padding:18px;display:flex;flex-direction:column;gap:10px}
.cs-card{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:16px 18px;display:flex;flex-direction:column;gap:10px}
.cs-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:38px;min-width:110px;padding:0 14px;border-radius:9px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font-weight:650;font-size:13.5px;cursor:pointer;white-space:nowrap;flex:none;font-family:inherit}
.cs-btn:hover{border-color:var(--brand);color:var(--brand)}
.cs-btn.go{background:var(--brand);border-color:var(--brand);color:#fff}
.cs-btn.go:hover{background:var(--brand2);border-color:var(--brand2);color:#fff}
.cs-btn.line{border-color:var(--brand);color:var(--brand)}
.cs-btn.danger{color:var(--red);border-color:var(--line)}
.cs-btn.danger:hover{border-color:var(--red);color:var(--red)}
.cs-btn.wide{min-width:190px}.cs-btn.full{width:100%;height:44px}
.cs-btn.sm{height:32px;min-width:96px;font-size:12.5px;padding:0 11px}
.cs-btn.icon{min-width:38px;width:38px;padding:0}
.cs-btn.file{cursor:pointer}
.cs-btn:disabled{opacity:.5;cursor:not-allowed}
.cs-link{background:none;border:0;padding:0;color:var(--bt);font-weight:700;cursor:pointer;font-size:inherit}
.cs-lab{font-size:13px;font-weight:700;color:var(--ink);margin-top:4px}
.cs-in{height:38px;border:1px solid var(--line);border-radius:9px;padding:0 12px;font-size:14px;color:var(--ink);background:var(--paper);font-family:inherit;width:100%}
.cs-in:focus,.cs-area:focus{outline:2px solid #3fa57c;outline-offset:1px;border-color:transparent}
.cs-in.sm{height:32px;width:96px}
.cs-pick{width:auto;max-width:280px;height:34px;font-size:13px}
.cs-ptop .cs-pick{flex:0 1 280px;min-width:0}
.cs-area{min-height:90px;border:1px solid var(--line);border-radius:9px;padding:10px 12px;font-size:14px;line-height:1.5;color:var(--ink);background:var(--paper);resize:vertical;width:100%;font-family:inherit}
.cs-area.tall{min-height:320px}
.cs-small{font-size:12.5px;color:var(--text)}
.cs-privacy{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--soft);margin:2px 0!important}
.cs-note{background:#fde3e3;color:#7a1410;border:1px solid #eaa7a7;border-radius:10px;padding:10px 14px;font-weight:600;margin:0 0 14px!important}
.cs-warn{background:#fff4e5;color:#6b3d00;border:1px solid #f0c27b;border-radius:10px;padding:10px 14px;font-weight:600;margin:0 0 14px!important}
.cs-flash{color:var(--bt);font-weight:700;padding:0 18px 14px}
.cs-flash.inline{padding:0;margin:0 0 10px!important}
.cs-empty{font-size:14px;padding:6px 0}
.cs-empty.light{color:#fff}
.cs-meta{font-size:12.5px;font-weight:600;color:var(--soft)}
.cs-rowhead{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px;flex-wrap:wrap}
.cs-rowhead.small{margin:0;font-size:12.5px;font-weight:600}
.cs-acts{display:inline-flex;gap:8px;flex-wrap:wrap;align-items:center}
.cs-acts.wrap{flex-wrap:wrap}.cs-acts.end{justify-content:flex-end}
.cs-inline{display:flex;align-items:center;gap:8px;font-weight:700;font-size:13px;color:var(--ink)}
.cs-inline .cs-in{width:230px;height:34px}
.cs-write{display:grid;grid-template-columns:minmax(300px,400px) minmax(0,1fr);gap:18px;align-items:start}
.cs-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.cs-tile{min-height:54px;border-radius:10px;border:1px solid var(--line);background:var(--paper);color:var(--ink);cursor:pointer;display:flex;align-items:center;gap:9px;padding:8px 10px;font:650 13.5px inherit;font-family:inherit;text-align:left;line-height:1.2}
.cs-tile svg{color:var(--soft)}
.cs-tile small{display:block;font-size:11.5px;font-weight:500;color:var(--soft);margin-top:3px}
.cs-tile:hover{border-color:var(--brand)}
.cs-tile.on{border-color:var(--bt);background:var(--tint);color:var(--bt);box-shadow:inset 0 0 0 1px var(--brand)}
.cs-tile.on svg,.cs-tile.on small{color:var(--bt)}
.cs-segs{display:flex;gap:6px}
.cs-seg{flex:1;height:34px;border-radius:9px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font-weight:650;font-size:13px;cursor:pointer;font-family:inherit;padding:0 6px}
.cs-seg.on{background:var(--tint);border-color:var(--bt);color:var(--bt);box-shadow:inset 0 0 0 1px var(--brand)}
.cs-two{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:4px}
.cs-two .cs-btn{min-width:0;height:44px}
.cs-results{display:flex;flex-direction:column}
.cs-ptabs{display:flex;gap:22px;padding:0 18px;border-bottom:1px solid var(--line2)}
.cs-ptabs.flat{padding:0}
.cs-ptab{background:none;border:0;border-bottom:2px solid transparent;padding:12px 2px 10px;color:var(--soft);font:650 13.5px inherit;font-family:inherit;cursor:pointer}
.cs-ptab.on{color:var(--bt);border-bottom-color:var(--bt)}
.cs-draft{padding:18px;min-height:420px;display:flex;flex-direction:column;gap:10px}
.cs-emptybox{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;padding:50px 24px;min-height:300px;flex:1}
.cs-emptybox p{max-width:340px;color:var(--soft)}
.cs-emptyicon{width:64px;height:64px;border-radius:18px;background:var(--tint);color:var(--bt);display:grid;place-items:center}
.cs-emptyicon.dark{background:#1f4a3b;color:#dff3e9}
.cs-hook{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:11px}
.cs-hook:hover{border-color:var(--brand);background:var(--tint)}
.cs-hook p{flex:1;font-size:14.5px;line-height:1.5;font-weight:550;color:var(--ink)}
.cs-num{width:28px;height:28px;border-radius:8px;background:#fdebdc;color:#8a3d06;font-weight:800;display:flex;align-items:center;justify-content:center;flex:none;font-size:13px}
.cs-script{display:flex;flex-direction:column;gap:12px;font-size:15.5px;line-height:1.75;color:var(--ink)}
.cs-out{display:flex;gap:14px;padding:12px 0;border-bottom:1px solid var(--line2)}
.cs-out:last-child{border-bottom:0}
.cs-out b{color:var(--ink)}
.cs-out p{margin-top:3px!important;color:var(--soft)}
.cs-outn{font-size:20px;font-weight:800;color:var(--bt);width:34px;flex:none}
.cs-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:14px 18px;border-top:1px solid var(--line2);flex-wrap:wrap}
.cs-callout{display:flex;align-items:center;gap:10px;margin-top:16px;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--tint);color:var(--bt);font-weight:650;font-size:13.5px;flex-wrap:wrap}
.cs-callout .cs-btn:first-of-type{margin-left:auto}
.cs-callout.top{margin:0 0 16px}
.cs-voice b{max-width:62%;text-align:right;font-weight:650}
.cs-voiceedit label{color:var(--soft)}
.cs-voiceedit .cs-voicein{height:32px;width:62%;font-size:13.5px}
.cs-okword{color:var(--bt)}
.cs-lb{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center}
.cs-lbdim{position:absolute;inset:0;background:rgba(8,30,22,.55)}
.cs-lbbox{position:relative;width:500px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;background:var(--paper);color:var(--text);border-radius:18px;padding:24px;display:flex;flex-direction:column;gap:12px;box-shadow:0 30px 80px rgba(0,0,0,.35)}
.cs-lbbox.wide{width:640px}
.cs-lbbox h3{font-size:20px}
.cs-lbicon{width:50px;height:50px;border-radius:15px;background:var(--tint);color:var(--bt);display:flex;align-items:center;justify-content:center}
.cs-lbfoot{border-top:1px solid var(--line2);padding-top:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.cs-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:0 0 18px}
.cs-stat{padding:16px 18px;display:flex;flex-direction:column;gap:6px}
.cs-stat span{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:650;color:var(--soft)}
.cs-stat b{font-size:28px;letter-spacing:-.6px;font-weight:750;color:var(--ink)}
.cs-stat b small{font-size:14px;font-weight:600;letter-spacing:0;color:var(--soft)}
.cs-stat i,.cs-track{display:block;height:7px;background:var(--line2);border-radius:4px;overflow:hidden}
.cs-stat i em,.cs-track em{display:block;height:7px;background:var(--orange);border-radius:4px}
.cs-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.cs-vid{background:var(--paper);border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
.cs-thumb{aspect-ratio:16/9;background:linear-gradient(135deg,#0f3d2e,#1d6a4f);position:relative;display:flex;align-items:center;justify-content:center}
.cs-play{width:42px;height:42px;border-radius:50%;background:rgba(255,255,255,.94);color:#0b1f17;display:flex;align-items:center;justify-content:center;font-size:15px;padding-left:3px}
.cs-len{position:absolute;right:10px;bottom:10px;background:rgba(0,0,0,.78);color:#fff;font-size:12px;font-weight:700;padding:2px 7px;border-radius:6px}
.cs-vbody{padding:12px 14px;display:flex;flex-direction:column;gap:5px;font-size:12.5px}
.cs-vbody b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
.cs-due{font-weight:800}
.cs-tag{font-weight:700;color:var(--bt)}
.cs-vacts{display:flex;gap:8px;margin-top:6px}
.cs-vacts .cs-btn{min-width:0;flex:1}
.cs-vacts .cs-btn.icon{flex:none}
.cs-stagebox{margin:18px;border-radius:12px;background:#122b23;color:#e8f4ee;min-height:320px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;padding:24px}
.cs-stagebox h2{color:#fff}
.cs-stagebox p{color:#d3e7dd}
.cs-editor{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}
.cs-left{flex:1;min-width:440px;display:flex;flex-direction:column;gap:12px}
.cs-stage{position:relative;background:#06140e;border-radius:14px;overflow:hidden;display:flex;align-items:center;justify-content:center;max-height:560px;margin:0 auto;width:100%}
.cs-stage video{width:100%;height:100%;object-fit:cover;background:#000}
.cs-logo{position:absolute;top:16px;max-height:44px;max-width:140px;pointer-events:none}
.cs-logo.top-left{left:16px}.cs-logo.top-right{right:16px}
.cs-cap{position:absolute;left:50%;transform:translateX(-50%);bottom:64px;text-align:center;pointer-events:none;max-width:90%}
.cs-cap.bold{font-weight:800;font-size:30px;color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.85)}
.cs-cap.clean{font-weight:600;font-size:24px;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,.8)}
.cs-cap.boxed{font-weight:700;font-size:24px;color:#06291d;background:#6ee7b7;padding:5px 12px;border-radius:8px}
.cs-line{position:relative;height:42px;background:#f3d1d1;border-radius:10px;overflow:hidden}
.cs-keep{position:absolute;top:0;bottom:0;background:var(--brand)}
.cs-cut{position:absolute;top:0;bottom:0;background:#f3b4b4}
.cs-now{position:absolute;top:0;bottom:0;width:3px;background:var(--orange)}
.cs-words{font-size:15px;line-height:1.75;color:var(--ink)}
.cs-words .cut{color:var(--red);text-decoration:line-through}
.cs-tools{width:320px;flex:none;display:flex;flex-direction:column;gap:10px}
.cs-tools b{color:var(--ink)}
.cs-trim{display:flex;gap:14px}
.cs-trim label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:700}
.cs-check{display:flex;align-items:center;justify-content:space-between;font-size:14px;gap:10px}
.cs-check input,.cs-box{width:20px;height:20px;accent-color:var(--brand)}
.cs-settings{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:18px;align-items:start}
.cs-col{display:flex;flex-direction:column;gap:18px;min-width:0}
.cs-provider{display:grid;grid-template-columns:36px minmax(0,1fr) 112px;align-items:center;gap:12px;padding:6px 0 12px;border-bottom:1px solid var(--line2)}
.cs-provider b{display:block;color:var(--ink)}
.cs-provider .cs-btn{width:112px;min-width:112px}
.cs-picon{width:36px;height:36px;border-radius:10px;background:var(--tint);color:var(--bt);display:grid;place-items:center}
.cs-dot{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--soft)}
.cs-dot::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--amber)}
.cs-dot.on::before{background:#22a06b}
.cs-dls{display:grid;gap:8px}
.cs-dls .cs-btn{justify-content:space-between;width:100%}
.cs-big{font-size:28px;font-weight:750;letter-spacing:-.6px;color:var(--ink)}
.cs-big small{font-size:14px;font-weight:600;letter-spacing:0;color:var(--soft)}
.cs-rows>div{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid var(--line2);font-size:13.5px}
.cs-rows>div:last-child{border-bottom:0}
.cs-rows span{color:var(--soft)}
.cs-rows b{color:var(--ink)}
.cs-rows b.ok{color:var(--bt)}
.cs-steps{margin:0;padding:12px 14px 12px 30px;background:var(--bg);border:1px solid var(--line2);border-radius:12px;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.45;color:var(--text)}
.cs-steps li.cs-stepnote{list-style:none;margin-left:-16px;font-weight:600}
.cs-linkbox{display:flex;gap:8px;align-items:center;margin-top:6px}
.cs-linkbox .cs-in{height:32px;font-size:12.5px;flex:1;min-width:0}
@media (max-width:1100px){.cs-write,.cs-settings{grid-template-columns:1fr}.cs-left{min-width:0}.cs-tools{width:100%}}
@media (max-width:760px){.cs-shell{grid-template-columns:1fr}.cs-side{position:static;height:auto;padding:12px;gap:10px}.cs-navlabel,.cs-sidefoot{display:none}.cs-navs{display:flex;flex-wrap:wrap}.cs-nav{width:auto;flex:1;justify-content:center;padding:9px 8px;font-size:13px}.cs-brand{max-width:200px}.cs-top{padding:0 16px}.cs-content{padding:18px 16px}.cs-stats{grid-template-columns:1fr}.cs-two{grid-template-columns:1fr}}
`;
