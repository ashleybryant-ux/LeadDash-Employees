import React from "react";
import { trpc } from "@/lib/trpc";
import { ErrorLine } from "../ui";
import type { Outputs } from "../types";

/**
 * LeadDash EHR Tasks on Team Responsibilities (2026-12-21): who works the
 * LeadDash EHR cards on My Day, whose calendar the calendar check looks at,
 * and the time each card is due. Read with one Edit; Save or Cancel.
 */
type Setup = Outputs["pj"]["ehrSetup"][number];

const TIMES = Array.from({ length: 35 }, (_, i) => {
  const m = 5 * 60 + i * 30;
  const h = Math.floor(m / 60);
  return { v: `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, label: `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
});

function One({ s }: { s: Setup }) {
  const utils = trpc.useUtils();
  const [edit, setEdit] = React.useState<{ userId: number | null; watchUserId: number | null; times: Record<string, string>; off: string[]; tell: "none" | "missed" } | null>(null);
  const save = trpc.pj.saveEhrSetup.useMutation({ onSuccess: async () => { await Promise.all([utils.pj.ehrSetup.invalidate(), utils.pj.home.invalidate(), utils.pj.teamDash.invalidate()]); setEdit(null); } });
  const start = () => setEdit({ userId: s.userId, watchUserId: s.watchUserId, times: { ...s.times }, off: s.timeRows.filter((r) => r.canTurnOff && !r.on).map((r) => r.key), tell: s.tell });
  return (
    <section className="rs-card" aria-label="LeadDash EHR Tasks">
      <div className="rs-person">
        <span className="rs-who"><b>LeadDash EHR Tasks</b><span>{s.orgName} · {s.userName ? `Assigned to ${s.userName}` : "Not assigned yet"}</span></span>
        {!edit && s.today && s.today.total > 0 && (
          <span className="rs-today">Today {s.today.done} of {s.today.total}<span className="rs-bar"><i style={{ width: `${Math.round((s.today.done / s.today.total) * 100)}%` }} /></span></span>
        )}
        {edit ? (
          <span className="ld-row">
            <button type="button" className="ld-btn" onClick={() => setEdit(null)}>Cancel</button>
            <button type="button" className="ld-btn p" disabled={save.isPending} onClick={() => save.mutate({ organizationId: s.orgId, ...edit })}>{save.isPending ? "Saving" : "Save"}</button>
          </span>
        ) : (
          <button type="button" className="ld-btn p" onClick={start}>Edit</button>
        )}
      </div>
      <div className="rs-eh">
        {!s.connected && <div className="rs-eh-off">LeadDash EHR is not connected to this workspace. Connect it on Integrations.</div>}
        <div className="rs-eh-who">
          <label htmlFor={`eh-u-${s.orgId}`}>Assigned To</label>
          {edit ? (
            <select id={`eh-u-${s.orgId}`} className="ld-in xs" value={edit.userId ?? ""} onChange={(e) => setEdit({ ...edit, userId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">No One</option>
              {s.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : (
            <b>{s.userName ?? "No One"}</b>
          )}
          <label htmlFor={`eh-w-${s.orgId}`}>Calendar To Check</label>
          {edit ? (
            <select id={`eh-w-${s.orgId}`} className="ld-in xs" value={edit.watchUserId ?? ""} onChange={(e) => setEdit({ ...edit, watchUserId: e.target.value ? Number(e.target.value) : null })}>
              {s.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : (
            <b>{s.watchName ?? "No One"}</b>
          )}
          <label htmlFor={`eh-t-${s.orgId}`}>Tell Me</label>
          {edit ? (
            <select id={`eh-t-${s.orgId}`} className="ld-in xs" value={edit.tell} onChange={(e) => setEdit({ ...edit, tell: e.target.value === "none" ? "none" : "missed" })}>
              <option value="missed">When a task is missed</option>
              <option value="none">No</option>
            </select>
          ) : (
            <b>{s.tell === "missed" ? "When a task is missed" : "No"}</b>
          )}
        </div>
        <div className="rs-scroll">
          <table className="rs-t rs-eh-t">
            <thead><tr><th>Task</th><th>Days</th><th>Due By</th><th>On My Day</th><th>Today</th></tr></thead>
            <tbody>
              {s.timeRows.map((r) => (
                <tr key={r.key}>
                  <td><b>{r.name}</b></td>
                  <td>{r.when}</td>
                  <td>
                    {edit ? (
                      <select className="ld-in xs" aria-label={`${r.name} Due By`} style={{ width: 120 }} value={edit.times[r.key] ?? r.time} onChange={(e) => setEdit({ ...edit, times: { ...edit.times, [r.key]: e.target.value } })}>
                        {!TIMES.some((t) => t.v === (edit.times[r.key] ?? r.time)) && <option value={edit.times[r.key] ?? r.time}>{r.text}</option>}
                        {TIMES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                      </select>
                    ) : (
                      r.text
                    )}
                  </td>
                  <td>
                    {edit && r.canTurnOff ? (
                      <select className="ld-in xs" aria-label={`${r.name} On My Day`} style={{ width: 90 }} value={edit.off.includes(r.key) ? "off" : "on"} onChange={(e) => setEdit({ ...edit, off: e.target.value === "off" ? [...edit.off, r.key] : edit.off.filter((k) => k !== r.key) })}>
                        <option value="on">On</option>
                        <option value="off">Off</option>
                      </select>
                    ) : (
                      (edit ? !edit.off.includes("calendar") : r.on) ? "On" : "Off"
                    )}
                  </td>
                  <td>{r.today ? <><span className={`rs-st ${r.today.state}`}>{r.today.text}</span>{r.today.state === "late" && r.today.detail ? <b>, {r.today.detail.charAt(0).toLowerCase() + r.today.detail.slice(1)}</b> : null}</> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ErrorLine error={save.error} />
    </section>
  );
}

export function EhrSetup({ orgId }: { orgId: number }) {
  const q = trpc.pj.ehrSetup.useQuery({ organizationId: orgId });
  if (!q.data?.length) return null;
  return <>{q.data.map((s) => <One key={s.orgId} s={s} />)}</>;
}
