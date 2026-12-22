import { TRPCError } from "@trpc/server";
import * as db from "../db";
import { parse } from "./projects";
import type { Viewer } from "./pjAccess";

/**
 * Customize sidebar: which items show at the top of the Projects sidebar and
 * in what order. The rest sit under More. Each person has their own.
 */

export const NAV_ITEMS = ["home", "mine", "ai", "all", "team", "everything", "docs", "portfolios", "dash", "time", "templates", "boards", "forms", "goals", "import"] as const;
export type NavItem = (typeof NAV_ITEMS)[number];
export const DEFAULT_NAV: NavItem[] = ["home", "mine", "ai", "all", "everything", "docs", "portfolios", "dash"];

const uidOf = (v: Viewer) => (v.kind === "member" ? v.userId : 0);

/** All tasks (everyone's, by owner) is for owners and admins. */
const manages = (v: Viewer) => v.kind === "member" && (v.role === "owner" || v.role === "admin");

export function nav(orgId: number, v: Viewer): { shown: NavItem[]; more: NavItem[] } {
  const uid = uidOf(v);
  const row = uid ? db.work.prefs.where(orgId, "userId", uid).find((p) => p.key === "nav") : null;
  const saved = row ? parse<string[]>(row.value, DEFAULT_NAV) : DEFAULT_NAV;
  let shown = saved.filter((k): k is NavItem => (NAV_ITEMS as readonly string[]).includes(k));
  // Sidebars saved before All tasks existed get it under My tasks, unless the person took it off ("-all").
  if (manages(v) && !shown.includes("all") && !saved.includes("-all")) {
    const at = shown.indexOf("mine");
    shown = at >= 0 ? [...shown.slice(0, at + 1), "all", ...shown.slice(at + 1)] : ["all", ...shown];
  }
  // Team Responsibilities is for owners and admins too, under All tasks, unless taken off ("-team").
  if (manages(v) && !shown.includes("team") && !saved.includes("-team")) {
    const at = shown.indexOf("all");
    shown = at >= 0 ? [...shown.slice(0, at + 1), "team", ...shown.slice(at + 1)] : [...shown, "team"];
  }
  // AI Team sits under My tasks for everyone, unless the person took it off ("-ai").
  if (v.kind === "member" && !shown.includes("ai") && !saved.includes("-ai")) {
    const at = shown.indexOf("mine");
    shown = at >= 0 ? [...shown.slice(0, at + 1), "ai", ...shown.slice(at + 1)] : [...shown, "ai"];
  }
  const allowed = (k: NavItem) => (k !== "all" && k !== "team") || manages(v);
  shown = shown.filter(allowed);
  return { shown, more: NAV_ITEMS.filter((k) => !shown.includes(k) && allowed(k)) };
}

export function setNav(orgId: number, v: Viewer, shown: string[]) {
  const uid = uidOf(v);
  if (!uid) throw new TRPCError({ code: "FORBIDDEN", message: "Sign in to keep that." });
  const picked = Array.from(new Set(shown.filter((k): k is NavItem => (NAV_ITEMS as readonly string[]).includes(k))));
  const clean: string[] = [...picked, ...(manages(v) && !picked.includes("all") ? ["-all"] : []), ...(manages(v) && !picked.includes("team") ? ["-team"] : []), ...(!picked.includes("ai") ? ["-ai"] : [])];
  const row = db.work.prefs.where(orgId, "userId", uid).find((p) => p.key === "nav");
  if (row) db.work.prefs.update(orgId, row.id, { value: JSON.stringify(clean) });
  else db.work.prefs.insert({ organizationId: orgId, userId: uid, key: "nav", value: JSON.stringify(clean) });
  return nav(orgId, v);
}
