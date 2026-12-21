import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import crypto from "node:crypto";
import type { Server } from "node:http";
import { eq } from "drizzle-orm";
import { ENV } from "./_core/env";
import { getDb } from "./db";
import { studioConnections } from "../drizzle/schema";
import * as R from "./studio/rules";
import * as S from "./studio/store";
import * as A from "./studio/account";
import { registerStudio, sweep } from "./studio/routes";
import { registerStudioConnector, redirectOk, pkceOk, metadataClientId, TOOLS, type Check } from "./studio/connector";

/**
 * Content Studio on this server (2026-12-20), for LeadDash Growth members,
 * with nothing on the LeadDash EHR server: who may sign in (the "growth
 * customer" tag), the email code, one member never reaching another's
 * scripts, videos or connections, the ChatGPT and Claude connector start to
 * finish, the hourly Growth check, refresh tokens, disconnecting and the
 * 30-day sweep. Made-up people only.
 */

/* The LeadDash platform, played here: who has the Growth tag. */
const members: Record<string, A.Member> = {
  "owner.a@example.test": { key: "ld-contactA", email: "owner.a@example.test", name: "Owner A", contactId: "contactA" },
  "owner.b@example.test": { key: "ld-contactB", email: "owner.b@example.test", name: "Owner B", contactId: "contactB" },
};
let gone = new Set<string>();
const lookup = async (email: string) => (gone.has(email) ? null : members[String(email).toLowerCase()] || null);
const mails: { to: string; subject: string; text: string }[] = [];
const mail = async (to: string, subject: string, text: string) => { mails.push({ to, subject, text }); };
let answer: Check | null = { on: true };
const asked: string[] = [];

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.use(express.urlencoded({ extended: true }));
  registerStudio(app, { lookup, mail });
  registerStudioConnector(app, { lookup, ask: async (c) => { asked.push(c.id); return answer; } });
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server?.close());

const session = (email: string) => A.sessionFor(members[email]);
const api = async (method: string, path: string, token: string, body?: unknown) => {
  const r = await fetch(`${base}/studio/api${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const form = async (path: string, body: Record<string, string>) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const rpc = async (token: string, method: string, params: unknown = {}, id: number | null = 1) => {
  const r = await fetch(`${base}/studio/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) });
  return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
};
const tool = async (token: string, name: string, args: unknown = {}) => (await rpc(token, "tools/call", { name, arguments: args })).body.result;

const verifier = crypto.randomBytes(40).toString("base64url");
const challengeOf = crypto.createHash("sha256").update(verifier).digest("base64url");

/** Connect one member, the way ChatGPT or Claude does. */
async function connect(email: string, name: string, redirect: string) {
  const reg = await fetch(`${base}/studio/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: "none" }) });
  expect(reg.status).toBe(201);
  const cid = ((await reg.json()) as any).client_id;
  const go = await fetch(`${base}/studio/oauth/authorize?response_type=code&client_id=${cid}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challengeOf}&code_challenge_method=S256&state=st1`, { redirect: "manual" });
  expect(go.status).toBe(302);
  const page = new URL(go.headers.get("location")!);
  expect(page.origin + page.pathname).toBe(`${ENV.appUrl}/studio/connect`);
  const ask = page.searchParams.get("ask")!;
  expect((await api("POST", "/connect/ask", "", { ask })).body.app).toBe(name);
  expect((await api("POST", "/connect/allow", "", { ask })).status).toBe(401);
  const allow = await api("POST", "/connect/allow", session(email), { ask });
  expect(allow.status).toBe(200);
  const to = new URL(allow.body.redirect);
  expect(to.searchParams.get("state")).toBe("st1");
  const tok = await form("/studio/oauth/token", { grant_type: "authorization_code", code: to.searchParams.get("code")!, redirect_uri: redirect, client_id: cid, code_verifier: verifier });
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

describe("who may use Content Studio", () => {
  it("is a contact with the growth customer tag, asked of the LeadDash platform", async () => {
    (ENV as { playbookPlatformToken: string }).playbookPlatformToken = "pit-test";
    const seen: string[] = [];
    const platform = (contact: any) => (async (url: any) => { seen.push(String(url)); return new Response(JSON.stringify({ contact })); }) as typeof fetch;
    const tagged = await A.lookupMember("Pat@Example.test", platform({ id: "c1", email: "pat@example.test", firstName: "Pat", tags: ["Growth Customer", "x"] }));
    expect(tagged).toEqual({ key: "ld-c1", email: "pat@example.test", name: "Pat", contactId: "c1" });
    expect(seen[0]).toContain("/contacts/search/duplicate?locationId=");
    expect(seen[0]).toContain("email=pat%40example.test");
    expect(await A.lookupMember("pat@example.test", platform({ id: "c1", email: "pat@example.test", tags: ["prospect"] }))).toBeNull();
    expect(await A.lookupMember("pat@example.test", platform({ id: "c2", email: "someone@else.test", tags: ["growth customer"] }))).toBeNull();
    expect(await A.lookupMember("pat@example.test", platform(null))).toBeNull();
    expect(await A.lookupMember("not an email", platform(null))).toBeNull();
    expect((await A.lookupMember("staff@leaddash.io", platform(null)))?.key).toMatch(/^ld-staff-/);
    await expect(A.lookupMember("pat@example.test", (async () => new Response("no", { status: 500 })) as typeof fetch)).rejects.toThrow();
  });

  it("signs in with an emailed code, says the same thing to anyone, and gives one use", async () => {
    expect((await api("POST", "/sign-in/code", "", { email: "stranger@example.test" })).status).toBe(200);
    expect(mails.length).toBe(0);
    expect((await api("POST", "/sign-in/code", "", { email: "owner.a@example.test" })).status).toBe(200);
    const code = /code is (\d{6})/.exec(mails[0].text)![1];
    expect((await api("POST", "/sign-in/verify", "", { email: "owner.a@example.test", code: code === "000000" ? "111111" : "000000" })).status).toBe(400);
    const ok = await api("POST", "/sign-in/verify", "", { email: "owner.a@example.test", code });
    expect(ok.status).toBe(200);
    expect((await api("GET", "/me", ok.body.session)).body.name).toBe("Owner A");
    expect((await api("POST", "/sign-in/verify", "", { email: "owner.a@example.test", code })).status).toBe(400);
    expect((await api("GET", "/me", "forged.token.here")).status).toBe(401);
    const otherKey = S.signPass({ use: "studio-session", key: "ld-contactB", email: "owner.b@example.test", iat: 1, exp: 9e9 }, "not-this-servers-key");
    expect((await api("GET", "", otherKey)).status).toBe(401);
  });
});

describe("Content Studio screen calls", () => {
  it("keeps each member's scripts and settings to themselves", async () => {
    const a = session("owner.a@example.test");
    const b = session("owner.b@example.test");
    const saved = await api("POST", "/scripts", a, { title: "Ad", kind: "ad", script: "Hello.", loc: "ld-contactB" });
    expect(saved.body.script.source).toBe("screen");
    expect((await api("GET", "", a)).body.scripts.length).toBe(1);
    expect((await api("GET", "", b)).body.scripts.length).toBe(0);
    expect((await api("PUT", `/scripts/${saved.body.script.id}`, b, { title: "taken" })).status).toBe(404);
    expect((await api("PUT", "/settings", a, { emailReminders: false })).status).toBe(200);
    expect((await api("GET", "", a)).body.settings.emailReminders).toBe(false);
    expect((await api("GET", "", b)).body.settings.emailReminders).toBe(true);
    expect((await api("POST", "/videos/start", a, { name: "x", type: "video/mp4", size: 10 })).body.code).toBe("NO_STORAGE");
    expect((await api("GET", "", "")).status).toBe(401);
  });
  it("signs out a member who left Growth", async () => {
    const b = session("owner.b@example.test");
    A.forgetChecks();
    gone = new Set(["owner.b@example.test"]);
    expect((await api("GET", "", b)).status).toBe(403);
    gone = new Set();
    A.forgetChecks();
    expect((await api("GET", "", b)).status).toBe(200);
  });
});

describe("the Content Studio connector", () => {
  it("signs in on this server, saves and reads scripts, and stays with one member", async () => {
    const meta = (await (await fetch(`${base}/.well-known/oauth-protected-resource/studio/mcp`)).json()) as any;
    expect(meta.resource).toBe(`${ENV.appUrl}/studio/mcp`);
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server/studio`)).json()) as any;
    expect(as.token_endpoint).toBe(`${ENV.appUrl}/studio/oauth/token`);
    const none = await rpc("", "tools/list");
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/studio/mcp");
    expect((await api("POST", "/connect/ask", "", { ask: "made.up.pass" })).status).toBe(400);

    const gpt = await connect("owner.a@example.test", "ChatGPT", "https://chatgpt.com/connector_platform_oauth_redirect");
    const cla = await connect("owner.b@example.test", "Claude", "https://claude.ai/api/mcp/auth_callback");
    expect((await form("/studio/oauth/token", { grant_type: "authorization_code", code: gpt.code, client_id: gpt.cid, code_verifier: verifier })).status).toBe(400);

    const init = await rpc(gpt.tokens.access_token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.body.result.serverInfo.name).toBe("leaddash-content-studio");
    expect((await rpc(gpt.tokens.access_token, "notifications/initialized", {}, null)).status).toBe(202);
    expect((await rpc(gpt.tokens.access_token, "tools/list")).body.result.tools.length).toBe(13);

    const saved = await tool(gpt.tokens.access_token, "save_script", { title: "Couples ad \u2014 v1", kind: "ad", hooks: ["Same fight?"], script: "Hi \u2014 there." });
    expect(saved.isError).toBeUndefined();
    const id = saved.structuredContent.script.id;
    const kept = S.entry("ld-contactA").scripts.find((x) => x.id === id)!;
    expect(kept.savedBy).toBe("Owner A in ChatGPT");
    expect(kept.title).toBe("Couples ad, v1");
    expect((await tool(gpt.tokens.access_token, "update_script", { id, script: "New." })).isError).toBeUndefined();
    expect(S.entry("ld-contactA").scripts.find((x) => x.id === id)!.hooks).toEqual(["Same fight?"]);
    expect((await tool(cla.tokens.access_token, "get_script", { id })).isError).toBe(true);
    expect((await tool(cla.tokens.access_token, "list_scripts")).structuredContent.scripts.length).toBe(0);

    S.change("ld-contactA", (e) => { e.videos = [{ id: "v1", name: "Take 1", type: "video/mp4", size: 5, key: "k", status: "ready", durationSec: 65, uploadedAt: new Date().toISOString(), words: [{ word: "Hello", start: 0, end: 0.4 }, { word: "um,", start: 0.5, end: 0.7 }, { word: "friends.", start: 0.8, end: 1.2 }] }]; });
    expect((await tool(gpt.tokens.access_token, "get_video_transcript", { id: "v1" })).structuredContent.transcript).toBe("Hello friends.");
    expect((await tool(cla.tokens.access_token, "get_video_transcript", { id: "v1" })).isError).toBe(true);

    /* the screen shows each member only their own connections */
    expect((await api("GET", "", session("owner.a@example.test"))).body.connections.map((c: any) => c.appLabel)).toEqual(["ChatGPT"]);

    /* refresh rotates; another client cannot use it */
    const r1 = await form("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: gpt.tokens.refresh_token, client_id: gpt.cid });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(gpt.tokens.refresh_token);
    expect(S.refreshStored(r1.body.refresh_token)).toBe(true);
    expect((await form("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: cla.cid })).status).toBe(400);

    /* another member cannot disconnect it; its member can, and it ends at once */
    const connId = S.forPractice("ld-contactA")[0].id;
    expect((await api("DELETE", `/connections/${connId}`, session("owner.b@example.test"))).status).toBe(404);
    expect((await api("DELETE", `/connections/${connId}`, session("owner.a@example.test"))).status).toBe(200);
    expect((await rpc(r1.body.access_token, "tools/list")).status).toBe(401);
    expect((await form("/studio/oauth/token", { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: gpt.cid })).status).toBe(400);

    /* Cancel goes back to ChatGPT with access_denied; an unregistered return address never gets the page */
    const reg = (await (await fetch(`${base}/studio/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/cb"], token_endpoint_auth_method: "none" }) })).json()) as any;
    const go = await fetch(`${base}/studio/oauth/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent("https://chatgpt.com/cb")}&code_challenge=${challengeOf}&code_challenge_method=S256&state=s2`, { redirect: "manual" });
    const ask = new URL(go.headers.get("location")!).searchParams.get("ask")!;
    const deny = await api("POST", "/connect/allow", "", { ask, deny: true });
    expect(deny.body.redirect).toContain("error=access_denied");
    expect(deny.body.redirect).toContain("state=s2");
    const wrong = await fetch(`${base}/studio/oauth/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=${challengeOf}&code_challenge_method=S256`, { redirect: "manual" });
    expect(wrong.status).toBe(400);
  });

  it("checks the member is still on Growth once an hour", async () => {
    const c = await connect("owner.b@example.test", "Claude", "https://claude.ai/api/mcp/auth_callback");
    const id = S.forPractice("ld-contactB").find((x) => x.app === "claude")!.id;
    expect((await tool(c.tokens.access_token, "list_scripts")).isError).toBeUndefined();
    expect(asked.includes(id)).toBe(false);
    const stale = { ...S.find(id)!, checkedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() };
    getDb().update(studioConnections).set({ data: JSON.stringify(stale) }).where(eq(studioConnections.id, id)).run();
    answer = { on: false };
    expect((await tool(c.tokens.access_token, "list_scripts")).isError).toBe(true);
    expect(asked.includes(id)).toBe(true);
    answer = { on: true };
    expect((await tool(c.tokens.access_token, "list_scripts")).isError).toBeUndefined();
  });
});

describe("the 30-day sweep", () => {
  it("sends the 7-day reminder once and deletes at 30 days", async () => {
    const sent: string[] = [];
    const m = async (to: string, subject: string) => { sent.push(`${to}|${subject}`); };
    S.change("ld-sweep", (e) => {
      e.videos = [
        { id: "a", name: "Old", type: "video/mp4", size: 1, key: "a", status: "ready", uploadedAt: new Date(Date.now() - 24 * 864e5).toISOString(), byEmail: "m@example.test", remindersSent: [] },
        { id: "b", name: "Gone", type: "video/mp4", size: 1, key: "b", status: "ready", uploadedAt: new Date(Date.now() - 31 * 864e5).toISOString(), byEmail: "m@example.test" },
      ];
    });
    await sweep(Date.now(), m);
    await sweep(Date.now(), m);
    expect(sent).toEqual(['m@example.test|Your video "Old" is deleted in 7 days']);
    expect(S.entry("ld-sweep").videos.map((v) => v.id)).toEqual(["a"]);
  });
});
