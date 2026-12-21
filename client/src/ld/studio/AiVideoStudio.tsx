/* ============================================================
 * AI VIDEO STUDIO (2026-12-20)
 * ------------------------------------------------------------
 * Inside Content Studio, drawn to the member's approved mockup
 * ("LeadDash Content Studio Player and Social Planner"): Concept,
 * Storyboard, Production, Review, Export and Schedule, plus Series
 * assets. Built for "The Profit Thief".
 *
 * The member's own ChatGPT or Claude writes the storyboard in their
 * brand and voice, and ChatGPT makes the pictures, through the Content
 * Studio connector (server/studio/storyboard.ts). fal.ai only makes the
 * video, and no video is made until every scene is approved. Changing the orientation clears
 * the approvals. The finished episode plays here, exports in up to
 * five shapes (crop or fit), and is scheduled to the member's own
 * LeadDash platform Social Planner. Server: server/studio/video.ts.
 * ============================================================ */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon, request, day } from './ContentStudio';
import './aiStudio.css';

type Orientation = '9:16' | '16:9' | '1:1' | '4:5' | '2.39:1';
type OrientationInfo = { key: Orientation; label: string; use: string; w: number; h: number; film: string };
type Character = { name: string; look: string; voice: string; picture: string | null };
type Series = { name: string; look: string; pronunciation: string; savedAt: string | null; from: 'chatgpt' | 'claude' | null; cast: Character[] };
type Platform = { ready: boolean; staff: boolean; configured: boolean; authorized: boolean; authorizedAt: string | null; linked: { locationId: string; userId: string; name?: string; linkedAt: string } | null };
type Screen = {
  series: Series; episodes: { id: number; title: string; status: string; orientation: Orientation; at: string; state: string }[];
  spent: number; limit: number; makingReady: boolean; orientations: OrientationInfo[]; zones: { key: string; label: string }[]; platform: Platform;
};
type Shot = { n: number; see: string; who: string; line: string; sound: string; camera: string; seconds: number; still: string | null; clip: string | null; status: string; error: string | null };
type Scene = { n: number; title: string; start: number; end: number; seconds: number; people: string[]; approved: boolean; pictures: number; shots: Shot[] };
type Exp = { ratio: Orientation; fit: 'crop' | 'fit'; res: string; status: string; size: number; at: string; error: string | null; url: string | null; inLibrary: boolean };
type Post = { id: string; accountId: string; platform: string; name: string; ratio: Orientation; when: string; zone: string; status: string; error?: string };
type Episode = {
  id: number; title: string; logline: string; brief: string; direction: string; length: number; orientation: Orientation; film: string;
  status: string; progress: string | null; error: string | null; pct: number; cast: string[]; scenes: Scene[]; approvedCount: number; seconds: number;
  resolution: '480p' | '720p' | '1080p'; audio: 'separate' | 'native'; fit: 'crop' | 'fit'; caption: string; revising: number | null;
  quote: number; stillsLeft: number; video: string | null; exports: Exp[]; posts: Post[]; draftAt?: string | null;
  app: 'chatgpt' | 'claude'; characters: { name: string; look: string; picture: string | null }[]; charactersLeft: number;
};
type Ask = { app: 'chatgpt' | 'claude'; text: string; url: string };
const APP_LABEL = { chatgpt: 'ChatGPT', claude: 'Claude' } as const;
/** Still waiting on ChatGPT or Claude: no storyboard yet, or pictures missing. */
const waiting = (e: Episode) => e.scenes.length === 0 || e.stillsLeft > 0 || e.charactersLeft > 0;
/**
 * Opens ChatGPT or Claude with the words for this step. The tab is opened on the click itself
 * (a tab opened after the server answers is blocked), then sent to the link once it is known.
 */
export async function openAsk(get: () => Promise<Ask | null | undefined>) {
  const tab = window.open('', '_blank');
  try {
    const ask = await get();
    if (!ask) { tab?.close(); return null; }
    if (tab) tab.location.href = ask.url; else window.location.href = ask.url;
    return ask;
  } catch (e) {
    tab?.close();
    throw e;
  }
}
type Account = { id: string; platform: string; name: string; type: string; expired: boolean };
type Step = 'concept' | 'storyboard' | 'production' | 'review' | 'export' | 'schedule';

const STEPS: [Step, string][] = [['concept', 'Concept'], ['storyboard', 'Storyboard'], ['production', 'Production'], ['review', 'Review'], ['export', 'Export'], ['schedule', 'Schedule']];
const ORDER: Orientation[] = ['9:16', '16:9', '1:1', '4:5', '2.39:1'];
const LABEL: Record<Orientation, string> = { '9:16': 'Vertical', '16:9': 'Widescreen', '1:1': 'Square', '4:5': 'Portrait', '2.39:1': 'Cinematic' };
const USE: Record<Orientation, string> = { '9:16': 'Reels · TikTok · Shorts', '16:9': 'YouTube · Website', '1:1': 'Social feed', '4:5': 'Instagram · Facebook', '2.39:1': 'Cinematic wide' };
const SIZE: Record<Orientation, [number, number]> = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350], '2.39:1': [1920, 804] };
const ratioNum = (o: Orientation) => SIZE[o][0] / SIZE[o][1];
const tileRatio = (o: Orientation) => o.replace(':', ' / ');
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const two = (n: number) => String(n).padStart(2, '0');
const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
/** The orientation a channel usually wants. */
const channelRatio = (platform: string, fallback: Orientation): Orientation =>
  ({ instagram: '9:16', tiktok: '9:16', youtube: '9:16', facebook: '4:5', linkedin: '16:9', twitter: '16:9', google: '1:1', pinterest: '4:5' } as Record<string, Orientation>)[platform] || fallback;
const platformName = (p: string) => ({ instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn', twitter: 'X', google: 'Google Business Profile', pinterest: 'Pinterest', threads: 'Threads', bluesky: 'Bluesky' } as Record<string, string>)[p] || p.charAt(0).toUpperCase() + p.slice(1);
const when = (iso: string, zone: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const clock12 = (t: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); if (!m) return t; const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };
const todayIn = (offsetDays = 1) => { const d = new Date(Date.now() + offsetDays * 86400000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

/** "Name: line" into who and line. */
export function readDialogue(text: string): { who: string; line: string } {
  const t = text.trim();
  if (!t) return { who: '', line: '' };
  const m = /^([^:\n]{1,60}):\s*([\s\S]+)$/.exec(t);
  return m ? { who: m[1].trim(), line: m[2].trim() } : { who: '', line: t };
}
/** "Camera: ..." and "Sound: ..." lines into their parts. A line with no label is the sound. */
export function readSoundCamera(text: string): { camera: string; sound: string } {
  let camera = '';
  const sound: string[] = [];
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const m = /^(camera|sound)\s*:\s*(.*)$/i.exec(l);
    if (m && m[1].toLowerCase() === 'camera') camera = m[2].trim();
    else sound.push(m ? m[2].trim() : l);
  }
  return { camera, sound: sound.join(' ') };
}

function Tiles({ value, onPick, disabled }: { value: Orientation; onPick: (o: Orientation) => void; disabled?: boolean }) {
  return (
    <div className="ai-orientation-options" role="group" aria-label="Production orientation">
      {ORDER.map((o) => (
        <button key={o} type="button" disabled={disabled} className={'ai-format-tile' + (value === o ? ' selected' : '')} aria-pressed={value === o} onClick={() => onPick(o)}>
          <span className="ai-ratio-icon-box"><span className="ai-ratio-icon" style={{ ['--tile-ratio' as any]: tileRatio(o) }} /></span>
          <span><b>{LABEL[o]}</b><small>{o}</small></span>
        </button>
      ))}
    </div>
  );
}
function Frame({ src, ratio, fit, guide = true, alt }: { src: string | null; ratio: Orientation; fit?: boolean; guide?: boolean; alt: string }) {
  return (
    <div className="ai-frame-canvas" style={{ ['--frame-ratio' as any]: String(ratioNum(ratio)) }}>
      {src ? <img src={src} alt={alt} className={fit ? 'fit' : ''} style={fit ? { objectFit: 'contain' } : undefined} /> : <div className="avs-noimg"><Icon n="image" s={22} /></div>}
      {guide && <div className="ai-safe-guide" aria-hidden="true" />}
    </div>
  );
}

export default function AiVideoStudio({ goSettings, goVideos }: { goSettings: () => void; goVideos: () => void }) {
  const [screen, setScreen] = useState<Screen | null>(null);
  const [ep, setEp] = useState<Episode | null>(null);
  const [epId, setEpId] = useState<number | null>(null);
  const [step, setStep] = useState<Step>('concept');
  const [problem, setProblem] = useState('');
  const [assets, setAssets] = useState(false);

  const loadScreen = useCallback(async () => {
    try { const d = await request('/studio/api/ai'); setScreen(d); return d as Screen; } catch (e: any) { setProblem(e.message); return null; }
  }, []);
  const loadEp = useCallback(async (id: number) => {
    try { const d = await request(`/studio/api/ai/episodes/${id}`); setEp(d.episode); return d.episode as Episode; } catch (e: any) { setProblem(e.message); return null; }
  }, []);
  useEffect(() => {
    // The series page comes first. A link from the ChatGPT panel (?episode=12) opens that episode.
    loadScreen().then((d) => {
      let want = 0;
      try { want = Number(new URLSearchParams(window.location.search).get('episode')) || 0; } catch { /* no address */ }
      if (d && want && d.episodes.some((x) => x.id === want)) setEpId(want);
    });
  }, [loadScreen]);
  useEffect(() => {
    if (epId == null) { setEp(null); return; }
    loadEp(epId).then((e) => { if (e) setStep(e.status === 'ready' ? 'review' : e.status === 'making' && e.approvedCount === e.scenes.length && e.scenes.length ? 'production' : waiting(e) && !e.approvedCount ? 'concept' : 'storyboard'); });
  }, [epId, loadEp]);

  /* Check back while ChatGPT or Claude is writing or sending pictures, or a video, export or post is being made. */
  const busy = !!(ep && (ep.status === 'making' || ep.revising != null || waiting(ep) || ep.exports.some((x) => x.status === 'working') || ep.posts.some((p) => p.status === 'working')));
  useEffect(() => {
    if (!busy || epId == null) return;
    const t = setInterval(() => { loadEp(epId); }, 5000);
    return () => clearInterval(t);
  }, [busy, epId, loadEp]);

  if (!screen) return problem ? <p className="cs-note">{problem}</p> : <p className="cs-loading">Loading...</p>;
  const s = screen;
  const onEp = (e: Episode) => setEp(e);
  const home = () => { setEpId(null); setEp(null); setStep('concept'); loadScreen(); };
  const allApproved = !!ep && ep.scenes.length > 0 && ep.approvedCount === ep.scenes.length;
  const ready = !!ep && ep.status === 'ready' && !!ep.video;
  const can: Record<Step, boolean> = { concept: true, storyboard: !!ep && ep.scenes.length > 0, production: !!ep && allApproved, review: ready, export: ready, schedule: ready };

  return (
    <div className="avs">
      <div className="heading">
        <div>
          <div className="ai-crumb"><Icon n="wand" s={14} /> AI Video Studio</div>
          <h1>{ep ? ep.title : s.series.name}</h1>
          <p>{ep ? `${s.series.name} · ${ep.seconds || ep.length}-second storyboard` : `Series · ${s.episodes.length} ${s.episodes.length === 1 ? 'episode' : 'episodes'}`}</p>
        </div>
        <div className="avs-headacts">
          {s.episodes.length > 0 && (
            <select aria-label="Episode" className="avs-pick" value={epId ?? ''} onChange={(e) => setEpId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Series</option>
              {s.episodes.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          )}
          {ep && <button className="secondary" onClick={home}><Icon n="back" s={15} /> Series</button>}
          <button className="secondary" onClick={() => setAssets(true)}><Icon n="users" s={15} /> Series assets</button>
        </div>
      </div>
      <div className="ai-steps" aria-label="Production workflow">
        {STEPS.map(([k, l], i) => <button key={k} className={step === k ? 'on' : ''} disabled={!can[k]} aria-current={step === k ? 'step' : undefined} onClick={() => setStep(k)}><span className="stepnum">{i + 1}</span><span>{l}</span></button>)}
      </div>
      {problem && <p className="cs-note" onClick={() => setProblem('')}>{problem}</p>}
      {!s.makingReady && step === 'production' && <p className="cs-warn">Making AI videos is not set up on the server yet. LeadDash has been told.</p>}

      {step === 'concept' && (ep && waiting(ep)
        ? <Writing ep={ep} onProblem={setProblem} review={() => setStep('storyboard')} />
        : <SeriesHome screen={s} open={(id) => setEpId(id)} onProblem={setProblem} />)}
      {step === 'storyboard' && ep && <Storyboard ep={ep} onEp={onEp} onProblem={setProblem} next={() => setStep('production')} />}
      {step === 'production' && ep && <Production screen={s} ep={ep} onEp={onEp} onProblem={setProblem} back={() => setStep('storyboard')} next={() => setStep('review')} />}
      {step === 'review' && ep && <Review screen={s} ep={ep} goExport={() => setStep('export')} goSchedule={() => setStep('schedule')} />}
      {step === 'export' && ep && <ExportStep ep={ep} onEp={onEp} onProblem={setProblem} goSchedule={() => setStep('schedule')} goVideos={goVideos} />}
      {step === 'schedule' && ep && <ScheduleStep screen={s} ep={ep} onEp={onEp} onProblem={setProblem} goSettings={goSettings} />}

      {ep && step !== 'concept' && (
        <div className="avs-epfoot">
          <button className="ghost danger" onClick={async () => {
            if (!window.confirm(`Delete "${ep.title}"? Its storyboard, pictures and video are removed from AI Video Studio. Videos already in your library stay there.`)) return;
            try { await request(`/studio/api/ai/episodes/${ep.id}`, 'DELETE'); await loadScreen(); setEpId(null); setStep('concept'); }
            catch (e: any) { setProblem(e.message); }
          }}><Icon n="trash" s={15} /> Delete episode</button>
        </div>
      )}
      {assets && <SeriesAssets series={s.series} onClose={() => setAssets(false)} episodes={s.episodes.length} onSaved={(x) => setScreen({ ...s, series: x })} />}
    </div>
  );
}

/* ---------------- 1. The series: start an episode from the series chat ---------------- */
const SAY = 'Make the next episode about (your idea) and send it to Content Studio.';
const Portrait = ({ c }: { c: Character }) => (c.picture ? <img src={c.picture} alt={c.name} /> : <span className="avs-wait"><Icon n="clock" s={16} />No picture yet</span>);
function SeriesHome({ screen, open, onProblem }: { screen: Screen; open: (id: number) => void; onProblem: (m: string) => void }) {
  const [copied, setCopied] = useState(false);
  const s = screen.series;
  const withPictures = s.cast.filter((c) => c.picture).length;
  const art = s.cast.find((c) => c.picture)?.picture;
  const copy = async () => { try { await navigator.clipboard.writeText(SAY); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { onProblem('Copy did not work in this browser. Select the words and copy them.'); } };
  return (
    <div className="panel ai-concept pad">
      <div className="ai-concept-left">
        <h2>Start an episode</h2>
        <div className="avs-start">
          <b>In your series chat in ChatGPT, send this</b>
          <div className="avs-say">
            <code>{SAY}</code>
            <button className="secondary" onClick={copy}><Icon n="clipboard" s={15} /> {copied ? 'Copied' : 'Copy'}</button>
            <a className="primary" href="https://chatgpt.com/" target="_blank" rel="noreferrer"><Icon n="external" s={15} /> Open ChatGPT</a>
          </div>
        </div>
        <div className="avs-subhead"><b>Cast</b></div>
        {s.cast.length ? (
          <>
            <div className="avs-cast">{s.cast.map((c) => <div key={c.name} className="avs-castcard"><div className="avs-castpic"><Portrait c={c} /></div><div className="avs-casttext"><b>{c.name}</b><small>{c.look}</small></div></div>)}</div>
            <div className="avs-castnote"><Icon n="lock" s={15} /> Every episode in this series uses this cast and these pictures.</div>
          </>
        ) : <p className="muted">Your cast shows here after ChatGPT sends the first episode.</p>}
        <div className="avs-subhead"><b>Episodes</b></div>
        {screen.episodes.length ? (
          <div className="avs-eps">{screen.episodes.map((x) => <div key={x.id}><b>{x.title}</b><span>{day(x.at)}</span><span>{x.state}</span><button className="secondary" onClick={() => open(x.id)}>Open</button></div>)}</div>
        ) : <p className="muted">No episodes yet.</p>}
      </div>
      <div className="ai-series-card">
        <div className="avs-seriesart">{art ? <img src={art} alt={`${s.name} reference`} /> : <span className="avs-arttext"><Icon n="image" s={22} /><b>Series art appears after the first pictures</b></span>}</div>
        <div className="pad">
          <h2>{s.name}</h2><p className="muted">{s.savedAt ? `Saved from your ${s.from === 'claude' ? 'Claude' : 'ChatGPT'} chat · ${day(s.savedAt)}` : 'Not saved yet'}</p>
          <div className="ai-refline"><Icon n="users" s={15} /> {s.cast.length ? (withPictures === s.cast.length ? `${s.cast.length} characters with pictures` : `${withPictures} of ${s.cast.length} characters have pictures`) : 'No characters saved'}</div>
          <div className="ai-refline"><Icon n="image" s={15} /> {s.look || 'No look saved'}</div>
          <div className="ai-refline"><Icon n="sparkle" s={15} /> {screen.episodes.length} {screen.episodes.length === 1 ? 'episode' : 'episodes'} so far</div>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 1b. Writing in ChatGPT or Claude ---------------- */
function Writing({ ep, onProblem, review }: { ep: Episode; onProblem: (m: string) => void; review: () => void }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [copied, setCopied] = useState(false);
  const written = ep.scenes.length > 0;
  // Not written yet: the app it is being written in. Written: ChatGPT for the pictures.
  const kind = written ? 'pictures' : 'write';
  const app = written ? 'chatgpt' : ep.app;
  const load = useCallback(() => request(`/studio/api/ai/episodes/${ep.id}/ask`, 'POST', { kind, app }).then((d) => d.ask as Ask), [ep.id, kind, app]);
  useEffect(() => { load().then(setAsk).catch((e) => onProblem(e.message)); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  const shots = ep.scenes.flatMap((x) => x.shots);
  const total = shots.length + ep.characters.length;
  const saved = total - ep.stillsLeft - ep.charactersLeft;
  const copy = async () => { if (!ask) return; try { await navigator.clipboard.writeText(ask.text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { onProblem('Copy did not work in this browser. Select the words and copy them.'); } };
  const open = async () => { try { await openAsk(load); } catch (e: any) { onProblem(e.message); } };
  return (
    <div className="avs-write">
      <div className="panel pad">
        <h2>Writing in {APP_LABEL[written ? 'chatgpt' : ep.app]}</h2>
        <p className="muted">Keep this page open. Each part shows here as it is saved.</p>
        <div className="avs-check">
          <div><i className={written ? 'ok' : 'now'}>{written ? <Icon n="check" s={14} /> : '1'}</i><div><b>{written ? 'Storyboard saved' : `Storyboard from ${APP_LABEL[ep.app]}`}</b><small>{written ? `${ep.scenes.length} scenes · ${shots.length} shots · ${ep.seconds} seconds` : 'Waiting for it to be saved'}</small></div></div>
          <div><i className={!written ? '' : saved >= total ? 'ok' : 'now'}>{written && saved >= total ? <Icon n="check" s={14} /> : '2'}</i><div><b>Pictures from ChatGPT</b><small>{written ? `${saved} of ${total} saved` : 'After the storyboard'}</small>{written && <span className="avs-bar"><span style={{ width: `${total ? (saved / total) * 100 : 0}%` }} /></span>}</div></div>
          <div><i>3</i><div><b>Your review</b><small>Opens when every picture is saved</small></div></div>
        </div>
        <div className="avs-pick2">
          <button className="primary" onClick={open}><Icon n="external" s={15} /> Open {APP_LABEL[app]}</button>
          <button className="secondary" disabled={!ask} onClick={copy}><Icon n="clipboard" s={15} /> {copied ? 'Copied' : 'Copy prompt'}</button>
        </div>
        {ep.app === 'claude' && <p className="muted" style={{ marginTop: 10 }}>{written ? 'Written in Claude. Open ChatGPT to make the pictures.' : 'Pictures are made in ChatGPT after Claude saves the storyboard.'}</p>}
        {written && saved >= total && <button className="primary full" style={{ marginTop: 12 }} onClick={review}>Review storyboard <Icon n="arrow" s={15} /></button>}
      </div>
      <div className="panel">
        <div className="panel-top"><h2>What {APP_LABEL[app]} is asked</h2>{copied && <span className="sample">Copied</span>}</div>
        <div className="pad">
          <div className="avs-prompt">{ask ? ask.text : 'Loading...'}</div>
          {written && (
            <div className="avs-pics" style={{ ['--pic-ratio' as any]: ep.film.replace(':', ' / ') }}>
              {ep.characters.map((c) => <div key={c.name} title={c.name}>{c.picture ? <img src={c.picture} alt={c.name} /> : <span className="avs-wait"><Icon n="clock" s={16} />{c.name}</span>}</div>)}
              {shots.map((x) => <div key={x.n}>{x.still ? <img src={x.still} alt={`Shot ${x.n}`} /> : <span className="avs-wait"><Icon n="clock" s={16} />Shot {x.n}</span>}</div>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 2. Storyboard ---------------- */
function Storyboard({ ep, onEp, onProblem, next }: { ep: Episode; onEp: (e: Episode) => void; onProblem: (m: string) => void; next: () => void }) {
  const [current, setCurrent] = useState(ep.scenes[0]?.n ?? 1);
  const [shotN, setShotN] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, { see: string; dialogue: string; soundCamera: string }>>({});
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState('');
  const sc = ep.scenes.find((x) => x.n === current) || ep.scenes[0];
  const shot = sc ? sc.shots.find((x) => x.n === shotN) || sc.shots[0] : null;
  useEffect(() => { setShotN(null); setDrafts({}); setAsk(''); }, [current]);
  const film = ep.orientation;
  const field = (sh: Shot) => drafts[sh.n] || { see: sh.see, dialogue: sh.who && sh.line ? `${sh.who}: ${sh.line}` : sh.line, soundCamera: [sh.camera ? `Camera: ${sh.camera}` : '', sh.sound ? `Sound: ${sh.sound}` : ''].filter(Boolean).join('\n') };
  const setField = (k: 'see' | 'dialogue' | 'soundCamera', v: string) => { if (!shot) return; setDrafts({ ...drafts, [shot.n]: { ...field(shot), [k]: v } }); };
  const act = async (label: string, fn: () => Promise<any>) => {
    setBusy(label); onProblem('');
    try { const d = await fn(); if (d && d.episode) onEp(d.episode); } catch (e: any) { onProblem(e.message); } finally { setBusy(''); }
  };
  const save = () => act('save', async () => {
    const shots = Object.entries(drafts).map(([n, d]) => { const dl = readDialogue(d.dialogue); const sc2 = readSoundCamera(d.soundCamera); return { n: Number(n), see: d.see, who: dl.who, line: dl.line, sound: sc2.sound, camera: sc2.camera }; });
    const d = await request(`/studio/api/ai/episodes/${ep.id}/scenes/${sc.n}`, 'PUT', { shots });
    setDrafts({});
    return d;
  });
  const approve = () => act('approve', () => request(`/studio/api/ai/episodes/${ep.id}/scenes/${sc.n}/approve`, 'POST', { approve: !sc.approved }));
  // Revise and Redo open the member's ChatGPT or Claude with the words; it saves the change itself.
  const revise = () => act('revise', async () => { let out: any = null; await openAsk(async () => { out = await request(`/studio/api/ai/episodes/${ep.id}/scenes/${sc.n}/revise`, 'POST', { request: ask }); return out.ask; }); setAsk(''); return out; });
  const redo = () => shot && act('redo', async () => { await openAsk(async () => (await request(`/studio/api/ai/episodes/${ep.id}/ask`, 'POST', { kind: 'redo', shot: shot.n })).ask); return null; });
  const pictures = () => act('pictures', async () => { await openAsk(async () => (await request(`/studio/api/ai/episodes/${ep.id}/ask`, 'POST', { kind: 'pictures' })).ask); return null; });
  const pickOrientation = (o: Orientation) => {
    if (o === ep.orientation) return;
    const redraw = SIZE[o] && (({ '9:16': '9:16', '4:5': '9:16', '16:9': '16:9', '2.39:1': '16:9', '1:1': '1:1' } as Record<string, string>)[o] !== ep.film);
    if (!window.confirm(redraw ? `Switch to ${LABEL[o]} ${o}? ChatGPT makes every picture again in the new shape, and every scene needs approval again.` : `Switch to ${LABEL[o]} ${o}? Every scene needs approval again.`)) return;
    act('orientation', () => request(`/studio/api/ai/episodes/${ep.id}/orientation`, 'PUT', { orientation: o }));
  };
  const total = ep.scenes.length;
  const left = total - ep.approvedCount;
  const working = ep.revising != null || ep.status === 'making';
  if (!sc) return <div className="panel pad"><p className="muted">{ep.error || 'The storyboard is being written.'}</p></div>;
  const f = shot ? field(shot) : null;
  const dirty = Object.keys(drafts).length > 0;
  return (
    <>
      <div className="ai-board-head"><div><h2>Storyboard review</h2><p className="muted">Edit and approve each scene before production.</p></div><span className="ai-status"><span className="dot" style={{ background: left ? undefined : '#22a06b' }} /><b>{ep.approvedCount} / {total} approved</b></span></div>
      <div className="ai-progress" aria-label="Storyboard approval progress"><span style={{ width: `${total ? (ep.approvedCount / total) * 100 : 0}%` }} /></div>
      {ep.revising != null && <div className="panel ai-schedule-banner"><Icon n="wand" /><div><b>Scene {two(ep.revising)} sent to {APP_LABEL[ep.app]}</b><p className="muted">It shows here when the new scene is saved.</p></div></div>}
      {ep.status === 'failed' && ep.error && <p className="cs-note">{ep.error}</p>}
      {(ep.stillsLeft > 0 || ep.charactersLeft > 0) && (
        <div className="panel ai-schedule-banner"><Icon n="image" /><div><b>Pictures from ChatGPT · {ep.scenes.reduce((t, x) => t + x.shots.length, 0) + ep.characters.length - ep.stillsLeft - ep.charactersLeft} of {ep.scenes.reduce((t, x) => t + x.shots.length, 0) + ep.characters.length} saved</b><p className="muted">{ep.stillsLeft ? `${ep.stillsLeft} shot ${ep.stillsLeft === 1 ? 'picture is' : 'pictures are'} still missing.` : 'Character portraits are still missing.'}</p></div><button className="secondary" disabled={!!busy} onClick={pictures}><Icon n="external" s={15} /> Open ChatGPT</button></div>
      )}
      <div className="panel ai-orientation-panel">
        <div className="ai-orientation-heading"><h3>Production orientation</h3><span className="muted">{LABEL[film]} · {film}</span></div>
        <Tiles value={film} onPick={pickOrientation} disabled={working || !!busy} />
        <p className="muted" aria-live="polite">A new orientation asks ChatGPT for new pictures.</p>
      </div>
      <div className="ai-board">
        <div className="ai-scene-list" aria-label="Storyboard scenes">
          {ep.scenes.map((x) => (
            <button key={x.n} className={'ai-scene' + (x.n === sc.n ? ' current' : '')} onClick={() => setCurrent(x.n)}>
              <div className="ai-thumb">{x.shots[0]?.still ? <img src={x.shots[0].still!} alt={`Scene ${two(x.n)} picture`} /> : <div className="avs-noimg wait"><Icon n="clock" s={20} /><b>Waiting for ChatGPT</b></div>}<span>{mmss(x.start)}-{mmss(x.end)}</span></div>
              <div className="ai-scene-text"><div><b>{two(x.n)} · {x.title}</b><small>{x.seconds} sec · {x.people.length > 2 ? 'Ensemble' : `${x.people.length} ${x.people.length === 1 ? 'character' : 'characters'}`}</small></div><span className={'ai-scene-state' + (x.approved ? ' ok' : '')}>{x.approved ? 'Approved' : 'Pending'}</span></div>
            </button>
          ))}
        </div>
        <div className="panel ai-inspector">
          <div className="panel-top"><div><Icon n="film" /><h2>Scene {two(sc.n)} · {sc.title}</h2></div><span className="sample">{sc.seconds} seconds</span></div>
          <div className="ai-frame" style={{ display: 'grid', placeItems: 'center', ['--frame-height' as any]: '150px' }}>
            <Frame src={shot?.still || null} ratio={film} alt={`Shot ${shot?.n} picture`} />
            <span><Icon n="frame" s={12} /> Reference framing</span><span className="ai-frame-ratio">{film}</span>
          </div>
          {sc.shots.length > 1 && (
            <div className="avs-shots" role="group" aria-label="Shots in this scene">
              {sc.shots.map((x, i) => <button key={x.n} className={'avs-shot' + (shot && x.n === shot.n ? ' on' : '')} aria-pressed={!!shot && x.n === shot.n} onClick={() => setShotN(x.n)}>{x.still ? <img src={x.still} alt="" /> : <Icon n="image" s={14} />}<small>Shot {i + 1}{drafts[x.n] ? ' ·' : ''}</small></button>)}
            </div>
          )}
          {shot && f && (
            <div className="pad">
              <label className="label" htmlFor="ai-visual">Visual direction</label><textarea id="ai-visual" rows={3} value={f.see} onChange={(e) => setField('see', e.target.value)} />
              <label className="label" htmlFor="ai-dialogue">Dialogue</label><textarea id="ai-dialogue" rows={3} value={f.dialogue} placeholder={ep.cast.length ? `${ep.cast[0]}: ...` : 'Name: line'} onChange={(e) => setField('dialogue', e.target.value)} />
              {ep.cast.length > 0 && <p className="muted">Cast: {ep.cast.join(', ')}</p>}
              <label className="label" htmlFor="ai-audio">Sound and camera</label><textarea id="ai-audio" rows={2} value={f.soundCamera} placeholder={'Camera: close-up, slow push in\nSound: rain on the window'} onChange={(e) => setField('soundCamera', e.target.value)} />
              {shot.error && <p className="cs-note" style={{ marginTop: 8 }}>{shot.error}</p>}
              <div className="ai-revision">
                <label className="label" htmlFor="ai-feedback">Revise with AI</label>
                <div className="ai-input-row"><input id="ai-feedback" type="text" placeholder="Make it a little funnier..." value={ask} onChange={(e) => setAsk(e.target.value)} /><button className="secondary" disabled={!ask.trim() || working || !!busy} onClick={revise}><Icon n="wand" s={15} /> {busy === 'revise' ? 'Sending...' : 'Request'}</button></div>
              </div>
            </div>
          )}
          <div className="draft-foot">
            <span className="avs-acts">
              <button className="secondary" disabled={!dirty || working || !!busy} onClick={save}><Icon n="check" s={15} /> {busy === 'save' ? 'Saving...' : 'Save changes'}</button>
              <button className="secondary" disabled={!shot || working || !!busy} onClick={redo}><Icon n="redo" s={15} /> Redo in ChatGPT</button>
            </span>
            <button className="primary" disabled={working || !!busy || dirty || (!sc.approved && sc.pictures < sc.shots.length)} onClick={approve}><Icon n="check" s={15} /> {sc.approved ? 'Approved' : busy === 'approve' ? 'Approving...' : 'Approve scene'}</button>
          </div>
        </div>
      </div>
      <div className="ai-footer">
        <div><b>{left ? `${left} ${left === 1 ? 'scene needs' : 'scenes need'} approval` : 'Every scene is approved'}</b><p className="muted">No video generation starts before you approve the entire storyboard.</p></div>
        <button className="primary" disabled={!!left || working} onClick={next}>Review production <Icon n="arrow" s={15} /></button>
      </div>
    </>
  );
}

/* ---------------- 3. Production ---------------- */
function Production({ screen, ep, onEp, onProblem, back, next }: { screen: Screen; ep: Episode; onEp: (e: Episode) => void; onProblem: (m: string) => void; back: () => void; next: () => void }) {
  const [busy, setBusy] = useState(false);
  const set = async (patch: Partial<Pick<Episode, 'resolution' | 'audio'>>) => {
    try { const d = await request(`/studio/api/ai/episodes/${ep.id}/production`, 'PUT', { resolution: ep.resolution, audio: ep.audio, ...patch }); onEp(d.episode); } catch (e: any) { onProblem(e.message); }
  };
  const make = async () => {
    setBusy(true); onProblem('');
    try { const d = await request(`/studio/api/ai/episodes/${ep.id}/make`, 'POST'); onEp(d.episode); } catch (e: any) { onProblem(e.message); } finally { setBusy(false); }
  };
  // When the video finishes while this step is open, the Review step opens.
  const was = useRef(ep.status);
  useEffect(() => { if (was.current === 'making' && ep.status === 'ready') next(); was.current = ep.status; }, [ep.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = Math.max(0, screen.limit - screen.spent);
  const making = ep.status === 'making';
  const native1x1 = ep.audio === 'native' && ep.film === '1:1';
  return (
    <>
      <div className="panel pad">
        <h2>Production review</h2><p className="muted">Confirm render settings and review the live quote before authorizing generation.</p>
        <div className="ai-production-grid">
          <div>
            <label className="label" htmlFor="ai-provider">Video provider</label><select id="ai-provider" disabled value="fal"><option value="fal">fal.ai</option></select>
            <label className="label" htmlFor="ai-resolution">Resolution</label>
            <select id="ai-resolution" value={ep.resolution} disabled={making} onChange={(e) => set({ resolution: e.target.value as Episode['resolution'] })}><option value="480p">480p preview</option><option value="720p">720p</option><option value="1080p">1080p</option></select>
            <label className="label" htmlFor="ai-audio-mode">Audio</label>
            <select id="ai-audio-mode" value={ep.audio} disabled={making} onChange={(e) => set({ audio: e.target.value as Episode['audio'] })}><option value="native">Native dialogue and sound effects</option><option value="separate">Separate voice and sound design</option></select>
            <p className="muted" style={{ marginTop: 8 }}>{native1x1 ? 'Native audio needs Vertical or Widescreen. This Square episode uses separate voices.' : ep.audio === 'native' ? 'Voices and sound are made with the picture. The AI picks each voice.' : 'Each character keeps one voice, synced to their lips.'}</p>
          </div>
          <div className="ai-confirm">
            <h3>Order details</h3>
            <div className="setting-row"><span>Approved scenes</span><b>{ep.approvedCount} of {ep.scenes.length}</b></div>
            <div className="setting-row"><span>Storyboard duration</span><b>{ep.seconds} sec</b></div>
            <div className="setting-row"><span>Orientation</span><b>{ep.orientation} {LABEL[ep.orientation]}</b></div>
            <div className="setting-row"><span>Estimated render cost</span><b>{money(ep.quote)}</b></div>
            <div className="setting-row"><span>Left this month</span><b>{money(left)} of {money(screen.limit)}</b></div>
            {making ? (
              <div style={{ marginTop: 12 }}>
                <div className="ai-progress"><span style={{ width: `${ep.pct}%` }} /></div>
                <p className="muted">{ep.progress || 'Making the video...'} You can leave this page.</p>
              </div>
            ) : (
              <>
                <p className="muted" style={{ margin: '12px 0' }}>{ep.quote > left ? 'This is more than is left this month.' : 'Making starts when you select Make video.'}</p>
                <button className="primary full" disabled={busy || ep.approvedCount < ep.scenes.length || ep.quote > left || !screen.makingReady} onClick={make}>{busy ? 'Starting...' : 'Make video'} <Icon n="arrow" s={15} /></button>
              </>
            )}
            {ep.status === 'failed' && ep.error && <p className="cs-note" style={{ marginTop: 10 }}>{ep.error}</p>}
          </div>
        </div>
      </div>
      <button className="ghost" style={{ marginTop: 12 }} onClick={back}><Icon n="back" s={15} /> Back to storyboard</button>
    </>
  );
}

/* ---------------- 4. Review ---------------- */
function Review({ screen, ep, goExport, goSchedule }: { screen: Screen; ep: Episode; goExport: () => void; goSchedule: () => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState(ep.video);
  const [dur, setDur] = useState(0);
  const linked = screen.platform.linked;
  return (
    <>
      <div className="ai-board-head"><div><h2>Review your video</h2><p className="muted">Watch the finished episode, then export or schedule it.</p></div><span className="sample">{src === ep.video ? 'Finished episode' : 'Scene clip'}</span></div>
      <div className="ai-playback-grid">
        <div className="panel ai-playback">
          <div className="panel-top"><div><Icon n="play" /><h2>{ep.title}</h2></div><span className="muted">MP4</span></div>
          <div className="ai-video-stage"><video ref={player} src={src || undefined} controls playsInline preload="metadata" aria-label="Video playback" onLoadedMetadata={(e) => setDur((e.target as HTMLVideoElement).duration || 0)} style={{ maxWidth: '100%', maxHeight: 460, aspectRatio: String(ratioNum(ep.film as Orientation)) }} /></div>
          <div className="pad">
            <div className="ai-player-actions" style={{ borderTop: 0, marginTop: 0, paddingTop: 0 }}>
              <button className="secondary" onClick={goExport}><Icon n="frame" s={15} /> Export formats</button>
              <button className="primary" onClick={goSchedule}><Icon n="calendar" s={15} /> Schedule to Social Planner</button>
            </div>
          </div>
        </div>
        <div className="panel pad ai-review-side">
          <h2>Video details</h2>
          <div className="setting-row"><span>Series</span><b>{screen.series.name}</b></div>
          <div className="setting-row"><span>Orientation</span><b>{ep.film}</b></div>
          <div className="setting-row"><span>Duration</span><b>{dur ? `${Math.round(dur)} sec` : `${ep.seconds} sec`}</b></div>
          <div className="setting-row"><span>Video file</span><b>{ep.title}.mp4</b></div>
          {ep.video && <a className="secondary ai-download-source" href={ep.video} download={`${ep.title}.mp4`}><Icon n="download" s={15} /> Download source video</a>}
          <div className="ai-connect-note"><Icon n="share" /><div><b>Social Planner</b><p className="muted">{linked ? `Connected to ${linked.name || 'your account'}` : 'Connection required'}</p></div></div>
          <p className="muted" style={{ marginTop: 10 }}>Publishing uses the approved video and your connected social accounts.</p>
        </div>
      </div>
      <div className="panel" style={{ marginTop: 14 }}>
        <div className="panel-top"><h2>Scene review</h2>{src !== ep.video && <button className="secondary" onClick={() => setSrc(ep.video)}><Icon n="play" s={15} /> Full episode</button>}</div>
        <div className="pad ai-review-rows">
          {ep.scenes.map((x) => {
            const clip = x.shots.find((z) => z.clip)?.clip || null;
            return (
              <div key={x.n} className="ai-review-row">
                <div><b>{two(x.n)} · {x.title}</b><p className="muted">{mmss(x.start)}-{mmss(x.end)} · {x.seconds} sec</p></div>
                <button className="secondary avs-rowbtn" disabled={!clip} onClick={() => { setSrc(clip); setTimeout(() => player.current?.play().catch(() => {}), 50); }}><Icon n="play" s={14} /> Watch</button>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/* ---------------- 5. Export ---------------- */
function ExportStep({ ep, onEp, onProblem, goSchedule, goVideos }: { ep: Episode; onEp: (e: Episode) => void; onProblem: (m: string) => void; goSchedule: () => void; goVideos: () => void }) {
  const [picked, setPicked] = useState<Orientation[]>(() => Array.from(new Set<Orientation>([ep.orientation, '16:9', '4:5'])));
  const [preview, setPreview] = useState<Orientation>(ep.orientation);
  const [fit, setFit] = useState<'crop' | 'fit'>(ep.fit);
  const [sceneN, setSceneN] = useState(ep.scenes[Math.min(1, ep.scenes.length - 1)]?.n ?? 1);
  const [busy, setBusy] = useState(false);
  const toggle = (o: Orientation) => setPicked(picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]);
  const still = (ep.scenes.find((x) => x.n === sceneN) || ep.scenes[0])?.shots.find((z) => z.still)?.still || null;
  const run = async () => {
    setBusy(true); onProblem('');
    try { const d = await request(`/studio/api/ai/episodes/${ep.id}/export`, 'POST', { ratios: picked, fit }); onEp(d.episode); } catch (e: any) { onProblem(e.message); } finally { setBusy(false); }
  };
  const [pw, ph] = SIZE[preview];
  return (
    <>
      <div className="ai-board-head"><div><h2>Multi-format export</h2><p className="muted">Prepare one episode for multiple platforms.</p></div><span className="ai-status">{picked.length} {picked.length === 1 ? 'format' : 'formats'} selected</span></div>
      <div className="ai-export-grid">
        <div className="panel pad">
          <h3>Output formats</h3><p className="muted" style={{ margin: '4px 0 12px' }}>Select the versions you want to deliver.</p>
          <div className="ai-export-targets">
            {ORDER.map((o) => (
              <div key={o} className="ai-export-target">
                <label><input type="checkbox" checked={picked.includes(o)} onChange={() => toggle(o)} /><span className="ai-export-icon"><span className="ai-ratio-icon" style={{ ['--tile-ratio' as any]: tileRatio(o) }} /></span><span className="ai-export-label"><b>{LABEL[o]} · {o}</b><small>{USE[o]}</small><small className="ai-export-size">{SIZE[o][0]} × {SIZE[o][1]}</small></span></label>
                <button className="ghost ai-preview-button" aria-pressed={preview === o} onClick={() => setPreview(o)}>Preview</button>
              </div>
            ))}
          </div>
          <label className="label" htmlFor="ai-export-mode">Framing method</label>
          <select id="ai-export-mode" value={fit} onChange={(e) => setFit(e.target.value as 'crop' | 'fit')}><option value="crop">Fill frame (crop)</option><option value="fit">Fit whole scene (letterbox)</option></select>
          <p className="muted" style={{ marginTop: 8 }}>Review each crop. If a subject falls outside the frame, use Fit or change the scene.</p>
        </div>
        <div className="panel ai-export-preview">
          <div className="panel-top"><h2>{LABEL[preview]} preview</h2><span className="sample">{preview}</span></div>
          <div className="ai-export-stage"><Frame src={still} ratio={preview} fit={fit === 'fit'} alt={`Scene framed for ${preview}`} /></div>
          <div className="pad">
            <label className="label" htmlFor="ai-export-scene">Check a scene</label>
            <select id="ai-export-scene" value={sceneN} onChange={(e) => setSceneN(Number(e.target.value))}>{ep.scenes.map((x) => <option key={x.n} value={x.n}>{two(x.n)} · {x.title}</option>)}</select>
            <div className="setting-row"><span>Original orientation</span><b>{ep.film} {LABEL[ep.film as Orientation]}</b></div>
            <div className="setting-row"><span>Target dimensions</span><b>{ep.resolution === '1080p' ? `${pw} × ${ph}` : `${ep.resolution} version of ${pw} × ${ph}`}</b></div>
            <p className="muted" style={{ marginTop: 10 }}>The preview uses the scene's picture. Watch each exported file before you post it.</p>
          </div>
        </div>
      </div>
      <div className="ai-footer">
        <div><b>{picked.length} output {picked.length === 1 ? 'file' : 'files'} planned</b><p className="muted">MP4 · {ep.resolution} · Each one is also saved to your Videos for 30 days</p></div>
        <button className="primary" disabled={!picked.length || busy || ep.exports.some((x) => x.status === 'working')} onClick={run}><Icon n="download" s={15} /> {busy ? 'Starting...' : `Export ${picked.length} ${picked.length === 1 ? 'format' : 'formats'}`}</button>
      </div>
      {ep.exports.length > 0 && (
        <div className="panel pad" style={{ marginTop: 12 }} aria-live="polite">
          <h3>Exports</h3>
          <div className="ai-review-rows">
            {ORDER.filter((o) => ep.exports.some((x) => x.ratio === o)).map((o) => {
              const x = ep.exports.find((z) => z.ratio === o)!;
              return (
                <div key={o} className="ai-review-row">
                  <div><b>{LABEL[o]} · {o}</b><p className="muted">{x.status === 'working' ? 'Exporting...' : x.status === 'failed' ? (x.error || 'This did not export. Try again.') : `${x.fit === 'fit' ? 'Fit' : 'Crop'} · ${x.res} · ${mb(x.size)} · ${day(x.at)}${x.inLibrary ? ' · In Videos' : ''}`}</p></div>
                  {x.url ? <a className="secondary avs-rowbtn" href={x.url} download={`${ep.title} ${o.replace(':', 'x')}.mp4`}><Icon n="download" s={14} /> Download</a> : <span className="avs-rowbtn" />}
                </div>
              );
            })}
          </div>
          {ep.draftAt && <p className="muted" style={{ marginTop: 10 }}>Draft in Social Planner · {day(ep.draftAt)}</p>}
          {ep.exports.some((x) => x.inLibrary) && <button className="ghost" style={{ marginTop: 10 }} onClick={goVideos}><Icon n="film" s={15} /> Open Videos</button>}
        </div>
      )}
      <button className="ghost" style={{ marginTop: 12 }} onClick={goSchedule}><Icon n="calendar" s={15} /> Schedule video instead</button>
    </>
  );
}

/* ---------------- 6. Schedule ---------------- */
function ScheduleStep({ screen, ep, onEp, onProblem, goSettings }: { screen: Screen; ep: Episode; onEp: (e: Episode) => void; onProblem: (m: string) => void; goSettings: () => void }) {
  const linked = screen.platform.linked;
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [loadProblem, setLoadProblem] = useState('');
  const [chosen, setChosen] = useState<Record<string, Orientation>>({});
  const [caption, setCaption] = useState(ep.caption || 'The Profit Thief is at it again. Discover the hidden fees costing your practice money. Find the Profit Thief with LeadDash.');
  const [date, setDate] = useState(todayIn(1));
  const [time, setTime] = useState('10:00');
  const [zone, setZone] = useState('America/Chicago');
  const [previewId, setPreviewId] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!linked) return;
    request(`/studio/api/ai/episodes/${ep.id}/accounts`).then((d) => {
      const list: Account[] = d.accounts || [];
      setAccounts(list);
      const first: Record<string, Orientation> = {};
      list.filter((a) => !a.expired).slice(0, 2).forEach((a) => { first[a.id] = channelRatio(a.platform, ep.orientation); });
      setChosen(first);
      setPreviewId(Object.keys(first)[0] || list[0]?.id || '');
    }).catch((e) => setLoadProblem(e.message));
  }, [linked?.locationId, ep.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const ids = Object.keys(chosen);
  const acct = (accounts || []).find((a) => a.id === previewId);
  const pRatio: Orientation = (acct && chosen[acct.id]) || ep.orientation;
  const still = ep.scenes[0]?.shots.find((z) => z.still)?.still || null;
  const schedule = async () => {
    setBusy(true); onProblem('');
    try { const d = await request(`/studio/api/ai/episodes/${ep.id}/schedule`, 'POST', { caption, date, time, zone, channels: ids.map((accountId) => ({ accountId, ratio: chosen[accountId] })) }); onEp(d.episode); }
    catch (e: any) { onProblem(e.message); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="ai-board-head"><div><h2>Schedule to Social Planner</h2><p className="muted">Plan the approved video across your social channels.</p></div><span className="ai-status"><span className="dot" style={{ background: linked ? '#22a06b' : undefined }} /> {linked ? 'Social Planner connected' : 'Social Planner not connected'}</span></div>
      {!linked && (
        <div className="panel ai-schedule-banner"><Icon n="share" /><div><b>Connect your LeadDash social accounts</b><p className="muted">Connect the LeadDash platform account your social channels are in.</p></div><button className="secondary" onClick={goSettings}>Settings</button></div>
      )}
      {loadProblem && <p className="cs-note">{loadProblem}</p>}
      <div className="ai-scheduler">
        <div className="panel pad">
          <h2>Social channels</h2><p className="muted">Choose the platforms and a video orientation for each.</p>
          <div className="ai-channel-list">
            {linked && accounts && accounts.length === 0 && <p className="muted">No social accounts are connected in Social Planner yet.</p>}
            {(accounts || []).map((a) => (
              <div key={a.id} className="ai-channel">
                <label><input type="checkbox" disabled={a.expired} checked={!!chosen[a.id]} onChange={(e) => { const n = { ...chosen }; if (e.target.checked) n[a.id] = channelRatio(a.platform, ep.orientation); else delete n[a.id]; setChosen(n); if (e.target.checked) setPreviewId(a.id); }} /><Icon n="share" /><span><b>{platformName(a.platform)}</b><small>{a.expired ? 'Reconnect in Social Planner' : `${a.name}${a.type ? ` · ${a.type}` : ''}`}</small></span></label>
                <select aria-label={`${platformName(a.platform)} video orientation`} disabled={!chosen[a.id]} value={chosen[a.id] || channelRatio(a.platform, ep.orientation)} onChange={(e) => setChosen({ ...chosen, [a.id]: e.target.value as Orientation })}>
                  {ORDER.map((o) => <option key={o} value={o}>{o} {LABEL[o]}</option>)}
                </select>
              </div>
            ))}
          </div>
          <label className="label" htmlFor="ai-social-caption">Post caption</label><textarea id="ai-social-caption" rows={4} value={caption} onChange={(e) => setCaption(e.target.value)} />
          <div className="ai-fields">
            <div><label className="label" htmlFor="ai-social-date">Publish date</label><input id="ai-social-date" type="date" className="avs-in" value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div><label className="label" htmlFor="ai-social-time">Time</label><input id="ai-social-time" type="time" className="avs-in" value={time} onChange={(e) => setTime(e.target.value)} /></div>
          </div>
          <label className="label" htmlFor="ai-social-zone">Time zone</label>
          <select id="ai-social-zone" value={zone} onChange={(e) => setZone(e.target.value)}>{screen.zones.map((z) => <option key={z.key} value={z.key}>{z.label}</option>)}</select>
        </div>
        <div className="panel ai-social-preview">
          <div className="panel-top"><h2>Post preview</h2><span className="sample">{ids.length} {ids.length === 1 ? 'channel' : 'channels'}</span></div>
          <div className="pad">
            <label className="label" htmlFor="ai-preview-channel">Preview channel</label>
            <select id="ai-preview-channel" value={previewId} onChange={(e) => setPreviewId(e.target.value)} disabled={!accounts || !accounts.length}>
              {(accounts || []).map((a) => <option key={a.id} value={a.id}>{platformName(a.platform)} · {a.name}</option>)}
            </select>
            <div className="ai-social-mock">
              <div className="ai-social-profile"><span className="avatar">LD</span><div><b>{acct ? acct.name : 'Your account'}</b><small className="muted">{acct ? platformName(acct.platform) : 'Social Planner'}</small></div></div>
              <div className="ai-social-image"><Frame src={still} ratio={pRatio} fit={ep.fit === 'fit'} guide={false} alt="Episode cover" /></div>
              <div className="ai-social-caption">{caption}</div>
            </div>
            <div className="setting-row"><span>Video version</span><b>{pRatio}</b></div>
            <div className="setting-row"><span>Source</span><b>{ep.exports.some((x) => x.ratio === pRatio && x.status === 'ready') ? 'Exported' : 'Exported when scheduled'}</b></div>
            <div className="setting-row"><span>Publish status</span><b>{ep.posts.some((p) => p.accountId === previewId && p.status === 'scheduled') ? 'Scheduled' : 'Not scheduled'}</b></div>
          </div>
        </div>
      </div>
      <div className="ai-footer">
        <div><b>{ids.length} {ids.length === 1 ? 'post' : 'posts'} planned</b><p className="muted">{ids.length ? `Posts go to Social Planner for ${date ? day(`${date}T12:00:00`) : 'the date you pick'} at ${clock12(time)}.` : 'Pick at least one channel.'}</p></div>
        <button className="primary" disabled={!linked || !ids.length || busy || !caption.trim()} onClick={schedule}><Icon n="calendar" s={15} /> {busy ? 'Scheduling...' : `Schedule ${ids.length} ${ids.length === 1 ? 'post' : 'posts'}`}</button>
      </div>
      {ep.posts.length > 0 && (
        <div className="panel pad" style={{ marginTop: 12 }} aria-live="polite">
          <h3>Scheduled posts</h3>
          <div className="ai-review-rows">
            {ep.posts.map((p) => (
              <div key={p.id} className="ai-review-row">
                <div><b>{platformName(p.platform)} · {p.name}</b><p className="muted">{p.ratio} · {when(p.when, p.zone)}{p.status === 'failed' && p.error ? ` · ${p.error}` : ''}</p></div>
                <span className={'ai-scene-state' + (p.status === 'scheduled' ? ' ok' : '')}>{p.status === 'scheduled' ? 'Scheduled' : p.status === 'failed' ? 'Not posted' : 'Sending'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- Series assets ---------------- */
type Row = { was: string; name: string; look: string; voice: string; picture: string | null };
function SeriesAssets({ series, episodes, onClose, onSaved }: { series: Series; episodes: number; onClose: () => void; onSaved: (s: Series) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState({ name: series.name, look: series.look, pronunciation: series.pronunciation });
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const edit = () => { setV({ name: series.name, look: series.look, pronunciation: series.pronunciation }); setRows(series.cast.map((c) => ({ was: c.name, ...c }))); setProblem(''); setEditing(true); };
  const setRow = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    if (rows.some((r) => !r.name.trim())) { setProblem('Give every character a name.'); return; }
    setBusy(true); setProblem('');
    try { const d = await request('/studio/api/ai/series', 'PUT', { ...v, cast: rows.map((r) => ({ was: r.was, name: r.name, look: r.look, voice: r.voice })) }); onSaved(d.series); setEditing(false); } catch (e: any) { setProblem(e.message); } finally { setBusy(false); }
  };
  const voices = series.cast.filter((c) => c.voice).map((c) => `${c.name}: ${c.voice}`).join('. ');
  return (
    <div className="cs-lb" role="dialog" aria-modal="true" aria-label="Series assets">
      <div className="cs-lbdim" onClick={onClose} />
      <div className={`dialog avs-dialog avs-series${editing ? ' wide' : ''}`}>
        <div className="avs-dhead"><h2>{series.name}</h2>{!editing && <button className="secondary" onClick={edit}>Edit</button>}</div>
        {problem && <p className="cs-note">{problem}</p>}
        {editing ? (
          <>
            <div className="avs-subhead"><b>Characters</b><button className="secondary" disabled={rows.length >= 12} onClick={() => setRows([...rows, { was: '', name: '', look: '', voice: '', picture: null }])}>Add character</button></div>
            <div className="avs-ecast">
              {rows.map((r, i) => (
                <div key={i}>
                  <div className="avs-epic"><Portrait c={r} /></div>
                  <input type="text" aria-label="Name" placeholder="Name" value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                  <input type="text" aria-label="Look" placeholder="How they look" value={r.look} onChange={(e) => setRow(i, { look: e.target.value })} />
                  <input type="text" aria-label="Voice" placeholder="How they sound" value={r.voice} onChange={(e) => setRow(i, { voice: e.target.value })} />
                  <button className="secondary" onClick={() => setRows(rows.filter((_x, j) => j !== i))}>Remove</button>
                </div>
              ))}
            </div>
            <div className="avs-erows">
              <label htmlFor="sa-name">Series name</label><input id="sa-name" type="text" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
              <label htmlFor="sa-look">Look</label><input id="sa-look" type="text" value={v.look} onChange={(e) => setV({ ...v, look: e.target.value })} />
              <label htmlFor="sa-say">Pronunciation</label><input id="sa-say" type="text" value={v.pronunciation} onChange={(e) => setV({ ...v, pronunciation: e.target.value })} />
            </div>
          </>
        ) : (
          <>
            {series.savedAt && <div className="avs-from"><Icon n="check" s={16} /><b>Saved from your {series.from === 'claude' ? 'Claude' : 'ChatGPT'} chat</b><span>{day(series.savedAt)}</span></div>}
            <div className="avs-subhead"><b>Characters</b></div>
            {series.cast.length
              ? <div className="avs-cast">{series.cast.map((c) => <div key={c.name} className="avs-castcard"><div className="avs-castpic"><Portrait c={c} /></div><div className="avs-casttext"><b>{c.name}</b><small>{c.look}</small></div></div>)}</div>
              : <p className="muted">Your cast shows here after ChatGPT sends the first episode.</p>}
            <div className="avs-rows">
              <div><span>Look</span><div>{series.look || 'Not set'}</div></div>
              <div><span>Voices</span><div>{voices || 'Not set'}</div></div>
              <div><span>Pronunciation</span><div>{series.pronunciation || 'Not set'}</div></div>
              <div><span>Episodes</span><div>{episodes} so far</div></div>
            </div>
          </>
        )}
        <div className="dialog-actions">
          {editing ? <><button className="secondary" onClick={() => setEditing(false)}>Cancel</button><button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save'}</button></> : <button className="primary" onClick={onClose}>Close</button>}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Settings: Social Planner ---------------- */
export function SocialPlannerPanel() {
  const [p, setP] = useState<Platform | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const flash = useMemo(() => { try { return new URLSearchParams(window.location.search).get('platform') || ''; } catch { return ''; } }, []);
  const loc = useMemo(() => { try { return new URLSearchParams(window.location.search).get('location') || ''; } catch { return ''; } }, []);
  const load = useCallback(() => request('/studio/api/ai').then((d) => setP(d.platform)).catch((e) => setProblem(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const link = async () => {
    setBusy(true); setProblem('');
    try { await request('/studio/api/ai/platform/link', 'POST', { locationId: loc }); await load(); } catch (e: any) { setProblem(e.message); } finally { setBusy(false); }
  };
  const unlink = async () => {
    if (!window.confirm('Disconnect Social Planner? Posts already scheduled stay scheduled.')) return;
    try { await request('/studio/api/ai/platform/link', 'DELETE'); await load(); } catch (e: any) { setProblem(e.message); }
  };
  const authorize = async () => {
    setBusy(true); setProblem('');
    try { const d = await request('/studio/api/ai/platform/authorize', 'POST'); window.location.href = d.url; } catch (e: any) { setProblem(e.message); setBusy(false); }
  };
  return (
    <section className="cs-panel">
      <div className="cs-ptop"><Icon n="share" /><h2>Social Planner</h2></div>
      <div className="cs-pad">
        {flash === 'connected' && <p className="cs-flash inline">Social Planner posting is connected.</p>}
        {flash === 'failed' && <p className="cs-note">Social Planner was not connected. Try again.</p>}
        {problem && <p className="cs-note">{problem}</p>}
        {!p ? <p className="cs-small">Loading...</p> : (
          <>
            <div className="cs-rows">
              <div><span>Status</span><b className={p.linked ? 'ok' : ''}>{p.linked ? 'Connected' : p.ready ? 'Connection required' : 'Not set up yet'}</b></div>
              {p.linked && <div><span>Posts as</span><b>{p.linked.name || 'You'}</b></div>}
              {p.linked && <div><span>Connected</span><b>{day(p.linked.linkedAt)}</b></div>}
            </div>
            {!p.linked && p.ready && <p className="cs-small">{loc ? 'Connect the LeadDash platform account you opened Content Studio from, to schedule videos to its social accounts.' : 'Open Content Studio from your LeadDash platform menu, then connect here.'}</p>}
            {!p.ready && !p.staff && <p className="cs-small">LeadDash is setting up Social Planner posting.</p>}
            <div className="cs-acts">
              {p.linked && <button className="cs-btn sm danger" onClick={unlink}>Disconnect</button>}
              {!p.linked && p.ready && <button className="cs-btn go sm" disabled={busy || !loc} onClick={link}>{busy ? 'Connecting...' : 'Connect Social Planner'}</button>}
              {p.staff && p.configured && <button className="cs-btn sm" disabled={busy} onClick={authorize}>{p.authorized ? 'Authorize again' : 'Authorize for the agency'}</button>}
            </div>
            {p.staff && !p.configured && <p className="cs-small">LeadDash staff: set STUDIO_PLATFORM_CLIENT_ID and STUDIO_PLATFORM_CLIENT_SECRET on the server, then authorize here.</p>}
            {p.staff && p.authorizedAt && <p className="cs-small">Agency authorized {day(p.authorizedAt)}.</p>}
          </>
        )}
      </div>
    </section>
  );
}
