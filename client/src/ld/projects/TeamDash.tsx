import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { Outputs } from "../types";

/**
 * Team Responsibilities, Dashboard tab (2026-12-21): what everyone has done
 * today, what is past due now, and how the days in a span went, for every
 * workspace the signed-in person runs. A person's row opens in place to show
 * each of their tasks today, and a LeadDash EHR task opens again to list what
 * is waiting under it (the claims, clients and sessions), each with a button
 * to the place in LeadDash EHR. Names follow the viewer's own choice.
 */
type Dash = Outputs["pj"]["teamDash"];
type Person = Dash["people"][number];
type Range = Dash["range"];

const RANGES: { v: Range; label: string; in: string }[] = [
  { v: "week", label: "This Week", in: "This Week" },
  { v: "today", label: "Today", in: "Today" },
  { v: "month", label: "This Month", in: "This Month" },
  { v: "90", label: "Last 90 Days", in: "Last 90 Days" },
];
const BAR_COLORS = ["#3ddc84", "#7cc4ff", "#ffb454", "#d7a6ff", "#ff9bb0", "#8ee6e0", "#e6d36a", "#b8c2cc"];
const AV_COLORS = ["#17634a", "#1f5fa8", "#a8591f", "#6b3fa0", "#a01f4f", "#1f8a8a", "#7a6a12", "#4a5560"];
const at = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");

function Chart({ d, people, color }: { d: Dash; people: Person[]; color: (key: string) => string }) {
  const max = Math.max(1, ...people.flatMap((p) => p.bars.map((b) => b.due)));
  return (
    <section className="rs-card rs-dchart" aria-label="Done Each Day">
      <h2 className="ld-hl">{d.range === "week" ? "Done Each Day" : "Done Each Week"}</h2>
      <div className="rs-scroll">
        <div className="rs-dgrid" style={{ gridTemplateColumns: `repeat(${d.columns.length}, minmax(${Math.max(90, people.length * 44)}px, 1fr))` }}>
          {d.columns.map((c, i) => (
            <div key={c.key} className="rs-dcol">
              <div className="rs-dbars">
                {people.map((p) => {
                  const b = p.bars[i];
                  if (c.future || !b.due) return <span key={p.key} className="none" title={`${p.name}: ${c.future ? "not yet" : "nothing due"}`}>{c.future ? "" : "0"}</span>;
                  return (
                    <span key={p.key} title={`${p.name}: ${b.done} of ${b.due}`} style={{ height: `${Math.max(16, Math.round((b.done / max) * 100))}%`, background: color(p.key) }}>
                      {b.done}
                    </span>
                  );
                })}
              </div>
              <div className="rs-dx">{c.label}{c.today ? " (today)" : ""}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="rs-dkey">
        {people.map((p) => <span key={p.key}><i style={{ background: color(p.key) }} />{p.name}</span>)}
      </div>
    </section>
  );
}

/** A person's tasks today. A LeadDash EHR task with items opens in place to list them. */
function Tasks({ p, onOpenResp }: { p: Person; onOpenResp?: (taskId: number) => void }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const hasEhr = p.tasks.some((t) => t.ehr);
  const items = trpc.pj.ehrItems.useQuery({ organizationId: p.orgId }, { enabled: hasEhr, refetchInterval: 60_000 });
  return (
    <>
      <table className="rs-t rs-dtasks">
        <thead><tr><th>Task</th><th>Due By</th><th>Started</th><th>Completed</th><th>Status</th><th>Details</th>{hasEhr && <th aria-label="Open" />}</tr></thead>
        <tbody>
          {p.tasks.map((t, n) => {
            const id = `${n}`;
            const on = open === id;
            const card = t.ehr ? items.data?.find((c) => c.key === t.ehr) : undefined;
            let group: string | null = null;
            return (
              <React.Fragment key={n}>
                <tr className={on ? "open" : ""}>
                  <td>{t.taskId && onOpenResp ? <button type="button" className="hs-link" onClick={() => onOpenResp(t.taskId!)}>{t.name}</button> : <b>{t.name}</b>}</td><td>{t.due}</td><td>{t.startedAt ? at(t.startedAt) : ""}</td><td>{t.completedAt ? at(t.completedAt) : ""}</td><td><span className={`rs-st ${t.state}`}>{t.text}</span></td><td>{t.detail}</td>
                  {hasEhr && <td className="rs-dact">{t.ehr && <button type="button" className="ld-btn" aria-expanded={on} onClick={() => setOpen(on ? null : id)}>{on ? "Close" : "Open"}</button>}</td>}
                </tr>
                {on && (
                  <tr className="rs-ditems">
                    <td colSpan={7}>
                      {!card && <span className="gp-eh-note">{items.isLoading ? "Loading" : "Nothing waiting."}</span>}
                      {card?.sched?.map((d) => (
                        <React.Fragment key={d.label}>
                          <span className="gp-eh-day">{d.label}</span>
                          <div className="gp-eh-sched">{d.rows.map((r, i) => <div key={i} className={r.gap ? "gap" : ""}><span>{r.time}</span><span>{r.text}</span></div>)}</div>
                        </React.Fragment>
                      ))}
                      {card?.note && <span className="gp-eh-note">{card.note}</span>}
                      {card && card.lines.length > 0 && (
                        <div className="gp-eh-rows">
                          {card.lines.map((l) => {
                            const head = l.group && l.group !== group ? l.group : null;
                            group = l.group;
                            return (
                              <React.Fragment key={l.id}>
                                {head && <span className="gp-eh-day">{head}</span>}
                                <div>
                                  <span><b>{l.title}</b><small>{l.sub}{l.alert && <>{l.sub ? " · " : ""}<i>{l.alert}</i></>}</small></span>
                                  <button type="button" className="ld-btn" onClick={() => window.open(l.url, "_blank", "noopener")}>{l.open}</button>
                                </div>
                              </React.Fragment>
                            );
                          })}
                        </div>
                      )}
                      {card && !card.lines.length && !card.sched && <span className="gp-eh-note">Nothing waiting.</span>}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
      <ErrorLine error={items.error} />
    </>
  );
}

export function TeamDash({ orgId, onOpenResp, onPerson }: { orgId: number; onOpenResp?: (taskId: number) => void; onPerson?: (userId: number) => void }) {
  const [range, setRange] = React.useState<Range>("week");
  const [who, setWho] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const q = trpc.pj.teamDash.useQuery({ range, organizationId: orgId }, { refetchInterval: 60_000, placeholderData: (prev) => prev });
  const d = q.data;
  if (!d)
    return (
      <>
        <ErrorLine error={q.error} />
        {q.isLoading && <p className="ld-muted">Loading</p>}
      </>
    );
  const people = d.people.filter((p) => !who || p.key === who);
  const color = (key: string) => BAR_COLORS[Math.max(0, d.people.findIndex((p) => p.key === key)) % BAR_COLORS.length];
  const sum = (f: (p: Person) => number) => people.reduce((n, p) => n + f(p), 0);
  const decided = sum((p) => p.decided);
  const pastDue = sum((p) => p.pastDue);
  const missed = sum((p) => p.missed);
  const span = RANGES.find((r) => r.v === d.range)!.in;
  const ranged = d.range !== "today";
  if (!d.people.length) return <div className="gp-hcard"><div className="gp-hempty">Nothing to show yet. Add a responsibility on the Responsibilities tab.</div></div>;
  return (
    <>
      <div className="rs-dfilters">
        <label htmlFor="rs-d-who">Person</label>
        <select id="rs-d-who" className="ld-in" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Everyone</option>
          {d.people.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select>
        <label htmlFor="rs-d-range">Dates</label>
        <select id="rs-d-range" className="ld-in" value={range} onChange={(e) => setRange(e.target.value as Range)}>
          {RANGES.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
        </select>
        <b>{ranged ? d.span : d.today}</b>
      </div>
      <div className={`rs-dcards ${ranged ? "" : "two"}`}>
        <div className="rs-dcard"><b>Done Today</b><span className="ld-num">{sum((p) => p.today.done)} of {sum((p) => p.today.total)}</span></div>
        <div className="rs-dcard"><b>Past Due Now</b><span className={`ld-num ${pastDue ? "bad" : ""}`}>{pastDue}</span></div>
        {ranged && <div className="rs-dcard"><b>Missed {span}</b><span className={`ld-num ${missed ? "bad" : ""}`}>{missed}</span></div>}
        {ranged && <div className="rs-dcard"><b>Done On Time {span}</b><span className="ld-num good">{decided ? `${Math.round((sum((p) => p.onTime) / decided) * 100)}%` : "None yet"}</span></div>}
      </div>
      {ranged && d.columns.length > 0 && <Chart d={d} people={people} color={color} />}
      <section className="rs-card" aria-label="People">
        <div className="rs-scroll">
          <table className="rs-t rs-dt">
            <thead>
              <tr><th>Person</th><th>Today</th><th>Past Due Now</th>{ranged && <th>Done {span}</th>}{ranged && <th>Missed {span}</th>}<th aria-label="Open" /></tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const on = open === p.key;
                const i = d.people.findIndex((x) => x.key === p.key);
                return (
                  <React.Fragment key={p.key}>
                    <tr className={on ? "open" : ""}>
                      <td>
                        <span className="ld-row">
                          <span className="rs-av" style={{ background: AV_COLORS[i % AV_COLORS.length] }}>{initials(p.name)}</span>
                          <span>{onPerson ? <button type="button" className="hs-link" onClick={() => onPerson(p.userId)}>{p.name}</button> : <b>{p.name}</b>}<br />{p.orgName}</span>
                        </span>
                      </td>
                      <td>{p.today.total ? <><span className="rs-dmini"><i style={{ width: `${Math.round((p.today.done / p.today.total) * 100)}%` }} /></span><b>{p.today.done} of {p.today.total}</b></> : "Nothing due"}</td>
                      <td>{p.pastDue ? <span className="rs-st late">{p.pastDue}</span> : "0"}</td>
                      {ranged && <td>{p.done} of {p.due}</td>}
                      {ranged && <td>{p.missed ? <span className="rs-st late">{p.missed}</span> : "0"}</td>}
                      <td className="rs-dact"><button type="button" className="ld-btn" aria-expanded={on} onClick={() => setOpen(on ? null : p.key)}>{on ? "Close" : "Open"}</button></td>
                    </tr>
                    {on && (
                      <tr className="rs-dexp">
                        <td colSpan={ranged ? 6 : 4}>
                          <Tasks p={p} onOpenResp={onOpenResp} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
