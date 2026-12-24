/** Who may show Content Studio's page in a frame: the LeadDash platform (white-label and app hosts) and this app. */
export const STUDIO_FRAMES = "frame-ancestors 'self' https://*.leaddash.io https://*.gohighlevel.com https://*.leadconnectorhq.com https://*.msgsndr.com";

/**
 * Who may show Project Management in a frame (2026-12-24): LeadDash EHR's own addresses, for Projects and tasks on a
 * Group Partner practice's screen. Only that page and the sign-in that leads to it; every other page still refuses a frame.
 * EHR_FRAME_ORIGINS replaces the list (space separated) without a code change.
 */
export const EHR_FRAMES = "frame-ancestors 'self' " + (process.env.EHR_FRAME_ORIGINS || "https://ehr.leaddash.io https://app.leaddash.io").split(/\s+/).filter((o) => /^https:\/\/[a-z0-9.-]+$/i.test(o)).join(" ");
/** The header a page answers with, by its path: who may frame it. */
export function frameHeader(path: string): [string, string] {
  // A stored file is previewed in a frame by this app, which may itself be sitting inside LeadDash EHR.
  if (path.startsWith("/files/")) return ["Content-Security-Policy", EHR_FRAMES];
  if (path === "/studio" || path.startsWith("/studio/")) return ["Content-Security-Policy", STUDIO_FRAMES];
  if (path === "/projects" || path === "/from-ehr") return ["Content-Security-Policy", EHR_FRAMES];
  return ["X-Frame-Options", "DENY"];
}
