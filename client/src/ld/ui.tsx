import React from "react";
import { MENU_ITEMS, menuMoreOf, type MenuKey } from "./menu";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { NextUpBar } from "./NextUp";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/_core/hooks/useAuth";
import { BEACH, LeaveBox, dayText as leaveDay, useCanManage, type LeaveMode } from "./bench/Leave";
import { AVATAR_FILES, KIND_META, KIND_ORDER, fmtWhen, initials, type Kind, DEPARTMENT_ORDER, worksWithClientInfo } from "./meta";
import { Menu } from "./goals/shared";
import { applyTheme, useTheme, type Theme } from "./theme";
import { NewChannel } from "./team/NewChannel";

// ==========================================
// Data hooks
// ==========================================

export function useEmployees() {
  const { currentOrgId, chatOnly } = useTenant();
  const q = trpc.employees.list.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 && !chatOnly });
  const list = q.data ?? [];
  const byKind = (kind: string) => list.find((e) => e.kind === kind) ?? null;
  return { ...q, list, byKind };
}

/** Task notices the person hasn't seen yet in this workspace: the count on Project Management. */
export function useTaskNoticeCount() {
  const { currentOrgId, chatOnly } = useTenant();
  const q = trpc.account.taskNotices.useQuery(undefined, { enabled: !chatOnly, refetchInterval: 20_000, refetchIntervalInBackground: true });
  return q.data?.byOrg.find((r) => r.orgId === currentOrgId)?.unread ?? 0;
}

export function useApprovalCount() {
  const { currentOrgId, chatOnly } = useTenant();
  const q = trpc.publishing.listApprovalQueue.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 && !chatOnly });
  const apps = trpc.applications.list.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 && !chatOnly, refetchInterval: 60_000 });
  const followStep = (i: { kind: string; metadata: string | null }) => {
    if (i.kind !== "outreach_email") return false;
    try {
      return ((JSON.parse(i.metadata || "{}") as { step?: number }).step ?? 1) > 1;
    } catch {
      return false;
    }
  };
  return (q.data ?? []).filter((i) => i.status === "pending_approval" && !followStep(i)).length + (apps.data ?? []).filter((a) => a.status === "ready").length;
}

// ==========================================
// Avatar
// ==========================================

export function Avatar({ name, kind, src, size = 44 }: { name: string; kind?: string; src?: string | null; size?: number }) {
  const file = src || (kind ? AVATAR_FILES[kind as Kind] : undefined);
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => setBroken(false), [file]);
  const color = KIND_META[(kind as Kind) ?? "custom"]?.color ?? "var(--ld-text2)";
  const style: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: 999,
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#fff",
    fontWeight: 800,
    fontSize: Math.round(size * 0.38),
    background: color,
    overflow: "hidden",
  };
  if (file && !broken) {
    return (
      // Headshots are rounded squares so more of the face shows; initials stay round.
      <span style={{ ...style, background: "transparent", borderRadius: Math.round(size * 0.24) }}>
        <img src={file} alt={name} onError={() => setBroken(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </span>
    );
  }
  return (
    <span style={style} aria-label={name}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

export function PersonAvatar({ name, src, size = 36 }: { name: string; src?: string | null; size?: number }) {
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => setBroken(false), [src]);
  if (src && !broken) {
    // Photos are rounded squares, like the employees' headshots.
    return (
      <span aria-label={name} style={{ width: size, height: size, borderRadius: Math.round(size * 0.24), overflow: "hidden", flexShrink: 0, display: "flex" }}>
        <img src={src} alt={name} onError={() => setBroken(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </span>
    );
  }
  return (
    <span
      aria-label={name}
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: "#e88a3a",
        color: "#1a1209",
        fontWeight: 800,
        fontSize: Math.round(size * 0.38),
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {initials(name)}
    </span>
  );
}

/** A workspace's logo on white, or its initials. */
export function OrgLogo({ name, src, size = 36 }: { name: string; src?: string | null; size?: number }) {
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => setBroken(false), [src]);
  const box: React.CSSProperties = { width: size, height: size, borderRadius: Math.round(size * 0.25), flexShrink: 0, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box" };
  if (src && !broken) {
    return (
      <span style={{ ...box, background: "var(--ld-surface)", border: "1px solid var(--ld-line)", padding: Math.max(2, Math.round(size * 0.08)) }}>
        <img src={src} alt={`${name} logo`} onError={() => setBroken(true)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
      </span>
    );
  }
  return <span style={{ ...box, background: "#2f6b5a", color: "#fff", fontWeight: 800, fontSize: Math.round(size * 0.36) }}>{initials(name)}</span>;
}

// ==========================================
// Icons (inline, stroke)
// ==========================================

const I = (d: React.ReactNode) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
export const Icons = {
  chats: I(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />),
  huddle: I(<><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>),
  bench: I(<><path d="M3 10h18M5 10V7h14v3M6 10l-1 8M18 10l1 8M4 14h16" /></>),
  activity: I(<path d="M3 12h4l3-8 4 16 3-8h4" />),
  approvals: I(<><path d="M9 11l3 3 8-8" /><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9" /></>),
  tasks: I(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  calendar: I(<><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M14 14h2M8 17.5h2" /></>),
  goals: I(<><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" /></>),
  projects: I(<><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M7.5 9l1.5 1.5L12 7.5M7.5 15l1.5 1.5L12 13.5M14 9h3M14 15h3" /></>),
  brain: I(<><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1z" /><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1" /></>),
  workspace: I(<><rect x="5" y="3" width="14" height="18" rx="1.5" /><path d="M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4" /></>),
  integrations: I(<><rect x="3" y="11" width="7" height="7" rx="1" /><rect x="11" y="11" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /></>),
  team: I(<><circle cx="10" cy="8" r="4" /><path d="M3 21a7 7 0 0 1 14 0" /><path d="M19 8v6M16 11h6" /></>),
  account: I(<><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /></>),
  help: I(<><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01" /></>),
  chevron: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  ),
  check: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ld-accent-text)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12l5 5 9-10" />
    </svg>
  ),
};

// ==========================================
// Rail
// ==========================================

export type RailKey = "chats" | "training" | "bench" | "calendar" | "goals" | "projects" | "huddle" | "activity" | "approvals" | "tasks" | "brain" | "workspace" | "integrations" | "team" | "account" | "more" | "studio";

export function Rail({ active }: { active: RailKey }) {
  const count = useApprovalCount();
  const taskNotices = useTaskNoticeCount();
  const { user, logout } = useAuth();
  const { chatOnly, currentOrg } = useTenant();
  const railUnread = useUnreadElsewhere();
  const [switcher, setSwitcher] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  // Items this workspace keeps under More. It opens by itself when the page on screen is one of them.
  const under = menuMoreOf(currentOrg);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const showMore = moreOpen || under.includes(active as MenuKey);
  const badges: Partial<Record<MenuKey, number>> = { projects: taskNotices, approvals: count };
  const moreBadge = under.reduce((n, k) => n + (badges[k] ?? 0), 0);
  const item = (key: RailKey, label: string, href: string, badge?: number) => (
    <Link key={key} href={href} aria-current={active === key ? "page" : undefined} className={`ld-nav ${active === key ? "on" : ""}`}>
      <span className="gp-ell">{label}</span>
      {badge ? <span className="ld-nav-n" aria-label={`${badge} waiting`}>{badge}</span> : null}
    </Link>
  );
  return (
    <>
    <NextUpBar />
    <nav aria-label="Main" className={`ld-rail ${switcher || menu ? "pop" : ""}`}>
      <button type="button" className="ld-rail-ws" aria-label="Switch Workspace" aria-haspopup="menu" aria-expanded={switcher} onClick={() => setSwitcher((v) => !v)}>
        {currentOrg ? <OrgLogo name={currentOrg.name} src={currentOrg.logoUrl} size={36} /> : <img src="/brand/icon.png" alt="" width={36} height={36} style={{ display: "block", width: 36, height: 36, borderRadius: 9, flexShrink: 0 }} />}
        <span style={{ minWidth: 0, flex: 1 }}>
          <span className="ld-rail-wsn gp-ell">{currentOrg?.name ?? "Choose a workspace"}</span>
          <span className="ld-rail-wsp">LeadDash Employees</span>
        </span>
        {Icons.chevron}
      </button>
      <div className="ld-rail-g">
        {item("chats", "Chat", "/chats", railUnread.total)}
        {/* Content Studio opens inside this app, with this sidebar still there (2026-12-21). */}
        {!chatOnly && MENU_ITEMS.filter((m) => !under.includes(m.key)).map((m) => item(m.key, m.label, m.href, badges[m.key]))}
        {!chatOnly && under.length > 0 && (
          <button type="button" className="ld-nav ld-nav-more" aria-expanded={showMore} onClick={() => setMoreOpen(!showMore)}>
            <span className="gp-ell">{showMore ? "Less" : `More (${under.length})`}</span>
            {!showMore && moreBadge ? <span className="ld-nav-n" aria-label={`${moreBadge} waiting`}>{moreBadge}</span> : null}
          </button>
        )}
        {!chatOnly && showMore && MENU_ITEMS.filter((m) => under.includes(m.key)).map((m) => item(m.key, m.label, m.href, badges[m.key]))}
      </div>
      <div className="ld-rail-g ld-rail-g2">
        {!chatOnly && item("activity", "Activity", "/activity")}
        {item("team", "People", "/team")}
        {!chatOnly && item("integrations", "Integrations", "/integrations")}
        {!chatOnly && item("workspace", "Settings", "/workspace")}
        {chatOnly && item("account", "Account", "/account")}
      </div>
      <div className="ld-rail-foot">
        <a href="mailto:info@leaddash.io" className="ld-nav">Help</a>
        <button type="button" className="ld-rail-me" aria-label="My Account" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
          <PersonAvatar name={user?.name || user?.email || "?"} src={user?.avatarUrl} size={32} />
          <span className="gp-ell" style={{ fontWeight: 700 }}>{user?.name || user?.email || "My account"}</span>
        </button>
        {menu && (
          <div className="ld-card ld-rail-pop" style={{ bottom: 16, width: 260, padding: 12, display: "flex", flexDirection: "column", gap: 8, boxShadow: "0 12px 32px var(--ld-shadow)", zIndex: 5 }}>
            <span className="ld-strong">{user?.name || "Signed in"}</span>
            <span className="ld-small ld-muted">{user?.email}</span>
            <ThemePick />
            <Link href="/account" className="ld-btn" style={{ width: "100%" }} onClick={() => setMenu(false)}>
              My Account
            </Link>
            <button type="button" className="ld-btn" style={{ width: "100%" }} onClick={() => logout()}>
              Sign Out
            </button>
          </div>
        )}
      </div>
      {switcher && <Switcher onClose={() => setSwitcher(false)} className="ld-switcher-pop ld-rail-pop" style={{ top: 12, zIndex: 95 }} />}
    </nav>
    </>
  );
}

/** Light, Dark or Device, right in the account menu; the same choice My account keeps. */
function ThemePick() {
  const utils = trpc.useUtils();
  const theme = useTheme();
  const set = trpc.auth.setTheme.useMutation({ onSuccess: () => utils.auth.me.invalidate() });
  const opt = (t: Theme, label: string) => (
    <button key={t} type="button" className={`ld-themepick ${theme === t ? "on" : ""}`} aria-pressed={theme === t} onClick={() => { applyTheme(t); set.mutate({ theme: t }); }}>{label}</button>
  );
  return (
    <span className="ld-row" style={{ gap: 6 }} role="group" aria-label="Appearance">
      <span className="ld-small ld-muted" style={{ marginRight: 2 }}>Look</span>
      {opt("light", "Light")}
      {opt("dark", "Dark")}
      {opt("system", "Device")}
    </span>
  );
}

// ==========================================
// Workspace switcher
// ==========================================

const ORG_TYPE_CHOICES = [
  { key: "healthcare", label: "Healthcare Practice", sub: "Therapy, counseling, medical, behavioral health. Employees that read client messages run only on providers under a signed BAA." },
  { key: "nonprofit", label: "Nonprofit", sub: "Grants, programs, community services." },
  { key: "business", label: "Business", sub: "Products, services, agencies, consultancies." },
] as const;

/** Unread team chat in the workspaces that are not open, for the badge on the workspace name and the rows in the switcher. */
export function useUnreadElsewhere() {
  const { currentOrgId } = useTenant();
  const q = trpc.teamChat.unreadEverywhere.useQuery(undefined, { refetchInterval: 20_000, refetchIntervalInBackground: true });
  const rows = q.data ?? [];
  const by = new Map(rows.map((r) => [r.orgId, r]));
  const elsewhere = rows.filter((r) => r.orgId !== currentOrgId).reduce((n, r) => n + r.unread, 0);
  const total = rows.reduce((n, r) => n + r.unread, 0);
  return { by, elsewhere, total };
}

/** Unread direct messages from people in the workspaces that are not open: the From other workspaces rows and the bar over a chat. */
export function useDmsElsewhere() {
  const { currentOrgId } = useTenant();
  const q = trpc.teamChat.dmsElsewhere.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0, refetchInterval: 20_000, refetchIntervalInBackground: true });
  return q.data ?? [];
}
export type DmElsewhere = ReturnType<typeof useDmsElsewhere>[number];

/** Opens a direct message from another workspace: switch to that workspace, then go to the conversation so its data loads there. */
export function useOpenElsewhere() {
  const { switchOrganization } = useTenant();
  const [, go] = useLocation();
  return (row: { orgId: number; key: string }) => {
    switchOrganization(row.orgId);
    go(`/chats/team/${row.key}`);
  };
}

const badge: React.CSSProperties = { background: "#c2410c", color: "#fff", fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "0 7px", lineHeight: "18px", flexShrink: 0 };

/** The active workspace at the top of a white sidebar: logo, name and a caret; click it to switch workspaces. */
export function WorkspaceHead({ popStyle }: { popStyle?: React.CSSProperties }) {
  const { currentOrg } = useTenant();
  const elsewhere = useUnreadElsewhere();
  const [switcher, setSwitcher] = React.useState(false);
  return (
    <div style={{ position: "relative", display: "flex" }}>
      <button type="button" className="ld-wshead" aria-haspopup="menu" aria-expanded={switcher} onClick={() => setSwitcher((v) => !v)} title={elsewhere.elsewhere ? `${elsewhere.elsewhere} unread in your other workspaces` : undefined}>
        {currentOrg && <OrgLogo name={currentOrg.name} src={currentOrg.logoUrl} size={32} />}
        <span className="gp-ell">{currentOrg?.name ?? "Choose a workspace"}</span>
        {elsewhere.elsewhere > 0 && <span style={badge} aria-label={`${elsewhere.elsewhere} unread in other workspaces`}>{elsewhere.elsewhere}</span>}
        {Icons.chevron}
      </button>
      {switcher && <Switcher onClose={() => setSwitcher(false)} className="ld-switcher-pop" style={{ position: "fixed", left: "calc(var(--ld-railw) + 12px)", top: 52, zIndex: 95, ...popStyle }} />}
    </div>
  );
}

export function Switcher({ onClose, style, className }: { onClose: () => void; style?: React.CSSProperties; className?: string }) {
  const { organizations, currentOrgId, switchOrganization, refetchOrgs } = useTenant();
  const { user } = useAuth();
  const unread = useUnreadElsewhere();
  const [creating, setCreating] = React.useState(false);
  const [name, setName] = React.useState("");
  const [owner, setOwner] = React.useState("");
  const [orgType, setOrgType] = React.useState<"business" | "nonprofit" | "healthcare">("business");
  const [error, setError] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const setListed = trpc.organizations.setListed.useMutation({ onSuccess: () => refetchOrgs(), onError: (e) => setError(e.message) });
  // LeadDash staff can open every workspace; the list shows the ones they keep here, plus the one that is open.
  const staff = user?.role === "admin";
  const isListed = (o: { id: number }) => !staff || (o as { listed?: boolean }).listed !== false || o.id === currentOrgId;
  const others = organizations.filter((o) => !isListed(o));
  const create = trpc.organizations.create.useMutation({
    onSuccess: async (r) => {
      await refetchOrgs();
      if (r.id) switchOrganization(r.id);
      onClose();
    },
    onError: (e) => setError(e.message),
  });
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const t = setTimeout(() => document.addEventListener("mousedown", h), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", h);
    };
  }, [onClose]);
  const it: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 10, border: 0, background: "none", font: "inherit", fontSize: 15, fontWeight: 600, color: "var(--ld-ink)", cursor: "pointer", textAlign: "left", width: "100%" };
  const lg = (bg: string, fg = "#fff"): React.CSSProperties => ({ width: 36, height: 36, borderRadius: 9, background: bg, color: fg, fontWeight: 800, fontSize: 13, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden" });
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return (
    <div
      ref={ref}
      className={`ld-card ${className ?? ""}`}
      style={{ width: 360, maxWidth: "calc(100vw - 24px)", boxSizing: "border-box", padding: 12, boxShadow: "0 12px 32px rgba(18,33,29,0.14)", display: "flex", flexDirection: "column", gap: 2, zIndex: 50, color: "var(--ld-ink)", ...style }}
    >
      {organizations.filter(isListed).map((o) => (
        <button
          key={o.id}
          type="button"
          style={{ ...it, background: o.id === currentOrgId ? "var(--ld-faint2)" : "none" }}
          onClick={() => {
            switchOrganization(o.id);
            onClose();
          }}
        >
          <OrgLogo name={o.name} src={o.logoUrl} size={36} />
          <span style={{ flex: 1 }}>{o.name}</span>
          {o.id !== currentOrgId && (unread.by.get(o.id)?.unread ?? 0) > 0 && <span style={badge} aria-label={`${unread.by.get(o.id)!.unread} unread`}>{unread.by.get(o.id)!.unread}</span>}
          {o.id === currentOrgId && Icons.check}
        </button>
      ))}
      {staff && (
        <>
          <div style={{ height: 1, background: "var(--ld-line)", margin: "6px 0" }} />
          <button type="button" style={{ ...it, fontWeight: 700 }} aria-expanded={more} onClick={() => setMore(!more)}>
            <span style={{ flex: 1 }}>{more ? "Hide Other Workspaces" : `Other Workspaces (${others.length})`}</span>
          </button>
          {more && (
            <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 300, overflowY: "auto" }}>
              {others.length === 0 && <div style={{ padding: "6px 12px" }}>Every workspace is in your list.</div>}
              {others.map((o) => (
                <div key={o.id} style={{ ...it, cursor: "default" }}>
                  <button type="button" title={`Open ${o.name}`} style={{ ...it, padding: 0, flex: 1, minWidth: 0 }} onClick={() => { switchOrganization(o.id); onClose(); }}>
                    <OrgLogo name={o.name} src={o.logoUrl} size={36} />
                    <span style={{ flex: 1, minWidth: 0 }} className="gp-ell">{o.name}</span>
                  </button>
                  <button type="button" className="ld-btn p sm" style={{ width: 76 }} disabled={setListed.isPending} onClick={() => setListed.mutate({ id: o.id, on: true })}>Add</button>
                </div>
              ))}
              {organizations.filter((o) => isListed(o) && o.id !== currentOrgId).length > 0 && <div style={{ padding: "8px 12px 2px", fontWeight: 700 }}>In Your List</div>}
              {organizations.filter((o) => (o as { listed?: boolean }).listed !== false && o.id !== currentOrgId).map((o) => (
                <div key={o.id} style={{ ...it, cursor: "default" }}>
                  <OrgLogo name={o.name} src={o.logoUrl} size={36} />
                  <span style={{ flex: 1, minWidth: 0 }} className="gp-ell">{o.name}</span>
                  <button type="button" className="ld-btn sm" style={{ width: 76 }} disabled={setListed.isPending} onClick={() => setListed.mutate({ id: o.id, on: false })}>Remove</button>
                </div>
              ))}
            </div>
          )}
          <div style={{ height: 1, background: "var(--ld-line)", margin: "6px 0" }} />
          {!creating ? (
            <button type="button" style={{ ...it, color: "var(--ld-accent-text)", fontWeight: 700 }} onClick={() => setCreating(true)}>
              <span style={lg("var(--ld-faint2)", "var(--ld-accent)")}>+</span>
              <span>New workspace</span>
            </button>
          ) : (
            <form
              style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                create.mutate({ name: name.trim(), slug: slug(name), plan: "growth", orgType, ownerEmail: owner.trim() || undefined });
              }}
            >
              <label className="ld-lbl" htmlFor="ws-name">Name</label>
              <input id="ws-name" className="ld-in" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoFocus />
              <label className="ld-lbl" htmlFor="ws-owner">Owner email (optional)</label>
              <input id="ws-owner" className="ld-in" type="email" value={owner} onChange={(e) => setOwner(e.target.value)} />
              <span className="ld-lbl">Organization type</span>
              <div className="ld-orgtypes" role="radiogroup" aria-label="Organization Type">
                {ORG_TYPE_CHOICES.map((t) => (
                  <label key={t.key} className="ld-orgtype">
                    <input type="radio" name="ws-orgtype" checked={orgType === t.key} onChange={() => setOrgType(t.key)} />
                    <span><b>{t.label}</b><small>{t.sub}</small></span>
                  </label>
                ))}
              </div>
              {error && <span className="ld-small" style={{ color: "var(--ld-bad)" }}>{error}</span>}
              <div className="ld-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="ld-btn sm" onClick={() => setCreating(false)}>Cancel</button>
                <button type="submit" className="ld-btn p sm" disabled={create.isPending}>Create</button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}

// ==========================================
// Hours saved (bottom of the chat list)
// ==========================================

/** A soft area chart of hours saved per day, drawn behind the total. */
function hoursPath(daily: number[], w: number, h: number) {
  const pts = daily.length > 1 ? daily : [0, ...daily, 0];
  // Running 3-day average keeps the curve smooth on quiet days.
  const smooth = pts.map((_, i) => {
    const a = pts.slice(Math.max(0, i - 1), i + 2);
    return a.reduce((x, y) => x + y, 0) / a.length;
  });
  const max = Math.max(...smooth, 0.5);
  const xy = smooth.map((v, i) => [(i / (smooth.length - 1)) * w, h - (v / max) * (h * 0.85)] as const);
  let d = `M0,${h} L${xy[0][0]},${xy[0][1]}`;
  for (let i = 1; i < xy.length; i++) {
    const [x0, y0] = xy[i - 1];
    const [x1, y1] = xy[i];
    const mx = (x0 + x1) / 2;
    d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`;
  }
  return { area: `${d} L${w},${h} Z`, line: d.replace(/^M0,[\d.]+ L/, "M") };
}

export function HoursSaved() {
  const { currentOrgId } = useTenant();
  const q = trpc.usage.summary.useQuery({ organizationId: currentOrgId, back: 0 }, { enabled: currentOrgId > 0, refetchInterval: 300_000 });
  const u = q.data;
  if (!u) return null;
  const w = 300;
  const h = 96;
  const { area, line } = hoursPath(u.daily, w, h);
  const n = u.hours;
  const label = `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${n === 1 ? "hour" : "hours"}`;
  return (
    <Link href="/workspace" className="ld-hours" aria-label={`${label} saved this month`} style={{ marginTop: "auto", position: "sticky", bottom: 0, display: "block", textDecoration: "none", color: "var(--ld-ink)", background: "var(--ld-surface)", borderTop: "1px solid #eef2f0", overflow: "hidden" }}>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, bottom: 0, width: "100%", height: h }}>
        <defs>
          <linearGradient id="ld-hours-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2f6b5a" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#2f6b5a" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#ld-hours-fill)" />
        <path d={line} fill="none" stroke="#2f6b5a" strokeOpacity="0.35" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <span style={{ position: "relative", display: "flex", flexDirection: "column", gap: 2, padding: "26px 18px 18px" }}>
        <span style={{ fontSize: 30, fontWeight: 700, letterSpacing: "-0.01em", lineHeight: 1.1 }}>{label}</span>
        <span style={{ fontSize: 14, color: "var(--ld-muted)", fontWeight: 600 }}>saved this month →</span>
      </span>
    </Link>
  );
}

// ==========================================
// Chat list
// ==========================================

/** The list beside a chat. "chat" lists channels and direct messages; "ai" lists the AI employees on the team. */
export function ChatList({ activeKind, mode = "chat" }: { activeKind: string | null; mode?: "chat" | "ai" }) {
  const ai = mode === "ai";
  const { currentOrgId, currentOrg, chatOnly } = useTenant();
  const { user } = useAuth();
  const { list } = useEmployees();
  const summaries = trpc.chat.summaries.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0 && !chatOnly, refetchInterval: 30_000 });
  const elsewhere = useUnreadElsewhere();
  const [switcher, setSwitcher] = React.useState(false);
  // Chats holds only the people brought on from the bench.
  const sorted = list.filter((e) => e.status !== "paused").sort((a, b) => KIND_ORDER.indexOf(a.kind as Kind) - KIND_ORDER.indexOf(b.kind as Kind) || a.id - b.id);
  const awayOf = (e: { interview?: string | null }) => {
    try {
      return (JSON.parse(e.interview || "{}").away ?? null) as { kind: string; until: string } | null;
    } catch {
      return null;
    }
  };
  const onVacation = list.filter((e) => e.status === "paused" && awayOf(e)?.kind === "vacation");
  const benched = list.filter((e) => e.status === "paused" && awayOf(e)?.kind !== "vacation");
  const soonest = onVacation.map((e) => awayOf(e)!.until).sort()[0];
  return (
    <aside className="ld-chatlist" style={{ width: 340, flexShrink: 0, boxSizing: "border-box", background: "var(--ld-surface)", borderRight: "1px solid var(--ld-line)", display: "flex", flexDirection: "column", height: "100vh", position: "sticky", top: 0, overflowY: "auto" }}>
      <div style={{ padding: "18px 18px 12px 18px", position: "relative" }} className="ld-between">
        <h2 className="ld-hl ld-chatlist-h">{ai ? "AI Team" : "Chat"}</h2>
        <button type="button" className="ld-chatlist-ws" onClick={() => setSwitcher((v) => !v)} title={elsewhere.elsewhere ? `${elsewhere.elsewhere} unread in your other workspaces` : undefined} style={{ alignItems: "center", gap: 10, border: 0, background: "none", font: "inherit", fontSize: 16, fontWeight: 800, color: "var(--ld-ink)", cursor: "pointer", padding: 0, minWidth: 0, textAlign: "left" }}>
          {currentOrg && <OrgLogo name={currentOrg.name} src={currentOrg.logoUrl} size={32} />}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentOrg?.name ?? "Choose a workspace"}</span>
          {elsewhere.elsewhere > 0 && <span style={badge} aria-label={`${elsewhere.elsewhere} unread in other workspaces`}>{elsewhere.elsewhere}</span>}
          {Icons.chevron}
        </button>
        <Link href="/account" className="ld-mobile-only" aria-label="My Account" style={{ textDecoration: "none" }}>
          <PersonAvatar name={user?.name || user?.email || "?"} src={user?.avatarUrl} size={32} />
        </Link>
        {switcher && <Switcher onClose={() => setSwitcher(false)} className="ld-switcher-pop" style={{ position: "fixed", left: "calc(var(--ld-railw) + 12px)", top: 52 }} />}
      </div>
      {!ai && <TeamGroup activeKind={activeKind} />}
      {ai && !chatOnly && <Link href="/bench" className="ld-btn" style={{ margin: "0 18px 8px", textDecoration: "none", textAlign: "center" }}>All Employees</Link>}
      {ai && !chatOnly && (DEPARTMENT_ORDER[currentOrg?.orgType ?? "business"] ?? DEPARTMENT_ORDER.business).map((group) => {
        const known = DEPARTMENT_ORDER[currentOrg?.orgType ?? "business"] ?? DEPARTMENT_ORDER.business;
        const people = sorted.filter((e) => (known.includes(e.department) ? e.department : "Other") === group);
        if (people.length === 0) return null;
        return (
          <div key={group}>
            <div style={{ padding: "10px 18px 4px 18px", fontSize: 11, fontWeight: 700, color: "var(--ld-muted)" }}>{group}</div>
            {people.map((e) => {
              const s = summaries.data?.find((x) => x.employeeId === e.id);
              const href = e.kind === "custom" ? `/chats/e/${e.id}` : `/chats/${e.kind}`;
              const on = activeKind === (e.kind === "custom" ? `e${e.id}` : e.kind);
              const preview = s ? (s.role === "user" ? `${s.authorName.split(" ")[0]}: ${s.content}` : s.content || "Asked you a question") : e.description ?? "";
              return (
                <Link key={e.id} href={href} style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", margin: "2px 8px", borderRadius: 12, textDecoration: "none", color: "var(--ld-ink)", background: on ? "var(--ld-faint2)" : "transparent" }}>
                  <Avatar name={e.name} kind={e.kind} src={e.avatar} size={46} />
                  <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
                    <span style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                      <span style={{ fontWeight: 800, fontSize: 15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</span>
                      <span style={{ fontSize: 12, color: "var(--ld-muted)", whiteSpace: "nowrap" }}>{s ? fmtWhen(s.createdAt) : ""}</span>
                    </span>
                    <span style={{ fontSize: 13, fontWeight: 700, color: "var(--ld-accent-text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.roleTitle}{worksWithClientInfo(e.kind, currentOrg?.orgType) && <span className="ld-pill blue ld-ci">Client info</span>}</span>
                    <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 13, color: "var(--ld-text2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{preview}</span>
                      {s && s.unread > 0 && !on ? (
                        <span style={{ background: "#c2410c", color: "#fff", fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "0 7px", lineHeight: "18px" }}>{s.unread}</span>
                      ) : null}
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>
        );
      })}
      {ai && !chatOnly && onVacation.length > 0 && (
        <Link href="/bench" className="ld-benchrow vac" style={{ backgroundImage: `linear-gradient(90deg, rgba(3, 28, 46, .85), rgba(3, 28, 46, .45)), url(${BEACH})` }}>
          <span className="faces">{onVacation.slice(0, 4).map((e) => <Avatar key={e.id} name={e.name} kind={e.kind} src={e.avatar} size={28} />)}</span>
          <span className="tx">{`🏖️ ${onVacation.length} on vacation, back ${leaveDay(soonest)}`}</span>
          <span className="ld-btn sm light">Vacation</span>
        </Link>
      )}
      {ai && !chatOnly && benched.length > 0 && (
        <Link href="/bench" className="ld-benchrow">
          <span className="faces">{benched.slice(0, 4).map((e) => <Avatar key={e.id} name={e.name} kind={e.kind} src={e.avatar} size={28} />)}</span>
          <span className="tx">{`${benched.length} on the bench`}</span>
          <span className="ld-btn sm">Bench</span>
        </Link>
      )}
      {ai && !chatOnly && list.length === 0 && <div className="ld-empty">No employees in this workspace yet.</div>}
      {ai && !chatOnly && <HoursSaved />}
    </aside>
  );
}

/**
 * The team part of the Chats list, like Slack: search, the Unreads, Mentions
 * and Saved pills, then Channels and Direct messages as one-line rows. The
 * AI employees keep their own rows below.
 */
function TeamGroup({ activeKind }: { activeKind: string | null }) {
  const { currentOrgId } = useTenant();
  const [, go] = useLocation();
  const utils = trpc.useUtils();
  const q = trpc.teamChat.channels.useQuery({ organizationId: currentOrgId }, { enabled: currentOrgId > 0, refetchInterval: 10_000 });
  const elsewhere = useDmsElsewhere();
  const openElsewhere = useOpenElsewhere();
  const join = trpc.teamChat.joinChannel.useMutation({ onSuccess: () => utils.teamChat.channels.invalidate() });
  const [newChannel, setNewChannel] = React.useState(false);
  const [browse, setBrowse] = React.useState(false);
  const [q2, setQ2] = React.useState("");
  const d = q.data;
  if (!d) return null;
  const pill = (key: "unreads" | "mentions" | "saved", label: string, n: number) => (
    <Link key={key} href={`/chats/view/${key}`} className={`ld-tpill ${activeKind === `team:view:${key}` ? "on" : ""}`}>
      {label}
      {n > 0 && <i>{n}</i>}
    </Link>
  );
  const row = (key: string, icon: React.ReactNode, name: string, unread: number, mentions: number, muted = false) => {
    const on = activeKind === `team:${key}`;
    return (
      <Link key={key} href={`/chats/team/${key}`} className={`ld-trow ${on ? "on" : ""} ${unread && !muted ? "unread" : ""} ${muted ? "muted" : ""}`}>
        {icon}
        <span className="nm">{name}</span>
        {unread > 0 && !on ? <span className={`b ${mentions ? "at" : ""}`}>{mentions ? `@ ${unread}` : unread}</span> : null}
      </Link>
    );
  };
  const elsewhereUnread = elsewhere.reduce((n, r) => n + r.unread, 0);
  return (
    <div className="ld-teamlist">
      {newChannel && <NewChannel onClose={() => setNewChannel(false)} onMade={(key) => { setNewChannel(false); go(`/chats/team/${key}`); }} />}
      <form
        className="ld-tsearch"
        onSubmit={(e) => {
          e.preventDefault();
          go(`/chats/search${q2.trim() ? `?q=${encodeURIComponent(q2.trim())}` : ""}`);
        }}
      >
        <input className="ld-in" value={q2} placeholder="Search messages, people, files" aria-label="Search Team Chat" onChange={(e) => setQ2(e.target.value)} />
      </form>
      <div className="ld-tpills">
        {pill("unreads", "Unreads", d.counts.unread)}
        {pill("mentions", "Mentions", d.counts.mentions)}
        {pill("saved", "Saved", d.counts.saved)}
      </div>
      {elsewhere.length > 0 && (
        <>
          <div className="ld-tgroup">
            <span>From other workspaces<i className="ld-tgroup-n">{elsewhereUnread}</i></span>
          </div>
          {elsewhere.map((r) => (
            <button key={`${r.orgId}-${r.userId}`} type="button" className="ld-trow ld-xrow unread" onClick={() => openElsewhere(r)} title={`Open in ${r.orgName}`}>
              <PersonAvatar name={r.name} src={r.avatar} size={30} />
              <span className="tx">
                <span className="nm gp-ell">{r.name}</span>
                <span className="ld-xtag">{r.orgName}</span>
                <span className="last">
                  <span className="gp-ell">{r.lastText}</span>
                </span>
              </span>
              <span className="b">{r.unread}</span>
            </button>
          ))}
        </>
      )}
      <div className="ld-tgroup">
        <span>Channels</span>
        <Menu label="Add a Channel" button="+" buttonClass="ld-tadd">
          {(close) => (
            <>
              <button type="button" role="menuitem" onClick={() => { setNewChannel(true); close(); }}>New Channel</button>
              {d.joinable.length > 0 && <button type="button" role="menuitem" onClick={() => { setBrowse((v) => !v); close(); }}>Browse Channels</button>}
              {d.admin && <button type="button" role="menuitem" onClick={() => { go("/chats/import-slack"); close(); }}>Import from Slack</button>}
            </>
          )}
        </Menu>
      </div>
      {d.channels.map((c) => row(c.key, <span className="h">{c.private ? "🔒" : "#"}</span>, c.name, c.unread, c.mentions, c.muted))}
      {browse && d.joinable.length > 0 && (
        <div className="ld-tjoin">
          {d.joinable.map((c) => (
            <span key={c.id} className="ld-between">
              <span className="gp-ell"># {c.name}</span>
              <button type="button" className="gp-link" disabled={join.isPending} onClick={() => join.mutate({ organizationId: currentOrgId, channelId: c.id })}>Join</button>
            </span>
          ))}
        </div>
      )}
      <div className="ld-tgroup"><span>Direct messages</span></div>
      {d.dms.map((c) =>
        row(
          c.key,
          <span style={{ position: "relative", display: "inline-flex", flexShrink: 0 }}>
            <PersonAvatar name={c.name} src={c.avatarUrl} size={22} />
            {c.online && <span aria-label="Online" style={{ position: "absolute", right: -2, bottom: -2, width: 9, height: 9, borderRadius: 999, background: "#22a06b", border: "2px solid var(--ld-surface)" }} />}
          </span>,
          c.name,
          c.unread,
          0
        )
      )}
    </div>
  );
}

// ==========================================
// Employee header (Chat | Work | Guidelines)
// ==========================================

/** The client-names privacy switch: a lock for the switch, an eye for Show, a name tag for Initial, a crossed eye for Hide. */
const nameIcon = (d: React.ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const NAME_ICONS = {
  lock: nameIcon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  show: nameIcon(<><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  initial: nameIcon(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 15l2.5-6L12 15M7.8 13h3.4M15 15h.01" /></>),
  hide: nameIcon(<><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></>),
};

type Emp = { id: number; name: string; roleTitle: string; kind: string; status: string; avatar: string | null; interview?: string | null };

/**
 * The Show, Initial and Hide switch for client names, one choice per person
 * for every screen: the employee chats, the Work tabs, the chat list and team
 * chat follow it at once.
 */
export function ClientNamesSwitch({ style }: { style?: React.CSSProperties }) {
  const utils = trpc.useUtils();
  const nameMode = trpc.ehr.nameMode.useQuery();
  const setNameMode = trpc.ehr.setNameMode.useMutation({
    onSuccess: () => {
      utils.ehr.nameMode.invalidate();
      utils.ehr.view.invalidate();
      utils.chat.list.invalidate();
      utils.chat.summaries.invalidate();
      utils.teamChat.messages.invalidate();
      utils.teamChat.thread.invalidate();
      utils.teamChat.channels.invalidate();
      utils.teamChat.details.invalidate();
      utils.teamChat.search.invalidate();
      utils.teamChat.view.invalidate();
      utils.teamChat.dmsElsewhere.invalidate();
    },
  });
  const mode = setNameMode.variables?.mode ?? nameMode.data?.mode ?? "show";
  return (
    <div className="ld-pg-toggle ld-names" role="radiogroup" aria-label="Client Names" title="How client names show on your screen: in full, as first initial and last name, or hidden" style={style}>
      <span className="ld-names-lbl" aria-hidden="true">{NAME_ICONS.lock}<span>Client Names</span></span>
      {(["show", "initial", "hide"] as const).map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} disabled={setNameMode.isPending} onClick={() => mode !== m && setNameMode.mutate({ mode: m })}>
          {NAME_ICONS[m]}
          {m === "show" ? "Show" : m === "initial" ? "Initial" : "Hide"}
        </button>
      ))}
    </div>
  );
}

export function EmpHeader({ emp, active, base }: { emp: Emp; active: "chat" | "work" | "knowledge" | "onboarding" | "guidelines" | "broll" | "videos"; base: string }) {
  const { currentOrg } = useTenant();
  const [leave, setLeave] = React.useState<LeaveMode | null>(null);
  const manage = useCanManage();
  const work = KIND_META[(emp.kind as Kind) ?? "custom"].work;
  const clientInfo = worksWithClientInfo(emp.kind, currentOrg?.orgType);
  const paused = emp.status === "paused";
  const tab = (on: boolean): React.CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: 34,
    padding: "0 16px",
    borderRadius: 9,
    textDecoration: "none",
    fontSize: 14,
    fontWeight: 700,
    background: on ? "var(--ld-surface)" : "transparent",
    color: on ? "var(--ld-ink)" : "var(--ld-muted)",
    boxShadow: on ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
  });
  return (
    <>
    <header className="ld-emphead" style={{ boxSizing: "border-box", minHeight: 72, padding: "8px 24px", background: "var(--ld-surface)", borderBottom: "1px solid var(--ld-line)", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px 16px", position: "sticky", top: 0, zIndex: 10 }}>
      <div className="ld-row ld-emphead-who" style={{ gap: 12 }}>
        <Link href="/chats?list=1" className="ld-mobile-only" aria-label="Back to Chats" style={{ color: "var(--ld-ink)", display: "flex" }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </Link>
        <Avatar name={emp.name} kind={emp.kind} src={emp.avatar} size={44} />
        <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.2 }}>
          <span style={{ fontWeight: 800, fontSize: 16 }}>{emp.name}</span>
          <span style={{ fontSize: 13, color: "var(--ld-muted)", whiteSpace: "nowrap" }}>{emp.roleTitle}</span>
        </span>
        {clientInfo && <span className="ld-pill blue ld-emphead-ci" title="Works with client information, on providers under a signed BAA. The Show, Initial and Hide switch sets how client names show on your screen; notices carry initials.">Client info</span>}
      </div>
      <nav aria-label="Employee Views" className="ld-emptabs" style={{ display: "flex", gap: 6, background: "var(--ld-faint2)", padding: 4, borderRadius: 12 }}>
        <Link href={base} style={tab(active === "chat")} className="ld-tablink">Chat</Link>
        {work && <Link href={`${base}/work`} style={tab(active === "work")}>{work}</Link>}
        {emp.kind === "video" && <Link href={`${base}/broll`} style={tab(active === "broll")}>B-roll</Link>}
        {emp.kind === "coo" && <Link href={`${base}/videos`} style={tab(active === "videos")}>Videos</Link>}
        <Link href={`${base}/knowledge`} style={tab(active === "knowledge")}>Knowledge</Link>
        <Link href={`${base}/onboarding`} style={tab(active === "onboarding")}>Onboarding</Link>
        <Link href={`${base}/guidelines`} style={tab(active === "guidelines")}>Guidelines</Link>
      </nav>
      {clientInfo && <ClientNamesSwitch style={{ marginLeft: "auto" }} />}
      <div className="ld-row ld-emphead-status" style={{ marginLeft: clientInfo ? 0 : "auto" }}>
        <span className={`ld-pill ${paused ? "gray" : "green"}`}>{paused ? "On the bench" : emp.status === "working" ? "Working" : "Ready"}</span>
        {!paused && manage && (
          <>
            <button type="button" className="ld-btn sm" style={{ width: 120 }} aria-pressed={leave === "vacation"} onClick={() => setLeave(leave === "vacation" ? null : "vacation")}>
              <span aria-hidden="true">🏖️</span>Vacation
            </button>
            <button type="button" className="ld-btn sm danger" style={{ width: 120 }} aria-pressed={leave === "terminate"} onClick={() => setLeave(leave === "terminate" ? null : "terminate")}>
              Terminate
            </button>
          </>
        )}
      </div>
    </header>
    {leave && !paused && manage && <LeaveBox emp={emp} mode={leave} setMode={setLeave} onClose={() => setLeave(null)} />}
    </>
  );
}

// ==========================================
// Folder tabs
// ==========================================

export function FolderTabs<T extends string>({ tabs, value, onChange, children }: { tabs: { key: T; label: string }[]; value: T; onChange: (k: T) => void; children: React.ReactNode }) {
  return (
    <div>
      <div className="ld-ftabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={value === t.key} className={`ld-ft ${value === t.key ? "on" : ""}`} onClick={() => onChange(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="ld-ftbody">{children}</div>
    </div>
  );
}

export function UnderlineTabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="ld-tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={value === t.key} className={`ld-tab ${value === t.key ? "on" : ""}`} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ==========================================
// Page shell for non-chat pages
// ==========================================

export function Page({ rail, children, maxWidth }: { rail: RailKey; children: React.ReactNode; maxWidth?: number }) {
  return (
    <div className="ld">
      <Rail active={rail} />
      <main className="ld-main" style={maxWidth ? { maxWidth } : undefined}>
        {children}
      </main>
      <BottomNav active={rail} />
    </div>
  );
}

// ==========================================
// Phone: bottom navigation (the rail is hidden on small screens)
// ==========================================

const MoreIcon = I(<><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></>);

export function BottomNav({ active }: { active: RailKey }) {
  const count = useApprovalCount();
  const taskNotices = useTaskNoticeCount();
  const { chatOnly } = useTenant();
  const on = (k: RailKey) => (k === "more" ? ["training", "calendar", "goals", "tasks", "huddle", "activity", "brain", "workspace", "integrations", "team", "account", "more", "studio"].includes(active) : active === k);
  const item = (key: RailKey, label: string, href: string, icon: React.ReactNode, badge?: number) => (
    <Link key={key} href={href} className={`ld-bn-item ${on(key) ? "on" : ""}`} aria-current={on(key) ? "page" : undefined}>
      <span style={{ position: "relative", display: "flex" }}>
        {icon}
        {badge ? <span className="ld-bn-badge">{badge}</span> : null}
      </span>
      <span>{label}</span>
    </Link>
  );
  if (chatOnly)
    return (
      <nav className="ld-bottomnav" aria-label="Main">
        {item("chats", "Chats", "/chats?list=1", Icons.chats)}
        {item("team", "Team", "/team", Icons.team)}
        {item("account", "Account", "/account", Icons.account)}
      </nav>
    );
  return (
    <nav className="ld-bottomnav" aria-label="Main">
      {item("chats", "Chat", "/chats?list=1", Icons.chats)}
      {item("bench", "AI Team", "/bench", Icons.team)}
      {item("approvals", "Approvals", "/approvals", Icons.approvals, count)}
      {item("projects", "Projects", "/projects", Icons.projects, taskNotices)}
      {item("more", "More", "/more", MoreIcon)}
    </nav>
  );
}

/** True on phone-size screens. */
export function useIsMobile() {
  const q = "(max-width: 760px)";
  const [m, setM] = React.useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  React.useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  return m;
}

/** Renders an error from a mutation or query as one line. */
export function ErrorLine({ error }: { error?: { message: string } | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="ld-small" style={{ color: "var(--ld-bad)", margin: 0 }}>
      {error.message}
    </p>
  );
}

export function useGo() {
  const [, navigate] = useLocation();
  return navigate;
}
