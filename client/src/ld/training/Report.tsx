import React from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { ErrorLine, FolderTabs, Page } from "../ui";
import CallsReport from "./CallsReport";
import ExercisesReport from "./ExercisesReport";
import { Bar, fmtDay } from "./shared";

/**
 * The course report, for the trainer and admins: what each learner went
 * through, time in the course, video watched and quick check scores. Nothing
 * here needs a sign-off; it fills in as people take the course.
 */

function span(sec: number) {
  if (sec < 60) return sec ? "Under 1 min" : "None";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h} hr ${m} min` : `${m} min`;
}

export default function Report({ params }: { params: { id: string } }) {
  const courseId = Number(params.id);
  const { currentOrgId } = useTenant();
  const q = trpc.training.report.useQuery({ organizationId: currentOrgId, courseId }, { enabled: currentOrgId > 0 && courseId > 0, refetchInterval: 60_000 });
  const [open, setOpen] = React.useState<number | null>(null);
  const [tab, setTab] = React.useState<"lessons" | "exercises" | "calls">("lessons");
  const d = q.data;
  const people = d?.learners ?? [];
  const avg = (f: (p: (typeof people)[number]) => number | null) => {
    const v = people.map(f).filter((x): x is number => x !== null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const score = avg((p) => p.score);
  return (
    <Page rail="training" maxWidth={1180}>
      <div><Link href="/training">Training</Link>{d ? ` / ${d.course.title}` : ""}</div>
      <h1 className="ld-h1">Course Report</h1>
      <ErrorLine error={q.error} />
      {q.isLoading && <div className="ld-empty">Loading...</div>}
      {d && (
        <FolderTabs tabs={[{ key: "lessons", label: "Lessons and Quizzes" }, { key: "exercises", label: "Exercises" }, { key: "calls", label: "Practice Calls" }]} value={tab} onChange={setTab}>
        {tab === "exercises" ? <ExercisesReport orgId={currentOrgId} courseId={courseId} /> : tab === "calls" ? <CallsReport orgId={currentOrgId} courseId={courseId} /> : (
        <div className="pc-report">
          <div className="tr-rsum">
            {([["Learners", String(people.length)], ["Average Complete", `${avg((p) => p.percent) ?? 0}%`], ["Average Quiz Score", score === null ? "None Yet" : `${score}%`], ["Total Time", span(people.reduce((n, p) => n + p.seconds, 0))]] as const).map(([label, n]) => (
              <div key={label} className="ld-card tr-rsum-c"><b>{label}</b><span className="ld-num">{n}</span></div>
            ))}
          </div>
          <section className="ld-card">
            <div className="tr-rrow tr-rhead"><span>Learner</span><span>Complete</span><span>Time in Course</span><span>Video Watched</span><span>Quiz Score</span><span /></div>
            {people.length === 0 && <div className="ld-empty">Nobody is in this course yet. Add people from Edit on the course.</div>}
            {people.map((p) => (
              <React.Fragment key={p.userId}>
                <div className="tr-rrow">
                  <b className="gp-ell">{p.name}</b>
                  <span className="tr-rbar"><Bar percent={p.percent} /><span>{`${p.done} of ${p.total}`}</span></span>
                  <span>{span(p.seconds)}</span>
                  <span>{span(p.watchSeconds)}</span>
                  <span>{p.score === null ? "None Yet" : `${p.score}% (${p.quizzesTried} of ${d.course.quizzes})`}</span>
                  <button type="button" className="ld-btn sm" style={{ width: 110 }} aria-expanded={open === p.userId} onClick={() => setOpen(open === p.userId ? null : p.userId)}>{open === p.userId ? "Hide" : "Details"}</button>
                </div>
                {open === p.userId && (
                  <div className="tr-rdet">
                    <div className="tr-rmod tr-rhead"><span>Module</span><span>Finished</span><span>Time</span><span>Video</span><span>Quick Check</span></div>
                    {p.modules.map((m) => (
                      <React.Fragment key={m.id}>
                        <div className="tr-rmod">
                          <span>{`${m.number}. ${m.title}`}</span>
                          <span>{m.complete && m.finishedAt ? fmtDay(m.finishedAt) : m.seconds ? "In Progress" : "Not Started"}</span>
                          <span>{span(m.seconds)}</span>
                          <span>{span(m.watchSeconds)}</span>
                          <span>{!m.hasQuiz ? "No Quiz" : m.quizTries === 0 ? "Not Tried" : `${m.quizFirstRight ? "Right First Try" : m.quizPassed ? "Right" : "Not Right Yet"}, ${m.quizTries} ${m.quizTries === 1 ? "try" : "tries"}`}</span>
                        </div>
                        {m.practiceText && <div className="tr-rans"><b>Practice Answer</b><span>{m.practiceText}</span></div>}
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </React.Fragment>
            ))}
          </section>
        </div>
        )}
        </FolderTabs>
      )}
    </Page>
  );
}
