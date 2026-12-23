/**
 * The side menu (2026-12-23): a workspace keeps the items its people use every
 * day in the menu and the rest under More. A healthcare practice starts with
 * Chat, Training, AI Team and Project Management in the menu; other kinds of
 * workspace start with everything in it. Owners and admins change it on
 * Settings.
 */
export const MENU_ITEMS = [
  { key: "training", label: "Training", href: "/training" },
  { key: "bench", label: "AI Team", href: "/bench" },
  { key: "projects", label: "Project Management", href: "/projects" },
  { key: "studio", label: "Content Studio", href: "/content-studio" },
  { key: "calendar", label: "Calendar", href: "/calendar" },
  { key: "goals", label: "Goals", href: "/goals" },
  { key: "huddle", label: "Huddle", href: "/huddle" },
  { key: "approvals", label: "Approvals", href: "/approvals" },
  { key: "brain", label: "Brain", href: "/brain" },
] as const;
export type MenuKey = (typeof MENU_ITEMS)[number]["key"];
const PRACTICE_MORE: MenuKey[] = ["studio", "calendar", "goals", "huddle", "approvals", "brain"];

/** The items a workspace keeps under More: its own saved choice, or the start for its kind. */
export function menuMoreOf(org: { orgType?: string; menuMore?: string | null } | null | undefined): MenuKey[] {
  if (!org) return [];
  try {
    const saved = org.menuMore ? (JSON.parse(org.menuMore) as unknown) : null;
    if (Array.isArray(saved)) return MENU_ITEMS.map((m) => m.key).filter((k) => saved.includes(k));
  } catch {
    // fall through to the start for its kind
  }
  return org.orgType === "healthcare" ? PRACTICE_MORE : [];
}
