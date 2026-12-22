import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import * as drama from "./employees/drama";
import * as R from "./studio/rules";
import * as S from "./studio/store";
import * as A from "./studio/account";
import * as P from "./studio/platform";
import { registerStudio } from "./studio/routes";
import { runTool, TOOLS } from "./studio/connector";
import { schemaFor, type Ask, type Redo, type Written } from "./studio/writer";

/**
 * The Write tab's pieces, images and Social Planner drafts (2026-12-21). Ashley: one brief writes
 * the script, the ad copy and the caption, each on its own tab; any piece can be redone on its
 * own; the image is made in ChatGPT; what is finished goes to the Social Planner as a draft.
 * Made-up people only; the writer, the storage and the LeadDash platform are played here.
 */
const members: Record<string, A.Member> = {
  "asset.a@example.test": { key: "ld-assetA", email: "asset.a@example.test", name: "Owner A", contactId: "assetA" },
  "asset.b@example.test": { key: "ld-assetB", email: "asset.b@example.test", name: "Owner B", contactId: "assetB" },
};
const lookup = async (email: string) => members[String(email).toLowerCase()] || null;
const asks: Ask[] = [];
const write = async (ask: Ask): Promise<Written> => {
  asks.push(ask);
  const want = R.readWant(ask.want);
  return {
    title: "The same fight",
    ...(want.includes("script") ? { hooks: ["One.", "Two."], script: "Hello.\n\nBook a first session.", outline: [{ title: "Open", detail: "Name it." }] } : {}),
    ...(want.includes("ad") ? { ad: { primary: "Same fight \u2014 again?", headline: "Stop the same fight", description: "In person or online", button: "Book now" } } : {}),
    ...(want.includes("caption") ? { caption: { text: "The fight is rarely about the dishes.", hashtags: "#couplescounseling #help" } } : {}),
  };
};
const redos: Redo[] = [];
const rewrite = async (r: Redo) => { redos.push(r); return `New ${r.piece} \u2014 ${r.how}`; };
const files = new Map<string, Buffer>();
const store = {
  ready: () => true,
  put: async (key: string, data: Buffer) => { files.set(key, data); },
  getUrl: async (key: string) => `https://files.example.test/${key}`,
  remove: async (key?: string) => { if (key) files.delete(key); },
};
const posts: { method: string; url: string; body: any }[] = [];
let uploads = 0;
const platform = (async (url: string, init: any = {}) => {
  const u = String(url);
  const ok = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { "content-type": "application/json" } });
  if (u.startsWith("https://files.example.test/")) return new Response(new Uint8Array(files.get(u.replace("https://files.example.test/", "")) || Buffer.alloc(0)));
  if (u.endsWith("/oauth/token")) return ok({ access_token: "agency", refresh_token: "r", expires_in: 86400, companyId: "co1", scope: P.SCOPES.join(" ") });
  if (u.endsWith("/oauth/locationToken")) return ok({ access_token: "loc", expires_in: 86400 });
  if (u.includes("/users/search")) {
    const q = decodeURIComponent(u.split("query=")[1].split("&")[0]);
    return ok({ users: [
      { id: "uA", name: "Owner A", email: "asset.a@example.test", roles: { locationIds: ["LocationAAAA0001"] } },
      { id: "uB", name: "Owner B", email: "asset.b@example.test", roles: { locationIds: ["LocationBBBB0001", "LocationBBBB0002"] } },
      { id: "uX", name: "Gone", email: "asset.a@example.test", deleted: true, roles: { locationIds: ["LocationXXXX0001"] } },
    ].filter((x) => x.email.includes(q)) });
  }
  if (u.includes("/users/")) return ok({ users: [{ id: "uB", name: "Owner B", email: "asset.b@example.test" }] });
  if (u.includes("/locations/")) return ok({ location: { name: `Practice ${u.slice(-4)}` } });
  if (u.endsWith("/medias/upload-file")) { uploads++; return ok({ url: `https://cdn.example.test/m${uploads}.png` }); }
  if (u.includes("/posts")) { posts.push({ method: init.method, url: u, body: JSON.parse(init.body) }); return ok({ results: { post: { _id: u.endsWith("/posts") ? `p${posts.length}` : u.split("/").pop(), status: "draft" } } }); }
  return new Response("{}", { status: 404 });
}) as unknown as typeof fetch;
const png = () => execFileSync(drama.ffmpegPath(), ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=teal:s=640x360", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
const picture = async () => ({ buf: png(), contentType: "image/png" });
const who = (key: string, app = "chatgpt") => ({ locationId: key, userId: key, userName: "Owner", app });
const deps = { picture, store, fetcher: platform };

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  registerStudio(app, { lookup, mail: async () => {}, write, rewrite, store, fetcher: platform });
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.STUDIO_PLATFORM_CLIENT_ID = "client";
  process.env.STUDIO_PLATFORM_CLIENT_SECRET = "secret";
  await P.handleCallback("code", platform);
});
afterAll(() => server?.close());
const api = async (method: string, path: string, email: string, body?: unknown) => {
  const r = await fetch(`${base}/studio/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${A.sessionFor(members[email])}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const A1 = "asset.a@example.test";
const B1 = "asset.b@example.test";

describe("writing the script, the ad copy and the caption from one brief", () => {
  it("writes only the pieces asked for, with no dashes, and saves them with the script", async () => {
    expect(R.readWant(["caption", "nonsense", "script"])).toEqual(["script", "caption"]);
    expect(R.readWant([])).toEqual(["script"]);
    expect(Object.keys(schemaFor(["ad"]).properties)).toEqual(["title", "ad"]);
    expect(R.writerSystem(null, ["caption"])).not.toContain("opening hooks");
    expect(R.writerSystem(null, ["script", "ad", "caption"])).toContain("Meta ad");

    const all = await api("POST", "/write", A1, { kind: "ad", tone: "warm", topic: "Couples counseling at our practice", want: ["script", "ad", "caption"] });
    expect(all.status).toBe(200);
    expect(asks.at(-1)!.want).toEqual(["script", "ad", "caption"]);
    expect(all.body.written.ad).toEqual({ primary: "Same fight, again?", headline: "Stop the same fight", description: "In person or online", button: "Book now" });
    expect(all.body.written.caption.hashtags).toBe("#couplescounseling #help");
    const only = await api("POST", "/write", A1, { kind: "ad", tone: "warm", topic: "Couples counseling at our practice", want: ["caption"] });
    expect([only.body.written.script, only.body.written.ad, !!only.body.written.caption]).toEqual(["", null, true]);

    const saved = await api("POST", "/scripts", A1, { ...all.body.written, title: "The same fight" });
    expect(saved.body.script.ad.headline).toBe("Stop the same fight");
    // A save that says nothing of the ad or caption (an older screen, ChatGPT's save_script) leaves them as they were.
    const again = await api("PUT", `/scripts/${saved.body.script.id}`, A1, { title: "The same fight", kind: "ad", script: "Hello again." });
    expect([again.body.script.script, again.body.script.caption.text]).toEqual(["Hello again.", "The fight is rarely about the dishes."]);
  });

  it("redoes one piece one of the fixed ways, and nothing else", async () => {
    expect((await api("POST", "/rewrite", A1, { piece: "ad.headline", how: "anything typed", current: "Stop the same fight" })).status).toBe(400);
    expect((await api("POST", "/rewrite", A1, { piece: "the whole thing", how: "shorter", current: "x" })).status).toBe(400);
    expect((await api("POST", "/rewrite", A1, { piece: "caption.text", how: "warmer", current: "" })).status).toBe(400);
    const r = await api("POST", "/rewrite", A1, { piece: "ad.headline", how: "shorter", current: "Stop the same fight", topic: "Couples counseling", tone: "warm" });
    expect(r.body.text).toBe("New ad.headline, shorter");
    expect([redos.at(-1)!.piece, redos.at(-1)!.current]).toEqual(["ad.headline", "Stop the same fight"]);
    expect(R.rewritePrompt({ piece: "ad.headline", how: "shorter", current: "Stop the same fight", topic: "Couples", audience: "", tone: "warm" })).toMatch(/under 40 characters[\s\S]*a third shorter/);
  });
});

describe("a script's image and its Social Planner draft", () => {
  it("finds the member's own sub-account from their email, and lets them choose when there are several", async () => {
    const screen = (await api("GET", "", A1)).body;
    expect([screen.planner.ready, screen.planner.linked, screen.planner.draft, screen.shapes.length]).toEqual([true, null, true, 4]);
    // One sub-account: connected straight away. A deleted user's sub-account is never offered.
    const one = await api("POST", "/planner/connect", A1, {});
    expect(one.body.linked.name).toBe("Practice 0001");
    expect(S.entry("ld-assetA").ai!.platform!.locationId).toBe("LocationAAAA0001");
    // Several: choices come back, and only one of theirs can be picked.
    const many = await api("POST", "/planner/connect", B1, {});
    expect([many.body.linked, many.body.choices.map((c: any) => c.locationId)]).toEqual([null, ["LocationBBBB0001", "LocationBBBB0002"]]);
    expect((await api("POST", "/planner/connect", A1, { locationId: "LocationBBBB0002" })).status).toBe(403);
    expect((await api("POST", "/planner/connect", B1, { locationId: "LocationBBBB0002" })).body.linked.name).toBe("Practice 0002");
    expect(S.entry("ld-assetA").ai!.platform!.locationId).toBe("LocationAAAA0001");
  });

  it("keeps the image ChatGPT made with the script, cut to the shape, and sends one draft that a redo changes", async () => {
    const tool: any = TOOLS.find((t) => t.name === "save_image");
    expect(tool._meta["openai/fileParams"]).toEqual(["image"]);
    const id = (await api("GET", "", A1)).body.scripts[0].id;
    const ask = await api("POST", `/scripts/${id}/image-ask`, A1, { shape: "4:5" });
    expect(ask.body.url).toMatch(/^https:\/\/chatgpt\.com\/\?q=/);
    expect(ask.body.ask).toContain(`script_id "${id}", shape "4:5"`);
    const image = { download_url: "https://files.example.test/made.png", file_id: "f1" };

    // Another member's ChatGPT cannot put an image on this script; Claude does not make images.
    expect(((await runTool("save_image", { script_id: id, image }, who("ld-assetB"), deps)) as any).isError).toBe(true);
    expect(((await runTool("save_image", { script_id: id, image }, who("ld-assetA", "claude"), deps)) as any).isError).toBe(true);

    posts.length = 0; uploads = 0;
    const saved: any = await runTool("save_image", { script_id: id, image }, who("ld-assetA"), deps);
    expect(saved.isError).toBeFalsy();
    expect([saved.structuredContent.shape, saved.structuredContent.draft]).toEqual(["4:5", true]);
    const key = S.entry("ld-assetA").scripts.find((s) => s.id === id)!.image!.key;
    expect(key.startsWith("content-studio/ld-assetA/images/")).toBe(true);
    // The size, read by the same ffmpeg the server uses (the server has no ffprobe).
    let info = "";
    try { execFileSync(drama.ffmpegPath(), ["-hide_banner", "-i", "-"], { input: files.get(key)!, stdio: "pipe" }); } catch (e: any) { info = String(e.stderr || ""); }
    expect(info).toMatch(/\b1080x1350\b/);
    // The draft: the caption with its hashtags and the picture, no account and no date.
    expect(posts).toHaveLength(1);
    expect(posts[0].method).toBe("POST");
    expect(posts[0].url).toContain("/social-media-posting/LocationAAAA0001/posts");
    expect(posts[0].body).toEqual({ summary: "The fight is rarely about the dishes.\n\n#couplescounseling #help", media: [{ url: "https://cdn.example.test/m1.png", type: "image/png" }], type: "post", status: "draft", userId: "uA" });
    const shown = (await api("GET", "", A1)).body.scripts.find((s: any) => s.id === id);
    expect([shown.image.shape, shown.image.url.includes(key), !!shown.planner.at, shown.image.key, shown.imageWant]).toEqual(["4:5", true, true, undefined, undefined]);

    // A redone caption changes that same draft, with the picture already there.
    await api("PUT", `/scripts/${id}`, A1, { title: "The same fight", kind: "ad", script: "Hello again.", caption: { text: "A new caption.", hashtags: "#new" } });
    await new Promise((r) => setTimeout(r, 300));
    expect(posts).toHaveLength(2);
    expect([posts[1].method, posts[1].url.endsWith("/posts/p1"), posts[1].body.summary, uploads]).toEqual(["PUT", true, "A new caption.\n\n#new", 1]);

    // Keep it here: a new image is saved and no draft is sent.
    await api("PUT", "/planner/mode", A1, { draft: false });
    const kept: any = await runTool("save_image", { script_id: id, shape: "1:1", image }, who("ld-assetA"), deps);
    expect([kept.structuredContent.draft, posts.length, files.has(key)]).toEqual([false, 2, false]);
    // Deleting the script lets go of its picture.
    const key2 = S.entry("ld-assetA").scripts.find((s) => s.id === id)!.image!.key;
    await api("DELETE", `/scripts/${id}`, A1);
    await new Promise((r) => setTimeout(r, 50));
    expect(files.has(key2)).toBe(false);
  });
});
