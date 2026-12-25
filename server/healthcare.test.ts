import { afterEach, describe, expect, it, vi } from "vitest";
import { caller, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as ehr from "./ehr";
import * as compliance from "./employees/compliance";
import { systemPromptFor } from "./employees/tasks";

/**
 * A healthcare practice: the organization type decides who is on the team,
 * the titles and departments, the client information rules in every prompt,
 * and what Harper, Malik and Camille read from LeadDash EHR.
 */

vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
afterEach(() => vi.restoreAllMocks());

const snapshot = (over: Partial<ehr.EhrSnapshot> = {}): ehr.EhrSnapshot => ({
  generatedAt: "2026-10-06T14:00:00.000Z",
  practice: "Legacy Family Services",
  claims: [{ id: "c1", initials: "J.M.", dos: "2026-09-22", payer: "BCBS of Oklahoma", status: "denied", reason: "CO-4: modifier missing", fix: "Add modifier 95, resubmit", amountCents: 12_000, url: "https://ehr.test/claims/c1", at: "2026-10-06T13:00:00.000Z" }],
  unpaid: [{ payer: "HealthChoice", count: 4, oldest: "2026-08-20", amountCents: 296_000, status: "Needs a call", url: "https://ehr.test/claims?payer=hc" }],
  balances: [{ id: "b1", initials: "A.P.", cents: 36_000, lastPayment: "2026-08-04", cardOnFile: true, url: "https://ehr.test/clients/b1/billing" }],
  eligibility: [{ id: "e1", initials: "R.T.", session: "2026-10-07T19:00:00.000Z", clinician: "Angela St. Ville", result: "Plan ended Aug 31, 2026", ok: false, url: "https://ehr.test/clients/e1" }],
  paperwork: [{ id: "p1", initials: "K.L.", what: "Intake packet", sent: "2026-09-28", due: "2026-10-05", status: "overdue", daysOut: 8, url: "https://ehr.test/clients/p1/paperwork" }],
  appointments: [{ id: "a1", kind: "booked", initials: "M.B.", clinician: "Dr. Ashley Bryant", start: "2026-10-08T15:00:00.000Z", reason: "", at: "2026-10-06T12:00:00.000Z", url: "https://ehr.test/appointments/a1" }],
  docs: [{ clinician: "Bentlee Smiley", unsigned: 2, oldestUnsigned: "2026-09-24", plansDue: 1, plansDueSoonest: "2026-10-15", measuresOverdue: 1, url: "https://ehr.test/notes?who=bs" }],
  totals: { collectedMonthCents: 2_498_000, unpaid30Cents: 842_000, balancesCents: 131_000 },
  ...over,
});

describe("A healthcare practice workspace", () => {
  it("gets its own roster, titles and departments when the organization type is set, and back again", async () => {
    const { orgId, owner } = await makeWorkspace("hc-roster");
    const me = caller(owner);
    const before = await me.employees.list({ organizationId: orgId });
    expect(before.map((e) => e.kind)).not.toContain("billing");
    expect(before.find((e) => e.kind === "hiring")!.roleTitle).toBe("HR Director");
    expect((await db.listAllEmployeesByOrg(orgId)).filter((e) => !e.onTeam).map((e) => e.kind).sort()).toEqual(["billing", "cfo", "compliance", "developer", "growth", "platform", "receptionist"]);

    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const list = await me.employees.list({ organizationId: orgId });
    const kinds = list.map((e) => e.kind).sort();
    expect(kinds).toContain("billing");
    expect(kinds).toContain("compliance");
    expect(kinds).not.toContain("prospecting");
    expect(kinds).not.toContain("outreach");
    expect(kinds).not.toContain("developer");
    expect(kinds).not.toContain("platform");
    // 2026-12-24: the finance lead and the growth lead joined a practice's team.
    expect(kinds).toContain("cfo");
    expect(kinds).toContain("growth");
    expect(list).toHaveLength(18);
    const by = (k: string) => list.find((e) => e.kind === k)!;
    // The receptionist (2026-11-28): a practice has one, and she works under the BAA like the others who meet clients.
    expect(by("receptionist")).toMatchObject({ name: "Tanya", roleTitle: "Receptionist", department: "Client care" });
    expect(by("leads")).toMatchObject({ name: "Malik", roleTitle: "Intake Coordinator", department: "Client care" });
    expect(by("inbox").department).toBe("Client care");
    expect(by("billing")).toMatchObject({ name: "Harper", roleTitle: "Billing Specialist", department: "Billing and compliance" });
    expect(by("compliance")).toMatchObject({ name: "Camille", roleTitle: "Compliance Coordinator" });
    expect(by("onboarding").roleTitle).toBe("Clinician Onboarding Specialist");
    expect(by("social").department).toBe("Growth");
    expect(by("hiring").department).toBe("Operations");

    // The rules land in every prompt: those four work with client information, everyone else without it.
    const avery = (await systemPromptFor(by("inbox"), "Draft a reply")).system;
    expect(avery).toContain("You work with client information");
    expect(avery).toContain("initials only");
    const sienna = (await systemPromptFor(by("social"), "Write a post")).system;
    expect(sienna).toContain("You work without client information");
    expect(sienna).toContain("goes to Avery, Malik, Harper, Camille");

    // Back to business: Sales returns, Harper and Camille step off, the titles go back.
    await me.organizations.update({ id: orgId, orgType: "business" });
    const back = await me.employees.list({ organizationId: orgId });
    expect(back.map((e) => e.kind)).toContain("prospecting");
    expect(back.map((e) => e.kind)).not.toContain("billing");
    expect(back.find((e) => e.kind === "leads")!.roleTitle).toBe("New Leads Assistant");
    expect((await systemPromptFor(back.find((e) => e.kind === "social")!, "Write a post")).system).not.toContain("client information (this workspace");
  });

  it("connects LeadDash EHR, reads a snapshot, and tells Harper, Malik and Camille only what changed", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    let served: ehr.EhrSnapshot = snapshot();
    const calls: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string, key: string) => {
      calls.push(`${url} ${key}`);
      if (url.endsWith("/api/employees/ping")) {
        if (key !== "ld-emp-0123456789abcdefghij") throw new Error("LeadDash EHR answered 401: bad key");
        return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      }
      return served;
    });
    await expect(me.ehr.connect({ organizationId: orgId, url: "https://ehr.leaddash.io/", key: "wrong-key-wrong-key-wrong" })).rejects.toThrow(/did not accept that key/);
    await expect(me.ehr.connect({ organizationId: orgId, url: "ehr.leaddash.io", key: "ld-emp-0123456789abcdefghij" })).rejects.toThrow(/looks like https/);
    const r = await me.ehr.connect({ organizationId: orgId, url: "https://ehr.leaddash.io/", key: "ld-emp-0123456789abcdefghij" });
    expect(r.practice).toBe("Legacy Family Services");
    expect(calls[0]).toBe("https://ehr.leaddash.io/api/employees/ping wrong-key-wrong-key-wrong");
    // Connecting does the first read; a first read never posts history.
    const v = await me.ehr.view({ organizationId: orgId });
    expect(v).toMatchObject({ connected: true, practice: "Legacy Family Services" });
    expect(v.snapshot!.claims).toHaveLength(1);
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    expect(await db.listChatMessages(orgId, harper.id, 10)).toHaveLength(0);
    expect(await ehr.ehrFacts(orgId)).toContain("1 denied or rejected claims, 4 unpaid past 30 days ($8,420)");
    expect(await ehr.ehrFacts(orgId)).toContain("0 clients not booked in 30 days");
    expect(await ehr.ehrFacts(orgId, "billing")).toContain("Client balances, largest first: A.P. $360 (card on file), last paid Aug 4, 2026");

    // The next read: a rejected claim, paperwork newly overdue, a cancellation and more unsigned notes.
    served = snapshot({
      claims: [...snapshot().claims, { id: "c2", name: "Rosa Tran", initials: "R.T.", dos: "2026-09-18", payer: "HealthChoice", status: "rejected", reason: "Member ID does not match", fix: "Check the card, resubmit", amountCents: 9_500, url: "https://ehr.test/claims/c2", at: "2026-10-06T14:30:00.000Z" }],
      paperwork: [...snapshot().paperwork, { id: "p2", initials: "D.W.", what: "Consent forms", sent: "2026-09-30", due: "2026-10-06", status: "overdue", daysOut: 6, url: "https://ehr.test/clients/p2/paperwork" }],
      appointments: [...snapshot().appointments, { id: "a2", kind: "cancelled", initials: "A.P.", clinician: "Angela St. Ville", start: "2026-10-07T21:00:00.000Z", reason: "Schedule conflict", at: "2026-10-06T14:20:00.000Z", url: "https://ehr.test/appointments/a2" }],
      lapsed: [{ id: "l1", name: "Tom Reed", initials: "T.R.", lastSeen: "2026-08-20", days: 47, clinician: "Angela St. Ville", url: "https://ehr.test/patients/l1" }],
      docs: [{ ...snapshot().docs[0], unsigned: 4 }],
    });
    const second = await me.ehr.refresh({ organizationId: orgId });
    expect(second.posted).toBe(3);
    const h = (await db.listChatMessages(orgId, harper.id, 10)).pop()!;
    expect(h.content).toContain("A claim came back rejected from LeadDash EHR.");
    expect(h.content).toContain("- Rosa Tran · Sep 18, 2026 · HealthChoice · Rejected: Member ID does not match. Fix: Check the card, resubmit ($95)");
    expect(h.content).not.toContain("J.M.");
    const malik = (await db.getEmployeeByKind(orgId, "leads"))!;
    const m = (await db.listChatMessages(orgId, malik.id, 10)).pop()!;
    expect(m.content).toContain("One client has paperwork past due and 1 appointment change and one client not booked in 30 days");
    expect(m.content).toContain("- Tom Reed · last seen Aug 20, 2026 with Angela St. Ville, 47 days ago, nothing booked");
    expect(await ehr.ehrFacts(orgId, "leads")).toContain("Not booked in 30 days, longest first: Tom Reed last seen Aug 20, 2026 with Angela St. Ville (47 days)");
    // A row without a name (an older EHR) still shows by initials; push notices never carry a client.
    expect(m.content).toContain("- D.W. · Consent forms sent Sep 30, 2026");
    expect(m.content).toContain("- D.W. · Consent forms sent Sep 30, 2026, 6 days out, not finished");
    expect(m.content).toContain("A.P. · Wed, Oct 7, 2026, 4:00 PM with Angela St. Ville · cancelled (Schedule conflict)");
    const camille = (await db.getEmployeeByKind(orgId, "compliance"))!;
    const c = (await db.listChatMessages(orgId, camille.id, 10)).pop()!;
    expect(c.content).toContain("A clinician has more unsigned notes than yesterday.");
    expect(c.content).toContain("- Bentlee Smiley: 4 unsigned notes past the limit (was 2)");

    // Nothing new: nothing posted.
    const third = await me.ehr.refresh({ organizationId: orgId });
    expect(third.posted).toBe(0);
    expect(await db.listChatMessages(orgId, harper.id, 10)).toHaveLength(1);

    // Camille's desk shows the EHR counts next to her own dates.
    const desk = await me.compliance.desk({ organizationId: orgId });
    expect(desk.counts).toMatchObject({ unsigned: 4, plansDue: 1 });
    expect(desk.ehr.connected).toBe(true);

    await me.ehr.disconnect({ organizationId: orgId });
    expect((await me.ehr.view({ organizationId: orgId })).connected).toBe(false);
    expect(await ehr.ehrFacts(orgId)).toContain("not connected");
  });

  it("keeps Camille's dates: due in 30 days, overdue, done", async () => {
    const { orgId, owner } = await makeWorkspace("hc-dates");
    const me = caller(owner);
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const far = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    const mdy = (ymd: string) => `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}/${ymd.slice(0, 4)}`;
    const a = await me.compliance.add({ organizationId: orgId, kind: "caqh", title: "CAQH attestation", who: "Angela St. Ville", due: mdy(soon) });
    await me.compliance.add({ organizationId: orgId, kind: "license", title: "LPC renewal, Oklahoma", who: "Bentlee Smiley", due: mdy(far), note: "16 of 20 CE hours on file" });
    const late = await me.compliance.add({ organizationId: orgId, kind: "training", title: "HIPAA training", who: "Delicia Porter", due: "09/30/2026" });
    await expect(me.compliance.add({ organizationId: orgId, kind: "other", title: "x", due: "Oct 6" })).rejects.toThrow(/MM\/DD\/YYYY/);
    const desk = await me.compliance.desk({ organizationId: orgId });
    expect(desk.due30.map((i) => i.title)).toEqual(["HIPAA training", "CAQH attestation"]);
    expect(desk.counts).toMatchObject({ due30: 2, overdue: 1, unsigned: 0, sopsDue: 0 });
    expect(desk.ehr.connected).toBe(false);
    expect(desk.items.find((i) => i.id === late.id)).toMatchObject({ overdue: true, kindLabel: "Training" });
    expect(await compliance.complianceFacts(orgId)).toContain("- CAQH attestation: CAQH attestation (Angela St. Ville), due");
    await me.compliance.setDone({ organizationId: orgId, id: a.id, done: true });
    expect((await me.compliance.desk({ organizationId: orgId })).counts.due30).toBe(1);
    await me.compliance.save({ organizationId: orgId, id: late.id, kind: "training", title: "HIPAA training", who: "Delicia Porter", due: mdy(far) });
    expect((await me.compliance.desk({ organizationId: orgId })).counts.overdue).toBe(0);
    expect((await me.compliance.remove({ organizationId: orgId, id: late.id })).ok).toBe(true);
  });

  it("a connection whose first read failed shows no read time and still lets the employees talk", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-fail");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      throw new Error("The operation was aborted due to timeout");
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const v = await me.ehr.view({ organizationId: orgId });
    expect(v).toMatchObject({ connected: true, fetchedAt: null, snapshot: null, error: "The operation was aborted due to timeout" });
    expect(await ehr.ehrFacts(orgId, "billing")).toContain("but the last read failed (The operation was aborted due to timeout)");
  });

  it("Harper reads what came in today and last Thursday from LeadDash EHR and answers from it, on the BAA route", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-money");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      if (url.includes("/api/employees/payments")) {
        return {
          ok: true, from: "2026-10-01", to: "2026-10-08", today: "2026-10-08",
          days: [
            { date: "2026-10-01", weekday: "Thursday", insuranceCents: 0, clientCents: 40_000, refundsCents: 0, netCents: 40_000, payments: 3 },
            { date: "2026-10-08", weekday: "Thursday", insuranceCents: 12_050, clientCents: 9_500, refundsCents: 0, netCents: 21_550, payments: 2 },
          ],
          totals: { insuranceCents: 12_050, clientCents: 49_500, refundsCents: 0, netCents: 61_550, payments: 5 },
          payments: [{ date: "2026-10-08", kind: "insurance", payer: "BCBS of Oklahoma", method: "era", name: "Jane Moore", initials: "J.M.", amountCents: 12_050, unappliedCents: 0 }],
          paymentsTotal: 5, refunds: [],
        };
      }
      return snapshot();
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const prompts: string[] = [];
    const routes: unknown[] = [];
    const llm = await import("./_core/llm");
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      prompts.push(opts.prompt);
      routes.push(opts.clientInfo);
      // No plan on the read: the answer still comes from what it found.
      if (prompts.length === 1) return { ...blank, action: "ehr_read", target: "payments", date: "2026-10-01", count: 8, reply: "Checking." } as any;
      return { ...blank, reply: "$215.50 came in today, against $400.00 last Thursday." } as any;
    });
    const r = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "Harper, how much money came in today compared to last Thursday?" });
    expect(asked).toContain("https://api.health.leaddash.io/api/employees/payments?from=2026-10-01&to=2026-10-08");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Thursday Oct 8, 2026: $215.50 net (insurance $120.50, clients $95.00), 2 payments");
    expect(prompts[1]).toContain("Thursday Oct 1, 2026: $400.00 net");
    expect(prompts[1]).toContain("Insurance (BCBS of Oklahoma) · Jane Moore · $120.50");
    expect(routes).toEqual([true, true]);
    expect(r.reply!.content).toContain("$215.50 came in today, against $400.00 last Thursday.");
    expect(r.reply!.content).not.toContain("I read payments");
  });

  it("Harper looks one client up and works the answer out from the records, and an employee with no client information cannot", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-lookup");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Maple Crest Counseling", locationId: "loc_1" };
      if (url.includes("/api/employees/lookup/client?q=Dana%20Whitfield")) return { ok: true, found: 1, clients: [{ id: "ld_1", name: "Dana Whitfield", initials: "D.W.", active: true }] };
      if (url.includes("/api/employees/lookup/client?q=Dana")) return { ok: true, found: 2, clients: [{ id: "ld_1", name: "Dana Whitfield", initials: "D.W.", active: true }, { id: "ld_3", name: "Dana Raman", initials: "D.R.", active: true }] };
      if (url.includes("/api/employees/lookup/client?q=")) return { ok: true, found: 0, clients: [] };
      if (url.includes("/api/employees/lookup/money?id=ld_1")) return { ok: true, practice: "Maple Crest Counseling", client: { id: "ld_1", name: "Dana Whitfield" }, owesCents: 4_000, creditCents: 0, bySession: [{ dateOfService: "2026-09-18", daysOld: 72, balanceCents: 6_000, withInsuranceCents: 2_000, clientPartCents: 4_000 }], paymentPlan: { running: false }, cardOnFile: false, lastClientPayment: null };
      if (url.includes("/api/employees/lookup/claims?id=ld_1")) return { ok: true, practice: "Maple Crest Counseling", client: { id: "ld_1", name: "Dana Whitfield" }, claims: [{ dateOfService: "2026-09-18", payer: "Northlake Health", status: "denied", billedCents: 15_000, paidCents: 0, submitted: "2026-09-20", daysSinceSubmitted: 70, reason: "CO-197: Authorization missing" }] };
      return snapshot();
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const prompts: string[] = [];
    const systems: string[] = [];
    const routes: unknown[] = [];
    const llm = await import("./_core/llm");
    const spy = vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      prompts.push(opts.prompt);
      systems.push(String(opts.system ?? ""));
      routes.push(opts.clientInfo);
      // One step asks for two kinds of record; the answer is worked out from both.
      if (prompts.length === 1) return { ...blank, action: "ehr_lookup", to: "Dana Whitfield", target: "money, claims", reply: "Looking." } as any;
      return { ...blank, reply: "Dana owes $40.00 from Sep 18, 2026. The claim was denied for a missing authorization 70 days ago and nobody resubmitted it." } as any;
    });
    const r = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "Why has Dana Whitfield's balance sat for so long?" });
    expect(asked.filter((u) => u.includes("/lookup/")).map((u) => u.split("/lookup/")[1])).toEqual(["client?q=Dana%20Whitfield", "money?id=ld_1", "claims?id=ld_1"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Client: Dana Whitfield. Looked up: money, claims.");
    expect(prompts[1]).toContain('"clientPartCents":4000');
    expect(prompts[1]).toContain("CO-197: Authorization missing");
    expect(prompts[1]).toContain("never fill it in");
    expect(prompts.join("\n") + systems.join("\n")).toContain("ehr_lookup: look one client up in LeadDash EHR");
    expect(routes).toEqual([true, true]);
    expect(r.reply!.content).toContain("nobody resubmitted it");
    expect(r.reply!.content).not.toContain("I looked up");

    // Two clients share the name: she is told to ask which, and looks nothing else up.
    const two = await ehr.lookup(orgId, "Dana", ["money"]);
    expect(two.text).toBe("More than one client matches Dana.");
    expect(two.facts).toContain("Dana Whitfield; Dana Raman");
    expect(asked.filter((u) => u.includes("/lookup/money")).length).toBe(1);
    // Nobody by that name: no guess.
    const none = await ehr.lookup(orgId, "Zed Nobody", ["money"]);
    expect(none.text).toBe("I could not find a client named Zed Nobody at this practice.");
    // A kind that does not exist is left out; with none left, money is read.
    const odd = await ehr.lookup(orgId, "Dana Whitfield", ["notes", "diagnosis"]);
    expect(odd.text).toBe("I looked up money for Dana Whitfield in LeadDash EHR.");
    expect(asked.some((u) => /lookup\/(notes|diagnosis)/.test(u))).toBe(false);

    // The HR Director works with no client information: the action is not offered and is refused if tried.
    spy.mockRestore();
    const hr = (await db.getEmployeeByKind(orgId, "hiring"))!;
    const hrSystems: string[] = [];
    const before = asked.length;
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      hrSystems.push(`${String(opts.system ?? "")}\n${String(opts.prompt ?? "")}`);
      if (hrSystems.length === 1) return { ...blank, action: "ehr_lookup", to: "Dana Whitfield", target: "money", reply: "Looking." } as any;
      return { ...blank, reply: "I can't look a client up." } as any;
    });
    await me.chat.send({ organizationId: orgId, employeeId: hr.id, text: "What does Dana Whitfield owe?" });
    expect(hrSystems[0]).not.toContain("ehr_lookup: look one client up");
    expect(asked.slice(before).some((u) => u.includes("/lookup/"))).toBe(false);
  });

  it("Harper drafts an invoice or a statement when told, and sends or notes only when a person says to", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-acts");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Maple Crest Counseling", locationId: "loc_1" };
      if (url.includes("/api/employees/lookup/client?q=")) return { ok: true, found: 1, clients: [{ id: "ld_1", name: "Dana Whitfield", initials: "D.W.", active: true }] };
      return snapshot();
    });
    const posts: { url: string; body: any }[] = [];
    vi.spyOn(ehr.tools, "postJson").mockImplementation(async (url: string, _key: string, body: unknown) => {
      posts.push({ url: url.split("/api/employees/")[1], body });
      if (url.endsWith("/act/draft-invoice")) return { ok: true, client: { id: "ld_1", name: "Dana Whitfield", url: "https://ehr.example/patients/ld_1?tab=billing" }, invoice: { status: "draft", number: null, totalCents: 15_000, dueCents: 6_000, lines: [{ date: "2026-09-18", what: "Individual therapy", amountCents: 7_500 }] }, sessions: 2, addedLines: 0 };
      if (url.endsWith("/act/draft-statement")) return { ok: true, statement: { from: "2026-10-01", to: "2026-10-31", dueCents: 5_500 } };
      if (url.endsWith("/act/send")) return { ok: true, sent: { kind: (body as any).kind, to: "d***@example.com", number: (body as any).kind === "invoice" ? "INV-42" : null } };
      if (url.endsWith("/act/note")) return { ok: true, note: { at: "2026-11-29T18:00:00Z" } };
      return { ok: false, error: "no such action" };
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const llm = await import("./_core/llm");
    let next: any = {};
    const systems: string[] = [];
    const spy = vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      systems.push(`${String(opts.system ?? "")}\n${String(opts.prompt ?? "")}`);
      return { ...blank, ...next } as any;
    });
    const say = async (text: string, decision: Record<string, unknown>) => {
      next = decision;
      return (await me.chat.send({ organizationId: orgId, employeeId: harper.id, text })).reply!.content;
    };

    // Told to draft: she drafts, with no question first, and nothing is sent.
    const drafted = await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(posts.map((p) => p.url)).toEqual(["act/draft-invoice"]);
    expect(posts[0].body).toMatchObject({ id: "ld_1", sessions: true, items: [], by: { employee: harper.name, title: harper.roleTitle } });
    expect(String(posts[0].body.by.askedBy).length).toBeGreaterThan(0);
    expect(drafted).toContain("I drafted an invoice for Dana Whitfield: 2 sessions, $150.00 total, $60.00 due from the client.");
    expect(drafted).toContain("Nothing was issued or sent.");
    expect(systems[0]).toContain("ehr_draft: draft an invoice or a statement");
    expect(systems[0]).toContain("ehr_send: send a client the invoice or statement you drafted");

    // A fee that is not a session, on its own.
    await say("Draft an invoice for Dana Whitfield for a $50 late cancellation fee only", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", notes: "Late cancellation fee = 50", focus: "lines only", reply: "Drafting." });
    expect(posts[1].body).toMatchObject({ sessions: false, items: [{ description: "Late cancellation fee", amount: 50 }] });

    // A statement for a named period.
    const stmt = await say("Make her a statement for October", { action: "ehr_draft", to: "Dana Whitfield", target: "statement", date: "2026-10-01", count: 31, reply: "Drafting." });
    expect(posts[2]).toMatchObject({ url: "act/draft-statement", body: { from: "2026-10-01", to: "2026-10-31" } });
    expect(stmt).toContain("for Oct 1, 2026 to Oct 31, 2026, showing $55.00 due");

    // She tries to send without being told: nothing goes, and she asks.
    const asked = await say("What is on it?", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(posts).toHaveLength(3);
    expect(asked).toContain("Should I send Dana Whitfield the invoice?");
    // A plain yes approves exactly what she just asked.
    const sent = await say("Yes", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(posts[3]).toMatchObject({ url: "act/send", body: { id: "ld_1", kind: "invoice" } });
    expect(sent).toContain("I sent the invoice (INV-42) notice for Dana Whitfield by email, to d***@example.com.");
    // A yes with nothing asked approves nothing.
    await say("Yes", { action: "ehr_send", to: "Dana Whitfield", target: "statement", reply: "Sending." });
    expect(posts).toHaveLength(4);
    // Told in her own words: it goes.
    await say("Send the statement to Dana Whitfield", { action: "ehr_send", to: "Dana Whitfield", target: "statement", reply: "Sending." });
    expect(posts[4]).toMatchObject({ url: "act/send", body: { kind: "statement" } });
    // Told not to: it does not.
    await say("Don't send the invoice yet", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(posts).toHaveLength(5);

    // A note she proposes is shown first, and written once the person says to.
    const proposed = await say("Why is her balance still open?", { action: "ehr_note", to: "Dana Whitfield", notes: "Claim for Sep 18, 2026 denied for a missing authorization. Not resubmitted.", reply: "Noting." });
    expect(posts).toHaveLength(5);
    expect(proposed).toContain("Claim for Sep 18, 2026 denied for a missing authorization. Not resubmitted.");
    expect(proposed).toContain("Should I add it?");
    const noted = await say("Add the note", { action: "ehr_note", to: "Dana Whitfield", notes: "Claim for Sep 18, 2026 denied for a missing authorization. Not resubmitted.", reply: "Noting." });
    expect(posts[5]).toMatchObject({ url: "act/note", body: { id: "ld_1", text: "Claim for Sep 18, 2026 denied for a missing authorization. Not resubmitted." } });
    expect(noted).toContain("I added the note to the chart for Dana Whitfield.");

    // The line LeadDash EHR puts in front of a question is not the person talking.
    const chat = await import("./employees/chat");
    expect(chat.saidToAct("[About Dana Whitfield (Send statement, 9 days in that stage)] what does she owe?")).toBe("");
    expect(chat.saidToAct("[About Dana Whitfield (New, 2 days)] send it")).toBe("send");
    expect(chat.saidToAct("Go ahead")).toBe("yes");
    expect(chat.saidToAct("add a note to her chart that we called")).toBe("note");
    expect(chat.saidToAct("not now")).toBe("");
    expect(chat.invoiceLines("Late cancellation fee = 50\nRecords copy: $12.50\nnot a line")).toEqual([{ description: "Late cancellation fee", amount: 50 }, { description: "Records copy", amount: 12.5 }]);

    // The HR Director has no client information: none of it is offered, and it is refused if tried.
    spy.mockRestore();
    const hr = (await db.getEmployeeByKind(orgId, "hiring"))!;
    const hrSeen: string[] = [];
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      hrSeen.push(`${String(opts.system ?? "")}\n${String(opts.prompt ?? "")}`);
      return { ...blank, action: "ehr_note", to: "Dana Whitfield", notes: "x", reply: "Noting." } as any;
    });
    await me.chat.send({ organizationId: orgId, employeeId: hr.id, text: "Add a note to Dana Whitfield's chart" });
    expect(hrSeen[0]).not.toContain("ehr_note: add an administrative note");
    expect(hrSeen[0]).not.toContain("ehr_draft: draft an invoice");
    expect(posts).toHaveLength(6);
  });

  it("Harper carries a whole batch out in LeadDash EHR when a person says to, and reads the Command center's lists", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-work");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const reads: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      reads.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Maple Crest Counseling", locationId: "loc_1" };
      if (url.includes("/api/employees/more/work")) return { ok: true, work: { deniedClaims: { count: 3, cents: 40500, canGoOutAgain: 2, needAPerson: 1, list: [{ client: "Dana Whitfield", payer: "Aetna", dateOfService: "2026-12-01", cents: 13500, status: "rejected", reason: "Subscriber ID invalid", canGoOutAgain: true }] }, readyToFile: [], missingInformation: [], noClaimStarted: { sessions: 0, cents: 0 }, balancesPast60Days: { count: 0, cents: 0, list: [] }, recoveredThisMonth: null } };
      return snapshot();
    });
    const posts: { url: string; body: any }[] = [];
    vi.spyOn(ehr.tools, "postJson").mockImplementation(async (url: string, _key: string, body: unknown) => {
      posts.push({ url: url.split("/api/employees/")[1], body });
      if (url.endsWith("/work/resend")) return { ok: true, result: { sent: 2, failed: 1, cents: 27_000, why: ["This claim has no diagnosis code."], needsPerson: 1 } };
      if (url.endsWith("/work/statements")) return { ok: true, result: { sent: 4, failed: 1, cents: 61_000 } };
      if (url.endsWith("/work/start")) return { ok: true, result: { audited: 5, sent: 3, failed: 0, cents: 40_500, held: 2, missing: [{ missing: "a diagnosis for this date", sessions: 2 }, { missing: "a member ID on the coverage card", sessions: 1 }], why: [] } };
      if (url.endsWith("/work/file")) return { ok: false, error: "This practice does not have Group Partner." };
      return { ok: false, error: "no such work" };
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const llm = await import("./_core/llm");
    let next: any = {};
    const systems: string[] = [];
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      systems.push(`${String(opts.system ?? "")}\n${String(opts.prompt ?? "")}`);
      return { ...blank, ...next } as any;
    });
    const say = async (text: string, decision: Record<string, unknown>) => {
      next = decision;
      return (await me.chat.send({ organizationId: orgId, employeeId: harper.id, text })).reply!.content;
    };

    // She is offered the tool and the read, and the read reaches her with the clients on it.
    const got = await ehr.read(orgId, "work", "2026-12-24", "2026-12-24");
    expect(got.text).toBe("I read the Command center's lists from LeadDash EHR.");
    expect(got.facts).toContain("Dana Whitfield");
    expect(got.facts).toContain("Subscriber ID invalid");
    // An employee who does not work with client information gets the counts, never the names.
    const bare = await ehr.read(orgId, "work", "2026-12-24", "2026-12-24", { named: false });
    expect(bare.facts).not.toContain("Dana Whitfield");
    expect(bare.facts).toContain('"count":3');

    // Not told yet: nothing goes, and she asks once.
    const asked = await say("What is on the denied list?", { action: "ehr_work", target: "resend", reply: "Sending." });
    expect(posts).toHaveLength(0);
    expect(asked).toContain("Should I send the rejected claims that are complete again?");
    expect(systems[0]).toContain("ehr_work: carry out a whole batch in LeadDash EHR");
    // A plain yes approves exactly what she asked, and she does it herself.
    const done = await say("Yes", { action: "ehr_work", target: "resend", reply: "Sending." });
    expect(posts[0]).toMatchObject({ url: "work/resend", body: { by: { employee: harper.name } } });
    expect(String(posts[0].body.by.askedBy).length).toBeGreaterThan(0);
    expect(done).toContain("I sent 2 rejected claims again, $270.00 billed. 1 claim was not sent. LeadDash EHR said: This claim has no diagnosis code. 1 payer denial needs a person");
    // A yes with nothing asked approves nothing.
    await say("Yes", { action: "ehr_work", target: "statements", reply: "Sending." });
    expect(posts).toHaveLength(1);
    // Told in their own words: it goes.
    const st = await say("Go ahead and send the statements", { action: "ehr_work", target: "statements", reply: "Sending." });
    expect(posts[1].url).toBe("work/statements");
    expect(st).toContain("I sent 4 statements, $610.00 in balances. 1 client could not be reached and needs a call.");
    // Told not to: it does not.
    await say("Don't send them yet", { action: "ehr_work", target: "statements", reply: "Sending." });
    expect(posts).toHaveLength(2);
    // Starting claims: she asks once, then audits, starts and sends, and says what holds the rest.
    const askStart = await say("How many sessions have no claim?", { action: "ehr_work", target: "start", reply: "Starting." });
    expect(askStart).toContain("Should I audit the sessions with no claim, then start and send a claim for each one that has what it needs?");
    const started = await say("Start the claims", { action: "ehr_work", target: "start", reply: "Starting." });
    expect(posts[posts.length - 1].url).toBe("work/start");
    expect(started).toContain("I audited 5 sessions with no claim. I started and sent 3 claims, $405.00 billed. 2 sessions are held because the chart is missing something: a diagnosis for this date (2), a member ID on the coverage card (1).");
    // LeadDash EHR refusing is said as it is, never as done.
    const refused = await say("File the ready claims", { action: "ehr_work", target: "file", reply: "Filing." });
    expect(refused).toContain("This practice does not have Group Partner.");
    expect(refused).not.toContain("I filed");

    // Delegated work starts with the read (2026-12-24): the lists are in front of her before she writes a word, so "I haven't read it" is never the answer.
    const { sendChatMessage } = await import("./employees/chat");
    systems.length = 0;
    next = { action: "none", reply: "Three sessions are ready and two are missing a diagnosis." };
    const audit = await sendChatMessage({ organizationId: orgId, employeeId: harper.id, text: "From the Command center: 5 sessions with no claim started. Audit each one.", authorName: "Ashley Bryant", userId: owner.id, readFirst: "work" });
    expect(systems).toHaveLength(1);
    expect(systems[0]).toContain("Step 1: ehr_read (target: work)");
    expect(systems[0]).toContain("Dana Whitfield");
    expect(audit.reply!.content).toContain("Three sessions are ready");
    // No rule is added for this (2026-12-25, the owner: "there are too many rules"): the list simply arrives with the work.
    expect(systems[0]).not.toContain("Never answer that you have not read something");
  });

  it("when a client also has a couples or family chart, Harper asks which: individual, the shared chart, or both", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-shared");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const FAM = "cpl_aaaaaaaaaaaaaaaa";
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url.split("/api/employees/")[1] ?? url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Maple Crest Counseling", locationId: "loc_1" };
      if (url.includes("/lookup/client?q=The%20Whitfield%20family")) return { ok: true, found: 1, clients: [{ id: FAM, name: "The Whitfield family", active: true, kind: "family", shared: [] }] };
      if (url.includes("/lookup/client?q=Priya")) return { ok: true, found: 1, clients: [{ id: "ld_3", name: "Priya Raman", active: true, kind: "client", shared: [] }] };
      if (url.includes("/lookup/client?q=")) return { ok: true, found: 1, clients: [{ id: "ld_1", name: "Dana Whitfield", active: true, kind: "client", shared: [{ id: FAM, name: "The Whitfield family", kind: "family" }] }] };
      if (url.includes("/lookup/money?id=ld_1")) return { ok: true, client: { id: "ld_1" }, owesCents: 4_000 };
      if (url.includes(`/lookup/money?id=${FAM}`)) return { ok: true, client: { id: FAM }, owesCents: 9_000 };
      return snapshot();
    });
    const posts: { url: string; body: any }[] = [];
    vi.spyOn(ehr.tools, "postJson").mockImplementation(async (url: string, _key: string, body: unknown) => {
      posts.push({ url: url.split("/api/employees/")[1], body });
      if (url.endsWith("/act/draft-invoice")) return { ok: true, invoice: { status: "draft", totalCents: 15_000, dueCents: 6_000, lines: [] }, sessions: 1, addedLines: 0 };
      if (url.endsWith("/act/send")) return { ok: true, sent: { kind: "invoice", to: "d***@example.com, m***@example.com", number: "INV-50" } };
      return { ok: false, error: "no such action" };
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const llm = await import("./_core/llm");
    let next: any[] = [];
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      return { ...blank, ...(next.length > 1 ? next.shift() : next[0] ?? {}) } as any;
    });
    const say = async (text: string, ...decisions: Record<string, unknown>[]) => {
      next = decisions;
      return (await me.chat.send({ organizationId: orgId, employeeId: harper.id, text })).reply!.content;
    };

    // No word on which chart: she asks, and nothing is drafted.
    const q = await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(q).toContain("Dana Whitfield also has a family chart (The Whitfield family). Do you want the individual chart, the family chart, or both?");
    expect(posts).toHaveLength(0);
    // "Family": the family's chart only, even when the field was left empty.
    const fam = await say("Family", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(posts.map((p) => p.body.id)).toEqual([FAM]);
    expect(fam).toContain("I drafted an invoice for The Whitfield family (family chart)");
    // "Both": one draft on each chart, named apart.
    await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    const both = await say("Both", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", topic: "both", reply: "Drafting." });
    expect(posts.slice(1).map((p) => p.body.id)).toEqual(["ld_1", FAM]);
    expect(both).toContain("I drafted an invoice for Dana Whitfield:");
    expect(both).toContain("I drafted an invoice for The Whitfield family (family chart):");
    // "Individual": hers alone.
    await say("Draft an invoice for Dana Whitfield, individual", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", topic: "individual", reply: "Drafting." });
    expect(posts.slice(3).map((p) => p.body.id)).toEqual(["ld_1"]);
    // Asked for by the family's own name: no question.
    await say("Draft an invoice for the Whitfield family", { action: "ehr_draft", to: "The Whitfield family", target: "invoice", reply: "Drafting." });
    expect(posts.slice(4).map((p) => p.body.id)).toEqual([FAM]);
    // A client with no shared chart is never asked.
    await say("Draft an invoice for Priya Raman", { action: "ehr_draft", to: "Priya Raman", target: "invoice", reply: "Drafting." });
    expect(posts.slice(5).map((p) => p.body.id)).toEqual(["ld_3"]);

    // Told to send, then asked which chart: answering the question is not a new request, so it goes without a second "are you sure".
    const sq = await say("Send the invoice to Dana Whitfield", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(sq).toContain("Do you want the individual chart, the family chart, or both?");
    expect(posts).toHaveLength(6);
    const sent = await say("Family", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(posts[6]).toMatchObject({ url: "act/send", body: { id: FAM, kind: "invoice" } });
    expect(sent).toContain("I sent the invoice (INV-50) notice for The Whitfield family (family chart) by email, to d***@example.com, m***@example.com.");
    // But answering "which chart?" never turns a question into a send.
    await say("What does Dana Whitfield owe?", { action: "ehr_lookup", to: "Dana Whitfield", target: "money", reply: "Looking." });
    await say("Family", { action: "ehr_send", to: "Dana Whitfield", target: "invoice", reply: "Sending." });
    expect(posts).toHaveLength(7);

    // A lookup asks the same question, then reads both charts and keeps them apart.
    const lq = await say("What does Dana Whitfield owe?", { action: "ehr_lookup", to: "Dana Whitfield", target: "money", reply: "Looking." });
    expect(lq).toContain("Do you want the individual chart, the family chart, or both?");
    const n = asked.filter((u) => u.startsWith("lookup/money")).length;
    await say("Both", { action: "ehr_lookup", to: "Dana Whitfield", target: "money", reply: "Looking." }, { reply: "Dana owes $40.00 on her own chart and the family chart owes $90.00." });
    expect(asked.filter((u) => u.startsWith("lookup/money")).slice(n)).toEqual(["lookup/money?id=ld_1", `lookup/money?id=${FAM}`]);

    expect(ehr.whichChart("the couple one")).toBe("shared");
    expect(ehr.whichChart("Both please")).toBe("both");
    expect(ehr.whichChart("just her own")).toBe("individual");
    expect(ehr.whichChart("yes")).toBe("");
    // The field the employee fills in picks a chart only with one of the exact words.
    expect(ehr.chartField("family paperwork")).toBe("");
    expect(ehr.chartField("why both claims were denied")).toBe("");
    expect(ehr.chartField(" Shared ")).toBe("shared");
    const before = posts.length;
    const stray = await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", topic: "family session billing", reply: "Drafting." });
    expect(stray).toContain("Do you want the individual chart, the family chart, or both?");
    expect(posts).toHaveLength(before);

    // In two shared charts: she names them, and the person picks one by its name.
    const CPL = "cpl_bbbbbbbbbbbbbbbb";
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      if (url.includes("/lookup/client?q=")) return { ok: true, found: 1, clients: [{ id: "ld_1", name: "Dana Whitfield", active: true, kind: "client", shared: [{ id: FAM, name: "The Whitfield family", kind: "family" }, { id: CPL, name: "Dana and Marcus Whitfield", kind: "couple" }] }] };
      return snapshot();
    });
    const two = await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(two).toContain("Dana Whitfield also has 2 other charts (The Whitfield family, Dana and Marcus Whitfield). Do you want the individual chart, one of those, or all of them?");
    expect(posts).toHaveLength(before);
    await say("Dana and Marcus Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(posts.slice(before).map((p) => p.body.id)).toEqual([CPL]);
    await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    await say("Family", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(posts.slice(before + 1).map((p) => p.body.id)).toEqual([FAM]);
    await say("Draft an invoice for Dana Whitfield", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    await say("All", { action: "ehr_draft", to: "Dana Whitfield", target: "invoice", reply: "Drafting." });
    expect(posts.slice(before + 2).map((p) => p.body.id)).toEqual(["ld_1", FAM, CPL]);
  });

  it("Harper reads the revenue forecast and what each service brings in before he answers how to close the gap", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-forecast");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      if (url.includes("/api/employees/more/forecast")) {
        return { ok: true, practice: "Legacy Family Services", forecast: { goal: { monthlyCents: 4_000_000 }, projectedCents: 723_000, plan: { gapCents: 3_277_000, openHours: 226, services: [{ code: "96130", name: "ADHD Evaluation", paidSessions: 2, perSessionCents: 52_500, recentCount: 2, recentCents: 105_000, minutes: 120, toCloseGap: 63 }] } } };
      }
      return snapshot();
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const prompts: string[] = [];
    const systems: string[] = [];
    const llm = await import("./_core/llm");
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      prompts.push(opts.prompt);
      systems.push(opts.system ?? "");
      if (prompts.length === 1) return { ...blank, action: "ehr_read", target: "forecast", date: "2026-11-14", count: 1, reply: "Reading the forecast." } as any;
      return { ...blank, reply: "Two ADHD evaluations were paid in the last two weeks at $525 each." } as any;
    });
    const r = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "How can I fill the income gap?" });
    expect(asked).toContain("https://api.health.leaddash.io/api/employees/more/forecast?from=2026-11-14&to=2026-11-14");
    expect(prompts[1]).toContain("The revenue forecast from LeadDash EHR.");
    expect(prompts[1]).toContain('"name":"ADHD Evaluation"');
    expect(prompts[1]).toContain('"perSessionCents":52500');
    expect(prompts[1]).not.toContain('"ok":true');
    expect(systems.join("\n")).toContain("is answered from the practice's own records, never with general advice");
    expect(r.reply!.content).toContain("Two ADHD evaluations were paid in the last two weeks at $525 each.");
  });

  it("an employee outside client information reads the practice's numbers from LeadDash EHR with no client named", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-everyone");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      if (url.includes("/api/employees/payments")) {
        return {
          ok: true, from: "2026-10-08", to: "2026-10-08", today: "2026-10-08",
          days: [{ date: "2026-10-08", weekday: "Thursday", insuranceCents: 12_050, clientCents: 9_500, refundsCents: 0, netCents: 21_550, payments: 2 }],
          totals: { insuranceCents: 12_050, clientCents: 9_500, refundsCents: 0, netCents: 21_550, payments: 2 },
          payments: [{ date: "2026-10-08", kind: "insurance", payer: "BCBS of Oklahoma", method: "era", name: "Jane Moore", initials: "J.M.", amountCents: 12_050, unappliedCents: 0 }],
          paymentsTotal: 2, refunds: [{ date: "2026-10-08", kind: "refund", label: "Refund", name: "Sam Price", initials: "S.P.", amountCents: 100 }],
        };
      }
      if (url.includes("/api/employees/more/retention")) return { ok: true, retention: { practice: { newClients: 12 }, clients: [{ name: "Jane Moore", sessions: 1 }] } };
      return snapshot();
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const quinn = (await db.getEmployeeByKind(orgId, "hiring"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const prompts: string[] = [];
    const systems: string[] = [];
    const llm = await import("./_core/llm");
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      prompts.push(opts.prompt);
      systems.push(opts.system ?? "");
      if (prompts.length === 1) return { ...blank, action: "ehr_read", target: "payments", date: "2026-10-08", count: 1, plan: "then retention", reply: "Reading." } as any;
      if (prompts.length === 2) return { ...blank, action: "ehr_read", target: "retention", date: "2026-05-01", count: 160, reply: "Reading." } as any;
      return { ...blank, reply: "$215.50 came in Thursday and 12 new clients started." } as any;
    });
    const r = await me.chat.send({ organizationId: orgId, employeeId: quinn.id, text: "Is there enough work coming in to hire another clinician?" });
    expect(asked.some((u) => u.includes("/api/employees/payments?from=2026-10-08&to=2026-10-08"))).toBe(true);
    expect(systems[0]).toContain("ehr_read: read LeadDash EHR");
    expect(systems[0]).toContain("You get totals only: no client is named to you.");
    const seen = prompts.join("\n");
    expect(seen).toContain("Thursday Oct 8, 2026: $215.50 net");
    expect(seen).toContain('"newClients":12');
    expect(seen).toContain("No client is named to you");
    expect(seen).not.toContain("Jane Moore");
    expect(seen).not.toContain("Sam Price");
    expect(seen).not.toContain("J.M.");
    expect(r.reply!.content).toContain("12 new clients started");
    // Nothing a totals-only read saw is kept as a client name for this workspace.
    expect(ehr.knownNames(orgId)).not.toContain("Jane Moore");
  });

  it("Harper still answers, in plain sentences, when his structured answer cannot be read", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-unreadable");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      if (url.includes("/api/employees/more/forecast")) return { ok: true, forecast: { plan: { gapCents: 3_277_000, openHours: 226 } } };
      return snapshot();
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    const harper = (await db.getEmployeeByKind(orgId, "billing"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const llm = await import("./_core/llm");
    let asks = 0;
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      asks += 1;
      if (asks === 1) return { ...blank, action: "ehr_read", target: "forecast", date: "2026-11-14", count: 1, reply: "Reading." } as any;
      throw new Error("AI returned something that was not valid JSON");
    });
    const plain: string[] = [];
    vi.spyOn(llm, "generateText").mockImplementation(async (opts: any) => { plain.push(`${opts.system}\n${opts.prompt}`); return "With 226 open hours left, filling them all still leaves a gap this month."; });
    const r = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "Based on the schedule, what is actually possible to close the gap?" });
    expect(r.reply!.content).toContain("With 226 open hours left, filling them all still leaves a gap this month.");
    expect(r.reply!.content).not.toContain("not valid JSON");
    expect(plain[0]).toContain('"openHours":226');
    expect(plain[0]).toContain("answer the person directly in plain sentences");

    // The very first decision unreadable: still an answer, never the error.
    asks = 100;
    const again = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "And next month?" });
    expect(again.reply!.content).not.toContain("not valid JSON");
    expect(again.reply!.content).toContain("With 226 open hours left");

    // A decision with no words in it, or an action that is not his: an answer, never "say a bit more".
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => (opts.schemaName === "chat_decision" ? ({ ...blank } as any) : ({} as any)));
    const empty = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "Can you go through my email and tell me what is urgent?" });
    expect(empty.reply!.content).toContain("With 226 open hours left");
    expect(empty.reply!.content).not.toContain("say a bit more");
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => (opts.schemaName === "chat_decision" ? ({ ...blank, action: "read_inbox" } as any) : ({} as any)));
    const notHis = await me.chat.send({ organizationId: orgId, employeeId: harper.id, text: "Can you go through my email?" });
    expect(notHis.reply!.content).toContain("With 226 open hours left");
  });

  it("Avery reads tomorrow's sessions from the LeadDash EHR calendar, with each client's balance and paperwork, when the practice has no personal calendar connected", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-sessions");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    const asked: string[] = [];
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      if (url.includes("/api/employees/appointments")) {
        return {
          ok: true, from: "2026-10-09", to: "2026-10-09", byStatus: { confirmed: 2 }, byClinician: { "Dr. Ashley Bryant": 2 },
          appointments: [
            { id: "ap1", date: "2026-10-09", start: "2026-10-09T15:00:00.000Z", status: "confirmed", clinician: "Dr. Ashley Bryant", name: "Avery Price", initials: "A.P.", url: "https://ehr.test/patients/b1" },
            { id: "ap2", date: "2026-10-09", start: "2026-10-09T16:00:00.000Z", status: "confirmed", clinician: "Dr. Ashley Bryant", name: "Kim Lee", initials: "K.L.", url: "https://ehr.test/patients/p1" },
          ],
          appointmentsShown: 2, appointmentsTotal: 2,
        };
      }
      // The snapshot's balance is on client b1 and the overdue intake packet on client p1.
      return snapshot({ paperwork: [{ id: "p1", initials: "K.L.", what: "Intake Questionnaire", packet: "Your paperwork", sent: "2026-09-28", due: "2026-10-05", status: "overdue", daysOut: 8, url: "https://ehr.test/patients/p1?tab=paperwork" }, { id: "p2", initials: "K.L.", what: "Consent for Treatment", packet: "Your paperwork", sent: "2026-09-28", due: null, status: "not_started", daysOut: 8, url: "https://ehr.test/patients/p1?tab=paperwork" }] });
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    await me.ehr.refresh({ organizationId: orgId });
    const avery = (await db.getEmployeeByKind(orgId, "inbox"))!;
    const blank = { reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [] };
    const prompts: string[] = [];
    const systems: string[] = [];
    const llm = await import("./_core/llm");
    vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
      if (opts.schemaName !== "chat_decision") return {} as any;
      prompts.push(opts.prompt);
      systems.push(opts.system);
      // The model reaches for the personal calendar; with none connected, the EHR calendar is the one the practice means.
      if (prompts.length === 1) return { ...blank, action: "check_schedule", date: "2026-10-09", count: 1, reply: "Checking." } as any;
      return { ...blank, reply: "Two sessions tomorrow. Avery Price owes $360 and has a card on file; Kim Lee's intake packet is overdue." } as any;
    });
    const r = await me.chat.send({ organizationId: orgId, employeeId: avery.id, text: "Looking at the appointments scheduled for tomorrow, does anyone have a balance or forms that were sent and not completed?" });
    expect(asked).toContain("https://api.health.leaddash.io/api/employees/appointments?from=2026-10-09&to=2026-10-09");
    expect(systems[0]).toContain("ehr_read: read LeadDash EHR");
    expect(systems[0]).toContain("no personal calendar is connected, so a question about appointments or sessions always means the EHR");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Of these clients, 1 has a balance ($360.00 in all) and 1 has paperwork sent and not finished");
    expect(prompts[1]).toContain("Avery Price · Dr. Ashley Bryant · confirmed · balance $360.00 (card on file) · no paperwork out");
    expect(prompts[1]).toContain("Kim Lee · Dr. Ashley Bryant · confirmed · no balance · paperwork out: Intake Questionnaire (in Your paperwork), sent Sep 28, 2026 (overdue); Consent for Treatment (in Your paperwork), sent Sep 28, 2026");
    expect(r.reply!.content).toContain("Avery Price owes $360");
    expect(r.reply!.content).not.toContain("I don't have a calendar");
  });

  it("the Show, Initial or Hide switch changes how client names reach the screen, in chat and on the Work tabs, for that person only", async () => {
    const { orgId, owner } = await makeWorkspace("hc-ehr-names");
    const me = caller(owner);
    await me.organizations.update({ id: orgId, orgType: "healthcare" });
    vi.spyOn(ehr.tools, "fetchJson").mockImplementation(async (url: string) => {
      if (url.endsWith("/api/employees/ping")) return { ok: true, practice: "Legacy Family Services", locationId: "loc_1" };
      return snapshot({ balances: [{ id: "b1", name: "Avery Price", initials: "A.P.", cents: 36_000, lastPayment: "2026-08-04", cardOnFile: true, url: "https://ehr.test/patients/b1" }], lapsed: [{ id: "l1", name: "Ann Lee-Parker", initials: "A.L.", lastSeen: "2026-08-20", days: 49, clinician: "Dr. Ashley Bryant", url: "https://ehr.test/patients/l1" }] });
    });
    await me.ehr.connect({ organizationId: orgId, url: "https://api.health.leaddash.io", key: "ld-emp-0123456789abcdefghij" });
    await me.ehr.refresh({ organizationId: orgId });
    const avery = (await db.getEmployeeByKind(orgId, "inbox"))!;
    await db.createChatMessage({ organizationId: orgId, employeeId: avery.id, role: "employee", authorName: "Avery", threadUserId: owner.id, content: "Avery Price owes $360 and Ann Lee-Parker has not booked since Aug 20, 2026. avery price confirmed by text." });

    // Full names until the person chooses otherwise.
    expect((await me.ehr.nameMode()).mode).toBe("show");
    expect((await me.chat.list({ organizationId: orgId, employeeId: avery.id })).at(-1)!.content).toContain("Avery Price owes $360 and Ann Lee-Parker");

    await me.ehr.setNameMode({ mode: "initial" });
    const initial = await me.chat.list({ organizationId: orgId, employeeId: avery.id });
    expect(initial.at(-1)!.content).toBe("A. Price owes $360 and A. Lee-Parker has not booked since Aug 20, 2026. A. Price confirmed by text.");
    const v1 = await me.ehr.view({ organizationId: orgId });
    expect(v1.snapshot!.balances[0].name).toBe("A. Price");
    expect(v1.snapshot!.lapsed[0].name).toBe("A. Lee-Parker");
    expect((await me.chat.summaries({ organizationId: orgId })).find((x) => x.employeeId === avery.id)?.content).toContain("A. Price owes");

    await me.ehr.setNameMode({ mode: "hide" });
    const hidden = (await me.chat.list({ organizationId: orgId, employeeId: avery.id })).at(-1)!.content;
    expect(hidden).toBe(`${ehr.HIDDEN} owes $360 and ${ehr.HIDDEN} has not booked since Aug 20, 2026. ${ehr.HIDDEN} confirmed by text.`);
    expect(hidden).not.toContain("Price");
    const v2 = await me.ehr.view({ organizationId: orgId });
    expect(v2.snapshot!.balances[0]).toMatchObject({ name: ehr.HIDDEN, cents: 36_000, url: "https://ehr.test/patients/b1" });

    // The choice is the person's own: a teammate who may read this message still sees full names, and the stored message is untouched.
    const { reviewer } = await makeWorkspace("hc-ehr-names-other");
    await db.addOrganizationMember({ organizationId: orgId, userId: reviewer.id, role: "admin" });
    expect((await caller(reviewer).chat.list({ organizationId: orgId, employeeId: avery.id })).at(-1)!.content).toContain("Avery Price owes $360");
    expect((await db.listChatMessages(orgId, avery.id)).at(-1)!.content).toContain("Avery Price owes $360");

    // A name learned from a read on request is remembered too.
    ehr.rememberNames(orgId, ["Kim Lee"]);
    expect(ehr.forScreen(orgId, "hide", "Kim Lee at 11:00 AM; Kimberly Lee-Smith is not a known client.")).toBe(`${ehr.HIDDEN} at 11:00 AM; Kimberly Lee-Smith is not a known client.`);
    expect(ehr.initialForm("Cher")).toBe("Cher");
  });

  it("shortens or hides a client written as first name and last initial, the way people write in chat", () => {
    const names = ["Christina Gonzales", "Avery Price"];
    expect(ehr.redactText("initial", "Christina G called; Christina G. is rebooking. Avery Price and A. Price too.", names)).toBe("C. Gonzales called; C. Gonzales is rebooking. A. Price and A. Price too.");
    expect(ehr.redactText("hide", "christina g. at 2", names)).toBe(`${ehr.HIDDEN} at 2`);
    // Not a client: the first name on its own, or followed by another word.
    expect(ehr.redactText("initial", "Christina Gets it. Christina is here.", names)).toBe("Christina Gets it. Christina is here.");
  });
});
