import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { uploadFile } from "../meta";
import { fmtDay } from "./shared";

/**
 * The spoken practice call on a lesson. The learner clicks Start Call and talks
 * out loud to a made-up prospect: the browser hears them, the prospect answers
 * in a voice, and the whole call is recorded. When it ends it is scored, and the
 * trainer sees it in the course report.
 */

export type CallSetup = { prospect: string; situation: string; goal: string; skills: string[]; minutes: number; passing: number; voice: "woman" | "man"; auto?: boolean };
type Turn = { who: "you" | "prospect"; text: string; at: number };
export type CallView = {
  id: number;
  status: string;
  startedAt: Date | string;
  seconds: number;
  score: number;
  passed: boolean;
  passing: number;
  talkShare: number;
  longestSeconds: number;
  questions: number;
  booked: boolean;
  skills: { name: string; score: number; note: string; turn: number }[];
  well: string[];
  work: string[];
  turns: Turn[];
  intro?: string;
  audioUrl: string;
};

export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.round(sec)) % 60).padStart(2, "0")}`;

/** A skill's score as a bar with the number beside it. */
export function SkillBar({ name, score, note }: { name: string; score: number; note?: string }) {
  return (
    <div className="pc-skill">
      <b>{name}</b>
      <span className="tr-bar" role="img" aria-label={`${score} out of 100`}>
        <i style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
      </span>
      <b className="pc-n">{score}</b>
      {note && <span className="pc-note">{note}</span>}
    </div>
  );
}

/** One scored call opened up: the recording, the scorecard, the feedback and the transcript. */
export function CallDetail({ call, seek }: { call: CallView; seek?: number | null }) {
  const [words, setWords] = React.useState(false);
  const audio = React.useRef<HTMLAudioElement>(null);
  // A browser recording has no length written in it until it is read to the end once; this makes the bar work.
  const fix = () => {
    const a = audio.current;
    if (a && !Number.isFinite(a.duration)) {
      const back = () => { a.currentTime = seek ?? 0; a.removeEventListener("timeupdate", back); };
      a.addEventListener("timeupdate", back);
      a.currentTime = 1e7;
    } else if (a && seek) a.currentTime = seek;
  };
  React.useEffect(() => {
    const a = audio.current;
    if (a && seek != null && Number.isFinite(a.duration)) { a.currentTime = seek; a.play().catch(() => {}); }
  }, [seek]);
  return (
    <div className="pc-detail">
      {call.audioUrl ? <audio ref={audio} className="pc-audio" src={call.audioUrl} controls preload="metadata" onLoadedMetadata={fix} /> : <div>No recording was saved for this call.</div>}
      <div className="pc-skills">
        {call.skills.map((s) => (
          <SkillBar key={s.name} name={s.name} score={s.score} note={s.note} />
        ))}
      </div>
      {call.well.length > 0 && <div><b>Went well: </b>{call.well.join(" ")}</div>}
      {call.work.length > 0 && <div><b>Work on: </b>{call.work.join(" ")}</div>}
      <div className="ld-row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="ld-btn sm" style={{ width: 160 }} aria-expanded={words} onClick={() => setWords(!words)}>{words ? "Hide Transcript" : "Show Transcript"}</button>
        {call.audioUrl && <a className="ld-btn sm" style={{ width: 160 }} href={call.audioUrl} download={`practice-call-${call.id}.webm`}>Download</a>}
      </div>
      {words && (
        <div className="pc-lines">
          {call.intro && <div className="pc-intro"><b>Instructions</b><span>{call.intro}</span></div>}
          {call.turns.map((t, i) => (
            <div key={i} className="pc-line"><b>{t.who === "you" ? "Rep" : "Prospect"}</b><span>{clock(t.at)}</span><span>{t.text}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}

type Rec = { start: () => void; stop: () => void; abort: () => void; continuous: boolean; interimResults: boolean; lang: string; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null };
const speechApi = (): (new () => Rec) | null => (typeof window === "undefined" ? null : ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null));
/** How long the learner must be quiet before what they said goes to the prospect. */
const QUIET_MS = 1600;

export default function PracticeCall({ orgId, moduleId, setup, coachName, startSignal }: { orgId: number; moduleId: number; setup: CallSetup; coachName?: string; /** Goes up by one each time Practice With Coach is clicked on the coach card: the call starts. */ startSignal?: number }) {
  const utils = trpc.useUtils();
  const past = trpc.training.calls.useQuery({ organizationId: orgId, moduleId }, { enabled: orgId > 0 });
  const startCall = trpc.training.callStart.useMutation();
  const sendTurn = trpc.training.callTurn.useMutation();
  const endCall = trpc.training.callEnd.useMutation();
  const voiceLine = trpc.training.callVoice.useMutation();
  const [phase, setPhase] = React.useState<"ready" | "live" | "scoring" | "feedback">("ready");
  const [who, setWho] = React.useState<"prospect" | "you" | "thinking">("thinking");
  const [lines, setLines] = React.useState<Turn[]>([]);
  const [hearing, setHearing] = React.useState("");
  const [secs, setSecs] = React.useState(0);
  const [problem, setProblem] = React.useState("");
  const [intro, setIntro] = React.useState("");
  const [briefing, setBriefing] = React.useState(false);
  const [result, setResult] = React.useState<CallView | null>(null);
  const [open, setOpen] = React.useState<number | null>(null);
  // Everything the running call holds. Kept out of state so the listeners always see the latest.
  const live = React.useRef<{ id: number; t0: number; rec: Rec | null; ctx: AudioContext | null; mic: MediaStream | null; out: HTMLAudioElement | null; recorder: MediaRecorder | null; chunks: Blob[]; said: string; interim: string; from: number | null; last: number; talk: number; longest: number; quiet: number; on: boolean; listening: boolean } | null>(null);

  const stopAll = () => {
    const L = live.current;
    if (!L) return;
    L.on = false;
    L.listening = false;
    window.clearTimeout(L.quiet);
    try { L.rec?.abort(); } catch { /* already stopped */ }
    try { L.out?.pause(); } catch { /* nothing playing */ }
    window.speechSynthesis?.cancel();
  };
  const release = () => {
    const L = live.current;
    if (!L) return;
    L.mic?.getTracks().forEach((t) => t.stop());
    L.ctx?.close().catch(() => {});
    live.current = null;
  };
  React.useEffect(() => () => { stopAll(); release(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { stopAll(); release(); setPhase("ready"); setResult(null); setLines([]); setProblem(""); }, [moduleId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The clock, and the time limit.
  React.useEffect(() => {
    if (phase !== "live") return;
    const t = window.setInterval(() => {
      const L = live.current;
      if (!L) return;
      const s = Math.round((Date.now() - L.t0) / 1000);
      setSecs(s);
      if (s >= setup.minutes * 60) finish();
    }, 1000);
    return () => window.clearInterval(t);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const listen = () => {
    const L = live.current;
    const Api = speechApi();
    if (!L || !L.on || !Api) return;
    L.said = "";
    L.interim = "";
    L.from = null;
    L.listening = true;
    setHearing("");
    setWho("you");
    const rec = new Api();
    L.rec = rec;
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) L.said += `${r[0].transcript.trim()} `;
        else interim += r[0].transcript;
      }
      L.interim = interim;
      const now = Date.now();
      if (L.from === null) L.from = now;
      L.last = now;
      setHearing(`${L.said}${interim}`.trim());
      window.clearTimeout(L.quiet);
      L.quiet = window.setTimeout(said, QUIET_MS);
    };
    rec.onerror = (e: any) => {
      if (e?.error === "not-allowed" || e?.error === "service-not-allowed") { setProblem("The microphone is blocked. Allow it for this site, then start the call again."); finish(); }
    };
    // The browser stops listening after a pause; while it is the learner's turn it starts again.
    rec.onend = () => { if (L.on && L.listening && L.rec === rec) { try { rec.start(); } catch { /* it is already listening */ } } };
    try { rec.start(); } catch { /* it is already listening */ }
  };

  /** The prospect's line, said one sentence at a time: the first sentence plays while the next is being voiced. */
  const play = (text: string, _audio: string | null, after?: () => void) => {
    const L = live.current;
    if (!L || !L.on) return;
    setWho("prospect");
    const parts = (text.match(/[^.!?]+[.!?]+["')]*|[^.!?]+$/g) ?? [text]).map((x) => x.trim()).filter(Boolean);
    const fetched = new Map<number, Promise<string | null>>();
    const get = (i: number) => {
      if (i >= parts.length) return Promise.resolve(null);
      if (!fetched.has(i)) fetched.set(i, voiceLine.mutateAsync({ organizationId: orgId, callId: L.id, text: parts[i] }).then((r) => r.audio, () => null));
      return fetched.get(i)!;
    };
    const say = async (i: number) => {
      if (!L.on) return;
      if (i >= parts.length) return after ? after() : listen();
      const audio = await get(i);
      if (!L.on) return;
      void get(i + 1);
      const next = () => { void say(i + 1); };
      if (audio && L.out) {
        L.out.src = audio;
        L.out.onended = next;
        L.out.onerror = next;
        L.out.play().catch(next);
        return;
      }
      // LeadDash voices did not answer: the browser's own voice says the sentence, so the call goes on.
      if (window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(parts[i]);
        u.onend = next;
        u.onerror = next;
        window.speechSynthesis.speak(u);
      } else next();
    };
    void say(0);
  };

  const said = async () => {
    const L = live.current;
    if (!L || !L.on || !L.listening) return;
    const text = `${L.said}${L.interim}`.trim();
    if (!text) return;
    L.listening = false;
    try { L.rec?.stop(); } catch { /* already stopped */ }
    const from = L.from ?? Date.now();
    const dur = Math.max(1, (L.last - from) / 1000 + 0.6);
    L.talk += dur;
    L.longest = Math.max(L.longest, dur);
    const at = Math.max(0, (from - L.t0) / 1000);
    setLines((x) => [...x, { who: "you", text, at }]);
    setHearing("");
    setWho("thinking");
    try {
      const r = await sendTurn.mutateAsync({ organizationId: orgId, callId: L.id, text, at });
      if (!L.on) return;
      setLines((x) => [...x, { who: "prospect", text: r.text, at: (Date.now() - L.t0) / 1000 }]);
      play(r.text, r.audio);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The prospect did not answer.");
      if (L.on) listen();
    }
  };

  const begin = async () => {
    setProblem("");
    if (!speechApi()) { setProblem("Practice calls need Chrome or Edge on a computer, so the browser can hear you."); return; }
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setProblem("The microphone is blocked. Allow it for this site, then start the call again.");
      return;
    }
    // One recording of both sides: the microphone and the prospect's voice are mixed into it.
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    ctx.createMediaStreamSource(mic).connect(dest);
    const out = new Audio();
    const node = ctx.createMediaElementSource(out);
    node.connect(dest);
    node.connect(ctx.destination);
    let recorder: MediaRecorder | null = null;
    const chunks: Blob[] = [];
    try {
      recorder = new MediaRecorder(dest.stream);
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.start(1000);
    } catch {
      recorder = null;
    }
    live.current = { id: 0, t0: Date.now(), rec: null, ctx, mic, out, recorder, chunks, said: "", interim: "", from: null, last: 0, talk: 0, longest: 0, quiet: 0, on: true, listening: false };
    ending.current = false;
    setIntro("");
    setBriefing(false);
    setLines([]);
    setSecs(0);
    setResult(null);
    setWho("thinking");
    setPhase("live");
    try {
      const r = await startCall.mutateAsync({ organizationId: orgId, moduleId });
      const L = live.current;
      if (!L) return;
      L.id = r.id;
      L.t0 = Date.now();
      setIntro(r.intro || "");
      // The coach first says what this practice is and what to do. Then the other person answers the phone.
      const answer = () => {
        if (!L.on) return;
        setBriefing(false);
        setLines([{ who: "prospect", text: r.text, at: (Date.now() - L.t0) / 1000 }]);
        play(r.text, r.audio);
      };
      if (r.intro) { setBriefing(true); play(r.intro, null, answer); } else answer();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The call did not start.");
      stopAll();
      release();
      setPhase("ready");
    }
  };

  const ending = React.useRef(false);
  const finish = async () => {
    const L = live.current;
    if (!L || !L.id || ending.current) return;
    ending.current = true;
    // Words still in the air when End Call is clicked are not sent; the call ends as it stands.
    stopAll();
    setPhase("scoring");
    const blob = await new Promise<Blob | null>((done) => {
      const r = L.recorder;
      if (!r || r.state === "inactive") return done(L.chunks.length ? new Blob(L.chunks, { type: "audio/webm" }) : null);
      r.onstop = () => done(L.chunks.length ? new Blob(L.chunks, { type: r.mimeType || "audio/webm" }) : null);
      r.stop();
    });
    const id = L.id;
    const stats = { talkSeconds: Math.round(L.talk), longestSeconds: Math.round(L.longest) };
    release();
    try {
      let v = (await endCall.mutateAsync({ organizationId: orgId, callId: id, ...stats })) as CallView;
      if (blob && v.status === "done") {
        try {
          const up = await uploadFile("practice_call", new File([blob], "call.webm", { type: "audio/webm" }), { organizationId: orgId, callId: id });
          v = { ...v, audioUrl: up.url };
        } catch {
          setProblem("The call was scored, but the recording did not save.");
        }
      }
      setResult(v);
      setPhase("feedback");
      utils.training.calls.invalidate();
      utils.training.lesson.invalidate();
      utils.training.home.invalidate();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The call could not be scored.");
      setPhase("ready");
    }
  };

  const other = setup.auto ? coachName || "Coach" : "Prospect";
  const card = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!startSignal) return;
    card.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (phase === "ready" || phase === "feedback") void begin();
  }, [startSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  const calls = (past.data ?? []) as CallView[];
  return (
    <>
      <section className="ld-card tr-pad pc-card" ref={card}>
        <h2 className="tr-h2">{setup.auto ? "Practice With Coach" : "Practice Call"}</h2>
        {setup.auto ? (
          <div>{`${coachName || "Your coach"} plays the person you would be talking to in this lesson. You run the conversation the way the lesson teaches.`}</div>
        ) : (
          <>
            <div><b>Prospect: </b>{setup.prospect}</div>
            {setup.situation && <div>{setup.situation}</div>}
            <div><b>Your goal: </b>{setup.goal}</div>
          </>
        )}
        <ErrorLine error={problem ? { message: problem } : null} />
        {phase === "ready" && (
          <div className="ld-row" style={{ flexWrap: "wrap", gap: 14 }}>
            <button type="button" className="ld-btn p" style={{ width: 160 }} disabled={startCall.isPending} onClick={begin}>Start Call</button>
            <span>{`Talk out loud, up to ${setup.minutes} minutes. The call is recorded and your trainer can hear it.`}</span>
          </div>
        )}
        {phase === "live" && (
          <>
            <div className="pc-live">
              <span className={`pc-orb ${who}`} role="img" aria-label={who === "prospect" ? "The prospect is speaking" : who === "you" ? "Listening to you" : "The prospect is thinking"} />
              <div className="pc-livetext">
                <h3 className="tr-h3">{briefing ? "Your Instructions" : who === "prospect" ? `${other} Is Speaking` : who === "you" ? "Your Turn. Speak Now" : `${other} Is Thinking`}</h3>
                <span className="ld-num">{clock(secs)}</span>
                <b className="pc-rec">Recording</b>
              </div>
              <button type="button" className="ld-btn danger fill" style={{ width: 160 }} onClick={finish}>End Call</button>
            </div>
            {intro && <div className="pc-intro"><b>Instructions</b><span>{intro}</span></div>}
            <div className="pc-lines" aria-live="polite">
              {lines.map((t, i) => (
                <div key={i} className="pc-line"><b>{t.who === "you" ? "You" : other}</b><span>{clock(t.at)}</span><span>{t.text}</span></div>
              ))}
              {hearing && <div className="pc-line"><b>You</b><span /><span>{hearing}</span></div>}
            </div>
          </>
        )}
        {phase === "scoring" && <div className="ld-strong" role="status">Scoring your call...</div>}
        {phase === "feedback" && result && (
          <>
            {result.status !== "done" ? (
              <div className="ld-strong" role="status">Too little was said to score this call. It was not saved.</div>
            ) : (
              <>
                <div className="pc-score">
                  <span className="pc-big">{result.score}</span>
                  <div>
                    <b className={result.passed ? "tr-right" : "tr-wrong"}>{result.passed ? "Passed" : `Not passed yet. Passing is ${result.passing}`}</b>
                    <div>{`${clock(result.seconds)} call. You talked ${result.talkShare}% of it and asked ${result.questions} ${result.questions === 1 ? "question" : "questions"}.`}</div>
                  </div>
                </div>
                <CallDetail call={result} />
              </>
            )}
            <div className="ld-row">
              <button type="button" className="ld-btn p" style={{ width: 160 }} onClick={begin}>Try Again</button>
            </div>
          </>
        )}
      </section>
      {calls.length > 0 && phase !== "live" && (
        <section className="ld-card">
          <div className="tr-pad"><h2 className="tr-h2">Your Calls</h2></div>
          {calls.map((c) => (
            <React.Fragment key={c.id}>
              <div className="tr-line">
                <span className="ld-strong" style={{ flex: 1, minWidth: 0 }}>{fmtDay(c.startedAt)}</span>
                <span style={{ flex: "0 0 60px" }}>{clock(c.seconds)}</span>
                <b style={{ flex: "0 0 90px" }} className={c.passed ? "tr-right" : "tr-wrong"}>{`Score ${c.score}`}</b>
                <button type="button" className="ld-btn sm" style={{ width: 110 }} aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Close" : "Review"}</button>
              </div>
              {open === c.id && <div className="pc-open"><CallDetail call={c} /></div>}
            </React.Fragment>
          ))}
        </section>
      )}
    </>
  );
}
