/**
 * Unread team chat on the browser tab and the app icon.
 *
 * The wording and the numbers live here so the screen and the tests agree:
 * the tab title carries the count in front ("(2) LeadDash Employees"), and
 * the app icon's badge carries the same number. Team chat only: the count is
 * the one the workspace switcher already shows, across every workspace the
 * person belongs to.
 */

/** A whole number of unread messages, never negative, never a fraction. */
export function unreadCount(n: unknown): number {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** What the count reads as: the number up to 99, then "99+". */
export function badgeLabel(n: unknown): string {
  const v = unreadCount(n);
  return v > 99 ? "99+" : v ? String(v) : "";
}

/** The tab title with the count taken off the front, whatever it was. */
export function plainTitle(title: string): string {
  return String(title || "").replace(/^\(\d+\+?\)\s+/, "");
}

/** The tab title for this many unread messages. No unread messages, no count. */
export function titleWithCount(title: string, n: unknown): string {
  const base = plainTitle(title);
  const label = badgeLabel(n);
  return label ? `(${label}) ${base}` : base;
}
