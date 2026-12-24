import { TRPCError } from "@trpc/server";
import { addLink, addDaysYmd, createTask, saveFolder, saveList, type Actor } from "./projects";
import * as db from "../db";

/**
 * Starter lists for a practice (2026-12-23): ready-made lists a workspace can
 * make in one click. Each task has a due day counted from the day the list is
 * made, and may wait on earlier tasks in the same list, so a task that cannot
 * start yet stays off My Day until what it waits on is done. They carry no
 * people: whoever makes the list assigns the tasks.
 */

type StarterTask = { name: string; day: number; waits?: number[]; checklist?: string[] };
export type Starter = { key: string; group: "practice" | "billing" | "hiring"; who: string; name: string; tasks: StarterTask[] };

export const STARTERS: Starter[] = [
  {
    key: "new-client-intake",
    group: "practice",
    who: "Front Desk",
    name: "New Client Intake",
    tasks: [
      { name: "Call the client within one business day", day: 1 },
      { name: "Book the initial intake", day: 1, waits: [0] },
      { name: "Send intake forms", day: 1, waits: [1] },
      { name: "Check insurance benefits", day: 2, waits: [1] },
      { name: "Collect a card on file", day: 2, waits: [1] },
      { name: "Confirm the forms are back", day: 4, waits: [2] },
      { name: "Tell the clinician the chart is ready", day: 5, waits: [3, 4, 5] },
    ],
  },
  {
    key: "client-discharge",
    group: "practice",
    who: "Front Desk",
    name: "Client Discharge",
    tasks: [
      { name: "Confirm the last session with the clinician", day: 1 },
      { name: "Cancel any future appointments", day: 1, waits: [0] },
      { name: "Close open authorizations", day: 2, waits: [0] },
      { name: "Send the discharge letter", day: 3, waits: [0] },
      { name: "Collect the final balance", day: 7, waits: [1] },
    ],
  },
  {
    key: "weekly-front-desk-close",
    group: "practice",
    who: "Front Desk",
    name: "Weekly Front Desk Close",
    tasks: [
      { name: "Confirm next week's sessions", day: 0 },
      { name: "Fill gaps in the schedule", day: 0, waits: [0] },
      { name: "Clear reschedule requests", day: 0 },
      { name: "Follow up on open paperwork", day: 0 },
      { name: "Charge unpaid no show fees", day: 0 },
      { name: "Send the week's summary to the owner", day: 0, waits: [1, 2, 3, 4] },
    ],
  },
  {
    key: "month-end-billing",
    group: "billing",
    who: "Biller",
    name: "Month-End Billing",
    tasks: [
      { name: "File every claim still waiting", day: 1 },
      { name: "Work every denied claim", day: 2 },
      { name: "Post insurance payments", day: 3 },
      { name: "Match payments to the bank deposit", day: 4, waits: [2] },
      { name: "Send balance statements", day: 5, waits: [2] },
      { name: "Charge cards on file for balances due", day: 6, waits: [4] },
      { name: "Review claims older than 30 days", day: 6, waits: [0, 1] },
      { name: "Send the month's numbers to the owner", day: 7, waits: [3, 5, 6] },
    ],
  },
  {
    key: "insurance-credentialing",
    group: "billing",
    who: "Biller",
    name: "Insurance Credentialing",
    tasks: [
      { name: "Gather the provider packet", day: 2, checklist: ["License", "Liability insurance", "W-9", "NPI", "Resume"] },
      { name: "Update and attest in CAQH", day: 4, waits: [0] },
      { name: "List the payers to apply to", day: 4 },
      { name: "Apply to each payer", day: 7, waits: [1, 2] },
      { name: "Follow up with each payer", day: 21, waits: [3] },
      { name: "Follow up again", day: 35, waits: [4] },
      { name: "Record each effective date", day: 60, waits: [4] },
      { name: "Sign and return each contract", day: 60, waits: [4] },
      { name: "Turn on billing for each payer", day: 62, waits: [6, 7] },
    ],
  },
  {
    key: "new-clinician-onboarding",
    group: "hiring",
    who: "Owner",
    name: "New Clinician Onboarding",
    tasks: [
      { name: "Collect license and liability proof", day: 1 },
      { name: "Start the CAQH profile", day: 3, waits: [0] },
      { name: "Submit payer applications", day: 7, waits: [1] },
      { name: "Add the clinician to the booking page", day: 14, waits: [2] },
      { name: "Open the clinician's calendar", day: 14, waits: [2] },
      { name: "Announce the clinician", day: 16, waits: [4] },
    ],
  },
];

/** What the Templates screen shows for each starter: its group, who it is for, and its first steps. */
export function starters() {
  return STARTERS.map((s) => ({ key: s.key, group: s.group, who: s.who, name: s.name, count: s.tasks.length, steps: s.tasks.slice(0, 5).map((t) => t.name) }));
}

/** Makes the list from a starter: tasks dated from the start day, each waiting on what the starter says. */
export async function useStarter(orgId: number, key: string, input: { folderId: number | null; startDate: string }, by: Actor) {
  const s = STARTERS.find((x) => x.key === key);
  if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "That template isn't here anymore." });
  const list = saveList(orgId, { name: s.name, folderId: input.folderId });
  const made: number[] = [];
  for (const t of s.tasks) {
    const row = await createTask(orgId, { listId: list.id, name: t.name, dueDate: addDaysYmd(input.startDate, t.day), checklist: (t.checklist ?? []).map((text) => ({ text, done: false })) }, by);
    made.push(row.id);
  }
  s.tasks.forEach((t, i) => (t.waits ?? []).forEach((w) => addLink(orgId, made[i], made[w], "waits", by)));
  return list;
}

/**
 * Sample projects for a Group Partner practice (2026-12-24): the first time Projects and tasks is opened from
 * LeadDash EHR, the workspace gets a "Sample projects" folder with three of the starters above, so the screen is
 * never empty. Once per workspace, ever: deleting the samples does not bring them back. The tasks are assigned to
 * nobody, so nobody is notified, and they name no client and no staff member.
 */
export const SAMPLE_FOLDER = "Sample projects";
const SAMPLE_KEYS = ["new-client-intake", "month-end-billing", "new-clinician-onboarding"];
const SAMPLES_DONE = "gp-samples";
export async function seedSamples(orgId: number, today: string) {
  if (db.work.setting(orgId, SAMPLES_DONE)) return false;
  // Marked first, so two opens at once cannot both load them.
  db.work.setSetting(orgId, SAMPLES_DONE, today);
  const folder = saveFolder(orgId, { name: SAMPLE_FOLDER, color: "#155c3e" });
  const by: Actor = { type: "system", id: null, name: "LeadDash" };
  for (const key of SAMPLE_KEYS) await useStarter(orgId, key, { folderId: folder.id, startDate: today }, by);
  return true;
}
