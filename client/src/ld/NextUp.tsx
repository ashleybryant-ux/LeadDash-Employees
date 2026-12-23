import React from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { useBuyHours } from "./HoursAsk";
import { ClientNamesSwitch } from "./ui";
import { Bell } from "./Bell";

/**
 * Next up: a slim bar across the top of every page with the next appointment
 * on the workspace's calendars and a live countdown ("in 24 min", then
 * "24 min left" while it runs). Join on Zoom or Meet when the event has a
 * link. The bell sits at its right end, so the bar shows on every page;
 * without a connected calendar it carries the bell alone.
 */

const SHORT: Record<string, string> = { zoom: "Zoom", meet: "Meet", teams: "Teams" };
const timeText = (at: Date | string, tz: string) => new Date(at).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
const ymdIn = (at: Date | string, tz: string) => {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at))) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
};
const dayText = (at: Date | string, tz: string) => new Date(at).toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });

export function NextUpBar() {
  const { currentOrgId, currentOrg } = useTenant();
  const q = trpc.calendar.nextUp.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0, refetchInterval: 60_000, staleTime: 30_000 });
  const role = (currentOrg as { role?: string } | null)?.role;
  // Practices that work with client information choose how client names show, from any page.
  const names = currentOrg?.orgType === "healthcare";
  const manager = role === "owner" || role === "admin";
  const hq = trpc.hours.get.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 && manager, refetchInterval: 120_000, staleTime: 60_000 });
  const buyer = useBuyHours();
  const start = trpc.calendar.start.useMutation();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const out = manager && !!hq.data?.out;
  // The bar is on every page: it carries the bell even when no calendar is connected.
  React.useEffect(() => {
    document.documentElement.classList.add("ld-next");
    return () => document.documentElement.classList.remove("ld-next");
  }, []);
  // Out of work hours outranks the next appointment: the owner can't miss it, and can buy more right there.
  if (out && hq.data) {
    const h = hq.data;
    return (
      <div className="ld-nextbar out" role="status">
        <span className="ld-nextbar-k">0 work hours left.</span>
        <span className="ld-nextbar-t">Paused until {h.resetsOn}. Chat still works.</span>
        <span className="ld-nextbar-sp" />
        {names && <ClientNamesSwitch />}
        {h.topUps.map((t, i) => (
          <button key={t.hours} type="button" className={`ld-nextbar-b ${i === h.topUps.length - 1 ? "p" : ""}`} style={{ width: 96, justifyContent: "center" }} disabled={buyer.pending} onClick={() => buyer.start(t.hours)}>
            {t.hours} hr, ${t.price}
          </button>
        ))}
        <Bell />
      </div>
    );
  }
  if (!q.data?.connected) {
    return (
      <div className="ld-nextbar" role="status">
        <span className="ld-nextbar-sp" />
        {names && <ClientNamesSwitch />}
        <Bell />
      </div>
    );
  }
  const it = q.data.item;
  const tz = q.data.tz;
  if (!it) {
    return (
      <div className="ld-nextbar" role="status">
        <span className="ld-nextbar-k">Next up</span>
        <span className="ld-nextbar-t">Nothing scheduled in the next 7 days</span>
        <span className="ld-nextbar-sp" />
        {names && <ClientNamesSwitch />}
        <Link href="/calendar" className="ld-nextbar-b">Open calendar</Link>
        <Bell />
      </div>
    );
  }
  const s = new Date(it.start).getTime();
  const e = new Date(it.end).getTime();
  const live = now >= s && now < e;
  const mins = live ? Math.max(1, Math.ceil((e - now) / 60_000)) : Math.max(1, Math.round((s - now) / 60_000));
  const today = ymdIn(it.start, tz) === ymdIn(new Date(now), tz);
  const when = `${today ? "" : `${dayText(it.start, tz)}, `}${timeText(it.start, tz)} to ${timeText(it.end, tz)}`;
  const count = live ? `${mins} min left` : mins < 60 ? `in ${mins} min` : mins < 24 * 60 ? `in ${Math.round(mins / 60)} h` : `in ${Math.round(mins / 1440)} d`;
  const join = () => {
    if (!it.meeting) return;
    const w = window.open("about:blank", "_blank");
    start.mutate(
      { organizationId: currentOrgId, url: it.meeting.url },
      {
        onSuccess: (r) => {
          const url = r.url ?? it.meeting!.url;
          if (w) w.location.href = url;
          else window.location.href = url;
        },
        onError: () => {
          if (w) w.location.href = it.meeting!.url;
        },
      }
    );
  };
  return (
    <div className="ld-nextbar" role="status">
      <span className="ld-nextbar-k">{live ? "Now" : "Next up"}</span>
      <span className="ld-nextbar-t" title={`${it.title} · ${when}`}>{it.title} · {when}</span>
      <span className={`ld-nextbar-c ${live ? "live" : ""}`}>{count}</span>
      <span className="ld-nextbar-sp" />
      {names && <ClientNamesSwitch />}
      <Link href="/calendar" className="ld-nextbar-b">Open calendar</Link>
      {it.meeting && (
        <button type="button" className="ld-nextbar-b p" onClick={join}>
          {it.meeting.platform === "zoom" && it.host ? "Start on Zoom" : `Join on ${SHORT[it.meeting.platform] ?? "the call"}`}
        </button>
      )}
      <Bell />
    </div>
  );
}
