import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { TRPCError } from "@trpc/server";
import { ENV } from "../_core/env";
import * as db from "../db";
import { storagePut, uploadsRoot } from "../storage";
import * as drama from "../employees/drama";
import * as scene from "../employees/scene";
import * as SB from "./storyboard";
import * as AS from "./assets";
import { ensureRoster } from "../employees/roster-sync";
import * as S from "./store";
import * as P from "./platform";
import { studioKey } from "./account";

/**
 * AI Video Studio (2026-12-20): Content Studio writes a storyboard from an idea, the member
 * approves it scene by scene, and only then is the video made. Built for "The Profit Thief".
 *
 * Steps: Concept, Storyboard, Production, Review, Export, Schedule (the member's mockup).
 *
 * Writing and pictures (2026-12-20, Ashley): the member's own ChatGPT or Claude writes the
 * storyboard and ChatGPT makes the pictures, through the Content Studio connector (storyboard.ts).
 * LeadDash's own AI never writes it and fal.ai never draws it: fal.ai only makes the video.
 *
 * The making is Elena's scene pipeline (server/employees/scene.ts and drama.ts). Each member gets
 * one quiet LeadDash Employees workspace of their own, made the first time they use AI Video
 * Studio, that nobody signs into: it only holds their storyboards, pictures and clips. Its id is
 * kept in the member's Content Studio record (entry.ai.orgId), so a member reaches only their own.
 *
 * The pipeline films in 9:16, 16:9 or 1:1. Portrait 4:5 is filmed vertical and Cinematic 2.39:1
 * widescreen, then cut to shape on export. Changing the orientation clears every approval.
 *
 * Pictures and clips are served through /studio/media/<pass>: a signed pass to one file in the
 * member's own workspace, good for six hours.
 */

const run = promisify(execFile);

export class Fail extends Error {
  constructor(public status: number, message: string, public code = "") { super(message); }
}

/* ---------------- orientations ---------------- */
export type Orientation = "9:16" | "16:9" | "1:1" | "4:5" | "2.39:1";
export const ORIENTATIONS: Record<Orientation, { label: string; use: string; w: number; h: number; film: drama.Ratio }> = {
  "9:16": { label: "Vertical", use: "Reels, TikTok, Shorts", w: 1080, h: 1920, film: "9:16" },
  "16:9": { label: "Widescreen", use: "YouTube, Website", w: 1920, h: 1080, film: "16:9" },
  "1:1": { label: "Square", use: "Social feed", w: 1080, h: 1080, film: "1:1" },
  "4:5": { label: "Portrait", use: "Instagram, Facebook", w: 1080, h: 1350, film: "9:16" },
  "2.39:1": { label: "Cinematic", use: "Cinematic wide", w: 1920, h: 804, film: "16:9" },
};
export const isOrientation = (x: unknown): x is Orientation => typeof x === "string" && x in ORIENTATIONS;
export type Resolution = "480p" | "720p" | "1080p";
const RES_SCALE: Record<Resolution, number> = { "480p": 4 / 9, "720p": 2 / 3, "1080p": 1 };
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** The pixel size of a version: the orientation's 1080p size scaled to the resolution. */
export function sizeFor(o: Orientation, res: Resolution = "1080p") {
  const k = RES_SCALE[res] ?? 1;
  return { w: even(ORIENTATIONS[o].w * k), h: even(ORIENTATIONS[o].h * k) };
}
/** The ffmpeg picture filter for a version: fill (crop to the frame) or fit (the whole scene, black bars). */
export function filterFor(o: Orientation, fit: "crop" | "fit", res: Resolution = "1080p") {
  const { w, h } = sizeFor(o, res);
  return fit === "fit"
    ? `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p`
    : `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p`;
}

/* ---------------- time ---------------- */
export const ZONES: Record<string, string> = { "America/Chicago": "Central time", "America/New_York": "Eastern time", "America/Denver": "Mountain time", "America/Los_Angeles": "Pacific time", UTC: "UTC" };
/** "2026-12-22" and "09:30" in a time zone, as a UTC ISO time. */
export function zonedToIso(date: string, time: string, zone: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  const t = /^(\d{1,2}):(\d{2})$/.exec(time || "");
  if (!m || !t || !ZONES[zone]) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2]);
  const offset = (at: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute) - at;
  };
  let at = guess - offset(guess);
  at = guess - offset(at);
  return new Date(at).toISOString();
}

/* ---------------- the member's record ---------------- */
export type Series = {
  name: string; characters: string; look: string; voice: string; pronunciation: string;
  /** The cast every episode uses, kept from the first storyboard the member's ChatGPT sent (2026-12-20). */
  cast?: SB.SeriesChar[]; savedAt?: string; from?: SB.App;
};
export const SERIES_DEFAULT: Series = { name: "My series", characters: "", look: "", voice: "", pronunciation: "" };
export type Export = { ratio: Orientation; fit: "crop" | "fit"; res: Resolution; status: "working" | "ready" | "failed"; file?: string; size?: number; videoId?: string; at: string; error?: string; platformUrl?: string };
export type Post = { id: string; accountId: string; platform: string; name: string; ratio: Orientation; when: string; zone: string; status: "working" | "scheduled" | "failed"; postId?: string; error?: string; at: string };
export type Ep = {
  title: string; brief: string; direction: string; length: number; orientation: Orientation;
  approved: number[]; resolution: Resolution; audio: "separate" | "native"; fit: "crop" | "fit";
  exports: Export[]; posts: Post[]; caption?: string;
  /** Where the storyboard is written: the member's ChatGPT or Claude. Pictures always come from ChatGPT. */
  app?: SB.App;
  /** The Social Planner draft this episode's first finished video was sent to. */
  draft?: { postId: string; at: string } | null;
  /** This episode's storyboard is the one that saved the series. */
  first?: boolean;
  /** Sent to ChatGPT or Claude to change this scene; cleared when the new scene is saved. */
  revising?: { scene: number; at: string } | null;
};

const aiOf = (e: S.Entry) => e.ai || {};
export const seriesOf = (e: S.Entry): Series => {
  const s: Series = { ...SERIES_DEFAULT, ...((aiOf(e).series as Partial<Series>) || {}) };
  const cast = Array.isArray(s.cast) ? s.cast : [];
  return { ...s, cast, characters: cast.length ? cast.map((c) => `${c.name} (${c.look})`).join("; ").slice(0, 1500) : s.characters };
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/**
 * Keeps an episode's cast as the series cast. The first storyboard saves the series; a later one
 * only adds a character the series does not have yet. Returns true when this saved the series.
 */
export function rememberCast(loc: string, members: (drama.SceneCast & { gender?: string })[], app: SB.App, info: { name?: unknown; look?: unknown; pronunciation?: unknown } = {}) {
  let first = false;
  const word = (v: unknown, n: number) => String(v ?? "").replace(/[\u2013\u2014]/g, ", ").replace(/\s+/g, " ").trim().slice(0, n);
  S.change(loc, (e) => {
    const s = seriesOf(e);
    const cast = [...(s.cast || [])];
    first = !cast.length;
    for (const m of members) {
      const i = cast.findIndex((c) => same(c.name, m.name));
      if (i >= 0) { if (!cast[i].voiceId && m.voiceId) cast[i] = { ...cast[i], voiceId: m.voiceId, voiceName: m.voiceName }; continue; }
      if (cast.length < SB.MAX_SERIES_CAST) cast.push({ name: m.name, look: m.look, gender: m.gender || "", voice: "", voiceId: m.voiceId, voiceName: m.voiceName, portrait: m.portrait ?? null });
    }
    const next: Series = { ...s, cast };
    if (first) {
      next.savedAt = new Date().toISOString();
      next.from = app;
      if (word(info.name, 80) && (!s.name || s.name === SERIES_DEFAULT.name)) next.name = word(info.name, 80);
      if (word(info.look, 600) && !s.look) next.look = word(info.look, 600);
      if (word(info.pronunciation, 600) && !s.pronunciation) next.pronunciation = word(info.pronunciation, 600);
    }
    e.ai = { ...(e.ai || {}), series: next };
  });
  return first;
}
/** A character's portrait is the series' portrait from then on. */
export function setSeriesPortrait(loc: string, name: string, url: string) {
  S.change(loc, (e) => {
    const s = seriesOf(e);
    const cast = (s.cast || []).map((c) => (same(c.name, name) ? { ...c, portrait: url } : c));
    e.ai = { ...(e.ai || {}), series: { ...s, cast } };
  });
}
/** The series as the member's screens and the connector show it, with six-hour picture links. */
export function seriesView(loc: string) {
  const e = S.entry(loc);
  const s = seriesOf(e);
  const orgId = aiOf(e).orgId;
  return {
    name: s.name, characters: s.characters, look: s.look, voice: s.voice, pronunciation: s.pronunciation, savedAt: s.savedAt || null, from: s.from || null,
    cast: (s.cast || []).map((c) => ({ name: c.name, look: c.look, voice: c.voice || "", picture: orgId ? mediaUrl(orgId, c.portrait) : null })),
  };
}
const epOf = (e: S.Entry, id: number): Ep | null => ((aiOf(e).episodes || {})[String(id)] as Ep) || null;
function changeEp(loc: string, id: number, fn: (x: Ep) => void) {
  S.change(loc, (e) => {
    e.ai = e.ai || {};
    e.ai.episodes = e.ai.episodes || {};
    const x = e.ai.episodes[String(id)] as Ep | undefined;
    if (x) fn(x);
  });
}

/* ---------------- the member's own workspace ---------------- */
const making = new Map<string, Promise<number>>();
/** The member's quiet video workspace, made the first time. The monthly spending cap is set on it every time. */
export async function workspace(loc: string, name: string): Promise<number> {
  const had = aiOf(S.entry(loc)).orgId;
  if (had && (await db.getOrganizationById(had))) {
    await setCap(had);
    return had;
  }
  const busy = making.get(loc);
  if (busy) return busy;
  const job = (async () => {
    const slug = `content-studio-${crypto.createHash("sha256").update(loc).digest("hex").slice(0, 12)}`;
    const org = (await db.getOrganizationBySlug(slug)) || (await db.createOrganization({ name: `Content Studio: ${name || "member"}`.slice(0, 120), slug, quiet: true, signerName: name || null }));
    await ensureRoster(org.id);
    await setCap(org.id);
    S.change(loc, (e) => { e.ai = { ...(e.ai || {}), orgId: org.id }; });
    return org.id;
  })();
  making.set(loc, job);
  try { return await job; } finally { making.delete(loc); }
}
async function setCap(orgId: number) {
  const emp = await db.getEmployeeByKind(orgId, "video");
  if (!emp) throw new Fail(503, "AI Video Studio could not start. LeadDash has been told.");
  let s: Record<string, unknown> = {};
  try { s = emp.studio ? JSON.parse(emp.studio) : {}; } catch { s = {}; }
  if (s.limitCents !== ENV.studioAiMonthlyCents) await db.updateEmployee(emp.id, orgId, { studio: JSON.stringify({ ...s, limitCents: ENV.studioAiMonthlyCents }) });
}

/** A new, empty episode in the member's workspace, for ChatGPT or Claude to write. */
export async function newEpisode(loc: string, name: string, x: { title: string; brief: string; direction: string; length: number; orientation: Orientation }, app: SB.App) {
  const orgId = await workspace(loc, name);
  const ep = db.createDramaEpisode({
    organizationId: orgId, number: 0, kind: "scene", title: x.title, logline: "", music: "", shots: "[]", costCents: 0, status: "script",
    plan: JSON.stringify({ approved: false, style: "real", what: x.brief, me: false, sceneCast: [], ratio: ORIENTATIONS[x.orientation].film } satisfies drama.ScenePlan),
  } as any);
  S.change(loc, (e) => {
    e.ai = e.ai || {};
    e.ai.episodes = { ...(e.ai.episodes || {}), [String(ep.id)]: { ...x, app, approved: [], resolution: "1080p", audio: "separate", fit: "crop", exports: [], posts: [] } satisfies Ep };
  });
  return { orgId, id: ep.id as number };
}

/* ---------------- media passes ---------------- */
const mediaKey = () => studioKey("media");
/** A six-hour link to one of the workspace's files (a picture or a clip). */
export function mediaUrl(orgId: number, file: string | null | undefined) {
  if (!file || !file.startsWith(`/files/org-${orgId}/`)) return null;
  const exp = Math.floor(Date.now() / 1000) + 6 * 3600;
  return `/studio/media/${S.signPass({ use: "studio-media", f: file, exp }, mediaKey())}`;
}
/** The file on disk a media pass opens, or null. */
export function mediaFile(token: string) {
  const t = S.readPass<{ f: string }>(token, "studio-media", mediaKey());
  if (!t || typeof t.f !== "string" || !t.f.startsWith("/files/org-") || t.f.includes("..")) return null;
  const full = path.join(uploadsRoot(), t.f.slice("/files/".length));
  return full.startsWith(uploadsRoot() + path.sep) && fs.existsSync(full) ? full : null;
}
const diskPath = (file: string) => path.join(uploadsRoot(), file.replace(/^\/files\//, ""));

/* ---------------- the storyboard ---------------- */
type View = ReturnType<typeof drama.episodeView>;
/** The storyboard's scenes: the shots grouped by scene, with their times, pictures and approval. */
export function scenesOf(orgId: number, v: View, approved: number[]) {
  const groups = new Map<number, View["shots"]>();
  for (const s of v.shots) {
    const n = s.scene || 1;
    groups.set(n, [...(groups.get(n) || []), s]);
  }
  let t = 0;
  return Array.from(groups.entries()).sort((a, b) => a[0] - b[0]).map(([n, shots]) => {
    const secs = shots.reduce((x, s) => x + (s.seconds || 0), 0);
    const start = t;
    t += secs;
    const people = Array.from(new Set(shots.flatMap((s) => s.cast)));
    return {
      n,
      title: (shots[0]?.setting || `Scene ${n}`).slice(0, 80),
      start, end: t, seconds: secs, people,
      approved: approved.includes(n),
      pictures: shots.filter((s) => s.stillUrl).length,
      shots: shots.map((s) => ({
        n: s.n, see: s.action, who: s.line?.who || "", line: s.line?.text || "", sound: s.sound || "",
        camera: [s.framing, s.move].filter(Boolean).join(", "), seconds: s.seconds,
        still: mediaUrl(orgId, s.stillUrl), clip: mediaUrl(orgId, s.clipUrl), status: s.status || "todo", error: s.error || null,
      })),
    };
  });
}
async function episodeView(loc: string, orgId: number, id: number) {
  const e = S.entry(loc);
  const ep = db.getDramaEpisode(id, orgId);
  const x = epOf(e, id);
  if (!ep || ep.kind !== "scene" || !x || drama.scenePlanOf(ep).hidden) throw new Fail(404, "That episode is gone.");
  const v = drama.episodeView(ep);
  const scenes = scenesOf(orgId, v, x.approved);
  // An export or a post left "working" by a restart is shown as not done.
  const stale = (at: string) => Date.parse(at) < Date.now() - 45 * 60_000;
  return {
    id, title: x.title || v.title, logline: v.logline, brief: x.brief, direction: x.direction, length: x.length,
    orientation: x.orientation, film: ORIENTATIONS[x.orientation].film, status: v.status, progress: v.progress, error: v.error,
    pct: v.scene?.pct ?? 0, cast: (v.scene?.cast || []).map((c) => c.name),
    scenes, approvedCount: scenes.filter((s) => s.approved).length, seconds: scenes.reduce((t, s) => t + s.seconds, 0),
    resolution: x.resolution, audio: x.audio, fit: x.fit, caption: x.caption ?? "",
    revising: x.revising && Date.parse(x.revising.at) > Date.now() - 24 * 3600 * 1000 ? x.revising.scene : null,
    quote: drama.estimateEpisode(v.shots), stillsLeft: v.shots.filter((s) => !s.stillUrl).length,
    app: x.app || "chatgpt",
    draftAt: x.draft ? x.draft.at : null,
    characters: (drama.scenePlanOf(ep).sceneCast ?? []).map((c) => ({ name: c.name, look: c.look, picture: mediaUrl(orgId, c.portrait) })),
    charactersLeft: (drama.scenePlanOf(ep).sceneCast ?? []).filter((c) => !c.portrait).length,
    video: v.status === "ready" ? mediaUrl(orgId, v.videoUrl) : null,
    exports: x.exports.map((t) => ({ ratio: t.ratio, fit: t.fit, res: t.res, status: t.status === "working" && stale(t.at) ? "failed" : t.status, size: t.size || 0, at: t.at, error: t.error || (t.status === "working" && stale(t.at) ? "This stopped. Try again." : null), url: t.status === "ready" ? mediaUrl(orgId, t.file) : null, inLibrary: !!t.videoId })),
    posts: x.posts.map((p) => ({ ...p, status: p.status === "working" && stale(p.at) ? "failed" : p.status })),
  };
}

/** Where an episode stands, in the words the episode list shows. */
export function stateOf(ep: NonNullable<ReturnType<typeof db.getDramaEpisode>>, x: Partial<Ep>) {
  const shots = drama.shotsOf(ep);
  if (!shots.length) return "Waiting for storyboard";
  if (ep.status === "making") return "Making video";
  if (ep.status === "ready") return (x.posts || []).some((p) => p.status === "scheduled") ? "Scheduled" : "Video ready";
  const m = SB.missing(ep);
  if (m.shots.length || m.cast.length) return "Pictures";
  const scenes = new Set(shots.map((s) => s.scene || 1));
  return (x.approved || []).length >= scenes.size ? "Approved" : "Ready to review";
}

/* ---------------- background work ---------------- */
const jobs = new Set<string>();
function background(key: string, work: () => Promise<void>) {
  if (jobs.has(key)) return;
  jobs.add(key);
  work().catch((err) => console.error(`[ai-video-studio] ${key}: ${err instanceof Error ? err.message : err}`)).finally(() => jobs.delete(key));
}
const says = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);
/** Elena's TRPC errors (the monthly cap, a missing picture) come back as the screen's own. */
async function pipe<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Fail) throw err;
    if (err instanceof TRPCError) throw new Fail(err.code === "NOT_FOUND" ? 404 : 400, err.message);
    if (err instanceof P.Fail) throw new Fail(err.code === "NO_PLATFORM" ? 503 : 502, err.message, err.code);
    throw err;
  }
}

/** A new filmed shape: every shot needs a new picture from ChatGPT (characters keep theirs). */
function reshape(orgId: number, id: number, film: drama.Ratio) {
  const ep = db.getDramaEpisode(id, orgId)!;
  const plan = drama.scenePlanOf(ep);
  if ((plan.ratio ?? "9:16") === film) return;
  if (ep.status === "making") throw new Fail(400, "Wait until this step finishes.");
  const shots = drama.shotsOf(ep).map((s) => ({ ...s, stillUrl: null, clipUrl: null, rawClipUrl: null, status: "todo" as const, costCents: 0 }));
  db.updateDramaEpisode(id, orgId, { plan: JSON.stringify({ ...plan, ratio: film, approved: false }), shots: JSON.stringify(shots), status: "script", videoUrl: null, versions: "{}", error: null, progress: null, costCents: drama.estimateEpisode(shots) });
}

/** What the member's ChatGPT or Claude is asked, and the link that opens it with those words. */
export function askFor(loc: string, id: number, kind: SB.Ask["kind"], extra: { scene?: number; shot?: number; request?: string; app?: SB.App } = {}) {
  const e = S.entry(loc);
  const x = epOf(e, id)!;
  const app: SB.App = kind === "pictures" || kind === "redo" ? "chatgpt" : extra.app || x.app || "chatgpt";
  const text = SB.promptFor({ kind, app, id, title: x.title, brief: x.brief, direction: x.direction, length: x.length, orientation: x.orientation, film: ORIENTATIONS[x.orientation].film, series: seriesOf(e), ...extra });
  return { app, text, url: SB.openUrl(app, text) };
}

/* ---------------- exports ---------------- */
type Lib = { ready: () => boolean; put: (key: string, data: Buffer, type: string) => Promise<void>; used: (e: S.Entry) => number; cap: number };
async function makeExport(loc: string, orgId: number, id: number, ratio: Orientation, fit: "crop" | "fit", res: Resolution, lib: Lib | null, by: { name: string; email: string }) {
  const ep = db.getDramaEpisode(id, orgId);
  if (!ep?.videoUrl) throw new Error("The video is not made yet.");
  const out = path.join(uploadsRoot(), `org-${orgId}`, "studio", `tmp-${crypto.randomBytes(6).toString("hex")}.mp4`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try {
    await run(drama.ffmpegPath(), ["-y", "-i", diskPath(ep.videoUrl), "-vf", filterFor(ratio, fit, res), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out], { maxBuffer: 20 * 1024 * 1024, timeout: 20 * 60_000 });
    const data = await fs.promises.readFile(out);
    const title = (epOf(S.entry(loc), id)?.title || ep.title || "Episode").slice(0, 80);
    const name = `${title} ${ORIENTATIONS[ratio].label} ${ratio}`;
    const saved = await storagePut(`org-${orgId}/studio/episode${id}-${ratio.replace(/[:.]/g, "x")}-${fit}-${res}.mp4`, data, "video/mp4");
    // Into the Videos library too (kept 30 days like any video) when storage is set up and there's room.
    let videoId: string | undefined;
    if (lib && lib.ready() && lib.used(S.entry(loc)) + data.length <= lib.cap) {
      videoId = S.uid("vid");
      const key = `content-studio/${loc}/${videoId}/original.mp4`;
      await lib.put(key, data, "video/mp4");
      const { w, h } = sizeFor(ratio, res);
      const now = new Date().toISOString();
      const vid: S.Video = { id: videoId, name, type: "video/mp4", size: data.length, key, status: "ready", startedAt: now, uploadedAt: now, width: w, height: h, durationSec: drama.shotsOf(ep).reduce((t, s) => t + (s.seconds || 0), 0), byName: by.name, byEmail: by.email };
      S.change(loc, (e) => { e.videos = [...e.videos, vid]; });
    }
    changeEp(loc, id, (x) => {
      const t = x.exports.find((t) => t.ratio === ratio);
      if (t) Object.assign(t, { fit, res, status: "ready", file: saved.url, size: data.length, videoId, at: new Date().toISOString(), error: undefined, platformUrl: undefined });
    });
    // A finished video goes to the member's Social Planner as a draft, once an episode, unless they keep things here (2026-12-21).
    const now = S.entry(loc);
    if (AS.draftsOn(now) && !(now.ai?.episodes?.[String(id)] as Ep | undefined)?.draft) {
      try {
        const postId = await AS.videoDraft(loc, name.replace(/\.mp4$/i, ""), data);
        if (postId) changeEp(loc, id, (x) => { x.draft = { postId, at: new Date().toISOString() }; });
      } catch (e: any) { console.error(`[content-studio] video draft: ${String(e && e.message).slice(0, 200)}`); }
    }
    return saved.url;
  } finally {
    fs.promises.unlink(out).catch(() => {});
  }
}

/* ---------------- the calls ---------------- */
export type Who = { loc: string; name: string; email: string; staff: boolean };
export async function call(w: Who, name: string, b: any, lib: Lib | null = null, fetcher: typeof fetch = fetch) {
  const loc = w.loc;
  switch (name) {
    case "aiScreen": {
      const e = S.entry(loc);
      const orgId = aiOf(e).orgId;
      const episodes = orgId
        ? Object.entries(aiOf(e).episodes || {}).map(([id, x]: [string, any]) => {
            const ep = db.getDramaEpisode(Number(id), orgId);
            return ep && !drama.scenePlanOf(ep).hidden ? { id: Number(id), title: x.title || ep.title, status: ep.status, orientation: x.orientation, at: new Date((ep as any).createdAt || Date.now()).toISOString(), state: stateOf(ep, x) } : null;
          }).filter(Boolean).sort((a: any, b: any) => b.id - a.id)
        : [];
      const spent = orgId ? await drama.spentThisMonth(orgId).catch(() => 0) : 0;
      const pf = P.status();
      return {
        series: seriesView(loc),
        episodes,
        spent, limit: ENV.studioAiMonthlyCents, makingReady: !!ENV.falKey,
        orientations: (Object.keys(ORIENTATIONS) as Orientation[]).map((k) => ({ key: k, ...ORIENTATIONS[k], ...sizeFor(k) })),
        zones: Object.entries(ZONES).map(([key, label]) => ({ key, label })),
        platform: { ready: pf.configured && pf.authorized, staff: w.staff, configured: pf.configured, authorized: pf.authorized, authorizedAt: pf.authorizedAt, linked: aiOf(e).platform || null },
      };
    }
    case "aiSeries": {
      const word = (v: unknown, n: number) => String(v ?? "").replace(/[\u2013\u2014]/g, ", ").replace(/\s+/g, " ").trim().slice(0, n);
      const was = seriesOf(S.entry(loc));
      // Each row names the character it was (to keep the portrait and voice); a row with no "was" is new.
      const cast: SB.SeriesChar[] = [];
      for (const r of (Array.isArray(b.cast) ? b.cast : []) as any[]) {
        const name = word(r?.name, 60);
        if (!name || cast.some((c) => same(c.name, name))) continue;
        const old = (was.cast || []).find((c) => same(c.name, word(r?.was, 60) || name));
        cast.push({ name, look: word(r?.look, 500) || name, gender: old?.gender || "", voice: word(r?.voice, 200), voiceId: old?.voiceId ?? null, voiceName: old?.voiceName ?? null, portrait: old?.portrait ?? null });
        if (cast.length >= SB.MAX_SERIES_CAST) break;
      }
      const s: Series = {
        ...was,
        name: word(b.name, 80) || SERIES_DEFAULT.name,
        look: word(b.look, 600),
        pronunciation: word(b.pronunciation, 600),
        cast: Array.isArray(b.cast) ? cast : was.cast,
      };
      S.change(loc, (e) => { e.ai = { ...(e.ai || {}), series: s }; });
      return { series: seriesView(loc) };
    }
    case "aiDraft": {
      // The episode starts empty; the member's ChatGPT or Claude writes it and saves it with save_storyboard.
      const length = [30, 60, 90].includes(Number(b.length)) ? Number(b.length) : 30;
      const orientation: Orientation = isOrientation(b.orientation) ? b.orientation : "9:16";
      const app: SB.App = b.app === "claude" ? "claude" : "chatgpt";
      const x = { title: String(b.title || "").trim().slice(0, 120), brief: String(b.brief || "").trim().slice(0, 4000), direction: String(b.direction || "").trim().slice(0, 1000), length, orientation };
      if (!x.title) throw new Fail(400, "Give the episode a title.");
      if (x.brief.length < 10) throw new Fail(400, "Say what should happen in the episode.");
      const made = await newEpisode(loc, w.name, x, app);
      return { episode: await episodeView(loc, made.orgId, made.id), ask: askFor(loc, made.id, "write", { app }) };
    }
  }

  // Everything below works on one of the member's own episodes.
  const orgId = aiOf(S.entry(loc)).orgId;
  const id = Number(b.id);
  if (!orgId || !Number.isInteger(id) || !epOf(S.entry(loc), id) || !db.getDramaEpisode(id, orgId)) throw new Fail(404, "That episode is gone.");
  const ep = () => db.getDramaEpisode(id, orgId)!;
  const x = () => epOf(S.entry(loc), id)!;
  const sceneShots = (n: number) => drama.shotsOf(ep()).filter((s) => (s.scene || 1) === n);

  switch (name) {
    case "aiEpisode":
      return { episode: await episodeView(loc, orgId, id) };

    case "aiOrientation": {
      if (!isOrientation(b.orientation)) throw new Fail(400, "Pick an orientation.");
      const was = x().orientation;
      if (was === b.orientation) return { episode: await episodeView(loc, orgId, id) };
      if (ep().status === "making") throw new Fail(400, "Wait until this step finishes.");
      reshape(orgId, id, ORIENTATIONS[b.orientation as Orientation].film);
      changeEp(loc, id, (t) => { t.orientation = b.orientation; t.approved = []; });
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiSceneSave": {
      const n = Number(b.scene);
      const shots = sceneShots(n);
      if (!shots.length) throw new Fail(404, "That scene is gone.");
      const edits: any[] = Array.isArray(b.shots) ? b.shots : [];
      // Saved here, with no AI: a new "what we see" means the shot needs a new picture from ChatGPT.
      const names = (drama.scenePlanOf(ep()).sceneCast ?? []).map((c) => c.name);
      const all = drama.shotsOf(ep());
      for (const cur of all) {
        if ((cur.scene || 1) !== n) continue;
        const t = edits.find((u) => Number(u.n) === cur.n);
        if (!t) continue;
        const see = String(t.see ?? cur.action).trim().slice(0, 600) || cur.action;
        const whoIn = String(t.who || "").trim();
        const who = whoIn ? names.find((x) => x.toLowerCase() === whoIn.toLowerCase()) ?? null : null;
        if (whoIn && !who) throw new Fail(400, `${whoIn} is not in the cast. The cast is: ${names.join(", ")}.`);
        const text = String(t.line || "").trim().slice(0, 200);
        const line = who && text ? { who, text } : !who && text ? (cur.line ? { who: cur.line.who, text } : null) : null;
        const sound = String(t.sound ?? cur.sound ?? "").trim().slice(0, 200);
        const camera = String(t.camera ?? "").trim().slice(0, 160);
        const [framing, ...move] = camera.split(",").map((z) => z.trim());
        const newPicture = see !== cur.action;
        const changed = newPicture || JSON.stringify(line) !== JSON.stringify(cur.line) || sound !== (cur.sound || "") || (camera && camera !== [cur.framing, cur.move].filter(Boolean).join(", "));
        if (!changed) continue;
        cur.action = see;
        cur.line = line;
        if (line && !cur.cast.includes(line.who)) cur.cast = [...cur.cast, line.who].slice(0, 3);
        cur.sound = sound;
        if (camera) { cur.framing = scene.talkingFrame(line, framing || cur.framing); cur.move = move.join(", ").slice(0, 120); }
        Object.assign(cur, { clipUrl: null, rawClipUrl: null, lineUrl: null, status: "todo" }, newPicture ? { stillUrl: null } : {});
      }
      db.updateDramaEpisode(id, orgId, { shots: JSON.stringify(all), videoUrl: null, costCents: drama.estimateEpisode(all) });
      changeEp(loc, id, (t) => { t.approved = t.approved.filter((a) => a !== n); });
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiSceneRevise": {
      // The change is written by the member's ChatGPT or Claude, which saves it with save_scene.
      const n = Number(b.scene);
      const ask = String(b.request || "").trim().slice(0, 1000);
      if (!ask) throw new Fail(400, "Say what to change.");
      if (!sceneShots(n).length) throw new Fail(404, "That scene is gone.");
      if (ep().status === "making") throw new Fail(400, "Wait until this step finishes.");
      changeEp(loc, id, (t) => { t.approved = t.approved.filter((a) => a !== n); t.revising = { scene: n, at: new Date().toISOString() }; });
      return { episode: await episodeView(loc, orgId, id), ask: askFor(loc, id, "revise", { scene: n, request: ask }) };
    }

    case "aiAsk": {
      // The words and link for ChatGPT or Claude: write again, make the missing pictures, or redo one.
      const kind = b.kind === "pictures" || b.kind === "redo" || b.kind === "write" ? b.kind : "pictures";
      const shot = Number(b.shot);
      if (kind === "redo" && !drama.shotsOf(ep()).some((s) => s.n === shot)) throw new Fail(404, "That shot is gone.");
      return { ask: askFor(loc, id, kind, { shot: kind === "redo" ? shot : undefined, app: b.app === "claude" ? "claude" : b.app === "chatgpt" ? "chatgpt" : undefined }) };
    }

    case "aiSceneApprove": {
      const n = Number(b.scene);
      const shots = sceneShots(n);
      if (!shots.length) throw new Fail(404, "That scene is gone.");
      if (b.approve !== false && shots.some((s) => !s.stillUrl)) throw new Fail(400, "Wait until this scene's pictures are made.");
      changeEp(loc, id, (t) => { t.approved = b.approve === false ? t.approved.filter((a) => a !== n) : Array.from(new Set([...t.approved, n])); });
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiProduction": {
      changeEp(loc, id, (t) => {
        if (["480p", "720p", "1080p"].includes(b.resolution)) t.resolution = b.resolution;
        if (["separate", "native"].includes(b.audio)) t.audio = b.audio;
      });
      // Native dialogue and sound: Gemini makes picture, voices and sound in one pass (16:9 and 9:16 only).
      const native = x().audio === "native" && ORIENTATIONS[x().orientation].film !== "1:1";
      const all = drama.shotsOf(ep());
      let changed = false;
      for (const s of all) {
        const want: drama.Engine | undefined = native ? "omni" : undefined;
        if (s.engine !== want && !s.clipUrl) { s.engine = want; changed = true; }
      }
      if (changed) db.updateDramaEpisode(id, orgId, { shots: JSON.stringify(all), costCents: drama.estimateEpisode(all) });
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiMake": {
      const v = await episodeView(loc, orgId, id);
      if (!v.scenes.length) throw new Fail(400, "The storyboard is not saved yet.");
      if (v.approvedCount < v.scenes.length) throw new Fail(400, `${v.scenes.length - v.approvedCount} scenes need approval first.`);
      // Every picture comes from ChatGPT; with one missing, the video service would draw it instead.
      if (v.stillsLeft || v.charactersLeft) throw new Fail(400, "ChatGPT still needs to make some pictures. Open ChatGPT to finish them.", "PICTURES");
      if (!ENV.falKey) throw new Fail(503, "Making AI videos is not set up yet. LeadDash has been told.", "NO_FAL");
      await pipe(() => scene.makeScene(orgId, id));
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiExport": {
      if (ep().status !== "ready" || !ep().videoUrl) throw new Fail(400, "Make the video first.");
      const ratios: Orientation[] = (Array.isArray(b.ratios) ? b.ratios : []).filter(isOrientation);
      if (!ratios.length) throw new Fail(400, "Pick at least one format.");
      const fit: "crop" | "fit" = b.fit === "fit" ? "fit" : "crop";
      const res = x().resolution;
      changeEp(loc, id, (t) => {
        t.fit = fit;
        for (const r of ratios) {
          const now = new Date().toISOString();
          const had = t.exports.find((z) => z.ratio === r);
          if (had) Object.assign(had, { status: "working", fit, res, at: now, error: undefined });
          else t.exports.push({ ratio: r, fit, res, status: "working", at: now });
        }
      });
      background(`export-${loc}-${id}`, async () => {
        for (const r of ratios) {
          try {
            await makeExport(loc, orgId, id, r, fit, res, lib, { name: w.name, email: w.email });
          } catch (err) {
            changeEp(loc, id, (t) => { const z = t.exports.find((q) => q.ratio === r); if (z) Object.assign(z, { status: "failed", error: says(err) }); });
          }
        }
      });
      return { episode: await episodeView(loc, orgId, id) };
    }

    case "aiDelete": {
      await pipe(() => scene.remove(orgId, id));
      S.change(loc, (e) => { if (e.ai?.episodes) delete e.ai.episodes[String(id)]; });
      return { deleted: true };
    }

    case "aiAccounts": {
      const link = aiOf(S.entry(loc)).platform;
      if (!link) return { accounts: [] };
      return { accounts: await pipe(() => P.accounts(link.locationId, fetcher)) };
    }

    case "aiSchedule": {
      const link = aiOf(S.entry(loc)).platform;
      if (!link) throw new Fail(400, "Connect Social Planner first.", "NO_LINK");
      if (ep().status !== "ready" || !ep().videoUrl) throw new Fail(400, "Make the video first.");
      const caption = String(b.caption || "").trim().slice(0, 2200);
      if (!caption) throw new Fail(400, "Write a caption.");
      const zone = ZONES[b.zone] ? String(b.zone) : "America/Chicago";
      const when = zonedToIso(String(b.date || ""), String(b.time || ""), zone);
      if (!when) throw new Fail(400, "Pick a date and time.");
      if (Date.parse(when) < Date.now() + 2 * 60_000) throw new Fail(400, "Pick a time at least a few minutes from now.");
      const picked: { accountId: string; ratio: Orientation }[] = (Array.isArray(b.channels) ? b.channels : [])
        .map((c: any) => ({ accountId: String(c.accountId || ""), ratio: isOrientation(c.ratio) ? c.ratio : x().orientation }))
        .filter((c: any) => c.accountId);
      if (!picked.length) throw new Fail(400, "Pick at least one channel.");
      const accounts = await pipe(() => P.accounts(link.locationId, fetcher));
      const chosen = picked.map((c) => ({ ...c, account: accounts.find((a) => a.id === c.accountId) })).filter((c) => c.account);
      if (!chosen.length) throw new Fail(400, "Those channels are no longer connected in Social Planner.");
      const posts: Post[] = chosen.map((c) => ({ id: S.uid("post"), accountId: c.accountId, platform: c.account!.platform, name: c.account!.name, ratio: c.ratio, when, zone, status: "working", at: new Date().toISOString() }));
      changeEp(loc, id, (t) => { t.caption = caption; t.posts = [...posts, ...t.posts].slice(0, 100); });
      const title = x().title || ep().title;
      background(`schedule-${loc}-${id}-${posts[0].id}`, async () => {
        const urls = new Map<Orientation, string>();
        for (const post of posts) {
          try {
            let url = urls.get(post.ratio);
            if (!url) {
              let t = x().exports.find((z) => z.ratio === post.ratio && z.status === "ready" && z.file);
              if (!t) {
                changeEp(loc, id, (q) => { if (!q.exports.find((z) => z.ratio === post.ratio)) q.exports.push({ ratio: post.ratio, fit: q.fit, res: q.resolution, status: "working", at: new Date().toISOString() }); });
                await makeExport(loc, orgId, id, post.ratio, x().fit, x().resolution, lib, { name: w.name, email: w.email });
                t = x().exports.find((z) => z.ratio === post.ratio && z.file);
              }
              url = t!.platformUrl || (await P.uploadVideo(link.locationId, await fs.promises.readFile(diskPath(t!.file!)), `${title} ${post.ratio}.mp4`.replace(/[^A-Za-z0-9 ._-]/g, ""), fetcher));
              changeEp(loc, id, (q) => { const z = q.exports.find((e2) => e2.ratio === post.ratio); if (z) z.platformUrl = url; });
              urls.set(post.ratio, url);
            }
            const vertical = ORIENTATIONS[post.ratio].h > ORIENTATIONS[post.ratio].w;
            const made = await P.createPost(link.locationId, { accountId: post.accountId, platform: post.platform, caption, videoUrl: url, when: post.when, userId: link.userId, title, vertical }, fetcher);
            changeEp(loc, id, (q) => { const z = q.posts.find((y) => y.id === post.id); if (z) Object.assign(z, { status: "scheduled", postId: made.id }); });
          } catch (err) {
            changeEp(loc, id, (q) => { const z = q.posts.find((y) => y.id === post.id); if (z) Object.assign(z, { status: "failed", error: says(err) }); });
          }
        }
      });
      return { episode: await episodeView(loc, orgId, id) };
    }
  }
  throw new Fail(404, "Content Studio does not know that request.");
}

/* ---------------- Social Planner link ---------------- */
export async function linkPlatform(w: Who, locationId: string, fetcher: typeof fetch = fetch) {
  const id = String(locationId || "").trim();
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new Fail(400, "Open Content Studio from your LeadDash platform menu to connect Social Planner.", "NO_LOCATION");
  const st = P.status();
  if (!st.configured || !st.authorized) throw new Fail(503, "Social Planner posting is not connected yet. LeadDash has been told.", "NO_PLATFORM");
  const u = await pipe(() => P.userFor(id, w.email, fetcher));
  if (!u) throw new Fail(403, "Your email is not a user of that LeadDash platform account, so Content Studio can't post there.", "NOT_USER");
  const link = { locationId: id, userId: u.id, name: u.name, linkedAt: new Date().toISOString() };
  S.change(w.loc, (e) => { e.ai = { ...(e.ai || {}), platform: link }; });
  return link;
}
export function unlinkPlatform(w: Who) {
  S.change(w.loc, (e) => { e.ai = { ...(e.ai || {}), platform: null }; });
}
/** LeadDash staff: the agency sign-in link for the Social Planner app, with a signed state. */
export function authorizeLink(w: Who) {
  if (!w.staff) throw new Fail(403, "Only LeadDash staff can connect this.");
  if (!P.configured()) throw new Fail(503, "STUDIO_PLATFORM_CLIENT_ID and STUDIO_PLATFORM_CLIENT_SECRET are not set on the server.", "NO_APP");
  const exp = Math.floor(Date.now() / 1000) + 15 * 60;
  return P.authorizeUrl(S.signPass({ use: "studio-platform", exp }, studioKey("platform-state")));
}
export const stateOk = (state: string) => !!S.readPass(state, "studio-platform", studioKey("platform-state"));
