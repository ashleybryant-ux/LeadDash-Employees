import React from "react";
import { Link, useLocation, useRoute } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { ErrorLine, Page } from "../ui";
import { uploadFile } from "../meta";
import { COLORS } from "./shared";

type Mod = { id: number; number: number; title: string; summary: string; videoUrl: string; steps: string[]; quiz: { question: string; options: string[]; answer: number; right: string; wrong: string } | null; practice: string; call: Call | null };
type Call = { prospect: string; situation: string; goal: string; skills: string[]; minutes: 5 | 10 | 15 | 20; passing: number; voice: "woman" | "man" };
const blank: Omit<Mod, "id" | "number"> = { title: "", summary: "", videoUrl: "", steps: [], quiz: null, practice: "", call: null };

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="tr-kv">
    <span className="ld-strong">{k}</span>
    <span>{children}</span>
  </div>
);
const F = ({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) => (
  <label className="ld-field" style={{ flex: wide ? "1 1 100%" : "1 1 240px" }}>
    <span className="ld-strong ld-small">{label}</span>
    {children}
  </label>
);

/** The form for one module: the lesson, its quick check and its practice task. */
function ModuleForm({ orgId, start, busy, onSave, onCancel }: { orgId: number; start: Omit<Mod, "id" | "number">; busy: boolean; onSave: (m: Omit<Mod, "id" | "number">) => void; onCancel: () => void }) {
  const [title, setTitle] = React.useState(start.title);
  const [summary, setSummary] = React.useState(start.summary);
  const [videoUrl, setVideoUrl] = React.useState(start.videoUrl);
  const [pct, setPct] = React.useState<number | null>(null);
  const [upErr, setUpErr] = React.useState("");
  const pick = React.useRef<HTMLInputElement>(null);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setUpErr("");
    setPct(0);
    try {
      const r = await uploadFile("training_video", f, { organizationId: orgId }, (p) => setPct(p));
      setVideoUrl(r.url);
    } catch (e) {
      setUpErr(e instanceof Error ? e.message : "Upload failed.");
    }
    setPct(null);
    if (pick.current) pick.current.value = "";
  };
  const [steps, setSteps] = React.useState(start.steps.join("\n"));
  const [question, setQuestion] = React.useState(start.quiz?.question ?? "");
  const [options, setOptions] = React.useState((start.quiz?.options ?? []).join("\n"));
  const [answer, setAnswer] = React.useState(start.quiz?.answer ?? 0);
  const [right, setRight] = React.useState(start.quiz?.right ?? "");
  const [wrong, setWrong] = React.useState(start.quiz?.wrong ?? "");
  const [practice, setPractice] = React.useState(start.practice);
  const [hasCall, setHasCall] = React.useState(!!start.call);
  const [prospect, setProspect] = React.useState(start.call?.prospect ?? "");
  const [situation, setSituation] = React.useState(start.call?.situation ?? "");
  const [goal, setGoal] = React.useState(start.call?.goal ?? "");
  const [skills, setSkills] = React.useState((start.call?.skills ?? ["Opening", "Discovery Questions", "Handling the Objection", "Asking for the Next Step"]).join("\n"));
  const [minutes, setMinutes] = React.useState<Call["minutes"]>(start.call?.minutes ?? 10);
  const [passing, setPassing] = React.useState(String(start.call?.passing ?? 75));
  const [voice, setVoice] = React.useState<Call["voice"]>(start.call?.voice ?? "woman");
  const skillList = skills.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 8);
  const pass = Math.round(Number(passing));
  const callOk = !hasCall || (!!prospect.trim() && !!goal.trim() && skillList.length > 0 && pass >= 1 && pass <= 100);
  const opts = options.split("\n").map((s) => s.trim()).filter(Boolean);
  const quizOk = !question.trim() || opts.length >= 2;
  return (
    <form className="tr-form" onSubmit={(e) => { e.preventDefault(); if (!title.trim() || !quizOk || !callOk) return; onSave({ call: hasCall ? { prospect: prospect.trim(), situation: situation.trim(), goal: goal.trim(), skills: skillList, minutes, passing: pass, voice } : null, title: title.trim(), summary: summary.trim(), videoUrl: videoUrl.trim(), steps: steps.split("\n").map((s) => s.trim()).filter(Boolean), quiz: question.trim() ? { question: question.trim(), options: opts, answer: Math.min(answer, opts.length - 1), right: right.trim(), wrong: wrong.trim() } : null, practice: practice.trim() }); }}>
      <F label="Title"><input className="ld-in lg" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} autoFocus /></F>
      <F label="Line on the Video Card"><input className="ld-in lg" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={200} /></F>
      <div className="ld-field" style={{ flex: "1 1 100%" }}>
        <span className="ld-strong ld-small">Video</span>
        <div className="tr-video-row">
          <input className="ld-in lg" aria-label="Video link" value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="Upload a video, or paste a link" maxLength={500} />
          <input ref={pick} type="file" accept="video/mp4,video/webm,.mp4,.m4v,.webm" hidden onChange={(e) => upload(e.target.files?.[0])} />
          <button type="button" className="ld-btn sm" disabled={pct !== null} onClick={() => pick.current?.click()}>{pct !== null ? `Uploading ${pct}%` : videoUrl ? "Replace Video" : "Upload Video"}</button>
          {videoUrl && pct === null && <button type="button" className="ld-btn sm" onClick={() => setVideoUrl("")}>Remove</button>}
        </div>
        {upErr && <span className="ld-small" style={{ color: "var(--ld-red, #c8102e)" }}>{upErr}</span>}
        {videoUrl && pct === null && <video className="tr-video sm" src={videoUrl} controls preload="metadata" />}
      </div>
      <F label="Steps, One per Line" wide><textarea className="ld-in" style={{ height: 120, padding: 9 }} value={steps} onChange={(e) => setSteps(e.target.value)} /></F>
      <F label="Quick Check Question" wide><input className="ld-in lg" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={400} /></F>
      {question.trim() && (
        <>
          <F label="Answers, One per Line"><textarea className="ld-in" style={{ height: 84, padding: 9 }} value={options} onChange={(e) => setOptions(e.target.value)} /></F>
          <F label="Right Answer">
            <select className="ld-in lg" value={answer} onChange={(e) => setAnswer(Number(e.target.value))}>
              {opts.map((o, i) => (
                <option key={i} value={i}>{o}</option>
              ))}
            </select>
          </F>
          <F label="Shown When Right"><input className="ld-in lg" value={right} onChange={(e) => setRight(e.target.value)} maxLength={300} /></F>
          <F label="Shown When Wrong"><input className="ld-in lg" value={wrong} onChange={(e) => setWrong(e.target.value)} maxLength={300} /></F>
        </>
      )}
      <F label="Practice Task" wide><textarea className="ld-in" style={{ height: 64, padding: 9 }} value={practice} onChange={(e) => setPractice(e.target.value)} maxLength={1000} /></F>
      <label className="ld-row" style={{ flex: "1 1 100%", gap: 10, cursor: "pointer" }}>
        <input type="checkbox" style={{ width: 18, height: 18 }} checked={hasCall} onChange={(e) => setHasCall(e.target.checked)} />
        <span className="ld-strong">This lesson has a spoken practice call</span>
      </label>
      {hasCall && (
        <>
          <F label="Prospect (Made Up, Never a Real Person)"><input className="ld-in lg" value={prospect} onChange={(e) => setProspect(e.target.value)} maxLength={200} placeholder="Solo therapist who uses SimplePractice" /></F>
          <F label="Learner's Goal"><input className="ld-in lg" value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={200} placeholder="Book the onboarding call" /></F>
          <F label="Situation and Concern" wide><textarea className="ld-in" style={{ height: 64, padding: 9 }} value={situation} onChange={(e) => setSituation(e.target.value)} maxLength={600} /></F>
          <F label="Scored On, One Skill per Line"><textarea className="ld-in" style={{ height: 96, padding: 9 }} value={skills} onChange={(e) => setSkills(e.target.value)} /></F>
          <div style={{ flex: "1 1 240px", display: "flex", flexWrap: "wrap", gap: 12, alignContent: "flex-start" }}>
            <F label="Time Limit">
              <select className="ld-in lg" value={minutes} onChange={(e) => setMinutes(Number(e.target.value) as Call["minutes"])}>
                {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{`${n} minutes`}</option>)}
              </select>
            </F>
            <F label="Passing Score"><input className="ld-in lg" inputMode="numeric" value={passing} onChange={(e) => setPassing(e.target.value.replace(/\D/g, "").slice(0, 3))} /></F>
            <F label="Prospect's Voice">
              <select className="ld-in lg" value={voice} onChange={(e) => setVoice(e.target.value as Call["voice"])}>
                <option value="woman">Woman</option>
                <option value="man">Man</option>
              </select>
            </F>
          </div>
        </>
      )}
      <div className="ld-row" style={{ flex: "1 1 100%" }}>
        <button type="submit" className="ld-btn p sm" disabled={busy || pct !== null || !title.trim() || !quizOk || !callOk}>Save</button>
        <button type="button" className="ld-btn sm" onClick={onCancel}>Cancel</button>
        {!quizOk && <span className="tr-wrong ld-strong">Add at least two answers.</span>}
      </div>
    </form>
  );
}

/** Building a course: its card, who takes it and who signs off, and its modules. */
export default function CourseEdit() {
  const [, params] = useRoute("/training/edit/:id");
  const courseId = Number(params?.id || 0);
  const { currentOrgId } = useTenant();
  const [, go] = useLocation();
  const utils = trpc.useUtils();
  const q = trpc.training.edit.useQuery({ organizationId: currentOrgId, courseId }, { enabled: currentOrgId > 0 && courseId > 0 });
  const refresh = () => { utils.training.edit.invalidate(); utils.training.home.invalidate(); };
  const saveCourse = trpc.training.saveCourse.useMutation({ onSuccess: () => { refresh(); setEditing(false); } });
  const archive = trpc.training.archiveCourse.useMutation({ onSuccess: () => { utils.training.home.invalidate(); go("/training"); } });
  const saveModule = trpc.training.saveModule.useMutation({ onSuccess: () => { refresh(); setModEdit(null); } });
  const removeModule = trpc.training.removeModule.useMutation({ onSuccess: refresh });
  const moveModule = trpc.training.moveModule.useMutation({ onSuccess: refresh });
  const enroll = trpc.training.enroll.useMutation({ onSuccess: refresh });
  const [access, setAccess] = React.useState<"open" | "assign" | null>(null);
  const [addDoc, setAddDoc] = React.useState("");
  const saveAccess = trpc.training.setAccess.useMutation({ onSuccess: () => { setAccess(null); refresh(); } });
  const saveDocs = trpc.training.setDocs.useMutation({ onSuccess: () => { setAddDoc(""); refresh(); } });
  const [editing, setEditing] = React.useState(false);
  const [open, setOpen] = React.useState<number | null>(null);
  const [modEdit, setModEdit] = React.useState<number | "new" | null>(null);
  const [form, setForm] = React.useState({ title: "", blurb: "", word: "", color: COLORS[0], trainerUserId: null as number | null });
  const d = q.data;
  const startEdit = () => { if (d) { setForm({ ...d.course }); setEditing(true); } };
  const trainer = d?.people.find((p) => p.userId === d.course.trainerUserId)?.name ?? "Nobody yet";
  return (
    <Page rail="training" maxWidth={1040}>
      <div>
        <div className="ld-small">
          <Link href="/training">Training</Link> / Edit Course
        </div>
        <h1 className="ld-h1">{d?.course.title ?? "Course"}</h1>
      </div>
      <ErrorLine error={q.error || saveCourse.error || archive.error || saveModule.error || removeModule.error || moveModule.error || enroll.error} />
      {d && (
        <>
          <section className={`ld-card tr-pad ${editing ? "editing" : ""}`}>
            <div className="ld-between">
              <h2 className="tr-h2">Course</h2>
              {!editing && <button type="button" className="ld-btn sm" onClick={startEdit}>Edit</button>}
            </div>
            {!editing ? (
              <>
                <Row k="Name">{d.course.title}</Row>
                <Row k="About">{d.course.blurb || "None"}</Row>
                <Row k="Word on the Card">{d.course.word || d.course.title}</Row>
                <Row k="Color"><span className="tr-sw" style={{ background: d.course.color }} role="img" aria-label="Card Color" /></Row>
                <Row k="Trainer">{trainer}</Row>
              </>
            ) : (
              <form className="tr-form" onSubmit={(e) => { e.preventDefault(); if (form.title.trim()) saveCourse.mutate({ organizationId: currentOrgId, id: courseId, ...form, title: form.title.trim() }); }}>
                <F label="Name"><input className="ld-in lg" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={120} autoFocus /></F>
                <F label="Word on the Card"><input className="ld-in lg" value={form.word} onChange={(e) => setForm({ ...form, word: e.target.value })} maxLength={24} /></F>
                <F label="About" wide><input className="ld-in lg" value={form.blurb} onChange={(e) => setForm({ ...form, blurb: e.target.value })} maxLength={240} /></F>
                <F label="Trainer, Who Signs Skills Off">
                  <select className="ld-in lg" value={form.trainerUserId ?? ""} onChange={(e) => setForm({ ...form, trainerUserId: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">Nobody yet</option>
                    {d.people.map((p) => (
                      <option key={p.userId} value={p.userId}>{p.name}</option>
                    ))}
                  </select>
                </F>
                <div className="ld-field" style={{ flex: "1 1 240px" }}>
                  <span className="ld-strong ld-small">Color</span>
                  <div className="ld-row" role="radiogroup" aria-label="Card Color">
                    {COLORS.map((c) => (
                      <button key={c} type="button" role="radio" aria-checked={form.color === c} aria-label={c} className={`tr-sw ${form.color === c ? "on" : ""}`} style={{ background: c }} onClick={() => setForm({ ...form, color: c })} />
                    ))}
                  </div>
                </div>
                <div className="ld-row" style={{ flex: "1 1 100%" }}>
                  <button type="submit" className="ld-btn p sm" disabled={saveCourse.isPending || !form.title.trim()}>Save</button>
                  <button type="button" className="ld-btn sm" onClick={() => setEditing(false)}>Cancel</button>
                  <button type="button" className="ld-btn sm danger" style={{ marginLeft: "auto", width: 132 }} disabled={archive.isPending} onClick={() => { if (window.confirm("Remove this course? People lose it from My Learning.")) archive.mutate({ organizationId: currentOrgId, id: courseId }); }}>Remove Course</button>
                </div>
              </form>
            )}
          </section>
          <section className="ld-card">
            <div className="tr-pad ld-between" style={{ flexWrap: "wrap" }}>
              <div>
                <h2 className="tr-h2">Enrollment</h2>
                {access === null && <div>{d.course.openEnroll ? "Anyone in the workspace can enroll" : "By assignment only"}</div>}
              </div>
              {access === null ? (
                <button type="button" className="ld-btn sm" style={{ width: 132 }} onClick={() => setAccess(d.course.openEnroll ? "open" : "assign")}>Edit</button>
              ) : (
                <span className="ld-row" style={{ flexWrap: "wrap" }}>
                  <select className="ld-in" aria-label="Enrollment" value={access} onChange={(e) => setAccess(e.target.value as "open" | "assign")}>
                    <option value="assign">By assignment only</option>
                    <option value="open">Anyone in the workspace can enroll</option>
                  </select>
                  <button type="button" className="ld-btn sm" onClick={() => setAccess(null)}>Cancel</button>
                  <button type="button" className="ld-btn p sm" disabled={saveAccess.isPending} onClick={() => saveAccess.mutate({ organizationId: currentOrgId, id: courseId, openEnroll: access === "open" })}>Save</button>
                </span>
              )}
            </div>
            <ErrorLine error={saveAccess.error || saveDocs.error} />
          </section>
          <section className="ld-card">
            <div className="tr-pad ld-between" style={{ flexWrap: "wrap" }}>
              <h2 className="tr-h2">Documents</h2>
              <span className="ld-row" style={{ flexWrap: "wrap" }}>
                <select className="ld-in" aria-label="SOP to add" value={addDoc} onChange={(e) => setAddDoc(e.target.value)}>
                  <option value="">Pick an SOP from the Handbook</option>
                  {d.sops.filter((x) => !d.course.sopIds.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                </select>
                <button type="button" className="ld-btn p sm" style={{ width: 132 }} disabled={!addDoc || saveDocs.isPending} onClick={() => saveDocs.mutate({ organizationId: currentOrgId, id: courseId, sopIds: [...d.course.sopIds, Number(addDoc)] })}>Add</button>
              </span>
            </div>
            {d.course.sopIds.length === 0 && <div className="ld-empty">No documents yet. SOPs added here show to learners in the course.</div>}
            {d.course.sopIds.map((id) => (
              <div key={id} className="tr-line">
                <span className="ld-strong" style={{ flex: 1, minWidth: 0 }}>{d.sops.find((x) => x.id === id)?.title ?? "Removed SOP"}</span>
                <button type="button" className="ld-btn sm" disabled={saveDocs.isPending} onClick={() => saveDocs.mutate({ organizationId: currentOrgId, id: courseId, sopIds: d.course.sopIds.filter((x) => x !== id) })}>Remove</button>
              </div>
            ))}
          </section>
          <section className="ld-card">
            <div className="tr-pad"><h2 className="tr-h2">Who Takes It</h2></div>
            {d.people.map((p) => (
              <div key={p.userId} className="tr-line">
                <span className="ld-strong" style={{ flex: 1, minWidth: 0 }}>{p.name}</span>
                <span>{p.enrolled ? "In the course" : ""}</span>
                <button type="button" className={`ld-btn sm ${p.enrolled ? "" : "p"}`} disabled={enroll.isPending} onClick={() => enroll.mutate({ organizationId: currentOrgId, courseId, userId: p.userId, on: !p.enrolled })}>
                  {p.enrolled ? "Remove" : "Add"}
                </button>
              </div>
            ))}
          </section>
          <section className="ld-card">
            <div className="tr-pad ld-between">
              <h2 className="tr-h2">Modules</h2>
              {modEdit !== "new" && <button type="button" className="ld-btn p sm" style={{ width: 132 }} onClick={() => { setModEdit("new"); setOpen(null); }}>Add Module</button>}
            </div>
            {d.modules.length === 0 && modEdit !== "new" && <div className="ld-empty">No modules yet.</div>}
            {d.modules.map((m, i) => (
              <React.Fragment key={m.id}>
                <div className="tr-line">
                  <span className="tr-num" style={{ background: COLORS[i % COLORS.length], width: 30, height: 30, fontSize: 16 }}>{m.number}</span>
                  <span className="ld-strong" style={{ flex: 1, minWidth: 0 }}>{m.title}</span>
                  <button type="button" className="ld-btn sm" disabled={i === 0 || moveModule.isPending} onClick={() => moveModule.mutate({ organizationId: currentOrgId, id: m.id, dir: -1 })}>Move Up</button>
                  <button type="button" className="ld-btn sm" disabled={i === d.modules.length - 1 || moveModule.isPending} onClick={() => moveModule.mutate({ organizationId: currentOrgId, id: m.id, dir: 1 })}>Move Down</button>
                  <button type="button" className="ld-btn sm" aria-expanded={open === m.id} onClick={() => { setOpen(open === m.id ? null : m.id); setModEdit(null); }}>{open === m.id ? "Close" : "Open"}</button>
                </div>
                {open === m.id && (
                  <div className="tr-pdetail" style={{ display: "block" }}>
                    {modEdit === m.id ? (
                      <ModuleForm orgId={currentOrgId} start={m as Omit<Mod, "id" | "number">} busy={saveModule.isPending} onCancel={() => setModEdit(null)} onSave={(v) => saveModule.mutate({ organizationId: currentOrgId, courseId, id: m.id, ...v })} />
                    ) : (
                      <>
                        <Row k="Video Card">{m.summary || "None"}</Row>
                        <Row k="Video">{m.videoUrl ? (m.videoUrl.startsWith("/files/") ? "Uploaded" : m.videoUrl) : "None yet"}</Row>
                        <Row k="Steps">{m.steps.length ? <ol style={{ margin: 0, paddingLeft: 20 }}>{m.steps.map((s, n) => <li key={n}>{s}</li>)}</ol> : "None"}</Row>
                        <Row k="Quick Check">{m.quiz ? `${m.quiz.question} Right answer: ${m.quiz.options[m.quiz.answer]}` : "None"}</Row>
                        <Row k="Practice">{m.practice || "None"}</Row>
                        <Row k="Practice Call">{m.call ? <>{`${m.call.prospect}. ${m.call.situation}`}<br />{`Goal: ${m.call.goal}`}<br />{`Scored on: ${m.call.skills.join(", ")}`}<br />{`${m.call.minutes} minutes. Passing score ${m.call.passing}. ${m.call.voice === "man" ? "Man's" : "Woman's"} voice.`}</> : "None"}</Row>
                        <div className="ld-row" style={{ marginTop: 10 }}>
                          <button type="button" className="ld-btn sm" onClick={() => setModEdit(m.id)}>Edit</button>
                          <button type="button" className="ld-btn sm danger" disabled={removeModule.isPending} onClick={() => { if (window.confirm("Remove this module and everyone's progress on it?")) removeModule.mutate({ organizationId: currentOrgId, id: m.id }); }}>Remove</button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </React.Fragment>
            ))}
            {modEdit === "new" && (
              <div className="tr-pdetail" style={{ display: "block" }}>
                <ModuleForm orgId={currentOrgId} start={blank} busy={saveModule.isPending} onCancel={() => setModEdit(null)} onSave={(v) => saveModule.mutate({ organizationId: currentOrgId, courseId, ...v })} />
              </div>
            )}
          </section>
        </>
      )}
    </Page>
  );
}
