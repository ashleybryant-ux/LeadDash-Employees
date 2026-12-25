/**
 * Hiring from LeadDash EHR's People operations (2026-12-25).
 *
 * A Group Partner practice writes a job listing, posts it and sees its applicants from inside LeadDash EHR. All of the
 * work is done here, on this server, with the hiring this app already has (employees/jobs.ts, employees/hiring.ts and
 * the public careers page in careers.ts): the role, the description the HR employee writes, the job page with
 * Google's job markup, and the applicants. LeadDash EHR only draws the screens and asks through ehrTeam.ts, as a
 * signed-in administrator of that practice, for that practice's own workspace.
 *
 * Applicants are not clients. Nothing here is client or health information, and nothing is read from LeadDash EHR.
 */
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import type { HrPerson, HrRole, Organization } from "../drizzle/schema";
import { ENV } from "./_core/env";
import { jobView, lines, postText, publish, readJd, saveDescription, unpublish, writeJobDescription, type JobDescription } from "./employees/jobs";
import { parse } from "./employees/hiring";

const LICENSES = ["LPC", "LMFT", "LCSW", "Psychologist", "Candidate"];
const OFFERS: Record<string, string> = { billing: "Billing and claims handled", scheduling: "Scheduling handled", referrals: "Referrals provided", office: "Furnished office", telehealth: "Telehealth platform provided", supervision: "Supervision provided", ce: "Continuing education allowance", health: "Health insurance", pto: "Paid time off", flexible: "Flexible schedule" };
const ROLES: Record<string, string> = { therapist: "Therapist", intern: "Intern", supervisor: "Supervisor", frontdesk: "Front desk", biller: "Biller", other: "Other" };
const CLINICAL = ["therapist", "intern", "supervisor"];
/** The stages LeadDash EHR may set. Offers, hiring paperwork and offboarding stay in LeadDash Employees. */
const STAGES = ["new", "interview", "passed"] as const;
const MAX_ROLES = 60;

const bad = (message: string, code: "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" = "BAD_REQUEST") => new TRPCError({ code, message });
const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const block = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => text(x, 200)).filter(Boolean).join("\n") : String(v ?? "").replace(/\r/g, "").split("\n").map((x) => x.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n")).replace(/\s*[\u2013\u2014]\s*/g, ", ").slice(0, max);
const money = (v: unknown, label: string) => {
  const raw = String(v ?? "").replace(/[$,\s]/g, "");
  if (!raw) return "";
  if (!/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 10_000_000) throw bad(`${label} needs a number.`);
  return String(Math.round(Number(raw) * 100) / 100);
};
const dollars = (n: string) => `$${Number(n).toLocaleString("en-US")}`;

/* THREE CHECKS, read off the words (not legal review). Shown before a listing is posted. */
const RISKY = ["young", "youthful", "recent graduate", "recent grad", "digital native", "energetic", "mature", "male", "female", "he or she", "married", "single", "no kids", "no children", "healthy", "able-bodied", "able bodied", "native english", "christian", "church"];
const NOT_1099 = ["benefits", "paid time off", "pto", "health insurance", "set schedule", "required hours", "must work", "retirement"];
const found = (words: string[], hay: string) => words.filter((w) => new RegExp(`(^|[^a-z])${w.replace(/[-\s]+/g, "[-\\s]+")}([^a-z]|$)`, "i").test(hay));
export function checksFor(l: { title: string; about: string; schedule: string; duties: string; mustHave: string; niceToHave: string; employment: string; payFrom: string }) {
  const all = [l.title, l.about, l.schedule, l.duties, l.mustHave, l.niceToHave].join("\n");
  const paid = !!l.payFrom || /\$\s?\d|\d\s?%/.test(l.schedule);
  const out = [{ ok: paid, text: paid ? "Pay is shown, which Google and most job boards ask for" : "Pay is not shown. Google and most job boards ask for it." }];
  const risky = found(RISKY, all);
  out.push({ ok: risky.length === 0, text: risky.length === 0 ? "No wording about age, gender, family status or health" : `Look again at this wording: ${risky.join(", ")}` });
  if (l.employment === "1099") {
    const promised = found(NOT_1099, all);
    out.push({ ok: promised.length === 0, text: promised.length === 0 ? "1099 role does not promise set hours or benefits" : `A 1099 role usually does not list these: ${promised.join(", ")}` });
  }
  return out;
}

/** A role as LeadDash EHR's Hiring screens show it. */
function listing(org: Pick<Organization, "slug">, role: HrRole, people: HrPerson[]) {
  const jd = readJd(role);
  const mine = people.filter((p) => p.roleId === role.id);
  const view = jobView(org, role, mine.length);
  const l = {
    id: role.id, title: role.title, employment: role.employment, hours: role.hours, place: role.place, payFrom: role.payFrom ?? "", payTo: role.payTo ?? "", payUnit: Number(role.payFrom) > 0 && Number(role.payFrom) < 1000 ? "hour" : "year",
    licenses: parse<string[]>(role.licenses, []), about: jd?.about ?? "", schedule: jd?.schedule ?? "", duties: jd?.duties ?? "", mustHave: role.mustHave ?? "", niceToHave: role.niceToHave ?? "",
  };
  return {
    ...l,
    status: view.live ? ("open" as const) : role.status === "closed" ? ("closed" as const) : ("draft" as const),
    live: view.live, url: view.jobUrl, postedAt: view.liveSince ? new Date(view.liveSince).toISOString() : "", written: !!jd?.duties,
    applicants: mine.length, fresh: mine.filter((p) => p.stage === "new").length, checks: checksFor(l),
  };
}

export async function hiringBoard(orgId: number) {
  const org = (await db.getOrganizationById(orgId))!;
  const people = await db.listHrPeople(orgId, "applicant");
  const roles = await db.listHrRoles(orgId);
  const month = new Date().toISOString().slice(0, 7);
  const listings = roles.map((r) => listing(org, r, people));
  return {
    practice: org.name, careersUrl: `${ENV.appUrl}/careers/${org.slug}`, roles: ROLES, licenses: LICENSES, offers: OFFERS, clinical: CLINICAL,
    stats: { open: listings.filter((l) => l.live).length, applicantsThisMonth: people.filter((p) => p.roleId && new Date(p.createdAt).toISOString().slice(0, 7) === month).length, fresh: listings.reduce((t, l) => t + l.fresh, 0) },
    listings,
  };
}

async function roleOf(orgId: number, id: unknown) {
  const role = Number.isInteger(Number(id)) ? await db.getHrRole(Number(id), orgId) : null;
  if (!role) throw bad("That listing was not found.", "NOT_FOUND");
  return role;
}

/** The columns a listing keeps, from what the screen sent. */
function facts(i: Record<string, unknown>) {
  const title = text(i.title, 120);
  if (!title) throw bad("Give the listing a job title.");
  let payFrom = money(i.payFrom, "The low end of the range");
  let payTo = money(i.payTo, "The high end of the range");
  if (payFrom && !payTo) payTo = payFrom;
  if (payTo && !payFrom) payFrom = payTo;
  if (Number(payFrom) > Number(payTo)) throw bad("The low end of the range is more than the high end.");
  return {
    title,
    employment: i.employment === "w2" ? ("w2" as const) : ("1099" as const),
    hours: i.hours === "part" ? ("part" as const) : ("full" as const),
    place: i.place === "in_person" ? ("in_person" as const) : i.place === "telehealth" ? ("telehealth" as const) : ("both" as const),
    payFrom: payFrom || null, payTo: payTo || null,
    licenses: JSON.stringify((Array.isArray(i.licenses) ? i.licenses : []).filter((x): x is string => typeof x === "string" && LICENSES.includes(x))),
  };
}

/** New listing: the role is made, then the HR employee writes its description from the owner's choices. Pay is the owner's own words and numbers. */
export async function hiringWrite(orgId: number, i: Record<string, unknown>) {
  if ((await db.listHrRoles(orgId)).length >= MAX_ROLES) throw bad(`${MAX_ROLES} listings are saved. Close one first.`, "CONFLICT");
  const roleKey = Object.prototype.hasOwnProperty.call(ROLES, String(i.role)) ? String(i.role) : "therapist";
  const roleName = roleKey === "other" ? text(i.roleName, 60) : ROLES[roleKey];
  if (!roleName) throw bad("Name the role.");
  const f = facts({ ...i, title: roleName });
  const licenses = parse<string[]>(f.licenses, []);
  const title = licenses.length && CLINICAL.includes(roleKey) ? `Licensed ${roleName} (${licenses.length > 1 ? `${licenses.slice(0, -1).join(", ")} or ${licenses[licenses.length - 1]}` : licenses[0]})` : roleName;
  const offers = (Array.isArray(i.offers) ? i.offers : []).filter((k): k is string => typeof k === "string" && !!OFFERS[k]).map((k) => OFFERS[k]);
  const sessions = Math.max(0, Math.min(80, Math.round(Number(i.sessions) || 0)));
  const payShown = text(i.payShown, 160);
  const role = await db.createHrRole({ organizationId: orgId, ...f, title, mustHave: licenses.length ? `Full license: ${licenses.join(", ")}` : null });
  if (i.own === true) return { id: role.id, ...(await hiringBoard(orgId)) };
  const notes = [
    sessions && CLINICAL.includes(roleKey) ? `Caseload: about ${sessions} sessions a week.` : "",
    payShown ? `Pay, in the owner's words, to use exactly in the schedule line: ${payShown}.` : "Pay is not set: leave pay out.",
    offers.length ? `The practice offers only these, and nothing else may be promised: ${offers.join("; ")}.` : "The practice listed no benefits: promise none.",
    f.employment === "1099" ? "This is an independent contractor role: do not promise benefits, set hours or a set schedule." : "",
    i.length === "concise" ? "Keep it short: about in one or two sentences and at most three duties." : "",
  ].filter(Boolean).join("\n");
  try {
    await writeJobDescription(orgId, role.id, notes);
  } catch (err) {
    // The role stays as a draft the owner can write themselves; the screen says the writing did not happen.
    console.warn(`[ehr-hiring] writing a listing in workspace ${orgId} failed:`, err instanceof Error ? err.message : "error");
    return { id: role.id, notWritten: err instanceof TRPCError ? err.message : "The listing could not be written just now. Write it yourself, or try again.", ...(await hiringBoard(orgId)) };
  }
  return { id: role.id, ...(await hiringBoard(orgId)) };
}

/** Edit, Save. A live job is sent again by saveDescription, so its page shows the new words. */
export async function hiringSave(orgId: number, i: Record<string, unknown>) {
  const role = await roleOf(orgId, i.id);
  const f = facts(i);
  const about = block(i.about, 600);
  if (!about) throw bad("Say a little about the role.");
  const old = readJd(role);
  const jd: JobDescription = { about, schedule: old?.schedule ?? "", duties: old?.duties ?? "", howToApply: old?.howToApply || "Apply on the job page", ...(old?.hoursPerWeek ? { hoursPerWeek: old.hoursPerWeek } : {}) };
  await db.updateHrRole(role.id, orgId, { ...f, jd: JSON.stringify(jd) });
  await saveDescription(orgId, role.id, { title: f.title, schedule: text(i.schedule, 200), duties: block(i.duties, 1600), mustHave: block(i.mustHave, 1000), niceToHave: block(i.niceToHave, 1000) });
  return hiringBoard(orgId);
}

export async function hiringPost(orgId: number, i: Record<string, unknown>) {
  const role = await roleOf(orgId, i.id);
  if (!readJd(role)?.duties) throw bad("Write the listing before posting it.", "CONFLICT");
  await publish(orgId, role.id);
  return hiringBoard(orgId);
}

/** Close: the job comes off the careers page and every place it was sent. Its applicants stay. */
export async function hiringClose(orgId: number, i: Record<string, unknown>) {
  const role = await roleOf(orgId, i.id);
  await unpublish(orgId, role.id);
  await db.updateHrRole(role.id, orgId, { status: "closed" });
  return hiringBoard(orgId);
}

/** The words to paste where nothing posts by itself (Indeed, association boards, groups), ending with the job page. */
export async function hiringText(orgId: number, i: Record<string, unknown>) {
  const role = await roleOf(orgId, i.id);
  const org = (await db.getOrganizationById(orgId))!;
  const jd = readJd(role);
  if (!jd?.duties) throw bad("Write the listing before copying it.", "CONFLICT");
  const view = jobView(org, role, 0);
  if (!view.jobUrl) throw bad("Post the listing first, so the copy has a link to apply.", "CONFLICT");
  return { text: `${role.post || postText(role, jd)}\n\nApply: ${view.jobUrl}\n` };
}

const person = (p: HrPerson) => ({
  id: p.id, name: p.name, license: p.credentials ?? "", email: p.email ?? "", phone: p.phone ?? "", applied: p.appliedOn ?? "", start: p.startDate ?? "",
  stage: (STAGES as readonly string[]).includes(p.stage) ? p.stage : "other", stageWords: p.stage, hasResume: !!(p.resumeUrl || p.resumeText),
  fit: p.fitScore, fitReason: p.fitReason ?? "", mustHaves: parse<{ item: string; met: string; kind: string }[]>(p.mustHaves, []).slice(0, 12),
});

export async function hiringPeople(orgId: number, i: Record<string, unknown>) {
  const role = await roleOf(orgId, i.id);
  const list = (await db.listHrPeople(orgId, "applicant")).filter((p) => p.roleId === role.id).sort((a, b) => b.id - a.id);
  return { listing: { id: role.id, title: role.title, duties: lines(readJd(role)?.duties).length }, applicants: list.map(person) };
}

export async function hiringStage(orgId: number, i: Record<string, unknown>) {
  const stage = String(i.stage || "") as (typeof STAGES)[number];
  if (!STAGES.includes(stage)) throw bad("Choose a stage.");
  const p = Number.isInteger(Number(i.personId)) ? await db.getHrPerson(Number(i.personId), orgId) : null;
  if (!p || p.source !== "applicant") throw bad("That applicant was not found.", "NOT_FOUND");
  // The stage alone is set. No interview or decline email is drafted from here: those are written with the HR employee in LeadDash Employees.
  await db.updateHrPerson(p.id, orgId, { stage });
  return { applicant: person((await db.getHrPerson(p.id, orgId))!) };
}

export const HIRING_CALLS = { hiringBoard: (o: number) => hiringBoard(o), hiringWrite, hiringSave, hiringPost, hiringClose, hiringText, hiringPeople, hiringStage } as const;
