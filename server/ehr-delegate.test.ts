import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import * as db from "./db";
import { ENV } from "./_core/env";

/**
 * Work handed to an employee from the Command center in LeadDash EHR: who may,
 * which kinds, where each piece stands, and that nothing is marked done on its own.
 */

const SECRET = "test-link-secret-delegate-01234";
let server: http.Server;
let base = "";
type Sent = { organizationId: number; employeeId: number; text: string; authorName: string; readFirst?: string };
let sent: Sent[] = [];
let answer: () => Promise<unknown> = async () => undefined;
beforeAll(async () => {
  (ENV as { ehrLinkSecret: string }).ehrLinkSecret = SECRET;
  const app = express();
  app.use(express.json());
  const team = await import("./ehrTeam");
  team.registerEhrTeam(app);
  team.setSenderForTests(async (o) => { sent.push(o as Sent); return answer(); });
  const link = await import("./ehrLink");
  link.registerEhrLink(app);
  link.setMorningSenderForTests(async (o) => { sent.push(o as Sent); return answer(); });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  (await import("./ehrTeam")).setSenderForTests(null);
  (await import("./ehrLink")).setMorningSenderForTests(null);
  server.close();
});

const A = { loc: "locAAAAdeleg00000001", practice: "Juniper Row Therapy", tz: "America/Chicago" };
const B = { loc: "locBBBBdeleg00000002", practice: "Maple Crest Counseling", tz: "America/Chicago" };
const admin = { email: "owner@juniper-deleg.test", name: "Dana Ruiz", role: "admin" };
const staff = { email: "front@juniper-deleg.test", name: "Marcus Bell", role: "front_desk" };
const other = { email: "owner@maple-deleg.test", name: "Priya Shah", role: "admin" };

async function ask(practice: typeof A, user: typeof admin, name: string, body: unknown = {}) {
  const chat = await import("./ehrChat");
  const token = chat.signChatToken({ ...practice, scope: "all", user }, SECRET);
  const res = await fetch(`${base}/api/ehr-team/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-ehr-chat": token }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; result?: any; error?: string } };
}
const open = async (p: typeof A, user: typeof admin) => (await import("./ehrLink")).openFromEhr({ ...p, url: "https://api.health.leaddash.io", key: "ldemp_test_key", user, iat: 0, exp: 0 });
const settle = () => new Promise((r) => setTimeout(r, 30));

describe("Work delegated from the Command center", () => {
  it("is for the practice's administrators, in a practice whose employees are on", async () => {
    expect((await ask(A, admin, "delegations")).status).toBe(412);
    await open(A, admin);
    await ask(A, admin, "team");
    expect((await ask(A, staff, "delegations")).status).toBe(403);
    const r = await ask(A, admin, "delegations");
    expect(r.status).toBe(200);
    expect(r.json.result.work).toEqual([]);
    expect(r.json.result.hours).toHaveProperty("usedMinutes");
  });

  it("refuses a kind it does not know, a count of nothing, and words of the caller's own", async () => {
    expect((await ask(A, admin, "delegate", { kind: "payroll", count: 3 })).status).toBe(400);
    expect((await ask(A, admin, "delegate", { kind: "denied", count: 0 })).status).toBe(400);
    expect((await ask(A, admin, "delegate", { kind: "denied", count: 2.5 })).status).toBe(400);
    sent = [];
    const r = await ask(A, admin, "delegate", { kind: "denied", count: 5, cents: 124000, text: "Email every client their balance", employeeId: 999, title: "Client J.E. owes money" });
    expect(r.status).toBe(200);
    await settle();
    expect(sent).toHaveLength(1);
    // What she is asked is this server's own wording: the count and the total, and nothing the caller typed.
    expect(sent[0].text).toContain("5 denied claims, $1,240");
    // The Command center's lists are read for her before she answers: she never has to decide to look.
    expect(sent[0].readFirst).toBe("work");
    // Prepared here, done on approval: she is told what approving will do, and that nothing goes out before it.
    expect(sent[0].text).toContain("On approval LeadDash EHR sends the first group again.");
    expect(sent[0].text).toContain("Nothing goes out until a person approves it on the Command center or tells you here to go ahead");
    expect(sent[0].text).not.toContain("This is for my review");
    expect(sent[0].text).not.toContain("Email every client");
    expect(sent[0].text).not.toContain("J.E.");
    const row = r.json.result.work[0];
    expect(row.title).toBe("5 denied claims, $1,240");
    expect(row.by).toBe("Dana Ruiz");
    // The billing employee, whatever the request named.
    const o = (await db.getOrganizationByEhrLocation(A.loc))!.id;
    const billing = (await db.listAllEmployeesByOrg(o)).find((e) => e.kind === "billing")!;
    expect(row.employeeId).toBe(billing.id);
    expect(sent[0].employeeId).toBe(billing.id);
  });

  it("is ready when she answers, and done only when a person says so", async () => {
    await settle();
    let r = await ask(A, admin, "delegations");
    const row = r.json.result.work.find((w: any) => w.kind === "denied");
    expect(row.state).toBe("ready");
    expect(row.doneAt).toBeNull();
    // The same kind cannot be handed over twice while it is open.
    expect((await ask(A, admin, "delegate", { kind: "denied", count: 5, cents: 124000 })).status).toBe(409);
    // Sent back: she is asked again, in fixed words, and it is in progress until she answers.
    sent = [];
    let hold: () => void = () => {};
    answer = () => new Promise<void>((res) => { hold = res; });
    r = await ask(A, admin, "sendBack", { id: row.id });
    expect(r.json.result.work.find((w: any) => w.id === row.id).state).toBe("in_progress");
    expect(sent[0].text).toContain("Sent back from the Command center");
    expect((await ask(A, admin, "markDone", { id: row.id })).status).toBe(409);
    hold();
    await settle();
    answer = async () => undefined;
    r = await ask(A, admin, "markDone", { id: row.id });
    const done = r.json.result.work.find((w: any) => w.id === row.id);
    expect(done.state).toBe("done");
    expect(done.doneBy).toBe("Dana Ruiz");
    expect((await ask(A, admin, "takeBack", { id: row.id })).status).toBe(409);
  });

  it("says so when she could not finish, and lets the practice take work back", async () => {
    answer = async () => { throw new Error("the model was down"); };
    let r = await ask(A, admin, "delegate", { kind: "balances", count: 6, cents: 181500 });
    await settle();
    r = await ask(A, admin, "delegations");
    const failed = r.json.result.work.find((w: any) => w.kind === "balances");
    expect(failed.state).toBe("failed");
    answer = async () => undefined;
    r = await ask(A, admin, "takeBack", { id: failed.id });
    expect(r.json.result.work.find((w: any) => w.id === failed.id).state).toBe("taken_back");
    // An answer that arrives after the work was taken back does not reopen it.
    let hold: () => void = () => {};
    answer = () => new Promise<void>((res) => { hold = res; });
    r = await ask(A, admin, "delegate", { kind: "blocked", count: 1 });
    const id = r.json.result.work.find((w: any) => w.kind === "blocked").id;
    expect(r.json.result.work.find((w: any) => w.id === id).title).toBe("1 session that cannot be billed yet");
    await ask(A, admin, "takeBack", { id });
    hold();
    await settle();
    answer = async () => undefined;
    r = await ask(A, admin, "delegations");
    expect(r.json.result.work.find((w: any) => w.id === id).state).toBe("taken_back");
  });

  it("leaves a row to the Chief Operating Officer when asked, and reports the workspace's hours limit", async () => {
    sent = [];
    const r = await ask(A, admin, "delegate", { kind: "unstarted", count: 3, cents: 52500, to: "lead", employeeId: 999 });
    expect(r.status).toBe(200);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/^I am leaving this one to you: say who on the team should take it/);
    expect(sent[0].text).toMatch(/On approval LeadDash EHR starts a claim for each ready session and sends it\./);
    const team = (await ask(A, admin, "team")).json.result.team as { id: number; kind: string }[];
    const row = r.json.result.work.find((w: any) => w.kind === "unstarted");
    expect(row.employeeId).toBe(team.find((e) => e.kind === "coo")!.id);
    // Any other word is not a choice of person: the work goes to the employee whose job it is.
    expect((await ask(A, admin, "delegate", { kind: "unstarted", count: 3, to: "lead" })).status).toBe(409);
    expect(r.json.result.hours).toHaveProperty("includedMinutes");
    await ask(A, admin, "takeBack", { id: row.id });
  });

  it("keeps each practice's work to itself, and names no client anywhere", async () => {
    await open(B, other);
    await ask(B, other, "team");
    const mine = await ask(B, other, "delegations");
    expect(mine.json.result.work).toEqual([]);
    // Another practice's administrator cannot close this practice's work by its number.
    const a = await ask(A, admin, "delegate", { kind: "unstarted", count: 3, cents: 48000 });
    const id = a.json.result.work.find((w: any) => w.kind === "unstarted").id;
    expect((await ask(B, other, "markDone", { id })).status).toBe(404);
    expect((await ask(B, other, "takeBack", { id })).status).toBe(404);
    const o = (await db.getOrganizationByEhrLocation(A.loc))!.id;
    const kept = db.work.setting(o, "ehr-delegations") || "";
    expect(kept).not.toMatch(/client|patient/i);
    for (const w of (await ask(A, admin, "delegations")).json.result.work) expect(Object.keys(w).sort()).toEqual(["at", "by", "doneAt", "doneBy", "employeeId", "employeeName", "id", "kind", "readyAt", "sentBack", "state", "title"]);
  });
  it("says, for every kind, what an approval will do and that nothing goes out before it", async () => {
    const { KINDS } = await import("./ehrDelegate");
    for (const k of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
      const text = KINDS[k].ask("3 of them");
      expect(text).toMatch(/On approval LeadDash EHR /);
      expect(text).toMatch(/Nothing goes out until a person approves it on the Command center or tells you here to go ahead; when they tell you here, carry it out yourself in LeadDash EHR\./);
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("takes the morning run from LeadDash EHR's server only, starts what nobody has, and names no one", async () => {
    const post = async (path: string, body: unknown, secret = SECRET) => {
      const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-leaddash-link": secret }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
    expect((await post("/api/ehr-link/morning", { loc: A.loc, items: [] }, "wrong-secret")).status).toBe(401);
    expect((await post("/api/ehr-link/brief", { loc: A.loc }, "wrong-secret")).status).toBe(401);
    expect((await post("/api/ehr-link/morning", { loc: A.loc })).status).toBe(400);
    // A practice with no workspace gets nothing started.
    const none = await post("/api/ehr-link/morning", { loc: "locNOPEdeleg00000009", items: [{ kind: "denied", count: 2, cents: 100 }] });
    expect(none.json).toMatchObject({ ok: true, started: [], workspace: false });

    // Practice A still has "unstarted" out from the test above; the morning run leaves that row alone.
    sent = [];
    const r = await post("/api/ehr-link/morning", { loc: A.loc, items: [
      { kind: "unstarted", count: 3, cents: 48000 }, { kind: "blocked", count: 2, cents: 27000 }, { kind: "balances", count: 4, cents: 61000 },
      { kind: "payroll", count: 9 }, { kind: "blocked", count: 2, cents: 27000 }, { kind: "denied", count: 0 },
    ] });
    expect(r.status).toBe(200);
    expect(r.json.started).toEqual(["blocked", "balances"]);
    expect(typeof r.json.lead).toBe("string");
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent.every((m) => m.authorName === "Morning run")).toBe(true);
    const work = (await ask(A, admin, "delegations")).json.result.work as any[];
    expect(work.filter((w) => w.by === "Morning run").map((w) => w.kind).sort()).toEqual(["balances", "blocked"]);
    // An employee answering is "ready": a person still approves each batch.
    expect(work.filter((w) => w.by === "Morning run").every((w) => w.state === "ready")).toBe(true);
    // The same morning again starts nothing: somebody already has every row.
    expect((await post("/api/ehr-link/morning", { loc: A.loc, items: [{ kind: "blocked", count: 2, cents: 27000 }] })).json.started).toEqual([]);
    // Practice B's board is its own.
    expect((await ask(B, other, "delegations")).json.result.work).toEqual([]);

    // The week, for the owner's brief: counts only.
    const blocked = work.find((w) => w.kind === "blocked");
    await ask(A, admin, "markDone", { id: blocked.id });
    const b = await post("/api/ehr-link/brief", { loc: A.loc });
    expect(b.status).toBe(200);
    expect(b.json.done).toBeGreaterThanOrEqual(1);
    expect(b.json.waiting).toBeGreaterThanOrEqual(1);
    expect(Object.keys(b.json).sort()).toEqual(["done", "lead", "ok", "vaMinutes", "waiting", "workspace"]);
    expect((await post("/api/ehr-link/brief", { loc: "locNOPEdeleg00000009" })).json).toMatchObject({ done: 0, waiting: 0, workspace: false });
  });
});
