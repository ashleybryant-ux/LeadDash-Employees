/**
 * Project Management shown inside LeadDash EHR (2026-12-24).
 *
 * A Group Partner practice opens Projects and tasks in LeadDash EHR and sees
 * this app's own Project Management there, in a frame, with no rail (LeadDash
 * EHR's menu is the app menu) and with the Project Management menu down the
 * side on every screen. The address carries
 * embed=ehr once, when LeadDash EHR opens it; this tab remembers it so every
 * later screen in the frame stays the embedded view. The server lets only
 * LeadDash EHR's own addresses show it in a frame, and only this page.
 */
const KEY = "ld.embed";

function read(): boolean {
  if (typeof window === "undefined") return false;
  let framed = false;
  try {
    framed = window.self !== window.top;
  } catch {
    // A frame whose parent cannot be read is still a frame.
    framed = true;
  }
  // "Open in new tab" in LeadDash EHR: the same view in a tab of its own, marked alone=1 by this server when it opens it.
  if (!framed) {
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get("embed") === "ehr" && q.get("alone") === "1") sessionStorage.setItem(KEY, "ehr-tab");
      return sessionStorage.getItem(KEY) === "ehr-tab";
    } catch {
      return false;
    }
  }
  try {
    if (new URLSearchParams(window.location.search).get("embed") === "ehr") sessionStorage.setItem(KEY, "ehr");
    return sessionStorage.getItem(KEY) === "ehr";
  } catch {
    return new URLSearchParams(window.location.search).get("embed") === "ehr";
  }
}

let on: boolean | null = null;
export function isEmbed(): boolean {
  if (on === null) {
    on = read();
    if (on && typeof document !== "undefined") document.documentElement.classList.add("ld-embed");
  }
  return on;
}
