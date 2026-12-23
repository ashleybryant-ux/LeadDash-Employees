import React from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";

/**
 * The bell at the top of every page: a count of unread notices, and a panel
 * with the last 30 days of them in every workspace. Opening one goes to what
 * it is about and marks it read. Notices never carry a client's name.
 */

const whenText = (at: Date | string) => {
  const d = new Date(at);
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
};

export function Bell() {
  const { currentOrgId, switchOrganization } = useTenant();
  const [, go] = useLocation();
  const utils = trpc.useUtils();
  const q = trpc.account.bell.useQuery(undefined, { refetchInterval: 20_000, refetchIntervalInBackground: true });
  const read = trpc.account.bellRead.useMutation({ onSuccess: () => utils.account.bell.invalidate() });
  const [open, setOpen] = React.useState(false);
  const box = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const unread = q.data?.unread ?? 0;
  const notices = q.data?.notices ?? [];
  const today = new Date().toDateString();
  const groups = [
    { label: "Today", rows: notices.filter((n) => new Date(n.at).toDateString() === today) },
    { label: "Earlier", rows: notices.filter((n) => new Date(n.at).toDateString() !== today) },
  ].filter((g) => g.rows.length > 0);

  const openOne = (n: (typeof notices)[number]) => {
    if (!n.read) read.mutate({ id: n.id });
    setOpen(false);
    if (n.orgId !== currentOrgId) switchOrganization(n.orgId);
    go(n.url);
  };

  return (
    <span ref={box} className="ld-bell-box">
      <button type="button" className={`ld-bell ${open ? "on" : ""}`} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && <span className="ld-bell-n">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="ld-bell-pan" role="dialog" aria-label="Notifications">
          <div className="ld-bell-h">
            <b>Notifications</b>
            <button type="button" className="ld-btn ld-bell-b" disabled={unread === 0 || read.isPending} onClick={() => read.mutate({})}>
              Mark All Read
            </button>
          </div>
          <div className="ld-bell-list">
            {groups.length === 0 && <div className="ld-bell-none">{q.isLoading ? "Loading..." : "No notifications in the last 30 days."}</div>}
            {groups.map((g) => (
              <React.Fragment key={g.label}>
                <div className="ld-bell-day">{g.label}</div>
                {g.rows.map((n) => (
                  <button key={n.id} type="button" className={`ld-bell-r ${n.read ? "rd" : ""}`} onClick={() => openOne(n)}>
                    <i aria-hidden="true" />
                    <span>
                      <b>{n.title}</b>
                      <span>{n.orgId !== currentOrgId && n.orgName ? `${n.body} · ${n.orgName}` : n.body}</span>
                      <small>{whenText(n.at)}</small>
                      {!n.read && <span className="ld-sr">Unread</span>}
                    </span>
                  </button>
                ))}
              </React.Fragment>
            ))}
          </div>
          <div className="ld-bell-f">
            <button
              type="button"
              className="ld-btn ld-bell-b"
              onClick={() => {
                setOpen(false);
                go("/account");
              }}
            >
              Settings
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
