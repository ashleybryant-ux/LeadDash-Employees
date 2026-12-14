import React from "react";
import { Link, useRoute } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { Avatar, BottomNav, ErrorLine, Rail } from "../ui";
import { Bar, Done } from "./shared";
import PracticeCall from "./PracticeCall";

/** One lesson: the video, the steps, a quick check and a practice task, with the course outline and the coach beside it. */
export default function Lesson() {
  const [, params] = useRoute("/training/lesson/:id");
  const moduleId = Number(params?.id || 0);
  const { currentOrgId } = useTenant();
  const utils = trpc.useUtils();
  const q = trpc.training.lesson.useQuery({ organizationId: currentOrgId, moduleId }, { enabled: currentOrgId > 0 && moduleId > 0 });
  const refresh = () => { utils.training.lesson.invalidate(); utils.training.home.invalidate(); };
  const mark = trpc.training.markLesson.useMutation({ onSuccess: refresh });
  const answer = trpc.training.answer.useMutation({ onSuccess: refresh });
  const practice = trpc.training.practice.useMutation({ onSuccess: refresh });
  const [text, setText] = React.useState("");
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => { setText(""); setOpen(false); answer.reset(); }, [moduleId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Time on the lesson and video played, sent every 20 seconds while the page is in front.
  const beat = trpc.training.time.useMutation();
  const video = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => {
    let watched = 0;
    let last = Date.now();
    const tick = window.setInterval(() => {
      const now = Date.now();
      const gap = Math.min(5, (now - last) / 1000);
      last = now;
      const v = video.current;
      if (v && !v.paused && !v.ended && document.visibilityState === "visible") watched += gap;
    }, 1000);
    const send = window.setInterval(() => {
      if (document.visibilityState !== "visible") { watched = 0; return; }
      beat.mutate({ organizationId: currentOrgId, moduleId, seconds: 20, watch: Math.min(20, Math.round(watched)) });
      watched = 0;
    }, 20_000);
    return () => { window.clearInterval(tick); window.clearInterval(send); };
  }, [moduleId, currentOrgId]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = q.data;
  const m = d?.module;
  return (
    <div className="ld">
      <Rail active="training" />
      <main className="ld-main" style={{ gap: 16 }}>
        <ErrorLine error={q.error || mark.error || answer.error || practice.error} />
        {d && m && (
          <>
            <div>
              <div className="ld-small">
                <Link href="/training">My Learning</Link> / {d.course.title}
              </div>
              <h1 className="ld-h1">{m.title}</h1>
              <div>
                Module {m.number} of {d.course.total}
              </div>
            </div>
            {m.videoUrl ? (
              <video ref={video} className="tr-video" src={m.videoUrl} controls onEnded={() => !d.mine.lessonDone && mark.mutate({ organizationId: currentOrgId, moduleId })} />
            ) : (
              <div className="tr-video tr-video-card">
                <span className="ld-hl">{m.summary || m.title}</span>
              </div>
            )}
            {m.steps.length > 0 && (
              <section className="ld-card tr-pad">
                <h2 className="tr-h2">The Steps</h2>
                <ol className="tr-steps">
                  {m.steps.map((s, i) => (
                    <li key={i}>
                      <span className="tr-stepn">{i + 1}</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ol>
                {!m.quiz && !d.mine.lessonDone && (
                  <button type="button" className="ld-btn p" style={{ width: "auto", padding: "0 16px", marginTop: 12 }} disabled={mark.isPending} onClick={() => mark.mutate({ organizationId: currentOrgId, moduleId })}>
                    Mark Lesson Done
                  </button>
                )}
              </section>
            )}
            {m.quiz && (
              <section className="tr-quiz">
                <h2 className="tr-h2">Quick Check</h2>
                <div style={{ fontSize: 16 }}>{m.quiz.question}</div>
                <div className="tr-opts">
                  {m.quiz.options.map((o, i) => (
                    <button key={i} type="button" className="tr-opt" disabled={answer.isPending} onClick={() => answer.mutate({ organizationId: currentOrgId, moduleId, choice: i })}>
                      {o}
                    </button>
                  ))}
                </div>
                {answer.data ? (
                  <div className={`ld-strong ${answer.data.right ? "tr-right" : "tr-wrong"}`} role="status">
                    {answer.data.text || (answer.data.right ? "Correct." : "Not yet. Try again.")}
                  </div>
                ) : d.mine.quizPassed ? (
                  <div className="ld-strong tr-right">You passed this quick check.</div>
                ) : null}
              </section>
            )}
            {m.call && <PracticeCall orgId={currentOrgId} moduleId={moduleId} setup={m.call} />}
            {m.practice && (
              <section className="ld-card tr-pad">
                <div className="ld-between" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
                  <div style={{ flex: "1 1 320px", minWidth: 0 }}>
                    <h2 className="tr-h2">Your Turn</h2>
                    <div>{m.practice}</div>
                  </div>
                  <div className="ld-row">
                    <a href="https://demo.leaddash.io" target="_blank" rel="noreferrer" className="ld-btn sm" style={{ width: 112 }}>
                      Open Demo
                    </a>
                    {!open && (
                      <button type="button" className="ld-btn p sm" style={{ width: 112 }} onClick={() => { setText(d.mine.practiceText); setOpen(true); }}>
                        {d.mine.practiceAt ? "Edit Answer" : "Submit"}
                      </button>
                    )}
                  </div>
                </div>
                {!open && d.mine.practiceText && <div className="tr-answer">{d.mine.practiceText}</div>}
                {open && (
                  <form style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); if (text.trim()) practice.mutate({ organizationId: currentOrgId, moduleId, text: text.trim() }, { onSuccess: () => setOpen(false) }); }}>
                    <label className="ld-field">
                      <span className="ld-strong ld-small">What you did. Use initials, never a client's name.</span>
                      <textarea className="ld-in" style={{ height: 96, padding: 9 }} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} autoFocus />
                    </label>
                    <div className="ld-row">
                      <button type="submit" className="ld-btn p sm" disabled={practice.isPending || !text.trim()}>
                        Save
                      </button>
                      <button type="button" className="ld-btn sm" onClick={() => setOpen(false)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </section>
            )}
            <div className="ld-between">
              <Link href="/training" className="ld-btn">
                Back to Course
              </Link>
              {d.nextModuleId && (
                <Link href={`/training/lesson/${d.nextModuleId}`} className="ld-btn p">
                  Next Module
                </Link>
              )}
            </div>
          </>
        )}
      </main>
      {d && (
        <aside className="tr-side">
          <section className="ld-card tr-pad">
            <h2 className="tr-h2">Course Content</h2>
            <div className="ld-small">
              {d.course.done} of {d.course.total} modules complete
            </div>
            <Bar percent={d.course.percent} />
            <div className="tr-outline">
              {d.outline.map((o) => (
                <Link key={o.id} href={`/training/lesson/${o.id}`} className={`tr-out ${o.id === moduleId ? "on" : ""}`} aria-current={o.id === moduleId ? "page" : undefined}>
                  <Done on={o.complete} />
                  <span>
                    {o.number}. {o.title}
                  </span>
                </Link>
              ))}
            </div>
          </section>
          {d.coach && (
            <section className="tr-coach">
              <div className="ld-row" style={{ gap: 10 }}>
                <Avatar kind={d.coach.kind} name={d.coach.name} size={40} />
                <div>
                  <h2 className="tr-h2" style={{ color: "#fff" }}>{d.coach.name}, Your Coach</h2>
                  <div className="ld-small">Ask anything about this lesson</div>
                </div>
              </div>
              <Link href={`/chats/${d.coach.kind}`} className="tr-coach-b p">
                Practice the Call
              </Link>
              <Link href={`/chats/${d.coach.kind}`} className="tr-coach-b">
                Ask a Question
              </Link>
            </section>
          )}
        </aside>
      )}
      <BottomNav active="training" />
    </div>
  );
}
