import crypto from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { getDb } from "../db";
import { studioClients, studioConnections, studioPractices, studioRefresh } from "../../drizzle/schema";
import type { Script, Voice, Word } from "./rules";

/**
 * Content Studio: the record (2026-12-20).
 *
 * studio_practices  one row a member's Content Studio (account.ts): settings,
 *                   scripts and videos, as JSON. Nothing about a client.
 * studio_clients    each ChatGPT or Claude that registered with the connector.
 * studio_connections one a member and app.
 * studio_refresh    the connections' refresh tokens, hashed.
 *
 * Signed passes (sessions, connector tokens, the sign-in request) are HS256
 * with keys made from this server's SECRETS_KEY (account.ts studioKey), each
 * with its own `use`. Content Studio has nothing on the LeadDash EHR server.
 */

/* ---------------- a practice's Content Studio ---------------- */
export type Video = {
  id: string; name: string; type: string; size: number; key: string; status: "uploading" | "ready";
  startedAt?: string; uploadedAt?: string; durationSec?: number; width?: number; height?: number;
  byName?: string; byEmail?: string; remindersSent?: number[];
  edit?: Record<string, unknown> | null; words?: Word[];
  edited?: { key: string; type: string; size: number; status: "ready"; at: string } | null;
  pendingEdited?: { key: string; type: string } | null;
  transcript?: { id?: string; status: "working" | "ready" | "error"; at: string } | null;
};
export type Settings = { emailReminders?: boolean; /** Finished images and videos go to the Social Planner as a draft, unless false (assets.ts). */ plannerDraft?: boolean };
/** AI Video Studio (video.ts): the member's hidden video workspace, series, episodes and Social Planner link. */
export type Ai = {
  orgId?: number;
  series?: Record<string, any>;
  episodes?: Record<string, Record<string, any>>;
  platform?: { locationId: string; userId: string; name?: string; account?: string; linkedAt: string } | null;
};
export type Entry = { settings: Settings; scripts: Script[]; videos: Video[]; ai?: Ai; voice?: Voice | null; writes?: { day: string; n: number } };

const blank = (): Entry => ({ settings: {}, scripts: [], videos: [] });
function readRow(locationId: string): Entry {
  const row = getDb().select().from(studioPractices).where(eq(studioPractices.locationId, locationId)).limit(1).all()[0];
  if (!row) return blank();
  try {
    const d = JSON.parse(row.data) || {};
    return { settings: d.settings || {}, scripts: d.scripts || [], videos: d.videos || [], ...(d.ai ? { ai: d.ai } : {}), ...(d.voice ? { voice: d.voice } : {}), ...(d.writes ? { writes: d.writes } : {}) };
  } catch {
    return blank();
  }
}
export const entry = (locationId: string) => readRow(String(locationId));
/** Read, change and write a practice's record in one step (better-sqlite3 runs it without interruption). */
export function change<T>(locationId: string, fn: (e: Entry) => T): T {
  const id = String(locationId);
  const e = readRow(id);
  const out = fn(e);
  const data = JSON.stringify(e);
  getDb().insert(studioPractices).values({ locationId: id, data, updatedAt: new Date() })
    .onConflictDoUpdate({ target: studioPractices.locationId, set: { data, updatedAt: new Date() } }).run();
  return out;
}
/** Every member's Content Studio (not the "__...__" rows Content Studio keeps for itself, such as the Social Planner app's tokens). */
export const everyPractice = () => getDb().select({ id: studioPractices.locationId }).from(studioPractices).all().map((r) => r.id).filter((id) => !/^__.*__$/.test(id));
export const uid = (prefix: string) => `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;

/* ---------------- signed passes ---------------- */
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
export function signPass(payload: Record<string, unknown>, secret: string) {
  const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64(JSON.stringify(payload));
  return `${h}.${p}.${crypto.createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url")}`;
}
/** A pass signed with `secret`, for `use`, not expired. */
export function readPass<T = any>(token: string, use: string, secret: string, now = Date.now()): T | null {
  if (!secret) return null;
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const want = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest("base64url");
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const head = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const t = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (head.alg !== "HS256" || t.use !== use || typeof t.exp !== "number" || t.exp * 1000 < now) return null;
    return t as T;
  } catch {
    return null;
  }
}

/* ---------------- the connector's record ---------------- */
const hash = (s: string) => crypto.createHash("sha256").update(String(s)).digest("hex");
const random = (n = 32) => crypto.randomBytes(n).toString("base64url");
const DAY = 24 * 3600 * 1000;
const REFRESH_DAYS = 60;

export type Client = { id: string; name: string; redirectUris: string[]; authMethod: string; secretHash: string; createdAt: string; lastUsedAt: string | null; metadata?: boolean; fetchedAt?: string };
export type Connection = { id: string; locationId: string; userId: string; userName: string; userEmail: string; clientId: string; clientName: string; app: string; connectedAt: string; lastUsedAt: string | null; checkedAt?: string | null };

export function appFor(redirectUri: string, name: string) {
  let host = "";
  try { host = new URL(String(redirectUri)).hostname.toLowerCase(); } catch { host = ""; }
  const n = String(name || "").toLowerCase();
  if (/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/.test(host) || /chatgpt|openai/.test(n)) return "chatgpt";
  if (/(^|\.)claude\.ai$|(^|\.)claude\.com$|(^|\.)anthropic\.com$/.test(host) || /claude|anthropic/.test(n)) return "claude";
  return "other";
}
export const appLabel = (app: string) => (app === "chatgpt" ? "ChatGPT" : app === "claude" ? "Claude" : "AI app");

const putClient = (c: Client) => {
  const data = JSON.stringify(c);
  getDb().insert(studioClients).values({ id: c.id, data }).onConflictDoUpdate({ target: studioClients.id, set: { data } }).run();
  return c;
};
export function getClient(id: string): Client | null {
  const row = getDb().select().from(studioClients).where(eq(studioClients.id, String(id || ""))).limit(1).all()[0];
  try { return row ? (JSON.parse(row.data) as Client) : null; } catch { return null; }
}
export const clientCount = () => getDb().select({ id: studioClients.id }).from(studioClients).all().length;
export function registerClient(c: { name: string; redirectUris: string[]; authMethod: string }) {
  const id = `ldc_${random(18)}`;
  const secret = c.authMethod === "none" ? "" : random(32);
  const client = putClient({ id, name: String(c.name || "").slice(0, 120), redirectUris: c.redirectUris.slice(0, 10), authMethod: c.authMethod, secretHash: secret ? hash(secret) : "", createdAt: new Date().toISOString(), lastUsedAt: null });
  /* Clients that registered and never connected anyone are let go after 30 days. */
  const cut = Date.now() - 30 * DAY;
  const inUse = new Set(getDb().select({ c: studioConnections.data }).from(studioConnections).all().map((r) => { try { return JSON.parse(r.c).clientId; } catch { return ""; } }));
  getDb().select().from(studioClients).all().forEach((r) => {
    try { const x = JSON.parse(r.data) as Client; if (!inUse.has(x.id) && Date.parse(x.lastUsedAt || x.createdAt) < cut) getDb().delete(studioClients).where(eq(studioClients.id, x.id)).run(); } catch { /* left alone */ }
  });
  return { client, secret };
}
export const secretOk = (client: Client | null, secret: string) => !!client && (!client.secretHash || safe(client.secretHash, hash(secret || "")));
const safe = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
export function rememberMetadataClient(id: string, name: string, redirectUris: string[]) {
  const old = getClient(id);
  return putClient({ authMethod: "none", secretHash: "", createdAt: new Date().toISOString(), lastUsedAt: null, ...(old || {}), id, name: String(name || "").slice(0, 120), redirectUris: redirectUris.slice(0, 10), metadata: true, fetchedAt: new Date().toISOString() });
}

/* One-time sign-in codes live in memory for ten minutes: a restart in that window only means connecting again. */
const CODES = new Map<string, { at: number; connId: string; clientId: string; redirectUri: string; challenge: string }>();
export function saveCode(data: { connId: string; clientId: string; redirectUri: string; challenge: string }) {
  const code = random(32);
  CODES.set(hash(code), { at: Date.now(), ...data });
  CODES.forEach((v, k) => { if (Date.now() - v.at > 10 * 60 * 1000) CODES.delete(k); });
  return code;
}
export function takeCode(code: string) {
  const k = hash(code || "");
  const v = CODES.get(k);
  CODES.delete(k);
  return v && Date.now() - v.at <= 10 * 60 * 1000 ? v : null;
}

const putConn = (c: Connection) => {
  const data = JSON.stringify(c);
  getDb().insert(studioConnections).values({ id: c.id, locationId: c.locationId, userId: c.userId, app: c.app, data })
    .onConflictDoUpdate({ target: studioConnections.id, set: { data } }).run();
  return c;
};
const parseConn = (data: string) => { try { return JSON.parse(data) as Connection; } catch { return null; } };
/** One a member and app: connecting ChatGPT again replaces the old one. */
export function connect(c: Omit<Connection, "id" | "connectedAt" | "lastUsedAt">) {
  getDb().select().from(studioConnections).where(and(eq(studioConnections.locationId, c.locationId), eq(studioConnections.userId, c.userId), eq(studioConnections.app, c.app))).all()
    .forEach((r) => remove(r.id));
  const conn = putConn({ ...c, id: `lda_${random(12)}`, connectedAt: new Date().toISOString(), lastUsedAt: null, checkedAt: new Date().toISOString() });
  const cl = getClient(c.clientId);
  if (cl) putClient({ ...cl, lastUsedAt: conn.connectedAt });
  return conn;
}
export function find(id: string): Connection | null {
  const row = getDb().select().from(studioConnections).where(eq(studioConnections.id, String(id || ""))).limit(1).all()[0];
  return row ? parseConn(row.data) : null;
}
export const forPractice = (locationId: string) =>
  getDb().select().from(studioConnections).where(eq(studioConnections.locationId, String(locationId))).all()
    .map((r) => parseConn(r.data)).filter((c): c is Connection => !!c)
    .sort((a, b) => String(b.connectedAt).localeCompare(String(a.connectedAt)));
export function remove(id: string) {
  getDb().delete(studioRefresh).where(eq(studioRefresh.connectionId, id)).run();
  return getDb().delete(studioConnections).where(eq(studioConnections.id, id)).run().changes > 0;
}
export function markChecked(id: string) {
  const c = find(id);
  if (c) putConn({ ...c, checkedAt: new Date().toISOString() });
}

/** A new refresh token for the connection; only its hash is kept. */
export function issueRefresh(connId: string) {
  if (!find(connId)) return "";
  const now = Date.now();
  getDb().delete(studioRefresh).where(lt(studioRefresh.exp, now)).run();
  const token = random(40);
  getDb().insert(studioRefresh).values({ hash: hash(token), connectionId: connId, exp: now + REFRESH_DAYS * DAY, usedAt: null }).run();
  return token;
}
/** Use a refresh token once. A second use within two minutes still works, because ChatGPT and Claude may retry after a dropped answer. */
export function useRefresh(token: string, clientId: string): Connection | null {
  const row = getDb().select().from(studioRefresh).where(eq(studioRefresh.hash, hash(token || ""))).limit(1).all()[0];
  if (!row) return null;
  const now = Date.now();
  const c = find(row.connectionId);
  if (!c || c.clientId !== clientId || row.exp <= now || (row.usedAt && now - row.usedAt > 2 * 60 * 1000)) return null;
  if (!row.usedAt) getDb().update(studioRefresh).set({ usedAt: now }).where(eq(studioRefresh.hash, row.hash)).run();
  return c;
}
export const revokeRefresh = (token: string) => { getDb().delete(studioRefresh).where(eq(studioRefresh.hash, hash(token || ""))).run(); };
export const refreshStored = (token: string) => !!getDb().select().from(studioRefresh).where(eq(studioRefresh.hash, hash(token))).limit(1).all()[0];

/** Last used, written at most once a minute a connection. */
const touched = new Map<string, number>();
export function touch(id: string) {
  if (Date.now() - (touched.get(id) || 0) < 60 * 1000) return;
  touched.set(id, Date.now());
  const c = find(id);
  if (c) putConn({ ...c, lastUsedAt: new Date().toISOString() });
}
export const view = (c: Connection, viewerUserId: string) => ({
  id: c.id, app: c.app, appLabel: appLabel(c.app), userName: c.userName, mine: String(c.userId) === String(viewerUserId || ""),
  connectedAt: c.connectedAt, lastUsedAt: c.lastUsedAt,
});
