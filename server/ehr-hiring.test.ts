import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import * as db from "./db";
import { ENV } from "./_core/env";

/**
 * Hiring from LeadDash EHR's People operations: the listing, its job page and its applicants are kept and run here,
 * for the practice's administrators only, and one practice never sees another's.
 */

const SECRET = "test-link-secret-hiring-0123456789";
let server: http.Server;
let base = "";
beforeAll(async () => {
  (ENV as { ehrLinkSecret: string }).ehrLinkSecret = SECRET;
  const app = express();
  app.use(express.json());
  (await import("./ehrTeam")).registerEhrTeam(app);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const A = { loc: "locAAAAhiring0000001", practice: "Juniper Row Therapy", tz: "America/Chicago" };
const B = { loc: "locBBBBhiring0000002", practice: "Maple Crest Counseling", tz: "America/Chicago" };
const admin = { email: "owner@juniper-hire.test", name: "Dana Ruiz", role: "admin" };
const staff = { email: "front@juniper-hire.test", name: "Marcus Bell", role: "front_desk" };
const other = { email: "owner@maple-hire.test", name: "Priya Shah", role: "admin" };

async function ask(practice: typeof A, user: typeof admin, name: string, body: unknown = {}) {
  const chat = await import("./ehrChat");
  const token = chat.signChatToken({ ...practice, scope: "all", user }, SECRET);
  const res = await fetch(`${base}/api/ehr-team/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-ehr-chat": token }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; result?: any; error?: string } };
}
const open = async (p: typeof A, user: typeof admin) => (await import("./ehrLink")).openFromEhr({ ...p, url: "https://api.health.leaddash.io", key: "ldemp_test_key", user, iat: 0, exp: 0 });

describe("Hiring from LeadDash EHR", () => {
  let id = 0;
  let orgA = 0;

  it("is for the practice's administrators, and starts empty", async () => {
    orgA = (await open(A, admin)).org.id;
    await open(B, other);
    expect((await ask(A, staff, "hiringBoard")).status).toBe(403);
    expect((await ask(A, admin, "hiringNope")).status).toBe(404);
    const r = await ask(A, admin, "hiringBoard");
    expect(r.status).toBe(200);
    expect(r.json.result.listings).toEqual([]);
    expect(r.json.result.careersUrl).toMatch(/\/careers\/[a-z0-9-]+$/);
    expect(r.json.result.stats).toEqual({ open: 0, applicantsThisMonth: 0, fresh: 0 });
  });

  it("keeps a listing the owner writes themselves, with their own pay, and checks its words", async () => {
    expect((await ask(A, admin, "hiringWrite", { role: "other", roleName: "", own: true })).status).toBe(400);
    expect((await ask(A, admin, "hiringWrite", { role: "therapist", own: true, payFrom: "90000", payTo: "60000" })).json.error).toBe("The low end of the range is more than the high end.");
    const w = await ask(A, admin, "hiringWrite", { role: "therapist", licenses: ["LPC", "LMFT", "Wizard"], employment: "1099", hours: "full", place: "both", payFrom: "$63,000", payTo: "81000", own: true });
    expect(w.status).toBe(200);
    id = w.json.result.id;
    const l = w.json.result.listings.find((x: any) => x.id === id);
    expect(l).toMatchObject({ title: "Licensed Therapist (LPC or LMFT)", employment: "1099", place: "both", payFrom: "63000", payTo: "81000", payUnit: "year", status: "draft", live: false, url: null, written: false, applicants: 0 });
    expect(l.licenses).toEqual(["LPC", "LMFT"]);
    // Nothing is posted until it is written.
    expect((await ask(A, admin, "hiringPost", { id })).status).toBe(409);
    expect((await ask(A, admin, "hiringSave", { id, title: "Licensed Therapist", about: "" })).json.error).toBe("Say a little about the role.");
    const s = await ask(A, admin, "hiringSave", { id, title: "Licensed Therapist (LPC or LMFT)", employment: "1099", hours: "full", place: "both", payFrom: "63000", payTo: "81000", licenses: ["LPC", "LMFT"], about: "We are adding a young, energetic therapist \u2014 with a steady caseload.", schedule: "60% of collected fees", duties: "Carry about 25 sessions a week\nWrite notes in LeadDash EHR", mustHave: "Full Oklahoma license", niceToHave: "Health insurance offered" });
    expect(s.status).toBe(200);
    const saved = s.json.result.listings.find((x: any) => x.id === id);
    expect(saved).toMatchObject({ schedule: "60% of collected fees", duties: "Carry about 25 sessions a week\nWrite notes in LeadDash EHR", mustHave: "Full Oklahoma license", written: true, status: "draft" });
    expect(saved.about).not.toMatch(/[\u2013\u2014]/);
    expect(saved.checks.map((c: any) => c.ok)).toEqual([true, false, false]);
    expect(saved.checks[1].text).toContain("young");
    expect(saved.checks[2].text).toContain("health insurance");
  });

  it("posts to the practice's careers page, gives the words to paste, and closes", async () => {
    // The words to paste need the job page to send people to.
    expect((await ask(A, admin, "hiringText", { id })).status).toBe(409);
    const p = await ask(A, admin, "hiringPost", { id });
    expect(p.status).toBe(200);
    const live = p.json.result.listings.find((x: any) => x.id === id);
    expect(live).toMatchObject({ status: "open", live: true });
    expect(live.url).toMatch(/\/careers\/[a-z0-9-]+\/licensed-therapist$/);
    expect(live.postedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(p.json.result.stats.open).toBe(1);
    const t = await ask(A, admin, "hiringText", { id });
    expect(t.json.result.text).toContain("Licensed Therapist (LPC or LMFT)");
    expect(t.json.result.text.trim().endsWith(`Apply: ${live.url}`)).toBe(true);
  });

  it("shows the applicants of that listing, moves a stage, and keeps the other practice out", async () => {
    const a = await db.createHrPerson({ organizationId: orgA, roleId: id, source: "applicant", stage: "new", name: "Jordan Ellis", credentials: "LPC", email: "jordan@example.test", phone: "405-555-0100", resumeText: "Six years in group practice.", fitScore: 82, fitReason: "Meets the license and the caseload.", appliedOn: "Dec 25, 2026" } as any);
    await db.createHrPerson({ organizationId: orgA, roleId: null, source: "prospect", stage: "prospect", name: "Not An Applicant" } as any);
    const r = await ask(A, admin, "hiringPeople", { id });
    expect(r.status).toBe(200);
    expect(r.json.result.applicants).toHaveLength(1);
    expect(r.json.result.applicants[0]).toMatchObject({ name: "Jordan Ellis", license: "LPC", email: "jordan@example.test", applied: "Dec 25, 2026", stage: "new", hasResume: true, fit: 82, fitReason: "Meets the license and the caseload." });
    expect(JSON.stringify(r.json.result)).not.toContain("Six years");
    const board = await ask(A, admin, "hiringBoard");
    expect(board.json.result.listings.find((x: any) => x.id === id)).toMatchObject({ applicants: 1, fresh: 1 });
    expect((await ask(A, admin, "hiringStage", { personId: a.id, stage: "hired" })).status).toBe(400);
    const m = await ask(A, admin, "hiringStage", { personId: a.id, stage: "interview" });
    expect(m.json.result.applicant.stage).toBe("interview");
    // The other practice: none of it.
    expect((await ask(B, other, "hiringBoard")).json.result.listings).toEqual([]);
    for (const [name, body] of [["hiringPeople", { id }], ["hiringSave", { id, title: "x", about: "y" }], ["hiringPost", { id }], ["hiringClose", { id }], ["hiringText", { id }], ["hiringStage", { personId: a.id, stage: "passed" }]] as const) {
      expect((await ask(B, other, name, body)).status, name).toBe(404);
    }
    const c = await ask(A, admin, "hiringClose", { id });
    expect(c.json.result.listings.find((x: any) => x.id === id)).toMatchObject({ status: "closed", live: false, url: null, applicants: 1 });
  });
});
