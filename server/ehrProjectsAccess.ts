import * as db from "./db";

/**
 * WHO ON A PRACTICE'S STAFF MAY OPEN PROJECT MANAGEMENT (2026-12-24)
 *
 * A Group Partner practice's administrators choose, in LeadDash EHR (Settings,
 * Team, Projects and tasks), which staff may open Projects and tasks. Those
 * people arrive here from LeadDash EHR as staff: they get the "chat" role (no
 * AI employees), and Project Management opens for them only while their email
 * is on the practice's list. LeadDash EHR's server sends the list with every
 * open and again each time an administrator saves it, so a person taken off
 * is refused here at once, whatever sign-in they still hold.
 *
 * The chat role alone opens only Team chat, as it always has. Owners, admins
 * and members are never on the list: it is only about staff who came in
 * through LeadDash EHR's door.
 */
const KEY = "ehr-projects-access";
const low = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** The list as kept, or null when LeadDash EHR has never sent one for this workspace. */
export function listFor(orgId: number): string[] | null {
  try {
    const raw = db.work.setting(orgId, KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return Array.isArray(v?.emails) ? (v.emails as unknown[]).map(low).filter(Boolean) : null;
  } catch {
    return null;
  }
}

/** Keeps the list LeadDash EHR sent. Emails only; 2,000 at most. */
export function setFor(orgId: number, emails: unknown): string[] {
  const list = Array.from(new Set((Array.isArray(emails) ? emails : []).map(low).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e)))).slice(0, 2000);
  db.work.setSetting(orgId, KEY, JSON.stringify({ emails: list, at: new Date().toISOString() }));
  return list;
}

/** Whether a staff (chat role) person is on the practice's list. Nobody is until LeadDash EHR has sent one. */
export function onList(orgId: number, email: unknown): boolean {
  const list = listFor(orgId);
  return list !== null && list.includes(low(email));
}
