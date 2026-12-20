import crypto from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import { ENV } from "../_core/env";
import * as R from "./rules";
import * as S from "./store";
import * as A from "./account";

/**
 * Content Studio's ChatGPT and Claude connector (2026-12-20).
 *
 * LeadDash Growth members write with the ChatGPT or Claude they already pay
 * for. They add the connector once:
 *   https://employees.leaddash.io/studio/mcp
 * and sign in with the same email and code as Content Studio (account.ts).
 * This is a different connector from the Employees app's own secret link
 * (mcp.ts): it reaches one member's Content Studio and nothing else. All of
 * it runs on this server; nothing is on the LeadDash EHR server.
 *
 * SIGNING IN (OAuth 2.1 with PKCE and dynamic registration)
 *   /studio/oauth/register   ChatGPT or Claude registers itself
 *   /studio/oauth/authorize  checks the request, then opens the sign-in page
 *                            /studio/connect with a signed request (use
 *                            "studio-ask", 15 minutes)
 *   /studio/connect          the member signs in (email, code) and presses
 *                            Allow (/studio/api/connect/allow), which makes the
 *                            connection and the one-time code
 *   /studio/oauth/token      code (with PKCE) or refresh token for tokens
 * The access token opens /studio/mcp and nothing else, for one hour.
 *
 * EVERY CALL checks the connection still exists (members disconnect in
 * Content Studio, Settings). At most once an hour it also checks the member
 * is still on Growth (the "growth customer" tag); a member who left gets a
 * refusal until they are back on Growth.
 *
 * WHAT A CONNECTION CAN DO: the tools below, in the member's own Content
 * Studio. It cannot delete anything.
 */

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const ACCESS_SECONDS = 3600;
const SCOPE = "content";

export const base = () => ENV.appUrl.replace(/\/+$/, "");
export const issuer = () => `${base()}/studio`;
export const connectorUrl = () => `${base()}/studio/mcp`;
const studioLink = () => `${base()}/studio`;

/* ---------------- access tokens ---------------- */
const accessKey = () => A.studioKey("access");
const askKey = () => A.studioKey("ask");
export function accessToken(c: S.Connection) {
  const now = Math.floor(Date.now() / 1000);
  return S.signPass({ use: "studio-access", cid: c.id, sub: c.userId, loc: c.locationId, aud: connectorUrl(), iat: now, exp: now + ACCESS_SECONDS }, accessKey());
}
export function readAccess(token: string) {
  if (!ENV.secretsKey) return null;
  const t = S.readPass<{ cid: string; sub: string; loc: string; aud: string }>(token, "studio-access", accessKey());
  return t && t.aud === connectorUrl() ? t : null;
}

/* ---------------- sign-in checks ---------------- */
export function redirectOk(uri: string) {
  let u: URL;
  try { u = new URL(String(uri)); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return !!u.hostname;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  return false;
}
export function pkceOk(verifier: string, challenge: string) {
  const v = String(verifier || "");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v) || !challenge) return false;
  const a = Buffer.from(crypto.createHash("sha256").update(v).digest("base64url"));
  const b = Buffer.from(String(challenge));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function metadataClientId(id: string) {
  let u: URL;
  try { u = new URL(String(id)); } catch { return false; }
  if (u.protocol !== "https:" || u.pathname === "/" || u.hash || u.username || u.password) return false;
  const h = u.hostname;
  return !(h === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || !h.includes("."));
}

/* ---------------- the tools ---------------- */
const kindKeys = R.KINDS.map((k) => k.key);
const outlineSchema = { type: "array", description: "The outline of the script.", items: { type: "object", properties: { title: { type: "string" }, detail: { type: "string", description: "One sentence." } }, required: ["title"] } };
const ro = (title: string) => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
export const TOOLS = [
  {
    name: "get_writing_guide",
    title: "Get the LeadDash writing guide",
    description: "How LeadDash wants Content Studio scripts written: the kinds of script (ad, webinar, course, social post, booking page video, email video), how long each is, the tones, and the rules (no client details, no invented facts, no em dashes). Read this before writing a script for Content Studio.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ro("Get the LeadDash writing guide"),
  },
  {
    name: "save_script",
    title: "Save a script to Content Studio",
    description: "Save a script to the member's LeadDash Content Studio, where they copy it to the teleprompter and record it. Use it when the member asks to save a script, or says they like one. Never put a client's name or details in a script.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short name for the script." },
        kind: { type: "string", enum: kindKeys, description: "What the script is for." },
        topic: { type: "string", description: "What the member asked for, in a sentence or two." },
        hooks: { type: "array", items: { type: "string" }, description: "Opening hooks, one or two sentences each." },
        script: { type: "string", description: "The full script to read on camera, paragraphs separated by a blank line." },
        outline: outlineSchema,
      },
      required: ["title", "kind", "script"],
    },
    annotations: { title: "Save a script to Content Studio", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "list_scripts",
    title: "List saved scripts",
    description: "List the scripts saved in the member's Content Studio, newest first, with their ids.",
    inputSchema: { type: "object", properties: { search: { type: "string", description: "Words to look for in the title or topic." }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    annotations: ro("List saved scripts"),
  },
  {
    name: "get_script",
    title: "Read a saved script",
    description: "Read one saved script in full: hooks, script and outline.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The script id from list_scripts." } }, required: ["id"], additionalProperties: false },
    annotations: ro("Read a saved script"),
  },
  {
    name: "update_script",
    title: "Update a saved script",
    description: "Change a saved script. Only the parts given are changed; the rest stays as it is. Use it when the member asks to change a script that is already saved.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The script id from list_scripts." }, title: { type: "string" }, kind: { type: "string", enum: kindKeys }, topic: { type: "string" }, hooks: { type: "array", items: { type: "string" } }, script: { type: "string" }, outline: outlineSchema },
      required: ["id"],
    },
    annotations: { title: "Update a saved script", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_videos",
    title: "List Content Studio videos",
    description: "List the videos the member has uploaded to Content Studio, with their ids, length, and the days left before each is deleted (videos are kept 30 days).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ro("List Content Studio videos"),
  },
  {
    name: "get_video_transcript",
    title: "Read a video's transcript",
    description: "Read what was said in an uploaded video, filler words left out, for writing its caption, post or email. The member makes the transcript first with Get transcript in Content Studio.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The video id from list_videos." } }, required: ["id"], additionalProperties: false },
    annotations: ro("Read a video's transcript"),
  },
];

type Who = { locationId: string; userId: string; userName: string; app: string };
const kindLabel = (k: string) => (R.kindOf(k) || { label: k }).label;
const day = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
};
const clock = (s?: number) => { const t = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
const ok = (text: string, data?: Record<string, unknown>) => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}) });
const bad = (text: string) => ({ content: [{ type: "text", text }], isError: true });
const brief = (s: R.Script) => ({ id: s.id, title: s.title, kind: s.kind, kindLabel: kindLabel(s.kind), savedAt: s.savedAt, savedBy: s.savedBy || "", firstHook: (s.hooks || [])[0] || "" });
const full = (s: R.Script) => ({ ...brief(s), topic: s.topic || "", hooks: s.hooks || [], script: s.script || "", outline: s.outline || [] });
const asText = (s: R.Script) =>
  [
    `${s.title} (${kindLabel(s.kind)}, saved ${day(s.savedAt)})`,
    s.hooks?.length ? `Hooks:\n${s.hooks.map((h, i) => `${i + 1}. ${h}`).join("\n")}` : "",
    s.script ? `Script:\n${s.script}` : "",
    s.outline?.length ? `Outline:\n${s.outline.map((o, i) => `${i + 1}. ${o.title}${o.detail ? `: ${o.detail}` : ""}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");

export function runTool(name: string, args: any, who: Who) {
  const a = args && typeof args === "object" ? args : {};
  const loc = who.locationId;
  const from = who.app === "chatgpt" ? "ChatGPT" : who.app === "claude" ? "Claude" : "an AI app";
  const by = `${R.text(who.userName, 100)} in ${from}`;
  switch (name) {
    case "get_writing_guide":
      return ok(R.writingGuide(), { kinds: R.KINDS.map((k) => ({ key: k.key, label: k.label, length: k.length })), tones: R.TONES.map((t) => t.label) });
    case "save_script": {
      const s = R.readScript(a);
      if (!String(a.script || "").trim() && !s.hooks.length) return bad("Nothing to save: give the script or the hooks.");
      const saved: R.Script = { ...s, id: S.uid("scr"), savedAt: new Date().toISOString(), savedBy: by, source: who.app };
      S.change(loc, (e) => { e.scripts = [saved, ...e.scripts].slice(0, 500); });
      return ok(`Saved "${saved.title}" to Content Studio. To record it, open Content Studio (${studioLink()}), choose the script under Saved scripts and press Copy to teleprompter.`, { script: brief(saved), link: studioLink() });
    }
    case "list_scripts": {
      const q = R.text(a.search, 100).toLowerCase();
      const n = Math.max(1, Math.min(50, Number(a.limit) || 20));
      const list = S.entry(loc).scripts.slice().sort((x, y) => String(y.savedAt).localeCompare(String(x.savedAt)))
        .filter((s) => !q || `${s.title} ${s.topic}`.toLowerCase().includes(q)).slice(0, n);
      if (!list.length) return ok(q ? `No saved scripts match "${q}".` : "No scripts are saved in Content Studio yet.", { scripts: [] });
      return ok(list.map((s) => `- ${s.title} (${kindLabel(s.kind)}, saved ${day(s.savedAt)}) id: ${s.id}`).join("\n"), { scripts: list.map(brief) });
    }
    case "get_script": {
      const s = S.entry(loc).scripts.find((x) => x.id === String(a.id || ""));
      return s ? ok(asText(s), { script: full(s) }) : bad("No saved script has that id. Use list_scripts to find it.");
    }
    case "update_script": {
      const id = String(a.id || "");
      const out = S.change(loc, (e) => {
        const i = e.scripts.findIndex((x) => x.id === id);
        if (i === -1) return null;
        const given: Record<string, unknown> = {};
        for (const k of ["title", "kind", "topic", "hooks", "script", "outline"]) if (a[k] !== undefined) given[k] = a[k];
        e.scripts[i] = { ...e.scripts[i], ...R.readScript({ ...e.scripts[i], ...given }), savedAt: new Date().toISOString(), savedBy: by };
        return e.scripts[i];
      });
      return out ? ok(`Updated "${out.title}" in Content Studio.`, { script: brief(out), link: studioLink() }) : bad("No saved script has that id. Use list_scripts to find it.");
    }
    case "list_videos": {
      const vids = S.entry(loc).videos.filter((v) => v.status === "ready").sort((x, y) => String(y.uploadedAt).localeCompare(String(x.uploadedAt)));
      if (!vids.length) return ok("No videos are in Content Studio right now.", { videos: [] });
      const rows = vids.map((v) => ({ id: v.id, name: v.name, length: clock(v.durationSec), uploadedAt: v.uploadedAt, daysLeft: R.daysLeft(v.uploadedAt || ""), hasTranscript: Array.isArray(v.words) && v.words.length > 0 }));
      return ok(rows.map((v) => `- ${v.name} (${v.length}, uploaded ${day(v.uploadedAt)}, deleted in ${v.daysLeft} days, ${v.hasTranscript ? "transcript ready" : "no transcript yet"}) id: ${v.id}`).join("\n"), { videos: rows });
    }
    case "get_video_transcript": {
      const v = S.entry(loc).videos.find((x) => x.id === String(a.id || "") && x.status === "ready");
      if (!v) return bad("No video has that id. Use list_videos to find it.");
      const c = R.cleanup(v.words || []);
      if (!c.words.length) return bad("This video has no transcript yet. In Content Studio, open the video in Edit and press Get transcript.");
      const skip = new Set(c.fillers);
      const said = c.words.filter((_w, i) => !skip.has(i)).map((w) => w.word).join(" ").replace(/\s+([,.!?;:])/g, "$1");
      return ok(said, { video: { id: v.id, name: v.name, length: clock(v.durationSec) }, transcript: said });
    }
    default:
      return null;
  }
}

/** One MCP message in, one answer out (null for a notification). */
export function handle(msg: any, who: Who) {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg && msg.id !== undefined ? msg.id : null, error: { code, message } });
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    if (msg && typeof msg === "object" && msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) return null;
    return error(-32600, "Invalid request");
  }
  if (msg.id === undefined || msg.id === null) return null;
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize": {
      const asked = String(p.protocolVersion || "");
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "leaddash-content-studio", title: "LeadDash Content Studio", version: "1.0.0" },
        instructions: "LeadDash Content Studio holds this member's marketing video scripts and videos. Read get_writing_guide before writing a script, show the member what you wrote, and save it with save_script when they ask. Never put a client's name or details in a script. This connection reaches Content Studio only.",
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(p.name || "");
      if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
      try { return reply(runTool(name, p.arguments, who)); } catch { return reply(bad("That did not work. Try again in a minute.")); }
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default: return error(-32601, `Method not found: ${msg.method}`);
  }
}

/* ---------------- still on Growth? ---------------- */
export type Check = { on: boolean };
/** Is the member still on Growth? null if the LeadDash platform did not answer. */
export async function askPlatform(c: S.Connection, lookup: typeof A.lookupMember = A.lookupMember): Promise<Check | null> {
  try {
    const m = await lookup(c.userEmail);
    return { on: !!m && m.key === c.locationId };
  } catch {
    return null;
  }
}

/* ---------------- the routes ---------------- */
export function registerStudioConnector(app: Express, deps: { ask?: (c: S.Connection) => Promise<Check | null>; lookup?: typeof A.lookupMember } = {}) {
  const ask = deps.ask || ((c: S.Connection) => askPlatform(c, deps.lookup));
  const open = (res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id");
    res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  };
  const oauthError = (res: Response, status: number, error: string, description: string) => { open(res); res.status(status).json({ error, error_description: description }); };
  const counts = new Map<string, { n: number; at: number }>();
  const tooMany = (key: string, max: number) => {
    const now = Date.now();
    const c = counts.get(key) || { n: 0, at: now };
    if (now - c.at > 15 * 60 * 1000) { c.n = 0; c.at = now; }
    c.n += 1;
    counts.set(key, c);
    if (counts.size > 20000) counts.clear();
    return c.n > max;
  };
  const backTo = (uri: string, params: Record<string, string | undefined>) => {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
    return u.toString();
  };
  const plain = (res: Response, title: string, body: string) =>
    res.status(400).type("html").send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;background:#F8FAFB;margin:0"><main style="max-width:440px;margin:48px auto;background:#fff;border:1px solid #d5dcd8;border-radius:16px;padding:28px"><h1 style="font-size:21px;margin:0 0 8px">${title}</h1><p>${body}</p></main></body></html>`);

  /* discovery */
  const protectedResource = (_req: Request, res: Response) => { open(res); res.json({ resource: connectorUrl(), authorization_servers: [issuer()], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "LeadDash Content Studio" }); };
  app.get(["/.well-known/oauth-protected-resource/studio/mcp", "/studio/mcp/.well-known/oauth-protected-resource"], protectedResource);
  const authServer = (_req: Request, res: Response) => {
    open(res);
    res.json({
      issuer: issuer(),
      authorization_endpoint: `${issuer()}/oauth/authorize`,
      token_endpoint: `${issuer()}/oauth/token`,
      registration_endpoint: `${issuer()}/oauth/register`,
      revocation_endpoint: `${issuer()}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: [SCOPE],
      client_id_metadata_document_supported: true,
      service_documentation: studioLink(),
    });
  };
  app.get(["/.well-known/oauth-authorization-server/studio", "/.well-known/openid-configuration/studio", "/studio/.well-known/oauth-authorization-server", "/studio/.well-known/openid-configuration"], authServer);
  app.options(["/studio/mcp", "/studio/oauth/token", "/studio/oauth/register", "/studio/oauth/revoke"], (_req, res) => { open(res); res.status(204).end(); });

  /* registration */
  app.post("/studio/oauth/register", express.json({ limit: "20kb" }), (req, res) => {
    if (tooMany(`reg:${req.ip || ""}`, 300)) return oauthError(res, 429, "slow_down", "Too many registrations. Try again later.");
    if (S.clientCount() > 20000) return oauthError(res, 503, "temporarily_unavailable", "Try again later.");
    const b = req.body || {};
    const uris: string[] = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
    if (!uris.length || !uris.every(redirectOk)) return oauthError(res, 400, "invalid_redirect_uri", "Each redirect_uri must be an https address, or localhost for a desktop app.");
    const method = ["none", "client_secret_post", "client_secret_basic"].includes(b.token_endpoint_auth_method) ? b.token_endpoint_auth_method : "client_secret_basic";
    const { client, secret } = S.registerClient({ name: b.client_name, redirectUris: uris, authMethod: method });
    open(res);
    res.status(201).json({
      client_id: client.id, client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000), client_name: client.name, redirect_uris: client.redirectUris,
      token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: SCOPE,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    });
  });

  /* A client named by its metadata document's address: fetched once a day, https only, small and quick. */
  async function clientFor(clientId: string): Promise<S.Client | null> {
    const known = S.getClient(clientId);
    if (known && (!known.metadata || Date.now() - Date.parse(known.fetchedAt || "") < 24 * 3600 * 1000)) return known;
    if (!metadataClientId(clientId)) return known;
    try {
      const r = await fetch(clientId, { redirect: "error", headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
      const raw = await r.text();
      if (!r.ok || raw.length > 64 * 1024) return known;
      const d = JSON.parse(raw);
      const uris = Array.isArray(d.redirect_uris) ? d.redirect_uris.map(String).filter(redirectOk) : [];
      if (d.client_id !== clientId || !uris.length) return known;
      return S.rememberMetadataClient(clientId, d.client_name, uris);
    } catch {
      return known;
    }
  }

  /* authorize: check, then on to the sign-in page */
  app.get("/studio/oauth/authorize", async (req, res) => {
    const q = req.query as Record<string, string>;
    const client = await clientFor(String(q.client_id || ""));
    if (!client) return plain(res, "This connection could not start", "Remove LeadDash from your ChatGPT or Claude and add it again.");
    const redirectUri = String(q.redirect_uri || (client.redirectUris.length === 1 ? client.redirectUris[0] : ""));
    if (!client.redirectUris.includes(redirectUri)) return plain(res, "This connection could not start", "The app asked to send you somewhere it did not register. Remove LeadDash from your ChatGPT or Claude and add it again.");
    const fail = (error: string, d: string) => res.redirect(302, backTo(redirectUri, { error, error_description: d, state: q.state }));
    if (q.response_type !== "code") return fail("unsupported_response_type", "Only code is supported.");
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || ""))) return fail("invalid_request", "PKCE with S256 is required.");
    if (!ENV.secretsKey) return fail("temporarily_unavailable", "The connector is not set up yet.");
    const now = Math.floor(Date.now() / 1000);
    const askPass = S.signPass({
      use: "studio-ask", client_id: client.id, app: S.appLabel(S.appFor(redirectUri, client.name)), redirect_uri: redirectUri,
      code_challenge: String(q.code_challenge), state: String(q.state || "").slice(0, 2000), iat: now, exp: now + 15 * 60,
    }, askKey());
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, `${base()}/studio/connect?ask=${encodeURIComponent(askPass)}`);
  });

  /* the sign-in page's question: who is asking (shown on the page) */
  app.post("/studio/api/connect/ask", express.json({ limit: "20kb" }), (req, res) => {
    const ask = S.readPass<{ app: string }>(String((req.body && req.body.ask) || ""), "studio-ask", askKey());
    if (!ask) return res.status(400).json({ success: false, error: "This sign-in ran out. Go back to ChatGPT or Claude and connect LeadDash again." });
    res.json({ success: true, app: ask.app === "ChatGPT" || ask.app === "Claude" ? ask.app : "your AI app" });
  });
  /* Allow, or Cancel, from the signed-in member */
  app.post("/studio/api/connect/allow", express.json({ limit: "20kb" }), (req, res, next) => {
    const b = req.body || {};
    const ask = S.readPass<{ client_id: string; app: string; redirect_uri: string; code_challenge: string; state: string }>(String(b.ask || ""), "studio-ask", askKey());
    if (!ask || !ask.redirect_uri) return res.status(400).json({ success: false, error: "This sign-in ran out. Go back to ChatGPT or Claude and connect LeadDash again." });
    if (b.deny) return res.json({ success: true, redirect: backTo(ask.redirect_uri, { error: "access_denied", error_description: "The member cancelled.", state: ask.state }) });
    (res.locals as any).ask = ask;
    next();
  }, A.requireMember(deps.lookup), (req: A.StudioRequest, res: Response) => {
    const ask = (res.locals as any).ask;
    const client = S.getClient(ask.client_id);
    if (!client || !client.redirectUris.includes(ask.redirect_uri)) return res.status(400).json({ success: false, error: "This connection could not start. Remove LeadDash from your ChatGPT or Claude and add it again." });
    const m = req.member!;
    const conn = S.connect({ locationId: m.key, userId: m.key, userName: m.name, userEmail: m.email, clientId: client.id, clientName: client.name, app: S.appFor(ask.redirect_uri, client.name) });
    const code = S.saveCode({ connId: conn.id, clientId: client.id, redirectUri: ask.redirect_uri, challenge: ask.code_challenge });
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, redirect: backTo(ask.redirect_uri, { code, state: ask.state, iss: issuer() }) });
  });

  /* tokens */
  const clientAuth = (req: Request) => {
    const b = req.body || {};
    let id = String(b.client_id || "");
    let sec = String(b.client_secret || "");
    const h = String(req.headers.authorization || "");
    if (h.startsWith("Basic ")) {
      try { const [u, p] = Buffer.from(h.slice(6), "base64").toString("utf8").split(":"); id = decodeURIComponent(u || ""); sec = decodeURIComponent(p || ""); } catch { /* bad header */ }
    }
    const client = S.getClient(id);
    return client && S.secretOk(client, sec) ? client : null;
  };
  const tokens = (c: S.Connection) => ({ access_token: accessToken(c), token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: S.issueRefresh(c.id), scope: SCOPE });
  const form = [express.urlencoded({ extended: false, limit: "20kb" }), express.json({ limit: "20kb" })];
  app.post("/studio/oauth/token", ...form, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const b = req.body || {};
    const client = clientAuth(req);
    if (!client) return oauthError(res, 401, "invalid_client", "Unknown client.");
    if (tooMany(`tok:${client.id}`, 300)) return oauthError(res, 429, "slow_down", "Too many requests. Try again later.");
    if (b.grant_type === "authorization_code") {
      const c = S.takeCode(String(b.code || ""));
      if (!c || c.clientId !== client.id || (b.redirect_uri && b.redirect_uri !== c.redirectUri) || !pkceOk(String(b.code_verifier || ""), c.challenge)) return oauthError(res, 400, "invalid_grant", "The sign-in code is not valid. Connect again.");
      const conn = S.find(c.connId);
      if (!conn) return oauthError(res, 400, "invalid_grant", "The connection is gone. Connect again.");
      open(res);
      return res.json(tokens(conn));
    }
    if (b.grant_type === "refresh_token") {
      const conn = S.useRefresh(String(b.refresh_token || ""), client.id);
      if (!conn) return oauthError(res, 400, "invalid_grant", "The connection was ended. Connect LeadDash again.");
      open(res);
      return res.json(tokens(conn));
    }
    return oauthError(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  });
  app.post("/studio/oauth/revoke", ...form, (req, res) => {
    const client = clientAuth(req);
    if (client && req.body && req.body.token) S.revokeRefresh(String(req.body.token));
    open(res);
    res.status(200).end();
  });

  /* the connector */
  const challenge = (res: Response, why: string) => {
    open(res);
    res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${base()}/.well-known/oauth-protected-resource/studio/mcp"${why ? `, error="invalid_token", error_description="${why}"` : ""}`);
    res.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: why || "Sign in to LeadDash to use Content Studio." } });
  };
  app.post("/studio/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const h = String(req.headers.authorization || "");
    const claims = h.startsWith("Bearer ") ? readAccess(h.slice(7)) : null;
    if (!claims) return challenge(res, h ? "The sign-in ran out." : "");
    let conn = S.find(claims.cid);
    if (!conn || conn.userId !== claims.sub || conn.locationId !== claims.loc) return challenge(res, "This connection was ended.");
    const body = req.body;
    const list: any[] = Array.isArray(body) ? body : [body];
    const working = list.some((m) => m && m.method === "tools/call");
    if (tooMany(`mcp:${conn.id}`, 600)) { open(res); return res.status(429).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many requests. Try again in a few minutes." } }); }
    /* At most once an hour, check the member is still on Growth. */
    let off = false;
    if (working && Date.now() - Date.parse(conn.checkedAt || "") > 3600 * 1000) {
      const said = await ask(conn);
      if (said && said.on) S.markChecked(conn.id);
      if (said && !said.on) off = true;
      /* The LeadDash platform did not answer: keep working for a day from the last good check. */
      if (!said && Date.now() - Date.parse(conn.checkedAt || "") > 24 * 3600 * 1000) off = true;
      conn = S.find(conn.id) || conn;
    }
    open(res);
    if (working && off) {
      const no = (m: any) => ({ jsonrpc: "2.0", id: m && m.id !== undefined ? m.id : null, result: { content: [{ type: "text", text: "Content Studio is part of the LeadDash Growth plan, and this practice does not have it right now." }], isError: true } });
      return res.json(Array.isArray(body) ? list.map(no) : no(body));
    }
    S.touch(conn.id);
    const who = { locationId: conn.locationId, userId: conn.userId, userName: conn.userName, app: conn.app };
    const answers = list.map((m) => handle(m, who)).filter(Boolean);
    if (!answers.length) return res.status(202).end();
    res.json(Array.isArray(body) ? answers : answers[0]);
  });
  app.get("/studio/mcp", (_req, res) => { open(res); res.setHeader("Allow", "POST"); res.status(405).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Send MCP messages with POST." } }); });
  app.delete("/studio/mcp", (_req, res) => { open(res); res.status(405).end(); });
}
