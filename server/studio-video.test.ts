import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import express from "express";
import type { Server } from "node:http";
import * as db from "./db";
import * as drama from "./employees/drama";
import { storagePut, uploadsRoot } from "./storage";
import * as S from "./studio/store";
import * as A from "./studio/account";
import * as V from "./studio/video";
import * as P from "./studio/platform";
import * as SB from "./studio/storyboard";
import { handle, runTool, TOOLS } from "./studio/connector";
import { registerStudio } from "./studio/routes";

/**
 * AI Video Studio in Content Studio (2026-12-20): sizes and framing for the five orientations,
 * time zones, the member's own quiet workspace, the storyboard grouped into scenes, approvals
 * cleared by an edit or a new orientation, no making before every scene is approved, exports
 * cut with ffmpeg, signed media links, one member never reaching another's episode, and
 * Social Planner posts (one per channel, scheduled, the member's own sub-account only).
 * Made-up people only.
 */

const members: Record<string, A.Member> = {
  "maker.a@example.test": { key: "ld-makerA", email: "maker.a@example.test", name: "Maker A", contactId: "makerA" },
  "maker.b@example.test": { key: "ld-makerB", email: "maker.b@example.test", name: "Maker B", contactId: "makerB" },
};
const lookup = async (email: string) => members[String(email).toLowerCase()] || null;
let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  registerStudio(app, { lookup, mail: async () => {} });
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server?.close());
const api = async (method: string, p: string, email: string, body?: unknown) => {
  const r = await fetch(`${base}/studio/api${p}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${A.sessionFor(members[email])}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

/** A written storyboard, as Elena leaves it once its pictures are drawn: two scenes, three shots. */
async function storyboard(email: string) {
  const m = members[email];
  const orgId = await V.workspace(m.key, m.name);
  const png = (await storagePut(`org-${orgId}/drama/test-still.png`, Buffer.from("not really a png"), "image/png")).url;
  const shot = (n: number, sceneN: number, line: { who: string; text: string } | null): drama.Shot => ({ n, framing: "Medium close-up", move: "slow push in", action: `Action ${n}`, setting: sceneN === 1 ? "The clue" : "Case closed", cast: ["Detective"], line, seconds: 5, sound: "rain", scene: sceneN, flow: "cut", stillUrl: png, status: "todo" });
  const shots = [shot(1, 1, { who: "Detective", text: "Something is off." }), shot(2, 1, null), shot(3, 2, null)];
  const ep = db.createDramaEpisode({ organizationId: orgId, number: 0, kind: "scene", title: "The Missing Profit", logline: "", music: "", shots: JSON.stringify(shots), plan: JSON.stringify({ approved: false, style: "real", what: "x", me: false, sceneCast: [{ name: "Detective", role: "lead", look: "trench coat", voiceId: null, voiceName: null }], ratio: "9:16" }), costCents: 0, status: "keyframes" } as any);
  S.change(m.key, (e) => {
    e.ai = e.ai || {};
    e.ai.episodes = { ...(e.ai.episodes || {}), [String(ep.id)]: { title: "The Missing Profit", brief: "A detective finds hidden fees.", direction: "Noir", length: 30, orientation: "9:16", approved: [], resolution: "1080p", audio: "separate", fit: "crop", exports: [], posts: [] } satisfies V.Ep };
  });
  return { orgId, id: ep.id };
}

describe("AI Video Studio sizes, framing and time", () => {
  it("knows each orientation's size, what it is filmed in and how it is cut", () => {
    expect(V.sizeFor("9:16")).toEqual({ w: 1080, h: 1920 });
    expect(V.sizeFor("2.39:1")).toEqual({ w: 1920, h: 804 });
    expect(V.sizeFor("4:5", "720p")).toEqual({ w: 720, h: 900 });
    expect(V.ORIENTATIONS["4:5"].film).toBe("9:16");
    expect(V.ORIENTATIONS["2.39:1"].film).toBe("16:9");
    expect(V.filterFor("4:5", "crop")).toContain("crop=1080:1350");
    expect(V.filterFor("16:9", "fit")).toContain("pad=1920:1080");
  });
  it("turns a date and time in a time zone into the right moment", () => {
    expect(V.zonedToIso("2026-12-22", "10:00", "America/Chicago")).toBe("2026-12-22T16:00:00.000Z");
    expect(V.zonedToIso("2026-07-01", "09:30", "America/New_York")).toBe("2026-07-01T13:30:00.000Z");
    expect(V.zonedToIso("2026-12-22", "10:00", "Mars/Base")).toBeNull();
    expect(V.zonedToIso("12/22/2026", "10:00", "UTC")).toBeNull();
  });
  it("asks the member's own ChatGPT or Claude to write in their brand and voice, and ChatGPT for the pictures", () => {
    const base = { app: "chatgpt" as const, id: 7, title: "The 2 A.M. Worry", brief: "Maya can't sleep.", direction: "Warm", length: 60, orientation: "9:16", film: "9:16" as const, series: { ...V.SERIES_DEFAULT, name: "Worry Talks Back", characters: "Maya, Worry" } };
    const gpt = SB.promptFor({ ...base, kind: "write" });
    expect(gpt).toContain("Use what you already know about me, my practice, my brand and my voice");
    expect(gpt).toContain("save_storyboard (episode_id 7)");
    expect(gpt).toContain("save_shot_picture");
    expect(gpt).toContain("Worry Talks Back");
    expect(gpt).not.toMatch(/[\u2013\u2014]|LeadDash closing|Profit Thief/);
    const claude = SB.promptFor({ ...base, app: "claude", kind: "write" });
    expect(claude).toContain("The pictures are made in ChatGPT next");
    expect(claude).not.toContain("save_shot_picture");
    expect(SB.promptFor({ ...base, kind: "redo", shot: 3 })).toContain("shot 3");
    expect(SB.openUrl("claude", "hi")).toBe("https://claude.ai/new?q=hi");
    expect(SB.openUrl("chatgpt", "a b")).toBe("https://chatgpt.com/?q=a%20b");
    expect(V.SERIES_DEFAULT.name).toBe("My series");
  });
});

describe("AI Video Studio storyboards", () => {
  it("gives each member a quiet workspace of their own, made once", async () => {
    const a = await V.workspace("ld-makerA", "Maker A");
    expect(await V.workspace("ld-makerA", "Maker A")).toBe(a);
    const org = await db.getOrganizationById(a);
    expect(org?.quiet).toBe(true);
    const elena = await db.getEmployeeByKind(a, "video");
    expect(JSON.parse(elena!.studio || "{}").limitCents).toBe(5000);
    expect(await V.workspace("ld-makerB", "Maker B")).not.toBe(a);
  });

  it("groups shots into scenes, approves scene by scene and holds making until all are approved", async () => {
    const { id } = await storyboard("maker.a@example.test");
    let r = await api("GET", `/ai/episodes/${id}`, "maker.a@example.test");
    expect(r.status).toBe(200);
    const ep = r.body.episode;
    expect(ep.scenes.map((s: any) => [s.n, s.shots.length, s.start, s.end])).toEqual([[1, 2, 0, 10], [2, 1, 10, 15]]);
    expect(ep.scenes[0].shots[0].still).toMatch(/^\/studio\/media\//);
    expect(ep.scenes[0].shots[0].camera).toBe("Medium close-up, slow push in");

    r = await api("POST", `/ai/episodes/${id}/make`, "maker.a@example.test");
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("2 scenes need approval");

    r = await api("POST", `/ai/episodes/${id}/scenes/1/approve`, "maker.a@example.test", {});
    expect(r.body.episode.approvedCount).toBe(1);
    // Sound and camera are words only: saving them keeps the picture but takes back the scene's approval.
    r = await api("PUT", `/ai/episodes/${id}/scenes/1`, "maker.a@example.test", { shots: [{ n: 2, see: "Action 2", who: "", line: "", sound: "thunder", camera: "Wide, static" }] });
    expect(r.status).toBe(200);
    expect(r.body.episode.approvedCount).toBe(0);
    const s2 = r.body.episode.scenes[0].shots[1];
    expect([s2.sound, s2.camera, !!s2.still]).toEqual(["thunder", "Wide, static", true]);

    // A shape filmed the same way (4:5 from vertical) needs no new pictures, only new approvals.
    await api("POST", `/ai/episodes/${id}/scenes/1/approve`, "maker.a@example.test", {});
    r = await api("PUT", `/ai/episodes/${id}/orientation`, "maker.a@example.test", { orientation: "4:5" });
    expect(r.body.episode.orientation).toBe("4:5");
    expect(r.body.episode.film).toBe("9:16");
    expect(r.body.episode.approvedCount).toBe(0);
    expect(r.body.episode.scenes[0].shots[0].still).toBeTruthy();
  });

  it("never lets one member reach another's episode", async () => {
    const { id } = await storyboard("maker.a@example.test");
    const r = await api("GET", `/ai/episodes/${id}`, "maker.b@example.test");
    expect(r.status).toBe(404);
    const r2 = await api("POST", `/ai/episodes/${id}/scenes/1/approve`, "maker.b@example.test", {});
    expect(r2.status).toBe(404);
  });

  it("serves a picture only through its signed link, and only from a workspace's own files", async () => {
    const { orgId } = await storyboard("maker.a@example.test");
    const file = (await storagePut(`org-${orgId}/drama/seen.png`, Buffer.from("picture"), "image/png")).url;
    const link = V.mediaUrl(orgId, file)!;
    expect((await fetch(`${base}${link}`)).status).toBe(200);
    expect((await fetch(`${base}${link}x`)).status).toBe(404);
    expect(V.mediaUrl(orgId, `/files/org-${orgId + 999}/drama/seen.png`)).toBeNull();
  });

  it("starts an episode for ChatGPT or Claude to write, with no video service needed, and never makes a video before every picture is in", async () => {
    const r = await api("POST", "/ai/drafts", "maker.b@example.test", { title: "The 2 A.M. Worry", brief: "Maya can't sleep and her worry talks back.", length: 30, orientation: "4:5", app: "claude" });
    expect(r.status).toBe(200);
    expect(r.body.episode.scenes).toEqual([]);
    expect(r.body.episode.film).toBe("9:16");
    expect(r.body.ask.app).toBe("claude");
    expect(r.body.ask.url).toMatch(/^https:\/\/claude\.ai\/new\?q=/);
    // The pictures always come from ChatGPT, whoever wrote it.
    const a = await api("POST", `/ai/episodes/${r.body.episode.id}/ask`, "maker.b@example.test", { kind: "pictures" });
    expect(a.body.ask.app).toBe("chatgpt");
    const m = await api("POST", `/ai/episodes/${r.body.episode.id}/make`, "maker.b@example.test");
    expect(m.status).not.toBe(200);
  });
});

describe("AI Video Studio through the ChatGPT and Claude connector", () => {
  const who = (loc: string, app = "chatgpt") => ({ locationId: loc, userId: loc, userName: "Maker", app });
  const png = execFileSync(drama.ffmpegPath(), ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=1024x1536", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
  const fetched: string[] = [];
  const picture = async (url: string) => { fetched.push(url); return { buf: png, contentType: "image/png" }; };

  it("lists the picture tools as ChatGPT file inputs", () => {
    for (const n of ["save_shot_picture", "save_character_picture"]) {
      const t: any = TOOLS.find((x) => x.name === n);
      expect(t._meta["openai/fileParams"]).toEqual(["image"]);
      expect(Object.keys(t.inputSchema.properties.image.properties).sort()).toEqual(["download_url", "file_id", "file_name", "mime_type"]);
      expect(t.inputSchema.properties.image.required).toEqual(["download_url", "file_id"]);
    }
  });

  it("saves the storyboard ChatGPT writes, then its portraits and shot pictures, cut to the episode's shape", async () => {
    const d = await api("POST", "/ai/drafts", "maker.a@example.test", { title: "The 2 A.M. Worry", brief: "Maya can't sleep and her worry talks back.", length: 30, orientation: "9:16", app: "chatgpt" });
    const id = d.body.episode.id;
    const saved: any = await runTool("save_storyboard", {
      episode_id: id, title: "The 2 A.M. Worry",
      cast: [{ name: "Maya", look: "woman in her 30s, curly hair, gray hoodie", gender: "female" }, { name: "Worry", look: "small gray cloud with a grumpy face" }],
      scenes: [
        { title: "Awake at 2 A.M.", shots: [{ seconds: 4, visual: "Maya stares at the ceiling.", cast: ["Maya"], who: "Maya", line: "Okay. Sleep. Any minute now.", camera: "Wide, static" }, { seconds: 4, visual: "The cloud floats over her.", cast: ["Worry"], who: "Worry", line: "Did you ever answer that email?" }] },
        { title: "Feet on the floor", shots: [{ seconds: 5, visual: "Maya plants her feet and breathes.", cast: ["Maya", "Worry"], sound: "slow breath" }] },
      ],
    }, who("ld-makerA"), { picture });
    expect(saved.isError).toBeFalsy();
    let ep = (await api("GET", `/ai/episodes/${id}`, "maker.a@example.test")).body.episode;
    expect(ep.scenes.map((x: any) => [x.n, x.title, x.shots.length])).toEqual([[1, "Awake at 2 A.M.", 2], [2, "Feet on the floor", 1]]);
    // A talking shot is framed close enough for lip sync, whatever was asked.
    expect(ep.scenes[0].shots[0].camera.startsWith("Medium close-up")).toBe(true);
    expect([ep.stillsLeft, ep.charactersLeft]).toEqual([3, 2]);

    const bad: any = await runTool("save_shot_picture", { episode_id: id, shot: 1, image: { file_id: "x" } }, who("ld-makerA"), { picture });
    expect(bad.isError).toBe(true);
    const one: any = await runTool("save_character_picture", { episode_id: id, name: "maya", image: { download_url: "https://files.example.test/maya.png", file_id: "f1" } }, who("ld-makerA"), { picture });
    expect(one.isError).toBeFalsy();
    for (const n of [1, 2, 3]) await runTool("save_shot_picture", { episode_id: id, shot: n, image: { download_url: `https://files.example.test/s${n}.png`, file_id: `s${n}` } }, who("ld-makerA"), { picture });
    ep = (await api("GET", `/ai/episodes/${id}`, "maker.a@example.test")).body.episode;
    expect([ep.stillsLeft, ep.charactersLeft]).toEqual([0, 1]);
    expect(fetched).toContain("https://files.example.test/s2.png");
    // Cut to 9:16 at 1080 x 1920.
    const file = drama.shotsOf(db.getDramaEpisode(id, S.entry("ld-makerA").ai!.orgId!)!)[0].stillUrl!;
    let info = "";
    try { execFileSync(drama.ffmpegPath(), ["-hide_banner", "-i", path.join(uploadsRoot(), file.replace(/^\/files\//, ""))], { stdio: "pipe" }); } catch (e: any) { info = String(e.stderr || ""); }
    expect(info).toMatch(/\b1080x1920\b/);

    // A new picture takes back that scene's approval.
    await api("POST", `/ai/episodes/${id}/scenes/1/approve`, "maker.a@example.test", {});
    await runTool("save_shot_picture", { episode_id: id, shot: 2, image: { download_url: "https://files.example.test/again.png", file_id: "a" } }, who("ld-makerA"), { picture });
    expect((await api("GET", `/ai/episodes/${id}`, "maker.a@example.test")).body.episode.approvedCount).toBe(0);

    // Claude changes one scene; the others keep their pictures.
    const sc: any = await runTool("save_scene", { episode_id: id, scene: 2, shots: [{ seconds: 4, visual: "Maya smiles at the shrinking cloud.", cast: ["Maya", "Worry"] }, { seconds: 3, visual: "The cloud pops." }] }, who("ld-makerA", "claude"), { picture });
    expect(sc.isError).toBeFalsy();
    ep = (await api("GET", `/ai/episodes/${id}`, "maker.a@example.test")).body.episode;
    expect(ep.scenes[1].shots.length).toBe(2);
    expect(ep.scenes[0].shots.every((x: any) => x.still)).toBe(true);
    expect(ep.stillsLeft).toBe(2);
  });

  it("starts an episode from the member's series chat, saves the series the first time and reuses its cast and pictures after", async () => {
    const B = "maker.b@example.test";
    const none: any = await runTool("get_series", {}, who("ld-makerB"), { picture });
    expect(none.structuredContent.cast).toEqual([]);
    const scenes = [{ title: "Late", shots: [{ seconds: 4, visual: "Maya stares at her phone.", cast: ["Maya"], who: "Maya", line: "Why did I send that?" }, { seconds: 4, visual: "The cloud reads over her shoulder.", cast: ["Worry"] }] }];
    const maya = { name: "Maya", look: "woman in her 30s, curly dark hair, gray hoodie", gender: "female" };

    // No title: nothing is saved and no episode is left behind.
    const before = (await api("GET", "/ai", B)).body.episodes.length;
    const untitled: any = await runTool("save_storyboard", { cast: [maya], scenes }, who("ld-makerB"), { picture });
    expect(untitled.isError).toBe(true);
    expect((await api("GET", "/ai", B)).body.episodes.length).toBe(before);

    // The first episode sent from the chat starts the episode and saves the series.
    const one: any = await runTool("save_storyboard", { title: "The 3 A.M. Text", series: "Worry Talks Back", look: "Soft night light, warm tones", orientation: "16:9", cast: [maya, { name: "Worry", look: "small gray cloud with a grumpy face" }], scenes }, who("ld-makerB"), { picture });
    expect(one.isError).toBeFalsy();
    const id1 = one.structuredContent.episode_id;
    expect([one.structuredContent.seriesSaved, one.structuredContent.picturesNeeded]).toEqual([true, ["Maya", "Worry"]]);
    for (const n of ["Maya", "Worry"]) await runTool("save_character_picture", { episode_id: id1, name: n, image: { download_url: `https://files.example.test/${n}.png`, file_id: n } }, who("ld-makerB"), { picture });
    let screen = (await api("GET", "/ai", B)).body;
    expect([screen.series.name, screen.series.look, screen.series.from]).toEqual(["Worry Talks Back", "Soft night light, warm tones", "chatgpt"]);
    expect(screen.series.cast.map((c: any) => [c.name, !!c.picture])).toEqual([["Maya", true], ["Worry", true]]);
    expect(screen.series.savedAt).toBeTruthy();
    expect([screen.episodes[0].title, screen.episodes[0].state, screen.episodes[0].orientation]).toEqual(["The 3 A.M. Text", "Pictures", "16:9"]);

    // A later episode: the saved cast keeps its look and picture whatever is sent; only a new character needs one.
    const two: any = await runTool("save_storyboard", { title: "The Interview", series: "Something Else", cast: [{ name: "maya", look: "a completely different person" }, { name: "Sam", look: "roommate in his 30s, short locs" }], scenes: [{ title: "Lobby", shots: [{ seconds: 5, visual: "Maya waits with Sam.", cast: ["Maya", "Sam"] }] }] }, who("ld-makerB"), { picture });
    const id2 = two.structuredContent.episode_id;
    expect([two.structuredContent.seriesSaved, two.structuredContent.picturesNeeded]).toEqual([false, ["Sam"]]);
    const ep2 = (await api("GET", `/ai/episodes/${id2}`, B)).body.episode;
    expect(ep2.characters.map((c: any) => [c.name, c.look, !!c.picture])).toEqual([["Maya", maya.look, true], ["Sam", "roommate in his 30s, short locs", false]]);
    screen = (await api("GET", "/ai", B)).body;
    expect([screen.series.name, screen.series.cast.map((c: any) => c.name)]).toEqual(["Worry Talks Back", ["Maya", "Worry", "Sam"]]);
    const read: any = await runTool("get_series", {}, who("ld-makerB"), { picture });
    expect(read.content[0].text).toContain("Maya: woman in her 30s");

    // The panel shown in the chat: this member's episode only, with picture links from this server.
    const show: any = TOOLS.find((t) => t.name === "show_episode");
    expect(show._meta["openai/outputTemplate"]).toBe("ui://content-studio/episode.html");
    expect(show._meta.ui.resourceUri).toBe("ui://content-studio/episode.html");
    const p1: any = await runTool("show_episode", { episode_id: id1 }, who("ld-makerB"), { picture });
    expect([p1.structuredContent.first, p1.structuredContent.charactersSaved, p1.structuredContent.shotsSaved, p1.structuredContent.shots]).toEqual([true, 2, 0, 2]);
    expect(p1.structuredContent.pictures[0].url).toMatch(/\/studio\/media\//);
    expect(p1.structuredContent.review).toContain(`episode=${id1}`);
    expect(((await runTool("show_episode", { episode_id: id2 }, who("ld-makerB"), { picture })) as any).structuredContent.first).toBe(false);
    expect(((await runTool("show_episode", { episode_id: id1 }, who("ld-makerA"), { picture })) as any).isError).toBe(true);
    const page: any = await handle({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://content-studio/episode.html" } }, who("ld-makerB"));
    expect(page.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(page.result.contents[0].text).toContain("show_episode");
    expect(page.result.contents[0].text).not.toMatch(/<script[^>]+src=|[\u2013\u2014]/);

    // Series assets: a renamed character keeps its picture, a removed one is gone, a new one has none yet.
    const put = await api("PUT", "/ai/series", B, { name: "Worry Talks Back", look: "Soft night light", pronunciation: "", cast: [{ was: "Maya", name: "Maya R.", look: maya.look, voice: "warm, a little tired" }, { was: "Sam", name: "Sam", look: "roommate" }, { was: "", name: "Dr. Rivera", look: "counselor in her 40s" }] });
    expect(put.body.series.cast.map((c: any) => [c.name, !!c.picture, c.voice])).toEqual([["Maya R.", true, "warm, a little tired"], ["Sam", false, ""], ["Dr. Rivera", false, ""]]);
  });

  it("never lets one member's ChatGPT reach another member's episode", async () => {
    const d = await api("POST", "/ai/drafts", "maker.a@example.test", { title: "Mine", brief: "A short scene about worry.", app: "chatgpt" });
    const id = d.body.episode.id;
    const r: any = await runTool("get_storyboard", { episode_id: id }, who("ld-makerB"), { picture });
    expect(r.isError).toBe(true);
    const w: any = await runTool("save_storyboard", { episode_id: id, cast: [{ name: "A", look: "a" }], scenes: [{ title: "x", shots: [{ seconds: 4, visual: "x" }] }] }, who("ld-makerB"), { picture });
    expect(w.isError).toBe(true);
    const mine: any = await runTool("get_storyboard", { episode_id: id }, who("ld-makerA"), { picture });
    expect(mine.isError).toBeFalsy();
    expect(mine.structuredContent.idea.brief).toContain("worry");
  });
});

describe("AI Video Studio exports and Social Planner", () => {
  it("cuts the finished episode into each shape and posts one per channel to the member's own sub-account", async () => {
    const { orgId, id } = await storyboard("maker.a@example.test");
    // A finished one-second vertical episode.
    const rel = `org-${orgId}/drama/finished-test.mp4`;
    const full = path.join(uploadsRoot(), rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    execFileSync(drama.ffmpegPath(), ["-y", "-f", "lavfi", "-i", "color=c=green:s=360x640:d=1", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", full], { stdio: "ignore" });
    db.updateDramaEpisode(id, orgId, { status: "ready", videoUrl: `/files/${rel}` });

    const who: V.Who = { loc: "ld-makerA", name: "Maker A", email: "maker.a@example.test", staff: false };
    await V.call(who, "aiProduction", { id, resolution: "480p" });
    await V.call(who, "aiExport", { id, ratios: ["4:5", "2.39:1"], fit: "fit" });
    for (let i = 0; i < 100 && (await V.call(who, "aiEpisode", { id })).episode.exports.some((x: any) => x.status === "working"); i++) await new Promise((r) => setTimeout(r, 200));
    const done = (await V.call(who, "aiEpisode", { id })).episode.exports;
    expect(done.map((x: any) => [x.ratio, x.status])).toEqual([["4:5", "ready"], ["2.39:1", "ready"]]);
    const out = S.entry("ld-makerA").ai!.episodes![String(id)].exports.find((x: any) => x.ratio === "4:5").file;
    // The size, read by the same ffmpeg the server uses (the server may have no ffprobe).
    let info = "";
    try { execFileSync(drama.ffmpegPath(), ["-hide_banner", "-i", path.join(uploadsRoot(), out.replace(/^\/files\//, ""))], { stdio: "pipe" }); } catch (e: any) { info = String(e.stderr || ""); }
    expect(info).toMatch(/\b480x600\b/);

    // Social Planner: not linked yet.
    await expect(V.call(who, "aiSchedule", { id, caption: "Hi", date: "2030-01-02", time: "10:00", zone: "America/Chicago", channels: [{ accountId: "acc1", ratio: "9:16" }] })).rejects.toThrow("Connect Social Planner first");

    // The LeadDash platform, played here.
    const posts: any[] = [];
    let uploads = 0;
    const fake = (async (url: string, init: any = {}) => {
      const u = String(url);
      const ok = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { "content-type": "application/json" } });
      if (u.endsWith("/oauth/token")) return ok({ access_token: "agency", refresh_token: "r", expires_in: 86400, companyId: "co1", scope: P.SCOPES.join(" ") });
      if (u.endsWith("/oauth/locationToken")) return ok({ access_token: `loc-${new URLSearchParams(init.body).get("locationId")}`, expires_in: 86400 });
      if (u.includes("/users/")) return ok({ users: [{ id: "u1", name: "Maker A", email: "maker.a@example.test" }] });
      if (u.includes("/accounts")) return ok({ results: { accounts: [{ id: "acc1", platform: "instagram", name: "Practice IG" }, { id: "acc2", platform: "facebook", name: "Practice FB" }] } });
      if (u.endsWith("/medias/upload-file")) { uploads++; return ok({ fileId: `f${uploads}`, url: `https://cdn.example.test/v${uploads}.mp4` }); }
      if (u.endsWith("/posts")) { posts.push({ auth: init.headers.authorization, body: JSON.parse(init.body) }); return ok({ results: { post: { _id: `p${posts.length}`, status: "scheduled" } } }); }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    process.env.STUDIO_PLATFORM_CLIENT_ID = "client";
    process.env.STUDIO_PLATFORM_CLIENT_SECRET = "secret";
    await P.handleCallback("code", fake);
    expect(P.status().authorized).toBe(true);
    // Only a sub-account the member's email is a user of.
    await expect(V.linkPlatform({ ...who, email: "someone.else@example.test" }, "Location0000001", fake)).rejects.toThrow("not a user");
    await V.linkPlatform(who, "Location0000001", fake);

    const r = await V.call(who, "aiSchedule", { id, caption: "The Profit Thief is at it again.", date: "2030-01-02", time: "10:00", zone: "America/Chicago", channels: [{ accountId: "acc1", ratio: "9:16" }, { accountId: "acc2", ratio: "4:5" }] }, null, fake);
    expect(r.episode.posts.length).toBe(2);
    for (let i = 0; i < 150 && (await V.call(who, "aiEpisode", { id })).episode.posts.some((p: any) => p.status === "working"); i++) await new Promise((r) => setTimeout(r, 200));
    const after = (await V.call(who, "aiEpisode", { id })).episode.posts;
    expect(after.map((p: any) => p.status)).toEqual(["scheduled", "scheduled"]);
    expect(posts.length).toBe(2);
    expect(uploads).toBe(2); // 9:16 was exported when scheduled; 4:5 was already
    expect(posts.every((p) => p.auth === "Bearer loc-Location0000001")).toBe(true);
    expect(posts[0].body).toMatchObject({ accountIds: ["acc1"], status: "scheduled", scheduleDate: "2030-01-02T16:00:00.000Z", type: "reel", userId: "u1" });
    expect(posts[1].body.accountIds).toEqual(["acc2"]);
    expect(posts[1].body.media[0].url).not.toBe(posts[0].body.media[0].url);
    delete process.env.STUDIO_PLATFORM_CLIENT_ID;
    delete process.env.STUDIO_PLATFORM_CLIENT_SECRET;
  }, 60_000);

  it("keeps the agency's tokens sealed and never lists them as a member", () => {
    const box = P.seal({ accessToken: "secret-token" });
    expect(box).not.toContain("secret-token");
    expect(P.open<any>(box).accessToken).toBe("secret-token");
    expect(P.open(box.slice(0, -2) + "xx")).toBeNull();
    expect(S.everyPractice().some((x) => x.startsWith("__"))).toBe(false);
  });

  it("lets only LeadDash staff start the agency authorization", () => {
    expect(() => V.authorizeLink({ loc: "ld-makerA", name: "", email: "", staff: false })).toThrow("Only LeadDash staff");
  });
});
