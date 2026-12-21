import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import { Checks, clock } from "./Exercise";

/** The Exercises tab of the course report: each learner's best try on each lesson's exercise, with the checks dropping down in place. */
export default function ExercisesReport({ orgId, courseId }: { orgId: number; courseId: number }) {
  const utils = trpc.useUtils();
  const q = trpc.training.exerciseReport.useQuery({ organizationId: orgId, courseId }, { enabled: orgId > 0 && courseId > 0, refetchInterval: 60_000 });
  const add = trpc.training.addExercises.useMutation({ onSuccess: () => { utils.training.exerciseReport.invalidate(); utils.training.lesson.invalidate(); } });
  const [open, setOpen] = React.useState<string | null>(null);
  const d = q.data;
  if (!d) return <div className="tr-pad">{q.error ? <ErrorLine error={q.error} /> : "Loading..."}</div>;
  return (
    <div className="pc-report">
      {d.without > 0 && (
        <div className="ex-add">
          <span>{`${d.without} of ${d.lessons} ${d.lessons === 1 ? "lesson has" : "lessons have"} no exercise yet.`}</span>
          <button type="button" className="ld-btn p sm" style={{ width: 132 }} disabled={add.isPending} onClick={() => add.mutate({ organizationId: orgId, courseId })}>{add.isPending ? "Writing..." : "Add Exercises"}</button>
        </div>
      )}
      <ErrorLine error={add.error} />
      {add.data && <div className="ld-strong" role="status">{`Added ${add.data.added}.${add.data.skipped.length ? ` Could not write one for: ${add.data.skipped.join(", ")}.` : ""}`}</div>}
      {d.exercises === 0 ? (
        <div className="ld-empty">No exercises in this course yet.</div>
      ) : (
        <>
          <div className="tr-rsum">
            {([["Exercises", String(d.exercises)], ["Passed", `${d.passed} of ${d.total}`], ["Average Best Score", d.average === null ? "None Yet" : `${d.average}%`], ["Need Another Try", String(d.again)]] as const).map(([label, n]) => (
              <div key={label} className="ld-card tr-rsum-c"><b>{label}</b><span className="ld-num">{n}</span></div>
            ))}
          </div>
          <section className="ld-card">
            <div className="ex-rrow tr-rhead"><span>Learner</span><span>Lesson</span><span>Best Score</span><span>Tries</span><span>Time</span><span /></div>
            {d.rows.length === 0 && <div className="ld-empty">Nobody is in this course yet. Add people from Edit on the course.</div>}
            {d.rows.map((r) => {
              const k = `${r.userId}:${r.moduleId}`;
              return (
                <React.Fragment key={k}>
                  <div className="ex-rrow">
                    <b className="gp-ell">{r.name}</b>
                    <span className="gp-ell">{r.lesson}</span>
                    {r.score === null ? <span>Not Tried</span> : <b className={r.passed ? "tr-right" : "tr-wrong"}>{`${r.score}% · ${r.passed ? "Passed" : "Not Passed"}`}</b>}
                    <span>{r.attempts}</span>
                    <span>{r.score === null ? "" : clock(r.seconds)}</span>
                    {r.score === null ? <span /> : <button type="button" className="ld-btn sm" style={{ width: 110 }} aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>{open === k ? "Hide" : "Open"}</button>}
                  </div>
                  {open === k && <div className="tr-rdet"><Checks results={r.results} /></div>}
                </React.Fragment>
              );
            })}
          </section>
        </>
      )}
    </div>
  );
}
