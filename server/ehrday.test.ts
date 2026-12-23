import { describe, expect, it, vi } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as ehr from "./ehr";
import * as day from "./work/ehrDay";
import { pingsFor } from "./notify";

const at = (ymd: string, hm: string) => `${ymd}T${hm}:00-06:00`;
const chart = (id: string, tab = "") => `https://ehr.leaddash.io/patients/${id}${tab ? `?tab=${tab}` : ""}`;
const session = (id: string, patientId: string, name: string, ymd: string, hm: string, x: Record<string, unknown> = {}) => ({
  id, patientId, name, initials: name.split(" ").map((w) => w[0]).join(""), day: ymd, start: at(ymd, hm), end: null, clinician: "Ashley Bryant", clinicianEmail: "", pay: "insurance", payer: "Aetna",
  dueKind: "copay", dueCents: 3000, balanceCents: 0, paidTodayCents: 0, card: "Visa ending 4417", lastChecked: null, benefits: null, url: chart(patientId), billingUrl: chart(patientId, "billing"), insuranceUrl: chart(patientId, "insurance"), ...x,
});

/** A practice workspace with LeadDash EHR connected, Ashley as the owner and Angela working the list. */
async function setup(slug: string, snapshot: Record<string, unknown>) {
  const ws = await makeWorkspace(slug);
  const me = caller(ws.owner);
  await db.updateUser(ws.owner.id, { name: "Ashley Bryant" } as never);
  await me.organizations.update({ id: ws.orgId, orgType: "healthcare" });
  await db.updateOrganization(ws.orgId, { timezone: "America/Chicago" } as never);
  const angela = await makeUser(`angela@${slug}.test`, "user", "Angela St. Ville");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: angela.id, role: "member" });
  const other = await makeUser(`other@${slug}.test`, "user", "Dana Front");
  await db.addOrganizationMember({ organizationId: ws.orgId, userId: other.id, role: "member" });
  let snap = snapshot;
  vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
    if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
    if (url.includes("/api/employees/snapshot")) return snap;
    throw new Error(`not stubbed: ${url}`);
  });
  await me.ehr.connect({ organizationId: ws.orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
  const read = async (next: Record<string, unknown>) => {
    snap = next;
    await ehr.refresh(ws.orgId);
  };
  await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: angela.id, watchUserId: null, times: {} });
  return { ...ws, me, angela, other, them: caller(angela), read };
}

const MONDAY = "2026-12-21";
const base = (desk: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ generatedAt: new Date().toISOString(), practice: "Legacy Family Services", claims: [], unpaid: [], balances: [], eligibility: [], paperwork: [], appointments: [], lapsed: [], docs: [], totals: {}, desk: { today: MONDAY, toFile: [], sessions: [], fees: [], ...desk }, ...more });

describe("LeadDash EHR tasks on My Day", () => {
  it("fills the day of the person who works them, in order, with due times, and nobody else's", async () => {
    const snap = base(
      {
        toFile: [{ id: "ch1", name: "Jordan Marsh", initials: "JM", dos: "2026-12-18", payer: "Aetna", url: "https://ehr.leaddash.io/insurance?tab=to-bill" }],
        sessions: [
          session("a1", "p1", "Dana King", MONDAY, "09:00"),
          session("a2", "p2", "Luis Reyes", MONDAY, "14:00", { pay: "self_pay", payer: "", dueKind: "self_pay", dueCents: 15000, card: null }),
          session("a3", "p3", "Paid Already", MONDAY, "15:00", { paidTodayCents: 3000 }),
          session("a4", "p4", "Tasha Ward", "2026-12-22", "09:00", { lastChecked: "2026-06-02" }),
          session("a5", "p5", "Renee Tate", "2026-12-22", "14:00", { lastChecked: "2026-12-15", benefits: "Coverage not active" }),
          session("a6", "p6", "Fresh Check", "2026-12-23", "10:00", { lastChecked: "2026-12-10" }),
          session("a7", "p7", "Next Week", "2026-12-24", "10:00"),
        ],
        fees: [{ id: "f1", name: "Priya Shah", initials: "PS", kind: "No Show", dos: "2026-12-18", cents: 7500, card: null, url: chart("p8", "billing") }],
      },
      {
        claims: [{ id: "c9", name: "Renee Tate", initials: "RT", dos: "2026-12-09", payer: "Aetna", status: "denied", reason: "CO-4: Missing modifier", fix: "", amountCents: 15000, url: "https://ehr.leaddash.io/insurance?tab=claims&claim=c9", at: "" }],
        paperwork: [
          { id: "w1", name: "Marcus Lee", initials: "ML", what: "Release of Information", sent: "2026-12-10", due: null, status: "overdue", daysOut: 11, url: chart("p9", "forms") },
          { id: "w2", name: "Tasha Ward", initials: "TW", what: "Intake Questionnaire", packet: "Your paperwork", sent: "2026-12-14", due: null, status: "sent", daysOut: 7, url: chart("p4", "forms") },
        ],
        appointments: [
          { id: "e1", kind: "reschedule_requested", name: "Priya Shah", initials: "PS", clinician: "Ashley Bryant", start: at("2026-12-23", "13:00"), reason: "", at: "", url: chart("p8") },
          { id: "e2", kind: "booked", name: "Someone New", initials: "SN", clinician: "", start: at("2026-12-23", "13:00"), reason: "", at: "", url: chart("p10") },
        ],
        unpaid: [{ payer: "Aetna", count: 3, oldest: "2026-11-02", amountCents: 45000, status: "", url: "https://ehr.leaddash.io/insurance?tab=claims&status=submitted" }],
      },
    );
    const { orgId, angela, other, owner } = await setup("ehrday-cards", snap);
    // Monday 9:40 AM Central.
    const now = new Date("2026-12-21T15:40:00Z");
    const mine = await day.forHome(orgId, angela.id, "show", now);
    expect(mine.cards.map((c) => [c.key, c.count, c.dueText, c.late])).toEqual([
      ["charge", 2, "8:30 AM", true],
      ["resched", 1, "9:00 AM", true],
      ["file", 1, "10:00 AM", false],
      ["benefits", 2, "11:00 AM", false],
      ["paperwork", 2, "12:00 PM", false],
      ["fees", 1, "1:00 PM", false],
      ["denied", 1, "2:00 PM", false],
      ["calendar", 1, "3:00 PM", false],
      ["unpaid", 1, "5:00 PM", false],
    ]);
    const card = (k: string) => mine.cards.find((c) => c.key === k)!;
    expect(card("charge").lines.map((l) => [l.title, l.sub, l.alert])).toEqual([
      ["Charge Dana King", "9:00 AM · Copay $30.00 · Visa ending 4417", null],
      ["Charge Luis Reyes", "2:00 PM · Self-pay $150.00", "No card on file"],
    ]);
    expect(card("file").lines[0]).toMatchObject({ title: "File claim for Jordan Marsh", sub: "Session Dec 18, 2026 · Aetna", open: "Open Claims" });
    expect(card("benefits").lines.map((l) => [l.title, l.sub, l.alert, l.done])).toEqual([
      ["Check benefits for Tasha Ward", "Session Dec 22, 2026 · Aetna · Last checked Jun 2, 2026", null, null],
      ["Check benefits for Renee Tate", "Session Dec 22, 2026 · Aetna", "Coverage not active", null],
    ]);
    // Soonest session first; the form by its own name with its packet.
    expect(card("paperwork").lines.map((l) => [l.title, l.sub])).toEqual([
      ["Follow up with Tasha Ward", "Intake Questionnaire (in Your paperwork) · Sent Dec 14, 2026 · 7 days out · Session Dec 22, 2026"],
      ["Follow up with Marcus Lee", "Release of Information · Sent Dec 10, 2026 · 11 days out"],
    ]);
    expect(card("fees").lines[0]).toMatchObject({ title: "Charge no show fee for Priya Shah", sub: "No Show · Session Dec 18, 2026 · Fee $75.00", alert: "No card on file" });
    expect(card("denied").lines[0].title).toBe("Fix denied claim for Renee Tate");
    expect(card("resched").lines[0]).toMatchObject({ title: "Priya Shah asked to reschedule", sub: "Session Dec 23, 2026 at 1:00 PM", done: "Handled" });
    expect(card("unpaid")).toMatchObject({ section: "week" });
    // Tuesday's calendar: 9:00 AM, then open from 10:00 AM until 2:00 PM.
    expect(card("calendar").sched).toEqual([{ label: "Ashley · Tuesday, Dec 22, 2026", rows: [{ time: "9:00 AM", text: "Tasha Ward", gap: false }, { time: "10:00 AM", text: "Open until 2:00 PM · 4 hours", gap: true }, { time: "2:00 PM", text: "Renee Tate", gap: false }] }]);
    expect(card("calendar")).toMatchObject({ canAsk: true, done: false, note: "Ask Ashley to complete this task." });
    // Initials for a person who chose them; nobody else on the team gets the cards.
    expect((await day.forHome(orgId, angela.id, "initial", now)).cards[0].lines[0].title).toBe("Charge D. King");
    expect((await day.forHome(orgId, other.id, "show", now)).cards).toEqual([]);
    expect((await day.forHome(orgId, owner.id, "show", now)).cards).toEqual([]);
    // The owner's Home shows her cards under her name, to look at only; nobody else on the team gets that either.
    const boss = await day.forHome(orgId, owner.id, "show", now);
    expect(boss.team).toMatchObject({ name: "Angela St. Ville" });
    expect(boss.team!.cards.map((c) => c.key)).toEqual(mine.cards.map((c) => c.key));
    expect(boss.team!.cards.every((c) => !c.canAsk && !c.canComplete && c.lines.every((l) => !l.done && !l.remove))).toBe(true);
    expect((await day.forHome(orgId, other.id, "show", now)).team).toBeNull();
    expect(mine.team).toBeNull();
    // Saturday: she doesn't work weekends.
    expect((await day.forHome(orgId, angela.id, "show", new Date("2026-12-26T15:40:00Z"))).cards).toEqual([]);
    // Checking a line off keeps it in the card for the day, checked, under what is left; Handled is for good. Someone else on the team can't.
    await day.setLineAside(orgId, angela.id, "paperwork", "w1", now);
    await day.setLineAside(orgId, angela.id, "resched", "e1", now);
    await expect(day.setLineAside(orgId, other.id, "paperwork", "w2", now)).rejects.toThrow("These tasks belong to someone else.");
    const after = await day.forHome(orgId, angela.id, "show", now);
    expect(after.cards.find((c) => c.key === "paperwork")).toMatchObject({ count: 1, done: false, lines: [{ id: "w2", check: true, checked: false }, { id: "w1", check: true, checked: true }] });
    // Unchecking puts it back.
    await day.setLineAside(orgId, angela.id, "paperwork", "w1", now, false, true);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "paperwork")).toMatchObject({ count: 2, lines: [{ id: "w2", checked: false }, { id: "w1", checked: false }] });
    await day.setLineAside(orgId, angela.id, "paperwork", "w1", now);
    expect(after.cards.some((c) => c.key === "resched")).toBe(false);
    const tuesday = await day.forHome(orgId, angela.id, "show", new Date("2026-12-22T15:40:00Z"));
    expect(tuesday.cards.find((c) => c.key === "paperwork")!.count).toBe(2);
    expect(tuesday.cards.some((c) => c.key === "resched")).toBe(false);
    // Every line can be checked off (today) or removed (for good); a card has Mark Complete and Reopen; the calendar check never completes that way.
    expect(after.cards.find((c) => c.key === "file")).toMatchObject({ canComplete: true, manual: false, lines: [{ check: true, checked: false, done: null, remove: true }] });
    await day.setLineAside(orgId, angela.id, "fees", "f1", now);
    await day.setLineAside(orgId, angela.id, "denied", "c9", now, true);
    await day.setCardDone(orgId, angela.id, "file", true, now);
    await expect(day.setCardDone(orgId, other.id, "file", false, now)).rejects.toThrow("These tasks belong to someone else.");
    await expect(day.setCardDone(orgId, angela.id, "calendar", true, now)).rejects.toThrow("Ask about the gaps to complete the calendar check.");
    const marked = await day.forHome(orgId, angela.id, "show", now);
    expect(marked.cards.find((c) => c.key === "file")).toMatchObject({ done: true, manual: true, canComplete: false, late: false, count: 1 });
    // With its only line checked the card is complete and still there to look at; a removed line takes its card with it.
    expect(marked.cards.find((c) => c.key === "fees")).toMatchObject({ done: true, count: 0, canComplete: false, lines: [{ checked: true }] });
    expect(marked.cards.some((c) => c.key === "denied")).toBe(false);
    const next = await day.forHome(orgId, angela.id, "show", new Date("2026-12-22T15:40:00Z"));
    expect(next.cards.find((c) => c.key === "file")).toMatchObject({ done: false, manual: false });
    expect(next.cards.some((c) => c.key === "fees")).toBe(true);
    expect(next.cards.some((c) => c.key === "denied")).toBe(false);
    await day.setCardDone(orgId, angela.id, "file", false, now);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "file")).toMatchObject({ done: false, canComplete: true });
    // At a card's time she hears it is due, once, with a count and no client's name.
    const before = pingsFor(angela.id, 0).pings.length;
    await day.ehrDayTick(orgId, now);
    await day.ehrDayTick(orgId, now);
    const sent = pingsFor(angela.id, 0).pings.slice(before);
    expect(sent.map((p) => [p.title, p.body])).toEqual([["Charge Today's Sessions is due now", "2 to charge."]]);
  });

  it("asks about a gap, takes Move Them or Leave It, and on a Friday covers the weekend and its sessions to charge", async () => {
    const FRI = "2027-01-08";
    const snap = base({
      today: FRI,
      sessions: [
        session("s1", "p1", "Dana King", "2027-01-09", "09:00", { end: at("2027-01-09", "09:50") }),
        session("s2", "p2", "Luis Reyes", "2027-01-09", "14:00"),
        session("s3", "p3", "Other Client", "2027-01-09", "11:00", { clinician: "Someone Else" }),
        session("s4", "p4", "Monday Client", "2027-01-11", "10:00"),
      ],
    });
    const { orgId, angela, owner, other, them, me } = await setup("ehrday-ask", snap);
    // Friday 10:42 AM Central.
    const now = new Date("2027-01-08T16:42:00Z");
    const cards = (await day.forHome(orgId, angela.id, "show", now)).cards;
    const cal = cards.find((c) => c.key === "calendar")!;
    expect(cal).toMatchObject({ name: "Check the Weekend Calendar", dueText: "12:00 PM", count: 1, canAsk: true });
    expect(cal.sched!.map((s) => s.label)).toEqual(["Ashley · Saturday, Jan 9, 2027", "Ashley · Sunday, Jan 10, 2027", "Ashley · Monday, Jan 11, 2027"]);
    expect(cal.sched![1].rows).toEqual([{ time: "", text: "No sessions", gap: false }]);
    // Saturday's sessions are charged on Friday, under their own day.
    const charge = cards.find((c) => c.key === "charge")!;
    expect(charge.name).toBe("Charge Sessions Through Sunday");
    expect(charge.lines.map((l) => [l.title, l.group])).toEqual([["Charge Dana King", "Sessions on Saturday, Jan 9, 2027"], ["Charge Other Client", "Sessions on Saturday, Jan 9, 2027"], ["Charge Luis Reyes", "Sessions on Saturday, Jan 9, 2027"]]);
    // Only the person who works the list (or an owner or admin) asks.
    await expect(day.askAboutGaps(orgId, { id: other.id, name: "Dana Front" }, now)).rejects.toThrow("These tasks belong to someone else.");
    const before = pingsFor(owner.id, 0).pings.length;
    await day.askAboutGaps(orgId, { id: angela.id, name: "Angela St. Ville" }, now);
    const ping = pingsFor(owner.id, 0).pings.slice(before)[0];
    expect(ping.title).toBe("Angela St. Ville asks: move clients on Saturday?");
    expect(`${ping.title} ${ping.body}`).not.toMatch(/Luis|Reyes|Dana King/);
    await expect(day.askAboutGaps(orgId, { id: angela.id, name: "Angela St. Ville" }, now)).rejects.toThrow("Ashley was already asked today.");
    // Ashley sees the question on her own My Day; Angela's card waits.
    const hers = await day.forHome(orgId, owner.id, "show", now);
    expect(hers.toAnswer).toMatchObject({ name: "Move Saturday Clients?", by: "Angela St. Ville", offers: ["Luis Reyes: Offer Saturday at 10:00 AM instead of 2:00 PM"] });
    expect(hers.toAnswer!.sched).toHaveLength(1);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "calendar")).toMatchObject({ done: false, canAsk: false, note: "Waiting on Ashley." });
    await expect(day.answerGaps(orgId, { id: other.id, name: "Dana Front" }, "move", now)).rejects.toThrow("This question is for someone else.");
    await day.answerGaps(orgId, { id: owner.id, name: "Ashley Bryant" }, "move", now);
    expect((await day.forHome(orgId, owner.id, "show", now)).toAnswer).toBeNull();
    const moved = (await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "calendar")!;
    expect(moved).toMatchObject({ done: false });
    expect(moved.ask).toMatchObject({ answer: "move", reach: [{ title: "Reach out to Luis Reyes", sub: "Offer Saturday at 10:00 AM instead of 2:00 PM", done: false }] });
    // A person who chose initials sees the reach-out that way too.
    expect((await day.forHome(orgId, angela.id, "initial", now)).cards.find((c) => c.key === "calendar")!.ask!.reach[0].title).toBe("Reach out to L. Reyes");
    await day.reachDone(orgId, angela.id, moved.ask!.reach[0].id, now);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "calendar")).toMatchObject({ done: true });
    // The first opening of a card is when it was started; the Dashboard reads it back with the time it was completed.
    await day.startCard(orgId, owner.id, "charge", now);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "charge")!.startedAt).toBeNull();
    await day.startCard(orgId, angela.id, "charge", now);
    await day.startCard(orgId, angela.id, "charge", new Date(now.getTime() + 60_000));
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "charge")!.startedAt).toBe(now.toISOString());
    expect((await day.statusFor(orgId, now)).tasks.find((t) => t.ehr === "charge")).toMatchObject({ startedAt: now.toISOString(), completedAt: null });
    await day.ehrDayTick(orgId, now);
    expect((await day.statusFor(orgId, now)).tasks.find((t) => t.name === "Check the Weekend Calendar")).toMatchObject({ state: "done" });
    expect((await day.statusFor(orgId, now)).tasks.find((t) => t.name === "Check the Weekend Calendar")!.completedAt).toBeTruthy();
    // The Dashboard lists what is waiting under a task, for an owner or admin only, named the way that person chose.
    const st = await day.statusFor(orgId, now);
    expect(st.tasks.find((t) => t.name === "Charge Sessions Through Sunday" || t.name === "Charge Today's Sessions")).toMatchObject({ ehr: "charge" });
    const items = await day.itemsFor(orgId, "initial", now);
    expect(items.find((c) => c.key === "charge")!.lines[0]).toMatchObject({ title: "Charge D. King", open: "Open Client" });
    expect(items.find((c) => c.key === "calendar")!.sched).toHaveLength(3);
    expect((await me.pj.ehrItems({ organizationId: orgId })).some((c) => c.key === "charge")).toBe(true);
    await expect(them.pj.ehrItems({ organizationId: orgId })).rejects.toThrow("Only an owner or admin can see this.");
    // An ordinary task: Start keeps the time once, and it stays when the task is completed.
    const list = await me.pj.saveList({ organizationId: orgId, name: "Front Desk", folderId: null });
    const real = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const t = await me.pj.create({ organizationId: orgId, listId: list.id, name: "Post Insurance Payments", dueDate: real, assignees: [{ type: "user", id: angela.id, name: "Angela St. Ville" }] });
    await them.pj.start({ organizationId: orgId, id: t.id });
    const first = db.work.tasks.get(orgId, t.id)!.startedAt;
    expect(first).toBeTruthy();
    await them.pj.start({ organizationId: orgId, id: t.id });
    expect(db.work.tasks.get(orgId, t.id)!.startedAt).toEqual(first);
    expect((await them.pj.home({ organizationId: orgId })).todayTasks.find((x) => x.id === t.id)).toMatchObject({ startedAt: new Date(first!).toISOString(), closed: false });
    // Through the app: the cards come with Home, and only an owner or admin changes the setup.
    const h = await them.pj.home({ organizationId: orgId });
    expect(h.ehr).toHaveProperty("cards");
    await expect(them.pj.saveEhrSetup({ organizationId: orgId, userId: angela.id, watchUserId: null, times: {} })).rejects.toThrow("Only an owner or admin can change this.");
    const s = await me.pj.saveEhrSetup({ organizationId: orgId, userId: angela.id, watchUserId: owner.id, times: { file: "09:30" } });
    expect(s).toMatchObject({ userName: "Angela St. Ville", watchName: "Ashley Bryant" });
    expect(s.timeRows.find((r) => r.key === "file")!.text).toBe("9:30 AM");
    expect((await me.pj.ehrSetup()).map((x) => x.orgId)).toContain(orgId);
    // A practice workspace that has not connected LeadDash EHR still shows the section, saying so.
    const bare = await makeWorkspace("ehrday-bare");
    await caller(bare.owner).organizations.update({ id: bare.orgId, orgType: "healthcare" });
    expect(await caller(bare.owner).pj.ehrSetup()).toMatchObject([{ orgId: bare.orgId, connected: false, userName: null }]);
    // Its owner's Home says why there is nothing to show (on a weekday).
    expect((await day.forHome(bare.orgId, bare.owner.id, "show", now)).team).toMatchObject({ state: "notConnected", cards: [] });
    // Each business keeps its own: asked for one workspace, only that one comes back, and never one the person doesn't run.
    await db.addOrganizationMember({ organizationId: bare.orgId, userId: owner.id, role: "admin" });
    expect((await me.pj.ehrSetup()).map((x) => x.orgId).sort()).toEqual([orgId, bare.orgId].sort());
    expect((await me.pj.ehrSetup({ organizationId: orgId })).map((x) => x.orgId)).toEqual([orgId]);
    expect((await me.pj.team({ organizationId: bare.orgId })).workspaces.map((w) => w.orgId)).toEqual([bare.orgId]);
    expect((await me.pj.teamDash({ range: "today", organizationId: orgId })).people.every((p) => p.orgId === orgId)).toBe(true);
    expect((await them.pj.ehrSetup({ organizationId: orgId }))).toEqual([]);
    // A task turned off on Team Responsibilities leaves My Day.
    const off = await me.pj.saveEhrSetup({ organizationId: orgId, userId: angela.id, watchUserId: owner.id, times: {}, off: ["charge"] });
    expect(off.timeRows.find((r) => r.key === "charge")!.on).toBe(false);
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.some((c) => c.key === "charge")).toBe(false);
  });

  it("with no gap the calendar check is complete on its own, and an older LeadDash EHR with no work list shows what it can", async () => {
    const { orgId, angela, read } = await setup("ehrday-nogap", base({ sessions: [session("a1", "p1", "Dana King", "2026-12-22", "09:00"), session("a2", "p2", "Luis Reyes", "2026-12-22", "10:00")] }));
    const now = new Date("2026-12-21T15:40:00Z");
    const cal = (await day.forHome(orgId, angela.id, "show", now)).cards.find((c) => c.key === "calendar")!;
    expect(cal).toMatchObject({ done: true, canAsk: false, count: 0, note: "No gaps of two hours or more." });
    await expect(day.askAboutGaps(orgId, { id: angela.id, name: "Angela St. Ville" }, now)).rejects.toThrow("There are no gaps to ask about.");
    const old = base({});
    delete (old as Record<string, unknown>).desk;
    await read({ ...old, claims: [{ id: "c1", name: "Renee Tate", initials: "RT", dos: "2026-12-09", payer: "Aetna", status: "rejected", reason: "Rejected", fix: "", amountCents: 1, url: "https://ehr.leaddash.io/x", at: "" }] });
    expect((await day.forHome(orgId, angela.id, "show", now)).cards.map((c) => c.key)).toEqual(["denied", "calendar"]);
  });

  it("tells the person once when LeadDash EHR Tasks are first assigned to them, with the task names and times only", async () => {
    const ws = await makeWorkspace("ehrday-assign");
    const angela = await makeUser("angela@ehrday-assign.test", "user", "Angela St. Ville");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: angela.id, role: "member" });
    const me = caller(ws.owner);
    const seen = () => pingsFor(angela.id, 0).pings.filter((p) => /LeadDash EHR Tasks/.test(p.title));
    await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: angela.id, watchUserId: null, times: {} });
    expect(seen().length).toBe(1);
    expect(seen()[0].title).toBe("Owner assigned you LeadDash EHR Tasks");
    expect(seen()[0].body).toMatch(/^10 tasks are on your My Day, the first due at 8:30 AM\. Charge Today's Sessions: Weekdays, 8:30 AM\./);
    // Saving again, or changing a time, says nothing more; neither does assigning yourself.
    await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: angela.id, watchUserId: null, times: { file: "10:30" } });
    expect(seen().length).toBe(1);
    const mine = pingsFor(ws.owner.id, 0).pings.length;
    await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: ws.owner.id, watchUserId: null, times: {} });
    expect(pingsFor(ws.owner.id, 0).pings.length).toBe(mine);
    // Given back to her after someone else had them, she hears again.
    await me.pj.saveEhrSetup({ organizationId: ws.orgId, userId: angela.id, watchUserId: null, times: {} });
    expect(seen().length).toBe(2);
  });

  it("Check Now and Send Reminder are done in LeadDash EHR as the person signed in, and stay on the line for the day", async () => {
    const snap = base(
      { toFile: [], fees: [], sessions: [session("a4", "p4", "Tasha Ward", "2026-12-22", "09:00", { lastChecked: "2026-06-02" })] },
      { paperwork: [{ id: "w2", name: "Tasha Ward", initials: "TW", what: "Intake Questionnaire", sent: "2026-12-14", due: null, status: "sent", daysOut: 7, url: chart("p4", "forms") }] },
    );
    const { orgId, angela, other, owner, them } = await setup("ehrday-do", snap);
    const now = new Date("2026-12-21T16:42:00Z");
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    let answer: unknown = { ok: true, check: { status: "active", copayCents: 3000, deductibleRemainingCents: 0 }, usage: { used: 4, limit: 1000 } };
    vi.spyOn(ehr.tools, "postJson").mockImplementation(async (url: string, _key: string, body: unknown) => {
      posts.push({ url, body: body as Record<string, unknown> });
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const lineOf = async (card: string) => (await day.forHome(orgId, angela.id, "show", new Date()))!.cards.find((c) => c.key === card)!.lines[0];
    expect(await lineOf("benefits")).toMatchObject({ id: "p4", act: "Check Now", did: null });
    expect(await lineOf("paperwork")).toMatchObject({ id: "w2", act: "Send Reminder", did: null });

    // Only the person the tasks are assigned to, or an owner or admin, may press it.
    await expect(caller(other).pj.ehrDo({ organizationId: orgId, card: "benefits", id: "p4" })).rejects.toThrow(/assigned to someone else/);
    // A client or a form that is not on the list is refused before LeadDash EHR is asked.
    await expect(them.pj.ehrDo({ organizationId: orgId, card: "benefits", id: "p999" })).rejects.toThrow(/not on the list/);
    await expect(them.pj.ehrDo({ organizationId: orgId, card: "paperwork", id: "w999" })).rejects.toThrow(/not on the list/);
    expect(posts).toEqual([]);

    expect(await them.pj.ehrDo({ organizationId: orgId, card: "benefits", id: "p4" })).toEqual({ text: "Coverage active · Copay $30.00 · Deductible left $0.00 · Checked 10:42 AM by Angela St. Ville" });
    expect(posts[0]).toEqual({ url: "https://api.health.leaddash.io/api/employees/act/check-benefits", body: { id: "p4", by: { email: "angela@ehrday-do.test", askedBy: "Angela St. Ville" } } });
    expect((await lineOf("benefits")).did).toBe("Coverage active · Copay $30.00 · Deductible left $0.00 · Checked 10:42 AM by Angela St. Ville");

    // The reminder names the client from the last read, never from what the screen sent.
    answer = { ok: true, sent: 1 };
    expect(await caller((await db.getUserById(owner.id))!).pj.ehrDo({ organizationId: orgId, card: "paperwork", id: "w2" })).toEqual({ text: "Reminder sent 10:42 AM by Ashley Bryant" });
    expect(posts[1].url).toBe("https://api.health.leaddash.io/api/employees/act/remind-paperwork");
    expect(posts[1].body).toMatchObject({ id: "p4", assignmentId: "w2", by: { askedBy: "Ashley Bryant" } });
    expect((await lineOf("paperwork")).did).toBe("Reminder sent 10:42 AM by Ashley Bryant");

    // What LeadDash EHR refuses is said as it said it, and nothing is kept on the line.
    answer = new Error("Only someone on this practice's team in LeadDash EHR can do this. Sign in to LeadDash Employees with the email you use in LeadDash EHR.");
    await db.work.setSetting(orgId, "ehrday:did:2026-12-21:benefits:p4", null);
    await expect(them.pj.ehrDo({ organizationId: orgId, card: "benefits", id: "p4" })).rejects.toThrow(/Only someone on this practice's team/);
    expect((await lineOf("benefits")).did).toBeNull();
    answer = new Error("LeadDash EHR answered 404: There is no action called check-benefits.");
    await expect(them.pj.ehrDo({ organizationId: orgId, card: "benefits", id: "p4" })).rejects.toThrow(/needs its latest update deployed/);
    vi.useRealTimers();
  });

  it("a task has notes, a due time and comments that the person who works it and the owner can both write", async () => {
    const { orgId, angela, other, owner } = await setup("ehrday-talk", base({ toFile: [{ id: "ch1", name: "Jordan Marsh", initials: "JM", dos: "2026-12-18", payer: "Aetna", url: "https://ehr.leaddash.io/insurance?tab=to-bill" }], sessions: [], fees: [] }));
    const now = new Date("2026-12-21T15:40:00Z");
    const file = async (who = angela.id) => { const h = await day.forHome(orgId, who, "show", now); return (h.cards.length ? h.cards : h.team!.cards).find((c) => c.key === "file")!; };
    expect(await file()).toMatchObject({ notes: "", comments: [], dueHm: "10:00", dueText: "10:00 AM" });

    // The owner writes the notes and moves the time; she sees them on her card.
    await day.saveCardNotes(orgId, owner.id, "file", { notes: "  Aetna first. Ask me before filing anything older than 30 days.  ", due: "09:30" });
    expect(await file()).toMatchObject({ notes: "Aetna first. Ask me before filing anything older than 30 days.", dueHm: "09:30", dueText: "9:30 AM" });
    // She can edit them too. A time that is not a time is refused, and the rest of the setup is untouched.
    await day.saveCardNotes(orgId, angela.id, "file", { notes: "Aetna first.", due: "09:30" });
    await expect(day.saveCardNotes(orgId, angela.id, "file", { notes: "x", due: "9am" })).rejects.toThrow(/Times look like/);
    expect((await day.settings(orgId)).userId).toBe(angela.id);
    await expect(day.saveCardNotes(orgId, other.id, "file", { notes: "mine now" })).rejects.toThrow("These tasks belong to someone else.");
    await expect(day.saveCardNotes(orgId, owner.id, "nope", { notes: "x" })).rejects.toThrow(/isn't here/);

    // Comments go both ways and stay with the task the next day. The other side hears there is one, without its words.
    const before = pingsFor(owner.id, 0).pings.length;
    const a = await day.addCardComment(orgId, { id: angela.id, name: "Angela St. Ville" }, "file", "Jordan Marsh's claim needs a new member ID.", now);
    await day.addCardComment(orgId, { id: owner.id, name: "Ashley Bryant" }, "file", "It is on the card in her chart.", new Date(now.getTime() + 60_000));
    const told = pingsFor(owner.id, 0).pings.slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Angela St. Ville commented on File Claims", body: "Open the task to read it." });
    expect(JSON.stringify(told)).not.toContain("Jordan");
    const next = (await day.forHome(orgId, angela.id, "show", new Date("2026-12-22T15:40:00Z"))).cards.find((c) => c.key === "file")!;
    expect(next.comments.map((c) => [c.by, c.text])).toEqual([["Angela St. Ville", "Jordan Marsh's claim needs a new member ID."], ["Ashley Bryant", "It is on the card in her chart."]]);
    // The owner reads them on her view of the cards.
    expect((await file(owner.id)).comments).toHaveLength(2);
    await expect(day.addCardComment(orgId, { id: other.id, name: "Dana Front" }, "file", "hello")).rejects.toThrow("These tasks belong to someone else.");
    await expect(day.addCardComment(orgId, { id: angela.id, name: "Angela St. Ville" }, "file", "   ")).rejects.toThrow(/Write the comment/);
    // Its writer or an admin deletes a comment; nobody else, and never one from a made-up id.
    await expect(day.removeCardComment(orgId, other.id, "file", a.id)).rejects.toThrow(/Only its writer or an admin/);
    await expect(day.removeCardComment(orgId, angela.id, "file", "../cfg")).rejects.toThrow(/isn't here/);
    await day.removeCardComment(orgId, angela.id, "file", a.id);
    expect((await file()).comments.map((c) => c.by)).toEqual(["Ashley Bryant"]);
  });
});
