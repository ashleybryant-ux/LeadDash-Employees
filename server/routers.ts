/** What the viewer may read in an employee's chat (every message for owners, admins and LeadDash staff). */
async function chatVisibility(ctx: TrpcContext & { user: User }, organizationId: number, minRole: Role = "reviewer") {
  const m = await requireMember(ctx, organizationId, minRole);
  const viewer = { userId: ctx.user.id, role: m.role, support: m.support };
  const access = m.support ? { mode: "all" as const, users: [], workspace: true } : threads.accessOf(await db.getOrganizationMembership(organizationId, ctx.user.id));
  return { viewer, visible: threads.visibleFor(viewer, access) };
}

import { z } from "zod";
import { hideProviders } from "./_core/providers";
import { TRPCError } from "@trpc/server";
import { systemRouter } from "./_core/systemRouter";
import { adminProcedure, protectedProcedure, publicProcedure, router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { requestCode, signOut, verifyCode } from "./_core/auth";
import { aiStatus, describeImage } from "./_core/llm";
import { decryptJson, encryptJson, hasSecretsKey } from "./_core/crypto";
import * as db from "./db";
import {
  SOP_AREAS,
  ORG_TYPES,
  COMPLIANCE_KINDS,
  KNOWLEDGE_CATEGORIES,
  OPP_KINDS,
  OUTBOUND_KINDS,
  PROVIDERS,
  REGISTRATION_KINDS,
  type User,
} from "../drizzle/schema";
import { ROSTER } from "./employees/roster";
import { ensureRoster } from "./employees/roster-sync";
import * as tasks from "./employees/tasks";
import { sendChatMessage, spokenText, workingOn } from "./employees/chat";
import * as apply from "./employees/apply";
import * as exportsFor from "./employees/exports";
import { indexKnowledge } from "./employees/kb";
import { describeRule, isValidTimeZone, nextRun } from "./employees/schedule";
import { runTaskNow } from "./employees/runner";
import { fetchWebpage, saveDocument, saveImage, savePhoto } from "./employees/files";
import { usageSummary } from "./usage";
import * as bids from "./employees/bids";
import * as browserLive from "./employees/browser";

/** Live-browser errors (session ended, not in control) reach the person as plain messages. */
async function liveCall<T>(fn: () => T | Promise<T>) {
  try {
    return await fn();
  } catch (err) {
    throw new TRPCError({ code: "BAD_REQUEST", message: (err as Error).message });
  }
}
import { sendEmail } from "./_core/email";
import { ENV } from "./_core/env";
import { REPEATS, HR_STAGES, EMPLOYEE_KINDS } from "../drizzle/schema";
import * as hiring from "./employees/hiring";
import * as jobs from "./employees/jobs";
import { TEMPLATES, progress as onboardingProgress, writeDayToDay } from "./employees/onboarding";
import * as interview from "./employees/interview";
import * as integrations from "./integrations";
import * as review from "./review";
import * as handbook from "./employees/handbook";
import * as pages from "./employees/pages";
import * as social from "./social";
import * as sales from "./employees/sales";
import * as team from "./employees/team";
import * as threads from "./threads";
import * as projects from "./employees/projects";
import * as coo from "./employees/coo";
import * as notetaker from "./employees/notetaker";
import * as huddle from "./employees/huddle";
import { endOneOnOne } from "./employees/oneonone";
import * as avatar from "./employees/avatar";
import * as newsroom from "./employees/newsroom";
import * as cold from "./employees/cold";
import * as coldreply from "./employees/coldreply";
import * as desk from "./employees/desk";
import * as inboxWork from "./employees/inbox";
import * as precall from "./employees/precall";
import * as pitching from "./employees/pitching";
import * as presslib from "./employees/presslib";
import * as history from "./employees/history";
import { linkFor } from "./mcp";
import * as dev from "./employees/dev";
import { opsFor, saveOps, MEETING_MINUTES } from "./employees/ops";
import { KPI_SOURCES } from "../drizzle/schema";
import { postProblems, SOCIAL_CHANNELS, TIKTOK_PRIVACY, type SocialChannel } from "@shared/post-model";
import { isStaffEmail } from "./_core/auth";
import { EVENT_LABELS, NOTIFY_EVENTS, SOUNDS, notify, pingsFor, pushReady, pushTo, readPrefs, readSound, type Prefs, type SoundSettings } from "./notify";

// ==========================================
// Access rules
// ==========================================

type Role = "owner" | "admin" | "member" | "chat" | "reviewer";
/** chat (team chat only) sits below every other role: it reaches the team chat, the Team page and the person's own account, nothing else. */
const RANK: Record<Role, number> = { chat: 0, reviewer: 1, member: 2, admin: 3, owner: 4 };
/** The workspaces a LeadDash staff member keeps in their switcher: their own saved list, or the ones with a logo until they change it. */
function shownFor(user: { shownWorkspaces?: string | null }, all: { id: number; logoUrl: string | null }[]): Set<number> {
  try {
    const saved = user.shownWorkspaces ? (JSON.parse(user.shownWorkspaces) as unknown) : null;
    if (Array.isArray(saved)) return new Set(saved.filter((x): x is number => typeof x === "number" && all.some((o) => o.id === x)));
  } catch {
    // fall through to the default
  }
  return new Set(all.filter((o) => o.logoUrl).map((o) => o.id));
}
const ROLE_WORD: Record<Role, string> = { owner: "an owner", admin: "an admin", member: "a member", chat: "team chat only", reviewer: "a reviewer" };

/**
 * Throws unless the signed-in person belongs to the workspace (with at least
 * the given role). LeadDash staff (users.role = admin) get support access to
 * every workspace without being added to its team.
 */
/** Taylor's long newsroom jobs run in the background; a failure is posted in her chat. */
const pressBusy = new Set<string>();
function press_bg(orgId: number, label: string, job: () => Promise<unknown>, quiet = false) {
  const key = `${orgId}:${label}`;
  if (pressBusy.has(key)) throw new TRPCError({ code: "BAD_REQUEST", message: `Taylor is already ${label}.` });
  pressBusy.add(key);
  void job()
    .catch(async (err) => {
      if (quiet) return;
      const emp = await db.getEmployeeByKind(orgId, "speaking");
      if (emp) await db.createChatMessage({ organizationId: orgId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `I stopped ${label}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}` });
    })
    .finally(() => pressBusy.delete(key));
}

/** The workspaces where this person is an owner or admin. */
async function adminWorkspaces(userId: number) {
  const out: { id: number; name: string }[] = [];
  for (const o of await db.listOrganizationsForUser(userId)) {
    const m = await db.getOrganizationMembership(o.id, userId);
    if (m && ["owner", "admin"].includes(m.role)) out.push({ id: o.id, name: o.name });
  }
  return out;
}

/**
 * How this person chose to see client names (Show, Initial or Hide) in a
 * practice workspace; a business workspace has no client names to shorten.
 */
async function clientNamesFor(ctx: TrpcContext & { user: User }, organizationId: number) {
  const ehr = await import("./ehr");
  const org = await db.getOrganizationById(organizationId);
  if (org?.orgType !== "healthcare") return { mode: "show" as const, screen: (t: string) => t };
  const me = (await db.getUserById(ctx.user.id)) ?? ctx.user;
  const mode = ehr.nameModeOf(me.notifyPrefs);
  return { mode, screen: (t: string) => ehr.forScreen(organizationId, mode, t) };
}

async function requireMember(ctx: TrpcContext & { user: User }, organizationId: number, minRole: Role = "reviewer") {
  if (ctx.user.role === "admin") return { role: "owner" as Role, support: true };
  // The app reviewer only ever reaches the demo workspace.
  if (review.isReviewUser(ctx.user) && !review.isDemoOrg(organizationId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: `Access denied: you are not an authorized member of organization #${organizationId}.` });
  }
  const membership = await db.getOrganizationMembership(organizationId, ctx.user.id);
  if (!membership) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Access denied: you are not an authorized member of organization #${organizationId}.`,
    });
  }
  if (RANK[membership.role as Role] < RANK[minRole]) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your role in this workspace cannot do that." });
  }
  return { role: membership.role as Role, support: false };
}

/**
 * A member, for Project Management (2026-12-24). The same rule as requireMember, with one addition: practice staff
 * whose administrators let them into Projects and tasks from LeadDash EHR hold the chat role, which opens nothing but
 * Team chat. While their email is on the practice's list (ehrProjectsAccess.ts) they count as a member here, and only
 * here: every other part of the app still sees the chat role. Off the list, they are refused as before.
 */
async function pjMember(ctx: TrpcContext & { user: User }, organizationId: number, minRole: Role = "reviewer") {
  const m = await requireMember(ctx, organizationId, "chat");
  if (m.role === "chat") {
    if (!(await import("./ehrProjectsAccess")).onList(organizationId, ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN", message: "Your role in this workspace cannot do that." });
    if (RANK[minRole] > RANK.member) throw new TRPCError({ code: "FORBIDDEN", message: "Your role in this workspace cannot do that." });
    return m;
  }
  if (RANK[m.role] < RANK[minRole]) throw new TRPCError({ code: "FORBIDDEN", message: "Your role in this workspace cannot do that." });
  return m;
}

/** Who is looking at Projects: a member (by role), or a guest on shared lists. */
async function pjViewer(ctx: TrpcContext & { user: User }, organizationId: number): Promise<import("./work/pjAccess").Viewer> {
  try {
    const m = await pjMember(ctx, organizationId);
    return { kind: "member", userId: ctx.user.id, role: m.role, name: personName(ctx.user) };
  } catch (err) {
    if (!review.isReviewUser(ctx.user) && (db.guestSharesForUser(ctx.user.id).some((g) => g.organizationId === organizationId) || db.guestDocSharesForUser(ctx.user.id).some((g) => g.organizationId === organizationId))) return { kind: "guest", userId: ctx.user.id, name: personName(ctx.user) };
    throw err;
  }
}
const pjActor = (ctx: { user: User }) => ({ type: "user" as const, id: ctx.user.id, name: personName(ctx.user) });
/** A task this person can see in Projects, or not found. */
async function pjTaskVisible(ctx: TrpcContext & { user: User }, orgId: number, taskId: number) {
  const v = await pjViewer(ctx, orgId);
  const t = db.work.tasks.get(orgId, taskId);
  const { visibleLists } = await import("./work/pjAccess");
  if (!t || !visibleLists(orgId, v).some((x) => x.list.id === t.listId)) throw new TRPCError({ code: "NOT_FOUND", message: "That task isn't in your Projects." });
  return t;
}

/** The app reviewer can look around the demo workspace but cannot change its team. */
function blockReviewer(ctx: TrpcContext & { user: User }) {
  if (review.isReviewUser(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "The review account cannot change the team." });
}

/** A member who may make this kind of decision (some are the owner's only, per Avery's Rules). */
async function requireDecide(ctx: TrpcContext & { user: User }, organizationId: number, category: string, minRole: Role = "member") {
  const m = await requireMember(ctx, organizationId, minRole);
  await desk.assertDecide(organizationId, m.role, category);
  return m;
}

/** Text for the person looking: provider names are hidden from everyone but LeadDash staff. */
function forViewer(ctx: { user: User }, text: string | null) {
  if (!text || ctx.user.role === "admin") return text;
  return hideProviders(text);
}

/** The employee for a member of the workspace, or NOT_FOUND. */
async function empFor(ctx: { user: User } & Parameters<typeof requireMember>[0], organizationId: number, employeeId: number) {
  await requireMember(ctx, organizationId, "member");
  const emp = await db.getEmployeeForOrg(employeeId, organizationId);
  if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
  return emp;
}

/** Writes a description for an uploaded image in the background. */
async function describeSaved(orgId: number, itemId: number, dataUrl: string) {
  try {
    const m = dataUrl.match(/^data:(image\/[a-z+]+);base64,(.+)$/);
    if (!m) return;
    const text = await describeImage(Buffer.from(m[2], "base64"), m[1]);
    if (!text) return;
    const item = await db.updateKnowledgeItem(itemId, orgId, { content: text });
    if (item) indexKnowledge(item);
  } catch (err) {
    console.warn("[brain] describe image failed:", err instanceof Error ? err.message : err);
  }
}

/** The person's real name for the audit trail and approvals. */
/** Where a scheduled message goes: a team chat channel (team chat role and up) or an AI employee's chat (member and up). */
async function scheduledTarget(ctx: TrpcContext & { user: User }, input: { organizationId: number; channel?: string; employeeId?: number }): Promise<import("./scheduledMessages").Target> {
  if (input.employeeId) {
    await requireMember(ctx, input.organizationId, "member");
    const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
    if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
    return { target: "employee", employeeId: emp.id };
  }
  if (!input.channel) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a conversation." });
  await requireMember(ctx, input.organizationId, "chat");
  return { target: "team", channel: input.channel };
}

function personName(user: User) {
  return user.name?.trim() || user.email;
}

const orgInput = z.object({ organizationId: z.number().int().positive() });
/** Avery's inbox is one person's own mail: a member of the workspace, and the person who connected it. Nobody else, support included. */
async function inboxMine(ctx: TrpcContext & { user: User }, organizationId: number) {
  await requireMember(ctx, organizationId, "admin");
  if (!inboxWork.mayUse(organizationId, ctx.user.id)) throw new TRPCError({ code: "FORBIDDEN", message: "The inbox belongs to the person who connected it." });
}
/** A reference picture for a Scene: her upload and, if she said, what it's for. */
const sceneRefInput = z.object({ url: z.string().max(500), note: z.string().max(200).optional(), seen: z.string().max(400).optional() });

const ymdZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const assigneeZ = z.object({ type: z.enum(["user", "employee", "name"]), id: z.number().int(), name: z.string().max(120) });
const statusZ = z.object({ name: z.string().max(40), color: z.string().max(9), type: z.enum(["open", "active", "done", "closed"]) });
const fieldZ = z.object({
  id: z.string().max(60),
  name: z.string().max(80),
  type: z.enum(["text", "number", "money", "date", "checkbox", "dropdown", "labels", "people", "email", "phone", "website", "rating", "progress", "formula", "files", "relationship"]),
  options: z.array(z.object({ id: z.string().max(60), name: z.string().max(80), color: z.string().max(9) })).max(50).optional(),
  setup: z.string().max(300).optional(),
  scope: z.enum(["list", "folder"]).optional(),
});
const repeatZ = z.object({
  every: z.number().int().min(1).max(365),
  unit: z.enum(["day", "week", "month", "year"]),
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  mode: z.enum(["done", "schedule"]),
  ends: z.enum(["never", "date", "count"]),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  count: z.number().int().min(1).max(1000).optional(),
  keep: z.object({ subtasks: z.boolean(), checklist: z.boolean(), assignees: z.boolean(), comments: z.boolean() }),
  made: z.number().int().optional(),
  spawned: z.boolean().optional(),
  fresh: z.boolean().optional(),
  required: z.array(z.string().max(60)).max(10).optional(),
  notifyAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  remindAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  tell: z.enum(["none", "missed", "done", "both"]).optional(),
});
const levelZ = z.enum(["full", "edit", "comment", "view"]);
const docLevelZ = z.enum(["edit", "comment", "view"]);
const triggerZ = z.object({
  on: z.enum(["created", "status", "due", "overdue", "field", "assigned", "comment", "subtasks", "unblocked", "form", "schedule"]),
  to: z.string().max(80).optional(),
  field: z.string().max(60).optional(),
  formId: z.number().int().optional(),
  every: z.enum(["day", "weekday", "week"]).optional(),
  day: z.number().int().min(0).max(6).optional(),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});
const actionZ = z.object({
  do: z.enum(["assign", "priority", "status", "field", "watcher", "comment", "task", "move", "ask", "notify", "chat", "email", "meeting"]),
  value: z.string().max(500),
  field: z.string().max(60).optional(),
  listId: z.number().int().optional(),
  templateId: z.number().int().optional(),
  to: z.string().max(200).optional(),
});
const viewKindZ = z.enum(["list", "board", "calendar", "gantt", "table", "workload", "timeline", "mindmap", "activity", "chat", "embed"]);
const viewSettingsZ = z.object({
  group: z.string().max(60).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  who: z.string().max(160).optional(),
  priority: z.string().max(20).optional(),
  closed: z.boolean().optional(),
  q: z.string().max(120).optional(),
  columns: z.array(z.string().max(60)).max(40).optional(),
  sort: z.string().max(40).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  subtasks: z.enum(["collapsed", "expanded", "separate"]).optional(),
  showEmpty: z.boolean().optional(),
  wrap: z.boolean().optional(),
  locations: z.boolean().optional(),
  parentNames: z.boolean().optional(),
  estimates: z.boolean().optional(),
});
const viewTargetZ = orgInput.extend({ listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional() });
const blockZ = z.object({ id: z.string().max(40), type: z.string().max(20), text: z.string().max(8000), done: z.boolean().optional(), rows: z.array(z.array(z.string().max(500)).max(10)).max(30).optional(), url: z.string().max(600).optional(), taskId: z.number().int().optional() });
const itemZ = z.object({ id: z.string().max(40), kind: z.string().max(10), x: z.number(), y: z.number(), w: z.number(), h: z.number(), color: z.string().max(9).optional(), text: z.string().max(2000).optional(), from: z.string().max(40).optional(), to: z.string().max(40).optional(), taskId: z.number().int().optional(), path: z.string().max(20000).optional(), z: z.number().optional() });
const questionZ = z.object({ id: z.string().max(40), label: z.string().max(200), type: z.enum(["text", "longtext", "email", "phone", "number", "dropdown", "labels", "date", "files"]), required: z.boolean(), options: z.array(z.string().max(80)).max(40).optional(), mapTo: z.string().max(80) });
const cardZ = z.object({
  id: z.string().max(40),
  type: z.enum(["count", "status", "person", "overdue", "time", "workload", "trend", "burndown", "tasks", "goal", "doc", "fieldsum", "chart", "ai", "notes", "embed", "table"]),
  title: z.string().max(80),
  scope: z.object({ kind: z.enum(["everything", "folder", "list", "me"]), id: z.number().int().optional() }),
  options: z
    .object({
      which: z.enum(["open", "overdue", "done", "all", "active", "closed", "unassigned", "assigned", "urgent", "high", "normal", "low", "none"]).optional(),
      field: z.string().max(60).optional(),
      goalId: z.number().int().optional(),
      docId: z.number().int().optional(),
      chart: z.enum(["line", "bar", "pie", "donut", "battery", "number"]).optional(),
      measure: z.enum(["count", "time", "estimate", "sum", "avg"]).optional(),
      by: z.string().max(60).optional(),
      period: z.enum(["week", "month", "quarter", "all"]).optional(),
      ai: z.enum(["team", "standup", "project", "summary", "brain"]).optional(),
      prompt: z.string().max(1000).optional(),
      text: z.string().max(8000).optional(),
      url: z.string().max(1000).optional(),
      embed: z.enum(["url", "doc", "board", "form", "gdoc", "gsheet", "gslides", "youtube", "calendar"]).optional(),
      boardId: z.number().int().optional(),
      formId: z.number().int().optional(),
      table: z.enum(["tasks", "overdue", "soon", "milestones", "completed", "workedon", "behind", "activity", "newcontent", "portfolio", "timereport", "timesheet", "billable", "estimates", "priority", "instatus"]).optional(),
      limit: z.number().int().min(3).max(50).optional(),
    })
    .optional(),
  size: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});
const mediaMeta = z.object({ name: z.string().max(200).optional(), w: z.number().optional(), h: z.number().optional(), seconds: z.number().optional(), size: z.number().optional() });

const SECRET_KEYS = ["clientSecret", "appSecret", "appPassword", "accessToken", "refreshToken", "apiKey"];

function publicConnection<T extends { secretsEncrypted: string | null }>(conn: T) {
  const { secretsEncrypted, ...rest } = conn;
  let secretFields: string[] = [];
  try {
    secretFields = Object.keys(decryptJson(secretsEncrypted) ?? {});
  } catch {
    secretFields = [];
  }
  return { ...rest, savedSecrets: secretFields };
}

/** Loads a work item and checks it is the expected kind in this workspace. */
async function workItemOf(organizationId: number, id: number, kind: "website_plan" | "video_plan") {
  const item = await db.getWorkItemForOrg(id, organizationId);
  if (!item || item.kind !== kind) throw new TRPCError({ code: "NOT_FOUND", message: "That item is not in this workspace." });
  return item;
}

/** Gives a new workspace every employee on the roster. */
async function deployRoster(organizationId: number) {
  await ensureRoster(organizationId);
}

/** The lesson, for someone who may open it: an admin, the course's trainer, or a person enrolled in it. */
async function lessonFor(ctx: Parameters<typeof requireMember>[0], organizationId: number, moduleId: number) {
  const m = await requireMember(ctx, organizationId, "chat");
  const tr = await import("./work/training");
  const mod = tr.moduleById(organizationId, moduleId);
  const c = mod && tr.course(organizationId, mod.courseId);
  if (!mod || !c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That lesson is gone." });
  if (RANK[m.role] < RANK.admin && c.trainerUserId !== ctx.user.id && !tr.isEnrolled(organizationId, c.id, ctx.user.id)) throw new TRPCError({ code: "FORBIDDEN", message: "You are not in this course." });
  return mod;
}

export const appRouter = router({
  system: systemRouter,

  // ==========================================
  // Sign-in
  // ==========================================
  auth: router({
    me: publicProcedure.query(({ ctx }) =>
      ctx.user
        ? { id: ctx.user.id, email: ctx.user.email, name: ctx.user.name, avatarUrl: ctx.user.avatarUrl ?? null, role: ctx.user.role, reviewer: review.isReviewUser(ctx.user), theme: ctx.user.theme ?? "system", timezone: ctx.user.timezone ?? null }
        : null
    ),

    /**
     * The time zone the person's device is in, reported when the app opens and whenever it comes back
     * into view. When they travel it changes, and every workspace set to follow their device changes with it.
     */
    deviceZone: protectedProcedure.input(z.object({ timezone: z.string().max(64) })).mutation(async ({ ctx, input }) => {
      if (!isValidTimeZone(input.timezone)) return { timezone: ctx.user.timezone ?? null, changed: [] as number[] };
      if (ctx.user.timezone !== input.timezone) await db.updateUser(ctx.user.id, { timezone: input.timezone });
      const changed: number[] = [];
      for (const o of await db.organizationsFollowingZone(ctx.user.id)) {
        if (o.timezone === input.timezone) continue;
        await db.updateOrganization(o.id, { timezone: input.timezone });
        changed.push(o.id);
      }
      return { timezone: input.timezone, changed };
    }),

    /** Appearance: light, dark, or match the device. Saved on the account so every device follows it. */
    setTheme: protectedProcedure.input(z.object({ theme: z.enum(["light", "dark", "system"]) })).mutation(async ({ ctx, input }) => {
      await db.updateUser(ctx.user.id, { theme: input.theme });
      return { theme: input.theme };
    }),

    requestCode: publicProcedure
      .input(z.object({ email: z.string().trim().email().max(320) }))
      .mutation(({ input }) => requestCode(input.email)),

    verifyCode: publicProcedure
      .input(z.object({ email: z.string().trim().email().max(320), code: z.string().min(6).max(12) }))
      .mutation(async ({ ctx, input }) => {
        const user = await verifyCode(input.email, input.code, ctx.req, ctx.res);
        return { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl ?? null, role: user.role, reviewer: review.isReviewUser(user), theme: user.theme ?? "system", timezone: user.timezone ?? null };
      }),

    logout: publicProcedure.mutation(async ({ ctx }) => {
      await signOut(ctx.sessionTokenHash, ctx.req, ctx.res);
      return { success: true } as const;
    }),

    updateProfile: protectedProcedure
      .input(z.object({ name: z.string().trim().min(1).max(120) }))
      .mutation(async ({ ctx, input }) => {
        const user = await db.updateUser(ctx.user.id, { name: input.name });
        return { id: user!.id, email: user!.email, name: user!.name, avatarUrl: user!.avatarUrl ?? null, role: user!.role };
      }),

    /** Your photo, shown instead of your initials. */
    uploadPhoto: protectedProcedure
      .input(z.object({ data: z.string().max(12_000_000) }))
      .mutation(async ({ ctx, input }) => {
        const saved = await savePhoto(ctx.user.id, input.data);
        const user = await db.updateUser(ctx.user.id, { avatarUrl: saved.url });
        return { avatarUrl: user?.avatarUrl ?? null };
      }),

    removePhoto: protectedProcedure.mutation(async ({ ctx }) => {
      await db.updateUser(ctx.user.id, { avatarUrl: null });
      return { avatarUrl: null };
    }),
  }),

  /** Which AI services are configured on this server (no secrets returned). */
  status: protectedProcedure.query(() => ({ ai: aiStatus(), secretsKey: hasSecretsKey() })),

  // ==========================================
  // Workspaces
  // ==========================================
  organizations: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      // LeadDash staff can open every workspace, but their switcher lists only the ones they keep there (listed).
      if (ctx.user.role === "admin") {
        const all = await db.listOrganizations();
        const keep = shownFor(ctx.user, all);
        return all.map((o) => ({ ...o, guest: false, listed: keep.has(o.id) }));
      }
      const mine = await db.listOrganizationsForUser(ctx.user.id);
      if (review.isReviewUser(ctx.user)) return mine.filter((o) => review.isDemoOrg(o.id)).map((o) => ({ ...o, guest: false }));
      // Each workspace carries the person's role there, so the app knows what to show (team chat only people see the chat, the Team page and their account).
      const withRole = [] as (typeof mine[number] & { guest: boolean; role?: string })[];
      for (const o of mine) withRole.push({ ...o, guest: false, role: (await db.getOrganizationMembership(o.id, ctx.user.id))?.role ?? "member" });
      // Workspaces where this person is only a guest on shared Projects lists.
      const guestOf = await (await import("./work/pjAccess")).guestWorkspaces(ctx.user.id);
      return [...withRole, ...guestOf.map((o) => ({ ...o, guest: true }))];
    }),

    /** LeadDash staff: keep a workspace in their own switcher, or take it out. Nothing changes for the workspace or its team. */
    setListed: protectedProcedure.input(z.object({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Only LeadDash staff choose which workspaces they list." });
      const all = await db.listOrganizations();
      if (!all.some((o) => o.id === input.id)) throw new TRPCError({ code: "NOT_FOUND", message: "That workspace is gone." });
      const keep = shownFor(ctx.user, all);
      if (input.on) keep.add(input.id);
      else keep.delete(input.id);
      await db.updateUser(ctx.user.id, { shownWorkspaces: JSON.stringify(Array.from(keep)) });
      return { ok: true as const };
    }),

    get: protectedProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.id);
      const org = await db.getOrganizationById(input.id);
      if (!org) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found." });
      return org;
    }),

    /** LeadDash staff create workspaces, then add the practice's owner. */
    create: adminProcedure
      .input(
        z.object({
          name: z.string().trim().min(2).max(255),
          slug: z
            .string()
            .trim()
            .min(2)
            .max(100)
            .regex(/^[a-z0-9-]+$/, "Use lowercase letters, numbers and dashes"),
          plan: z.enum(["starter", "growth", "enterprise"]).default("growth"),
          orgType: z.enum(ORG_TYPES).default("business"),
          focusAreas: z.string().max(2000).optional(),
          ein: z.string().max(30).optional(),
          annualBudget: z.string().max(100).optional(),
          website: z.string().max(255).optional(),
          state: z.string().max(50).optional(),
          ownerEmail: z.string().trim().email().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (await db.getOrganizationBySlug(input.slug)) {
          throw new TRPCError({ code: "CONFLICT", message: "That workspace address is taken." });
        }
        const org = await db.createOrganization({
          name: input.name,
          slug: input.slug,
          plan: input.plan,
          orgType: input.orgType,
          focusAreas: input.focusAreas || null,
          ein: input.ein || null,
          annualBudget: input.annualBudget || null,
          website: input.website || null,
          state: input.state || null,
        });
        // A workspace made by hand goes straight into its maker's switcher.
        if (ctx.user.role === "admin") await db.updateUser(ctx.user.id, { shownWorkspaces: JSON.stringify(Array.from(shownFor(ctx.user, await db.listOrganizations())).concat(org.id)) });
        if (input.ownerEmail) {
          let owner = await db.getUserByEmail(input.ownerEmail);
          if (!owner) owner = await db.createUser({ email: input.ownerEmail });
          await db.addOrganizationMember({ organizationId: org.id, userId: owner.id, role: "owner", title: "Owner" });
        }
        // No owner named: the person making it is the owner, on its team, so team chat and "notes for <owner>" work from day one.
        if (!input.ownerEmail && !(await db.getOrganizationMembership(org.id, ctx.user.id))) await db.addOrganizationMember({ organizationId: org.id, userId: ctx.user.id, role: "owner", title: "Owner" });
        await deployRoster(org.id);
        await db.logAction({
          organizationId: org.id,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Workspace created",
          details: `Created ${org.name} with ${ROSTER.length} employees.`,
        });
        return { success: true, id: org.id };
      }),

    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().trim().min(2).max(255).optional(),
          focusAreas: z.string().max(2000).optional(),
          ein: z.string().max(30).optional(),
          annualBudget: z.string().max(100).optional(),
          website: z.string().max(255).optional(),
          state: z.string().max(50).optional(),
          description: z.string().max(4000).optional(),
          audience: z.string().max(2000).optional(),
          entity: z.string().max(255).optional(),
          brandColors: z.string().max(500).optional(),
          fonts: z.string().max(255).optional(),
          timezone: z.string().max(64).optional(),
          /** true: the time zone follows the device of the person saving (it changes when they travel). false: fixed. */
          followMyDevice: z.boolean().optional(),
          signerName: z.string().max(120).optional(),
          signerTitle: z.string().max(120).optional(),
          orgType: z.enum(ORG_TYPES).optional(),
          /** Quiet: the employees do nothing on their own and answer only when messaged. */
          quiet: z.boolean().optional(),
          /** The side menu items kept under More. */
          menuMore: z.array(z.enum(["training", "bench", "projects", "studio", "calendar", "goals", "huddle", "approvals", "brain"])).max(9).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.id, "admin");
        const { id, followMyDevice, menuMore, ...rest } = input;
        const data: typeof rest & { menuMore?: string } = { ...rest, ...(menuMore ? { menuMore: JSON.stringify(menuMore) } : {}) };
        if (data.timezone && !isValidTimeZone(data.timezone)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "That time zone is not recognized. Use a name like America/Chicago." });
        }
        const before = await db.getOrganizationById(id);
        const zoneData: Partial<{ timezoneFollowUserId: number | null }> = {};
        if (followMyDevice === true) {
          zoneData.timezoneFollowUserId = ctx.user.id;
          // Follow from now: the device's zone, when it has reported one, replaces the one picked.
          const fresh = await db.getUserById(ctx.user.id);
          if (fresh?.timezone && isValidTimeZone(fresh.timezone)) data.timezone = fresh.timezone;
        } else if (followMyDevice === false) zoneData.timezoneFollowUserId = null;
        const updated = await db.updateOrganization(id, { ...data, ...zoneData });
        // A new organization type changes who is on the team, the titles and the departments.
        if (data.orgType && before && before.orgType !== data.orgType) await deployRoster(id);
        await db.logAction({
          organizationId: id,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Workspace profile updated",
          details: data.quiet === undefined ? `Updated: ${Object.keys(data).join(", ") || "nothing"}.` : data.quiet ? "Work on their own turned off: the employees answer only when messaged." : "Work on their own turned on.",
        });
        return updated;
      }),

    uploadLogo: protectedProcedure
      .input(z.object({ id: z.number(), data: z.string().max(12_000_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.id, "admin");
        const saved = await saveImage(input.id, input.data, "logo");
        return db.updateOrganization(input.id, { logoUrl: saved.url });
      }),

    removeLogo: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.id, "admin");
        return db.updateOrganization(input.id, { logoUrl: null });
      }),
  }),

  // ==========================================
  // Team (people, not AI employees)
  // ==========================================
  members: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return db.listMembers(input.organizationId);
    }),

    /** Each member's AI cost this month and their limit, for the Team page. */
    ai: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./aiLimits")).teamColumn(input.organizationId);
    }),

    setAiLimit: protectedProcedure
      .input(orgInput.extend({ userId: z.number(), mode: z.enum(["default", "custom", "none"]), hours: z.number().min(0).max(100_000).nullable() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "admin");
        const target = (await db.listMembers(input.organizationId)).find((m) => m.userId === input.userId);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "That person is not on this workspace." });
        if (input.mode === "custom" && input.hours == null) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the monthly limit in work hours." });
        db.setMemberAiLimit(input.organizationId, input.userId, input.mode, input.mode === "custom" ? Math.round(input.hours! * 60) : null);
        const lim = await import("./aiLimits");
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Work-hour limit changed",
          details: `${target.name || target.email}: ${input.mode === "custom" ? `${lim.workHours(Math.round(input.hours! * 60))} a month` : input.mode === "none" ? "no limit" : "the workspace limit"}.`,
        });
        return { success: true };
      }),

    /** What a person sees in the AI employees' chats beyond their own messages (owners and admins always see everything). */
    setChatAccess: protectedProcedure
      .input(orgInput.extend({ userId: z.number(), mode: z.enum(["own", "some", "all"]), users: z.array(z.number().int()).max(200).default([]), workspace: z.boolean().default(false) }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "admin");
        const members = await db.listMembers(input.organizationId);
        const target = members.find((m) => m.userId === input.userId);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "That person is not on this workspace." });
        if (threads.MANAGER_ROLES.includes(target.role)) throw new TRPCError({ code: "BAD_REQUEST", message: "Owners and admins always see everything in the chats." });
        const users = input.users.filter((id) => id !== input.userId && members.some((m) => m.userId === id));
        db.setMemberChatAccess(input.organizationId, input.userId, input.mode, { users, workspace: input.workspace });
        const label = threads.accessLabel({ role: target.role, chatAccess: input.mode, chatAccessList: JSON.stringify({ users, workspace: input.workspace }) });
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Chat access changed",
          details: `${target.name || target.email} sees in the chats: ${label === "Everything" ? "everything" : label === "Own only" ? "their own messages" : `their own and ${users.length ? users.map((id) => members.find((m) => m.userId === id)?.name || members.find((m) => m.userId === id)?.email).join(", ") : ""}${users.length && input.workspace ? " and " : ""}${input.workspace ? "scheduled task reports" : ""}`}.`,
        });
        return { success: true };
      }),

    add: protectedProcedure
      .input(
        orgInput.extend({
          email: z.string().trim().email(),
          name: z.string().trim().max(120).optional(),
          role: z.enum(["admin", "member", "chat", "reviewer"]).default("member"),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "admin");
        let user = await db.getUserByEmail(input.email);
        if (!user) user = await db.createUser({ email: input.email, name: input.name || null });
        if (user.role === "admin" || (await db.getOrganizationMembership(input.organizationId, user.id))) {
          throw new TRPCError({ code: "CONFLICT", message: "That person cannot be added to this workspace." });
        }
        await db.addOrganizationMember({ organizationId: input.organizationId, userId: user.id, role: input.role });
        const org = await db.getOrganizationById(input.organizationId);
        void sendEmail(
          user.email,
          `You've been added to ${org?.name ?? "a workspace"} on LeadDash Employees`,
          `${personName(ctx.user)} added you to ${org?.name ?? "a workspace"} on LeadDash Employees (${ROLE_WORD[input.role]}).${input.role === "chat" ? " You can read and write in the team channels and direct messages." : ""}\n\nSign in with this email address at ${ENV.appUrl}/signin`
        ).catch((err) => console.error("[team] invite email failed:", err));
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Team member added",
          details: `Added ${input.name || input.email} (${ROLE_WORD[input.role]}).`,
        });
        return { success: true };
      }),

    updateRole: protectedProcedure
      .input(orgInput.extend({ userId: z.number(), role: z.enum(["owner", "admin", "member", "chat", "reviewer"]) }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        const members = await db.listMembers(input.organizationId).catch(() => []);
        const target = members.find((m) => m.userId === input.userId);
        // Making or unmaking an owner takes an owner.
        await requireMember(ctx, input.organizationId, input.role === "owner" || target?.role === "owner" ? "owner" : "admin");
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "That person is not on this workspace." });
        if (target.role === "owner" && input.role !== "owner" && members.filter((m) => m.role === "owner").length === 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "A workspace needs at least one owner." });
        }
        await db.updateMemberRole(input.organizationId, input.userId, input.role);
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Team role changed",
          details: `${target.name || target.email} is now ${ROLE_WORD[input.role]}.`,
        });
        return { success: true };
      }),

    remove: protectedProcedure
      .input(orgInput.extend({ userId: z.number() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "admin");
        const members = await db.listMembers(input.organizationId);
        const target = members.find((m) => m.userId === input.userId);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "That person is not on this workspace." });
        if (target.role === "owner") await requireMember(ctx, input.organizationId, "owner");
        if (target.role === "owner" && members.filter((m) => m.role === "owner").length === 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "A workspace needs at least one owner." });
        }
        await db.removeMember(input.organizationId, input.userId);
        if ((await db.countMembershipsForUser(input.userId)) === 0) await db.revokeSessionsForUser(input.userId);
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Team member removed",
          details: `Removed ${target.name || target.email}.`,
        });
        return { success: true };
      }),
  }),

  // ==========================================
  // AI employees
  // ==========================================
  employees: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const { withPortrait } = await import("./ehrLink");
      return (await db.listEmployeesByOrg(input.organizationId)).map(withPortrait);
    }),

    get: protectedProcedure
      .input(z.object({ id: z.number(), organizationId: z.number() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const emp = await db.getEmployeeForOrg(input.id, input.organizationId);
        return emp ? (await import("./ehrLink")).withPortrait(emp) : emp;
      }),

    /** An employee's photo for this workspace, shown everywhere the employee appears. */
    uploadPhoto: protectedProcedure.input(orgInput.extend({ id: z.number().int(), data: z.string().max(12_000_000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const emp = await db.getEmployeeForOrg(input.id, input.organizationId);
      if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
      const saved = await saveImage(input.organizationId, input.data, `employees/${emp.kind}-${Date.now().toString(36)}`);
      const next = await db.updateEmployee(input.id, input.organizationId, { avatar: saved.url });
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed an employee's photo", details: emp.name });
      return { avatar: next?.avatar ?? null };
    }),
    /** Back to the bundled portrait. */
    removePhoto: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const next = await db.updateEmployee(input.id, input.organizationId, { avatar: null });
      if (!next) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
      return { avatar: null };
    }),
    toggleStatus: protectedProcedure
      .input(z.object({ id: z.number(), organizationId: z.number(), status: z.enum(["active", "idle", "working", "paused"]) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        // Off the bench goes through the same limits as Bring on.
        const before = await db.getEmployeeForOrg(input.id, input.organizationId);
        if (before?.status === "paused" && input.status !== "paused") {
          // Vacation and termination dates and the team limits all hold; the hello is posted in the chat.
          await (await import("./employees/bench")).bringOn(input.organizationId, before.id);
        }
        const emp = await db.updateEmployee(input.id, input.organizationId, { status: input.status });
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found in this workspace." });
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: input.status === "paused" ? "Sent an employee to the bench" : "Brought an employee on from the bench",
          details: `${emp.name} is now ${input.status}.`,
        });
        return emp;
      }),

    /** Rename an employee or add workspace-specific instructions. */
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          organizationId: z.number(),
          name: z.string().trim().min(1).max(100).optional(),
          systemPrompt: z.string().max(4000).nullable().optional(),
          guidelines: z
            .object({ focus: z.string().max(2000), avoid: z.string().max(2000), signAs: z.string().max(200) })
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { id, organizationId, guidelines, ...rest } = input;
        const data = { ...rest, ...(guidelines ? { guidelines: JSON.stringify(guidelines) } : {}) };
        const emp = await db.updateEmployee(id, organizationId, data);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found in this workspace." });
        return emp;
      }),

    create: protectedProcedure
      .input(
        z.object({
          organizationId: z.number(),
          name: z.string().trim().min(2).max(100),
          roleTitle: z.string().trim().min(2).max(100),
          department: z.string().trim().min(2).max(100),
          description: z.string().max(2000),
          capabilities: z.array(z.string().max(200)).max(20),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        await db.createEmployee({
          organizationId: input.organizationId,
          kind: "custom",
          name: input.name,
          avatar: null,
          roleTitle: input.roleTitle,
          department: input.department,
          status: "active",
          efficiency: 97,
          description: input.description,
          capabilities: JSON.stringify(input.capabilities),
          systemPrompt: null,
        });
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Hired employee",
          details: `Added ${input.name} as ${input.roleTitle}.`,
        });
        return { success: true };
      }),
  }),

  // ==========================================
  // Applying: Morgan (grants, pitch competitions, accelerators) and
  // Taylor (speaking), one engine
  // ==========================================
  opps: router({
    list: protectedProcedure
      .input(orgInput.extend({ employee: z.enum(["grants", "speaking"]) }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const list = await db.listOpps(input.organizationId, apply.KINDS_FOR[input.employee]);
        const files = await db.listOppFilesForOrg(input.organizationId);
        // Skipped ones (by the employee's call or by a person) come along: the screen keeps them on their own tab.
        return list
          .map((o) => ({
            ...o,
            files: files.filter((f) => f.opportunityId === o.id).map((f) => ({ id: f.id, name: f.name, pages: f.pages, pagesUnit: f.pagesUnit, status: f.status, note: f.note, fileUrl: f.fileUrl })),
          }));
      }),

    find: protectedProcedure
      .input(orgInput.extend({ employee: z.enum(["grants", "speaking"]), kind: z.enum(OPP_KINDS).optional(), focus: z.string().max(500).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const r = await apply.findOpportunities(input.organizationId, input.employee, { kind: input.kind, focus: input.focus });
        return { added: r.created.length, queries: r.queries };
      }),

    addLink: protectedProcedure
      .input(orgInput.extend({ employee: z.enum(["grants", "speaking"]), url: z.string().trim().min(4).max(2000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.addOpportunity(input.organizationId, input.employee, { url: input.url }, personName(ctx.user));
      }),

    refreshPackage: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const opp = await db.getOpp(input.id, input.organizationId);
        if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "That opportunity is not in this workspace." });
        await db.updateOpp(opp.id, input.organizationId, { packageStatus: "fetching" });
        apply.enqueue(`package-${opp.id}`, () => apply.fetchPackage(input.organizationId, opp.id));
        return { success: true };
      }),

    skip: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const opp = await db.updateOpp(input.id, input.organizationId, { status: "dismissed" });
        if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "That opportunity is not in this workspace." });
        return opp;
      }),
    // Bring a skipped one back: it counts as worth applying to from now on, with the old reason kept.
    restore: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const have = await db.getOpp(input.id, input.organizationId);
        if (!have) throw new TRPCError({ code: "NOT_FOUND", message: "That opportunity is not in this workspace." });
        // A person's call beats the score: the score is lifted to the Apply line so a restart's tidy-up doesn't skip it again.
        const opp = await db.updateOpp(input.id, input.organizationId, { status: "new", fitCall: have.fitCall === "skip" ? "apply" : have.fitCall, fitScore: have.fitCall === "skip" ? Math.max(60, have.fitScore) : have.fitScore, fitReason: have.fitCall === "skip" ? `${personName(ctx.user)} brought this back. ${have.fitReason ?? ""}`.trim() : have.fitReason });
        return opp!;
      }),

    downloadPackage: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        return exportsFor.packageZip(input.organizationId, input.id);
      }),

    /** A question for the buyer, drafted as an email to the address in the bid; it waits in Approvals. */
    ask: protectedProcedure
      .input(orgInput.extend({ id: z.number(), question: z.string().trim().min(5).max(2000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return bids.askQuestion(input.organizationId, input.id, input.question);
      }),
  }),

  /** BidPrime: Morgan signs in with the saved account and reads new bids every morning. */
  /** Watching an employee's browser in chat, and taking over. */
  browser: router({
    live: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return browserLive.liveView(input.organizationId);
    }),
    takeOver: protectedProcedure.input(orgInput.extend({ id: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return liveCall(() => browserLive.liveTakeOver(input.organizationId, input.id));
    }),
    handBack: protectedProcedure.input(orgInput.extend({ id: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return liveCall(() => browserLive.liveHandBack(input.organizationId, input.id));
    }),
    stop: protectedProcedure.input(orgInput.extend({ id: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return liveCall(() => browserLive.liveStop(input.organizationId, input.id));
    }),
    input: protectedProcedure
      .input(
        orgInput.extend({
          id: z.string().max(40),
          kind: z.enum(["click", "type", "key", "scroll"]),
          x: z.number().min(0).max(1).default(0),
          y: z.number().min(0).max(1).default(0),
          text: z.string().max(500).default(""),
          key: z.string().max(20).default(""),
          dy: z.number().min(-2000).max(2000).default(0),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const i =
          input.kind === "click" ? { kind: "click" as const, x: input.x, y: input.y } : input.kind === "type" ? { kind: "type" as const, text: input.text } : input.kind === "key" ? { kind: "key" as const, key: input.key } : { kind: "scroll" as const, dy: input.dy };
        return liveCall(() => browserLive.liveInput(input.organizationId, input.id, i));
      }),
  }),

  bidprime: router({
    get: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return bids.bidprimeView(input.organizationId);
    }),
    save: protectedProcedure
      .input(orgInput.extend({ email: z.string().trim().email().max(320), password: z.string().max(500).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const v = await bids.saveBidPrime(input.organizationId, input.email, input.password);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved BidPrime sign-in", details: input.email });
        bids.queueCheck(input.organizationId, true);
        return v;
      }),
    disconnect: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return bids.disconnectBidPrime(input.organizationId);
    }),
    check: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return { queued: bids.queueCheck(input.organizationId, true) };
    }),
    code: protectedProcedure
      .input(orgInput.extend({ code: z.string().trim().min(4).max(20) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return bids.submitBidPrimeCode(input.organizationId, input.code);
      }),
    portalCode: protectedProcedure
      .input(orgInput.extend({ portalId: z.number(), applicationId: z.number(), code: z.string().trim().min(4).max(20) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return bids.submitPortalCode(input.organizationId, input.portalId, input.applicationId, input.code);
      }),
  }),

  /** Morgan's capability statement: the one page for buyers and funders. */
  capability: router({
    get: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/capability")).get(input.organizationId);
    }),
    save: protectedProcedure
      .input(
        orgInput.extend({
          overview: z.string().max(900),
          competencies: z.array(z.string().max(200)).max(8),
          pastPerformance: z.array(z.string().max(200)).max(8),
          differentiators: z.array(z.string().max(200)).max(8),
          uei: z.string().max(20),
          cage: z.string().max(10),
          naics: z.string().max(200),
          certifications: z.string().max(300),
          contactName: z.string().max(160),
          contactEmail: z.string().max(200),
          contactPhone: z.string().max(40),
          web: z.string().max(200),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return (await import("./employees/capability")).save(organizationId, rest);
      }),
    rewrite: protectedProcedure.input(orgInput.extend({ length: z.enum(["shorter", "fuller", "first"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/capability")).write(input.organizationId, input.length);
    }),
    download: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/capability")).docx(input.organizationId);
    }),
  }),

  applications: router({
    list: protectedProcedure
      .input(orgInput.extend({ employee: z.enum(["grants", "speaking"]).optional() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const [apps, opps, questions] = await Promise.all([
          db.listApplications(input.organizationId),
          db.listOpps(input.organizationId),
          db.listOpenQuestions(input.organizationId),
        ]);
        const kinds = input.employee ? apply.KINDS_FOR[input.employee] : null;
        const out = [];
        for (const a of apps) {
          const opp = opps.find((o) => o.id === a.opportunityId) ?? null;
          if (kinds && (!opp || !kinds.includes(opp.kind))) continue;
          out.push({
            ...a,
            opp: opp && { id: opp.id, kind: opp.kind, host: opp.host, amount: opp.amount, deadline: opp.deadline, sourceUrl: opp.sourceUrl, eventDate: opp.eventDate },
            openQuestions: questions.filter((q) => q.applicationId === a.id).length,
            blockers: await apply.blockers(input.organizationId, a),
          });
        }
        return out;
      }),

    get: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const app = await db.getApplication(input.id, input.organizationId);
        if (!app) throw new TRPCError({ code: "NOT_FOUND", message: "That application is not in this workspace." });
        const opp = await db.getOpp(app.opportunityId, input.organizationId);
        const files = opp ? await db.listOppFiles(input.organizationId, opp.id) : [];
        const org = await db.getOrganizationById(input.organizationId);
        return {
          app,
          opp,
          files,
          questions: await db.listOpenQuestions(input.organizationId, app.id),
          blockers: await apply.blockers(input.organizationId, app),
          sending: await bids.readiness(input.organizationId, app),
          signer: { name: org?.signerName ?? null, title: org?.signerTitle ?? null, org: org?.name ?? "" },
        };
      }),

    start: protectedProcedure
      .input(orgInput.extend({ opportunityId: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.startApplication(input.organizationId, input.opportunityId, personName(ctx.user));
      }),

    rewrite: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.rewriteApplication(input.organizationId, input.id);
      }),

    saveAnswer: protectedProcedure
      .input(orgInput.extend({ id: z.number(), questionId: z.string().max(20), answer: z.string().max(60_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.saveAnswer(input.organizationId, input.id, input.questionId, input.answer);
      }),

    rewriteQuestion: protectedProcedure
      .input(orgInput.extend({ id: z.number(), questionId: z.string().max(20), style: z.enum(["detailed", "concise"]).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.rewriteQuestion(input.organizationId, input.id, input.questionId, undefined, input.style);
      }),

    review: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.reviewApplication(input.organizationId, input.id);
      }),

    fix: protectedProcedure
      .input(orgInput.extend({ id: z.number(), fixId: z.string().max(20) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.applyFix(input.organizationId, input.id, input.fixId);
      }),

    answer: protectedProcedure
      .input(orgInput.extend({ questionId: z.number(), answer: z.string().max(1000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.answerQuestion(input.organizationId, input.questionId, input.answer, personName(ctx.user));
      }),

    /** "Look it up": the employee researches the question instead of the person. */
    research: protectedProcedure
      .input(orgInput.extend({ questionId: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.researchQuestion(input.organizationId, input.questionId);
      }),

    /** The person's Submit tap: they certify the application, then it goes in. */
    submit: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireDecide(ctx, input.organizationId, "contract");
        return apply.submitApplication(input.organizationId, input.id, personName(ctx.user));
      }),

    sendBack: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "reviewer");
        const app = await db.getApplication(input.id, input.organizationId);
        if (!app) throw new TRPCError({ code: "NOT_FOUND", message: "That application is not in this workspace." });
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Sent application back", details: app.title });
        return apply.rewriteApplication(input.organizationId, input.id);
      }),

    /** Try sending an approved response again (after adding a portal sign-in or fixing what stopped it). */
    sendNow: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const app = await db.getApplication(input.id, input.organizationId);
        if (!app || app.status !== "approved") throw new TRPCError({ code: "BAD_REQUEST", message: "Only an approved application can be sent." });
        apply.enqueue(`submit-${app.id}`, () => bids.autoSubmit(input.organizationId, app.id));
        return { queued: true };
      }),

    markSubmitted: protectedProcedure
      .input(orgInput.extend({ id: z.number(), confirmation: z.string().max(120).default("") }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.markSubmitted(input.organizationId, input.id, input.confirmation, personName(ctx.user));
      }),

    decide: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number(),
          result: z.enum(["awarded", "declined"]),
          amount: z.string().max(60).optional(),
          period: z.string().max(120).optional(),
          restrictions: z.string().max(500).optional(),
          reports: z.array(z.object({ name: z.string().max(120), due: z.string().max(40) })).max(20).optional(),
          reapplyDate: z.string().max(40).optional(),
          comments: z.string().max(40_000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        return apply.recordDecision(organizationId, id, rest, personName(ctx.user));
      }),

    updateAward: protectedProcedure
      .input(orgInput.extend({ id: z.number(), spent: z.number().min(0).max(1e10).optional(), total: z.number().min(0).max(1e10).optional(), restrictions: z.string().max(500).optional(), period: z.string().max(120).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...patch } = input;
        return apply.updateAward(organizationId, id, patch);
      }),

    draftReport: protectedProcedure
      .input(orgInput.extend({ id: z.number(), index: z.number().int().min(0) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return apply.draftReport(input.organizationId, input.id, input.index);
      }),

    download: protectedProcedure
      .input(orgInput.extend({ id: z.number(), what: z.enum(["docx", "zip", "deck", "report"]), index: z.number().int().min(0).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        if (input.what === "docx") return exportsFor.applicationDocx(input.organizationId, input.id);
        if (input.what === "deck") return exportsFor.deckPptx(input.organizationId, input.id);
        if (input.what === "report") return exportsFor.reportDocx(input.organizationId, input.id, input.index ?? 0);
        return exportsFor.applicationZip(input.organizationId, input.id);
      }),
  }),

  // ==========================================
  // Registrations (SAM.gov, Grants.gov...) and saved portal sign-ins
  // ==========================================
  registrations: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const rows = await db.listRegistrations(input.organizationId);
      return REGISTRATION_KINDS.map((kind) => rows.find((r) => r.kind === kind) ?? { id: 0, organizationId: input.organizationId, kind, status: "not_started" as const, details: "{}", expires: null, createdAt: null, updatedAt: null });
    }),

    save: protectedProcedure
      .input(
        orgInput.extend({
          kind: z.enum(REGISTRATION_KINDS),
          status: z.enum(["active", "set_up", "not_verified", "not_started", "expired"]),
          details: z.record(z.string(), z.string().max(300)),
          expires: z.string().regex(/^(\d{2}\/\d{2}\/\d{4})?$/, "Type the date as MM/DD/YYYY").optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const saved = await db.upsertRegistration(input.organizationId, input.kind, { status: input.status, details: JSON.stringify(input.details), expires: input.expires || null });
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Updated registration", details: input.kind });
        return saved;
      }),
  }),

  // Website logins: every employee can sign in with these in their browser
  portals: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/logins")).listView(input.organizationId);
    }),

    save: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().optional(),
          name: z.string().trim().min(2).max(120),
          url: z.string().trim().max(500).optional(),
          username: z.string().trim().min(1).max(200),
          password: z.string().max(500).optional(),
          lockName: z.string().trim().max(120).optional(),
          lockAddress: z.string().trim().max(800).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        const saved = await (await import("./employees/logins")).save(organizationId, rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved website login", details: `${input.name}${saved?.lockName ? ` (only the ${saved.lockName} sub-account)` : ""}` });
        return { success: true };
      }),

    remove: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        await db.deletePortalLogin(input.id, input.organizationId);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Removed website login", details: String(input.id) });
        return { success: true };
      }),
  }),

  // Elena's mini drama studio
  drama: router({
    studio: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/drama")).studio(input.organizationId);
    }),
    episode: protectedProcedure.input(orgInput.extend({ id: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const dr = await import("./employees/drama");
      const e = db.getDramaEpisode(input.id, input.organizationId);
      return e ? dr.episodeView(e) : null;
    }),
    make: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(await dr.startEpisode(input.organizationId, input.id));
    }),
    stop: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(dr.stopEpisode(input.organizationId, input.id));
    }),
    remakeShot: protectedProcedure.input(orgInput.extend({ id: z.number(), n: z.number().int().min(1).max(30) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(await dr.remakeShot(input.organizationId, input.id, input.n));
    }),
    animateWith: protectedProcedure.input(orgInput.extend({ id: z.number(), n: z.number().int().min(1).max(30), engine: z.enum(["kling", "seedance", "omni"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(await dr.animateWith(input.organizationId, input.id, input.n, input.engine));
    }),
    clearTake: protectedProcedure.input(orgInput.extend({ id: z.number(), n: z.number().int().min(1).max(30) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(dr.clearTake(input.organizationId, input.id, input.n));
    }),
    pickDirection: protectedProcedure.input(orgInput.extend({ id: z.number(), pick: z.number().int().min(1).max(3) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      const planned = await (await import("./employees/campaign")).planCampaign(input.organizationId, input.id, input.pick, personName(ctx.user));
      return dr.episodeView(await dr.startEpisode(input.organizationId, planned.id));
    }),
    approveKeyframes: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "keyframes");
      const dr = await import("./employees/drama");
      return dr.episodeView(await dr.approveKeyframes(input.organizationId, input.id));
    }),
    saveScript: protectedProcedure
      .input(orgInput.extend({ id: z.number(), cta: z.string().max(80), shots: z.array(z.object({ n: z.number().int(), vo: z.string().max(300), caption: z.string().max(120) })).max(20) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const dr = await import("./employees/drama");
        return dr.episodeView(dr.saveScript(input.organizationId, input.id, input));
      }),
    makePlates: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/drama")).makePlates(input.organizationId);
    }),
    savePack: protectedProcedure.input(orgInput.extend({ ids: z.array(z.number()).max(40) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await (await import("./employees/drama")).savePack(input.organizationId, input.ids);
      return { success: true };
    }),
    saveStyleRef: protectedProcedure
      .input(orgInput.extend({ id: z.string().max(20).optional(), name: z.string().trim().min(1).max(100), link: z.string().max(500), likes: z.array(z.string().max(30)).max(8), words: z.string().max(300) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return (await import("./employees/drama")).saveStyleRef(organizationId, rest);
      }),
    removeStyleRef: protectedProcedure.input(orgInput.extend({ id: z.string().max(20) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/drama")).removeStyleRef(input.organizationId, input.id);
      return { success: true };
    }),
    saveCast: protectedProcedure
      .input(orgInput.extend({ id: z.number(), name: z.string().trim().min(1).max(80), role: z.string().max(120), look: z.string().max(500), voiceId: z.string().max(80).nullable(), voiceName: z.string().max(120).nullable() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        (await import("./employees/drama")).saveCast(organizationId, id, rest);
        return { success: true };
      }),
  }),

  // Calendars Avery checks, and sending addresses (extra Google accounts)
  // Taylor's newsroom: shared reporters, stories, campaigns, pitches, replies, interviews, coverage, library.
  // Jada's cold email: the lead list, campaigns through Instantly, replies, playbook and pre-call reports.
  cold: router({
    overview: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return cold.overview(input.organizationId);
    }),
    connect: protectedProcedure.input(orgInput.extend({ key: z.string().min(1).max(500) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const r = await cold.connect(input.organizationId, input.key);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Connected Instantly", details: "" });
      return r;
    }),
    disconnect: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      cold.disconnect(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Disconnected Instantly", details: "" });
      return { success: true };
    }),
    saveSettings: protectedProcedure
      .input(orgInput.extend({ level: z.number().int().min(1).max(4), perInbox: z.number().int().min(1).max(50), rampPct: z.number().int().min(0).max(50), bounceRest: z.number().int().min(1).max(20), signature: z.string().max(200), address: z.string().max(300), optOut: z.string().max(300), alwaysNeedsYou: z.string().max(500), plan: z.enum(["growth", "hypergrowth", "lightspeed", "custom"]), contactsLimit: z.number().int().min(100).max(10_000_000).optional(), emailsLimit: z.number().int().min(500).max(100_000_000).optional(), website: z.string().max(300) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        const s = cold.saveSettings(organizationId, rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed cold email settings", details: `Level ${s.level}, ${s.perInbox} per inbox` });
        return { success: true };
      }),
    pause: protectedProcedure.input(orgInput.extend({ paused: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      cold.setPaused(input.organizationId, input.paused);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: input.paused ? "Paused cold email" : "Resumed cold email", details: "" });
      return { success: true };
    }),
    checkSite: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const site = await cold.refreshSite(input.organizationId);
      return { found: site?.plans.length ?? 0 };
    }),
    syncInboxes: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await cold.syncInboxes(input.organizationId);
      return { success: true };
    }),
    restInbox: protectedProcedure.input(orgInput.extend({ id: z.number().int(), rest: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (input.rest) await cold.restInbox(input.organizationId, input.id);
      else await cold.resumeInbox(input.organizationId, input.id);
      return { success: true };
    }),

    leads: protectedProcedure
      .input(orgInput.extend({ q: z.string().max(100).optional(), segment: z.string().max(40).optional(), state: z.string().max(30).optional(), license: z.string().max(30).optional(), stage: z.enum(["new", "queued", "in_campaign", "replied", "booked", "finished", "not_fit", "dnc"]).optional(), tier: z.enum(["top", "mid", "test", "low"]).optional(), page: z.number().int().min(0).max(5000).default(0) }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const { organizationId, page, ...f } = input;
        return cold.leadsView(organizationId, f, page);
      }),
    importInstantly: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return cold.importFromInstantly(input.organizationId);
    }),
    research: protectedProcedure.input(orgInput.extend({ count: z.number().int().min(1).max(1000), state: z.string().max(30).optional(), license: z.string().max(30).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (cold.isResearching(input.organizationId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Jada is already researching leads." });
      cold.job(`research-${input.organizationId}`, () => cold.research(input.organizationId, input.count, { state: input.state, license: input.license }));
      return { started: true };
    }),
    stopLead: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await cold.stopLead(input.organizationId, input.id);
      return { success: true };
    }),
    doNotContact: protectedProcedure.input(orgInput.extend({ emails: z.array(z.string().max(200)).min(1).max(500), reason: z.string().max(200).default("Added by you") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      for (const e of input.emails) await cold.doNotContact(input.organizationId, e, input.reason);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Added to cold email do not contact", details: `${input.emails.length} ${input.emails.length === 1 ? "person" : "people"}` });
      return { success: true };
    }),
    suppressList: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const rows = db.cold.suppressList(input.organizationId);
      const csv = ["email,reason,added", ...rows.map((r) => `${r.email},"${r.reason.replace(/"/g, '""')}",${r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : ""}`)].join("\n");
      const { storagePut } = await import("./storage");
      const saved = await storagePut(`org-${input.organizationId}/downloads/Do not contact.csv`, Buffer.from(csv, "utf8"));
      return { url: saved.url, name: "Do not contact.csv" };
    }),

    campaigns: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return { list: cold.campaignsView(input.organizationId), angles: cold.ANGLES.map((a) => ({ key: a.key, name: a.name, idea: a.idea })), segments: Object.entries(cold.SEGMENT_LABEL).map(([key, label]) => ({ key, label })) };
    }),
    newCampaign: protectedProcedure.input(orgInput.extend({ angle: z.enum(["switcher", "missed_calls", "too_many", "group_ops", "growing", "owner_time"]), guidance: z.string().max(500).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const c = await cold.writeCampaign(input.organizationId, input.angle, { guidance: input.guidance });
      return cold.campaignView(c);
    }),
    saveCampaign: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), name: z.string().max(120), offer: z.string().max(500), ask: z.string().max(300), share: z.number().int().min(0).max(100), who: z.object({ segments: z.array(z.string().max(40)).max(6), minFit: z.number().int().min(0).max(100), states: z.array(z.string().max(30)).max(20), licenses: z.array(z.string().max(30)).max(10) }), steps: z.array(z.object({ day: z.number().int(), subject: z.string().max(200), subjectB: z.string().max(200), body: z.string().max(4000) })).length(4) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        return cold.campaignView(await cold.saveCampaign(organizationId, id, rest));
      }),
    startCampaign: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const c = await cold.startCampaign(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Started a cold email campaign", details: c.name });
      return cold.campaignView(c);
    }),
    pauseCampaign: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return cold.campaignView(await cold.pauseCampaign(input.organizationId, input.id));
    }),
    removeCampaign: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      cold.removeCampaign(input.organizationId, input.id);
      return { success: true };
    }),
    pickWinner: protectedProcedure.input(orgInput.extend({ id: z.number().int(), version: z.enum(["a", "b"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return cold.campaignView(await cold.pickWinner(input.organizationId, input.id, input.version));
    }),
    applyReview: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await cold.applyReview(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved Jada's weekly changes", details: "" });
      return { success: true };
    }),
    dismissReview: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      cold.dismissReview(input.organizationId, input.id);
      return { success: true };
    }),
    review: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const r = db.cold.reviews.get(input.id, input.organizationId);
      if (!r) return null;
      return { id: r.id, at: r.createdAt, status: r.status, points: cold.parse<string[]>(r.points, []), changes: cold.parse<cold.Change[]>(r.changes, []).map((c) => ({ ...c, campaign: db.cold.campaigns.get(c.campaignId, input.organizationId)?.name ?? "" })) };
    }),

    replies: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return coldreply.repliesView(input.organizationId);
    }),
    reply: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const r = db.cold.replies.get(input.id, input.organizationId);
      return r ? coldreply.replyView(input.organizationId, r) : null;
    }),
    checkReplies: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coldreply.checkReplies(input.organizationId);
    }),
    saveDraft: protectedProcedure.input(orgInput.extend({ id: z.number().int(), text: z.string().max(6000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      coldreply.saveDraft(input.organizationId, input.id, input.text);
      return { success: true };
    }),
    sendReply: protectedProcedure.input(orgInput.extend({ id: z.number().int(), text: z.string().max(6000).optional() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "reply");
      await coldreply.send(input.organizationId, input.id, input.text ?? null, personName(ctx.user));
      return { success: true };
    }),
    takeOver: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      coldreply.takeOver(input.organizationId, input.id);
      return { success: true };
    }),

    playbook: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return cold.playbookView(input.organizationId);
    }),
    savePlay: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), kind: z.enum(["objection", "battle", "fact", "never", "example"]), title: z.string().max(300), body: z.record(z.string(), z.string().max(4000)) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const { organizationId, ...rest } = input;
      return cold.savePlay(organizationId, rest);
    }),
    removePlay: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      cold.removePlay(input.organizationId, input.id);
      return { success: true };
    }),
  }),

  // The Pre-call report: a skill any employee can run before a meeting.
  // Avery's desk: Today, Decisions, Waiting and Rules, and the People tab on Activity.
  desk: router({
    today: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return desk.today(input.organizationId);
    }),
    decisions: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId);
      await desk.syncFromNora(input.organizationId).catch(() => null);
      const open = await desk.queue(input.organizationId);
      const may = (who: string) => m.role === "owner" || (who === "team" && m.role !== "reviewer");
      const owner = await desk.ownerName(input.organizationId);
      const others = (await db.listMembers(input.organizationId)).filter((x) => x.userId !== ctx.user.id && x.role !== "reviewer" && x.role !== "chat").map((x) => (x.name || x.email).split(" ")[0]);
      const label = (who: string) => (who === "you" ? (m.role === "owner" ? "Only you" : `Only ${owner}`) : others.length && others.length <= 2 ? `You or ${others.join(" or ")}` : "Anyone on the team");
      return { open: open.map((d) => ({ ...d, canDecide: may(d.who), whoLabel: label(d.who) })), decided: await desk.decidedToday(input.organizationId), owner, role: m.role };
    }),
    decide: protectedProcedure.input(orgInput.extend({ id: z.number().int(), choice: z.string().max(200).optional() })).mutation(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "member");
      return desk.decide(input.organizationId, input.id, { choice: input.choice, by: personName(ctx.user), role: m.role, userId: ctx.user.id });
    }),
    sendBack: protectedProcedure.input(orgInput.extend({ id: z.number().int(), note: z.string().max(600).default("") })).mutation(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "member");
      return desk.sendBack(input.organizationId, input.id, { note: input.note, by: personName(ctx.user), role: m.role, userId: ctx.user.id });
    }),
    later: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return desk.later(input.organizationId, input.id, personName(ctx.user));
    }),
    note: protectedProcedure.input(orgInput.extend({ id: z.number().int(), text: z.string().max(600) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "reviewer");
      return desk.addNote(input.organizationId, input.id, personName(ctx.user), input.text);
    }),
    waiting: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      await desk.syncFromNora(input.organizationId).catch(() => null);
      return desk.waitingView(input.organizationId);
    }),
    addWaiting: protectedProcedure
      .input(orgInput.extend({ kind: z.enum(["owed", "promise"]), who: z.string().trim().min(1).max(160), email: z.string().trim().max(200).default(""), what: z.string().trim().min(1).max(300), blocks: z.string().max(300).default(""), expectedAt: z.string().max(40).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const exp = input.expectedAt ? new Date(input.expectedAt) : null;
        return desk.addWaiting(input.organizationId, { kind: input.kind, who: input.who, email: input.email, what: input.what, blocks: input.blocks, expectedAt: exp && !Number.isNaN(exp.getTime()) ? exp : null, heardIn: `Added by ${personName(ctx.user)}` });
      }),
    saveWaiting: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), who: z.string().max(160).optional(), email: z.string().max(200).optional(), what: z.string().max(300).optional(), blocks: z.string().max(300).optional(), expectedAt: z.string().max(40).nullable().optional(), nudgeAt: z.string().max(40).nullable().optional(), nudgeSubject: z.string().max(200).optional(), nudgeBody: z.string().max(4000).optional(), plan: z.string().max(600).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const when = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v === "" ? null : Number.isNaN(new Date(v).getTime()) ? undefined : new Date(v));
        const { organizationId, id, expectedAt, nudgeAt, ...rest } = input;
        return desk.saveWaiting(organizationId, id, { ...rest, expectedAt: when(expectedAt), nudgeAt: when(nudgeAt) });
      }),
    finishWaiting: protectedProcedure.input(orgInput.extend({ id: z.number().int(), how: z.enum(["done", "dismissed", "mine"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return desk.finishWaiting(input.organizationId, input.id, input.how, personName(ctx.user));
    }),
    sendNudge: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "reply");
      const r = await desk.sendNudge(input.organizationId, input.id, personName(ctx.user));
      return { sent: r.sent };
    }),
    rules: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId);
      const team = (await db.listMembers(input.organizationId)).filter((x) => x.role !== "owner" && x.role !== "reviewer").map((x) => (x.name || x.email).split(" ")[0]);
      return { inboxOn: inboxWork.mayUse(input.organizationId, ctx.user.id), inboxChoices: { files: inboxWork.FILE_KINDS, drafts: inboxWork.DRAFT_KINDS, every: inboxWork.EVERY }, rules: desk.rulesOf(input.organizationId), categories: desk.CATEGORIES, duties: desk.DUTIES, never: desk.NEVER, owner: await desk.ownerName(input.organizationId), role: m.role, team };
    }),
    saveRules: protectedProcedure.input(orgInput.extend({ rules: z.record(z.string(), z.unknown()) })).mutation(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "admin");
      const r = input.rules as Partial<desk.DeskRules>;
      // What Avery does with the inbox is set only by the person whose inbox it is.
      if (r.inbox !== undefined && !inboxWork.mayUse(input.organizationId, ctx.user.id)) delete r.inbox;
      const cur = desk.rulesOf(input.organizationId);
      const changesWho = (r.onlyYou !== undefined && JSON.stringify([...r.onlyYou].sort()) !== JSON.stringify([...cur.onlyYou].sort())) || (r.spendLimitCents !== undefined && r.spendLimitCents !== cur.spendLimitCents);
      if (changesWho && m.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: `Only ${await desk.ownerName(input.organizationId)} can change who decides.` });
      const saved = desk.saveRules(input.organizationId, r);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), userId: ctx.user.id, action: "Changed Avery's rules", details: changesWho ? "Who decides" : "Rules" });
      return saved;
    }),
    people: protectedProcedure.input(orgInput.extend({ person: z.string().max(160).nullable().optional() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return desk.peopleView(input.organizationId, input.person ?? null);
    }),
    undo: protectedProcedure.input(orgInput.extend({ logId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "guideline");
      return desk.undoGuideline(input.organizationId, input.logId, personName(ctx.user));
    }),
  }),

  // ==========================================
  // Avery's inbox: the owner's own mail, so the owner and admins only
  // ==========================================
  inbox: router({
    /** Integrations and the Desk ask this: is it offered here, is it on, and is it this person's. */
    setup: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId);
      if (m.role !== "owner" && m.role !== "admin") return { offered: false, connected: false, email: "", lastRead: "", problem: "", mine: false, domains: [] as string[] };
      return inboxWork.setup(input.organizationId, ctx.user);
    }),
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      const org = await db.getOrganizationById(input.organizationId);
      // In a practice the Show, Initial and Hide switch covers the inbox like every other screen.
      const names = await clientNamesFor(ctx, input.organizationId);
      const v = inboxWork.view(input.organizationId, ctx.user, org?.timezone || "America/Chicago");
      const seen = <T extends { fromName: string; subject: string; why: string }>(m: T): T => ({ ...m, fromName: names.screen(m.fromName), subject: names.screen(m.subject), why: names.screen(m.why) });
      return { ...v, needs: v.needs.map(seen), filed: v.filed.map(seen), practice: org?.orgType === "healthcare" };
    }),
    open: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      const names = await clientNamesFor(ctx, input.organizationId);
      const m = inboxWork.open(input.organizationId, input.id);
      // With names shortened or hidden the reply cannot be edited on screen: saving would keep the shortened text.
      return { ...m, fromName: names.screen(m.fromName), subject: names.screen(m.subject), why: names.screen(m.why), body: names.screen(m.body), reply: names.screen(m.reply), masked: names.mode !== "show" };
    }),
    read: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      return inboxWork.read(input.organizationId);
    }),
    saveReply: protectedProcedure.input(orgInput.extend({ id: z.number().int(), text: z.string().max(8000) })).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      if ((await clientNamesFor(ctx, input.organizationId)).mode !== "show") throw new TRPCError({ code: "BAD_REQUEST", message: "Set client names to Show to edit the reply." });
      inboxWork.saveReply(input.organizationId, input.id, input.text);
      return { ok: true };
    }),
    send: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      await inboxWork.send(input.organizationId, input.id, personName(ctx.user));
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), userId: ctx.user.id, action: "Sent a reply from the inbox", details: "" });
      return { sent: true };
    }),
    skip: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      inboxWork.skip(input.organizationId, input.id);
      return { ok: true };
    }),
    moveBack: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      await inboxWork.moveBack(input.organizationId, input.id);
      return { ok: true };
    }),
    disconnect: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await inboxMine(ctx, input.organizationId);
      await inboxWork.disconnect(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), userId: ctx.user.id, action: "Turned off inbox reading", details: "" });
      return { ok: true };
    }),
  }),

  // Team chat: channels, direct messages and threads in a workspace, like Slack
  // ==========================================
  // LeadDash EHR: the connection and what Harper, Malik and Camille read from it
  // ==========================================
  ehr: router({
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const { mode } = await clientNamesFor(ctx, input.organizationId);
      return (await import("./ehr")).viewFor(input.organizationId, mode);
    }),
    /** This person's Show, Initial or Hide choice for client names (the switch in the employee header). */
    nameMode: protectedProcedure.query(async ({ ctx }) => {
      const me = (await db.getUserById(ctx.user.id)) ?? ctx.user;
      return { mode: (await import("./ehr")).nameModeOf(me.notifyPrefs) };
    }),
    setNameMode: protectedProcedure.input(z.object({ mode: z.enum(["show", "initial", "hide"]) })).mutation(async ({ ctx, input }) => {
      const me = (await db.getUserById(ctx.user.id)) ?? ctx.user;
      let saved: Record<string, unknown> = {};
      try {
        saved = me.notifyPrefs ? (JSON.parse(me.notifyPrefs) as Record<string, unknown>) : {};
      } catch {
        saved = {};
      }
      await db.updateUser(ctx.user.id, { notifyPrefs: JSON.stringify({ ...saved, _clientNames: input.mode }) });
      return { mode: input.mode };
    }),
    connect: protectedProcedure.input(orgInput.extend({ url: z.string().min(8).max(300), key: z.string().min(1).max(500) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const r = await (await import("./ehr")).connect(input.organizationId, { url: input.url, key: input.key });
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Connected LeadDash EHR", details: `Connected as ${r.practice}. Key checked with the EHR and saved encrypted.` });
      return r;
    }),
    disconnect: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      await (await import("./ehr")).disconnect(input.organizationId);
      return { ok: true };
    }),
    refresh: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await (await import("./ehr")).refresh(input.organizationId);
      return { posted: r.posted, fetchedAt: r.fetchedAt };
    }),
  }),

  // ==========================================
  // Camille: compliance dates, the EHR counts and SOPs due
  // ==========================================
  compliance: router({
    desk: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/compliance")).deskView(input.organizationId);
    }),
    add: protectedProcedure.input(orgInput.extend({ kind: z.enum(COMPLIANCE_KINDS), title: z.string().trim().min(1).max(160), who: z.string().max(120).optional(), due: z.string().max(12).optional(), note: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const { organizationId, ...rest } = input;
      return (await import("./employees/compliance")).add(organizationId, rest);
    }),
    save: protectedProcedure.input(orgInput.extend({ id: z.number().int(), kind: z.enum(COMPLIANCE_KINDS), title: z.string().trim().min(1).max(160), who: z.string().max(120).optional(), due: z.string().max(12).optional(), note: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const { organizationId, id, ...rest } = input;
      return (await import("./employees/compliance")).save(organizationId, id, rest);
    }),
    setDone: protectedProcedure.input(orgInput.extend({ id: z.number().int(), done: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/compliance")).setDone(input.organizationId, input.id, input.done);
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return { ok: (await import("./employees/compliance")).remove(input.organizationId, input.id) };
    }),
  }),

  // ==========================================
  // SOPs: the library, versions, and the three ways one gets written
  // ==========================================
  sops: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const sops = await import("./employees/sops");
      const jobs = db.sops.jobs(input.organizationId).filter((j) => j.status === "queued" || j.status === "working" || (j.status === "failed" && Date.now() - new Date(j.updatedAt).getTime() < 24 * 3600_000)).map((j) => sops.jobView(j));
      return { ...sops.listView(input.organizationId), jobs, canEdit: RANK[m.role] >= RANK.member };
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const sops = await import("./employees/sops");
      const s = db.sops.get(input.organizationId, input.id);
      if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "That SOP is gone." });
      const rev = await sops.reviewer(input.organizationId);
      return { ...sops.view(s), reviewerName: rev?.name ?? null, history: sops.history(input.organizationId, input.id) };
    }),
    job: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const sops = await import("./employees/sops");
      const j = db.sops.job(input.organizationId, input.id);
      if (!j) throw new TRPCError({ code: "NOT_FOUND", message: "That job is gone." });
      return sops.jobView(j);
    }),
    create: protectedProcedure
      .input(orgInput.extend({ title: z.string().trim().min(1).max(160), area: z.enum(SOP_AREAS), ownerKind: z.string().max(40).optional(), follows: z.string().max(300).optional(), when: z.string().max(300).optional(), nextReview: z.string().max(12).optional(), steps: z.array(z.object({ title: z.string().max(240), detail: z.string().max(2000), imageUrl: z.string().max(500).nullable() })).max(60) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const sops = await import("./employees/sops");
        const { organizationId, ...rest } = input;
        return sops.view(sops.create(organizationId, rest, ctx.user.name || ctx.user.email));
      }),
    save: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), title: z.string().trim().min(1).max(160), area: z.enum(SOP_AREAS), ownerKind: z.string().max(40).optional(), follows: z.string().max(300).optional(), when: z.string().max(300).optional(), nextReview: z.string().max(12).optional(), note: z.string().max(200).optional(), steps: z.array(z.object({ title: z.string().max(240), detail: z.string().max(2000), imageUrl: z.string().max(500).nullable() })).max(60) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const sops = await import("./employees/sops");
        const { organizationId, id, note, ...rest } = input;
        return sops.view(await sops.save(organizationId, id, rest, ctx.user.name || ctx.user.email, note));
      }),
    setStatus: protectedProcedure.input(orgInput.extend({ id: z.number().int(), status: z.enum(["draft", "review", "current", "retired"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const sops = await import("./employees/sops");
      return sops.view(await sops.setStatus(input.organizationId, input.id, input.status, ctx.user.name || ctx.user.email));
    }),
    reviewed: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const sops = await import("./employees/sops");
      return sops.view(await sops.markReviewed(input.organizationId, input.id, ctx.user.name || ctx.user.email));
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const sops = await import("./employees/sops");
      return { ok: await sops.remove(input.organizationId, input.id) };
    }),
    /** Send an employee to a site to write one (the same as asking in chat). */
    fromSite: protectedProcedure.input(orgInput.extend({ title: z.string().trim().min(1).max(160), url: z.string().max(500).optional(), login: z.string().max(100).optional(), employeeKind: z.string().max(40).optional(), video: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const sops = await import("./employees/sops");
      const by = ctx.user.name || ctx.user.email;
      // Make a narrated video too: Simone plans and records it on her Videos tab; the walk writes the SOP.
      let demoId: number | null = null;
      if (input.video) {
        const dv = await import("./employees/demoVideos");
        demoId = (await dv.create(input.organizationId, { ask: input.title, kind: "training", presenter: "screen", url: input.url ?? null, loginName: input.login ?? null, makeSop: false, by })).id;
      }
      const emp = (await db.getEmployeeByKind(input.organizationId, (input.employeeKind || "platform") as never)) ?? (await db.getEmployeeByKind(input.organizationId, "coo" as never));
      if (!emp) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No employee can do that in this workspace yet." });
      const { task, job } = await sops.startFromSite(emp, { title: input.title, url: input.url, login: input.login, by });
      return { jobId: job.id, taskId: task.id, employeeId: emp.id, employeeName: emp.name, demoId };
    }),
    /** The SOP's video (Simone's), and Make video for one that has none. */
    video: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const dv = await import("./employees/demoVideos");
      const d = dv.forSop(input.organizationId, input.id)[0] ?? null;
      const s = db.sops.get(input.organizationId, input.id);
      const steps = s ? (await import("./employees/sops")).stepsOf(s).length : 0;
      const hours = await import("./workHours");
      // About 15 seconds a step plus the opening and closing; 2 work hours a minute of screen time.
      const secs = steps * 15 + 10;
      return { ready: await dv.sopVideo(input.organizationId, input.id), latest: d ? { id: d.id, status: d.status, step: d.step, error: d.error } : null, site: s ? dv.sopSite(s) : null, steps, about: dv.fmt(secs), hours: Number(hours.hoursNum(Math.max(1, Math.ceil(secs / 60)) * hours.JOBS.edit.minutes)) };
    }),
    makeVideo: protectedProcedure.input(orgInput.extend({ id: z.number().int(), loginName: z.string().max(100).nullable().optional(), url: z.string().max(500).nullable().optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      const d = await dv.fromSop(input.organizationId, input.id, ctx.user.name || ctx.user.email, { loginName: input.loginName, url: input.url });
      return { id: d.id };
    }),
  }),

  // ==========================================
  // Ads (Reese): campaigns, one creative set per platform, the budget split
  // ==========================================
  ads: router({
    campaigns: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ads = await import("./employees/ads");
      return db.ads.campaigns(input.organizationId).map((c) => ads.campaignView(c));
    }),
    campaign: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ads = await import("./employees/ads");
      const c = db.ads.campaign(input.organizationId, input.id);
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "That campaign is gone." });
      return ads.campaignView(c);
    }),
    set: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ads = await import("./employees/ads");
      const s = db.ads.set(input.organizationId, input.id);
      if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "That set is gone." });
      const c = db.ads.campaign(input.organizationId, s.campaignId)!;
      const v = ads.campaignView(c);
      return { ...ads.setView(s), campaignName: c.name, page: c.page, text: ads.setText(s, c), position: { n: v.rows.filter((r) => !r.leftOut).findIndex((r) => r.platform === s.platform) + 1, of: v.counts.platforms }, done: v.rows.filter((r) => r.set?.status === "approved" || r.set?.status === "skipped").map((r) => r.platform) };
    }),
    create: protectedProcedure
      .input(
        orgInput.extend({
          name: z.string().max(120),
          goal: z.string().max(300).default(""),
          audience: z.string().max(500).default(""),
          page: z.string().max(500).default(""),
          platforms: z.array(z.enum(["meta", "google", "youtube", "microsoft", "linkedin", "tiktok", "reddit", "spotify", "nextdoor", "yelp"])).max(10),
          budget: z.string().max(20).default(""),
          startDate: z.string().max(12).default(""),
          endDate: z.string().max(12).default(""),
          splitMode: z.enum(["reese", "even"]).default("reese"),
          formats: z.string().max(80).default("any"),
          versions: z.number().int().min(1).max(3).default(1),
          mustSay: z.string().max(500).default(""),
          neverSay: z.string().max(500).default(""),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const ads = await import("./employees/ads");
        const cents = Math.round(Number(input.budget.replace(/[^0-9.]/g, "")) * 100) || 0;
        const c = await ads.createCampaign(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, { ...input, budgetCents: cents, startDate: ads.dateIn(input.startDate), endDate: ads.dateIn(input.endDate) });
        return { id: c.id };
      }),
    save: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), name: z.string().max(120).optional(), goal: z.string().max(300).optional(), audience: z.string().max(500).optional(), page: z.string().max(500).optional(), platforms: z.array(z.enum(["meta", "google", "youtube", "microsoft", "linkedin", "tiktok", "reddit", "spotify", "nextdoor", "yelp"])).max(10).optional(), mustSay: z.string().max(500).optional(), neverSay: z.string().max(500).optional(), formats: z.string().max(80).optional(), versions: z.number().int().min(1).max(3).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const ads = await import("./employees/ads");
        const { organizationId, id, ...patch } = input;
        return ads.campaignView(ads.saveCampaign(organizationId, id, patch));
      }),
    saveBudget: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), budget: z.string().max(20), startDate: z.string().max(12), endDate: z.string().max(12), shares: z.record(z.string(), z.number()), mode: z.enum(["reese", "even", "custom"]) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const ads = await import("./employees/ads");
        const cents = Math.round(Number(input.budget.replace(/[^0-9.]/g, "")) * 100) || 0;
        return ads.campaignView(ads.saveBudget(input.organizationId, input.id, { budgetCents: cents, startDate: ads.dateIn(input.startDate), endDate: ads.dateIn(input.endDate), shares: input.shares, mode: input.mode }));
      }),
    start: protectedProcedure.input(orgInput.extend({ id: z.number().int(), mode: z.enum(["reese", "even", "custom"]).default("reese") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const ads = await import("./employees/ads");
      return ads.campaignView(await ads.startWriting(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.id, input.mode));
    }),
    approve: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/ads")).approveSet(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.id);
    }),
    skip: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/ads")).skipSet(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.id);
    }),
    rewrite: protectedProcedure.input(orgInput.extend({ id: z.number().int(), note: z.string().max(300).default("") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/ads")).rewriteSet(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.id, input.note);
    }),
    saveSet: protectedProcedure.input(orgInput.extend({ id: z.number().int(), content: z.record(z.string(), z.union([z.string().max(4000), z.array(z.string().max(400)).max(30)])) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/ads")).saveSet(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.id, input.content);
    }),
    note: protectedProcedure.input(orgInput.extend({ id: z.number().int(), note: z.string().max(300) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const ads = await import("./employees/ads");
      return ads.campaignView(ads.addNote(input.organizationId, input.id, input.note));
    }),
    writePlatform: protectedProcedure.input(orgInput.extend({ id: z.number().int(), platform: z.enum(["meta", "google", "youtube", "microsoft", "linkedin", "tiktok", "reddit", "spotify", "nextdoor", "yelp"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/ads")).writePlatform(input.organizationId, input.id, input.platform);
    }),
    download: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/ads")).zipCampaign(input.organizationId, input.id);
    }),
  }),

  /** Messages written now to go out later, in team chat or an AI employee's chat. Each person sees and changes only their own. */
  scheduled: router({
    list: protectedProcedure
      .input(orgInput.extend({ channel: z.string().max(40).optional(), employeeId: z.number().int().optional() }))
      .query(async ({ ctx, input }) => {
        const t = await scheduledTarget(ctx, input);
        return (await import("./scheduledMessages")).listFor(input.organizationId, ctx.user.id, t);
      }),
    create: protectedProcedure
      .input(orgInput.extend({ channel: z.string().max(40).optional(), employeeId: z.number().int().optional(), content: z.string().max(1_500_000), attachmentIds: z.array(z.number().int()).max(10).default([]), sendAt: z.number().int(), timezone: z.string().max(64).optional() }))
      .mutation(async ({ ctx, input }) => {
        const t = await scheduledTarget(ctx, input);
        if (t.target === "team" && input.content.length > 8000) throw new TRPCError({ code: "BAD_REQUEST", message: "Team chat messages can be up to 8,000 characters." });
        return (await import("./scheduledMessages")).schedule(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, t, { content: input.content, attachmentIds: input.attachmentIds, sendAt: new Date(input.sendAt), timezone: input.timezone ?? null });
      }),
    update: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), content: z.string().max(1_500_000).optional(), sendAt: z.number().int().optional(), timezone: z.string().max(64).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "chat");
        return (await import("./scheduledMessages")).change(input.organizationId, ctx.user.id, input.id, { content: input.content, sendAt: input.sendAt ? new Date(input.sendAt) : undefined, timezone: input.timezone });
      }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./scheduledMessages")).remove(input.organizationId, ctx.user.id, input.id);
    }),
    sendNow: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const r = await (await import("./scheduledMessages")).sendNow(input.organizationId, ctx.user.id, input.id);
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error ?? "That message could not be sent." });
      return r;
    }),
  }),

  teamChat: router({
    /** Unread counts in every workspace the person is in, for the switcher and the badge on the workspace name. */
    unreadEverywhere: protectedProcedure.query(async ({ ctx }) => (await import("./team")).unreadEverywhere(ctx.user.id)),
    /** Unread direct messages from people in the person's other workspaces, with the workspace they came from. The open workspace's own conversations are left out. */
    dmsElsewhere: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const screens = new Map<number, (t: string) => string>();
      const screen = async (orgId: number) => {
        if (!screens.has(orgId)) screens.set(orgId, (await clientNamesFor(ctx, orgId)).screen);
        return screens.get(orgId)!;
      };
      const rows = await (await import("./team")).dmsElsewhere(ctx.user.id, input.organizationId);
      for (const r of rows) r.lastText = (await screen(r.orgId))(r.lastText);
      return rows;
    }),
    channels: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      return (await import("./team")).channels(input.organizationId, ctx.user.id, screen);
    }),
    messages: protectedProcedure.input(orgInput.extend({ channel: z.string().max(40) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      return (await import("./team")).messages(input.organizationId, ctx.user.id, input.channel, screen);
    }),
    thread: protectedProcedure.input(orgInput.extend({ messageId: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      return (await import("./team")).thread(input.organizationId, ctx.user.id, input.messageId, screen);
    }),
    details: protectedProcedure.input(orgInput.extend({ channel: z.string().max(40) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      return (await import("./team")).details(input.organizationId, ctx.user.id, input.channel, screen);
    }),
    send: protectedProcedure
      .input(orgInput.extend({ channel: z.string().max(40), content: z.string().max(8000), attachmentIds: z.array(z.number().int()).max(10).default([]), threadOf: z.number().int().nullable().optional(), alsoToChannel: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "chat");
        const m = await (await import("./team")).send(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channel, input.content, input.attachmentIds, { threadOf: input.threadOf ?? null, alsoToChannel: !!input.alsoToChannel });
        return { id: m.id };
      }),
    edit: protectedProcedure.input(orgInput.extend({ messageId: z.number().int(), content: z.string().max(8000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      await (await import("./team")).edit(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId, input.content);
      return { ok: true };
    }),
    remove: protectedProcedure.input(orgInput.extend({ messageId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      await (await import("./team")).remove(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId);
      return { ok: true };
    }),
    hidePreview: protectedProcedure.input(orgInput.extend({ messageId: z.number().int(), url: z.string().max(2000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).hidePreview(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId, input.url);
    }),
    react: protectedProcedure.input(orgInput.extend({ messageId: z.number().int(), emoji: z.string().max(16) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).react(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId, input.emoji);
    }),
    pin: protectedProcedure.input(orgInput.extend({ messageId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).pin(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId);
    }),
    save: protectedProcedure.input(orgInput.extend({ messageId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).save(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.messageId);
    }),
    markRead: protectedProcedure.input(orgInput.extend({ channel: z.string().max(40), lastId: z.number().int().min(0) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      (await import("./team")).markRead(input.organizationId, ctx.user.id, input.channel, input.lastId);
      return { ok: true };
    }),
    /** Who is typing in a channel and who has seen my last message; polled every couple of seconds by the open chat. */
    presence: protectedProcedure.input(orgInput.extend({ channel: z.string().max(40) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).presence(input.organizationId, ctx.user.id, input.channel);
    }),
    /** The composer says it has text (on) or was emptied or sent (off). */
    typing: protectedProcedure.input(orgInput.extend({ channel: z.string().max(40), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      (await import("./team")).markTyping(input.organizationId, ctx.user.id, input.channel, input.on);
      return { ok: true };
    }),
    createChannel: protectedProcedure
      .input(orgInput.extend({ name: z.string().max(80), purpose: z.string().max(300).default(""), private: z.boolean().default(false), memberIds: z.array(z.number().int()).max(200).default([]), aiAllowed: z.boolean().default(true) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "chat");
        const ch = await (await import("./team")).createChannel(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input);
        return { id: ch.id, key: ch.key, name: ch.name };
      }),
    updateChannel: protectedProcedure
      .input(orgInput.extend({ channelId: z.number().int(), name: z.string().max(80).optional(), purpose: z.string().max(300).optional(), aiAllowed: z.boolean().optional(), private: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "chat");
        const { channelId, organizationId, ...patch } = input;
        const ch = await (await import("./team")).updateChannel(organizationId, { id: ctx.user.id, name: personName(ctx.user) }, channelId, patch);
        return { id: ch.id, key: ch.key, name: ch.name };
      }),
    archiveChannel: protectedProcedure.input(orgInput.extend({ channelId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      await (await import("./team")).archiveChannel(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channelId);
      return { ok: true };
    }),
    addMembers: protectedProcedure.input(orgInput.extend({ channelId: z.number().int(), userIds: z.array(z.number().int()).max(200) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).addMembers(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channelId, input.userIds);
    }),
    leaveChannel: protectedProcedure.input(orgInput.extend({ channelId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).leaveChannel(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channelId);
    }),
    joinChannel: protectedProcedure.input(orgInput.extend({ channelId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).joinChannel(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channelId);
    }),
    setNotify: protectedProcedure.input(orgInput.extend({ channelId: z.number().int(), notify: z.enum(["all", "mentions", "none"]), muted: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return (await import("./team")).setNotify(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.channelId, input.notify, input.muted);
    }),
    search: protectedProcedure
      .input(orgInput.extend({ q: z.string().max(200), from: z.number().int().nullable().optional(), in: z.string().max(40).nullable().optional(), files: z.boolean().optional(), days: z.number().int().nullable().optional() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "chat");
        const { screen } = await clientNamesFor(ctx, input.organizationId);
        return (await import("./team")).search(input.organizationId, ctx.user.id, input.q, { from: input.from, in: input.in, files: input.files, days: input.days }, screen);
      }),
    view: protectedProcedure.input(orgInput.extend({ kind: z.enum(["unreads", "mentions", "saved"]) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      const t = await import("./team");
      if (input.kind === "unreads") return { kind: "unreads" as const, groups: await t.unreads(input.organizationId, ctx.user.id, screen) };
      if (input.kind === "mentions") return { kind: "mentions" as const, messages: await t.mentions(input.organizationId, ctx.user.id, screen) };
      return { kind: "saved" as const, messages: await t.saved(input.organizationId, ctx.user.id, screen) };
    }),
    // Slack import: the zip goes through /api/upload/slack, which returns a plan; this runs it.
    slackPlan: protectedProcedure.input(orgInput.extend({ token: z.string().max(80) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return (await import("./teamImport")).plan(input.organizationId, input.token);
    }),
    slackImport: protectedProcedure
      .input(
        orgInput.extend({
          token: z.string().max(80),
          channels: z.array(z.object({ id: z.string().max(40), take: z.boolean(), name: z.string().max(80) })).max(500),
          people: z.array(z.object({ id: z.string().max(40), userId: z.number().int().nullable() })).max(2000),
          dms: z.array(z.object({ id: z.string().max(40), take: z.boolean() })).max(5000).default([]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        return (await import("./teamImport")).run(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.token, input.channels, input.people, input.dms);
      }),
  }),

  // Goals: each workspace's own, set by the owner and Simone together
  goals: router({
    overview: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./work/goals")).overview(input.organizationId);
    }),
    updates: protectedProcedure.input(orgInput.extend({ goalId: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./work/goals")).goalUpdates(input.organizationId, input.goalId);
    }),
    save: protectedProcedure
      .input(
        orgInput.extend({
          goal: z.object({
            id: z.number().int().optional(),
            title: z.string().max(200),
            description: z.string().max(4000).default(""),
            level: z.enum(["company", "year", "quarter", "cycle"]),
            parentId: z.number().int().nullable(),
            folderId: z.number().int().nullable(),
            ownerType: z.enum(["user", "employee"]).nullable(),
            ownerId: z.number().int().nullable(),
            startDate: ymdZ,
            dueDate: ymdZ,
            period: z.string().max(40),
            color: z.string().max(9),
            status: z.enum(["on", "risk", "off", "done"]).nullable(),
            manualProgress: z.number().min(0).max(100).nullable(),
            targets: z
              .array(z.object({ id: z.number().int().optional(), kind: z.enum(["number", "currency", "boolean", "tasks", "measure"]), name: z.string().max(120), startValue: z.number(), currentValue: z.number(), targetValue: z.number(), done: z.boolean(), listId: z.number().int().nullable(), measureId: z.number().int().nullable() }))
              .max(20)
              .optional(),
          }),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return (await import("./work/goals")).saveGoal(input.organizationId, input.goal, personName(ctx.user));
      }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./work/goals")).removeGoal(input.organizationId, input.id);
      return { ok: true };
    }),
    approve: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return (await import("./work/goals")).approveGoal(input.organizationId, input.id, personName(ctx.user));
    }),
    dismiss: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./work/goals")).dismissGoal(input.organizationId, input.id);
      return { ok: true };
    }),
    addUpdate: protectedProcedure.input(orgInput.extend({ goalId: z.number().int(), status: z.enum(["on", "risk", "off", "done"]).nullable(), body: z.string().max(4000), fileIds: z.array(z.number().int()).max(10).default([]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const g = await import("./work/goals");
      const u = g.addUpdate(input.organizationId, input.goalId, { authorType: "user", authorId: ctx.user.id, authorName: personName(ctx.user), status: input.status, body: input.body });
      g.attach(input.organizationId, "update", u.id, input.fileIds, personName(ctx.user));
      return u;
    }),
    setTarget: protectedProcedure.input(orgInput.extend({ targetId: z.number().int(), value: z.number().nullable(), done: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./work/goals")).setTargetValue(input.organizationId, input.targetId, input.value, input.done);
    }),
    saveFolder: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(80), color: z.string().max(9), parentId: z.number().int().nullable().default(null) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./work/goals")).saveFolder(input.organizationId, input);
    }),
    removeFolder: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./work/goals")).removeFolder(input.organizationId, input.id);
      return { ok: true };
    }),
    saveScorecard: protectedProcedure
      .input(orgInput.extend({ rows: z.array(z.object({ id: z.number().int().optional(), name: z.string().max(120), ownerType: z.enum(["user", "employee"]).nullable(), ownerId: z.number().int().nullable(), weeklyGoal: z.number().nullable(), unit: z.enum(["number", "currency", "percent", "hours"]), direction: z.enum(["up", "down"]), kind: z.enum(["leading", "result"]), source: z.string().max(60), goalId: z.number().int().nullable() })).max(40) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        (await import("./work/goals")).saveScorecard(input.organizationId, input.rows);
        return { ok: true };
      }),
    setValue: protectedProcedure.input(orgInput.extend({ measureId: z.number().int(), weekStart: ymdZ, value: z.number().nullable() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await (await import("./work/goals")).setMeasureValue(input.organizationId, input.measureId, input.weekStart, input.value, personName(ctx.user));
      return { ok: true };
    }),
    saveLayout: protectedProcedure
      .input(orgInput.extend({ cards: z.array(z.object({ id: z.string().max(20), type: z.enum(["revenue", "measure", "goals", "scorecard", "chart", "read", "donut", "bars", "funnel"]), span: z.union([z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12)]), goalId: z.number().int().nullable().optional(), measureIds: z.array(z.number().int()).max(8).optional(), title: z.string().max(80).optional() })).max(30) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        (await import("./work/goals")).saveLayout(input.organizationId, input.cards);
        return { ok: true };
      }),
    attach: protectedProcedure.input(orgInput.extend({ itemType: z.enum(["goal", "task"]), itemId: z.number().int(), fileIds: z.array(z.number().int()).min(1).max(10) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const ok = input.itemType === "goal" ? db.work.goals.get(input.organizationId, input.itemId) : db.work.tasks.get(input.organizationId, input.itemId);
      if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "That isn't in this workspace." });
      return { added: (await import("./work/goals")).attach(input.organizationId, input.itemType, input.itemId, input.fileIds, personName(ctx.user)) };
    }),
    detach: protectedProcedure.input(orgInput.extend({ linkId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./work/goals")).detach(input.organizationId, input.linkId);
      return { ok: true };
    }),
    refreshRead: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await (await import("./work/simone")).weeklyRead(input.organizationId);
      return { ok: true };
    }),
    draftYear: protectedProcedure.input(orgInput.extend({ year: z.number().int().min(2024).max(2100) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return { drafted: (await (await import("./work/simone")).draftYear(input.organizationId, input.year)).length };
    }),
    makeTask: protectedProcedure.input(orgInput.extend({ text: z.string().min(1).max(300), goalId: z.number().int().nullable() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const pjm = await import("./work/projects");
      const list = pjm.listNamed(input.organizationId, "Goal follow-ups") ?? pjm.saveList(input.organizationId, { name: "Goal follow-ups", folderId: null });
      const t = await pjm.createTask(input.organizationId, { listId: list.id, name: input.text, goalId: input.goalId }, { type: "user", id: ctx.user.id, name: personName(ctx.user) });
      return { id: t.id, listId: list.id };
    }),
    addTopic: protectedProcedure.input(orgInput.extend({ text: z.string().min(1).max(300) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return { count: (await import("./work/simone")).addTopic(input.organizationId, input.text, personName(ctx.user)) };
    }),
  }),

  // Projects: folders, lists and tasks, in place of ClickUp
  pj: router({
    /** Who I am in Projects here: a member or a guest, and my running timer. */
    me: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const t = await import("./work/pjTime");
      return { guest: v.kind === "guest", role: v.kind === "member" ? v.role : "guest", userId: ctx.user.id, name: personName(ctx.user), running: t.runningFor(input.organizationId, { type: "user", id: ctx.user.id, name: personName(ctx.user) }) };
    }),
    tree: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/projects")).tree(input.organizationId, v, { type: "user", id: ctx.user.id, name: personName(ctx.user) });
    }),
    view: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable(), folderId: z.number().int().nullable().optional(), portfolioId: z.number().int().nullable().optional(), scope: z.enum(["list", "everything", "mine", "folder", "portfolio"]), closed: z.boolean().default(false) })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/projects")).view(input.organizationId, v, { listId: input.listId, folderId: input.folderId ?? null, portfolioId: input.portfolioId ?? null, scope: input.scope, me: { type: "user", id: ctx.user.id, name: personName(ctx.user) }, closed: input.closed });
    }),
    // Quick: one custom field, onto a list or its whole folder
    addField: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional(), scope: z.enum(["list", "folder"]), name: z.string().max(80), type: fieldZ.shape.type, options: z.array(z.string().max(60)).max(30).optional(), setup: z.string().max(200).optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      if (input.listId) acc.mustLevel(input.organizationId, v, input.listId, "full");
      else await pjMember(ctx, input.organizationId, "member");
      const { organizationId, ...rest } = input;
      return (await import("./work/projects")).addField(organizationId, rest);
    }),
    // A file preview in the app instead of a download
    preview: protectedProcedure.input(orgInput.extend({ fileId: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPreview")).preview(input.organizationId, v, input.fileId);
    }),
    // Saved views, the folder Overview and the Docs page
    views: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjViews")).views(input.organizationId, v, input);
    }),
    setBuiltinView: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional(), kind: viewKindZ, settings: viewSettingsZ })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjViews")).setBuiltin(input.organizationId, v, input, input.kind, input.settings);
      return { ok: true };
    }),
    saveView: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional(), name: z.string().max(60), kind: viewKindZ, settings: viewSettingsZ, private: z.boolean().default(false), pinned: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      return (await import("./work/pjViews")).saveView(organizationId, v, rest, personName(ctx.user));
    }),
    removeView: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjViews")).removeView(input.organizationId, v, input.id);
      return { ok: true };
    }),
    removeBuiltinView: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable().optional(), folderId: z.number().int().nullable().optional(), kind: viewKindZ })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjViews")).removeBuiltin(input.organizationId, v, input, input.kind);
      return { ok: true };
    }),
    // Customize view: Protect, Set as default, Pin, Private, Autosave for me, Favorite, Export
    setViewFlags: protectedProcedure.input(viewTargetZ.extend({ kind: viewKindZ, savedId: z.number().int().nullable().optional(), protected: z.boolean().optional(), isDefault: z.boolean().optional(), pinned: z.boolean().optional(), private: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, listId, folderId, ...rest } = input;
      (await import("./work/pjViews")).setViewFlags(organizationId, v, { listId, folderId }, rest);
      return { ok: true };
    }),
    setAutosave: protectedProcedure.input(viewTargetZ.extend({ kind: viewKindZ, savedId: z.number().int().nullable().optional(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjViews")).setAutosave(input.organizationId, v, input, input.kind, input.savedId, input.on);
    }),
    starView: protectedProcedure.input(viewTargetZ.extend({ kind: viewKindZ, savedId: z.number().int().nullable().optional(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjViews")).starView(input.organizationId, v, input, input.kind, input.savedId, input.on);
    }),
    favorites: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjViews")).favorites(input.organizationId, v);
    }),
    exportView: protectedProcedure.input(orgInput.extend({ name: z.string().max(120), format: z.enum(["csv", "xlsx"]), headers: z.array(z.string().max(120)).max(60), rows: z.array(z.array(z.string().max(2000)).max(60)).max(5000) })).mutation(async ({ ctx, input }) => {
      await pjViewer(ctx, input.organizationId);
      const ex = await import("./work/pjExport");
      if (input.format === "csv") return { base64: Buffer.from("\ufeff" + ex.csvOf(input.headers, input.rows), "utf8").toString("base64"), mime: "text/csv", ext: "csv" };
      return { base64: await ex.xlsxOf(input.name, input.headers, input.rows), mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
    }),
    // Customize sidebar
    nav: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjNav")).nav(input.organizationId, v);
    }),
    setNav: protectedProcedure.input(orgInput.extend({ shown: z.array(z.string().max(20)).max(20) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjNav")).setNav(input.organizationId, v, input.shown);
    }),
    // Portfolios and status updates
    portfolios: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).list(input.organizationId, v);
    }),
    portfolio: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).get(input.organizationId, v, input.id);
    }),
    savePortfolio: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(120), description: z.string().max(2000).optional(), color: z.string().max(9).optional(), owner: assigneeZ.nullable().optional(), startDate: ymdZ.nullable().optional(), dueDate: ymdZ.nullable().optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      return (await import("./work/pjPortfolios")).save(organizationId, v, rest, personName(ctx.user));
    }),
    archivePortfolio: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjPortfolios")).archive(input.organizationId, v, input.id, input.on);
      return { ok: true };
    }),
    removePortfolio: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjPortfolios")).remove(input.organizationId, v, input.id);
      return { ok: true };
    }),
    addWork: protectedProcedure.input(orgInput.extend({ portfolioId: z.number().int(), kind: z.enum(["list", "portfolio"]), itemId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).addWork(input.organizationId, v, input.portfolioId, input.kind, input.itemId);
    }),
    addFolderToPortfolio: protectedProcedure.input(orgInput.extend({ portfolioId: z.number().int(), folderId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).addFolder(input.organizationId, v, input.portfolioId, input.folderId);
    }),
    removeWork: protectedProcedure.input(orgInput.extend({ portfolioId: z.number().int(), rowId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).removeWork(input.organizationId, v, input.portfolioId, input.rowId);
    }),
    statusUpdates: protectedProcedure.input(orgInput.extend({ kind: z.enum(["list", "portfolio"]), itemId: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const pf = await import("./work/pjPortfolios");
      if (input.kind === "list") (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.itemId, "view");
      else (await import("./work/pjAccess")).mustMember(v);
      return { updates: pf.updates(input.organizationId, input.kind, input.itemId), latest: pf.latestStatus(input.organizationId, input.kind, input.itemId) };
    }),
    postStatus: protectedProcedure
      .input(orgInput.extend({ kind: z.enum(["list", "portfolio"]), itemId: z.number().int(), status: z.enum(["on", "risk", "off", "hold"]), summary: z.string().max(4000), accomplishments: z.string().max(4000).optional(), blockers: z.string().max(4000).optional(), next: z.string().max(4000).optional(), highlights: z.array(z.object({ itemId: z.number().int(), name: z.string().max(200), status: z.enum(["on", "risk", "off", "hold"]) })).max(30).optional() }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const { organizationId, kind, itemId, ...rest } = input;
        return (await import("./work/pjPortfolios")).postStatus(organizationId, v, kind, itemId, rest, pjActor(ctx));
      }),
    draftStatus: protectedProcedure.input(orgInput.extend({ kind: z.enum(["list", "portfolio"]), itemId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjPortfolios")).draftStatus(input.organizationId, v, input.kind, input.itemId);
    }),
    // Archive
    archived: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjArchive")).archived(input.organizationId, v);
    }),
    archiveList: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const a = await import("./work/pjArchive");
      return input.on ? a.archiveList(input.organizationId, v, input.id, personName(ctx.user)) : a.restoreList(input.organizationId, v, input.id);
    }),
    archiveFolder: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const a = await import("./work/pjArchive");
      return input.on ? a.archiveFolder(input.organizationId, v, input.id, personName(ctx.user)) : a.restoreFolder(input.organizationId, v, input.id);
    }),
    // Home, what needs attention, and changes to many tasks at once
    home: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const h = await (await import("./work/pjHome")).home(input.organizationId, v);
      // LeadDash EHR tasks on My Day (ehrDay.ts): the cards of the person who works them, and a question waiting on this person.
      const ehr = v.kind === "member" ? await (await import("./work/ehrDay")).forHome(input.organizationId, ctx.user.id, (await clientNamesFor(ctx, input.organizationId)).mode) : { cards: [], toAnswer: null, team: null, tz: "" };
      return { ...h, ehr };
    }),
    /** The rest of Home: what the person completed, what they gave to others, their private note, and how much the AI team has waiting. */
    homeMore: protectedProcedure.input(orgInput.extend({ range: z.enum(["today", "week", "month"]).default("week") })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjHomeMore")).extras(input.organizationId, v, input.range);
    }),
    saveNote: protectedProcedure.input(orgInput.extend({ text: z.string().max(5000) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjHomeMore")).saveNote(input.organizationId, v, input.text);
    }),
    /** AI Team: what waits on a person, what each employee is on, and what they finished. */
    aiTeam: protectedProcedure.input(orgInput.extend({ range: z.enum(["today", "week", "month"]).default("today") })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const role = v.kind === "member" ? v.role : "guest";
      return (await import("./work/pjHomeMore")).aiTeam(input.organizationId, v, input.range, (who) => role === "owner" || (who === "team" && role !== "reviewer" && role !== "chat" && role !== "guest"));
    }),
    /** The task menu: a copy, a follow-up, two tasks made one, and the lists a task can move to. */
    duplicate: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.id, "edit");
      return (await import("./work/pjHomeMore")).duplicateTask(input.organizationId, input.id, pjActor(ctx));
    }),
    followUp: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.id, "edit");
      return (await import("./work/pjHomeMore")).followUp(input.organizationId, input.id, pjActor(ctx));
    }),
    merge: protectedProcedure.input(orgInput.extend({ id: z.number().int(), otherId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustTaskLevel(input.organizationId, v, input.id, "edit");
      acc.mustTaskLevel(input.organizationId, v, input.otherId, "edit");
      return (await import("./work/pjHomeMore")).mergeTasks(input.organizationId, input.id, input.otherId, pjActor(ctx));
    }),
    movableLists: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjHomeMore")).movableLists(input.organizationId, v);
    }),
    /** LeadDash EHR tasks: a line set aside (Followed Up, Handled), the calendar question, its answer, and a reach-out marked done. */
    ehrLine: protectedProcedure.input(orgInput.extend({ card: z.enum(["charge", "resched", "file", "benefits", "paperwork", "fees", "denied", "unpaid"]), id: z.string().min(1).max(200), forGood: z.boolean().optional(), undo: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).setLineAside(input.organizationId, ctx.user.id, input.card, input.id, new Date(), input.forGood === true, input.undo === true);
    }),
    /** A LeadDash EHR task's notes and due time, and its comments. */
    ehrNotes: protectedProcedure.input(orgInput.extend({ card: z.string().max(20), notes: z.string().max(4000), due: z.string().max(5).optional() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).saveCardNotes(input.organizationId, ctx.user.id, input.card, { notes: input.notes, due: input.due });
    }),
    ehrComment: protectedProcedure.input(orgInput.extend({ card: z.string().max(20), text: z.string().min(1).max(2000) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).addCardComment(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.card, input.text);
    }),
    ehrUncomment: protectedProcedure.input(orgInput.extend({ card: z.string().max(20), id: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).removeCardComment(input.organizationId, ctx.user.id, input.card, input.id);
    }),
    /** Check Now or Send Reminder on a line: done in LeadDash EHR as the person signed in here. */
    ehrDo: protectedProcedure.input(orgInput.extend({ card: z.enum(["benefits", "paperwork"]), id: z.string().min(1).max(200) })).mutation(async ({ ctx, input }) => {
      const m = await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).doLine(input.organizationId, { id: ctx.user.id, email: ctx.user.email ?? "", name: personName(ctx.user) }, RANK[m.role] >= RANK.admin, input.card, input.id);
    }),
    /** Start on a task, and the first opening of a LeadDash EHR card: the time each was started. */
    start: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/projects")).startTask(input.organizationId, input.id);
    }),
    ehrStart: protectedProcedure.input(orgInput.extend({ card: z.enum(["charge", "resched", "file", "benefits", "paperwork", "fees", "denied", "calendar", "unpaid"]) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).startCard(input.organizationId, ctx.user.id, input.card);
    }),
    /** Mark Complete on a LeadDash EHR card for today, or Reopen. */
    ehrCard: protectedProcedure.input(orgInput.extend({ card: z.enum(["charge", "resched", "file", "benefits", "paperwork", "fees", "denied", "unpaid"]), done: z.boolean() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).setCardDone(input.organizationId, ctx.user.id, input.card, input.done);
    }),
    ehrAsk: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).askAboutGaps(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) });
    }),
    ehrAnswer: protectedProcedure.input(orgInput.extend({ answer: z.enum(["move", "leave"]) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).answerGaps(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.answer);
    }),
    ehrReach: protectedProcedure.input(orgInput.extend({ id: z.string().min(1).max(200) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/ehrDay")).reachDone(input.organizationId, ctx.user.id, input.id);
    }),
    /** Team Responsibilities, Dashboard tab: today and a span of days for every workspace this person runs. Counts only. */
    teamDash: protectedProcedure.input(z.object({ range: z.enum(["today", "week", "month", "90"]), organizationId: z.number().int().optional() })).query(async ({ ctx, input }) => (await import("./work/pjRespDash")).dashboard(ctx.user.id, input.range, new Date(), input.organizationId)),
    /** The Dashboard on Team Responsibilities: what is waiting under each LeadDash EHR task today. Owners and admins. */
    ehrItems: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await pjMember(ctx, input.organizationId);
      if (m.role !== "owner" && m.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner or admin can see this." });
      return (await import("./work/ehrDay")).itemsFor(input.organizationId, (await clientNamesFor(ctx, input.organizationId)).mode);
    }),
    /** LeadDash EHR tasks, set up on Team Responsibilities: who works them, whose calendar is checked, and each card's time. Owners and admins. */
    ehrSetup: protectedProcedure.input(z.object({ organizationId: z.number().int().optional() }).optional()).query(async ({ ctx, input }) => (await import("./work/ehrDay")).setupFor(ctx.user.id, input?.organizationId)),
    saveEhrSetup: protectedProcedure
      .input(orgInput.extend({ userId: z.number().int().nullable(), watchUserId: z.number().int().nullable(), times: z.record(z.string(), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)), off: z.array(z.string().max(20)).max(12).optional(), tell: z.enum(["none", "missed"]).optional() }))
      .mutation(async ({ ctx, input }) => {
        const m = await pjMember(ctx, input.organizationId);
        if (m.role !== "owner" && m.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner or admin can change this." });
        return (await import("./work/ehrDay")).saveSettings(input.organizationId, input, { id: ctx.user.id, name: ctx.user.name || "" });
      }),
    /** Find time: a time to show for one task, before anything is saved. */
    findTime: protectedProcedure
      .input(orgInput.extend({ taskId: z.number().int(), minutes: z.number().int().min(15).max(480), when: z.enum(["first", "tomorrow", "next_week"]), after: z.date().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await pjTaskVisible(ctx, input.organizationId, input.taskId);
        return (await import("./work/taskTimes")).suggest(input.organizationId, ctx.user.id, input);
      }),
    saveTime: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), start: z.date(), minutes: z.number().int().min(15).max(480) })).mutation(async ({ ctx, input }) => {
      await pjTaskVisible(ctx, input.organizationId, input.taskId);
      const tt = await import("./work/taskTimes");
      tt.saveTime(input.organizationId, ctx.user.id, input);
      return { ok: true };
    }),
    clearTime: protectedProcedure.input(orgInput.extend({ taskId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjTaskVisible(ctx, input.organizationId, input.taskId);
      return (await import("./work/taskTimes")).clearTime(input.organizationId, ctx.user.id, input.taskId);
    }),
    findTimeSettings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/taskTimes")).settingsFor(input.organizationId, ctx.user.id);
    }),
    saveFindTimeSettings: protectedProcedure
      .input(orgInput.extend({ mode: z.enum(["ask", "auto"]), minutes: z.number().int(), from: z.string().regex(/^\d{2}:\d{2}$/), to: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(0).max(6)).max(7) }))
      .mutation(async ({ ctx, input }) => {
        await pjMember(ctx, input.organizationId);
        const { organizationId, ...rest } = input;
        return (await import("./work/taskTimes")).saveSettings(organizationId, ctx.user.id, rest);
      }),
    fixAttention: protectedProcedure.input(orgInput.extend({ ids: z.array(z.number().int()).max(200).nullable().default(null) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjHome")).fixAttention(input.organizationId, v, input.ids, pjActor(ctx));
    }),
    bulk: protectedProcedure
      .input(
        orgInput.extend({
          ids: z.array(z.number().int()).min(1).max(200),
          change: z.discriminatedUnion("action", [
            z.object({ action: z.literal("remove") }),
            z.object({
              action: z.literal("update"),
              patch: z.object({
                status: z.string().max(40).optional(),
                priority: z.enum(["urgent", "high", "normal", "low"]).nullable().optional(),
                dueDate: ymdZ.nullable().optional(),
                startDate: ymdZ.nullable().optional(),
                assign: z.array(assigneeZ).max(20).optional(),
                unassign: z.array(assigneeZ).max(20).optional(),
                listId: z.number().int().optional(),
                tags: z.array(z.string().max(40)).max(20).optional(),
              }),
            }),
          ]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        return (await import("./work/pjHome")).bulk(input.organizationId, v, input.ids, input.change, pjActor(ctx));
      }),
    reorder: protectedProcedure.input(orgInput.extend({ ids: z.array(z.number().int()).min(1).max(500) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjHome")).reorder(input.organizationId, v, input.ids);
    }),
    overview: protectedProcedure.input(orgInput.extend({ folderId: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjSpaces")).mustFolder(input.organizationId, v, input.folderId);
      return (await import("./work/pjViews")).overview(input.organizationId, v, input.folderId);
    }),
    allDocs: protectedProcedure.input(orgInput.extend({ q: z.string().max(120).default("") })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjViews")).allDocs(input.organizationId, v, input.q);
    }),
    placeDoc: protectedProcedure.input(orgInput.extend({ kind: z.enum(["doc", "board"]), id: z.number().int(), folderId: z.number().int().nullable().optional(), listId: z.number().int().nullable().optional(), tags: z.array(z.string().max(30)).max(10).optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      (await import("./work/pjViews")).placeDoc(organizationId, v, rest);
      return { ok: true };
    }),
    task: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/projects")).detail(input.organizationId, v, input.id);
    }),
    saveFolder: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(80), color: z.string().max(9), spaceId: z.number().int().nullable().optional() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const sp = await import("./work/pjSpaces");
      const v = await pjViewer(ctx, input.organizationId);
      if (input.id) sp.mustFolder(input.organizationId, v, input.id);
      if (input.spaceId && !sp.visibleSpaces(input.organizationId, v).some((x) => x.id === input.spaceId)) throw new TRPCError({ code: "NOT_FOUND", message: "That Space isn't in this workspace." });
      return (await import("./work/projects")).saveFolder(input.organizationId, input);
    }),
    // The Activity, Chat and Embed views, and Search Everything
    activity: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).activity(input.organizationId, v, input.listId);
    }),
    chat: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).chat(input.organizationId, v, input.listId);
    }),
    postChat: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable(), body: z.string().max(4000) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).postChat(input.organizationId, v, input.listId, input.body);
    }),
    removeChat: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).removeChat(input.organizationId, v, input.id);
    }),
    embed: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).embed(input.organizationId, v, input.listId);
    }),
    setEmbed: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable(), url: z.string().max(1000) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).setEmbed(input.organizationId, v, input.listId, input.url);
    }),
    unscheduled: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).unscheduled(input.organizationId, v);
    }),
    search: protectedProcedure.input(orgInput.extend({ q: z.string().max(120) })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjExtra")).search(input.organizationId, v, input.q);
    }),
    // Spaces: groups of folders. Owners and admins make them and choose who is on a private one.
    spaces: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      return (await import("./work/pjSpaces")).manage(input.organizationId);
    }),
    saveSpace: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(80), color: z.string().max(9), private: z.boolean(), userIds: z.array(z.number().int()).max(500) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      const { organizationId, ...rest } = input;
      return (await import("./work/pjSpaces")).save(organizationId, rest, personName(ctx.user));
    }),
    removeSpace: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      (await import("./work/pjSpaces")).remove(input.organizationId, input.id);
      return { ok: true };
    }),
    moveFolder: protectedProcedure.input(orgInput.extend({ folderId: z.number().int(), spaceId: z.number().int().nullable() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      return (await import("./work/pjSpaces")).moveFolder(input.organizationId, input.folderId, input.spaceId);
    }),
    removeFolder: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      (await import("./work/projects")).removeFolder(input.organizationId, input.id);
      return { ok: true };
    }),
    saveList: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(120), folderId: z.number().int().nullable(), description: z.string().max(2000).optional(), statuses: z.array(statusZ).max(20).optional(), fields: z.array(fieldZ).max(40).optional() }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const acc = await import("./work/pjAccess");
        if (input.id) acc.mustLevel(input.organizationId, v, input.id, "full");
        else await pjMember(ctx, input.organizationId, "member");
        return (await import("./work/projects")).saveList(input.organizationId, input);
      }),
    /** A status renamed, recolored, added after or removed from a list's group header. */
    editStatus: protectedProcedure
      .input(orgInput.extend({ listId: z.number().int(), name: z.string().max(40), rename: statusZ.optional(), addAfter: statusZ.optional(), remove: z.object({ moveTo: z.string().max(40) }).optional() }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "full");
        const { organizationId, listId, ...rest } = input;
        return (await import("./work/projects")).editStatus(organizationId, listId, rest);
      }),
    removeList: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      (await import("./work/projects")).removeList(input.organizationId, input.id);
      return { ok: true };
    }),
    create: protectedProcedure
      .input(orgInput.extend({ listId: z.number().int(), parentId: z.number().int().nullable().default(null), name: z.string().min(1).max(300), status: z.string().max(40).optional(), dueDate: ymdZ.nullable().optional(), startDate: ymdZ.nullable().optional(), assignees: z.array(assigneeZ).max(20).optional(), goalId: z.number().int().nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "edit");
        const { organizationId, ...rest } = input;
        return (await import("./work/projects")).createTask(organizationId, rest, pjActor(ctx));
      }),
    update: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int(),
          patch: z.object({
            name: z.string().max(300).optional(),
            description: z.string().max(20_000).optional(),
            status: z.string().max(40).optional(),
            priority: z.enum(["urgent", "high", "normal", "low"]).nullable().optional(),
            startDate: ymdZ.nullable().optional(),
            dueDate: ymdZ.nullable().optional(),
            timeEstimate: z.number().int().min(0).max(100_000).nullable().optional(),
            tags: z.array(z.string().max(40)).max(20).optional(),
            assignees: z.array(assigneeZ).max(20).optional(),
            watchers: z.array(assigneeZ).max(30).optional(),
            fields: z.record(z.string(), z.unknown()).optional(),
            checklist: z.array(z.object({ text: z.string().max(300), done: z.boolean() })).max(100).optional(),
            goalId: z.number().int().nullable().optional(),
            listId: z.number().int().optional(),
            sort: z.number().optional(),
            repeat: repeatZ.nullable().optional(),
            parentId: z.number().int().nullable().optional(),
          }),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const acc = await import("./work/pjAccess");
        // Ticking a checklist line is something a commenter can do; everything else takes edit.
        const onlyChecks = Object.keys(input.patch).every((k) => k === "checklist" || k === "watchers");
        acc.mustTaskLevel(input.organizationId, v, input.id, onlyChecks ? "comment" : "edit");
        if (input.patch.listId) acc.mustLevel(input.organizationId, v, input.patch.listId, "edit");
        if (input.patch.parentId) acc.mustTaskLevel(input.organizationId, v, input.patch.parentId, "edit");
        return (await import("./work/projects")).updateTask(input.organizationId, input.id, input.patch, pjActor(ctx));
      }),
    shiftDates: protectedProcedure.input(orgInput.extend({ id: z.number().int(), startDate: ymdZ.nullable(), dueDate: ymdZ.nullable() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.id, "edit");
      (await import("./work/projects")).shiftDates(input.organizationId, input.id, input.startDate, input.dueDate, pjActor(ctx));
      return { ok: true };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.id, "edit");
      (await import("./work/projects")).removeTask(input.organizationId, input.id);
      return { ok: true };
    }),
    comment: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), body: z.string().max(10_000), fileIds: z.array(z.number().int()).max(10).default([]) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "comment");
      return (await import("./work/projects")).comment(input.organizationId, input.taskId, input.body, pjActor(ctx), input.fileIds);
    }),
    /** Team Responsibilities: every person's daily responsibilities across the workspaces this person runs. */
    /** Team Responsibilities for one workspace: each business keeps its own (2026-12-21). Without a workspace, every one the person runs. */
    team: protectedProcedure.input(z.object({ organizationId: z.number().int().optional() }).optional()).query(async ({ ctx, input }) => (await import("./work/pjResp")).overview(ctx.user.id, input?.organizationId)),
    saveTeam: protectedProcedure
      .input(
        z.object({
          rows: z
            .array(
              z.object({
                orgId: z.number().int(),
                taskId: z.number().int().nullable(),
                remove: z.boolean().optional(),
                name: z.string().max(300),
                userId: z.number().int(),
                goalType: z.enum(["check", "count", "link", "file", "text", "activity"]),
                count: z.number().int().min(1).max(1000),
                source: z.object({ listId: z.number().int(), value: z.enum(["Comment", "Post", "Reply"]) }).nullable().optional(),
                days: z.array(z.number().int().min(0).max(6)).max(7),
                dueBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
                remindAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
                tell: z.enum(["none", "missed", "done", "both"]),
              })
            )
            .max(200),
        })
      )
      .mutation(async ({ ctx, input }) => (await import("./work/pjResp")).saveRows(ctx.user.id, input.rows, pjActor(ctx))),
    /** Facebook Activity: the starter template, its page, logging an entry, and its screenshots. */
    fbInstall: protectedProcedure
      .input(orgInput.extend({ userId: z.number().int(), comments: z.number().int().min(0).max(200), posts: z.number().int().min(0).max(50), remindAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), dueBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), tell: z.enum(["none", "missed", "done", "both"]) }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const { organizationId, ...rest } = input;
        return (await import("./work/pjActivity")).installFacebook(organizationId, v, pjActor(ctx), rest);
      }),
    fbPage: protectedProcedure.input(orgInput.extend({ listId: z.number().int(), range: z.enum(["week", "month", "90"]).default("month") })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjActivity")).activityPage(input.organizationId, v, input.listId, input.range);
    }),
    fbLists: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjActivity")).activityLists(input.organizationId).map((l) => ({ listId: l.listId, name: l.name }));
    }),
    fbLog: protectedProcedure
      .input(orgInput.extend({ listId: z.number().int(), group: z.string().max(120), type: z.enum(["Comment", "Post", "Reply"]), origBy: z.string().max(120).optional(), orig: z.string().max(4000).optional(), link: z.string().max(1000), said: z.string().max(4000), shots: z.array(z.object({ id: z.number().int(), name: z.string().max(300), url: z.string().max(2000), kind: z.string().max(40), note: z.string().max(200).optional() })).max(12).default([]) }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const { organizationId, listId, ...rest } = input;
        return (await import("./work/pjActivity")).logEntry(organizationId, v, pjActor(ctx), listId, rest);
      }),
    fbShots: protectedProcedure
      .input(orgInput.extend({ taskId: z.number().int(), shots: z.array(z.object({ id: z.number().int(), name: z.string().max(300), url: z.string().max(2000), kind: z.string().max(40), note: z.string().max(200).optional() })).max(12) }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        return (await import("./work/pjActivity")).setShots(input.organizationId, v, pjActor(ctx), input.taskId, input.shots);
      }),
    /** Team Responsibilities, History tab: one person, one month, every responsibility by day. Owners and admins only. */
    teamHistory: protectedProcedure.input(orgInput.extend({ personId: z.number().int().nullable().optional(), month: z.string().regex(/^\d{4}-\d{2}$/).nullable().optional() })).query(async ({ ctx, input }) => (await import("./work/pjRespHistory")).history(ctx.user.id, input.organizationId, { personId: input.personId, month: input.month })),
    /** A responsibility's own page: every day it was due, its log and its settings. */
    teamResp: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), month: z.string().regex(/^(\d{4}-\d{2}|all)$/).nullable().optional() })).query(async ({ ctx, input }) => (await import("./work/pjRespHistory")).responsibility(ctx.user.id, input.organizationId, input.taskId, input.month)),
    /** A day opened in place: its notes and comments. */
    teamDay: protectedProcedure.input(orgInput.extend({ taskId: z.number().int() })).query(async ({ ctx, input }) => (await import("./work/pjRespHistory")).day(ctx.user.id, input.organizationId, input.taskId)),
    /** One more toward today's count, with a few words on what it was. */
    teamLog: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), text: z.string().max(500) })).mutation(async ({ ctx, input }) => (await import("./work/pjRespHistory")).logCount(ctx.user.id, input.organizationId, input.taskId, input.text, pjActor(ctx))),
    feedback: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), body: z.string().max(4000) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDaily")).sendFeedback(input.organizationId, v, input.taskId, input.body, pjActor(ctx));
    }),
    attach: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), fileIds: z.array(z.number().int()).min(1).max(10) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "edit");
      for (const f of db.getChatFiles(input.organizationId, input.fileIds)) db.work.files.insert({ organizationId: input.organizationId, itemType: "task", itemId: input.taskId, fileId: f.id, addedBy: personName(ctx.user) });
      return { ok: true };
    }),
    detach: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), linkId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "edit");
      const l = db.work.files.get(input.organizationId, input.linkId);
      if (l && l.itemType === "task" && l.itemId === input.taskId) db.work.files.remove(input.organizationId, l.id);
      return { ok: true };
    }),
    addLink: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), otherId: z.number().int(), kind: z.enum(["waits", "blocks", "link"]) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustTaskLevel(input.organizationId, v, input.taskId, "edit");
      acc.mustTaskLevel(input.organizationId, v, input.otherId, "view");
      (await import("./work/projects")).addLink(input.organizationId, input.taskId, input.otherId, input.kind, pjActor(ctx));
      return { ok: true };
    }),
    removeLink: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), linkId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "edit");
      const l = db.work.links.get(input.organizationId, input.linkId);
      if (l && (l.taskId === input.taskId || l.otherId === input.taskId)) (await import("./work/projects")).removeLink(input.organizationId, input.linkId);
      return { ok: true };
    }),
    // Time
    startTimer: protectedProcedure.input(orgInput.extend({ taskId: z.number().int(), note: z.string().max(200).default("") })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "edit");
      return (await import("./work/pjTime")).startTimer(input.organizationId, input.taskId, { type: "user", id: ctx.user.id, name: personName(ctx.user) }, input.note);
    }),
    stopTimer: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjTime")).stopTimer(input.organizationId, { type: "user", id: ctx.user.id, name: personName(ctx.user) });
    }),
    addTime: protectedProcedure
      .input(orgInput.extend({ taskId: z.number().int(), who: z.object({ type: z.enum(["user", "employee"]), id: z.number().int(), name: z.string().max(120) }).optional(), day: ymdZ, minutes: z.number().int().min(1).max(1440), note: z.string().max(200).default(""), billable: z.boolean().default(true) }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, input.taskId, "edit");
        const me = { type: "user" as const, id: ctx.user.id, name: personName(ctx.user) };
        // Members can log time for anyone on the team; a guest only for themself.
        const who = v.kind === "guest" || !input.who ? me : input.who;
        return (await import("./work/pjTime")).addTime(input.organizationId, input.taskId, { who, day: input.day, minutes: input.minutes, note: input.note, billable: input.billable }, me);
      }),
    updateTime: protectedProcedure.input(orgInput.extend({ id: z.number().int(), minutes: z.number().int().min(1).max(1440).optional(), note: z.string().max(200).optional(), billable: z.boolean().optional(), day: ymdZ.optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const e = db.work.time.get(input.organizationId, input.id);
      if (!e) throw new TRPCError({ code: "NOT_FOUND", message: "That time isn't here anymore." });
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, e.taskId, "edit");
      const { organizationId, id, ...patch } = input;
      (await import("./work/pjTime")).updateTime(organizationId, id, patch);
      return { ok: true };
    }),
    removeTime: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const e = db.work.time.get(input.organizationId, input.id);
      if (!e) return { ok: true };
      (await import("./work/pjAccess")).mustTaskLevel(input.organizationId, v, e.taskId, "edit");
      (await import("./work/pjTime")).removeTime(input.organizationId, input.id);
      return { ok: true };
    }),
    timesheet: protectedProcedure.input(orgInput.extend({ weekStart: ymdZ.optional(), whoType: z.enum(["user", "employee"]).optional(), whoId: z.number().int().optional(), billable: z.enum(["any", "yes", "no"]).default("any") })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      return (await import("./work/pjTime")).timesheet(organizationId, v, rest);
    }),
    workload: protectedProcedure.input(orgInput.extend({ start: ymdZ.optional(), weeks: z.number().int().min(1).max(12).default(6), listId: z.number().int().nullable().default(null), portfolioId: z.number().int().nullable().optional() })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjTime")).workload(input.organizationId, v, input);
    }),
    setHours: protectedProcedure.input(orgInput.extend({ type: z.enum(["user", "employee"]), id: z.number().int(), hours: z.number().min(0).max(100).nullable() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, input.type === "user" && input.id === ctx.user.id ? "member" : "admin");
      (await import("./work/pjTime")).setHours(input.organizationId, input.type, input.id, input.hours);
      return { ok: true };
    }),
    // Templates
    templates: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/pjTemplates")).templates(input.organizationId);
    }),
    saveTemplate: protectedProcedure.input(orgInput.extend({ kind: z.enum(["task", "list", "doc"]), sourceId: z.number().int(), name: z.string().max(120), description: z.string().max(500).default("") })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const tp = await import("./work/pjTemplates");
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      const args = { name: input.name, description: input.description };
      if (input.kind === "task") {
        acc.mustTaskLevel(input.organizationId, v, input.sourceId, "view");
        return tp.saveTaskTemplate(input.organizationId, input.sourceId, args, personName(ctx.user));
      }
      if (input.kind === "list") {
        acc.mustLevel(input.organizationId, v, input.sourceId, "view");
        return tp.saveListTemplate(input.organizationId, input.sourceId, args, personName(ctx.user));
      }
      return tp.saveDocTemplate(input.organizationId, input.sourceId, args, personName(ctx.user));
    }),
    updateTemplate: protectedProcedure.input(orgInput.extend({ id: z.number().int(), name: z.string().max(120), description: z.string().max(500) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      (await import("./work/pjTemplates")).updateTemplate(input.organizationId, input.id, input);
      return { ok: true };
    }),
    removeTemplate: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      (await import("./work/pjTemplates")).removeTemplate(input.organizationId, input.id);
      return { ok: true };
    }),
    useTemplate: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), listId: z.number().int().optional(), folderId: z.number().int().nullable().default(null), name: z.string().max(200).default(""), startDate: ymdZ.nullable().default(null), keep: z.object({ assignees: z.boolean(), dates: z.boolean(), attachments: z.boolean(), comments: z.boolean() }).default({ assignees: true, dates: true, attachments: true, comments: false }) }))
      .mutation(async ({ ctx, input }) => {
        await pjMember(ctx, input.organizationId, "member");
        const tp = await import("./work/pjTemplates");
        const row = db.work.templates.get(input.organizationId, input.id);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That template isn't here anymore." });
        if (row.kind === "task") {
          if (!input.listId) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick the list for the task." });
          const v = await pjViewer(ctx, input.organizationId);
          (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "edit");
          const t = await tp.useTaskTemplate(input.organizationId, input.id, { listId: input.listId, name: input.name || undefined, startDate: input.startDate }, pjActor(ctx));
          return { kind: "task" as const, id: t.id, listId: t.listId };
        }
        if (row.kind === "list") {
          const l = await tp.useListTemplate(input.organizationId, input.id, { name: input.name, folderId: input.folderId, startDate: input.startDate, keep: input.keep }, pjActor(ctx));
          return { kind: "list" as const, id: l.id, listId: l.id };
        }
        const d = tp.useDocTemplate(input.organizationId, input.id, { title: input.name, folderId: input.folderId }, personName(ctx.user));
        return { kind: "doc" as const, id: d.id, listId: null };
      }),
    /** Starter lists for a practice: what the Templates screen offers, and making one. */
    starters: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      return (await import("./work/pjStarters")).starters();
    }),
    useStarter: protectedProcedure.input(orgInput.extend({ key: z.string().max(60), folderId: z.number().int().nullable().default(null) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const { todayYmd, zoneOf } = await import("./work/goals");
      const l = await (await import("./work/pjStarters")).useStarter(input.organizationId, input.key, { folderId: input.folderId, startDate: todayYmd(await zoneOf(input.organizationId)) }, pjActor(ctx));
      return { listId: l.id };
    }),
    // Docs
    doc: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const { level } = (await import("./work/pjDocShare")).mustDocLevel(input.organizationId, v, input.id, "view");
      return { ...(await import("./work/pjDocs")).doc(input.organizationId, input.id), level };
    }),
    saveDoc: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), folderId: z.number().int().nullable().optional(), listId: z.number().int().nullable().optional(), parentId: z.number().int().nullable().optional(), title: z.string().max(200), blocks: z.array(blockZ).max(600).optional(), html: z.string().max(400_000).optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const ds = await import("./work/pjDocShare");
      if (input.id) ds.mustDocLevel(input.organizationId, v, input.id, "edit");
      else if (input.parentId) ds.mustDocLevel(input.organizationId, v, input.parentId, "edit");
      else await pjMember(ctx, input.organizationId, "member");
      const { organizationId, ...rest } = input;
      return (await import("./work/pjDocs")).saveDoc(organizationId, rest as Parameters<typeof import("./work/pjDocs").saveDoc>[1], personName(ctx.user), ctx.user.id);
    }),
    removeDoc: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).mustOwnDoc(input.organizationId, v, input.id);
      (await import("./work/pjDocs")).removeDoc(input.organizationId, input.id);
      return { ok: true };
    }),
    docAsk: protectedProcedure.input(orgInput.extend({ id: z.number().int(), prompt: z.string().max(2000), selection: z.string().max(4000).optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).mustDocLevel(input.organizationId, v, input.id, "edit");
      return (await import("./work/pjDocs")).askForDoc(input.organizationId, input.id, input);
    }),
    toggleDocCheck: protectedProcedure.input(orgInput.extend({ id: z.number().int(), blockId: z.string().max(40), done: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).mustDocLevel(input.organizationId, v, input.id, "comment");
      (await import("./work/pjDocs")).toggleCheck(input.organizationId, input.id, input.blockId, input.done, personName(ctx.user));
      return { ok: true };
    }),
    // Sharing a doc: who sees it, private or workspace wide, a public link, archive, stars
    docShares: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDocShare")).docShares(input.organizationId, v, input.id);
    }),
    shareDoc: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), level: docLevelZ, kind: z.enum(["user", "employee"]).optional(), personId: z.number().int().optional(), email: z.string().max(320).optional() }))
      .mutation(async ({ ctx, input }) => {
        const v = await pjViewer(ctx, input.organizationId);
        const ds = await import("./work/pjDocShare");
        if (input.kind && input.personId) return ds.shareDoc(input.organizationId, v, input.id, { kind: input.kind, id: input.personId, level: input.level }, personName(ctx.user));
        if (input.email) return ds.shareDoc(input.organizationId, v, input.id, { email: input.email, level: input.level }, personName(ctx.user));
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a person or type an email." });
      }),
    setDocShareLevel: protectedProcedure.input(orgInput.extend({ id: z.number().int(), shareId: z.number().int(), level: docLevelZ })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).setDocShareLevel(input.organizationId, v, input.id, input.shareId, input.level);
      return { ok: true };
    }),
    unshareDoc: protectedProcedure.input(orgInput.extend({ id: z.number().int(), shareId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).unshareDoc(input.organizationId, v, input.id, input.shareId);
      return { ok: true };
    }),
    setDocVisibility: protectedProcedure.input(orgInput.extend({ id: z.number().int(), private: z.boolean().optional(), workspaceWide: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).setDocVisibility(input.organizationId, v, input.id, { private: input.private, workspaceWide: input.workspaceWide });
      return { ok: true };
    }),
    setDocLink: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      return { link: (await import("./work/pjDocShare")).setDocLink(input.organizationId, v, input.id, input.on) };
    }),
    archiveDoc: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).archiveDoc(input.organizationId, v, input.id, input.on);
      return { ok: true };
    }),
    star: protectedProcedure.input(orgInput.extend({ kind: z.enum(["doc", "board", "form"]), id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      (await import("./work/pjDocShare")).star(input.organizationId, ctx.user.id, input.kind, input.id, input.on);
      return { ok: true };
    }),
    linkDocTask: protectedProcedure.input(orgInput.extend({ id: z.number().int(), taskId: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).mustDocLevel(input.organizationId, v, input.id, "edit");
      (await import("./work/pjDocs")).linkTask(input.organizationId, input.id, input.taskId, input.on);
      return { ok: true };
    }),
    docTask: protectedProcedure.input(orgInput.extend({ id: z.number().int(), text: z.string().max(2000), listId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "edit");
      const t = await (await import("./work/pjDocs")).taskFromText(input.organizationId, input.id, { text: input.text, listId: input.listId }, pjActor(ctx));
      return { id: t.id };
    }),
    docComment: protectedProcedure.input(orgInput.extend({ id: z.number().int(), quote: z.string().max(500).default(""), body: z.string().max(4000) })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDocShare")).mustDocLevel(input.organizationId, v, input.id, "comment");
      return (await import("./work/pjDocs")).docComment(input.organizationId, input.id, input, { id: ctx.user.id, name: personName(ctx.user) });
    }),
    removeDocComment: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const m = await pjMember(ctx, input.organizationId, "member");
      const c = db.work.docComments.get(input.organizationId, input.id);
      if (c && (c.authorId === ctx.user.id || m.role === "owner" || m.role === "admin")) (await import("./work/pjDocs")).removeDocComment(input.organizationId, input.id);
      return { ok: true };
    }),
    // Whiteboards
    board: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const b = await (await import("./work/pjDocs")).board(input.organizationId, input.id);
      if (b.board.folderId) (await import("./work/pjSpaces")).mustFolder(input.organizationId, await pjViewer(ctx, input.organizationId), b.board.folderId);
      return b;
    }),
    saveBoard: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), folderId: z.number().int().nullable().optional(), listId: z.number().int().nullable().optional(), title: z.string().max(200) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "board", input.id);
      const { organizationId, ...rest } = input;
      return (await import("./work/pjDocs")).saveBoard(organizationId, rest, personName(ctx.user));
    }),
    saveBoardItems: protectedProcedure.input(orgInput.extend({ id: z.number().int(), items: z.array(itemZ).max(800) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "board", input.id);
      const d = await import("./work/pjDocs");
      d.saveItems(input.organizationId, input.id, input.items as Parameters<typeof d.saveItems>[2], personName(ctx.user));
      return { ok: true };
    }),
    removeBoard: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "board", input.id);
      (await import("./work/pjDocs")).removeBoard(input.organizationId, input.id);
      return { ok: true };
    }),
    boardTasks: protectedProcedure.input(orgInput.extend({ id: z.number().int(), itemIds: z.array(z.string().max(40)).min(1).max(100), listId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "board", input.id);
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "edit");
      return (await import("./work/pjDocs")).makeTasks(input.organizationId, input.id, { itemIds: input.itemIds, listId: input.listId }, pjActor(ctx));
    }),
    // Forms
    form: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "form", input.id);
      return (await import("./work/pjForms")).form(input.organizationId, input.id);
    }),
    saveForm: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().optional(), folderId: z.number().int().nullable().optional(), title: z.string().max(200), listId: z.number().int().nullable().optional(), questions: z.array(questionZ).max(50).optional(), settings: z.object({ intro: z.string().max(1000), status: z.string().max(40), assignTo: z.string().max(40), ask: z.string().max(1000), thanks: z.string().max(500) }).optional(), active: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        await pjMember(ctx, input.organizationId, "member");
        if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "form", input.id);
        const { organizationId, ...rest } = input;
        return (await import("./work/pjForms")).saveForm(organizationId, rest);
      }),
    removeForm: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "form", input.id);
      (await import("./work/pjForms")).removeForm(input.organizationId, input.id);
      return { ok: true };
    }),
    formAnswers: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      if (input.id) (await import("./work/pjSpaces")).mustItem(input.organizationId, await pjViewer(ctx, input.organizationId), "form", input.id);
      return (await import("./work/pjForms")).answers(input.organizationId, input.id);
    }),
    // Dashboards
    dashboards: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDash")).dashboards(input.organizationId, v);
    }),
    saveDashboard: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), name: z.string().max(120), cards: z.array(cardZ).max(40).optional(), template: z.enum(["simple", "ai", "project"]).optional(), location: z.object({ kind: z.enum(["everything", "folder", "list"]), id: z.number().int().optional() }).nullable().optional() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      return (await import("./work/pjDash")).saveDashboard(organizationId, v, rest, { id: ctx.user.id, name: personName(ctx.user) });
    }),
    removeDashboard: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjDash")).removeDashboard(input.organizationId, v, input.id);
      return { ok: true };
    }),
    duplicateDashboard: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDash")).duplicateDashboard(input.organizationId, v, input.id, { id: ctx.user.id, name: personName(ctx.user) });
    }),
    setDashboardSharing: protectedProcedure.input(orgInput.extend({ id: z.number().int(), private: z.boolean().optional(), add: z.array(z.number().int()).max(50).optional(), remove: z.array(z.number().int()).max(50).optional() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "member");
      const v = await pjViewer(ctx, input.organizationId);
      const { organizationId, ...rest } = input;
      (await import("./work/pjDash")).setDashboardSharing(organizationId, v, rest);
      return { ok: true };
    }),
    starDashboard: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDash")).starDashboard(input.organizationId, v, input.id, input.on);
    }),
    dashboardData: protectedProcedure.input(orgInput.extend({ id: z.number().int(), refresh: z.string().max(40).optional() })).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDash")).data(input.organizationId, v, input.id, { type: "user", id: ctx.user.id, name: personName(ctx.user) }, input.refresh);
    }),
    /** Nora writes an AI card again now. */
    refreshCard: protectedProcedure.input(orgInput.extend({ id: z.number().int(), cardId: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      const out = await (await import("./work/pjDash")).data(input.organizationId, v, input.id, { type: "user", id: ctx.user.id, name: personName(ctx.user) }, input.cardId);
      return out.cards.find((c) => c.id === input.cardId) ?? null;
    }),
    cardChoices: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      const v = await pjViewer(ctx, input.organizationId);
      return (await import("./work/pjDash")).cardChoices(input.organizationId, v);
    }),
    // Automations
    automations: protectedProcedure.input(orgInput.extend({ listId: z.number().int().nullable(), folderId: z.number().int().nullable().optional(), all: z.boolean().default(false) })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      if (input.listId) (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "view");
      else await pjMember(ctx, input.organizationId);
      return (await import("./work/projects")).automations(input.organizationId, input);
    }),
    saveAutomation: protectedProcedure.input(orgInput.extend({ id: z.number().int().optional(), listId: z.number().int().nullable(), folderId: z.number().int().nullable().optional(), trigger: triggerZ, action: actionZ, active: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      if (input.listId) (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "full");
      else await pjMember(ctx, input.organizationId, "member");
      const { organizationId, ...rest } = input;
      return (await import("./work/projects")).saveAutomation(organizationId, rest);
    }),
    removeAutomation: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const a = db.work.automations.get(input.organizationId, input.id);
      if (a?.listId) (await import("./work/pjAccess")).mustLevel(input.organizationId, v, a.listId, "full");
      else await pjMember(ctx, input.organizationId, "member");
      (await import("./work/projects")).removeAutomation(input.organizationId, input.id);
      return { ok: true };
    }),
    // Sharing
    shares: protectedProcedure.input(orgInput.extend({ listId: z.number().int() })).query(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      (await import("./work/pjAccess")).mustLevel(input.organizationId, v, input.listId, "view");
      return (await import("./work/pjAccess")).sharesOf(input.organizationId, input.listId);
    }),
    share: protectedProcedure
      .input(orgInput.extend({ listId: z.number().int(), level: levelZ, email: z.string().max(200).optional(), kind: z.enum(["user", "employee"]).optional(), id: z.number().int().optional() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        const v = await pjViewer(ctx, input.organizationId);
        const acc = await import("./work/pjAccess");
        acc.mustLevel(input.organizationId, v, input.listId, "full");
        if (input.kind && input.id) return acc.share(input.organizationId, input.listId, { kind: input.kind, id: input.id, level: input.level }, personName(ctx.user));
        if (!input.email) throw new TRPCError({ code: "BAD_REQUEST", message: "Add an email address or pick someone." });
        return acc.share(input.organizationId, input.listId, { email: input.email, level: input.level }, personName(ctx.user));
      }),
    setShareLevel: protectedProcedure.input(orgInput.extend({ listId: z.number().int(), shareId: z.number().int(), level: levelZ })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustLevel(input.organizationId, v, input.listId, "full");
      const s = db.work.shares.get(input.organizationId, input.shareId);
      if (s?.listId === input.listId) acc.setShareLevel(input.organizationId, input.shareId, input.level);
      return { ok: true };
    }),
    unshare: protectedProcedure.input(orgInput.extend({ listId: z.number().int(), shareId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustLevel(input.organizationId, v, input.listId, "full");
      const s = db.work.shares.get(input.organizationId, input.shareId);
      if (s?.listId === input.listId) acc.unshare(input.organizationId, input.shareId);
      return { ok: true };
    }),
    setPrivate: protectedProcedure.input(orgInput.extend({ listId: z.number().int(), on: z.boolean(), adminsOnly: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustLevel(input.organizationId, v, input.listId, "full");
      acc.setPrivate(input.organizationId, input.listId, input.on, input.adminsOnly);
      return { ok: true };
    }),
    setLink: protectedProcedure.input(orgInput.extend({ listId: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      const v = await pjViewer(ctx, input.organizationId);
      const acc = await import("./work/pjAccess");
      acc.mustLevel(input.organizationId, v, input.listId, "full");
      return { link: acc.setLink(input.organizationId, input.listId, input.on) };
    }),
    // Moving from ClickUp
    clickupSpaces: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      const mine = await adminWorkspaces(ctx.user.id);
      const imp = await import("./work/clickupImport");
      const src = await imp.clickupSource(input.organizationId, mine.map((w) => w.id));
      if (!src) return { connected: false as const, spaces: [], workspaces: mine, from: null };
      const spaces = await imp.spaces(src);
      return { connected: true as const, spaces, workspaces: mine, from: mine.find((w) => w.id === src)?.name ?? null };
    }),
    // From a ClickUp CSV export, for one ClickUp Workspace split across several of ours
    csvSpaces: protectedProcedure.input(orgInput.extend({ csv: z.string().max(12_000_000) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      const imp = await import("./work/clickupImport");
      return { ...imp.csvSpaces(input.csv), workspaces: await adminWorkspaces(ctx.user.id) };
    }),
    startCsvImport: protectedProcedure.input(orgInput.extend({ csv: z.string().max(12_000_000), picks: z.array(z.object({ spaceId: z.string().max(200), name: z.string().max(200), orgId: z.number().int(), mode: z.enum(["projects", "goals"]) })).min(1).max(20) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      for (const p of input.picks) await requireMember(ctx, p.orgId, "admin");
      return (await import("./work/clickupImport")).startCsvImport(input.organizationId, input.csv, input.picks, { id: ctx.user.id, name: personName(ctx.user) });
    }),
    importStatus: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId);
      return (await import("./work/clickupImport")).latestImport(input.organizationId);
    }),
    startImport: protectedProcedure.input(orgInput.extend({ picks: z.array(z.object({ spaceId: z.string().max(40), name: z.string().max(200), orgId: z.number().int(), mode: z.enum(["projects", "goals"]) })).min(1).max(20) })).mutation(async ({ ctx, input }) => {
      await pjMember(ctx, input.organizationId, "admin");
      for (const p of input.picks) await requireMember(ctx, p.orgId, "admin");
      const imp = await import("./work/clickupImport");
      const src = await imp.clickupSource(input.organizationId, (await adminWorkspaces(ctx.user.id)).map((w) => w.id));
      if (!src) throw new TRPCError({ code: "BAD_REQUEST", message: "Connect ClickUp first." });
      return imp.startImport(input.organizationId, input.picks, { id: ctx.user.id, name: personName(ctx.user) }, src);
    }),
  }),

  // The Calendar page: Day, Week, Month, the next meeting, and who's on what
  calendar: router({
    range: protectedProcedure.input(orgInput.extend({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), days: z.number().int().min(1).max(42) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/calendarPage")).calendarRange(input.organizationId, input.from, input.days, new Date(), ctx.user.id);
    }),
    next: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/calendarPage")).nextMeeting(input.organizationId);
    }),
    /** The Next up bar at the top of every page. */
    // New Event: owners and admins put an event on the workspace's connected calendar.
    newEvent: protectedProcedure
      .input(orgInput.extend({ title: z.string().trim().min(1).max(200), date: z.string().max(20), time: z.string().max(12), minutes: z.number().int().min(15).max(480), notes: z.string().max(4000).default("") }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...ev } = input;
        try {
          return await (await import("./integrations")).createPlainEvent(organizationId, ev);
        } catch (e) {
          throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message || "Couldn't add the event. Check the calendar on Integrations." });
        }
      }),
    nextUp: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/calendarPage")).nextUp(input.organizationId);
    }),
    start: protectedProcedure.input(orgInput.extend({ url: z.string().max(600) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      // Anyone in the workspace can start the meeting as host.
      return (await import("./employees/calendarPage")).startLink(input.organizationId, input.url, true);
    }),
    who: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/calendarPage")).whoView(input.organizationId);
    }),
  }),

  precall: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return precall.precallsView(input.organizationId);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const r = db.cold.precall.get(input.id, input.organizationId);
      return r ? precall.precallView(input.organizationId, r) : null;
    }),
    run: protectedProcedure.input(orgInput.extend({ person: z.string().max(160).optional(), practice: z.string().max(200).optional(), website: z.string().max(300).optional(), email: z.string().max(200).optional(), meetingAt: z.string().max(60).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const at = input.meetingAt ? new Date(input.meetingAt) : null;
      const r = await precall.startPrecall(input.organizationId, { person: input.person, practice: input.practice, website: input.website, email: input.email, meetingAt: at && !Number.isNaN(at.getTime()) ? at : null, runBy: `${personName(ctx.user)}, from the Pre-call tab` });
      return { id: r.id };
    }),
    forLead: protectedProcedure.input(orgInput.extend({ leadId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await precall.startPrecall(input.organizationId, { leadId: input.leadId, runBy: `${personName(ctx.user)}, from the Lead list` });
      return { id: r.id };
    }),
    refresh: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = db.cold.precall.get(input.id, input.organizationId);
      if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "That report isn't here." });
      db.cold.precall.update(r.id, input.organizationId, { status: "running" });
      void precall.runPrecall(input.organizationId, r.id, "outreach", true);
      return { success: true };
    }),
    afterCall: protectedProcedure.input(orgInput.extend({ id: z.number().int(), notes: z.string().max(30000).default("") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await precall.afterCall(input.organizationId, input.id, input.notes);
      return { success: true };
    }),
    saveAfter: protectedProcedure.input(orgInput.extend({ id: z.number().int(), changes: z.array(z.object({ what: z.string().max(200), before: z.string().max(500), after: z.string().max(500) })).max(20), nextStep: z.string().max(1000), notesFrom: z.string().max(100) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      precall.saveAfter(input.organizationId, input.id, { changes: input.changes, nextStep: input.nextStep, notesFrom: input.notesFrom });
      return { success: true };
    }),
    approveAfter: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      precall.approveAfter(input.organizationId, input.id);
      return { success: true };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      precall.removePrecall(input.organizationId, input.id);
      return { success: true };
    }),
    docx: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return precall.precallDocx(input.organizationId, input.id);
    }),
  }),

  newsroom: router({
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const v = await newsroom.newsroomView(input.organizationId);
      const mine = await db.listOrganizationsForUser(ctx.user.id);
      return { ...v, myWorkspaces: mine.map((o) => ({ id: o.id, name: o.name })) };
    }),
    scout: protectedProcedure.input(orgInput.extend({ focus: z.string().max(300).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (newsroom.settingsOf(input.organizationId).paused) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This desk is paused. Resume it in Press settings first." });
      if (!db.press.getSettings(input.organizationId)) db.press.saveSettings(input.organizationId, {});
      press_bg(input.organizationId, "scouting", () => newsroom.scout(input.organizationId, { focus: input.focus }));
      return { started: true };
    }),
    buildList: protectedProcedure.input(orgInput.extend({ focus: z.string().max(300).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (newsroom.settingsOf(input.organizationId).paused) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This desk is paused. Resume it in Press settings first." });
      if (!db.press.getSettings(input.organizationId)) db.press.saveSettings(input.organizationId, {});
      press_bg(input.organizationId, "building the media list", () => newsroom.buildList(input.organizationId, { focus: input.focus, passes: 4 }));
      return { started: true };
    }),
    saveSettings: protectedProcedure
      .input(orgInput.extend({ shared: z.array(z.number().int()).max(10), coolingDays: z.number().int().min(0).max(120), level: z.number().int().min(1).max(5), alwaysNeedsYou: z.string().max(500), stopWords: z.string().max(500), owns: z.string().max(500).optional(), beats: z.array(z.string().max(60)).max(20).optional(), listGoal: z.number().int().min(20).max(5000).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        const st = await newsroom.saveSettings(organizationId, ctx.user.id, ctx.user.role === "admin", rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed press settings", details: `Level ${st.level}, cooling ${st.coolingDays} days` });
        return { success: true };
      }),
    resume: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      newsroom.resume(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Resumed the press desk", details: "" });
      return { success: true };
    }),
    moveStory: protectedProcedure.input(orgInput.extend({ id: z.number(), to: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      newsroom.moveStory(input.organizationId, input.id, input.to);
      return { success: true };
    }),
    dismissStory: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      newsroom.dismissStory(input.organizationId, input.id);
      return { success: true };
    }),
    pitchStory: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const story = db.press.stories.get(input.id, input.organizationId);
      if (!story) throw new TRPCError({ code: "NOT_FOUND", message: "That story isn't on this desk." });
      press_bg(input.organizationId, "writing pitches", () => pitching.rapidResponse(story));
      return { started: true };
    }),
    contacts: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const pitches = db.press.pitches.list(input.organizationId).filter((p) => !p.campaignId && !p.storyId);
      return newsroom.contactsFor(input.organizationId).map((c) => ({ ...newsroom.contactView(input.organizationId, c), pitch: (() => { const p = pitches.filter((x) => x.contactId === c.id && x.status !== "sent").sort((a, b) => b.id - a.id)[0]; return p ? pitching.pitchView(input.organizationId, p) : null; })() }));
    }),
    saveContact: protectedProcedure
      .input(orgInput.extend({ id: z.number().optional(), name: z.string().trim().min(1).max(120), outlet: z.string().max(160), title: z.string().max(160), email: z.string().max(200), beats: z.array(z.string().max(60)).max(10), relationship: z.enum(newsroom.RELATIONSHIPS), notes: z.string().max(1000), doNotContact: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const email = input.email.trim().toLowerCase();
        if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) throw new TRPCError({ code: "BAD_REQUEST", message: "That email doesn't look right." });
        const data = { name: input.name.trim(), outlet: input.outlet.trim(), title: input.title.trim(), beats: JSON.stringify(input.beats.map((b) => b.trim()).filter(Boolean)), relationship: input.relationship, notes: input.notes.trim() || null, doNotContact: input.doNotContact };
        if (input.id) {
          const c = newsroom.contactFor(input.organizationId, input.id);
          if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "That reporter isn't in this newsroom." });
          newsroom.updateContact(input.organizationId, input.id, { ...data, ...(email !== (c.email ?? "") ? { email: email || null, emailSource: email ? `Added by ${personName(ctx.user)}` : null } : {}) } as never);
          return { id: input.id };
        }
        const made = db.press.contacts.create({ organizationId: input.organizationId, ...data, email: email || null, emailSource: email ? `Added by ${personName(ctx.user)}` : null, why: `Added by ${personName(ctx.user)}. Taylor checks their recent articles before any pitch.` });
        press_bg(input.organizationId, "checking a reporter", () => newsroom.recheck(input.organizationId, made.id), true);
        return { id: made.id };
      }),
    recheck: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return newsroom.contactView(input.organizationId, await newsroom.recheck(input.organizationId, input.id));
    }),
    removeContact: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const c = newsroom.contactFor(input.organizationId, input.id);
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "That reporter isn't in this newsroom." });
      db.press.contacts.remove(c.id, c.organizationId);
      return { success: true };
    }),
    pitchContact: protectedProcedure.input(orgInput.extend({ id: z.number(), angle: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (newsroom.settingsOf(input.organizationId).paused) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This desk is paused. Resume it in Press settings first." });
      const c = newsroom.contactFor(input.organizationId, input.id);
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "That reporter isn't in this newsroom." });
      const p = await pitching.writePitch(input.organizationId, input.id, { angle: input.angle || JSON.parse(c.profile || "{}").strongest || undefined });
      return pitching.pitchView(input.organizationId, p);
    }),
    campaigns: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.press.campaigns.list(input.organizationId).map((c) => pitching.campaignView(input.organizationId, c));
    }),
    planCampaign: protectedProcedure.input(orgInput.extend({ brief: z.string().trim().min(3).max(1000), storyId: z.number().optional(), startsOn: z.string().max(40).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const c = await pitching.planCampaign(input.organizationId, input.brief, { storyId: input.storyId, startsOn: input.startsOn });
      return pitching.campaignView(input.organizationId, c);
    }),
    planMoment: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const m = db.press.library.get(input.id, input.organizationId);
      if (!m || m.kind !== "moment") throw new TRPCError({ code: "NOT_FOUND", message: "That moment isn't on this desk's calendar." });
      const meta = JSON.parse(m.meta || "{}");
      const c = await pitching.planCampaign(input.organizationId, `${m.topic}. ${m.text}`, { startsOn: meta.pitchBy, title: m.topic });
      return pitching.campaignView(input.organizationId, c);
    }),
    saveCampaign: protectedProcedure
      .input(orgInput.extend({ id: z.number(), title: z.string().trim().min(1).max(200), plan: z.object({ goal: z.string().max(600), audience: z.string().max(600), story: z.string().max(600), founderAngle: z.string().max(600), proof: z.string().max(600), beats: z.array(z.string().max(60)).max(12), neverSay: z.string().max(600), order: z.string().max(600) }), angles: z.array(z.object({ text: z.string().max(400), use: z.boolean() })).max(5) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return pitching.campaignView(input.organizationId, pitching.saveCampaign(input.organizationId, input.id, input));
      }),
    addReporters: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const camp = db.press.campaigns.get(input.id, input.organizationId);
      if (!camp) throw new TRPCError({ code: "NOT_FOUND", message: "That campaign isn't on this desk." });
      if (!JSON.parse(camp.angles || "[]").some((a: { use: boolean }) => a.use)) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick at least one story angle first." });
      press_bg(input.organizationId, "matching reporters", () => pitching.addReporters(input.organizationId, input.id));
      return { started: true };
    }),
    approveReady: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "press");
      return pitching.approveReady(input.organizationId, input.id, personName(ctx.user));
    }),
    finishCampaign: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      pitching.finishCampaign(input.organizationId, input.id);
      return { success: true };
    }),
    makeKit: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return presslib.libraryView(await presslib.makeKit(input.organizationId, input.id));
    }),
    pitches: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.press.pitches.list(input.organizationId).map((p) => pitching.pitchView(input.organizationId, p));
    }),
    editPitch: protectedProcedure.input(orgInput.extend({ id: z.number(), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(4000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return pitching.pitchView(input.organizationId, await pitching.editPitch(input.organizationId, input.id, input));
    }),
    approvePitch: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "press");
      return pitching.pitchView(input.organizationId, await pitching.approvePitch(input.organizationId, input.id, personName(ctx.user)));
    }),
    replies: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.press.replies.list(input.organizationId).map((r) => pitching.replyView(input.organizationId, r));
    }),
    editReply: protectedProcedure.input(orgInput.extend({ id: z.number(), draft: z.string().max(4000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return pitching.replyView(input.organizationId, await pitching.editReply(input.organizationId, input.id, input.draft));
    }),
    approveReply: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireDecide(ctx, input.organizationId, "press");
      return pitching.replyView(input.organizationId, await pitching.approveReply(input.organizationId, input.id, personName(ctx.user)));
    }),
    doneReply: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return pitching.replyView(input.organizationId, pitching.doneReply(input.organizationId, input.id));
    }),
    interviews: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.press.interviews.list(input.organizationId).map((i) => presslib.interviewView(input.organizationId, i));
    }),
    addInterview: protectedProcedure.input(orgInput.extend({ contactId: z.number().nullable(), title: z.string().trim().min(1).max(200), at: z.string().max(40), place: z.string().max(200) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const at = input.at ? new Date(input.at) : null;
      if (at && Number.isNaN(at.getTime())) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the date and time like 10/08/2026 10:00 AM." });
      return presslib.interviewView(input.organizationId, await presslib.createInterview(input.organizationId, { contactId: input.contactId, title: input.title, at, place: input.place }));
    }),
    saveInterview: protectedProcedure
      .input(orgInput.extend({ id: z.number(), title: z.string().trim().min(1).max(200), at: z.string().max(40), place: z.string().max(200), briefing: z.object({ reporter: z.string().max(2000), points: z.array(z.string().max(400)).max(5), likely: z.array(z.string().max(400)).max(8), hard: z.array(z.object({ q: z.string().max(400), answer: z.string().max(2000), approved: z.boolean() })).max(8), dontClaim: z.string().max(1000), where: z.string().max(300), bio: z.string().max(300), after: z.string().max(600) }) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const at = input.at ? new Date(input.at) : null;
        if (at && Number.isNaN(at.getTime())) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the date and time like 10/08/2026 10:00 AM." });
        return presslib.interviewView(input.organizationId, presslib.saveBriefing(input.organizationId, input.id, { title: input.title, at, place: input.place, briefing: input.briefing }));
      }),
    rebuildBriefing: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return presslib.interviewView(input.organizationId, await presslib.buildBriefing(input.organizationId, input.id));
    }),
    finishInterview: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return presslib.interviewView(input.organizationId, presslib.finishInterview(input.organizationId, input.id));
    }),
    briefingDocx: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return presslib.briefingDocx(input.organizationId, input.id);
    }),
    coverage: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return { stats: presslib.coverageStats(input.organizationId), list: db.press.coverage.list(input.organizationId).map((c) => presslib.coverageView(input.organizationId, c)) };
    }),
    addCoverage: protectedProcedure.input(orgInput.extend({ url: z.string().trim().url().max(1000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return presslib.coverageView(input.organizationId, await presslib.addCoverage(input.organizationId, input.url));
    }),
    saveCoverage: protectedProcedure
      .input(orgInput.extend({ id: z.number(), headline: z.string().trim().min(1).max(255), outlet: z.string().max(160), ranOn: z.string().max(40), details: z.object({ quotesUsed: z.string().max(100).optional(), messagesIn: z.string().max(600).optional(), messagesMissed: z.string().max(600).optional(), backlink: z.boolean().optional(), visits: z.number().int().min(0).max(100_000_000).optional(), demos: z.number().int().min(0).max(1_000_000).optional() }) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return presslib.coverageView(input.organizationId, presslib.saveCoverage(input.organizationId, input.id, input));
      }),
    removeCoverage: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      presslib.removeCoverage(input.organizationId, input.id);
      return { success: true };
    }),
    library: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.press.library.list(input.organizationId).map(presslib.libraryView);
    }),
    saveLibrary: protectedProcedure
      .input(orgInput.extend({ id: z.number().optional(), kind: z.enum(["quote", "bio", "story", "moment", "kit", "answer"]), topic: z.string().max(200), text: z.string().max(8000), meta: z.record(z.string(), z.unknown()), approved: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return presslib.libraryView(presslib.saveLibrary(organizationId, rest as never));
      }),
    removeLibrary: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      presslib.removeLibrary(input.organizationId, input.id);
      return { success: true };
    }),
    fillLibrary: protectedProcedure.input(orgInput.extend({ what: z.enum(["bios", "stories", "calendar"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return { added: await presslib.fillLibrary(input.organizationId, input.what) };
    }),
    kitDocx: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return presslib.kitDocx(input.organizationId, input.id);
    }),
  }),

  // Taylor's press inbox: HARO, Source of Sources, Qwoted and Featured requests by email.
  press: router({
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/press")).pressView(input.organizationId);
    }),
    save: protectedProcedure
      .input(orgInput.extend({ email: z.string().trim().max(200), password: z.string().max(200).optional(), host: z.string().trim().max(200).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const view = await (await import("./employees/press")).savePressInbox(input.organizationId, input);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Connected the press inbox", details: input.email });
        return view;
      }),
    remove: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./employees/press")).removePressInbox(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Removed the press inbox", details: "" });
      return { success: true };
    }),
    checkNow: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/press")).checkPress(input.organizationId);
    }),
  }),

  accounts: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/calendars")).view(input.organizationId);
    }),
    saveCalendar: protectedProcedure
      .input(orgInput.extend({ id: z.number(), name: z.string().trim().min(1).max(80), include: z.array(z.string().max(300)).max(100), detail: z.enum(["full", "busy"]), holds: z.enum(["default", "yes", "no"]) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, id, ...rest } = input;
        (await import("./employees/calendars")).saveCalendar(organizationId, id, rest);
        return { success: true };
      }),
    saveLink: protectedProcedure
      .input(orgInput.extend({ id: z.number().optional(), name: z.string().trim().min(1).max(80), url: z.string().trim().max(2000).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const row = await (await import("./employees/calendars")).saveLink(input.organizationId, input);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved a calendar link", details: row.name });
        return { success: true };
      }),
    saveSender: protectedProcedure
      .input(orgInput.extend({ id: z.number(), name: z.string().trim().min(1).max(80), sendsFor: z.array(z.enum(EMPLOYEE_KINDS)).max(20) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        (await import("./employees/calendars")).saveSender(input.organizationId, input.id, input);
        return { success: true };
      }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./employees/calendars")).remove(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Removed a calendar or sending address", details: String(input.id) });
      return { success: true };
    }),
  }),

  // Jobs an employee does in their browser, from chat
  web: router({
    get: protectedProcedure.input(orgInput.extend({ id: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/web")).view(input.organizationId, input.id);
    }),
    approve: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await (await import("./employees/web")).approve(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved a browser step", details: String(input.id) });
      return r;
    }),
    code: protectedProcedure.input(orgInput.extend({ id: z.number(), code: z.string().trim().min(4).max(20) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/web")).submitCode(input.organizationId, input.id, input.code);
    }),
  }),

  // Zara: the LeadDash platform (workflows and pages)
  platform: router({
    overview: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/platform")).overview(input.organizationId);
    }),
    audit: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await (await import("./employees/platform")).startAudit(input.organizationId);
      return { liveId: r.task.liveId, already: r.already };
    }),
    fix: protectedProcedure.input(orgInput.extend({ findingId: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await (await import("./employees/platform")).startFix(input.organizationId, input.findingId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved a workflow fix", details: r.finding.workflow });
      return { liveId: r.task.liveId };
    }),
    dismiss: protectedProcedure.input(orgInput.extend({ findingId: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/platform")).dismiss(input.organizationId, input.findingId);
      return { success: true };
    }),
    page: protectedProcedure.input(orgInput.extend({ id: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/platform")).pageView(input.organizationId, input.id);
    }),
    publish: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await (await import("./employees/platform")).startPublish(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved publishing a platform page", details: String(input.id) });
      return r;
    }),
  }),

  // ==========================================
  // Wren: website
  // ==========================================
  // Jordan's pages: built as HTML, previewed, copied into the site builder
  pages: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listSitePages(input.organizationId);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number(), version: z.number().int().min(1).optional() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const page = db.getSitePage(input.id, input.organizationId);
      if (!page) throw new TRPCError({ code: "NOT_FOUND", message: "That page is not in this workspace." });
      const versions = db.listSitePageVersions(input.id, input.organizationId);
      const current = (input.version ? versions.find((v) => v.version === input.version) : null) ?? versions.find((v) => v.version === page.currentVersion) ?? versions[0] ?? null;
      return {
        page,
        html: current?.html ?? "",
        version: current?.version ?? 0,
        document: current ? pages.fullDocument(page.title, current.html) : "",
        versions: versions.map((v) => ({ version: v.version, note: v.note, createdAt: v.createdAt })),
      };
    }),
    build: protectedProcedure
      .input(orgInput.extend({ title: z.string().trim().min(2).max(200), pageType: z.enum(["landing", "website"]), goal: z.string().trim().min(2).max(500) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return pages.startPage(input.organizationId, { title: input.title, pageType: input.pageType, goal: input.goal });
      }),
    revise: protectedProcedure
      .input(orgInput.extend({ id: z.number(), request: z.string().trim().min(2).max(2000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        try {
          return await pages.revisePage(input.organizationId, input.id, input.request);
        } catch (err) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not start the change." });
        }
      }),
    restore: protectedProcedure.input(orgInput.extend({ id: z.number(), version: z.number().int().min(1) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      try {
        return pages.restoreVersion(input.organizationId, input.id, input.version);
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not restore." });
      }
    }),
    approve: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return pages.approvePage(input.organizationId, input.id);
    }),
    saveDetails: protectedProcedure
      .input(orgInput.extend({ id: z.number(), buttonUrl: z.string().trim().max(2000), embedCode: z.string().max(20_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        if (input.buttonUrl && !/^https?:\/\/\S+$/i.test(input.buttonUrl)) throw new TRPCError({ code: "BAD_REQUEST", message: "The button link must start with https://" });
        try {
          return pages.saveDetails(input.organizationId, input.id, { buttonUrl: input.buttonUrl, embedCode: input.embedCode });
        } catch (err) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not save." });
        }
      }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      db.deleteSitePage(input.id, input.organizationId);
      return { ok: true };
    }),
  }),

  website: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await db.listWorkItems(input.organizationId, "website_plan")).filter((i) => i.status !== "dismissed");
    }),
    plan: protectedProcedure
      .input(orgInput.extend({ page: z.string().trim().min(2).max(200), goal: z.string().trim().min(2).max(500) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return tasks.planWebsitePage(input.organizationId, input.page, input.goal);
      }),
    updateSection: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number(),
          index: z.number().int().min(0),
          heading: z.string().max(500),
          content: z.string().max(10_000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const item = await db.getWorkItemForOrg(input.id, input.organizationId);
        if (!item || item.kind !== "website_plan") throw new TRPCError({ code: "NOT_FOUND", message: "That page plan is not in this workspace." });
        const data = JSON.parse(item.data || "{}");
        if (!Array.isArray(data.sections) || !data.sections[input.index]) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "That section does not exist." });
        }
        data.sections[input.index] = { ...data.sections[input.index], heading: input.heading, content: input.content };
        return db.updateWorkItem(input.id, input.organizationId, { data: JSON.stringify(data) });
      }),
    dismiss: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        await workItemOf(input.organizationId, input.id, "website_plan");
        return db.updateWorkItem(input.id, input.organizationId, { status: "dismissed" });
      }),
  }),

  // ==========================================
  // Nico: video
  // ==========================================
  // ==========================================
  // Elena: videos of the owner made from her photo and voice
  // ==========================================
  avatar: router({
    settings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const emp = await db.getEmployeeByKind(input.organizationId, "video");
      const s = emp ? avatar.settingsOf(emp) : avatar.settingsOf({ studio: null });
      const [photos, voices, spent, eleven] = await Promise.all([avatar.photos(input.organizationId), avatar.voices(input.organizationId), avatar.spentThisMonth(input.organizationId), (await import("./elevenlabs")).view(input.organizationId)]);
      // Voices: LeadDash's own workspaces and workspaces with their own ElevenLabs have premium voices; the rest can connect theirs.
      const ready = { fal: !!ENV.falKey, voice: !!ENV.openAiKey || eleven.internal || eleven.connected, canConnect: !eleven.internal && !eleven.connected };
      // On a plan, videos use work hours: no dollar amounts go to the workspace.
      if ((await import("./workHours")).meteredSync(input.organizationId)) return { ...s, photos, voices, spentCents: 0, rates: { standard: 0, pro: 0 }, metered: true, ready };
      return { ...s, photos, voices, spentCents: spent, rates: avatar.RATE_CENTS, metered: false, ready };
    }),
    saveSettings: protectedProcedure
      .input(orgInput.extend({ imageId: z.number().int().nullable(), voiceId: z.string().max(80).nullable(), voiceName: z.string().max(120).nullable(), quality: z.enum(["standard", "pro"]), limitCents: z.number().int().min(0).max(1_000_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return avatar.saveSettings(organizationId, rest);
      }),
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const photos = await avatar.photos(input.organizationId);
      return db.listAvatarVideos(input.organizationId).map((v) => avatar.view(v, photos.find((p) => p.id === v.imageId)?.title));
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const v = db.getAvatarVideo(input.id, input.organizationId);
      if (!v) return null;
      const photos = await avatar.photos(input.organizationId);
      return avatar.view(v, photos.find((p) => p.id === v.imageId)?.title);
    }),
    make: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return avatar.view(await avatar.make(input.organizationId, input.id));
    }),
    /** Stock voices for a made-up person on camera, each with a sample to play. */
    castVoices: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return avatar.castVoices(input.organizationId);
    }),
    /** A different voice for the made-up person on camera. */
    setCastVoice: protectedProcedure.input(orgInput.extend({ id: z.number().int(), voiceId: z.string().min(1).max(80) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      return avatar.view(await avatar.setCastVoice(input.organizationId, input.id, input.voiceId));
    }),
    /** A different portrait for the made-up person on camera. */
    newLook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const v = await avatar.newLook(input.organizationId, input.id);
      return avatar.view(v);
    }),
    again: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return avatar.view(await avatar.again(input.organizationId, input.id));
    }),
    updateScript: protectedProcedure.input(orgInput.extend({ id: z.number().int(), title: z.string().max(120), script: z.string().min(1).max(2400) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return avatar.view(await avatar.updateScript(input.organizationId, input.id, { title: input.title, script: input.script }));
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      db.deleteAvatarVideo(input.id, input.organizationId);
      return { success: true };
    }),
  }),

  video: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await db.listWorkItems(input.organizationId, "video_plan")).filter((i) => i.status !== "dismissed");
    }),
    find: protectedProcedure
      .input(orgInput.extend({ focus: z.string().max(500).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const r = await tasks.findVideoIdeas(input.organizationId, input.focus);
        return { added: r.created.length, queries: r.queries };
      }),
    dismiss: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        await workItemOf(input.organizationId, input.id, "video_plan");
        return db.updateWorkItem(input.id, input.organizationId, { status: "dismissed" });
      }),
    /** Make it: the plan's shot list becomes a b-roll video, made now. */
    makeIt: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      const v = await vd.fromPlan(input.organizationId, input.id);
      return vd.view(v.status === "ready" ? v : await vd.makeVideo(input.organizationId, v.id));
    }),
  }),

  /** Elena's video agent: storyboards, finished videos, Edit (captions, logo, music) and redos. */
  /** Scenes: characters talking to each other, lip synced, in a real or drawn style (2026-10-13). */
  scenes: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const sc = await import("./employees/scene");
      return sc.list(input.organizationId).map(sc.view);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ep = db.getDramaEpisode(input.id, input.organizationId);
      return ep && ep.kind === "scene" ? (await import("./employees/scene")).view(ep) : null;
    }),
    write: protectedProcedure
      .input(orgInput.extend({ what: z.string().trim().min(1).max(20_000), style: z.string().max(40).nullable().optional(), me: z.boolean().optional(), seconds: z.number().int().min(10).max(180).nullable().optional(), ratio: z.enum(["9:16", "16:9", "1:1"]).nullable().optional(), refs: z.array(sceneRefInput).max(6).optional() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const sc = await import("./employees/scene");
        const ep = await sc.writeScene(input.organizationId, input);
        const emp = await db.getEmployeeByKind(input.organizationId, "video");
        if (emp) await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `Here's "${ep.title}": ${sc.view(ep).shots.length} shots where the characters talk to each other. I'm making the pictures now. Change any shot or anyone in the cast, then press Make the scene.`, cards: JSON.stringify([{ type: "scene", id: ep.id, title: ep.title }]) });
        return sc.view(ep);
      }),
    /** Her reference pictures on a written scene; a change writes the scene again with them. */
    saveRefs: protectedProcedure.input(orgInput.extend({ id: z.number().int(), refs: z.array(sceneRefInput).max(6) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const sc = await import("./employees/scene");
      return sc.view(await sc.saveRefs(input.organizationId, input.id, input.refs));
    }),
    saveShot: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), n: z.number().int(), who: z.string().max(60).nullable(), line: z.string().max(200), see: z.string().max(600) }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const sc = await import("./employees/scene");
        return sc.view(await sc.saveShot(input.organizationId, input.id, input.n, input));
      }),
    saveCast: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), index: z.number().int().min(0), name: z.string().max(60), look: z.string().max(500), voiceId: z.string().max(120).nullable(), voiceName: z.string().max(120).nullable() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const sc = await import("./employees/scene");
        return sc.view(await sc.saveCast(input.organizationId, input.id, input.index, input));
      }),
    setStyle: protectedProcedure.input(orgInput.extend({ id: z.number().int(), style: z.string().min(1).max(40) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const sc = await import("./employees/scene");
      return sc.view(await sc.setStyle(input.organizationId, input.id, input.style));
    }),
    rewrite: protectedProcedure.input(orgInput.extend({ id: z.number().int(), change: z.string().trim().max(1000) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const sc = await import("./employees/scene");
      return sc.view(await sc.rewriteScene(input.organizationId, input.id, input.change));
    }),
    make: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const sc = await import("./employees/scene");
      return sc.view(await sc.makeScene(input.organizationId, input.id));
    }),
    redo: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const sc = await import("./employees/scene");
      return sc.view(await sc.redoPicture(input.organizationId, input.id, input.n));
    }),
    /** One shot made with another model (2026-10-16): Gemini speaks the line itself; Kling or Seedance with the cast's own voices. */
    engine: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int(), engine: z.enum(["kling", "seedance", "omni"]) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ep = db.getDramaEpisode(input.id, input.organizationId);
      if (!ep || ep.kind !== "scene") throw new TRPCError({ code: "NOT_FOUND", message: "That scene isn't in this workspace." });
      const dr = await import("./employees/drama");
      return dr.episodeView(await dr.animateWith(input.organizationId, input.id, input.n, input.engine));
    }),
    stop: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const dr = await import("./employees/drama");
      return dr.episodeView(dr.stopEpisode(input.organizationId, input.id));
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/scene")).remove(input.organizationId, input.id);
      return { ok: true };
    }),
    /** Voices a made-up character can speak with, each with a sample. */
    voices: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/avatar")).castVoices(input.organizationId);
    }),
  }),

  /** Watch links for Elena's finished videos: made only when someone presses Share; Stop sharing turns the link off. */
  videoShares: router({
    get: protectedProcedure.input(orgInput.extend({ source: z.enum(["video", "edit", "scene"]), id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const vs = await import("./videoShares");
      const s = vs.shareOf(input.organizationId, input.source, input.id);
      return { link: s ? vs.watchPath(s.token) : null };
    }),
    set: protectedProcedure.input(orgInput.extend({ source: z.enum(["video", "edit", "scene"]), id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vs = await import("./videoShares");
      const link = vs.setShared(input.organizationId, input.source, input.id, input.on, personName(ctx.user));
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: input.on ? "Shared a video link" : "Stopped sharing a video link", details: `${input.source} ${input.id}` });
      return { link };
    }),
  }),

  videos: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const vd = await import("./employees/videos");
      return vd.list(input.organizationId).map(vd.view);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const vd = await import("./employees/videos");
      const v = vd.get(input.organizationId, input.id);
      return v ? vd.view(v) : null;
    }),
    /** What the Make a video card offers: voices, music, whether there's a logo, stock and the library. */
    options: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [avatar, broll, hours] = await Promise.all([import("./employees/avatar"), import("./employees/broll"), import("./workHours")]);
      const org = await db.getOrganizationById(input.organizationId);
      const emp = await db.getEmployeeByKind(input.organizationId, "video");
      const s = emp ? avatar.settingsOf(emp) : null;
      const voices = await avatar.voices(input.organizationId);
      return {
        voices: voices.map((v) => ({ id: v.id, name: v.name, own: v.own })),
        myVoice: s?.voiceId && voices.some((v) => v.id === s.voiceId) ? { id: s.voiceId, name: s.voiceName ?? "My voice" } : null,
        tracks: broll.TRACK_KEYS.map((k) => ({ key: k, name: broll.TRACKS[k].name })),
        hasLogo: !!org?.logoUrl,
        stock: !!(ENV.pexelsKey || ENV.pixabayKey),
        library: broll.readyClips(input.organizationId).length,
        videoHoursPerMinute: hours.JOBS.video.minutes / 60,
        clipHours: hours.JOBS.clip.minutes / 60,
        // Scenes (characters talking, lip synced) are paid per use like dramas, so work-hour plans don't offer them yet.
        scenes: !hours.meteredSync(input.organizationId),
      };
    }),
    /** Plan the video: Elena writes the storyboard and posts it in her chat. Nothing is made yet. */
    write: protectedProcedure
      .input(
        orgInput.extend({
          format: z.enum(["ad", "broll", "explainer", "talking", "story", "audio"]),
          start: z.enum(["idea", "script", "link", "audio"]),
          text: z.string().max(8000),
          sourceUrl: z.string().max(2000).nullable(),
          sizes: z.array(z.enum(["vertical", "square", "wide"])).min(1).max(3),
          seconds: z.number().int().min(10).max(600),
          voiceId: z.string().max(200).nullable(),
          style: z.string().max(40).optional(),
          motion: z.enum(["pictures", "clips"]).optional(),
          captions: z.enum(["pop", "clean", "off"]),
          logo: z.enum(["br", "tr", "off"]),
          music: z.string().max(40),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const vd = await import("./employees/videos");
        const emp = await db.getEmployeeByKind(input.organizationId, "video");
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "Elena is not in this workspace." });
        const said = input.start === "link" ? `Make a video from ${input.sourceUrl ?? ""}` : input.start === "audio" ? "Make a video from my recording" : input.text.trim().slice(0, 600);
        await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "user", authorName: ctx.user.name || ctx.user.email, userId: ctx.user.id, content: `${vd.KIND_LABEL[input.format]}: ${said}` });
        if (input.format === "talking") {
          const av = await import("./employees/avatar");
          const v = await vd.writeTalking(input.organizationId, { instructions: input.start === "link" ? input.sourceUrl ?? input.text : input.text, seconds: input.seconds, script: input.start === "script" });
          const secs = Math.round(av.estimateTenths(v.script) / 10);
          await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `Here's the script, about ${secs} seconds, to say on camera. Read it over, then press Make it.`, cards: JSON.stringify([{ type: "avatar_video", id: v.id, title: v.title }]) });
          return { kind: "talking" as const, id: v.id };
        }
        const track = input.music === "none" ? "none" : input.music in (await import("./employees/broll")).TRACKS ? input.music : "calm";
        const v = await vd.writeVideo(input.organizationId, {
          instructions: input.start === "link" ? "" : input.text,
          kind: input.format,
          sizes: input.sizes,
          seconds: input.seconds,
          source: input.start,
          sourceUrl: input.sourceUrl,
          voiceId: input.voiceId,
          style: input.style ?? "real",
          motion: input.motion,
          look: { captions: input.captions === "off" ? { on: false } : { on: true, style: input.captions }, logo: input.logo === "off" ? { on: false } : { on: true, corner: input.logo }, music: { track: track as never } },
        });
        const view = vd.view(v);
        await db.createChatMessage({
          organizationId: input.organizationId,
          employeeId: emp.id,
          role: "employee",
          authorName: emp.name,
          content: v.drawing ? `Here's the storyboard (${vd.summary(v)}). I'm drawing the scene pictures now; they fill in here as they're done. Change any scene, then press Make the video. It uses ${view.hours} when it's done.` : `Here's the storyboard (${vd.summary(v)}). The hook is up front. Change any scene, then press Make the video. It uses ${view.hours} when it's done.`,
          cards: JSON.stringify([{ type: "made_video", id: v.id, title: v.title }]),
        });
        return { kind: "video" as const, id: v.id };
      }),
    make: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      return vd.view(await vd.makeVideo(input.organizationId, input.id));
    }),
    saveScript: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), title: z.string().max(120).optional(), caption: z.string().max(600).optional(), shots: z.array(z.object({ at: z.number().int().min(0).max(600), see: z.string().max(300), say: z.string().max(400) })).min(1).max(120) }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const vd = await import("./employees/videos");
        return vd.view(await vd.saveScript(input.organizationId, input.id, { title: input.title, caption: input.caption, shots: input.shots }));
      }),
    /** Rewrite line: one scene's words as typed. */
    saveLine: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0).max(119), say: z.string().min(1).max(400) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      return vd.view(vd.saveLine(input.organizationId, input.id, input.n, input.say));
    }),
    /** Change shot (storyboard) or Redo a scene (finished video): what we see and where it comes from. */
    changeShot: protectedProcedure
      .input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0).max(119), src: z.enum(["library", "stock", "ai", "text", "logo", "photo", "art"]), see: z.string().max(300).optional(), clipId: z.number().int().nullable().optional(), redo: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const vd = await import("./employees/videos");
        const shot = { src: input.src, see: input.see, clipId: input.clipId ?? null };
        return vd.view(input.redo ? await vd.redoScene(input.organizationId, input.id, input.n, shot) : await vd.changeShot(input.organizationId, input.id, input.n, shot));
      }),
    newHook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      return vd.view(await vd.newHook(input.organizationId, input.id));
    }),
    /** Edit: captions, logo and music. A finished video is cut again with no new footage. */
    restyle: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int(),
          captions: z.object({ on: z.boolean(), style: z.enum(["pop", "clean", "boxed"]), position: z.enum(["top", "middle", "bottom"]), highlight: z.enum(["gold", "brand", "none"]) }).optional(),
          logo: z.object({ on: z.boolean(), corner: z.enum(["tl", "tr", "bl", "br"]), size: z.enum(["s", "m", "l"]) }).optional(),
          music: z.object({ track: z.enum(["calm", "upbeat", "piano", "upload", "none"]), url: z.string().max(500).nullable().optional(), name: z.string().max(80).nullable().optional(), volume: z.number().int().min(0).max(100) }).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const vd = await import("./employees/videos");
        return vd.view(await vd.restyle(input.organizationId, input.id, { captions: input.captions, logo: input.logo, music: input.music }));
      }),
    /** The looks a video can be drawn in: presets and this workspace's own styles. */
    styles: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/styles")).pickerView(input.organizationId);
    }),
    /** Add style: 1 to 3 pictures in a look, named, saved for every video after this one. */
    addStyle: protectedProcedure.input(orgInput.extend({ name: z.string().min(1).max(60), refs: z.array(z.string().max(500)).min(1).max(3) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const st = await import("./employees/styles");
      const c = st.addCustom(input.organizationId, { name: input.name, refs: input.refs, by: ctx.user.name || ctx.user.email });
      return { key: `custom:${c.id}`, id: c.id, label: c.name, image: st.refsOf(c)[0] ?? null };
    }),
    removeStyle: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/styles")).removeCustom(input.organizationId, input.id);
      return { success: true };
    }),
    /** Change style: the scenes and people are drawn again in the new look. */
    changeStyle: protectedProcedure.input(orgInput.extend({ id: z.number().int(), style: z.string().min(1).max(40), motion: z.enum(["pictures", "clips"]).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      return vd.view(await vd.changeStyle(input.organizationId, input.id, input.style, input.motion));
    }),
    /** Moving pictures or Animated clips. A finished video switched to Animated clips is made again, animating each scene. */
    setMotion: protectedProcedure.input(orgInput.extend({ id: z.number().int(), motion: z.enum(["pictures", "clips"]) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      const before = vd.get(input.organizationId, input.id);
      const v = vd.setMotion(input.organizationId, input.id, input.motion);
      if (before?.status === "ready" && input.motion === "clips" && before.motion !== "clips") return vd.view(await vd.makeVideo(input.organizationId, input.id));
      return vd.view(v);
    }),
    /** Change look: one person drawn again, with every scene they're in. */
    changeLook: protectedProcedure.input(orgInput.extend({ id: z.number().int(), index: z.number().int().min(0).max(3), look: z.string().max(300).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      return vd.view(vd.changeLook(input.organizationId, input.id, input.index, input.look));
    }),
    /** Make 3 ad versions: three new hooks, each a draft to make. */
    adVersions: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      const made = await vd.adVersions(input.organizationId, input.id);
      const emp = await db.getEmployeeByKind(input.organizationId, "video");
      if (emp) await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: "Here are 3 versions, each with its own hook and the same scenes after it. Make the ones you want to test.", cards: JSON.stringify(made.map((v) => ({ type: "made_video", id: v.id, title: v.title }))) });
      return made.map(vd.view);
    }),
    toSienna: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      const post = await vd.toSienna(input.organizationId, input.id, ctx.user.name || ctx.user.email);
      return { id: post.id };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/videos")).remove(input.organizationId, input.id);
      return { success: true };
    }),
    /** Formats that work now: the trends Elena found, to recreate. */
    formats: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/videos")).formats(input.organizationId);
    }),
    recreate: protectedProcedure.input(orgInput.extend({ planId: z.number().int(), size: z.enum(["vertical", "square", "wide"]).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const vd = await import("./employees/videos");
      const v = await vd.recreate(input.organizationId, input.planId, input.size);
      const emp = await db.getEmployeeByKind(input.organizationId, "video");
      if (emp) await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `Here's "${v.title}", the same structure and pacing with your business in it (${vd.summary(v)}). Change any scene, then press Make the video.`, cards: JSON.stringify([{ type: "made_video", id: v.id, title: v.title }]) });
      return vd.view(v);
    }),
  }),

  /** Elena's b-roll library: clips she made and clips people uploaded. Sienna and Jordan can use them too. */
  /** Edit my video: an upload of someone talking, edited by Elena. */
  edits: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ed = await import("./employees/editor");
      return ed.list(input.organizationId).map(ed.view);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ed = await import("./employees/editor");
      const e = ed.get(input.organizationId, input.id);
      return e ? ed.view(e) : null;
    }),
    /** What the editor offers: caption styles, transitions, languages, emojis, music, stock and the logo. */
    options: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [lk, tr, b, cap, hours, sfx] = await Promise.all([import("./employees/editLook"), import("./employees/transitions"), import("./employees/broll"), import("./employees/editCaptions"), import("./workHours"), import("./employees/transitionSounds")]);
      const org = await db.getOrganizationById(input.organizationId);
      const colors = (() => {
        try {
          return (JSON.parse(org?.brandColors || "[]") as string[]).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
        } catch {
          return [];
        }
      })();
      return {
        captionStyles: lk.CAP_KEYS.map((k) => ({ key: k, label: lk.CAP_STYLES[k], group: lk.CAP_GROUP[k] })),
        transitions: tr.TRANS_KEYS.map((k) => ({ key: k, label: tr.TRANSITIONS[k].label, group: tr.TRANSITIONS[k].group, sound: sfx.hasSound(k) && (sfx.soundsReady() || !!sfx.madeSound(k)), soundPeak: sfx.madeSound(k)?.peak ?? 0.3 })),
        languages: [...lk.LANGUAGES],
        emojis: Object.fromEntries(Object.entries(cap.EMOJIS)),
        tracks: b.TRACK_KEYS.map((k) => ({ key: k, name: b.TRACKS[k].name })),
        stock: b.hasStock(),
        hasLogo: !!org?.logoUrl,
        logoUrl: org?.logoUrl ?? null,
        brandColor: colors[0] ?? null,
        editHoursPerMinute: hours.JOBS.edit.minutes / 60,
        greenHoursPerMinute: hours.JOBS.green.minutes / 60,
        clipHours: hours.JOBS.clip.minutes / 60,
        maxMinutes: 30,
      };
    }),
    changeLook: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int(),
          captions: z.object({ on: z.boolean(), style: z.enum(["pop", "gold", "boxed", "clean", "neon", "hook", "type", "highlight", "outline", "shadow", "pill", "lower"]), position: z.enum(["top", "middle", "bottom"]), highlight: z.enum(["gold", "brand", "none"]), size: z.enum(["s", "m", "l"]), emojis: z.boolean() }).partial().optional(),
          tools: z
            .object({
              autoBroll: z.boolean(),
              transitions: z.boolean(),
              zooms: z.boolean(),
              hook: z.object({ on: z.boolean(), text: z.string().max(80) }).partial(),
              cleanAudio: z.boolean(),
              silences: z.boolean(),
              badTakes: z.boolean(),
              translate: z.object({ on: z.boolean(), lang: z.string().max(40) }).partial(),
            })
            .partial()
            .optional(),
          music: z.object({ on: z.boolean(), track: z.enum(["calm", "upbeat", "piano", "upload"]), url: z.string().max(500).nullable(), name: z.string().max(80).nullable(), volume: z.number().int().min(0).max(60) }).partial().optional(),
          transition: z.object({ speed: z.enum(["quick", "normal", "slow"]), sound: z.boolean() }).partial().optional(),
          layout: z
            .object({
              kind: z.enum(["full", "split", "green", "pip"]),
              split: z.object({ you: z.enum(["top", "bottom"]), other: z.enum(["auto", "clip", "video"]), when: z.enum(["whole", "broll"]), clipId: z.number().int().nullable(), videoUrl: z.string().max(500).nullable(), videoName: z.string().max(120).nullable() }).partial(),
              green: z.object({ bg: z.enum(["color", "clip", "picture", "style"]), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), clipId: z.number().int().nullable(), url: z.string().max(500).nullable(), style: z.string().max(40).nullable(), place: z.string().max(200).nullable() }).partial(),
              pip: z.object({ corner: z.enum(["tl", "tr", "bl", "br"]) }).partial(),
            })
            .partial()
            .optional(),
          logo: z.object({ on: z.boolean(), corner: z.enum(["tl", "tr", "bl", "br"]), size: z.enum(["s", "m", "l"]) }).partial().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const ed = await import("./employees/editor");
        const { organizationId, id, ...patch } = input;
        const own = (u: string | null | undefined) => !u || u.startsWith(`/files/org-${organizationId}/`);
        if (!own(patch.music?.url) || !own(patch.layout?.split?.videoUrl) || !own(patch.layout?.green?.url)) throw new TRPCError({ code: "BAD_REQUEST", message: "That file is not in this workspace." });
        if (patch.tools?.translate?.lang) {
          const lk = await import("./employees/editLook");
          if (!(lk.LANGUAGES as readonly string[]).includes(patch.tools.translate.lang)) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a language from the list." });
        }
        return ed.view(await ed.changeLook(organizationId, id, patch as never));
      }),
    rename: protectedProcedure.input(orgInput.extend({ id: z.number().int(), title: z.string().max(80).optional(), caption: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.rename(input.organizationId, input.id, input));
    }),
    saveLine: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0), text: z.string().max(400) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.saveLine(input.organizationId, input.id, input.n, input.text));
    }),
    setBroll: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int(),
          n: z.number().int().min(0),
          pick: z.discriminatedUnion("src", [
            z.object({ src: z.literal("library"), clipId: z.number().int() }),
            z.object({ src: z.literal("stock"), url: z.string().url().max(1000), page: z.string().max(1000), thumb: z.string().max(1000), credit: z.string().max(200), query: z.string().max(100) }),
            z.object({ src: z.literal("none") }),
          ]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const ed = await import("./employees/editor");
        return ed.view(await ed.setBroll(input.organizationId, input.id, input.n, input.pick));
      }),
    /** Stock clips for the words, to pick from on a line. */
    stock: protectedProcedure.input(orgInput.extend({ query: z.string().min(1).max(100), size: z.enum(["vertical", "square", "wide"]) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const b = await import("./employees/broll");
      return (await b.stockList(input.query, input.size, 8)).map((s) => ({ url: s.url, page: s.page, thumb: s.thumb, credit: s.credit, seconds: Math.round(s.seconds) }));
    }),
    aiClip: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0), see: z.string().max(600) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(await ed.aiClip(input.organizationId, input.id, input.n, input.see, ctx.user.name || ctx.user.email));
    }),
    setTransition: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0), key: z.string().max(20), every: z.boolean().optional(), speed: z.enum(["quick", "normal", "slow"]).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.setTransition(input.organizationId, input.id, input.n, input.key as never, { every: input.every, speed: input.speed }));
    }),
    redoAutoBroll: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.redoAutoBroll(input.organizationId, input.id));
    }),
    shortClips: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.shortClips(input.organizationId, input.id));
    }),
    retryCutout: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(ed.startCutout(input.organizationId, input.id));
    }),
    export: protectedProcedure.input(orgInput.extend({ id: z.number().int(), sizes: z.array(z.enum(["vertical", "square", "wide"])).min(1).max(3) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      return ed.view(await ed.exportEdit(input.organizationId, input.id, input.sizes));
    }),
    toSienna: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const ed = await import("./employees/editor");
      await ed.toSienna(input.organizationId, input.id, ctx.user.name || ctx.user.email);
      return { success: true };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/editor")).remove(input.organizationId, input.id);
      return { success: true };
    }),
  }),

  // ==========================================
  // Simone's demo and training videos (and social "Come with me" videos)
  // ==========================================
  demo: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const dv = await import("./employees/demoVideos");
      return Promise.all(dv.list(input.organizationId).map(dv.view));
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const dv = await import("./employees/demoVideos");
      const d = dv.get(input.organizationId, input.id);
      return d ? dv.view(d) : null;
    }),
    /** Who can present, the voices, the saved Website logins, and the hours each choice uses. */
    options: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [dv, pr, hours] = await Promise.all([import("./employees/demoVideos"), import("./employees/presenters"), import("./workHours")]);
      const logins = await db.listPortalLogins(input.organizationId);
      return {
        ...(await pr.options(input.organizationId)),
        logins: logins.map((l) => ({ name: l.name, url: l.url })),
        styles: Object.entries(dv.SOCIAL_STYLES).map(([key, label]) => ({ key, label })),
        screenHoursPerMinute: hours.JOBS.edit.minutes / 60,
        avatarHoursPerMinute: hours.JOBS.video.minutes / 60,
        ready: dv.ready(),
      };
    }),
    create: protectedProcedure
      .input(
        orgInput.extend({
          ask: z.string().trim().min(1).max(4000),
          kind: z.enum(["training", "social"]),
          presenter: z.enum(["screen", "corner", "bookends"]),
          avatar: z.union([z.object({ type: z.literal("twin"), twinId: z.number().int(), lookId: z.number().int().nullable().optional() }), z.object({ type: z.literal("photo") }), z.object({ type: z.literal("cast"), castId: z.number().int() })]).nullable().optional(),
          voiceId: z.string().max(120).nullable().optional(),
          audience: z.string().max(80).optional(),
          socialStyle: z.enum(["come", "tip", "pov"]).optional(),
          loginName: z.string().max(100).nullable().optional(),
          url: z.string().max(500).nullable().optional(),
          sizes: z.array(z.enum(["wide", "vertical", "square"])).max(3).optional(),
          makeSop: z.boolean().optional(),
          fromSopId: z.number().int().nullable().optional(),
          signInEmail: z.string().max(200).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const dv = await import("./employees/demoVideos");
        const { organizationId, ...rest } = input;
        return dv.view(await dv.create(organizationId, { ...rest, by: ctx.user.name || ctx.user.email }));
      }),
    answer: protectedProcedure.input(orgInput.extend({ id: z.number().int(), option: z.string().trim().min(1).max(80) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.answer(input.organizationId, input.id, input.option));
    }),
    replan: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.replan(input.organizationId, input.id));
    }),
    /** Signing her in: the code the site sent, or the email to sign in as (kept for the next run). */
    signIn: protectedProcedure.input(orgInput.extend({ id: z.number().int(), code: z.string().max(20).nullable().optional(), email: z.string().max(200).nullable().optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(await dv.signIn(input.organizationId, input.id, { code: input.code, email: input.email }));
    }),
    saveStep: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0), do: z.string().max(300), say: z.string().max(400), expect: z.string().max(300).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.saveStep(input.organizationId, input.id, input.n, { do: input.do, say: input.say, expect: input.expect }));
    }),
    savePlanInfo: protectedProcedure.input(orgInput.extend({ id: z.number().int(), startsOn: z.string().max(400).optional(), doneWhen: z.string().max(400).optional(), intro: z.string().max(400).optional(), outro: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      const { organizationId, id, ...rest } = input;
      return dv.view(dv.savePlanInfo(organizationId, id, rest));
    }),
    record: protectedProcedure.input(orgInput.extend({ id: z.number().int(), keepGoing: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      const from = input.keepGoing ? dv.takeOf(dv.get(input.organizationId, input.id) ?? { take: "" }).steps.length : 0;
      return dv.view(await dv.record(input.organizationId, input.id, ctx.user.name || ctx.user.email, { from }));
    }),
    buildRecorded: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(await dv.buildRecorded(input.organizationId, input.id, ctx.user.name || ctx.user.email));
    }),
    redoStep: protectedProcedure.input(orgInput.extend({ id: z.number().int(), n: z.number().int().min(0) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(await dv.redoStep(input.organizationId, input.id, input.n, ctx.user.name || ctx.user.email));
    }),
    editLine: protectedProcedure.input(orgInput.extend({ id: z.number().int(), key: z.string().regex(/^(intro|outro|s\d{1,2})$/), text: z.string().trim().min(1).max(400) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.editLine(input.organizationId, input.id, input.key, input.text, ctx.user.name || ctx.user.email));
    }),
    changeLook: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int(),
          zoom: z.boolean().optional(),
          cards: z.boolean().optional(),
          logo: z.boolean().optional(),
          captions: z.object({ on: z.boolean(), position: z.enum(["bottom", "top"]) }).partial().optional(),
          music: z.object({ track: z.enum(["calm", "upbeat", "piano", "none"]), volume: z.number().int().min(0).max(60) }).partial().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const dv = await import("./employees/demoVideos");
        const { organizationId, id, ...patch } = input;
        return dv.view(dv.changeLook(organizationId, id, patch as never, ctx.user.name || ctx.user.email));
      }),
    setPublic: protectedProcedure.input(orgInput.extend({ id: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.setPublic(input.organizationId, input.id, input.on));
    }),
    setSizes: protectedProcedure.input(orgInput.extend({ id: z.number().int(), sizes: z.array(z.enum(["wide", "vertical", "square"])).min(1).max(3) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(dv.setSizes(input.organizationId, input.id, input.sizes, ctx.user.name || ctx.user.email));
    }),
    newHook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return dv.view(await dv.newHook(input.organizationId, input.id, ctx.user.name || ctx.user.email));
    }),
    versions: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      return (await dv.versions(input.organizationId, input.id, ctx.user.name || ctx.user.email)).map((d) => d.id);
    }),
    toSienna: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      const post = await dv.toSienna(input.organizationId, input.id, ctx.user.name || ctx.user.email);
      return { id: post.id };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const dv = await import("./employees/demoVideos");
      dv.remove(input.organizationId, input.id);
      return { ok: true };
    }),
  }),

  // ==========================================
  // My twin (Elena's Your avatar): the owner's own video and voice, consent, and looks
  // ==========================================
  twin: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const tw = await import("./employees/twin");
      const t = await import("./workHours");
      const name = ctx.user.name?.trim() || "";
      return { twins: tw.list(input.organizationId).map(tw.view), consentLine: tw.consentLine(name), myName: name, clipHours: (t.JOBS.clip.minutes * 2) / 60, greenHoursPerMinute: t.JOBS.green.minutes / 60 };
    }),
    setConsent: protectedProcedure.input(orgInput.extend({ id: z.number().int(), url: z.string().max(500) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return tw.view(tw.setConsent(input.organizationId, input.id, input.url));
    }),
    rename: protectedProcedure.input(orgInput.extend({ id: z.number().int(), name: z.string().trim().min(1).max(80) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return tw.view(tw.rename(input.organizationId, input.id, input.name));
    }),
    makeVoice: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return tw.view(await tw.makeVoice(input.organizationId, input.id));
    }),
    pickVoice: protectedProcedure.input(orgInput.extend({ id: z.number().int(), voiceId: z.string().max(120) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return tw.view(await tw.pickVoice(input.organizationId, input.id, input.voiceId));
    }),
    /** A short sample in the twin's voice, to hear before using it. */
    sample: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      const t = tw.get(input.organizationId, input.id);
      if (!t?.voiceId) throw new TRPCError({ code: "BAD_REQUEST", message: "Your voice isn't made yet." });
      const av = await import("./employees/avatar");
      const { storagePut } = await import("./storage");
      const buf = await av.speech(input.organizationId, t.voiceId, `Hi, I'm ${t.name}. This is how I sound in my videos. Let me show you how it works.`);
      return { url: (await storagePut(`org-${input.organizationId}/twin/sample.mp3`, buf, "audio/mpeg")).url };
    }),
    newLook: protectedProcedure
      .input(
        orgInput.extend({
          twinId: z.number().int(),
          name: z.string().max(60),
          outfit: z.enum(["keep", "describe", "photo"]),
          outfitText: z.string().max(400).nullable().optional(),
          outfitPhoto: z.string().max(500).nullable().optional(),
          background: z.object({ type: z.enum(["room", "picture", "color", "clip", "style"]), color: z.string().max(7).nullable().optional(), url: z.string().max(500).nullable().optional(), clipId: z.number().int().nullable().optional(), style: z.string().max(40).nullable().optional(), place: z.string().max(200).nullable().optional() }),
        })
      )
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "member");
        const tw = await import("./employees/twin");
        const { organizationId, twinId, ...rest } = input;
        const l = await tw.newLook(organizationId, twinId, rest);
        return { id: l.id };
      }),
    lookMinutes: protectedProcedure
      .input(orgInput.extend({ twinId: z.number().int(), outfit: z.enum(["keep", "describe", "photo"]), background: z.enum(["room", "picture", "color", "clip", "style"]) }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const tw = await import("./employees/twin");
        const t = tw.get(input.organizationId, input.twinId);
        return { minutes: t ? tw.lookMinutes(t, { outfit: input.outfit, background: { type: input.background } }) : 0 };
      }),
    retryLook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return { id: (await tw.retryLook(input.organizationId, input.id)).id };
    }),
    saveLook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      return { id: tw.saveLook(input.organizationId, input.id).id };
    }),
    removeLook: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const tw = await import("./employees/twin");
      tw.removeLook(input.organizationId, input.id);
      return { ok: true };
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "admin");
      const tw = await import("./employees/twin");
      tw.remove(input.organizationId, input.id);
      return { ok: true };
    }),
  }),

  broll: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const b = await import("./employees/broll");
      return { clips: b.listClips(input.organizationId).map(b.clipView), making: !!b.setJob(input.organizationId) };
    }),
    favorite: protectedProcedure.input(orgInput.extend({ id: z.number().int(), favorite: z.boolean() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const b = await import("./employees/broll");
      return b.clipView(b.setFavorite(input.organizationId, input.id, input.favorite));
    }),
    remove: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      (await import("./employees/broll")).removeClip(input.organizationId, input.id);
      return { success: true };
    }),
    /** Make clips: Elena plans a set and makes each one; every clip is saved here. */
    make: protectedProcedure.input(orgInput.extend({ ask: z.string().min(1).max(1000), count: z.number().int().min(1).max(10), size: z.enum(["vertical", "square", "wide"]), seconds: z.union([z.literal(5), z.literal(10)]) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "member");
      const b = await import("./employees/broll");
      const rows = await b.makeSet(input.organizationId, { ask: input.ask, count: input.count, size: input.size, seconds: input.seconds as 5 | 10, by: ctx.user.name || ctx.user.email });
      return rows.map(b.clipView);
    }),
  }),

  // ==========================================
  // Avery: inbox and calendar
  // ==========================================
  assistant: router({
    listItems: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const emails = await db.listOutboundItemsByOrg(input.organizationId, "email_draft");
      const holds = await db.listOutboundItemsByOrg(input.organizationId, "calendar_hold");
      return [...emails, ...holds];
    }),

    draftEmailReply: protectedProcedure
      .input(
        orgInput.extend({
          subject: z.string().trim().min(2).max(300),
          recipient: z.string().trim().min(3).max(300),
          context: z.string().trim().min(5).max(20_000),
          desiredOutcome: z.string().max(2000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return tasks.draftEmailReply(organizationId, rest);
      }),

    scheduleAppointmentHold: protectedProcedure
      .input(
        orgInput.extend({
          title: z.string().trim().min(2).max(255),
          date: z.string().max(40),
          time: z.string().max(40),
          attendees: z.string().max(2000),
          agenda: z.string().max(5000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return tasks.createCalendarHold(organizationId, rest);
      }),
  }),

  // ==========================================
  // Sienna: social
  // ==========================================
  social: router({
    listPosts: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listOutboundItemsByOrg(input.organizationId, "social_post");
    }),

    generatePostAndCreative: protectedProcedure
      .input(
        orgInput.extend({
          topic: z.string().trim().min(3).max(1000),
          targetPlatforms: z.array(z.enum(["linkedin", "instagram", "facebook", "x", "threads"])).min(1),
          tone: z.enum(["thought_leadership", "community_announcement", "clinical_advocacy", "event_invitation"]),
          generateImageFlag: z.boolean().default(true),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return tasks.writeSocialPost(organizationId, rest);
      }),

    /** The post editor: a new post, or changes to one (text, images, video, accounts, time). */
    savePost: protectedProcedure
      .input(
        orgInput.extend({
          itemId: z.number().int().positive().optional(),
          type: z.enum(["post", "reel"]),
          mode: z.enum(["same", "different"]),
          channels: z.array(z.string().max(30)).max(10),
          text: z.string().max(70_000),
          imageUrl: z.string().max(500).nullable(),
          imageMeta: mediaMeta.nullable(),
          variants: z.record(z.string(), z.object({ text: z.string().max(70_000), imageUrl: z.string().max(500).nullable(), imageMeta: mediaMeta.nullable().optional() })),
          videoUrl: z.string().max(500).nullable(),
          videoMeta: mediaMeta.nullable(),
          coverUrl: z.string().max(500).nullable(),
          coverMs: z.number().min(0).max(36_000_000),
          tiktok: z.object({
            privacy: z.union([z.enum(TIKTOK_PRIVACY), z.literal("")]),
            allowComment: z.boolean(),
            allowDuet: z.boolean(),
            allowStitch: z.boolean(),
            disclose: z.boolean(),
            yourBrand: z.boolean(),
            brandedContent: z.boolean(),
          }),
          date: z.string().max(20),
          time: z.string().max(20),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return social.savePost(organizationId, rest, personName(ctx.user));
      }),

    /** Dragged onto a day, or moved to another day. */
    schedule: protectedProcedure
      .input(orgInput.extend({ itemId: z.number().int().positive(), date: z.string().max(20), time: z.string().max(20).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return social.schedulePost(input.organizationId, input.itemId, input.date, input.time || null, personName(ctx.user));
      }),

    unschedule: protectedProcedure.input(orgInput.extend({ itemId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return social.unschedulePost(input.organizationId, input.itemId);
    }),

    suggestTime: protectedProcedure
      .input(orgInput.extend({ channels: z.array(z.string().max(30)).max(10), type: z.enum(["post", "reel"]), itemId: z.number().int().positive().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const chans = input.channels.filter((c): c is SocialChannel => (SOCIAL_CHANNELS as readonly string[]).includes(c));
        return social.suggestTime(input.organizationId, chans.length ? chans : ["facebook"], input.type, input.itemId);
      }),

    /** What TikTok lets this account post right now (asked each time the editor opens, as TikTok requires). */
    tiktokCreator: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      try {
        return { ok: true as const, creator: await integrations.tiktokCreator(input.organizationId) };
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message.slice(0, 200) : "TikTok did not answer" };
      }
    }),

    /** Other times: lays the same drafts on a different pattern. */
    schedulePlan: protectedProcedure
      .input(orgInput.extend({ channel: z.enum(SOCIAL_CHANNELS), itemIds: z.array(z.number().int().positive()).min(1).max(30), patternKey: z.string().max(40) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return social.planSchedule(input.organizationId, input.channel, input.itemIds.length, { patternKey: input.patternKey, itemIds: input.itemIds, writeMore: false });
      }),

    applyPlan: protectedProcedure
      .input(orgInput.extend({ rows: z.array(z.object({ itemId: z.number().int().positive(), at: z.string().max(40) })).min(1).max(30) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return social.applyPlan(input.organizationId, input.rows, personName(ctx.user));
      }),
  }),

  // ==========================================
  // Theo: blog
  // ==========================================
  blog: router({
    listArticles: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listOutboundItemsByOrg(input.organizationId, "blog_post");
    }),

    draftWordPressArticle: protectedProcedure
      .input(
        orgInput.extend({
          title: z.string().trim().min(5).max(255),
          category: z.string().max(100).default("Practice insights"),
          outlineNotes: z.string().max(5000).optional(),
          keyword: z.string().trim().max(80).optional(),
          generateBannerFlag: z.boolean().default(true),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return tasks.writeBlogArticle(organizationId, rest);
      }),
  }),

  // ==========================================
  // Connections and the approval queue
  // ==========================================
  publishing: router({
    listConnections: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await db.listConnectionsByOrg(input.organizationId)).map(publicConnection);
    }),

    /**
     * Saves connection settings. Secret values are split out and encrypted;
     * they are never returned to the browser. A connection stays "pending"
     * until the server has verified it with the provider (sending is round 2).
     */
    updateConnection: protectedProcedure
      .input(
        orgInput.extend({
          provider: z.enum(PROVIDERS),
          accountLabel: z.string().trim().min(2).max(255),
          accountHandle: z.string().max(255).optional(),
          status: z.enum(["connected", "disconnected", "pending", "error"]),
          settings: z.string().max(20_000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const existing = await db.getConnectionByProvider(input.organizationId, input.provider);

        let settings: Record<string, unknown> = {};
        try {
          settings = input.settings ? JSON.parse(input.settings) : {};
        } catch {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Connection settings were not valid JSON." });
        }
        const newSecrets: Record<string, string> = {};
        for (const key of SECRET_KEYS) {
          const value = settings[key];
          delete settings[key];
          if (typeof value === "string" && value.trim() && !/^[•*]+$/.test(value)) newSecrets[key] = value.trim();
        }
        let secretsEncrypted = existing?.secretsEncrypted ?? null;
        if (Object.keys(newSecrets).length > 0) {
          let previous: Record<string, string> = {};
          try {
            previous = decryptJson<Record<string, string>>(secretsEncrypted) ?? {};
          } catch {
            // SECRETS_KEY changed since these were saved; they cannot be read, so they are replaced.
            previous = {};
          }
          const merged = { ...previous, ...newSecrets };
          secretsEncrypted = encryptJson(merged);
        }

        const disconnect = input.status === "disconnected";
        // WordPress is checked with the site before it is saved: the address, username and application password must sign in.
        let checked = false;
        if (input.provider === "wordpress" && !disconnect) {
          const wp = await import("./wordpress");
          const site = wp.siteOf(String(settings.site ?? input.accountHandle ?? ""));
          let saved: Record<string, string> = {};
          try {
            saved = decryptJson<Record<string, string>>(secretsEncrypted) ?? {};
          } catch {
            saved = {};
          }
          const r = await wp.verify({ site, username: String(settings.username ?? ""), password: saved.appPassword ?? "" });
          if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.error });
          settings.site = site;
          settings.signedInAs = r.name;
          input.accountHandle = site.replace(/^https?:\/\//, "");
          checked = true;
        }
        const conn = await db.upsertExternalConnection({
          organizationId: input.organizationId,
          provider: input.provider,
          accountLabel: input.accountLabel,
          accountHandle: input.accountHandle || null,
          status: disconnect ? "disconnected" : checked ? "connected" : "pending",
          settings: JSON.stringify(settings),
          secretsEncrypted: disconnect ? null : secretsEncrypted,
          connectedAt: checked ? new Date() : null,
          lastCheckedAt: new Date(),
        });
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: disconnect ? "Disconnected channel" : checked ? "Connected channel" : "Saved channel settings",
          details: `${input.accountLabel} (${input.provider}).${disconnect ? " Saved secrets were deleted." : checked ? " Signed in and checked." : " Waiting for verification."}`,
        });
        return conn ? publicConnection(conn) : null;
      }),

    listApprovalQueue: protectedProcedure
      .input(orgInput.extend({ kind: z.enum(OUTBOUND_KINDS).optional() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        return db.listOutboundItemsByOrg(input.organizationId, input.kind);
      }),

    updateItem: protectedProcedure
      .input(orgInput.extend({ itemId: z.number(), title: z.string().max(255).optional(), body: z.string().max(50_000).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const item = await db.getOutboundItemForOrg(input.itemId, input.organizationId);
        if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "Outbound item not found in this organization." });
        if (item.status === "published") throw new TRPCError({ code: "BAD_REQUEST", message: "This has already gone out." });
        const { organizationId, itemId, ...data } = input;
        return db.updateOutboundItem(itemId, organizationId, data);
      }),

    approveAndDispatch: protectedProcedure
      .input(
        orgInput.extend({
          itemId: z.number(),
          // approve_only: approved, waiting for a time (Sienna's drafts). approve_for_dispatch posts now, or schedules when a later time is set.
          action: z.enum(["approve_for_dispatch", "approve_only", "request_revisions", "cancel", "retry"]),
          reviewerName: z.string().optional(), // ignored: the signed-in person is the reviewer
          notes: z.string().max(5000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const m = await requireMember(ctx, input.organizationId, "reviewer");
        const item = await db.getOutboundItemForOrg(input.itemId, input.organizationId);
        if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "Outbound item not found in this organization." });
        return (await import("./approvals")).decideItem(item, { reviewer: personName(ctx.user), role: m.role, action: input.action, notes: input.notes });
      }),

    /** Which Connect buttons work, and what each workspace has connected. */
    connectInfo: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return { apps: integrations.readyApps(), channels: await integrations.channelState(input.organizationId) };
    }),

    choosePage: protectedProcedure.input(orgInput.extend({ pageId: z.string().min(1).max(64) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const conn = await integrations.choosePage(input.organizationId, input.pageId).catch((e) => {
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : "Could not save the Page." });
      });
      return conn ? publicConnection(conn) : null;
    }),

    disconnect: protectedProcedure.input(orgInput.extend({ provider: z.enum(PROVIDERS) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      // Booked bots would still join after the key is gone: cancel them first.
      if (input.provider === "recall") await notetaker.cancelAll(input.organizationId).catch(() => null);
      await integrations.disconnect(input.organizationId, input.provider);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Disconnected account", details: input.provider });
      return { success: true };
    }),
  }),

  // ==========================================
  // Chats
  // ==========================================
  chat: router({
    working: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        return workingOn(input.organizationId, emp);
      }),

    summaries: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const { visible } = await chatVisibility(ctx, input.organizationId);
      const { screen } = await clientNamesFor(ctx, input.organizationId);
      return (await db.chatSummaries(input.organizationId, ctx.user.id, visible)).map((s) => ({ ...s, content: screen(s.content) }));
    }),

    /** The employee's chat as this person may read it: every message says who said it; what they may not read is left out. */
    list: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number() }))
      .query(async ({ ctx, input }) => {
        const { visible } = await chatVisibility(ctx, input.organizationId);
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        const { screen } = await clientNamesFor(ctx, input.organizationId);
        return (await db.listChatMessages(input.organizationId, input.employeeId, 200, visible)).map((m) => ({ ...m, content: screen(m.content) }));
      }),

    /** Presenter notes on one slide of a deck an employee made. */
    saveSlideNotes: protectedProcedure.input(orgInput.extend({ id: z.number().int(), index: z.number().int().min(0).max(300), notes: z.string().max(6000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      try {
        await (await import("./employees/talk")).setSlideNotes(input.organizationId, input.id, input.index, input.notes);
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) });
      }
      return { ok: true };
    }),
    newSlidePicture: protectedProcedure.input(orgInput.extend({ id: z.number().int(), index: z.number().int().min(0).max(300), describe: z.string().max(600).default("") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      try {
        await (await import("./employees/talk")).newSlidePicture(input.organizationId, input.id, input.index, input.describe);
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) });
      }
      return { ok: true };
    }),

    /** One slide redrawn as a graphic (Taylor's pick when no kind is given). */
    newSlideGraphic: protectedProcedure.input(orgInput.extend({ id: z.number().int(), index: z.number().int().min(0).max(300), ask: z.string().max(600).default(""), kind: z.string().max(30).default("") })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      try {
        await (await import("./employees/talk")).newSlideGraphic(input.organizationId, input.id, input.index, input.ask, input.kind);
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) });
      }
      return { ok: true };
    }),

    /** A file an employee made (a talk script, a deck), to open right in the chat. */
    fileView: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const f = db.getChatFiles(input.organizationId, [input.id])[0];
      if (!f) throw new TRPCError({ code: "NOT_FOUND", message: "That file isn't in this workspace." });
      return { id: f.id, name: f.name, url: f.fileUrl, mime: f.mime, size: f.size, text: f.text };
    }),

    markRead: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        await db.markChatRead(input.organizationId, input.employeeId, ctx.user.id);
        return { success: true };
      }),

    send: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), text: z.string().trim().max(1_500_000), attachmentIds: z.array(z.number().int()).max(10).default([]), spoken: z.boolean().default(false), replyToId: z.number().int().optional() }))
      .mutation(async ({ ctx, input }) => {
        const { viewer, visible } = await chatVisibility(ctx, input.organizationId, "member");
        // Reply on someone else's message (owners and admins): the answer is filed under that person, so they see it too.
        const quoted = input.replyToId ? await db.getChatMessage(input.organizationId, input.replyToId) : null;
        if (quoted && !threads.canSee(visible, quoted.threadUserId)) throw new TRPCError({ code: "FORBIDDEN", message: "That message is not in your view of this chat." });
        const result = await sendChatMessage({
          organizationId: input.organizationId,
          employeeId: input.employeeId,
          text: input.text,
          authorName: personName(ctx.user),
          userId: ctx.user.id,
          threadUserId: threads.fileUnder(viewer, quoted),
          visible,
          attachmentIds: input.attachmentIds,
          spoken: input.spoken,
          replyToId: input.replyToId ?? null,
        });
        await db.markChatRead(input.organizationId, input.employeeId, ctx.user.id);
        // In a one-on-one the answer is also said out loud in the employee's voice.
        let audioUrl: string | null = null;
        let voiceError: string | null = null;
        if (input.spoken && result.reply?.content) {
          const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
          // A healthcare practice's answers can carry client information: spoken only by a provider under a BAA.
          const healthcare = (await db.getOrganizationById(input.organizationId))?.orgType === "healthcare";
          const id = emp ? await huddle.speak(emp.kind, spokenText(result.reply.content), "", { clientInfo: healthcare, orgId: input.organizationId }) : null;
          audioUrl = id ? `/api/voice/audio/${id}` : null;
          voiceError = id ? null : forViewer(ctx, huddle.lastSpeechError());
        }
        const { screen } = await clientNamesFor(ctx, input.organizationId);
        return { ...result, user: result.user ? { ...result.user, content: screen(result.user.content) } : result.user, reply: result.reply ? { ...result.reply, content: screen(result.reply.content) } : result.reply, audioUrl, voiceError };
      }),

    /** Ends a one-on-one: notes and action items from the chat since it started, posted back in the chat. */
    endMeeting: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), sinceId: z.number().int().min(0), startedAt: z.number().int() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return endOneOnOne(input.organizationId, input.employeeId, { id: ctx.user.id, name: personName(ctx.user) }, { sinceId: input.sinceId, startedAt: new Date(input.startedAt) });
      }),
  }),

  // ==========================================
  // Team huddles: talk out loud with the employees
  // ==========================================
  huddle: router({
    current: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const list = db.listHuddles(input.organizationId, 5);
      const live = list.find((h) => h.status === "live");
      const last = list.find((h) => h.status === "ended");
      return { live: live ? huddle.huddleView(live) : null, last: last ? huddle.huddleView(last) : null };
    }),
    start: protectedProcedure.input(orgInput.extend({ kinds: z.array(z.string().max(30)).max(20).default([]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return huddle.huddleView(await huddle.startHuddle(input.organizationId, { id: ctx.user.id, name: personName(ctx.user) }, input.kinds));
    }),
    members: protectedProcedure.input(orgInput.extend({ id: z.number(), kinds: z.array(z.string().max(30)).min(1).max(20) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return huddle.huddleView(huddle.setMembers(input.organizationId, input.id, input.kinds)!);
    }),
    listenToken: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return huddle.listenToken();
    }),
    say: protectedProcedure.input(orgInput.extend({ id: z.number(), text: z.string().trim().min(1).max(2000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await huddle.say(input.organizationId, input.id, personName(ctx.user), input.text);
      const silent = r.replies.some((x) => !x.audioId);
      return { huddle: huddle.huddleView(r.huddle), replies: r.replies.map((x) => ({ ...x, audioUrl: x.audioId ? `/api/voice/audio/${x.audioId}` : null })), voiceError: silent ? forViewer(ctx, huddle.lastSpeechError()) : null };
    }),
    bring: protectedProcedure.input(orgInput.extend({ id: z.number(), url: z.string().trim().min(10).max(1000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      try {
        return huddle.huddleView((await huddle.bringToMeeting(input.organizationId, input.id, input.url))!);
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "The team couldn't join that meeting." });
      }
    }),
    takeOut: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return huddle.huddleView((await huddle.takeOut(input.organizationId, input.id))!);
    }),
    end: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const h = await huddle.endHuddle(input.organizationId, input.id);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Held a team huddle", details: `${huddle.linesOf(h).length} lines` });
      return huddle.huddleView(h);
    }),
  }),

  // ==========================================
  // Scheduled tasks
  // ==========================================
  tasks: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [list, employees] = await Promise.all([db.listScheduledTasks(input.organizationId), db.listEmployeesByOrg(input.organizationId)]);
      return list.map((t) => ({
        ...t,
        repeatLabel: describeRule(t),
        employeeName: employees.find((e) => e.id === t.employeeId)?.name ?? "Employee",
        employeeKind: employees.find((e) => e.id === t.employeeId)?.kind ?? "custom",
      }));
    }),

    runs: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [runs, list] = await Promise.all([db.listTaskRuns(input.organizationId), db.listScheduledTasks(input.organizationId)]);
      return runs.map((r) => ({ ...r, title: list.find((t) => t.id === r.taskId)?.title ?? "Deleted task" }));
    }),

    save: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().optional(),
          employeeId: z.number(),
          title: z.string().trim().min(2).max(200),
          instructions: z.string().trim().min(5).max(4000),
          repeat: z.enum(REPEATS),
          weekday: z.number().int().min(0).max(6).nullable().optional(),
          monthDay: z.number().int().min(1).max(28).nullable().optional(),
          time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:30"),
          onDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
          enabled: z.boolean().default(true),
          notify: z.enum(["push", "email", "chat"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        const org = await db.getOrganizationById(input.organizationId);
        const rule = { repeat: input.repeat, time: input.time, weekday: input.weekday ?? null, monthDay: input.monthDay ?? null, onDate: input.onDate ?? null };
        const next = input.enabled ? nextRun(rule, org?.timezone || "America/Chicago") : null;
        if (input.enabled && !next) throw new TRPCError({ code: "BAD_REQUEST", message: "That date and time has already passed." });
        const data = {
          employeeId: input.employeeId,
          title: input.title,
          instructions: input.instructions,
          ...rule,
          enabled: input.enabled,
          nextRunAt: next,
          ...(input.notify ? { notify: input.notify } : {}),
        };
        const saved = input.id
          ? await db.updateScheduledTask(input.id, input.organizationId, data)
          : await db.createScheduledTask({ organizationId: input.organizationId, createdBy: personName(ctx.user), ...data });
        if (!saved) throw new TRPCError({ code: "NOT_FOUND", message: "That task is not in this workspace." });
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: input.id ? "Edited task" : "Added task",
          details: `${input.title} (${describeRule(rule)}, ${emp.name})`,
        });
        return saved;
      }),

    delete: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const task = await db.getScheduledTaskForOrg(input.id, input.organizationId);
        if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "That task is not in this workspace." });
        await db.deleteScheduledTask(input.id, input.organizationId);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Deleted task", details: task.title });
        return { success: true };
      }),

    runNow: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const task = await db.getScheduledTaskForOrg(input.id, input.organizationId);
        if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "That task is not in this workspace." });
        const result = await runTaskNow(task, true);
        if (!result) throw new TRPCError({ code: "CONFLICT", message: "That task is already running." });
        return { employeeId: task.employeeId, reply: result.reply };
      }),
  }),

  // ==========================================
  // Brain
  // ==========================================
  // ==========================================
  // Kai: code changes made by Claude
  // ==========================================
  dev: router({
    repos: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return dev.repoStatus(input.organizationId);
    }),
    saveRepos: protectedProcedure
      .input(orgInput.extend({ repos: z.array(z.object({ label: z.string().max(60), repo: z.string().max(140), deploy: z.string().max(300) })).max(6) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        await dev.saveSettings(input.organizationId, input.repos);
        return dev.repoStatus(input.organizationId);
      }),
    connect: protectedProcedure.input(orgInput.extend({ repo: z.string().max(140) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return dev.connectRepo(input.organizationId, input.repo);
    }),
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listDevChanges(input.organizationId).map(dev.view);
    }),
    get: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const ch = db.getDevChange(input.id, input.organizationId);
      return ch ? dev.view(ch) : null;
    }),
    merge: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const ch = await dev.merge(input.organizationId, input.id);
      const emp = await db.getEmployeeByKind(input.organizationId, "developer");
      const deploy = emp ? dev.settingsOf(emp).repos.find((r) => r.repo === ch.repo)?.deploy ?? "" : "";
      if (emp) await db.createChatMessage({ organizationId: input.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `Merged "${ch.title}" into ${ch.label}. It goes live when you run the deploy:\n${deploy || "your usual deploy command"}` });
      return { ...dev.view(ch), deploy };
    }),
    askForChanges: protectedProcedure.input(orgInput.extend({ id: z.number().int(), notes: z.string().min(1).max(4000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return dev.view(await dev.askForChanges(input.organizationId, input.id, input.notes));
    }),
  }),

  // ==========================================
  // Brain: company history from the owner's Claude and ChatGPT exports
  // ==========================================
  history: router({
    latest: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const last = db.listHistoryImports(input.organizationId, 1)[0];
      return last ? history.view(last) : null;
    }),
    stop: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return history.view(history.stop(input.organizationId, input.id));
    }),
    removeFact: protectedProcedure.input(orgInput.extend({ id: z.number().int(), knowledgeId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return history.view(await history.removeFact(input.organizationId, input.id, input.knowledgeId));
    }),
  }),

  knowledge: router({
    list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listKnowledgeByOrg(input.organizationId);
    }),
    /** Reads the business's website and says what it found; nothing is saved until applyWebsite. */
    readWebsite: protectedProcedure.input(orgInput.extend({ url: z.string().trim().min(3).max(300) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/websiteFacts")).readWebsite(input.organizationId, input.url);
    }),
    applyWebsite: protectedProcedure.input(orgInput.extend({ website: z.string().trim().max(300), keep: z.record(z.string().max(40), z.string().max(2000)) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return (await import("./employees/websiteFacts")).applyWebsite(input.organizationId, input.website, input.keep as never);
    }),

    create: protectedProcedure
      .input(
        orgInput.extend({
          title: z.string().trim().min(2).max(255),
          category: z.enum(KNOWLEDGE_CATEGORIES),
          content: z.string().trim().min(5).max(20_000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        indexKnowledge(await db.createKnowledgeItem(input));
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Added to Brain",
          details: input.title,
        });
        return { success: true };
      }),

    update: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number(),
          title: z.string().trim().min(2).max(255).optional(),
          category: z.enum(KNOWLEDGE_CATEGORIES).optional(),
          content: z.string().trim().min(1).max(20_000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { id, organizationId, ...data } = input;
        const item = await db.updateKnowledgeItem(id, organizationId, data);
        if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "That Brain entry is not in this workspace." });
        indexKnowledge(item);
        await db.logAction({
          organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Edited Brain",
          details: item.title,
        });
        return item;
      }),

    delete: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        await db.deleteKnowledgeItem(input.id, input.organizationId);
        await db.logAction({
          organizationId: input.organizationId,
          actorType: "human_user",
          actorName: personName(ctx.user),
          action: "Removed from Brain",
          details: `Entry #${input.id}`,
        });
        return { success: true };
      }),

    addWebpage: protectedProcedure
      .input(orgInput.extend({ url: z.string().trim().min(4).max(2000), title: z.string().trim().max(255).optional(), category: z.enum(KNOWLEDGE_CATEGORIES).default("mission_profile") }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const page = await fetchWebpage(/^https?:\/\//i.test(input.url) ? input.url : `https://${input.url}`);
        if (page.text.length < 20) throw new TRPCError({ code: "BAD_REQUEST", message: "That page had no readable text." });
        const item = await db.createKnowledgeItem({
          organizationId: input.organizationId,
          kind: "webpage",
          title: (input.title || page.title).slice(0, 255),
          category: input.category,
          content: page.text,
          sourceUrl: page.url,
          chars: page.text.length,
        });
        indexKnowledge(item);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Added webpage to Brain", details: page.url });
        return item;
      }),

    uploadImage: protectedProcedure
      .input(orgInput.extend({ title: z.string().trim().min(1).max(255), note: z.string().max(2000).default(""), data: z.string().max(12_000_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const saved = await saveImage(input.organizationId, input.data);
        const item = await db.createKnowledgeItem({
          organizationId: input.organizationId,
          kind: "image",
          title: input.title,
          category: "mission_profile",
          content: input.note,
          fileUrl: saved.url,
        });
        indexKnowledge(item);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Added image to Brain", details: input.title });
        // No note typed: describe the photo so employees can pick the right one later.
        if (!input.note.trim()) void describeSaved(input.organizationId, item.id, input.data);
        return item;
      }),

    uploadDocument: protectedProcedure
      .input(
        orgInput.extend({
          title: z.string().trim().min(1).max(255),
          fileName: z.string().max(255),
          mimeType: z.string().max(100),
          category: z.enum(KNOWLEDGE_CATEGORIES).default("mission_profile"),
          data: z.string().max(14_000_000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const saved = await saveDocument(input.organizationId, input.data, input.fileName, input.mimeType);
        const item = await db.createKnowledgeItem({
          organizationId: input.organizationId,
          kind: "document",
          title: input.title,
          category: input.category,
          content: saved.text || "(No readable text was found in this file.)",
          fileUrl: saved.url,
          pages: saved.pages,
          pagesUnit: saved.unit,
          chars: saved.text.length,
          readNote: saved.note,
        });
        indexKnowledge(item);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Added document to Brain", details: input.title });
        return item;
      }),
  }),

  // ==========================================
  // Each employee's own Knowledge (files go through /api/upload/knowledge)
  // ==========================================
  employeeKnowledge: router({
    list: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number() }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        const items = await db.listEmployeeKnowledge(input.organizationId, input.employeeId);
        const apps = await db.listApplications(input.organizationId);
        return items.map((k) => ({
          ...k,
          content: k.content.slice(0, 4000),
          sections: Array.from(new Set(db.chunksOf(input.organizationId, "knowledge", k.id).map((c) => c.heading).filter((h): h is string => Boolean(h) && h !== k.title && !/^\[(Page|Slide) \d+\]$/.test(h!)))).slice(0, 12),
          usedIn: apps.filter((a) => (a.questions || "").includes(`"${k.title}"`)).map((a) => a.title).slice(0, 5),
        }));
      }),

    addText: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), title: z.string().trim().min(2).max(255), folder: z.string().max(60), content: z.string().trim().min(5).max(200_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        const item = await db.createKnowledgeItem({ organizationId: input.organizationId, employeeId: emp.id, folder: input.folder, kind: "fact", category: "mission_profile", title: input.title, content: input.content, chars: input.content.length, pages: input.content.split(/\s+/).length, pagesUnit: "words" });
        indexKnowledge(item);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: `Added to ${emp.name}'s Knowledge`, details: input.title });
        return item;
      }),

    addLink: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), url: z.string().trim().min(4).max(2000), title: z.string().trim().max(255).optional(), folder: z.string().max(60) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        const page = await fetchWebpage(/^https?:\/\//i.test(input.url) ? input.url : `https://${input.url}`);
        if (page.text.length < 20) throw new TRPCError({ code: "BAD_REQUEST", message: "That page had no readable text." });
        const item = await db.createKnowledgeItem({ organizationId: input.organizationId, employeeId: emp.id, folder: input.folder, kind: "webpage", category: "mission_profile", title: (input.title || page.title).slice(0, 255), content: page.text, sourceUrl: page.url, chars: page.text.length });
        indexKnowledge(item);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: `Added to ${emp.name}'s Knowledge`, details: page.url });
        return item;
      }),

    update: protectedProcedure
      .input(orgInput.extend({ id: z.number(), title: z.string().trim().min(2).max(255), folder: z.string().max(60) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const item = await db.getKnowledgeItem(input.id, input.organizationId);
        if (!item || !item.employeeId) throw new TRPCError({ code: "NOT_FOUND", message: "That entry is not in this workspace." });
        return db.updateKnowledgeItem(input.id, input.organizationId, { title: input.title, folder: input.folder });
      }),

    remove: protectedProcedure
      .input(orgInput.extend({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const item = await db.getKnowledgeItem(input.id, input.organizationId);
        if (!item || !item.employeeId) throw new TRPCError({ code: "NOT_FOUND", message: "That entry is not in this workspace." });
        await db.deleteKnowledgeItem(input.id, input.organizationId);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Removed from Knowledge", details: item.title });
        return { success: true };
      }),
  }),

  // ==========================================
  // My account: name, push devices, "Tell me when"
  // ==========================================
  account: router({
    /** The Claude and ChatGPT connector link for this workspace. */
    connector: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return linkFor(ctx.user.id, input.organizationId);
    }),
    newConnector: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return linkFor(ctx.user.id, input.organizationId, true);
    }),
    get: protectedProcedure.query(async ({ ctx }) => {
      const devices = await db.listPushSubscriptions([ctx.user.id]);
      const me = (await db.getUserById(ctx.user.id)) ?? ctx.user;
      return {
        name: me.name,
        avatarUrl: me.avatarUrl ?? null,
        email: me.email,
        staff: me.role === "admin",
        prefs: readPrefs(me.notifyPrefs),
        sound: readSound(me.notifyPrefs),
        events: NOTIFY_EVENTS.map((k) => ({ key: k, label: EVENT_LABELS[k] })),
        pushReady: pushReady(),
        vapidPublicKey: ENV.vapidPublicKey || null,
        devices: devices.map((d) => ({ id: d.id, device: d.device, endpoint: d.endpoint, createdAt: d.createdAt, lastSentAt: d.lastSentAt })),
      };
    }),

    savePrefs: protectedProcedure
      .input(
        z.object({
          ...Object.fromEntries(NOTIFY_EVENTS.map((k) => [k, z.object({ push: z.boolean(), email: z.boolean(), sound: z.boolean().optional() }).optional()])),
          sound: z.object({ kind: z.enum(SOUNDS), volume: z.number().int().min(0).max(100) }).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const { sound, ...events } = input as Record<string, unknown> & { sound?: SoundSettings };
        const clean = Object.fromEntries(Object.entries(events).filter(([, v]) => v)) as Partial<Prefs>;
        const me = (await db.getUserById(ctx.user.id)) ?? ctx.user;
        const before = readPrefs(me.notifyPrefs);
        const prefs = { ...before } as Prefs;
        for (const [k, v] of Object.entries(clean) as [keyof Prefs, Prefs[keyof Prefs]][]) prefs[k] = { ...before[k], ...v, sound: v.sound ?? before[k].sound };
        await db.updateUser(ctx.user.id, { notifyPrefs: JSON.stringify({ ...prefs, _sound: sound ?? readSound(me.notifyPrefs) }) });
        return prefs;
      }),

    /** The person's own unread task notices: a count for each workspace and the notices themselves. */
    taskNotices: protectedProcedure.query(async ({ ctx }) => {
      const rows = db.unreadTaskNotices(ctx.user.id);
      const names = new Map<number, string>();
      for (const id of Array.from(new Set(rows.map((r) => r.organizationId)))) names.set(id, (await db.getOrganizationById(id))?.name ?? "");
      const counts = new Map<number, number>();
      for (const r of rows) counts.set(r.organizationId, (counts.get(r.organizationId) ?? 0) + 1);
      return {
        byOrg: Array.from(counts.entries()).map(([orgId, unread]) => ({ orgId, unread })),
        notices: rows.slice(-20).map((r) => ({ id: r.id, orgId: r.organizationId, orgName: names.get(r.organizationId) ?? "", title: r.title, body: r.body, url: r.url })),
      };
    }),
    /** Opening Project Management in a workspace reads that workspace's task notices. */
    readTaskNotices: protectedProcedure.input(z.object({ organizationId: z.number().int() })).mutation(async ({ ctx, input }) => {
      db.readTaskNotices(ctx.user.id, input.organizationId);
      return { ok: true };
    }),

    /** The bell: the person's own notices from the last 30 days in every workspace, newest first, and how many are unread. */
    bell: protectedProcedure.query(async ({ ctx }) => {
      const rows = db.listUserNotices(ctx.user.id);
      const names = new Map<number, string>();
      for (const id of Array.from(new Set(rows.map((r) => r.organizationId)))) names.set(id, (await db.getOrganizationById(id))?.name ?? "");
      return {
        unread: db.countUnreadUserNotices(ctx.user.id),
        notices: rows.map((r) => ({ id: r.id, orgId: r.organizationId, orgName: names.get(r.organizationId) ?? "", title: r.title, body: r.body, url: r.url, at: r.createdAt, read: !!r.readAt })),
      };
    }),
    /** Marks one notice read (opening it), or every one (Mark All Read). Only ever the person's own. */
    bellRead: protectedProcedure.input(z.object({ id: z.number().int().positive().optional() })).mutation(async ({ ctx, input }) => {
      db.readUserNotices(ctx.user.id, input.id);
      return { ok: true };
    }),

    /** New in-app notices since the last one the app saw, for the pop-up and the sound. */
    pings: protectedProcedure.input(z.object({ after: z.number().int().min(0) })).query(async ({ ctx, input }) => {
      return pingsFor(ctx.user.id, input.after);
    }),

    subscribe: protectedProcedure
      .input(
        z.object({
          endpoint: z.string().url().max(2000),
          keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(4).max(200) }),
          device: z.string().trim().min(1).max(80),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!pushReady()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Push is not set up on the server yet." });
        if (!/^https:\/\//.test(input.endpoint)) throw new TRPCError({ code: "BAD_REQUEST", message: "That push address is not valid." });
        await db.savePushSubscription({ userId: ctx.user.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, device: input.device });
        return { success: true };
      }),

    removeDevice: protectedProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await db.deletePushSubscription(input.id, ctx.user.id);
      return { success: true };
    }),

    testPush: protectedProcedure.mutation(async ({ ctx }) => {
      const sent = await pushTo([ctx.user.id], { title: "LeadDash Employees", body: "Push notifications are on for this device.", url: "/account", tag: "test" });
      if (!sent) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No device took the test. Turn push on here first." });
      return { sent };
    }),
  }),

  // ==========================================
  // Handbook: the LeadDash base plus each workspace's additions
  // ==========================================
  handbook: router({
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId);
      const base = handbook.baseHandbook();
      const extra = handbook.additionsFor(input.organizationId);
      return {
        canEdit: m.role === "owner" || m.role === "admin",
        parts: base.map((p) => ({ key: p.key, title: p.title, lead: p.lead, sections: p.sections, ruleCount: handbook.ruleCount(p), additions: extra[p.key] ?? [] })),
      };
    }),

    saveAdditions: protectedProcedure
      .input(orgInput.extend({ partKey: z.string().max(40), rules: handbook.additionsSchema }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        blockReviewer(ctx);
        try {
          return { rules: handbook.saveAdditions(input.organizationId, input.partKey, input.rules, personName(ctx.user)) };
        } catch (err) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not save." });
        }
      }),

    base: adminProcedure.query(async () => {
      const base = handbook.baseHandbook();
      const workspaces = (await db.listAllOrganizationIds()).length;
      return {
        workspaces,
        parts: base.map((p) => ({ key: p.key, title: p.title, lead: p.lead, sections: p.sections, ruleCount: handbook.ruleCount(p), updatedBy: p.updatedBy, updatedAt: p.updatedAt })),
        playbooks: handbook.playbooks().map((p) => ({ key: p.key, kind: p.kind, title: p.title, lead: p.lead, sections: p.sections, ruleCount: handbook.ruleCount(p), updatedBy: p.updatedBy, updatedAt: p.updatedAt })),
        changes: db.listHandbookChanges(null, 100).map((c) => ({ id: c.id, part: handbook.partTitle(c.partKey), actorName: c.actorName, summary: c.summary, createdAt: c.createdAt })),
      };
    }),

    saveBase: adminProcedure
      .input(z.object({ partKey: z.string().max(40), part: handbook.partSchema }))
      .mutation(({ ctx, input }) => {
        try {
          const p = handbook.saveBasePart(input.partKey, input.part, personName(ctx.user));
          return { key: p.key };
        } catch (err) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not save." });
        }
      }),

    resetBase: adminProcedure.input(z.object({ partKey: z.string().max(40) })).mutation(({ ctx, input }) => {
      try {
        handbook.resetBasePart(input.partKey, personName(ctx.user));
        return { ok: true };
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not reset." });
      }
    }),
  }),

  // ==========================================
  // App review access (LeadDash staff only)
  // ==========================================
  review: router({
    get: adminProcedure.query(() => review.reviewView()),

    save: adminProcedure
      .input(
        z.object({
          enabled: z.boolean(),
          email: z.string().trim().email().max(320),
          endsOn: z.string().trim().max(10).nullable(),
        })
      )
      .mutation(async ({ input }) => {
        const taken = async (email: string) => {
          if (isStaffEmail(email)) return true;
          const user = await db.getUserByEmail(email);
          if (!user) return false;
          if (user.role === "admin") return true;
          const orgs = await db.listOrganizationsForUser(user.id);
          return orgs.some((o) => !review.isDemoOrg(o.id));
        };
        try {
          return await review.saveReview({ enabled: input.enabled, email: input.email, endsOn: input.endsOn || null }, taken);
        } catch (err) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "Could not save." });
        }
      }),

    newCode: adminProcedure.mutation(() => review.newReviewCode()),
  }),

  // ==========================================
  // Onboarding (every employee)
  // ==========================================
  // ==========================================
  // Sales: Riley, Jada, Malik
  // ==========================================
  sales: router({
    settings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const { settings } = await sales.salesSettings(input.organizationId);
      const google = (await db.getConnectionByProvider(input.organizationId, "google_workspace"))?.status === "connected";
      const { token, ...rest } = settings;
      return { ...rest, links: sales.salesLinks(token), google };
    }),

    saveSettings: protectedProcedure
      .input(
        orgInput.extend({
          sells: z.enum(["software", "therapy"]).optional(),
          target: z.string().max(500).optional(),
          area: z.string().max(200).optional(),
          repeat: z.enum(sales.REPEATS).optional(),
          count: z.number().int().min(10).max(100).optional(),
          meetingMinutes: z.number().int().optional(),
          hoursFrom: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          hoursTo: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
          linkedin: z.object({ on: z.boolean(), when: z.enum(["next_day", "same_day"]), note: z.boolean() }).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        const saved = await sales.saveSalesSettings(organizationId, rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved sales settings", details: rest.target !== undefined || rest.area !== undefined || rest.repeat ? `Riley finds: ${saved.target || "not set"}; area: ${saved.area || "not set"}; repeat: ${sales.repeatText(saved.repeat, saved.count)}` : saved.sells === "therapy" ? "New leads are people seeking care" : "New leads are businesses" });
        return { ok: true };
      }),

    prospects: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listProspects(input.organizationId);
    }),

    startOutreach: protectedProcedure.input(orgInput.extend({ ids: z.array(z.number().int().positive()).min(1).max(30) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const ps = (await Promise.all(input.ids.map((id) => db.getProspect(id, input.organizationId)))).filter(Boolean);
      if (ps.some((p) => !p!.email)) throw new TRPCError({ code: "BAD_REQUEST", message: "Riley did not find an email for this one. Add it before starting outreach." });
      const n = await sales.passToOutreach(input.organizationId, input.ids);
      return { passed: n };
    }),

    updateProspect: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().positive(), contactName: z.string().max(160).optional(), email: z.string().max(200).optional(), phone: z.string().max(40).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const p = await db.getProspect(input.id, input.organizationId);
        if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "That prospect is not in this workspace." });
        if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a valid email." });
        return db.updateProspect(p.id, input.organizationId, { contactName: input.contactName?.trim() || p.contactName, email: input.email?.trim() || p.email, phone: input.phone?.trim() || p.phone });
      }),

    notFit: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.skipProspect(input.organizationId, input.id);
    }),

    sequences: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return sales.listSequences(input.organizationId);
    }),

    linkedin: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return sales.listLinkedIn(input.organizationId);
    }),

    linkedinAction: protectedProcedure.input(orgInput.extend({ prospectId: z.number().int().positive(), action: z.enum(["done", "skip"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.linkedinAction(input.organizationId, input.prospectId, input.action);
    }),

    linkedinNote: protectedProcedure.input(orgInput.extend({ prospectId: z.number().int().positive(), note: z.string().max(400) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.updateLinkedInNote(input.organizationId, input.prospectId, input.note);
    }),

    approveSequence: protectedProcedure.input(orgInput.extend({ sequence: z.string().max(40) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "reviewer");
      const n = await sales.approveSequence(input.organizationId, input.sequence, personName(ctx.user));
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved an email sequence", details: `${n} emails scheduled.` });
      return { approved: n };
    }),

    updateStep: protectedProcedure
      .input(orgInput.extend({ itemId: z.number().int().positive(), title: z.string().min(1).max(255), body: z.string().min(1).max(20_000) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return sales.updateStep(input.organizationId, input.itemId, input.title, input.body);
      }),

    stop: protectedProcedure.input(orgInput.extend({ prospectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.skipProspect(input.organizationId, input.prospectId);
    }),

    replied: protectedProcedure.input(orgInput.extend({ prospectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.markReplied(input.organizationId, input.prospectId);
    }),

    leads: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const leads = await db.listLeads(input.organizationId);
      const replies = await db.listOutboundItemsByOrg(input.organizationId, "lead_reply");
      return leads.map((l) => {
        const meta = (() => {
          try {
            return JSON.parse(l.meta || "{}");
          } catch {
            return {};
          }
        })();
        const reply = replies.find((r) => r.id === meta.replyItemId) ?? null;
        return { ...l, reply: reply ? { id: reply.id, title: reply.title, body: reply.body, status: reply.status, publishedAt: reply.publishedAt, scheduledFor: reply.scheduledFor } : null, eventUrl: meta.eventUrl ?? null };
      });
    }),

    closeLead: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return sales.closeLead(input.organizationId, input.id);
    }),
  }),

  // ==========================================
  // Team: Activity across employees
  // ==========================================
  // ==========================================
  // Nora (Projects): launches
  // ==========================================
  projects: router({
    launches: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return projects.projectsOverview(input.organizationId);
    }),
    saveProject: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().positive().optional(), name: z.string().max(120), brief: z.string().max(2000).optional(), launchDate: z.string().max(10).nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        const l = await projects.saveProject(organizationId, rest, personName(ctx.user));
        return { id: l.id, name: l.name };
      }),
    moveTask: protectedProcedure.input(orgInput.extend({ taskId: z.number().int().positive(), launchId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await projects.moveTask(input.organizationId, input.taskId, input.launchId);
      return { ok: true };
    }),
    launch: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return projects.launchView(input.organizationId, input.id);
    }),
    owners: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const emps = (await db.listEmployeesByOrg(input.organizationId)).filter((e) => e.kind !== "projects" && e.kind !== "coo");
      const people = (await db.listMembers(input.organizationId)).map((m) => m.name || m.email);
      return [...people, ...emps.map((e) => e.name)];
    }),
    approvePlan: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return projects.approvePlan(input.organizationId, input.id, personName(ctx.user));
    }),
    dropLaunch: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return projects.dropLaunch(input.organizationId, input.id);
    }),
    markTask: protectedProcedure.input(orgInput.extend({ taskId: z.number().int().positive(), done: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return projects.markTaskDone(input.organizationId, input.taskId, input.done);
    }),
    updateTask: protectedProcedure
      .input(orgInput.extend({ taskId: z.number().int().positive(), title: z.string().max(200).optional(), details: z.string().max(2000).optional(), owner: z.string().max(120).optional(), due: z.string().max(10).optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, taskId, ...rest } = input;
        return projects.updateTask(organizationId, taskId, rest);
      }),
    saveKpi: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().positive().optional(), launchId: z.number().int().positive(), name: z.string().min(1).max(120), target: z.number().min(0).max(1_000_000), by: z.string().max(10), source: z.enum(KPI_SOURCES), manualValue: z.number().min(0).max(1_000_000).nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, ...rest } = input;
        return projects.saveKpi(organizationId, rest);
      }),
    removeKpi: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await db.deleteKpi(input.id, input.organizationId);
      return { ok: true };
    }),
    sendReport: protectedProcedure.input(orgInput.extend({ launchId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return projects.weeklyReport(input.organizationId, input.launchId);
    }),
    settings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const { ops } = await opsFor(input.organizationId);
      return { checkTime: ops.checkTime, reportDay: ops.reportDay };
    }),
    saveSettings: protectedProcedure.input(orgInput.extend({ checkTime: z.enum(["07:30", "08:30", "09:30"]), reportDay: z.union([z.literal(1), z.literal(5)]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      await saveOps(input.organizationId, { checkTime: input.checkTime, reportDay: input.reportDay });
      return { ok: true };
    }),
  }),

  // ==========================================
  // Simone (COO): meetings and the scorecard
  // ==========================================
  coo: router({
    meetings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return coo.meetingsView(input.organizationId);
    }),
    meeting: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const v = await coo.meetingsView(input.organizationId);
      const m = [...v.upcoming, ...v.past].find((x) => x.id === input.id);
      if (m) return m;
      const raw = await db.getMeeting(input.id, input.organizationId);
      if (!raw) throw new TRPCError({ code: "NOT_FOUND", message: "That meeting is not in this workspace." });
      return { ...raw, state: "cancelled" as const, attendees: JSON.parse(raw.attendees || "[]") as coo.Attendee[], updatesFrom: JSON.parse(raw.updatesFrom || "[]") as string[], agenda: JSON.parse(raw.agenda || "[]") as coo.AgendaItem[], actionItems: JSON.parse(raw.actionItems || "[]") as coo.ActionItem[] };
    }),
    sendInvite: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const m = await db.getMeeting(input.id, input.organizationId);
      if (m && !m.agenda) await coo.buildAgenda(input.organizationId, m.id);
      return coo.sendInvite(input.organizationId, input.id, personName(ctx.user));
    }),
    rebuildAgenda: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coo.buildAgenda(input.organizationId, input.id);
    }),
    editMeeting: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int().positive(),
          title: z.string().max(160).optional(),
          date: z.string().max(10).optional(),
          time: z.string().max(5).optional(),
          minutes: z.number().int().optional(),
          attendees: z.array(z.string().max(200)).max(30).optional(),
          agenda: z.array(z.object({ item: z.string().max(200), who: z.string().max(120), minutes: z.number().int().min(1).max(120) })).max(12).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        return coo.editMeeting(organizationId, id, rest);
      }),
    cancelMeeting: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coo.cancelMeeting(input.organizationId, input.id);
    }),
    saveNotes: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive(), notes: z.string().min(1).max(30_000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coo.saveNotes(input.organizationId, input.id, input.notes);
    }),
    sendItems: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coo.sendItems(input.organizationId, input.id);
    }),
    sendRecap: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return coo.sendRecap(input.organizationId, input.id, personName(ctx.user));
    }),
    settings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const { ops } = await opsFor(input.organizationId);
      const people = (await db.listMembers(input.organizationId)).map((m) => ({ name: m.name || m.email, email: m.email }));
      const emps = (await db.listEmployeesByOrg(input.organizationId)).filter((e) => e.kind !== "coo").map((e) => ({ kind: e.kind, name: e.name }));
      const conn = async (p: "zoom" | "google_workspace") => (await db.getConnectionByProvider(input.organizationId, p))?.status === "connected";
      return { meetingLink: ops.meetingLink, recurring: ops.recurring, agendaWhen: ops.agendaWhen, afterMeeting: ops.afterMeeting, people, employees: emps, zoom: await conn("zoom"), google: await conn("google_workspace"), minutes: [...MEETING_MINUTES] };
    }),
    saveSettings: protectedProcedure
      .input(
        orgInput.extend({
          meetingLink: z.enum(["meet", "zoom"]),
          agendaWhen: z.enum(["day_before", "morning_of"]),
          afterMeeting: z.enum(["notes", "zoom"]),
          recurring: z.array(z.object({ id: z.string().max(20), name: z.string().min(1).max(120), day: z.number().int().min(0).max(6), time: z.string().regex(/^\d{2}:\d{2}$/), minutes: z.number().int(), attendees: z.array(z.string().max(200)).max(30), updatesFrom: z.array(z.string().max(30)).max(20) })).max(12),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        if (rest.meetingLink === "zoom" && (await db.getConnectionByProvider(organizationId, "zoom"))?.status !== "connected") throw new TRPCError({ code: "BAD_REQUEST", message: "Connect Zoom on Integrations first, or keep Google Meet." });
        const saved = await saveOps(organizationId, rest);
        // Upcoming drafts follow the new choices; invites already sent stay as they are.
        for (const m of (await db.listMeetings(organizationId)).filter((m) => m.status === "draft" && new Date(m.startsAt) > new Date() && m.seriesId)) {
          const s = saved.recurring.find((r) => r.id === m.seriesId);
          if (!s) await db.updateMeeting(m.id, organizationId, { status: "cancelled" });
          else await db.updateMeeting(m.id, organizationId, { linkKind: saved.meetingLink });
        }
        await coo.ensureMeetings(organizationId);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved meeting settings", details: `${saved.recurring.length} repeating meetings` });
        return { ok: true };
      }),

    // Sitting in on meetings (Recall.ai)
    notetaker: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return notetaker.notetakerView(input.organizationId);
    }),
    notes: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return notetaker.notesOne(input.organizationId, input.id);
    }),
    transcript: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return notetaker.transcriptOf(input.organizationId, input.id);
    }),
    notetakerSettings: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return notetaker.notetakerSettings(input.organizationId);
    }),
    saveNotetaker: protectedProcedure
      .input(
        orgInput.extend({
          joins: z.enum(["mine", "any", "picked"]),
          skipWords: z.string().max(500),
          botName: z.string().max(60),
          notesTo: z.enum(["me", "everyone"]),
          keep: z.enum(["delete", "7", "30"]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        const saved = await notetaker.saveNotetaker(organizationId, rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Saved notetaker settings", details: rest.joins === "any" ? "Joins every meeting with a link" : rest.joins === "picked" ? "Joins meetings you turn on" : "Joins the meetings you set up" });
        return saved;
      }),
    setJoin: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive(), choice: z.enum(["join", "skip"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return notetaker.setChoice(input.organizationId, input.id, input.choice);
    }),
    refreshCalendar: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      if (!(await integrations.recallConnected(input.organizationId))) throw new TRPCError({ code: "BAD_REQUEST", message: "Meeting notes aren't set up on this server yet." });
      await notetaker.syncCalendar(input.organizationId, new Date(), true);
      return { ok: true };
    }),
    editNotes: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().int().positive(),
          summary: z.string().max(2000),
          decisions: z.array(z.string().max(300)).max(15),
          questions: z.array(z.string().max(300)).max(15),
          items: z.array(z.object({ text: z.string().max(200), owner: z.string().max(60), due: z.string().max(10) })).max(25),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        return notetaker.editNotes(organizationId, id, rest);
      }),
    sendNotesItems: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return notetaker.sendItems(input.organizationId, input.id);
    }),
    sendNotesRecap: protectedProcedure.input(orgInput.extend({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return notetaker.sendRecap(input.organizationId, input.id, { name: personName(ctx.user), email: ctx.user.email });
    }),
  }),

  team: router({
    activity: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return db.listActivity(input.organizationId, 200);
    }),
  }),

  /** Voices: whose voices the employees speak with, a Play for every option, and what each costs. */
  voices: router({
    options: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const v = await huddle.voiceOptions(input.organizationId);
      // The providers and what they cost LeadDash are its trade secret: only LeadDash staff get them.
      // A workspace sees its levels (Standard, Premium) at its own price and its own month.
      if (ctx.user.role === "admin") return v;
      return { ...v, prices: huddle.CUSTOMER_PRICES, usage: huddle.usageFor(input.organizationId, false), backup: [] as huddle.VoiceProvider[], elevenError: v.elevenError ? "unavailable" : v.elevenError };
    }),
    setProvider: protectedProcedure.input(orgInput.extend({ setting: z.enum(["auto", "local", "elevenlabs", "openai"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed the voice provider", details: input.setting });
      return huddle.setProvider(input.organizationId, input.setting);
    }),
    setEmployee: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number().int(), choice: z.object({ provider: z.enum(["local", "elevenlabs", "openai"]), voiceId: z.string().min(1).max(120), voiceName: z.string().max(120) }).nullable() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        return huddle.setEmployeeVoice(input.organizationId, input.employeeId, input.choice);
      }),
    /** The voices tried when the main one fails. LeadDash staff only, since it names the providers. */
    setBackup: protectedProcedure.input(orgInput.extend({ order: z.array(z.enum(["local", "elevenlabs", "openai"])).max(2) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      if (ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Only LeadDash staff set the backup voices." });
      await huddle.setBackup(input.organizationId, input.order);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed the backup voices", details: input.order.join(", ") || "none" });
      return huddle.voiceOptions(input.organizationId);
    }),
    /** A sample line in a voice; the result plays from /api/voice/audio/:id. */
    preview: protectedProcedure
      .input(orgInput.extend({ provider: z.enum(["local", "elevenlabs", "openai"]), voiceId: z.string().min(1).max(120), employeeId: z.number().int().optional() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const emp = input.employeeId ? await db.getEmployeeForOrg(input.employeeId, input.organizationId) : null;
        const id = await huddle.previewVoice(input.organizationId, input.provider, input.voiceId, { name: emp?.name ?? "Simone", roleTitle: emp?.roleTitle ?? "Chief Operating Officer" });
        return { audioUrl: `/api/voice/audio/${id}` };
      }),
  }),

  /** A workspace's own ElevenLabs account, for its own (cloned) voices. LeadDash's own workspaces use the server's account. */
  elevenlabs: router({
    get: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./elevenlabs")).view(input.organizationId);
    }),
    connect: protectedProcedure.input(orgInput.extend({ apiKey: z.string().min(1).max(200) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const r = await (await import("./elevenlabs")).connect(input.organizationId, input.apiKey);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Connected ElevenLabs", details: `Key checked with ElevenLabs and saved encrypted. ${r.voices} voices.` });
      return r;
    }),
    disconnect: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const r = await (await import("./elevenlabs")).disconnect(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Disconnected ElevenLabs", details: "Back to the standard voices." });
      return r;
    }),
  }),

  /** Set up your team, once: the business, who starts first, say hello. */
  setup: router({
    get: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/setup")).setupView(input.organizationId);
    }),
    saveBusiness: protectedProcedure
      .input(orgInput.extend({ website: z.string().trim().max(300), description: z.string().trim().max(2000), audience: z.string().trim().max(2000), bookingLink: z.string().trim().max(600), brandColors: z.string().trim().max(300), tone: z.string().trim().max(300) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const { organizationId, ...rest } = input;
        return (await import("./employees/setup")).saveBusiness(organizationId, rest);
      }),
    pickTeam: protectedProcedure.input(orgInput.extend({ employeeIds: z.array(z.number().int()).max(50) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      return (await import("./employees/setup")).pickTeam(input.organizationId, input.employeeIds);
    }),
    finish: protectedProcedure.input(orgInput.extend({ skipped: z.boolean().default(false), bench: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: input.skipped ? "Skipped team setup" : "Finished team setup", details: "" });
      return (await import("./employees/setup")).finishSetup(input.organizationId, personName(ctx.user), input.skipped, input.bench);
    }),
  }),

  // ==========================================
  // The bench: read a bio, interview, bring on
  // ==========================================
  training: router({
    /** My Learning: the courses I take (managers see every course), with my progress on each. */
    home: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const manage = RANK[m.role] >= RANK.admin;
      const all = tr.courses(input.organizationId);
      const mine = all.filter((c) => manage || c.trainerUserId === ctx.user.id || tr.isEnrolled(input.organizationId, c.id, ctx.user.id));
      const members = await db.listMembers(input.organizationId);
      const nameOf = (id: number | null) => {
        const u = members.find((x) => x.userId === id);
        return u ? u.name || u.email : "";
      };
      const sopRows = db.sops.list(input.organizationId);
      const docsOf = (c: (typeof all)[number]) => tr.sopIdsOf(c).map((id) => sopRows.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x && x.status !== "retired").map((x) => ({ id: x.id, title: x.title }));
      return {
        // Courses anyone may join that this person is not in yet.
        catalog: all.filter((c) => c.openEnroll && !mine.includes(c)).map((c) => ({ id: c.id, title: c.title, blurb: c.blurb, word: c.word || c.title, color: c.color, modules: tr.modules(input.organizationId, c.id).length })),
        docs: Object.fromEntries(mine.map((c) => [c.id, docsOf(c)])) as Record<number, { id: number; title: string }[]>,
        open: Object.fromEntries(mine.map((c) => [c.id, c.openEnroll])) as Record<number, boolean>,
        canManage: manage,
        // Who can be enrolled, and who is in each course now. Managers only.
        people: manage ? members.map((u) => ({ userId: u.userId, name: u.name || u.email })) : [],
        learnerIds: (manage ? Object.fromEntries(mine.map((c) => [c.id, tr.enrolled(input.organizationId, c.id)])) : {}) as Record<number, number[]>,
        firstName: (ctx.user.name || "").split(" ")[0] || "",
        courses: mine.map((c) => ({ ...tr.courseView(input.organizationId, c, ctx.user.id), trainerName: nameOf(c.trainerUserId), enrolled: tr.isEnrolled(input.organizationId, c.id, ctx.user.id), canSign: manage || c.trainerUserId === ctx.user.id, learners: tr.enrolled(input.organizationId, c.id).length })),
      };
    }),
    /** One lesson: the module, my standing on it, and the course outline beside it. */
    lesson: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int() })).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const mod = tr.moduleById(input.organizationId, input.moduleId);
      const c = mod && tr.course(input.organizationId, mod.courseId);
      if (!mod || !c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That lesson is gone." });
      const manage = RANK[m.role] >= RANK.admin;
      if (!manage && c.trainerUserId !== ctx.user.id && !tr.isEnrolled(input.organizationId, c.id, ctx.user.id)) throw new TRPCError({ code: "FORBIDDEN", message: "You are not in this course." });
      const view = tr.courseView(input.organizationId, c, ctx.user.id);
      const row = view.modules.find((x) => x.id === mod.id)!;
      const quiz = tr.quizOf(mod);
      const coach = (await db.listEmployeesByOrg(input.organizationId)).find((e) => e.kind === "hiring" && e.status !== "paused");
      const i = view.modules.findIndex((x) => x.id === mod.id);
      return {
        course: { id: c.id, title: c.title, total: view.total, done: view.done, percent: view.percent },
        outline: view.modules.map((x) => ({ id: x.id, number: x.number, title: x.title, complete: x.complete })),
        module: { id: mod.id, number: row.number, title: mod.title, summary: mod.summary, videoUrl: mod.videoUrl, steps: tr.stepsOf(mod), practice: mod.practice, quiz: quiz ? { question: quiz.question, options: quiz.options } : null, call: await (async () => { const pc = await import("./work/practiceCalls"); return pc.shown(pc.setupFor(mod)); })() },
        mine: { lessonDone: row.lessonDone, quizPassed: row.quizPassed, complete: row.complete, practiceText: row.practiceText, practiceAt: row.practiceAt, stage: row.stage },
        exercise: await (async () => {
          const ex = await import("./work/exercise");
          const x = ex.exerciseOf(mod);
          return x ? { screen: ex.screenOf(x), ...ex.standing(input.organizationId, mod.id, ctx.user.id) } : null;
        })(),
        nextModuleId: view.modules[i + 1]?.id ?? null,
        coach: coach ? { id: coach.id, name: coach.name, kind: coach.kind } : null,
      };
    }),
    markLesson: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      if (!tr.moduleById(input.organizationId, input.moduleId)) throw new TRPCError({ code: "NOT_FOUND", message: "That lesson is gone." });
      tr.markLesson(input.organizationId, input.moduleId, ctx.user.id);
      return { ok: true };
    }),
    answer: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int(), choice: z.number().int().min(0).max(9) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const mod = tr.moduleById(input.organizationId, input.moduleId);
      if (!mod) throw new TRPCError({ code: "NOT_FOUND", message: "That lesson is gone." });
      return tr.answerQuiz(input.organizationId, mod, ctx.user.id, input.choice);
    }),
    practice: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int(), text: z.string().trim().min(1).max(4000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      if (!tr.moduleById(input.organizationId, input.moduleId)) throw new TRPCError({ code: "NOT_FOUND", message: "That lesson is gone." });
      tr.submitPractice(input.organizationId, input.moduleId, ctx.user.id, input.text);
      return { ok: true };
    }),
    /** The skill path for one course: my own, or everyone's for the trainer and managers. */
    /** Everything the course editor needs: the course, its modules in full, and who is in it. */
    edit: protectedProcedure.input(orgInput.extend({ courseId: z.number().int() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      const members = await db.listMembers(input.organizationId);
      const inCourse = tr.enrolled(input.organizationId, c.id);
      const pc = await import("./work/practiceCalls");
      return {
        course: { id: c.id, title: c.title, blurb: c.blurb, word: c.word, color: c.color, trainerUserId: c.trainerUserId, openEnroll: c.openEnroll, sopIds: tr.sopIdsOf(c) },
        sops: db.sops.list(input.organizationId).filter((x) => x.status !== "retired").map((x) => ({ id: x.id, title: x.title })),
        modules: tr.modules(input.organizationId, c.id).map((x, i) => ({ id: x.id, number: i + 1, title: x.title, summary: x.summary, videoUrl: x.videoUrl, steps: tr.stepsOf(x), quiz: tr.quizOf(x), practice: x.practice, call: pc.setupOf(x) })),
        people: members.map((u) => ({ userId: u.userId, name: u.name || u.email, enrolled: inCourse.includes(u.userId) })),
      };
    }),
    saveCourse: protectedProcedure
      .input(orgInput.extend({ id: z.number().int().optional(), title: z.string().trim().min(1).max(120), blurb: z.string().trim().max(240), word: z.string().trim().max(24), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), trainerUserId: z.number().int().nullable() }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const tr = await import("./work/training");
        const { organizationId, id, ...rest } = input;
        if (id) {
          if (!tr.course(organizationId, id)) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
          tr.saveCourse(organizationId, id, rest);
          return { id };
        }
        return { id: tr.createCourse(organizationId, rest, ctx.user.name || ctx.user.email).id };
      }),
    archiveCourse: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./work/training")).archiveCourse(input.organizationId, input.id);
      return { ok: true };
    }),
    /** Time on a lesson and video played, sent in short beats while the lesson is open. */
    time: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int(), seconds: z.number().min(0).max(60), watch: z.number().min(0).max(60) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const mod = tr.moduleById(input.organizationId, input.moduleId);
      // Only a person taking the course builds up time; a manager previewing does not.
      if (!mod || !tr.isEnrolled(input.organizationId, mod.courseId, ctx.user.id)) return { ok: false };
      tr.addTime(input.organizationId, mod.id, ctx.user.id, input.seconds, input.watch);
      return { ok: true };
    }),
    /** A course anyone may join: the person enrolls themselves. */
    enrollSelf: protectedProcedure.input(orgInput.extend({ courseId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived || !c.openEnroll) throw new TRPCError({ code: "FORBIDDEN", message: "That course is by assignment only." });
      tr.setEnrolled(input.organizationId, c.id, ctx.user.id, true);
      return { ok: true };
    }),
    setAccess: protectedProcedure.input(orgInput.extend({ id: z.number().int(), openEnroll: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      if (!tr.course(input.organizationId, input.id)) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      tr.setAccess(input.organizationId, input.id, input.openEnroll);
      return { ok: true };
    }),
    /** The SOPs shown as a course's documents. Only SOPs from this workspace can be attached. */
    setDocs: protectedProcedure.input(orgInput.extend({ id: z.number().int(), sopIds: z.array(z.number().int()).max(60) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      if (!tr.course(input.organizationId, input.id)) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      const here = new Set(db.sops.list(input.organizationId).map((x) => x.id));
      tr.setDocs(input.organizationId, input.id, input.sopIds.filter((id) => here.has(id)));
      return { ok: true };
    }),
    /** The course report: what each learner went through, their time, video watched and quick check scores. */
    report: protectedProcedure.input(orgInput.extend({ courseId: z.number().int() })).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      if (RANK[m.role] < RANK.admin && c.trainerUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Only the trainer and admins see this report." });
      return tr.report(input.organizationId, c);
    }),
    // Import: a file of courses (with their modules) and SOPs, loaded in one go. SOPs arrive as drafts in the Handbook.
    importFile: protectedProcedure
      .input(
        orgInput.extend({
          courses: z
            .array(
              z.object({
                title: z.string().trim().min(1).max(120),
                blurb: z.string().max(600).default(""),
                word: z.string().max(24).default(""),
                color: z.string().max(9).default("#0d3b2e"),
                modules: z
                  .array(
                    z.object({
                      title: z.string().trim().min(1).max(160),
                      summary: z.string().max(2000).default(""),
                      videoUrl: z.string().max(600).default(""),
                      steps: z.array(z.string().max(1000)).max(30).default([]),
                      quiz: z.object({ question: z.string().max(400), options: z.array(z.string().max(300)).min(2).max(6), answer: z.number().int().min(0).max(5), right: z.string().max(400).default("Correct."), wrong: z.string().max(400).default("Not quite. Read the steps again.") }).nullable().default(null),
                      practice: z.string().max(2000).default(""),
                    })
                  )
                  .max(60),
              })
            )
            .max(20)
            .default([]),
          sops: z
            .array(z.object({ title: z.string().trim().min(1).max(160), area: z.enum(SOP_AREAS).default("front_desk"), follows: z.string().max(300).default(""), when: z.string().max(300).default(""), steps: z.array(z.object({ title: z.string().max(240), detail: z.string().max(2000).default("") })).max(60) }))
            .max(60)
            .default([]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const tr = await import("./work/training");
        const sopsMod = await import("./employees/sops");
        const by = ctx.user.name || ctx.user.email;
        for (const c of input.courses) {
          for (const m of c.modules) if (m.quiz && m.quiz.answer >= m.quiz.options.length) throw new TRPCError({ code: "BAD_REQUEST", message: `The quick check in "${m.title}" points at an answer that is not there.` });
        }
        const courseIds: number[] = [];
        for (const c of input.courses) {
          const made = tr.createCourse(input.organizationId, { title: c.title, blurb: c.blurb, word: c.word, color: c.color, trainerUserId: ctx.user.id }, by);
          for (const m of c.modules) tr.addModule(input.organizationId, made.id, m);
          courseIds.push(made.id);
        }
        for (const sp of input.sops) sopsMod.create(input.organizationId, { title: sp.title, area: sp.area, follows: sp.follows, when: sp.when, steps: sp.steps.map((x) => ({ title: x.title, detail: x.detail, imageUrl: null })) }, by, { kind: "manual", note: "Imported with Training" });
        return { courses: courseIds.length, sops: input.sops.length, courseIds };
      }),
    addStarter: protectedProcedure.input(orgInput).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      const id = tr.addStarter(input.organizationId, ctx.user.name || ctx.user.email, ctx.user.id).id;
      (await import("./work/exercise")).addBuiltIn(input.organizationId, id);
      return { id };
    }),
    saveModule: protectedProcedure
      .input(
        orgInput.extend({
          courseId: z.number().int(),
          id: z.number().int().optional(),
          title: z.string().trim().min(1).max(160),
          summary: z.string().trim().max(200),
          videoUrl: z.string().trim().max(500),
          steps: z.array(z.string().max(400)).max(30),
          quiz: z.object({ question: z.string().trim().min(1).max(400), options: z.array(z.string().trim().min(1).max(200)).min(2).max(6), answer: z.number().int().min(0).max(5), right: z.string().trim().max(300), wrong: z.string().trim().max(300) }).nullable(),
          practice: z.string().trim().max(1000),
          // The spoken practice call. Left out: unchanged. null: the lesson has none.
          call: z
            .object({ prospect: z.string().trim().min(1).max(200), situation: z.string().trim().max(600), goal: z.string().trim().min(1).max(200), skills: z.array(z.string().trim().min(1).max(80)).min(1).max(8), minutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20)]), passing: z.number().int().min(1).max(100), voice: z.enum(["woman", "man"]) })
            .nullable()
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const tr = await import("./work/training");
        const { organizationId, courseId, id, ...rest } = input;
        if (!tr.course(organizationId, courseId)) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
        if (rest.quiz && rest.quiz.answer >= rest.quiz.options.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick which answer is right." });
        if (id) {
          const mod = tr.moduleById(organizationId, id);
          if (!mod || mod.courseId !== courseId) throw new TRPCError({ code: "NOT_FOUND", message: "That module is gone." });
          tr.saveModule(organizationId, id, rest);
          return { id };
        }
        return { id: tr.addModule(organizationId, courseId, rest).id };
      }),
    removeModule: protectedProcedure.input(orgInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./work/training")).removeModule(input.organizationId, input.id);
      return { ok: true };
    }),
    moveModule: protectedProcedure.input(orgInput.extend({ id: z.number().int(), dir: z.union([z.literal(-1), z.literal(1)]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      (await import("./work/training")).moveModule(input.organizationId, input.id, input.dir);
      return { ok: true };
    }),
    /** Practice call: the learner starts a spoken call with the lesson's made-up prospect. */
    callStart: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const mod = await lessonFor(ctx, input.organizationId, input.moduleId);
      const pc = await import("./work/practiceCalls");
      try {
        return await pc.start(input.organizationId, mod, ctx.user.id);
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "The call did not start." });
      }
    }),
    /** What the learner just said, as text. The prospect answers. Only the person who started the call can add to it. */
    callTurn: protectedProcedure.input(orgInput.extend({ callId: z.number().int(), text: z.string().trim().min(1).max(2000), at: z.number().min(0).max(7200) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const pc = await import("./work/practiceCalls");
      const c = pc.callById(input.organizationId, input.callId);
      if (!c || c.userId !== ctx.user.id) throw new TRPCError({ code: "NOT_FOUND", message: "That call is gone." });
      try {
        return await pc.turn(c, input.text, input.at);
      } catch (err) {
        throw new TRPCError({ code: "BAD_REQUEST", message: err instanceof Error ? err.message : "The prospect did not answer. Try again." });
      }
    }),
    /** One sentence of the prospect's last line as speech, for the person on the call. */
    callVoice: protectedProcedure.input(orgInput.extend({ callId: z.number().int(), text: z.string().trim().min(1).max(700) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const pc = await import("./work/practiceCalls");
      const c = pc.callById(input.organizationId, input.callId);
      if (!c || c.userId !== ctx.user.id) throw new TRPCError({ code: "NOT_FOUND", message: "That call is gone." });
      return pc.voice(c, input.text);
    }),
    callEnd: protectedProcedure.input(orgInput.extend({ callId: z.number().int(), talkSeconds: z.number().min(0).max(7200), longestSeconds: z.number().min(0).max(7200) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const pc = await import("./work/practiceCalls");
      const c = pc.callById(input.organizationId, input.callId);
      if (!c || c.userId !== ctx.user.id) throw new TRPCError({ code: "NOT_FOUND", message: "That call is gone." });
      return pc.end(c, { talkSeconds: input.talkSeconds, longestSeconds: input.longestSeconds });
    }),
    /** My own scored calls on a lesson. */
    calls: protectedProcedure.input(orgInput.extend({ moduleId: z.number().int() })).query(async ({ ctx, input }) => {
      await lessonFor(ctx, input.organizationId, input.moduleId);
      return (await import("./work/practiceCalls")).mine(input.organizationId, input.moduleId, ctx.user.id);
    }),
    /** Finish a try at a lesson's exercise: what the person did on the practice screen, graded here. */
    exerciseSubmit: protectedProcedure
      .input(orgInput.extend({ moduleId: z.number().int(), seconds: z.number().min(0).max(86_400), events: z.array(z.union([z.object({ t: z.literal("open"), tab: z.string().max(40) }), z.object({ t: z.literal("save"), tab: z.string().max(40), field: z.string().max(40), value: z.string().max(200) }), z.object({ t: z.literal("action"), action: z.string().max(40) }), z.object({ t: z.literal("note"), text: z.string().max(1000) }), z.object({ t: z.literal("answer"), question: z.string().max(40), option: z.number().int().min(0).max(9) })])).max(400) }))
      .mutation(async ({ ctx, input }) => {
        const mod = await lessonFor(ctx, input.organizationId, input.moduleId);
        const got = (await import("./work/exercise")).submit(input.organizationId, mod, ctx.user.id, input.events, input.seconds);
        if (!got) throw new TRPCError({ code: "NOT_FOUND", message: "This lesson has no exercise." });
        return got;
      }),
    /** The Exercises tab of the course report, for the trainer and admins. */
    exerciseReport: protectedProcedure.input(orgInput.extend({ courseId: z.number().int() })).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      if (RANK[m.role] < RANK.admin && c.trainerUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Only the trainer and admins see this report." });
      const ex = await import("./work/exercise");
      const mods = tr.modules(input.organizationId, c.id);
      return { ...(await ex.resultsFor(input.organizationId, c.id, tr.enrolled(input.organizationId, c.id))), lessons: mods.length, without: mods.filter((x) => !ex.exerciseOf(x) && !x.call).length };
    }),
    /** Give every lesson in a course that has none an exercise. The trainer and admins. */
    addExercises: protectedProcedure.input(orgInput.extend({ courseId: z.number().int() })).mutation(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      if (RANK[m.role] < RANK.admin && c.trainerUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Only the trainer and admins add exercises." });
      return (await import("./work/exercise")).addForCourse(input.organizationId, c.id);
    }),
    /** The Practice Calls tab of the course report, for the trainer and admins. */
    callReport: protectedProcedure.input(orgInput.extend({ courseId: z.number().int(), userId: z.number().int().optional(), moduleId: z.number().int().optional(), days: z.union([z.literal(7), z.literal(30)]).optional() })).query(async ({ ctx, input }) => {
      const m = await requireMember(ctx, input.organizationId, "chat");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      if (RANK[m.role] < RANK.admin && c.trainerUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Only the trainer and admins see this report." });
      const pc = await import("./work/practiceCalls");
      const lessons = tr.modules(input.organizationId, c.id).map((x) => ({ id: x.id, title: x.title, own: !!pc.setupOf(x) }));
      return pc.report(input.organizationId, c.id, lessons, tr.enrolled(input.organizationId, c.id), { userId: input.userId, moduleId: input.moduleId, days: input.days });
    }),
    /** Set everyone who takes a course in one save. People left out are removed; their progress is kept. */
    setLearners: protectedProcedure.input(orgInput.extend({ courseId: z.number().int(), userIds: z.array(z.number().int()).max(500) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      const c = tr.course(input.organizationId, input.courseId);
      if (!c || c.archived) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      const members = new Set((await db.listMembers(input.organizationId)).map((u) => u.userId));
      const want = Array.from(new Set(input.userIds));
      for (const id of want) if (!members.has(id)) throw new TRPCError({ code: "BAD_REQUEST", message: "That person is not in this workspace." });
      const now = tr.enrolled(input.organizationId, c.id);
      for (const id of now) if (!want.includes(id)) tr.setEnrolled(input.organizationId, c.id, id, false);
      for (const id of want) if (!now.includes(id)) tr.setEnrolled(input.organizationId, c.id, id, true);
      return { learners: want.length };
    }),
    enroll: protectedProcedure.input(orgInput.extend({ courseId: z.number().int(), userId: z.number().int(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const tr = await import("./work/training");
      if (!tr.course(input.organizationId, input.courseId)) throw new TRPCError({ code: "NOT_FOUND", message: "That course is gone." });
      if (!(await db.getOrganizationMembership(input.organizationId, input.userId))) throw new TRPCError({ code: "BAD_REQUEST", message: "That person is not in this workspace." });
      tr.setEnrolled(input.organizationId, input.courseId, input.userId, input.on);
      return { ok: true };
    }),
  }),

  bench: router({
    view: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./employees/bench")).benchView(input.organizationId);
    }),
    /** One click: the employee joins the team and offers to start onboarding in their chat. */
    bringOn: protectedProcedure.input(orgInput.extend({ employeeId: z.number().int() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const emp = await (await import("./employees/bench")).bringOn(input.organizationId, input.employeeId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Brought an employee on from the bench", details: emp.name });
      return { id: emp.id, kind: emp.kind, name: emp.name };
    }),
    /** Vacation: onboarded employees, back on a day at least 30 days out. */
    vacation: protectedProcedure.input(orgInput.extend({ employeeId: z.number().int(), back: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const emp = await (await import("./employees/bench")).sendOnVacation(input.organizationId, input.employeeId, input.back);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Sent an employee on vacation", details: `${emp.name}, back ${input.back}` });
      return { id: emp.id };
    }),
    changeReturn: protectedProcedure.input(orgInput.extend({ employeeId: z.number().int(), back: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const emp = await (await import("./employees/bench")).changeReturn(input.organizationId, input.employeeId, input.back);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed a vacation return date", details: `${emp.name}, back ${input.back}` });
      return { id: emp.id };
    }),
    /** Terminate: off the team now, everything stored, rehirable in 90 days. */
    terminate: protectedProcedure.input(orgInput.extend({ employeeId: z.number().int(), reason: z.string().max(60) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "admin");
      const emp = await (await import("./employees/bench")).terminate(input.organizationId, input.employeeId, input.reason);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Terminated an employee", details: `${emp.name}${input.reason ? `: ${input.reason}` : ""}` });
      return { id: emp.id };
    }),
    /** One answer in an interview, said out loud in the employee's voice. Each answer uses work hours. */
    interview: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number().int(), question: z.string().max(1000).default(""), history: z.array(z.object({ me: z.boolean(), text: z.string().max(2000) })).max(30).default([]) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const r = await (await import("./employees/bench")).interviewAnswer(input.organizationId, input.employeeId, input.history, input.question);
        const healthcare = (await db.getOrganizationById(input.organizationId))?.orgType === "healthcare";
        const id = await huddle.speak(r.emp.kind, r.text, "", { clientInfo: healthcare, orgId: input.organizationId });
        return { text: r.text, audioUrl: id ? `/api/voice/audio/${id}` : null, voiceError: id ? null : forViewer(ctx, huddle.lastSpeechError()) };
      }),
  }),

  onboarding: router({
    get: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
      if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
      const tasksFor = (await db.listScheduledTasks(input.organizationId)).filter((t) => t.employeeId === emp.id);
      return {
        interview: await interview.interviewView(emp),
        dayToDay: (() => {
          try {
            return emp.dayToDay ? (JSON.parse(emp.dayToDay) as { when: string; what: string }[]) : [];
          } catch {
            return [];
          }
        })(),
        progress: onboardingProgress(emp),
        templates: TEMPLATES[emp.kind] ?? [],
        assignments: tasksFor.map((t) => ({ ...t, repeatLabel: describeRule(t) })),
        rules: team.autonomyView(emp),
        alwaysAsks: team.ALWAYS_ASKS,
        firstN: team.FIRST_N,
      };
    }),

    /** Works on its own: what this employee does without asking. */
    saveRules: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), rules: z.record(z.string(), z.enum(["ask", "first5", "auto"])) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "admin");
        const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
        const saved = await team.saveAutonomy(emp, input.rules);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Changed what an employee does on its own", details: emp.name });
        return saved ? team.autonomyView(saved) : [];
      }),

    /** One part of the interview on the Onboarding tab. */
    savePart: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), section: z.string().max(40), answers: z.record(z.string(), z.union([z.string().max(800), z.array(z.string().max(100)).max(12)])), advance: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        const saved = await interview.savePart(emp, input.section, input.answers, input.advance);
        if (interview.readState(saved).done && !interview.readState(emp).done) await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Onboarded employee", details: emp.name });
        return interview.interviewView(saved);
      }),
    /** "How I will work": the employee drafts its own onboarding from the Brain. */
    draftPlan: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      await interview.draftPlan(emp);
      return interview.interviewView((await db.getEmployeeForOrg(emp.id, emp.organizationId))!);
    }),
    /** Looks right (with any lines the owner changed): the plan becomes the answers and the employee starts working from it. */
    acceptPlan: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), changes: z.record(z.string(), z.union([z.string().max(800), z.array(z.string().max(100)).max(12)])).default({}) }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        const saved = await interview.acceptPlan(emp, input.changes);
        // The first assignment, so the employee reports on its own from day one.
        const tasks = (await db.listScheduledTasks(input.organizationId)).filter((t) => t.employeeId === emp.id);
        const tpl = TEMPLATES[emp.kind]?.[0];
        if (!tasks.length && tpl) {
          const org = await db.getOrganizationById(input.organizationId);
          const rule = { repeat: tpl.repeat, time: tpl.time, weekday: tpl.weekday ?? null, monthDay: null, onDate: null };
          const next = nextRun(rule, org?.timezone || "America/Chicago");
          if (next) await db.createScheduledTask({ organizationId: input.organizationId, createdBy: personName(ctx.user), employeeId: emp.id, title: tpl.title, instructions: tpl.instructions, ...rule, enabled: true, nextRunAt: next, notify: "push" });
        }
        if (!interview.readState(emp).done) await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Approved how an employee will work", details: emp.name });
        return interview.interviewView(saved);
      }),
    /** The Brain part: facts saved to the workspace or the Brain for every employee. */
    saveBrain: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), facts: z.record(z.string(), z.string().max(2000)), advance: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        await interview.saveBrainFacts(input.organizationId, emp.kind, input.facts);
        const next = input.advance ? await interview.goTo(emp, Math.max(interview.readState(emp).step, 1)) : emp;
        return interview.interviewView(next);
      }),
    samples: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.makeSamples(emp);
    }),
    examples: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), examples: z.array(z.object({ liked: z.boolean(), text: z.string().max(4000) })).max(8) }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        return interview.interviewView(await interview.setExamples(emp, input.examples));
      }),
    followup: protectedProcedure.input(orgInput.extend({ employeeId: z.number(), index: z.number().int().min(0).max(5), answer: z.string().max(100) })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.interviewView(await interview.answerFollowup(emp, input.index, input.answer));
    }),
    goTo: protectedProcedure.input(orgInput.extend({ employeeId: z.number(), step: z.number().int().min(0).max(12) })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.interviewView(await interview.goTo(emp, input.step));
    }),
    redo: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.interviewView(await interview.redo(emp));
    }),
    later: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.interviewView(await interview.later(emp));
    }),
    /** Start (or pick up) the interview in chat. */
    startChat: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      await interview.startInChat(emp, { name: personName(ctx.user), userId: ctx.user.id });
      return { ok: true };
    }),
    /** An answer from a question card in chat. */
    chatAnswer: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), key: z.string().max(60), value: z.union([z.string().max(800), z.array(z.string().max(100)).max(12), z.array(z.object({ liked: z.boolean(), text: z.string().max(4000) })).max(8), z.record(z.string(), z.string().max(2000))]) }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        await interview.answerInChat(emp, { name: personName(ctx.user), userId: ctx.user.id }, input.key, input.value);
        return { ok: true };
      }),
    /** "Write a test post": asks the employee in chat. */
    tryIt: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      const view = await interview.interviewView(emp);
      return sendChatMessage({ organizationId: input.organizationId, employeeId: emp.id, text: view.tryIt.prompt, authorName: personName(ctx.user), userId: ctx.user.id });
    }),

    rewriteDay: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
      if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
      return writeDayToDay(emp);
    }),
  }),

  guidelines: router({
    get: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const emp = await db.getEmployeeForOrg(input.employeeId, input.organizationId);
      if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
      return interview.guidelinesView(emp);
    }),
    saveSection: protectedProcedure
      .input(orgInput.extend({ employeeId: z.number(), section: z.string().max(40), lines: z.array(z.object({ id: z.string().max(40).optional(), text: z.string().max(1500) })).max(40) }))
      .mutation(async ({ ctx, input }) => {
        const emp = await empFor(ctx, input.organizationId, input.employeeId);
        await requireDecide(ctx, input.organizationId, "guideline", "reviewer");
        const beforeView = interview.guidelinesView(emp);
        const sec = beforeView.sections.find((x) => x.key === input.section);
        const saved = await interview.saveGuideSection(emp, input.section, input.lines);
        const before = (sec?.items ?? []).map((i) => i.text);
        const after = (interview.guidelinesView(saved).sections.find((x) => x.key === input.section)?.items ?? []).map((i) => i.text);
        if (before.join("\n") !== after.join("\n")) {
          await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), userId: ctx.user.id, action: "Changed a guideline", details: `${emp.name}, ${sec?.title ?? input.section}`, data: JSON.stringify({ kind: "guideline", employeeId: emp.id, section: input.section, sectionTitle: sec?.title ?? input.section, before, after }) });
        }
        return interview.guidelinesView(saved);
      }),
    learn: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.guidelinesView(await interview.learnFromExamples(emp));
    }),
    check: protectedProcedure.input(orgInput.extend({ employeeId: z.number() })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.guidelinesView(await interview.checkConflicts(emp));
    }),
    resolve: protectedProcedure.input(orgInput.extend({ employeeId: z.number(), conflictId: z.string().max(20), option: z.number().int().min(-1).max(3) })).mutation(async ({ ctx, input }) => {
      const emp = await empFor(ctx, input.organizationId, input.employeeId);
      return interview.guidelinesView(await interview.resolveConflict(emp, input.conflictId, input.option));
    }),
  }),

  // ==========================================
  // Hiring (Quinn)
  // ==========================================
  hiring: router({
    roles: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [roles, people, org] = await Promise.all([db.listHrRoles(input.organizationId), db.listHrPeople(input.organizationId, "applicant"), db.getOrganizationById(input.organizationId)]);
      // Where a job is posted stays on the server: the screen gets only whether it is live, since when, applicants and the job page.
      return roles.map(({ targets: _t, channels: _c, slug: _s, publishedAt: _p, ...r }) => {
        const applicants = people.filter((p) => p.roleId === r.id).length;
        return { ...r, applicants, job: jobs.jobView(org!, { slug: _s, publishedAt: _p, status: r.status }, applicants) };
      });
    }),

    saveRole: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().optional(),
          title: z.string().trim().min(2).max(120),
          employment: z.enum(["w2", "1099"]),
          hours: z.enum(["full", "part"]),
          place: z.enum(["in_person", "telehealth", "both"]),
          payFrom: z.string().trim().max(60),
          payTo: z.string().trim().max(60),
          licenses: z.array(z.string().max(40)).max(12),
          mustHave: z.string().trim().max(1000),
          niceToHave: z.string().trim().max(1000),
          post: z.string().max(20_000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, licenses, ...rest } = input;
        const data = { ...rest, licenses: JSON.stringify(licenses), payFrom: rest.payFrom || null, payTo: rest.payTo || null };
        const role = id ? await db.updateHrRole(id, organizationId, data) : await db.createHrRole({ organizationId, ...data });
        if (!role) throw new TRPCError({ code: "NOT_FOUND", message: "That role is not in this workspace." });
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: id ? "Edited role" : "Added role", details: role.title });
        const { channels: _c, targets: _t, ...shown } = role;
        return shown;
      }),

    setRoleStatus: protectedProcedure.input(orgInput.extend({ id: z.number(), status: z.enum(["open", "closed"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      // A closed role comes off the careers page and every job channel.
      if (input.status === "closed") await jobs.unpublish(input.organizationId, input.id);
      await db.updateHrRole(input.id, input.organizationId, { status: input.status });
      return { success: true };
    }),

    writePost: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await jobs.writeJobDescription(input.organizationId, input.id);
      return { success: true };
    }),

    saveDescription: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number(),
          title: z.string().trim().min(2).max(120),
          schedule: z.string().trim().max(200),
          duties: z.string().trim().max(4000),
          mustHave: z.string().trim().max(1000),
          niceToHave: z.string().trim().max(1000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        const { organizationId, id, ...rest } = input;
        await jobs.saveDescription(organizationId, id, rest);
        await db.logAction({ organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Edited job description", details: rest.title });
        return { success: true };
      }),

    publish: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return jobs.publish(input.organizationId, input.id);
    }),

    unpublish: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return jobs.unpublish(input.organizationId, input.id);
    }),

    people: protectedProcedure.input(orgInput.extend({ source: z.enum(["applicant", "prospect"]).optional() })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const [people, roles, queue] = await Promise.all([db.listHrPeople(input.organizationId, input.source), db.listHrRoles(input.organizationId), db.listOutboundItemsByOrg(input.organizationId, "hiring_email")]);
      return people.map(({ resumeText, ...p }) => ({
        ...p,
        roleTitle: roles.find((r) => r.id === p.roleId)?.title ?? null,
        queued: queue.some((q) => q.status === "pending_approval" && hiring.parse<{ personId?: number }>(q.metadata, {}).personId === p.id),
      }));
    }),

    find: protectedProcedure.input(orgInput.extend({ roleId: z.number().nullable().optional(), focus: z.string().max(300).optional() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const r = await hiring.findProspects(input.organizationId, { roleId: input.roleId ?? null, focus: input.focus });
      return { added: r.created.length, searches: r.queries.length };
    }),

    rewriteMessage: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.rewriteMessage(input.organizationId, input.id);
    }),

    saveMessage: protectedProcedure.input(orgInput.extend({ id: z.number(), message: z.string().max(5000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return db.updateHrPerson(input.id, input.organizationId, { message: input.message });
    }),

    markSent: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.markContacted(input.organizationId, input.id);
    }),

    emailPerson: protectedProcedure.input(orgInput.extend({ id: z.number(), purpose: z.enum(["outreach", "follow_up", "interview", "decline", "offer"]) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.queueEmail(input.organizationId, input.id, input.purpose);
    }),

    move: protectedProcedure.input(orgInput.extend({ id: z.number(), stage: z.enum(HR_STAGES) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const p = await hiring.moveTo(input.organizationId, input.id, input.stage);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Moved candidate", details: `${p?.name ?? "Person"} to ${input.stage}` });
      return p;
    }),

    runChecks: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.runChecks(input.organizationId, input.id);
    }),

    rescreen: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.rescreen(input.organizationId, input.id);
    }),

    offer: protectedProcedure
      .input(orgInput.extend({ id: z.number(), startDate: z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/, "Type the start date as MM/DD/YYYY"), pay: z.string().trim().min(1).max(120) }))
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return hiring.draftOffer(input.organizationId, input.id, { startDate: input.startDate, pay: input.pay });
      }),

    saveOffer: protectedProcedure.input(orgInput.extend({ id: z.number(), letter: z.string().max(40_000) })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      const p = await db.getHrPerson(input.id, input.organizationId);
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "That person is not in this workspace." });
      const hire = hiring.parse<hiring.NewHire>(p.onboarding, { paperwork: [], credentialing: [] });
      return db.updateHrPerson(input.id, input.organizationId, { onboarding: JSON.stringify({ ...hire, offerLetter: input.letter }) });
    }),

    hire: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.markHired(input.organizationId, input.id);
    }),

    saveChecklist: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number(),
          list: z.enum(["paperwork", "credentialing"]),
          items: z.array(z.object({ item: z.string().trim().min(1).max(120), detail: z.string().max(200), status: z.enum(["to_do", "waiting", "pending", "done", "stuck"]) })).max(40),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return hiring.updateChecklist(input.organizationId, input.id, input.list, input.items);
      }),

    team: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await db.listHrTeamItems(input.organizationId)).map((t) => ({ ...t, daysLeft: hiring.daysUntil(t.due) }));
    }),

    saveTeamItem: protectedProcedure
      .input(
        orgInput.extend({
          id: z.number().optional(),
          person: z.string().trim().min(1).max(120),
          item: z.string().trim().min(1).max(160),
          due: z.string().regex(/^(\d{2}\/\d{2}\/\d{4})?$/, "Type the date as MM/DD/YYYY"),
          progress: z.string().trim().max(120),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return db.saveHrTeamItem(input.organizationId, { id: input.id, person: input.person, item: input.item, due: input.due || null, progress: input.progress || null });
      }),

    deleteTeamItem: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      await db.deleteHrTeamItem(input.id, input.organizationId);
      return { success: true };
    }),

    remind: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "member");
      return hiring.remindTeamItem(input.organizationId, input.id);
    }),
  }),

  // ==========================================
  // People (Imani): new hires, people leaving, customers
  // ==========================================
  people: (() => {
    /** One checklist on a new hire or someone leaving. Never client names. */
    const checklistInput = z.array(z.object({ item: z.string().trim().max(120), detail: z.string().max(200), status: z.enum(["to_do", "waiting", "pending", "done", "stuck"]) })).max(40);
    return router({
      list: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        return (await import("./employees/people")).view(input.organizationId);
      }),

      onboardHire: protectedProcedure
        .input(orgInput.extend({ personId: z.number().optional(), name: z.string().trim().max(120).optional(), role: z.string().trim().max(120).optional(), startDate: z.string().trim().max(20).optional(), email: z.string().trim().max(200).optional() }))
        .mutation(async ({ ctx, input }) => {
          await requireMember(ctx, input.organizationId, "member");
          const { organizationId, ...rest } = input;
          const r = await (await import("./employees/people")).onboardHire(organizationId, rest);
          return { person: r.person, emailQueued: r.emailQueued, planned: !!r.plan };
        }),

      offboard: protectedProcedure
        .input(orgInput.extend({ name: z.string().trim().min(1).max(120), lastDay: z.string().trim().max(20), reason: z.string().trim().max(300).optional(), caseload: z.boolean().nullable().optional(), role: z.string().trim().max(120).optional() }))
        .mutation(async ({ ctx, input }) => {
          await requireMember(ctx, input.organizationId, "member");
          const { organizationId, ...rest } = input;
          const r = await (await import("./employees/people")).offboard(organizationId, rest);
          return { person: r.person, ask: r.ask };
        }),

      saveOnboarding: protectedProcedure
        .input(orgInput.extend({ id: z.number(), lists: z.object({ paperwork: checklistInput.optional(), credentialing: checklistInput.optional(), accounts: checklistInput.optional() }) }))
        .mutation(async ({ ctx, input }) => {
          await requireMember(ctx, input.organizationId, "member");
          return (await import("./employees/people")).saveOnboarding(input.organizationId, input.id, input.lists);
        }),

      saveOffboarding: protectedProcedure
        .input(
          orgInput.extend({
            id: z.number(),
            lists: z.object({ clients: checklistInput.optional(), access: checklistInput.optional(), pay: checklistInput.optional() }),
            reason: z.string().max(300).optional(),
            exitInterview: z.string().regex(/^(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})?$/, "Type the date as MM/DD/YYYY").nullable().optional(),
          })
        )
        .mutation(async ({ ctx, input }) => {
          await requireMember(ctx, input.organizationId, "member");
          return (await import("./employees/people")).saveOffboarding(input.organizationId, input.id, { lists: input.lists, reason: input.reason, exitInterview: input.exitInterview });
        }),

      remind: protectedProcedure.input(orgInput.extend({ id: z.number() })).mutation(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId, "member");
        return (await import("./employees/people")).remindHire(input.organizationId, input.id);
      }),
    });
  })(),

  // ==========================================
  // Activity
  // ==========================================
  /** Hours saved and estimated AI cost for a month. */
  /** Work hours: the plan, what's left, recent jobs; LeadDash staff set plans and add bought hours. */
  hours: router({
    get: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      return { ...(await (await import("./workHours")).balance(input.organizationId)), cardReady: (await import("./stripeHours")).stripeReady() };
    }),
    /** Owners and admins buy an hour pack by card: Stripe's checkout page, then straight back to the app. */
    buy: protectedProcedure.input(orgInput.extend({ hours: z.number().int().min(1).max(1000) })).mutation(async ({ ctx, input }) => {
      blockReviewer(ctx);
      await requireMember(ctx, input.organizationId, "admin");
      return (await import("./stripeHours")).checkout(input.organizationId, input.hours, ctx.user.email ?? null);
    }),
    recent: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./workHours")).recentJobs(input.organizationId);
    }),
    staffList: adminProcedure.query(async () => (await import("./workHours")).staffList()),
    setPlan: adminProcedure
      .input(orgInput.extend({ plan: z.enum(["starter", "growth", "pro", "practice_starter", "practice_growth", "practice_pro"]).nullable() }))
      .mutation(async ({ ctx, input }) => {
        const h = await import("./workHours");
        const b = await h.setPlan(input.organizationId, input.plan);
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Work-hour plan changed", details: input.plan ? `${h.PLANS[input.plan].name}, ${h.PLANS[input.plan].hours} work hours a month.` : "No plan: work is counted but not limited." });
        return b;
      }),
    /** LeadDash's own workspace: only these get the in-house employees (Kai and Zara). */
    setInternal: adminProcedure.input(orgInput.extend({ internal: z.boolean() })).mutation(async ({ ctx, input }) => {
      await db.updateOrganization(input.organizationId, { internal: input.internal });
      await ensureRoster(input.organizationId);
      await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: input.internal ? "Marked as LeadDash's own workspace" : "Marked as a customer workspace", details: input.internal ? "The Developer and Platform Specialist are on the team." : "The Developer and Platform Specialist are off the team." });
      return { success: true };
    }),
    addPack: adminProcedure
      .input(orgInput.extend({ hours: z.number().min(0.5).max(10_000), note: z.string().max(200).default("") }))
      .mutation(async ({ ctx, input }) => {
        const h = await import("./workHours");
        const b = await h.addPack(input.organizationId, input.hours, input.note, personName(ctx.user));
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Work hours added", details: `${input.hours} work hours, good for 12 months.${input.note.trim() ? ` ${input.note.trim()}` : ""}` });
        return b;
      }),
  }),

  usage: router({
    summary: protectedProcedure.input(orgInput.extend({ back: z.number().int().min(0).max(1).default(0) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      const u = await usageSummary(input.organizationId, input.back);
      // AI cost in dollars is for LeadDash staff only; a workspace sees work hours.
      if (ctx.user.role === "admin") return u;
      return { ...u, cost: 0, shared: 0, employees: u.employees.map((e) => ({ ...e, cost: 0 })) };
    }),
    byPerson: protectedProcedure.input(orgInput.extend({ back: z.number().int().min(0).max(1).default(0) })).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId);
      return (await import("./aiLimits")).byPerson(input.organizationId, input.back);
    }),
    limits: protectedProcedure.input(orgInput).query(async ({ ctx, input }) => {
      await requireMember(ctx, input.organizationId, "chat");
      const s = await (await import("./aiLimits")).limitsFor(input.organizationId);
      return { defaultHours: s.defaultMinutes == null ? null : Math.round((s.defaultMinutes / 60) * 10) / 10, ownersExempt: s.ownersExempt, warnPct: s.warnPct, atLimit: s.atLimit };
    }),
    saveLimits: protectedProcedure
      .input(orgInput.extend({ defaultHours: z.number().min(0).max(100_000).nullable(), ownersExempt: z.boolean(), warnPct: z.union([z.literal(0), z.literal(80), z.literal(90)]), atLimit: z.enum(["stop", "warn"]) }))
      .mutation(async ({ ctx, input }) => {
        blockReviewer(ctx);
        await requireMember(ctx, input.organizationId, "admin");
        const lim = await import("./aiLimits");
        await lim.saveLimits(input.organizationId, { defaultMinutes: input.defaultHours == null ? null : Math.round(input.defaultHours * 60), ownersExempt: input.ownersExempt, warnPct: input.warnPct, atLimit: input.atLimit });
        await db.logAction({ organizationId: input.organizationId, actorType: "human_user", actorName: personName(ctx.user), action: "Work-hour limits changed", details: input.defaultHours == null ? "Workspace limit: none." : `Workspace limit: ${lim.workHours(Math.round(input.defaultHours * 60))} a person, each month.` });
        return { success: true };
      }),
  }),

  audit: router({
    list: protectedProcedure
      .input(orgInput.extend({ limit: z.number().int().min(1).max(200).default(30) }))
      .query(async ({ ctx, input }) => {
        await requireMember(ctx, input.organizationId);
        return db.listAuditLogsByOrg(input.organizationId, input.limit);
      }),
  }),
});

export type AppRouter = typeof appRouter;
