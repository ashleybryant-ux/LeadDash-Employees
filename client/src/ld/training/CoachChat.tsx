import React from "react";
import { trpc } from "@/lib/trpc";
import { Avatar, ErrorLine } from "../ui";
import { Rich } from "../ChatPage";

/**
 * The coach on a lesson. The learner asks their question right here, beside the
 * lesson, and the answer comes back in the same place. It is the same chat as
 * the coach's own page, so nothing is lost; the learner just never has to leave.
 */
export default function CoachChat({ orgId, coach, lesson, course, onPractice }: { orgId: number; coach: { id: number; name: string; kind: string }; lesson: string; course: string; /** Starts the spoken, recorded practice on the lesson. */ onPractice: () => void }) {
  const utils = trpc.useUtils();
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState("");
  const [pending, setPending] = React.useState<string | null>(null);
  // Only what is said from this lesson shows here, so an old chat does not crowd the lesson.
  const [fromId, setFromId] = React.useState<number | null>(null);
  const [told, setTold] = React.useState(false);
  const list = trpc.chat.list.useQuery({ organizationId: orgId, employeeId: coach.id }, { enabled: open && orgId > 0, refetchInterval: pending ? 3000 : 20_000 });
  const send = trpc.chat.send.useMutation({ onSettled: () => { setPending(null); utils.chat.list.invalidate(); } });
  const box = React.useRef<HTMLDivElement>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => { setOpen(false); setFromId(null); setTold(false); setText(""); }, [lesson]);
  React.useEffect(() => {
    if (open && fromId === null && list.data) setFromId(list.data.length ? list.data[list.data.length - 1].id : 0);
  }, [open, list.data, fromId]);
  const shown = fromId === null ? [] : (list.data ?? []).filter((m) => m.id > fromId && m.role !== "handoff");
  React.useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [shown.length, pending]);
  const start = (starter: string) => { setOpen(true); setText(starter); window.setTimeout(() => field.current?.focus(), 50); };
  const go = () => {
    const say = text.trim();
    if (!say || send.isPending || fromId === null) return;
    setPending(say);
    setText("");
    // The first message says which lesson this is about, so the coach answers for this lesson.
    send.mutate({ organizationId: orgId, employeeId: coach.id, text: told ? say : `(I am on the lesson "${lesson}" in the course "${course}".) ${say}`, attachmentIds: [] });
    setTold(true);
  };
  const clean = (s: string) => s.replace(/^\(I am on the lesson "[^"]*" in the course "[^"]*"\.\)\s*/, "");
  return (
    <section className="tr-coach">
      <div className="ld-row" style={{ gap: 10 }}>
        <Avatar kind={coach.kind} name={coach.name} size={40} />
        <div>
          <h2 className="tr-h2" style={{ color: "#fff" }}>{coach.name}, Your Coach</h2>
          <div className="ld-small">Practice out loud, or ask a question</div>
        </div>
      </div>
      {!open ? (
        <>
          <button type="button" className="tr-coach-b p" onClick={onPractice}>Practice With Coach</button>
          <button type="button" className="tr-coach-b" onClick={() => start("")}>Ask a Question</button>
        </>
      ) : (
        <>
          <div className="tr-coach-msgs" ref={box} aria-live="polite">
            {shown.length === 0 && !pending && <div>{`Ask ${coach.name} about this lesson. The answer shows here.`}</div>}
            {shown.map((m) => (
              <div key={m.id} className={`tr-coach-m ${m.role === "user" ? "me" : ""}`}>
                <b>{m.role === "user" ? "You" : coach.name}</b>
                <div>{m.role === "user" ? clean(m.content) : <Rich text={m.content} />}</div>
              </div>
            ))}
            {pending && !shown.some((m) => m.role === "user" && clean(m.content) === pending) && <div className="tr-coach-m me"><b>You</b><div>{pending}</div></div>}
            {pending && <div className="tr-coach-m"><b>{coach.name}</b><div>Writing...</div></div>}
          </div>
          <ErrorLine error={send.error || list.error} />
          <form className="tr-coach-form" onSubmit={(e) => { e.preventDefault(); go(); }}>
            <textarea ref={field} className="ld-in" aria-label={`Message ${coach.name}`} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } }} maxLength={4000} placeholder="Type your question" />
            <div className="ld-row">
              <button type="submit" className="tr-coach-b p" style={{ flex: 1 }} disabled={!text.trim() || send.isPending || fromId === null}>Send</button>
              <button type="button" className="tr-coach-b" style={{ flex: 1 }} onClick={() => setOpen(false)}>Close</button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
