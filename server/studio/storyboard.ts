import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as db from "../db";
import { storagePut } from "../storage";
import * as drama from "../employees/drama";
import { talkingFrame } from "../employees/scene";
import { download } from "../employees/files";
import * as S from "./store";

/**
 * AI Video Studio storyboards written by the member's own ChatGPT or Claude (2026-12-20).
 *
 * Ashley's rule: LeadDash's own AI does not write the storyboard and fal.ai does not draw it.
 * The member's ChatGPT or Claude writes it, using what it already knows about their practice,
 * brand and voice, and saves it here through the Content Studio connector (save_storyboard,
 * save_scene). The pictures come from the member's ChatGPT: it makes each one in the chat and
 * sends it with save_shot_picture or save_character_picture, as a ChatGPT file parameter
 * (_meta "openai/fileParams"), which reaches this server as a short-lived download link.
 * fal.ai is used only to make the video, once every scene is approved.
 *
 * Pictures are cut to the episode's filmed shape here (9:16, 16:9 or 1:1) so every shot starts
 * from a frame of the right size.
 */

const run = promisify(execFile);
export type App = "chatgpt" | "claude";
export const MAX_SHOTS = 40;
export const MAX_CAST = 6;
/** A series keeps its cast for every episode: how each character looks and sounds, their voice and their portrait. */
export const MAX_SERIES_CAST = 12;
export type SeriesChar = { name: string; look: string; gender: string; voice?: string; voiceId?: string | null; voiceName?: string | null; portrait?: string | null };
const PICTURE_BYTES = 15_000_000;
const FILM: Record<drama.Ratio, { w: number; h: number; word: string }> = { "9:16": { w: 1080, h: 1920, word: "vertical 9:16" }, "16:9": { w: 1920, h: 1080, word: "widescreen 16:9" }, "1:1": { w: 1080, h: 1080, word: "square 1:1" } };

const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u2013\u2014]/g, ", ").replace(/\s+/g, " ").trim().slice(0, n);

/* ---------------- the member's own episode ---------------- */
export type Own = { orgId: number; id: number; ep: NonNullable<ReturnType<typeof db.getDramaEpisode>> };
/** One of this member's AI Video Studio episodes, or null. */
export function own(loc: string, id: unknown): Own | null {
  const e = S.entry(loc);
  const orgId = e.ai?.orgId;
  const n = Number(id);
  if (!orgId || !Number.isInteger(n) || !(e.ai?.episodes || {})[String(n)]) return null;
  const ep = db.getDramaEpisode(n, orgId);
  if (!ep || ep.kind !== "scene" || drama.scenePlanOf(ep).hidden) return null;
  return { orgId, id: n, ep };
}
export const episodeIds = (loc: string) => Object.keys(S.entry(loc).ai?.episodes || {}).map(Number).filter(Number.isInteger);

/* ---------------- reading a storyboard from ChatGPT or Claude ---------------- */
export type ShotIn = { seconds?: unknown; visual?: unknown; who?: unknown; line?: unknown; sound?: unknown; camera?: unknown; cast?: unknown };
export type SceneIn = { title?: unknown; shots?: unknown };
export type CastIn = { name?: unknown; look?: unknown; gender?: unknown };

/** The cast as given: up to six people with a name and how they look. */
export function readCast(list: unknown): { name: string; look: string; gender: string }[] {
  const out: { name: string; look: string; gender: string }[] = [];
  for (const c of (Array.isArray(list) ? list : []) as CastIn[]) {
    const name = clean(c?.name, 60);
    if (!name || out.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
    const g = clean(c?.gender, 20).toLowerCase();
    out.push({ name, look: clean(c?.look, 500) || name, gender: g === "female" || g === "woman" ? "female" : g === "male" || g === "man" ? "male" : "" });
    if (out.length >= MAX_CAST) break;
  }
  return out;
}
const castName = (who: unknown, names: string[]) => {
  const w = clean(who, 60).toLowerCase();
  return w ? names.find((n) => n.toLowerCase() === w) ?? null : null;
};
/** One shot in Elena's shape. A shot with a line is framed close enough for lip sync. */
export function readShot(x: ShotIn, sceneN: number, title: string, names: string[]): drama.Shot {
  const camera = clean(x?.camera, 200);
  const [framing0, ...move] = camera.split(",").map((z) => z.trim()).filter(Boolean);
  const who = castName(x?.who, names);
  const text = clean(x?.line, 200);
  const line = who && text ? { who, text } : null;
  const inShot = Array.from(new Set([...(Array.isArray(x?.cast) ? (x!.cast as unknown[]) : []).map((n) => castName(n, names)).filter((n): n is string => !!n), ...(line ? [line.who] : [])])).slice(0, 3);
  return {
    n: 0,
    framing: talkingFrame(line, framing0 || "Medium shot"),
    move: move.join(", ").slice(0, 120) || "Static",
    action: clean(x?.visual, 600) || title,
    setting: title,
    cast: inShot,
    line,
    seconds: Math.max(3, Math.min(7, Math.round(Number(x?.seconds) || 5))),
    sound: clean(x?.sound, 200),
    scene: sceneN,
    flow: "cut",
    status: "todo",
  };
}
/** Scenes into shots, numbered from 1. Errors are words ChatGPT or Claude can act on. */
export function readScenes(scenes: unknown, names: string[], startScene = 1): drama.Shot[] {
  const list = (Array.isArray(scenes) ? scenes : []) as SceneIn[];
  const shots: drama.Shot[] = [];
  list.forEach((sc, i) => {
    const title = clean(sc?.title, 80) || `Scene ${startScene + i}`;
    for (const s of (Array.isArray(sc?.shots) ? sc!.shots : []) as ShotIn[]) shots.push(readShot(s, startScene + i, title, names));
  });
  return shots;
}
const renumber = (shots: drama.Shot[]) => shots.map((s, i) => ({ ...s, n: i + 1 }));

/** Gives every made-up character a stock voice nobody else in the episode has. */
async function voices(orgId: number, cast: { name: string; look: string; gender: string }[], kept: drama.SceneCast[]) {
  const out: drama.SceneCast[] = [];
  for (const c of cast) {
    const was = kept.find((k) => k.name.toLowerCase() === c.name.toLowerCase());
    if (was && was.look === c.look && was.voiceId) { out.push(was); continue; }
    const v = await drama.stockVoiceFor(orgId, `${c.gender === "female" ? "woman" : c.gender === "male" ? "man" : ""} ${c.look}`, out.map((x) => x.voiceId).filter((x): x is string => !!x)).catch(() => null);
    out.push({ name: c.name, role: "In the scene", look: c.look, owner: false, voiceId: v?.id ?? was?.voiceId ?? null, voiceName: v?.name ?? was?.voiceName ?? null, portrait: was && was.look === c.look ? was.portrait ?? null : null, picture: null });
  }
  return out;
}

/**
 * save_storyboard: the whole storyboard, replacing what was there. Shot pictures start over.
 * A character already in the member's series keeps the series' look, voice and portrait, whatever was sent.
 */
export async function saveStoryboard(o: Own, input: { title?: unknown; logline?: unknown; cast?: unknown; scenes?: unknown }, series: SeriesChar[] = []) {
  const plan = drama.scenePlanOf(o.ep);
  const inSeries = (name: string) => series.find((c) => c.name.toLowerCase() === name.toLowerCase());
  const castIn = readCast(input.cast).map((c) => { const k = inSeries(c.name); return k ? { name: k.name, look: k.look, gender: k.gender || c.gender } : c; });
  if (!castIn.length) throw new Error("Give the cast: each character's name and how they look.");
  const shots = renumber(readScenes(input.scenes, castIn.map((c) => c.name)));
  if (!shots.length) throw new Error("Give the scenes, each with its shots.");
  if (shots.length > MAX_SHOTS) throw new Error(`That is ${shots.length} shots; an episode holds ${MAX_SHOTS}. Make the shots longer or the episode shorter.`);
  const kept: drama.SceneCast[] = series.map((c) => ({ name: c.name, role: "In the scene", look: c.look, owner: false, voiceId: c.voiceId ?? null, voiceName: c.voiceName ?? null, portrait: c.portrait ?? null, picture: null }));
  const sceneCast = await voices(o.orgId, castIn, [...kept, ...(plan.sceneCast ?? [])]);
  const title = clean(input.title, 120) || o.ep.title;
  db.updateDramaEpisode(o.id, o.orgId, {
    title, logline: clean(input.logline, 400), shots: JSON.stringify(shots),
    plan: JSON.stringify({ ...plan, approved: false, sceneCast }), status: "script", videoUrl: null, versions: "{}", error: null, progress: null,
    costCents: drama.estimateEpisode(shots),
  });
  return { title, scenes: new Set(shots.map((s) => s.scene)).size, shots: shots.length, cast: sceneCast.map((c) => c.name), members: sceneCast.map((c) => ({ ...c, gender: castIn.find((x) => x.name === c.name)?.gender || "" })) };
}

/** save_scene: one scene's shots, replacing that scene. Its pictures start over; the rest keep theirs. */
export async function saveScene(o: Own, sceneN: number, input: { title?: unknown; shots?: unknown }) {
  const plan = drama.scenePlanOf(o.ep);
  const names = (plan.sceneCast ?? []).map((c) => c.name);
  const all = drama.shotsOf(o.ep);
  if (!all.some((s) => (s.scene || 1) === sceneN)) throw new Error(`There is no scene ${sceneN}. Read the storyboard with get_storyboard.`);
  const title = clean(input.title, 80) || all.find((s) => (s.scene || 1) === sceneN)?.setting || `Scene ${sceneN}`;
  const fresh = readScenes([{ title, shots: input.shots }], names, sceneN);
  if (!fresh.length) throw new Error("Give the scene's shots.");
  const shots = renumber([...all.filter((s) => (s.scene || 1) < sceneN), ...fresh, ...all.filter((s) => (s.scene || 1) > sceneN)]);
  if (shots.length > MAX_SHOTS) throw new Error(`That makes ${shots.length} shots; an episode holds ${MAX_SHOTS}.`);
  db.updateDramaEpisode(o.id, o.orgId, { shots: JSON.stringify(shots), plan: JSON.stringify({ ...plan, approved: false }), status: "script", videoUrl: null, versions: "{}", error: null, costCents: drama.estimateEpisode(shots) });
  return { scene: sceneN, shots: fresh.length };
}

/* ---------------- pictures from ChatGPT ---------------- */
/** A file parameter from ChatGPT ({download_url, file_id, mime_type, file_name}) or a plain https link. */
export function fileLink(v: unknown): string | null {
  const raw = typeof v === "string" ? v : v && typeof v === "object" ? String((v as any).download_url || (v as any).url || "") : "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
const isImage = (b: Buffer) =>
  (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || (b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP");

/** The picture cut to the frame (cover, centered), as a PNG. */
export async function fitTo(buf: Buffer, w: number, h: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-pic-"));
  const src = path.join(dir, "in");
  const out = path.join(dir, "out.png");
  try {
    fs.writeFileSync(src, buf);
    await run(drama.ffmpegPath(), ["-y", "-loglevel", "error", "-i", src, "-vf", `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`, "-frames:v", "1", out], { timeout: 60_000 });
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

type Fetcher = (url: string) => Promise<{ buf: Buffer; contentType: string }>;
const fetchPicture: Fetcher = async (url) => download(url, PICTURE_BYTES, 60_000);

export async function picture(v: unknown, w: number, h: number, get: Fetcher = fetchPicture) {
  const link = fileLink(v);
  if (!link) throw new Error("Send the picture itself in the image field (the file you just made).");
  const d = await get(link).catch((e) => { throw new Error(`The picture could not be downloaded: ${e instanceof Error ? e.message : e}`); });
  if (!d.buf.length || !isImage(d.buf)) throw new Error("That file is not a PNG, JPEG or WebP picture.");
  return fitTo(d.buf, w, h);
}

/** save_shot_picture: the shot's picture. That scene needs approving again. */
export async function saveShotPicture(o: Own, n: number, image: unknown, get: Fetcher = fetchPicture) {
  const shots = drama.shotsOf(o.ep);
  const s = shots.find((x) => x.n === n);
  if (!s) throw new Error(`There is no shot ${n}. Read the storyboard with get_storyboard.`);
  const film = FILM[drama.scenePlanOf(o.ep).ratio ?? "9:16"];
  const png = await picture(image, film.w, film.h, get);
  const url = (await storagePut(`org-${o.orgId}/drama/scene${o.id}-shot${n}-${Date.now()}.png`, png, "image/png")).url;
  const fresh = db.getDramaEpisode(o.id, o.orgId)!;
  const now = drama.shotsOf(fresh).map((x) => (x.n === n ? { ...x, stillUrl: url, clipUrl: null, rawClipUrl: null, status: "todo" as const, error: null } : x));
  db.updateDramaEpisode(o.id, o.orgId, { shots: JSON.stringify(now), videoUrl: null, costCents: drama.estimateEpisode(now) });
  return { shot: n, scene: s.scene || 1 };
}

/** save_character_picture: a character's portrait, so they look the same in every shot of the video. */
export async function saveCharacterPicture(o: Own, name: unknown, image: unknown, get: Fetcher = fetchPicture) {
  const plan = drama.scenePlanOf(o.ep);
  const list = plan.sceneCast ?? [];
  const i = list.findIndex((c) => c.name.toLowerCase() === clean(name, 60).toLowerCase());
  if (i < 0) throw new Error(`No one in the cast is named "${clean(name, 60)}". The cast is: ${list.map((c) => c.name).join(", ") || "empty"}.`);
  const png = await picture(image, 864, 1152, get);
  const url = (await storagePut(`org-${o.orgId}/drama/scene${o.id}-cast${i + 1}-${Date.now()}.png`, png, "image/png")).url;
  drama.saveSceneCastMember(o.orgId, o.id, i, { portrait: url });
  return { name: list[i].name, url };
}

/* ---------------- what's left, and what ChatGPT or Claude is asked ---------------- */
export function missing(ep: Own["ep"]) {
  const shots = drama.shotsOf(ep);
  const cast = drama.scenePlanOf(ep).sceneCast ?? [];
  return { shots: shots.filter((s) => !s.stillUrl).map((s) => s.n), cast: cast.filter((c) => !c.portrait).map((c) => c.name), total: shots.length, castTotal: cast.length };
}

/** The storyboard as ChatGPT or Claude reads it (get_storyboard). */
export function storyboardFor(o: Own) {
  const plan = drama.scenePlanOf(o.ep);
  const shots = drama.shotsOf(o.ep);
  const ratio = plan.ratio ?? "9:16";
  const scenes = Array.from(new Set(shots.map((s) => s.scene || 1))).sort((a, b) => a - b).map((n) => ({
    scene: n,
    title: shots.find((s) => (s.scene || 1) === n)?.setting || `Scene ${n}`,
    shots: shots.filter((s) => (s.scene || 1) === n).map((s) => ({ shot: s.n, seconds: s.seconds, visual: s.action, cast: s.cast, who: s.line?.who ?? "", line: s.line?.text ?? "", sound: s.sound ?? "", camera: [s.framing, s.move].filter(Boolean).join(", "), hasPicture: !!s.stillUrl })),
  }));
  return {
    episode_id: o.id, title: o.ep.title, logline: o.ep.logline, orientation: ratio, picture_shape: FILM[ratio].word,
    cast: (plan.sceneCast ?? []).map((c) => ({ name: c.name, look: c.look, hasPicture: !!c.portrait })),
    scenes, missing: missing(o.ep),
  };
}

export type Ask = { kind: "write" | "pictures" | "revise" | "redo"; app: App; id: number; title: string; brief?: string; direction?: string; length?: number; orientation?: string; film?: drama.Ratio; series?: { name: string; characters: string; look: string; voice: string; pronunciation: string }; scene?: number; shot?: number; request?: string };

const RULES = [
  "Rules: no client names or details, no real people, no invented facts, statistics or prices, and no em dashes or en dashes.",
  "Up to 6 characters, each with a name and a look described the same way every time.",
  "3 to 7 seconds a shot. Lines are short and natural, 4 to 14 words, at most one line a shot, said by someone in that shot.",
  "A shot with a line shows the speaker from the chest up, facing the camera. Wide shots and backs of heads have no line.",
].join("\n");

const PICTURE_RULES = (shape: string) => [
  `Pictures: ${shape}, cinematic and true to the style and direction, with no words, captions, logos or watermarks in them.`,
  "First make one portrait of each character (head and shoulders, plain background) and send it with save_character_picture.",
  "Then make one picture for each shot, keeping every character exactly as in their portrait, and send each with save_shot_picture.",
  "Send each picture as you make it, in the image field.",
].join("\n");

/** The words the member's ChatGPT or Claude is given, opened with ?q= from Content Studio. */
export function promptFor(a: Ask) {
  const shape = FILM[a.film ?? "9:16"].word;
  const head = `This is for my LeadDash Content Studio, AI Video Studio, episode ${a.id}. Use the Content Studio connector.`;
  switch (a.kind) {
    case "write": {
      const s = a.series;
      const series = s ? [`Series: ${s.name}.`, s.characters && `Recurring characters: ${s.characters}.`, s.look && `Look: ${s.look}.`, s.voice && `Voice direction: ${s.voice}.`, s.pronunciation && `Pronunciation: ${s.pronunciation}.`].filter(Boolean).join("\n") : "";
      return [
        head,
        "Use what you already know about me, my practice, my brand and my voice.",
        `Write the storyboard for the episode "${a.title}", about ${a.length || 30} seconds, filmed ${a.orientation || "9:16"}: the cast, then the scenes, each with its shots (what we see, who speaks and the line, sound, and camera).`,
        `What happens: ${a.brief || ""}`,
        a.direction ? `Style and direction: ${a.direction}` : "",
        series,
        RULES,
        `Save it with save_storyboard (episode_id ${a.id}).`,
        a.app === "chatgpt" ? PICTURE_RULES(shape) : "Stop after saving it. The pictures are made in ChatGPT next.",
      ].filter(Boolean).join("\n\n");
    }
    case "pictures":
      return [head, `Read the storyboard with get_storyboard (episode_id ${a.id}). Make the pictures it is still missing: the ones listed under missing.`, PICTURE_RULES(shape)].join("\n\n");
    case "revise":
      return [
        head,
        `Read the storyboard with get_storyboard (episode_id ${a.id}). Change scene ${a.scene} only: ${a.request || ""}`,
        RULES,
        `Save the new scene with save_scene (episode_id ${a.id}, scene ${a.scene}). Keep the other scenes as they are.`,
        a.app === "chatgpt" ? `Then make a new picture for each shot of scene ${a.scene} and send each with save_shot_picture (${shape}, no words in the picture, characters exactly as in their portraits).` : "Stop after saving it. The new pictures are made in ChatGPT next.",
      ].join("\n\n");
    case "redo":
      return [head, `Read the storyboard with get_storyboard (episode_id ${a.id}). Make a new picture for shot ${a.shot} and send it with save_shot_picture (episode_id ${a.id}, shot ${a.shot}): ${shape}, no words in the picture, characters exactly as in their portraits.`].join("\n\n");
  }
}
export const openUrl = (app: App, text: string) => (app === "claude" ? `https://claude.ai/new?q=${encodeURIComponent(text)}` : `https://chatgpt.com/?q=${encodeURIComponent(text)}`);
