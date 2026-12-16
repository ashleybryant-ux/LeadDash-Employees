import React from "react";
import { badgeLabel, titleWithCount, unreadCount } from "@shared/tabBadge";
import { useUnreadElsewhere } from "./ui";

/**
 * New team chat messages, shown outside the page: a red dot on the tab icon,
 * the unread count in front of the tab title, and the same count on the app
 * icon when LeadDash Employees is installed (Add to Dock, or a phone's home
 * screen). All three clear when the messages are read.
 *
 * Safari keeps the tab icon it loaded and ignores a change, so the title and
 * the app icon are what a person sees there. Nothing here asks for a
 * permission: the app icon's count shows where the browser allows it.
 */

const DOT = "#E11D2A";

/** The page's own icon with a red dot in the top corner, as an image address. Null when it cannot be drawn. */
function dotted(icon: HTMLImageElement): string | null {
  try {
    const size = 64;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const g = c.getContext("2d");
    if (!g) return null;
    g.drawImage(icon, 0, 0, size, size);
    g.beginPath();
    g.arc(size - 15, 15, 15, 0, Math.PI * 2);
    g.fillStyle = "#FFFFFF";
    g.fill();
    g.beginPath();
    g.arc(size - 15, 15, 11, 0, Math.PI * 2);
    g.fillStyle = DOT;
    g.fill();
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

function iconLink(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

export function TabBadge() {
  const { total } = useUnreadElsewhere();
  const n = unreadCount(total);
  const plain = React.useRef<string | null>(null);
  const withDot = React.useRef<string | null>(null);
  const totalRef = React.useRef(n);
  totalRef.current = n;

  /* Draw the dotted icon once, from the icon the page shipped with. */
  React.useEffect(() => {
    const link = iconLink();
    if (!link) return;
    plain.current = link.getAttribute("href");
    const img = new Image();
    img.onload = () => {
      withDot.current = dotted(img);
      if (withDot.current && unreadCount(totalRef.current) > 0) link.setAttribute("href", withDot.current);
    };
    img.src = link.href;
    return () => {
      if (plain.current) link.setAttribute("href", plain.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    document.title = titleWithCount(document.title, n);
    const link = iconLink();
    if (link) {
      const want = n > 0 ? withDot.current : plain.current;
      if (want && link.getAttribute("href") !== want) link.setAttribute("href", want);
    }
    const nav = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    try {
      if (n > 0 && nav.setAppBadge) void nav.setAppBadge(n).catch(() => null);
      else if (n === 0 && nav.clearAppBadge) void nav.clearAppBadge().catch(() => null);
    } catch {
      /* A browser that refuses the count still gets the title. */
    }
  }, [n]);

  /* Signing out leaves a clean tab. */
  React.useEffect(() => () => {
    document.title = titleWithCount(document.title, 0);
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    try { if (nav.clearAppBadge) void nav.clearAppBadge().catch(() => null); } catch { /* nothing to clear */ }
  }, []);

  return <span hidden data-testid="tab-badge" data-unread={badgeLabel(n)} />;
}
