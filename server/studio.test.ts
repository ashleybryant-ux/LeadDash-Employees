import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import crypto from "node:crypto";
import type { Server } from "node:http";
import { ENV } from "./_core/env";
import * as R from "./studio/rules";
import * as S from "./studio/store";
import { registerStudio, sweep } from "./studio/routes";
import { registerStudioConnector, redirectOk, pkceOk, metadataClientId, TOOLS, type Check } from "./studio/connector";

/**
 * Content Studio on this server, for LeadDash EHR (2026-12-20): the EHR's
 * signed calls, one practice never reaching another's scripts or videos, the
 * ChatGPT and Claude connector start to finish (sign-in at LeadDash EHR),
 * the hourly check with LeadDash EHR, refresh tokens, disconnecting and the
 * 30-day sweep. Made-up practices only.
 */

const SECRET = "studio-test-secret";
(ENV as { ehrLinkSecret: string }).ehrLinkSecret = SECRET;
const now = () => Math.floor(Date.now() / 1000);
const studioPass = (loc: string, id: string, admin = false) => S.signPass({ use: "studio", loc, user: { id, email: `${id}@example.test`, name: `Person ${id}` }, admin, iat: now(), exp: now() + 300 }, SECRET);

let server: Server;
let base = "";
let answer: Check | null = { on: true, signedOut: false };
const asked: string[] = [];
beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.use(express.urlencoded({ extended: true }));
  registerStudio(app);
  registerStudioConnector(app, { ask: async (c) => { asked.push(c.id); return answer; } });
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server?.close());

const call = async (pass: string, name: string, body: unknown = {}) => {
  const r = await fetch(`${base}/api/ehr-studio/${name}`, { method: "POST", headers: { "x-ehr-studio": pass, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const post = async (path: string, body: Record<string, string>, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body).toString() });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const rpc = async (token: string, method: string, params: unknown = {}, id: number | null = 1) => {
  const r = await fetch(`${base}/studio/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) });
  return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
};
const tool = async (token: string, name: string, args: unknown = {}) => (await rpc(token, "tools/call", { name, arguments: args })).body.result;

const verifier = crypto.randomBytes(40).toString("base64url");
const challengeOf = crypto.createHash("sha256").update(verifier).digest("base64url");

/** Connect one member, the way ChatGPT or Claude does, with LeadDash EHR's Allow played by signing its pass here. */
async function connect(loc: string, userId: string, name: string, redirect: string) {
  const reg = await fetch(`${base}/studio/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: "none" }) });
  expect(reg.status).toBe(201);
  const cid = ((await reg.json()) as any).client_id;
  const go = await fetch(`${base}/studio/oauth/authorize?response_type=code&client_id=${cid}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challengeOf}&code_challenge_method=S256&state=st1`, { redirect: "manual" });
  expect(go.status).toBe(302);
  const ehr = new URL(go.headers.get("location")!);
  expect(ehr.origin + ehr.pathname).toBe(`${ENV.ehrApiUrl}/api/content-studio-connect/sign-in`);
  const ask = S.readPass<any>(ehr.searchParams.get("ask")!, "studio-ask", SECRET);
  expect(ask.redirect_uri).toBe(redirect);
  const member = S.signPass({ use: "studio-member", jti: crypto.randomUUID(), ask, loc, user: { id: userId, name: `Person ${userId}`, email: `${userId}@example.test` }, iat: now(), exp: now() + 300 }, SECRET);
  const back = await fetch(`${base}/studio/oauth/return?m=${encodeURIComponent(member)}`, { redirect: "manual" });
  expect(back.status).toBe(302);
  const to = new URL(back.headers.get("location")!);
  expect(to.searchParams.get("state")).toBe("st1");
  const again = await fetch(`${base}/studio/oauth/return?m=${encodeURIComponent(member)}`, { redirect: "manual" });
  expect(again.status).toBe(400);
  const tok = await post("/studio/oauth/token", { grant_type: "authorization_code", code: to.searchParams.get("code")!, redirect_uri: redirect, client_id: cid, code_verifier: verifier });
  expect(tok.status).toBe(200);
  return { cid, code: to.searchParams.get("code")!, tokens: tok.body };
}

describe("Content Studio rules", () => {
  it("reads scripts, keeps no em dashes and knows the guide", () => {
    const s = R.readScript({ title: "One \u2014 two", kind: "nope", hooks: ["Hi \u2014 there", ""], outline: [{ title: "A" }, { detail: "x" }] });
    expect(s.title).toBe("One, two");
    expect(s.kind).toBe("ad");
    expect(s.hooks).toEqual(["Hi, there"]);
    expect(s.outline.length).toBe(1);
    expect(R.writingGuide()).toMatch(/em dashes/);
    expect(R.cleanup([{ word: "um,", start: 0, end: 0.2 }, { word: "Hi", start: 2, end: 2.3 }]).pauses.length).toBe(1);
    expect(R.reminderDue({ uploadedAt: new Date(Date.now() - 24 * 864e5).toISOString(), status: "ready", remindersSent: [] })).toBe(7);
  });
  it("checks sign-in details", () => {
    expect(redirectOk("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(redirectOk("http://evil.example/cb")).toBe(false);
    expect(redirectOk("http://localhost:3000/cb")).toBe(true);
    expect(pkceOk(verifier, challengeOf)).toBe(true);
    expect(pkceOk(`${verifier}x`, challengeOf)).toBe(false);
    expect(metadataClientId("https://claude.ai/oauth/claude-code-client-metadata")).toBe(true);
    expect(metadataClientId("https://127.0.0.1/x")).toBe(false);
    expect(TOOLS.some((t) => /delete/.test(t.name))).toBe(false);
  });
});

describe("Content Studio calls from LeadDash EHR", () => {
  it("refuses a pass it did not get from LeadDash EHR", async () => {
    expect((await call("nope", "screen")).status).toBe(401);
    const forged = S.signPass({ use: "studio", loc: "locA", user: { id: "u1" }, iat: now(), exp: now() + 300 }, "wrong");
    expect((await call(forged, "screen")).status).toBe(401);
    const chat = S.signPass({ use: "chat", loc: "locA", user: { id: "u1" }, iat: now(), exp: now() + 300 }, SECRET);
    expect((await call(chat, "screen")).status).toBe(401);
  });
  it("keeps each practice's scripts, settings and connections to itself", async () => {
    const a = studioPass("locA", "u1");
    const saved = await call(a, "scriptSave", { title: "Ad", kind: "ad", script: "Hello.", locationId: "locB" });
    expect(saved.body.result.script.source).toBe("screen");
    expect((await call(a, "screen")).body.result.scripts.length).toBe(1);
    expect((await call(studioPass("locB", "u1"), "screen")).body.result.scripts.length).toBe(0);
    expect((await call(studioPass("locB", "u9"), "scriptUpdate", { id: saved.body.result.script.id, title: "taken" })).status).toBe(404);
    expect((await call(a, "settings", { emailReminders: false })).status).toBe(403);
    expect((await call(studioPass("locA", "u2", true), "settings", { emailReminders: false })).status).toBe(200);
    expect((await call(a, "screen")).body.result.settings.emailReminders).toBe(false);
    expect((await call(a, "videoStart", { name: "x", type: "video/mp4", size: 10 })).body.code).toBe("NO_STORAGE");
    expect((await call(a, "nope")).status).toBe(404);
  });
});

describe("the Content Studio connector", () => {
  it("signs in through LeadDash EHR, saves and reads scripts, and stays in one practice", async () => {
    const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/studio/mcp`)).json() as any;
    expect(meta.resource).toBe(`${ENV.appUrl}/studio/mcp`);
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server/studio`)).json() as any;
    expect(as.token_endpoint).toBe(`${ENV.appUrl}/studio/oauth/token`);
    const none = await rpc("", "tools/list");
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/studio/mcp");

    const gpt = await connect("locC", "u1", "ChatGPT", "https://chatgpt.com/connector_platform_oauth_redirect");
    const cla = await connect("locD", "u9", "Claude", "https://claude.ai/api/mcp/auth_callback");
    expect((await post("/studio/oauth/token", { grant_type: "authorization_code", code: gpt.code, client_id: gpt.cid, code_verifier: verifier })).status).toBe(400);

    const init = await rpc(gpt.tokens.access_token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.body.result.serverInfo.name).toBe("leaddash-content-studio");
    expect((await rpc(gpt.tokens.access_token, "notifications/initialized", {}, null)).status).toBe(202);
    expect((await rpc(gpt.tokens.access_token, "tools/list")).body.result.tools.length).toBe(7);

    const saved = await tool(gpt.tokens.access_token, "save_script", { title: "Couples ad \u2014 v1", kind: "ad", hooks: ["Same fight?"], script: "Hi \u2014 there." });
    expect(saved.isError).toBeUndefined();
    const id = saved.structuredContent.script.id;
    expect(S.entry("locC").scripts[0].savedBy).toBe("Person u1 in ChatGPT");
    expect(S.entry("locC").scripts[0].title).toBe("Couples ad, v1");
    expect((await tool(gpt.tokens.access_token, "update_script", { id, script: "New." })).isError).toBeUndefined();
    expect(S.entry("locC").scripts[0].hooks).toEqual(["Same fight?"]);
    expect((await tool(cla.tokens.access_token, "get_script", { id })).isError).toBe(true);
    expect((await tool(cla.tokens.access_token, "list_scripts")).structuredContent.scripts.length).toBe(0);

    S.change("locC", (e) => { e.videos = [{ id: "v1", name: "Take 1", type: "video/mp4", size: 5, key: "k", status: "ready", durationSec: 65, uploadedAt: new Date().toISOString(), words: [{ word: "Hello", start: 0, end: 0.4 }, { word: "um,", start: 0.5, end: 0.7 }, { word: "friends.", start: 0.8, end: 1.2 }] }]; });
    expect((await tool(gpt.tokens.access_token, "get_video_transcript", { id: "v1" })).structuredContent.transcript).toBe("Hello friends.");
    expect((await tool(cla.tokens.access_token, "get_video_transcript", { id: "v1" })).isError).toBe(true);

    /* the screen shows the member their own connection; another member sees nothing; an administrator sees all */
    expect((await call(studioPass("locC", "u1"), "screen")).body.result.connections.length).toBe(1);
    expect((await call(studioPass("locC", "u2"), "screen")).body.result.connections.length).toBe(0);
    expect((await call(studioPass("locC", "u2", true), "screen")).body.result.connections.length).toBe(1);

    /* refresh rotates; tokens are kept hashed */
    const r1 = await post("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: gpt.tokens.refresh_token, client_id: gpt.cid });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(gpt.tokens.refresh_token);
    expect((await post("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: cla.cid })).status).toBe(400);

    /* disconnecting from another practice's screen does nothing; from its own, it ends it at once */
    const connId = S.forPractice("locC")[0].id;
    expect((await call(studioPass("locD", "u9", true), "disconnect", { id: connId })).status).toBe(404);
    expect((await call(studioPass("locC", "u1"), "disconnect", { id: connId })).status).toBe(200);
    expect((await rpc(r1.body.access_token, "tools/list")).status).toBe(401);
    expect((await post("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: gpt.cid })).status).toBe(400);
  });

  it("asks LeadDash EHR once an hour, and stops when the practice is off or the member was signed out", async () => {
    const c = await connect("locE", "u3", "Claude", "https://claude.ai/api/mcp/auth_callback");
    const id = S.forPractice("locE")[0].id;
    expect((await tool(c.tokens.access_token, "list_scripts")).isError).toBeUndefined();
    expect(asked.includes(id)).toBe(false);
    /* two hours on: the practice is off, the tools refuse */
    const fresh = await connect("locF", "u4", "Claude", "https://claude.ai/api/mcp/auth_callback");
    const fid = S.forPractice("locF")[0].id;
    const stale = { ...S.find(fid)!, checkedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() };
    (await import("./db")).getDb().update((await import("../drizzle/schema")).studioConnections).set({ data: JSON.stringify(stale) }).where((await import("drizzle-orm")).eq((await import("../drizzle/schema")).studioConnections.id, fid)).run();
    answer = { on: false, signedOut: false };
    expect((await tool(fresh.tokens.access_token, "list_scripts")).isError).toBe(true);
    expect(asked.includes(fid)).toBe(true);
    answer = { on: true, signedOut: true };
    expect((await rpc(fresh.tokens.access_token, "tools/call", { name: "list_scripts", arguments: {} })).status).toBe(401);
    expect(S.find(fid)).toBeNull();
    answer = { on: true, signedOut: false };
  });
});

describe("the 30-day sweep", () => {
  it("sends the 7-day reminder once and deletes at 30 days", async () => {
    const sent: string[] = [];
    const mail = async (to: string, subject: string) => { sent.push(`${to}|${subject}`); };
    S.change("locS", (e) => {
      e.videos = [
        { id: "a", name: "Old", type: "video/mp4", size: 1, key: "a", status: "ready", uploadedAt: new Date(Date.now() - 24 * 864e5).toISOString(), byEmail: "m@example.test", remindersSent: [] },
        { id: "b", name: "Gone", type: "video/mp4", size: 1, key: "b", status: "ready", uploadedAt: new Date(Date.now() - 31 * 864e5).toISOString(), byEmail: "m@example.test" },
      ];
    });
    await sweep(Date.now(), mail);
    await sweep(Date.now(), mail);
    expect(sent).toEqual(['m@example.test|Your video "Old" is deleted in 7 days']);
    expect(S.entry("locS").videos.map((v) => v.id)).toEqual(["a"]);
  });
});
