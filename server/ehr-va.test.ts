import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import * as db from "./db";
import { ENV } from "./_core/env";

/**
 * Certified VA work from LeadDash EHR: it lands as a task in LeadDash's own workspace, names no client,
 * is timed without rounding, is checked by an owner or admin only, and one practice never sees another's.
 */

const SECRET = "test-link-secret-va-0123456789";
const SLUG = "va-home-test";
let server: http.Server;
let base = "";
let home = 0;
let owner = 0;
let va = 0;
beforeAll(async () => {
  (ENV as { ehrLinkSecret: string }).ehrLinkSecret = SECRET;
  const app = express();
  app.use(express.json());
  (await import("./ehrTeam")).registerEhrTeam(app);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { delete process.env.VA_WORKSPACE_SLUG; server.close(); });

const A = { loc: "locAAAAvawork0000001", practice: "Juniper Row Therapy", tz: "America/Chicago" };
const B = { loc: "locBBBBvawork0000002", practice: "Maple Crest Counseling", tz: "America/Chicago" };
const admin = { email: "owner@juniper-va.test", name: "Dana Ruiz", role: "admin" };
const staff = { email: "front@juniper-va.test", name: "Marcus Bell", role: "front_desk" };
const other = { email: "owner@maple-va.test", name: "Priya Shah", role: "admin" };

async function ask(practice: typeof A, user: typeof admin, name: string, body: unknown = {}) {
  const chat = await import("./ehrChat");
  const token = chat.signChatToken({ ...practice, scope: "all", user }, SECRET);
  const res = await fetch(`${base}/api/ehr-team/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-ehr-chat": token }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; result?: any; error?: string } };
}
const open = async (p: typeof A, user: typeof admin) => (await import("./ehrLink")).openFromEhr({ ...p, url: "https://api.health.leaddash.io", key: "ldemp_test_key", user, iat: 0, exp: 0 });

describe("Certified VA work from LeadDash EHR", () => {
  it("is off until LeadDash's own workspace is named, and is for the practice's administrators", async () => {
    await open(A, admin);
    await ask(A, admin, "team");
    process.env.VA_WORKSPACE_SLUG = "no-such-workspace";
    expect((await ask(A, admin, "vaWork")).status).toBe(412);
    const o = await db.createUser({ email: "boss@va-home.test", name: "Avery Stone" });
    const v = await db.createUser({ email: "va@va-home.test", name: "Noor Haddad" });
    owner = o.id; va = v.id;
    const org = await db.createOrganization({ name: "VA Home", slug: SLUG, ownerId: owner } as any);
    home = org.id;
    const members = await db.listMembers(home);
    if (!members.some((m) => m.userId === owner)) await db.addOrganizationMember({ organizationId: home, userId: owner, role: "owner" } as any);
    await db.addOrganizationMember({ organizationId: home, userId: va, role: "member" } as any);
    process.env.VA_WORKSPACE_SLUG = SLUG;
    expect((await ask(A, staff, "vaWork")).status).toBe(403);
    const r = await ask(A, admin, "vaWork");
    expect(r.status).toBe(200);
    expect(r.json.result.work).toEqual([]);
    expect(r.json.result.hours.usedMinutes).toBe(0);
  });

  it("makes a task in the practice's own list, with no words from the caller, and goes first to owners and admins", async () => {
    expect((await ask(A, admin, "vaDelegate", { kind: "notes", count: 3 })).status).toBe(400);
    expect((await ask(A, admin, "vaDelegate", { kind: "denied", count: -1 })).status).toBe(400);
    const r = await ask(A, admin, "vaDelegate", { kind: "denied", count: 5, cents: 124000, title: "Call T.D. about her claim", note: "client name here" });
    expect(r.status).toBe(200);
    expect(r.json.result.work).toHaveLength(1);
    expect(r.json.result.work[0]).toMatchObject({ kind: "denied", title: "Follow up on 5 denied claims, $1,240", state: "waiting", minutes: 0 });
    const folder = db.work.folders.all(home).find((f) => f.name === "VA work")!;
    const list = db.work.lists.all(home).find((l) => l.folderId === folder.id)!;
    expect(list.name).toBe("Juniper Row Therapy");
    const tasks = db.work.tasks.where(home, "listId", list.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].name + tasks[0].description).not.toMatch(/T\.D\.|client name here/);
    expect(JSON.parse(tasks[0].assignees).map((a: any) => a.id)).toEqual([owner]);
    expect((await ask(A, admin, "vaDelegate", { kind: "denied", count: 5, cents: 124000 })).status).toBe(409);
  });

  it("counts the timer's minutes as they are, and only an owner or admin marks the work checked", async () => {
    const { updateTask } = await import("./work/projects");
    const { addTime } = await import("./work/pjTime");
    const task = db.work.tasks.all(home)[0];
    const asVa = { type: "user" as const, id: va, name: "Noor Haddad" };
    const asOwner = { type: "user" as const, id: owner, name: "Avery Stone" };
    await updateTask(home, task.id, { assignees: [{ type: "user", id: va, name: "Noor Haddad" }], status: "in progress" }, asOwner);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    addTime(home, task.id, { who: { type: "user", id: va, name: "Noor Haddad" }, day: today, minutes: 37, note: "", billable: true }, asVa as any);
    let r = await ask(A, admin, "vaWork");
    expect(r.json.result.work[0]).toMatchObject({ state: "in_progress", minutes: 37, with: ["Noor"] });
    expect(r.json.result.hours.usedMinutes).toBe(37);
    expect((await ask(A, admin, "vaTakeBack", { id: r.json.result.work[0].id })).status).toBe(409);
    await expect(updateTask(home, task.id, { status: "checked" }, asVa)).rejects.toThrow(/owner or admin/);
    await updateTask(home, task.id, { status: "ready to check" }, asVa);
    expect((await ask(A, admin, "vaWork")).json.result.work[0].state).toBe("checking");
    await updateTask(home, task.id, { status: "checked" }, asOwner);
    r = await ask(A, admin, "vaWork");
    expect(r.json.result.work[0].state).toBe("done");
    // The next piece of work goes to the VA who held the last one.
    await ask(A, admin, "vaDelegate", { kind: "balances", count: 6, cents: 181500 });
    const newest = db.work.tasks.all(home).sort((a, b) => b.id - a.id)[0];
    expect(JSON.parse(newest.assignees).map((a: any) => a.id)).toEqual([va]);
    r = await ask(A, admin, "vaTakeBack", { id: (await ask(A, admin, "vaWork")).json.result.work[0].id });
    expect(r.json.result.work[0].state).toBe("taken_back");
    expect(db.work.tasks.get(home, newest.id)).toBeNull();
  });

  it("keeps one practice's VA work and hours from another, and sends back no client and no task id", async () => {
    await open(B, other);
    await ask(B, other, "team");
    const b = await ask(B, other, "vaWork");
    expect(b.json.result.work).toEqual([]);
    expect(b.json.result.hours.usedMinutes).toBe(0);
    expect((await ask(B, other, "vaTakeBack", { id: 1 })).status).toBe(404);
    await ask(B, other, "vaDelegate", { kind: "denied", count: 2, cents: 0 });
    expect(db.work.lists.all(home).map((l) => l.name).sort()).toEqual(["Juniper Row Therapy", "Maple Crest Counseling"]);
    const a = await ask(A, admin, "vaWork");
    expect(a.json.result.work.every((w: any) => !/2 denied/.test(w.title))).toBe(true);
    expect(Object.keys(a.json.result.work[0]).sort()).toEqual(["at", "by", "doneAt", "id", "kind", "limitMinutes", "minutes", "state", "title", "with"]);
  });

  it("takes every kind of work on the board, with the hours the practice authorized", async () => {
    const C = { loc: "locCCCCvawork0000003", practice: "Cedar Point Counseling", tz: "America/Chicago" };
    const boss = { email: "owner@cedar-va.test", name: "Priya Shah", role: "admin" };
    await open(C, boss);
    await ask(C, boss, "team");
    for (const kind of ["denied", "balances", "unstarted", "blocked", "ready"]) expect((await ask(C, boss, "vaDelegate", { kind, count: 3, cents: 30000, limitMinutes: 180 })).status).toBe(200);
    const r = await ask(C, boss, "vaDelegate", { kind: "paperwork", count: 0, limitMinutes: 9999 });
    expect(r.status).toBe(200);
    const titles = r.json.result.work.map((w: any) => w.title);
    expect(titles).toContain("Remind clients to complete paperwork");
    expect(titles).toContain("File claims for 3 sessions with no claim, $300");
    expect(titles).toContain("File 3 claims that are ready, $300");
    expect(r.json.result.work.find((w: any) => w.kind === "paperwork").limitMinutes).toBe(60);
    expect(r.json.result.work.find((w: any) => w.kind === "ready").limitMinutes).toBe(180);
    const list = db.work.lists.all(home).find((l) => l.name === "Cedar Point Counseling")!;
    expect(db.work.tasks.where(home, "listId", list.id).map((x) => x.timeEstimate).sort()).toEqual([180, 180, 180, 180, 180, 60].sort());
  });

  it("leaves every other list's statuses alone", async () => {
    const { createTask, updateTask, DEFAULT_STATUSES } = await import("./work/projects");
    const list = db.work.lists.insert({ organizationId: home, folderId: null, name: "Ordinary list", statuses: JSON.stringify(DEFAULT_STATUSES), sort: 1 });
    const t = await createTask(home, { listId: list.id, name: "An ordinary task" }, { type: "user", id: va, name: "Noor Haddad" });
    const done = await updateTask(home, t.id, { status: "complete" }, { type: "user", id: va, name: "Noor Haddad" });
    expect(done.status).toBe("complete");
  });
});
