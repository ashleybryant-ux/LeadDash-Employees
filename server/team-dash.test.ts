import { describe, expect, it, vi } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as ehr from "./ehr";
import * as day from "./work/ehrDay";
import { dashboard } from "./work/pjRespDash";
import { pingsFor } from "./notify";

const MONDAY = "2026-12-21";
const at = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00-06:00`);
const base = (desk: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ generatedAt: new Date().toISOString(), practice: "Juniper Row Therapy", claims: [], unpaid: [], balances: [], eligibility: [], paperwork: [], appointments: [], lapsed: [], docs: [], totals: {}, desk: { today: MONDAY, toFile: [], sessions: [], fees: [], ...desk }, ...more });

/** A practice workspace with LeadDash EHR connected and Dana working the LeadDash EHR Tasks. */
async function practice(slug: string) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  await me.organizations.update({ id: ws.orgId, orgType: "healthcare" });
  await db.updateOrganization(ws.orgId, { timezone: "America/Chicago" } as never);
  const dana = await makeUser(`dana@${slug}.test`, "user", "Dana Ruiz");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
  const snap = base(
    { toFile: [{ id: "ch1", name: "Jordan Marsh", initials: "JM", dos: "2026-12-18", payer: "Aetna", url: "https://ehr.leaddash.io/insurance?tab=to-bill" }] },
    { claims: [{ id: "c1", name: "Luis Reyes", initials: "LR", status: "denied", dos: "2026-12-10", payer: "Aetna", reason: "Missing modifier", url: "https://ehr.leaddash.io/insurance?claim=c1" }] }
  );
  vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
    if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Juniper Row Therapy", locationId: "loc_1" };
    if (url.includes("/api/employees/snapshot")) return snap;
    throw new Error(`not stubbed: ${url}`);
  });
  await me.ehr.connect({ organizationId: ws.orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
  await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: dana.id, watchUserId: null, times: {} });
  return { ...ws, me, dana };
}

describe("Team Responsibilities: status of LeadDash EHR Tasks", () => {
  it("reads each task as done, due or past due with counts only, keeps the time it was done, and tells the owner about a missed day", async () => {
    const { orgId, owner, dana } = await practice("dash-ehr");
    // 9:00 AM Monday: one claim to file (due 10:00 AM), one denied claim (due 2:00 PM), nothing to charge.
    let st = await day.statusFor(orgId, at(MONDAY, "09:00"));
    expect(st.rows.file).toEqual({ state: "open", text: "Due 10:00 AM", detail: "1 to file" });
    expect(st.rows.charge).toEqual({ state: "done", text: "Done", detail: "Nothing waiting" });
    expect(st.rows.weekend).toEqual({ state: "off", text: "Not due today", detail: "" });
    expect(JSON.stringify(st)).not.toMatch(/Jordan|Marsh|Luis|Reyes/);
    await day.ehrDayTick(orgId, at(MONDAY, "09:05"));

    // Dana marks File Claims complete at 9:30 AM; the denied claim is still open at 2:30 PM.
    await day.setCardDone(orgId, dana.id, "file", true, at(MONDAY, "09:30"));
    st = await day.statusFor(orgId, at(MONDAY, "14:30"));
    expect(st.rows.file).toMatchObject({ state: "done", text: "Done 9:30 AM" });
    expect(st.rows.denied).toEqual({ state: "late", text: "Past due", detail: "1 to fix" });
    expect(st.late).toBe(1);
    expect(st.done).toBe(st.total - 1);
    await day.ehrDayTick(orgId, at(MONDAY, "14:35"));

    // The owner's page carries the same reading, and the setting defaults to telling them.
    const s = await day.settings(orgId, at(MONDAY, "14:30"));
    expect(s.tell).toBe("missed");
    expect(s.today).toEqual({ done: st.done, total: st.total });
    expect(s.timeRows.find((r) => r.key === "denied")?.today).toMatchObject({ state: "late" });

    // Tuesday just after midnight: Monday is closed, and the owner (not Dana) hears what was missed, once.
    const before = pingsFor(dana.id, 0).pings.length;
    await day.ehrDayTick(orgId, at("2026-12-22", "00:10"));
    await day.ehrDayTick(orgId, at("2026-12-22", "00:20"));
    const mine = pingsFor(owner.id, 0).pings.filter((p) => p.title.startsWith("Missed:"));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ title: "Missed: 1 LeadDash EHR task", body: "Dana didn't complete Fix Denied Claims on Dec 21, 2026." });
    expect(pingsFor(dana.id, 0).pings.filter((p) => p.title.startsWith("Missed:")).length).toBe(0);
    expect(pingsFor(dana.id, 0).pings.length).toBeGreaterThanOrEqual(before);
    const days = day.daysFor(orgId, MONDAY, MONDAY, "America/Chicago");
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day: MONDAY, by: dana.id, closed: true });
    expect(days[0].due - days[0].done).toBe(1);

    // The Dashboard on Tuesday, this week: Monday's day is counted for Dana, with one missed.
    const d = await dashboard(owner.id, "week", at("2026-12-22", "09:00"));
    const p = d.people.find((x) => x.userId === dana.id)!;
    expect(p.missed).toBe(1);
    expect(d.columns[0]).toMatchObject({ key: MONDAY, future: false });
    expect(p.bars[0]).toEqual({ due: days[0].due, done: days[0].done });
    expect(JSON.stringify(d)).not.toMatch(/Jordan|Marsh|Luis|Reyes/);
  });

  it("stays quiet about a missed day when Tell Me is No", async () => {
    const { orgId, owner, dana, me } = await practice("dash-ehr-quiet");
    await me.pj.saveEhrSetup({ organizationId: orgId, userId: dana.id, watchUserId: null, times: {}, tell: "none" });
    await day.ehrDayTick(orgId, at(MONDAY, "16:00"));
    await day.ehrDayTick(orgId, at("2026-12-22", "00:10"));
    expect(pingsFor(owner.id, 0).pings.filter((p) => p.title.startsWith("Missed:"))).toHaveLength(0);
  });
});

describe("Team Responsibilities: Dashboard", () => {
  it("counts each person's daily responsibilities for the workspaces the viewer runs, and nobody else's", async () => {
    const ws = await makeWorkspace("dash-resp");
    const other = await makeWorkspace("dash-resp-other");
    const me = caller(ws.owner);
    const marcus = await makeUser("marcus@dash-resp.test", "user", "Marcus Bell");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: marcus.id, role: "member" });
    const row = { orgId: ws.orgId, taskId: null, userId: marcus.id, goalType: "check" as const, count: 1, source: null, days: [0, 1, 2, 3, 4, 5, 6], dueBy: "17:00", remindAt: null, tell: "missed" as const };
    await me.pj.saveTeam({ rows: [{ ...row, name: "Calls Booked" }, { ...row, name: "Inbox Cleared" }] });

    let d = await me.pj.teamDash({ range: "week" });
    let p = d.people.find((x) => x.userId === marcus.id)!;
    expect(p).toMatchObject({ orgId: ws.orgId, name: "Marcus Bell", today: { done: 0, total: 2 }, due: 2, done: 0, missed: 0 });
    expect(p.tasks.map((t) => t.name).sort()).toEqual(["Calls Booked", "Inbox Cleared"]);

    const t = db.work.tasks.all(ws.orgId).find((x) => x.name === "Calls Booked")!;
    await caller(marcus).pj.update({ organizationId: ws.orgId, id: t.id, patch: { status: "complete" } });
    d = await me.pj.teamDash({ range: "today" });
    p = d.people.find((x) => x.userId === marcus.id)!;
    expect(p.today).toEqual({ done: 1, total: 2 });
    expect(p.tasks.find((x) => x.name === "Calls Booked")).toMatchObject({ state: "done", text: "Done" });
    expect(d.columns).toEqual([]);
    const week = await me.pj.teamDash({ range: "week" });
    expect(week.people.find((x) => x.userId === marcus.id)).toMatchObject({ due: 2, done: 1, onTime: 1 });
    expect(week.columns.filter((c) => c.today)).toHaveLength(1);

    // A member sees nothing here, and neither does another workspace's owner.
    expect((await caller(marcus).pj.teamDash({ range: "week" })).people).toEqual([]);
    expect((await caller(other.owner).pj.teamDash({ range: "week" })).people.some((x) => x.orgId === ws.orgId)).toBe(false);
  });
});
