import React from "react";
import { Link, useRoute } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { ErrorLine, Page, PersonAvatar, UnderlineTabs } from "../ui";
import { Done, fmtDay } from "./shared";

type StageKey = "none" | "shown" | "help" | "alone";
const NEXT: Record<StageKey, { to: StageKey; label: string } | null> = { none: { to: "shown", label: "Mark Shown" }, shown: { to: "help", label: "Mark With Help" }, help: { to: "alone", label: "Sign Off" }, alone: null };
const BACK: Record<StageKey, StageKey | null> = { none: null, shown: "none", help: "shown", alone: "help" };

/** The skill path: every skill in a course and how far each person is, in three stages the trainer signs off. */
export default function Path() {
  const [, params] = useRoute("/training/path/:id");
  const courseId = Number(params?.id || 0);
  const { currentOrgId } = useTenant();
  const utils = trpc.useUtils();
  const q = trpc.training.path.useQuery({ organizationId: currentOrgId, courseId }, { enabled: currentOrgId > 0 && courseId > 0 });
  const sign = trpc.training.signOff.useMutation({ onSuccess: () => { utils.training.path.invalidate(); utils.training.home.invalidate(); } });
  const [who, setWho] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState<number | null>(null);
  const d = q.data;
  const person = d?.people.find((p) => p.userId === who) ?? d?.people[0] ?? null;
  const label = (k: string) => d?.stages.find((s) => s.key === k)?.label ?? k;
  return (
    <Page rail="training">
      <div>
        <div className="ld-small">
          <Link href="/training">My Learning</Link> / {d?.canSign ? "Team Progress" : "My Progress"}
        </div>
        <h1 className="ld-h1">Skill Path</h1>
        <div>{d?.course.title}</div>
      </div>
      <ErrorLine error={q.error || sign.error} />
      {d && d.people.length === 0 && <div className="ld-card ld-empty">Nobody is in this course yet. Add people from Edit on the course.</div>}
      {d && d.people.length > 1 && <UnderlineTabs tabs={d.people.map((p) => ({ key: String(p.userId), label: p.waiting ? `${p.name} (${p.waiting})` : p.name }))} value={String(person?.userId ?? "")} onChange={(k) => { setWho(Number(k)); setOpen(null); }} />}
      {d && person && (
        <>
          <div className="tr-nums">
            <div className="ld-card tr-pad" style={{ flex: "1 1 200px", display: "flex", alignItems: "center", gap: 12 }}>
              <PersonAvatar name={person.name} src={person.avatarUrl} size={44} />
              <div className="ld-strong">{person.name}</div>
            </div>
            <div className="ld-card tr-pad" style={{ flex: "1 1 160px" }}>
              <div className="ld-strong">Skills Signed Off</div>
              <div className="ld-num">
                {person.signed} of {person.total}
              </div>
            </div>
            <div className="ld-card tr-pad" style={{ flex: "1 1 160px" }}>
              <div className="ld-strong">Lessons Complete</div>
              <div className="ld-num">
                {person.done} of {person.total}
              </div>
            </div>
            <div className="ld-card tr-pad" style={{ flex: "1 1 160px" }}>
              <div className="ld-strong">Ready for Sign-Off</div>
              <div className="ld-num">{person.waiting}</div>
            </div>
          </div>
          <section className="ld-card" style={{ overflow: "hidden" }}>
            <div className="tr-prow tr-phead">
              <span>Skill</span>
              <span>Lesson</span>
              <span>Stage</span>
              <span>Signed</span>
              <span />
            </div>
            {d.skills.map((s) => {
              const m = person.modules.find((x) => x.id === s.id);
              const stage = (m?.stage ?? "none") as StageKey;
              const next = NEXT[stage];
              const back = BACK[stage];
              const isOpen = open === s.id;
              return (
                <React.Fragment key={s.id}>
                  <div className="tr-prow">
                    <span className="ld-strong">
                      {s.number}. {s.title}
                    </span>
                    <span className="ld-row">
                      <Done on={!!m?.complete} />
                      {m?.complete ? "Complete" : "Not yet"}
                    </span>
                    <span>
                      <span className={`tr-stage ${stage}`}>{label(stage)}</span>
                    </span>
                    <span className="ld-small">{m?.signedAt ? `${m.signedBy}, ${fmtDay(m.signedAt)}` : ""}</span>
                    <span className="ld-row" style={{ justifyContent: "flex-end" }}>
                      {(m?.practiceText || (d.canSign && back)) && (
                        <button type="button" className="ld-btn sm" style={{ width: 132 }} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
                          {isOpen ? "Close" : "Details"}
                        </button>
                      )}
                      {d.canSign && next && (
                        <button type="button" className="ld-btn p sm" style={{ width: 132 }} disabled={sign.isPending} onClick={() => sign.mutate({ organizationId: currentOrgId, moduleId: s.id, userId: person.userId, stage: next.to })}>
                          {next.label}
                        </button>
                      )}
                    </span>
                  </div>
                  {isOpen && (
                    <div className="tr-pdetail">
                      <div>
                        <div className="ld-strong">Practice Answer</div>
                        <div className="tr-answer" style={{ marginTop: 6 }}>{m?.practiceText || "Nothing submitted yet."}</div>
                      </div>
                      {d.canSign && back && (
                        <button type="button" className="ld-btn sm" style={{ width: 132 }} disabled={sign.isPending} onClick={() => sign.mutate({ organizationId: currentOrgId, moduleId: s.id, userId: person.userId, stage: back })}>
                          Move Back
                        </button>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </section>
        </>
      )}
    </Page>
  );
}
