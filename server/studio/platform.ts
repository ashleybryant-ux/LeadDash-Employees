import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { ENV } from "../_core/env";
import { getDb } from "../db";
import { studioPractices } from "../../drizzle/schema";
import { studioKey } from "./account";

/**
 * AI Video Studio and the LeadDash platform's Social Planner (2026-12-20).
 *
 * Content Studio posts a member's finished videos to their own Social Planner,
 * with no download and upload. It uses its own private LeadDash platform app
 * (STUDIO_PLATFORM_CLIENT_ID and STUDIO_PLATFORM_CLIENT_SECRET), kept apart from
 * the LeadDash EHR's app so this never touches the EHR's connection. LeadDash
 * staff authorize it once at the agency (/studio/platform/start); from that one
 * authorization this server mints each member's sub-account token when it needs
 * one. The agency tokens are kept encrypted (AES-256-GCM, a key made from
 * SECRETS_KEY) in one studio_practices row; sub-account tokens live in memory.
 *
 * A member links the sub-account they open Content Studio from (the menu link
 * passes its id). The link is only kept when the member's email is a user of that
 * sub-account, so nobody can post to a sub-account that isn't theirs.
 */

const API = "https://services.leadconnectorhq.com";
const AUTHORIZE = "https://marketplace.leadconnectorhq.com/oauth/chooselocation";
const ROW = "__studio_platform__";
export const SCOPES = [
  "socialplanner/account.readonly",
  "socialplanner/post.readonly",
  "socialplanner/post.write",
  "medias.readonly",
  "medias.write",
  "users.readonly",
  "locations.readonly",
  "oauth.readonly",
  "oauth.write",
];

type Agency = { accessToken: string; refreshToken: string; expiresAt: number; companyId: string; scope: string; authorizedAt: string };

export const configured = () => !!(ENV.studioPlatformClientId && ENV.studioPlatformClientSecret);
export const redirectUri = () => `${String(ENV.appUrl || "").replace(/\/+$/, "")}/studio/platform/callback`;

/* ---------------- the agency's tokens, encrypted at rest ---------------- */
const key = () => crypto.createHash("sha256").update(studioKey("platform-tokens")).digest();
export function seal(obj: unknown) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}
export function open<T = any>(box: string): T | null {
  try {
    const [iv, tag, data] = String(box || "").split(".").map((x) => Buffer.from(x, "base64url"));
    const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
}
function readAgency(): Agency | null {
  const row = getDb().select().from(studioPractices).where(eq(studioPractices.locationId, ROW)).limit(1).all()[0];
  if (!row) return null;
  try { return open<Agency>(JSON.parse(row.data).box); } catch { return null; }
}
function saveAgency(a: Agency) {
  const data = JSON.stringify({ box: seal(a) });
  getDb().insert(studioPractices).values({ locationId: ROW, data, updatedAt: new Date() })
    .onConflictDoUpdate({ target: studioPractices.locationId, set: { data, updatedAt: new Date() } }).run();
}
export const authorized = () => !!readAgency();
export const status = () => {
  const a = readAgency();
  return { configured: configured(), authorized: !!a, authorizedAt: a?.authorizedAt || null };
};

/* ---------------- OAuth ---------------- */
export function authorizeUrl(state: string) {
  const q = new URLSearchParams({ response_type: "code", redirect_uri: redirectUri(), client_id: ENV.studioPlatformClientId, scope: SCOPES.join(" "), state });
  return `${AUTHORIZE}?${q.toString()}`;
}
async function token(form: Record<string, string>, fetcher: typeof fetch) {
  const r = await fetcher(`${API}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: ENV.studioPlatformClientId, client_secret: ENV.studioPlatformClientSecret, ...form }).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`The LeadDash platform answered ${r.status} to the sign-in`);
  return d;
}
export async function handleCallback(code: string, fetcher: typeof fetch = fetch) {
  if (!configured()) throw new Error("STUDIO_PLATFORM_CLIENT_ID and STUDIO_PLATFORM_CLIENT_SECRET are not set");
  const d = await token({ grant_type: "authorization_code", code, user_type: "Company", redirect_uri: redirectUri() }, fetcher);
  if (!d.companyId) throw new Error("Authorize at the agency (not one sub-account) so Content Studio can reach every member's Social Planner");
  saveAgency({ accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (Number(d.expires_in) || 86400) * 1000, companyId: String(d.companyId), scope: String(d.scope || ""), authorizedAt: new Date().toISOString() });
  locTokens.clear();
}
async function agency(fetcher: typeof fetch) {
  const a = readAgency();
  if (!a) throw new Fail("Social Planner posting is not connected yet. LeadDash has been told.", "NO_PLATFORM");
  if (a.expiresAt - Date.now() > 5 * 60_000) return a;
  const d = await token({ grant_type: "refresh_token", refresh_token: a.refreshToken, user_type: "Company" }, fetcher);
  const next = { ...a, accessToken: d.access_token, refreshToken: d.refresh_token || a.refreshToken, expiresAt: Date.now() + (Number(d.expires_in) || 86400) * 1000, scope: String(d.scope || a.scope) };
  saveAgency(next);
  return next;
}

export class Fail extends Error {
  constructor(message: string, public code = "") { super(message); }
}

/* ---------------- a sub-account's token ---------------- */
const locTokens = new Map<string, { token: string; until: number }>();
async function locationToken(locationId: string, fetcher: typeof fetch) {
  const hit = locTokens.get(locationId);
  if (hit && hit.until - Date.now() > 5 * 60_000) return hit.token;
  const a = await agency(fetcher);
  const r = await fetcher(`${API}/oauth/locationToken`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: `Bearer ${a.accessToken}`, version: "2021-07-28" },
    body: new URLSearchParams({ companyId: a.companyId, locationId }).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Fail(r.status === 400 || r.status === 404 ? "That LeadDash platform account could not be reached. Open Content Studio from your own account's menu and try again." : `The LeadDash platform answered ${r.status}. Try again in a few minutes.`, "PLATFORM");
  locTokens.set(locationId, { token: d.access_token, until: Date.now() + (Number(d.expires_in) || 86400) * 1000 });
  return d.access_token as string;
}

async function call(locationId: string, method: string, path: string, opts: { version?: string; json?: unknown; form?: FormData } = {}, fetcher: typeof fetch = fetch) {
  const t = await locationToken(locationId, fetcher);
  const r = await fetcher(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${t}`, version: opts.version || "2021-07-28", accept: "application/json", ...(opts.json ? { "content-type": "application/json" } : {}) },
    body: opts.form ? opts.form : opts.json ? JSON.stringify(opts.json) : undefined,
    signal: AbortSignal.timeout(opts.form ? 600_000 : 30_000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (r.status === 401) locTokens.delete(locationId);
  if (!r.ok) {
    const msg = String((d && (d.message || d.error)) || "").slice(0, 200);
    throw new Fail(`The LeadDash platform answered ${r.status}${msg ? `: ${msg}` : ""}`, "PLATFORM");
  }
  return d;
}

/** The platform user in this sub-account with this email, or null. */
export async function userFor(locationId: string, email: string, fetcher: typeof fetch = fetch) {
  const d = await call(locationId, "GET", `/users/?locationId=${encodeURIComponent(locationId)}`, {}, fetcher);
  const list: any[] = Array.isArray(d.users) ? d.users : [];
  const e = String(email || "").trim().toLowerCase();
  const u = list.find((x) => String(x.email || "").trim().toLowerCase() === e && !x.deleted);
  return u ? { id: String(u.id), name: String(u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || e) } : null;
}
/** The first active user of a sub-account (for LeadDash staff testing on the LeadDash sub-account). */
export async function anyUser(locationId: string, fetcher: typeof fetch = fetch) {
  const d = await call(locationId, "GET", `/users/?locationId=${encodeURIComponent(locationId)}`, {}, fetcher);
  const u = (Array.isArray(d.users) ? d.users : []).find((x: any) => !x.deleted);
  return u ? { id: String(u.id), name: String(u.name || u.email || "") } : null;
}

export type Account = { id: string; platform: string; name: string; type: string; expired: boolean };
export async function accounts(locationId: string, fetcher: typeof fetch = fetch): Promise<Account[]> {
  const d = await call(locationId, "GET", `/social-media-posting/${encodeURIComponent(locationId)}/accounts`, { version: "v3" }, fetcher);
  const list: any[] = (d.results && Array.isArray(d.results.accounts) ? d.results.accounts : Array.isArray(d.accounts) ? d.accounts : []);
  return list
    .filter((a) => a && a.active !== false)
    .map((a) => ({ id: String(a.id || a._id || ""), platform: String(a.platform || "").toLowerCase(), name: String(a.name || a.platform || "Account"), type: String(a.type || ""), expired: !!a.isExpired }))
    .filter((a) => a.id);
}

/**
 * The sub-accounts a person's email is a user of, found from the agency (2026-12-21: Content Studio is
 * no longer opened from a platform menu link, so the sub-account is found from the member's own email).
 */
export async function locationsFor(email: string, fetcher: typeof fetch = fetch) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return [];
  const a = await agency(fetcher);
  const r = await fetcher(`${API}/users/search?companyId=${encodeURIComponent(a.companyId)}&query=${encodeURIComponent(e)}&limit=25`, {
    headers: { authorization: `Bearer ${a.accessToken}`, version: "2021-07-28", accept: "application/json" }, signal: AbortSignal.timeout(30_000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Fail(`The LeadDash platform answered ${r.status}. Try again in a few minutes.`, "PLATFORM");
  const out: { locationId: string; userId: string; name: string }[] = [];
  for (const u of Array.isArray(d.users) ? d.users : []) {
    if (u.deleted || String(u.email || "").trim().toLowerCase() !== e) continue;
    for (const id of Array.isArray(u.roles?.locationIds) ? u.roles.locationIds : []) {
      if (!out.some((x) => x.locationId === String(id))) out.push({ locationId: String(id), userId: String(u.id), name: String(u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || e) });
    }
  }
  return out.slice(0, 25);
}
/** A sub-account's name, or "" when it cannot be read. */
export async function locationName(locationId: string, fetcher: typeof fetch = fetch) {
  try { const d = await call(locationId, "GET", `/locations/${encodeURIComponent(locationId)}`, {}, fetcher); return String((d.location && d.location.name) || d.name || ""); } catch { return ""; }
}
/** A draft in the Social Planner: the caption and one picture or video, with no account or date chosen yet. */
export function draftBody(p: { caption: string; media: { url: string; type: string } | null; userId: string }) {
  return { summary: p.caption, media: p.media ? [p.media] : [], type: "post", status: "draft", ...(p.userId ? { userId: p.userId } : {}) };
}
/** Saves the draft, or changes the one already there (so a redo never makes a second draft). */
export async function saveDraft(locationId: string, body: ReturnType<typeof draftBody>, postId = "", fetcher: typeof fetch = fetch) {
  const base = `/social-media-posting/${encodeURIComponent(locationId)}/posts`;
  const d = postId ? await call(locationId, "PUT", `${base}/${encodeURIComponent(postId)}`, { version: "v3", json: body }, fetcher) : await call(locationId, "POST", base, { version: "v3", json: body }, fetcher);
  const post = (d.results && (d.results.post || d.results)) || d.post || d;
  return String(post._id || post.id || postId || "");
}

/** Puts a video or picture in the sub-account's Media Storage and returns its public link. */
export async function uploadVideo(locationId: string, data: Buffer, name: string, fetcher: typeof fetch = fetch, type = "video/mp4") {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)], { type }), name);
  form.append("hosted", "false");
  form.append("name", name);
  const d = await call(locationId, "POST", "/medias/upload-file", { form }, fetcher);
  if (!d.url) throw new Fail("The LeadDash platform did not return the video's link.", "PLATFORM");
  return String(d.url);
}

export type PostInput = { accountId: string; platform: string; caption: string; videoUrl: string; when: string | null; userId: string; title: string; vertical: boolean };
/** The body for one post: one account, one video, scheduled. "Right away" (`when` null) is three minutes from now, since the platform only takes a time in the future. */
export function postBody(p: PostInput, now = Date.now()) {
  const when = p.when || new Date(now + 3 * 60_000).toISOString();
  const reel = p.vertical && ["instagram", "facebook", "tiktok", "youtube"].includes(p.platform);
  const body: Record<string, any> = {
    accountIds: [p.accountId],
    summary: p.caption,
    media: [{ url: p.videoUrl, type: "video/mp4" }],
    type: reel ? "reel" : "post",
    userId: p.userId,
    status: "scheduled",
    scheduleDate: when,
  };
  if (p.platform === "youtube") body.youtubePostDetails = { type: p.vertical ? "short" : "video", title: p.title.slice(0, 100), privacyLevel: "public" };
  if (p.platform === "instagram") body.instagramPostDetails = { type: reel ? "reel" : "post", ...(reel ? { showOnFeed: true } : {}) };
  if (p.platform === "facebook") body.facebookPostDetails = { type: reel ? "reel" : "post" };
  return body;
}
export async function createPost(locationId: string, p: PostInput, fetcher: typeof fetch = fetch) {
  const d = await call(locationId, "POST", `/social-media-posting/${encodeURIComponent(locationId)}/posts`, { version: "v3", json: postBody(p) }, fetcher);
  const post = (d.results && (d.results.post || d.results)) || d.post || d;
  return { id: String(post._id || post.id || ""), status: String(post.status || "scheduled") };
}
