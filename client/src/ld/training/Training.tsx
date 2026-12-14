import React from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { ErrorLine, Page } from "../ui";
import { Bar, COLORS, Done, Ring } from "./shared";

/**
 * My Learning: the course I am in the middle of on top, my courses as
 * cards, and the modules of the course I picked underneath.
 */
export default function Training() {
  const { currentOrgId } = useTenant();
  const [, go] = useLocation();
  const utils = trpc.useUtils();
  const q = trpc.training.home.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 });
  const starter = trpc.training.addStarter.useMutation({ onSuccess: (r) => { utils.training.home.invalidate(); go(`/training/edit/${r.id}`); } });
  const [imported, setImported] = React.useState("");
  const importer = trpc.training.importFile.useMutation({
    onSuccess: (r) => {
      utils.training.home.invalidate();
      setImported(`Added ${r.courses} ${r.courses === 1 ? "course" : "courses"} and ${r.sops} ${r.sops === 1 ? "SOP" : "SOPs"}. The SOPs are drafts in the Handbook.`);
    },
  });
  const join = trpc.training.enrollSelf.useMutation({ onSuccess: () => utils.training.home.invalidate() });
  const create = trpc.training.saveCourse.useMutation({ onSuccess: (r) => go(`/training/edit/${r.id}`) });
  const [enrolling, setEnrolling] = React.useState<{ courseId: number; ids: number[] } | null>(null);
  const saveLearners = trpc.training.setLearners.useMutation({ onSuccess: () => { setEnrolling(null); utils.training.home.invalidate(); } });
  const [picked, setPicked] = React.useState<number | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const d = q.data;
  const courses = d?.courses ?? [];
  const mine = courses.filter((c) => c.enrolled);
  const current = mine.find((c) => c.nextModuleId) ?? mine[0] ?? null;
  const shown = courses.find((c) => c.id === picked) ?? current ?? courses[0] ?? null;
  return (
    <Page rail="training">
      {current ? (
        <section className="tr-hero">
          <div style={{ flex: "1 1 320px", minWidth: 0 }}>
            <div className="ld-strong">{d?.firstName ? `Welcome Back, ${d.firstName}` : "Welcome Back"}</div>
            <h1 className="tr-hero-h">{current.nextModuleId ? "Pick Up Where You Left Off" : "Course Complete"}</h1>
            <div>{current.nextModuleId ? `${current.title}, Module ${current.nextNumber}: ${current.nextTitle}` : current.title}</div>
            {current.nextModuleId && (
              <Link href={`/training/lesson/${current.nextModuleId}`} className="tr-hero-btn">
                Resume Lesson
              </Link>
            )}
          </div>
          <div className="tr-hero-r">
            <Ring percent={current.percent} />
            <div>
              <div className="ld-hl" style={{ fontSize: 24, lineHeight: 1.1 }}>
                {current.done} of {current.total} Modules
              </div>
            </div>
          </div>
        </section>
      ) : (
        <div className="ld-between">
          <h1 className="ld-h1">Training</h1>
        </div>
      )}
      <ErrorLine error={q.error || starter.error || create.error} />
      <div className="ld-between" style={{ flexWrap: "wrap" }}>
        <h2 className="tr-h2">{d?.canManage ? "Courses" : "My Courses"}</h2>
        {d?.canManage && !adding && (
          <span className="ld-row">
            <label className="ld-btn" style={{ cursor: "pointer" }}>
              Import
              <input
                type="file"
                accept="application/json,.json"
                style={{ display: "none" }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setImported("");
                  try {
                    const data = JSON.parse(await f.text());
                    importer.mutate({ organizationId: currentOrgId, courses: data.courses ?? [], sops: data.sops ?? [] });
                  } catch {
                    setImported("That file could not be read. It needs to be a course file made for LeadDash Employees.");
                  }
                }}
              />
            </label>
            <button type="button" className="ld-btn p" onClick={() => setAdding(true)}>
              New Course
            </button>
          </span>
        )}
      </div>
      {imported && <div className="ld-card tr-pad" role="status">{imported}</div>}
      <ErrorLine error={importer.error} />
      {adding && (
        <form className="ld-card editing tr-pad ld-row" style={{ flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); if (title.trim()) create.mutate({ organizationId: currentOrgId, title: title.trim(), blurb: "", word: "", color: COLORS[courses.length % COLORS.length], trainerUserId: null }); }}>
          <label className="ld-field" style={{ flex: "1 1 260px" }}>
            <span className="ld-strong ld-small">Course Name</span>
            <input className="ld-in lg" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={120} />
          </label>
          <button type="submit" className="ld-btn p sm" disabled={create.isPending || !title.trim()} style={{ alignSelf: "flex-end" }}>
            Create
          </button>
          <button type="button" className="ld-btn sm" onClick={() => setAdding(false)} style={{ alignSelf: "flex-end" }}>
            Cancel
          </button>
        </form>
      )}
      {q.isSuccess && courses.length === 0 && (
        <div className="ld-card tr-pad" style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
          <div style={{ flex: "1 1 300px" }}>
            <div className="ld-strong">{d?.canManage ? "No courses yet" : "You are not in a course yet"}</div>
            <div>{d?.canManage ? "Start from the Front Desk and Billing course, then make it yours." : "Your manager adds you to a course."}</div>
          </div>
          {d?.canManage && (
            <button type="button" className="ld-btn p" style={{ width: "auto", padding: "0 16px" }} disabled={starter.isPending} onClick={() => starter.mutate({ organizationId: currentOrgId })}>
              Add Front Desk and Billing
            </button>
          )}
        </div>
      )}
      <div className="tr-cards">
        {courses.map((c) => (
          <section key={c.id} className={`tr-card ${shown?.id === c.id ? "on" : ""}`}>
            <button type="button" className="tr-card-top" style={{ background: c.color }} onClick={() => setPicked(c.id)} aria-label={`Show ${c.title}`}>
              <span>{c.word}</span>
            </button>
            <div className="tr-card-b">
              <h3 className="tr-h3">{c.title}</h3>
              <div className="ld-small">
                {c.total} {c.total === 1 ? "module" : "modules"}
                {c.trainerName ? `. Trainer: ${c.trainerName}` : ""}
              </div>
              <Bar percent={c.percent} />
              <div className="ld-between">
                <span className="ld-strong">{c.enrolled ? `${c.percent}% Complete` : `${c.learners} ${c.learners === 1 ? "learner" : "learners"}`}</span>
                {c.enrolled && c.modules.length > 0 ? (
                  <Link href={`/training/lesson/${c.nextModuleId ?? c.modules[0].id}`} className={`ld-btn sm ${c.done > 0 && c.nextModuleId ? "p" : ""}`}>
                    {c.done === 0 ? "Start" : c.nextModuleId ? "Resume" : "Review"}
                  </Link>
                ) : null}
              </div>
              {(c.canSign || d?.canManage) && (
                <div className="ld-row" style={{ flexWrap: "wrap" }}>
                  {d?.canManage && c.modules.length > 0 && (
                    <Link href={`/training/lesson/${c.modules[0].id}`} className="ld-btn sm p">
                      Preview
                    </Link>
                  )}
                  {d?.canManage && (
                    <Link href={`/training/edit/${c.id}`} className="ld-btn sm">
                      Edit
                    </Link>
                  )}
                  {d?.canManage && enrolling?.courseId !== c.id && (
                    <button type="button" className="ld-btn sm" onClick={() => { saveLearners.reset(); setEnrolling({ courseId: c.id, ids: d.learnerIds[c.id] ?? [] }); }}>
                      Enroll
                    </button>
                  )}
                  {c.canSign && (
                    <Link href={`/training/report/${c.id}`} className="ld-btn sm">
                      Report
                    </Link>
                  )}
                </div>
              )}
              {d?.canManage && enrolling?.courseId === c.id && (
                <div className="tr-enroll">
                  <div className="ld-strong">Who Takes This Course</div>
                  {d.people.map((p) => (
                    <label key={p.userId} className="tr-enroll-row">
                      <input
                        type="checkbox"
                        checked={enrolling.ids.includes(p.userId)}
                        onChange={(e) => setEnrolling({ courseId: c.id, ids: e.target.checked ? [...enrolling.ids, p.userId] : enrolling.ids.filter((x) => x !== p.userId) })}
                      />
                      <span>{p.name}</span>
                    </label>
                  ))}
                  <ErrorLine error={saveLearners.error} />
                  <div className="ld-row">
                    <button type="button" className="ld-btn sm" onClick={() => setEnrolling(null)}>Cancel</button>
                    <button type="button" className="ld-btn p sm" disabled={saveLearners.isPending} onClick={() => saveLearners.mutate({ organizationId: currentOrgId, courseId: c.id, userIds: enrolling.ids })}>Save</button>
                  </div>
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
      {(d?.catalog.length ?? 0) > 0 && (
        <>
          <h2 className="tr-h2">Open Courses</h2>
          <div className="tr-cards">
            {d!.catalog.map((c) => (
              <section key={c.id} className="tr-card">
                <div className="tr-card-top" style={{ background: c.color }}>
                  <span>{c.word}</span>
                </div>
                <div className="tr-card-b">
                  <h3 className="tr-h3">{c.title}</h3>
                  <div>{`${c.modules} ${c.modules === 1 ? "module" : "modules"}`}</div>
                  <button type="button" className="ld-btn p sm" style={{ alignSelf: "flex-start" }} disabled={join.isPending} onClick={() => join.mutate({ organizationId: currentOrgId, courseId: c.id })}>Enroll</button>
                </div>
              </section>
            ))}
          </div>
          <ErrorLine error={join.error} />
        </>
      )}
      {shown && (d?.docs[shown.id]?.length ?? 0) > 0 && (
        <section className="ld-card">
          <div className="tr-pad"><h2 className="tr-h2">Documents</h2></div>
          {d!.docs[shown.id].map((x) => (
            <Link key={x.id} href={`/handbook/sop/${x.id}`} className="tr-mod">
              <span className="ld-strong" style={{ flex: 1, minWidth: 0 }}>{x.title}</span>
              <span>SOP</span>
            </Link>
          ))}
        </section>
      )}
      {shown && (
        <section className="ld-card">
          <div className="tr-pad ld-between" style={{ flexWrap: "wrap" }}>
            <div>
              <h2 className="tr-h2">{shown.title}</h2>
              <div>Course Content</div>
            </div>
          </div>
          {shown.modules.length === 0 && <div className="ld-empty">No modules yet.</div>}
          {shown.modules.map((m, i) => (
            <Link key={m.id} href={`/training/lesson/${m.id}`} className="tr-mod">
              <span className="tr-num" style={{ background: COLORS[i % COLORS.length] }}>
                {m.number}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="ld-strong" style={{ display: "block" }}>
                  {m.title}
                </span>
                <span className="ld-small">
                  {[m.hasVideo ? "Video" : "", "steps", m.hasQuiz ? "quiz" : "", "practice"].filter(Boolean).join(", ").replace(/^./, (x) => x.toUpperCase())}. {m.complete ? "Completed" : m.lessonDone ? "In progress" : shown.nextModuleId === m.id ? "Up next" : "Not started"}
                </span>
              </span>
              <Done on={m.complete} />
            </Link>
          ))}
        </section>
      )}
    </Page>
  );
}
