import React from "react";

export const fmtDay = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

/** A filled or empty circle that says whether a module is finished. */
export function Done({ on }: { on: boolean }) {
  return on ? (
    <span className="tr-done on" role="img" aria-label="Completed">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 12l5 5 11-11" />
      </svg>
    </span>
  ) : (
    <span className="tr-done" role="img" aria-label="Not finished" />
  );
}

export function Bar({ percent }: { percent: number }) {
  return (
    <span className="tr-bar" role="img" aria-label={`${percent}% complete`}>
      <i style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </span>
  );
}

/** A ring with the percent in the middle, for the hero. */
export function Ring({ percent, size = 92 }: { percent: number; size?: number }) {
  const p = Math.max(0, Math.min(100, percent));
  return (
    <span className="tr-ring" style={{ width: size, height: size }} role="img" aria-label={`${p}% complete`}>
      <svg viewBox="0 0 42 42" width={size} height={size} aria-hidden="true">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="5" />
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="#8fd3b6" strokeWidth="5" strokeDasharray={`${p} ${100 - p}`} strokeDashoffset="25" />
      </svg>
      <b>{p}%</b>
    </span>
  );
}

export const COLORS = ["#0d3b2e", "#1d4e89", "#b4472b", "#6b3fa0", "#0b6e7a", "#8a4b08", "#3f4e48"];
