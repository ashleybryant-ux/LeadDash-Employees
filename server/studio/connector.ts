import crypto from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import { ENV } from "../_core/env";
import * as R from "./rules";
import * as S from "./store";
import * as A from "./account";
import * as SB from "./storyboard";
import * as AS from "./assets";
import * as V from "./video";
import * as PN from "./panel";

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
 * Studio. It cannot delete anything. The AI Video Studio tools (storyboard.ts)
 * let the member's ChatGPT or Claude write an episode's storyboard and let
 * ChatGPT send the pictures it makes (a file parameter: "openai/fileParams").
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
/** A picture file ChatGPT sends (its file parameter shape: all four properties declared, two required). */
const FILE_PARAM = { type: "object", description: "The picture file.", properties: { download_url: { type: "string" }, file_id: { type: "string" }, mime_type: { type: "string" }, file_name: { type: "string" } }, required: ["download_url", "file_id"] };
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
        ad: { type: "object", description: "Meta ad copy, when the member asked for it.", properties: { primary: { type: "string" }, headline: { type: "string" }, description: { type: "string" }, button: { type: "string" } } },
        caption: { type: "object", description: "A social media caption, when the member asked for it.", properties: { text: { type: "string" }, hashtags: { type: "string" } } },
      },
      required: ["title", "kind", "script"],
    },
    annotations: { title: "Save a script to Content Studio", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "get_voice_profile",
    title: "Get the member's voice profile",
    description: "The member's voice profile in Content Studio: how they sound on camera, who they talk to, words they use, words they avoid and how they end a video. Content Studio writes their scripts from it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ro("Get the member's voice profile"),
  },
  {
    name: "save_voice_profile",
    title: "Save the member's voice profile",
    description: "Save the member's voice profile to Content Studio, which then writes their scripts on its own Write tab in that voice. Write it from what you already know about the member, their practice and how they write, and show it to them first. Use it when the member asks to set up or update their voice in Content Studio. Never put a client's name or details in it. No em dashes.",
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(R.VOICE_FIELDS.map((f) => [f.key, { type: "string", description: f.hint }])),
      required: ["sound"],
    },
    annotations: { title: "Save the member's voice profile", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "save_image",
    title: "Save an image to Content Studio",
    description: "Save the image you made for one of the member's saved Content Studio scripts. Make the image with your own image tool in the member's brand look, then pass that file here. It is cut to the shape, kept with the script, and, when the member has it turned on, sent to their Social Planner as a draft with the caption. Never put a client's name, face or details in an image.",
    inputSchema: {
      type: "object",
      properties: {
        script_id: { type: "string", description: "The saved script's id, from list_scripts or save_script." },
        shape: { type: "string", enum: Object.keys(R.SHAPES), description: "1:1 square, 4:5 portrait, 9:16 story or 16:9 wide. The member's own choice is used when this is left out." },
        image: FILE_PARAM,
      },
      required: ["script_id", "image"],
    },
    annotations: { title: "Save an image to Content Studio", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { "openai/fileParams": ["image"] },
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
  {
    name: "list_video_episodes",
    title: "List AI Video Studio episodes",
    description: "List the member's AI Video Studio episodes with their ids, and what each still needs (storyboard, pictures).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ro("List AI Video Studio episodes"),
  },
  {
    name: "get_series",
    title: "Read the member's series",
    description: "Read the member's saved video series: its name, look, pronunciation and cast, with how each character looks and sounds and whether their picture is saved. Read it before writing an episode, and use that cast exactly as saved.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ro("Read the member's series"),
  },
  {
    name: "show_episode",
    title: "Show an episode in Content Studio",
    description: "Show the member the Content Studio panel for an AI Video Studio episode: the series, the storyboard, the pictures saved so far and the review button. Call it once after save_storyboard, and again when every picture is saved.",
    inputSchema: { type: "object", properties: { episode_id: { type: "integer" } }, required: ["episode_id"], additionalProperties: false },
    annotations: ro("Show an episode in Content Studio"),
    _meta: { ui: { resourceUri: PN.PANEL_URI }, "openai/outputTemplate": PN.PANEL_URI, "openai/widgetAccessible": true, "openai/toolInvocation/invoking": "Opening Content Studio", "openai/toolInvocation/invoked": "Content Studio" },
  },
  {
    name: "get_storyboard",
    title: "Read an episode's storyboard",
    description: "Read an AI Video Studio episode: its idea, shape, cast, scenes and shots, and which character and shot pictures are still missing. Read it before saving a scene or making pictures.",
    inputSchema: { type: "object", properties: { episode_id: { type: "integer", description: "The episode id the member gave you." } }, required: ["episode_id"], additionalProperties: false },
    annotations: ro("Read an episode's storyboard"),
  },
  {
    name: "save_storyboard",
    title: "Save an episode's storyboard",
    description: "Save the whole storyboard of an AI Video Studio episode: the cast, then the scenes, each with its shots. Leave episode_id out to start a new episode, which is what to do when the member asks you to make an episode and send it to Content Studio. With an episode_id it replaces that episode's storyboard and its shot pictures are made again. Use the member's own series and cast from this chat, or from get_series. A character already saved in the series keeps its saved look, voice and picture. Write it in the member's own brand and voice. Never use a client's name or details.",
    inputSchema: {
      type: "object",
      properties: {
        episode_id: { type: "integer", description: "Leave out to start a new episode." },
        title: { type: "string", description: "The episode title. Needed for a new episode." },
        logline: { type: "string", description: "One sentence." },
        orientation: { type: "string", enum: ["9:16", "16:9", "1:1", "4:5", "2.39:1"], description: "For a new episode. 9:16 (vertical) if the member did not say." },
        length_seconds: { type: "integer", enum: [30, 60, 90], description: "For a new episode. 30 if the member did not say." },
        series: { type: "string", description: "The series name, the first time an episode of it is sent." },
        look: { type: "string", description: "The series' visual style in a sentence, the first time." },
        pronunciation: { type: "string", description: "How to say any unusual names, the first time." },
        cast: { type: "array", maxItems: 6, items: { type: "object", properties: { name: { type: "string" }, look: { type: "string", description: "How they look, the same words every time: age, hair, skin, clothes." }, gender: { type: "string", enum: ["female", "male", "other"] } }, required: ["name", "look"] } },
        scenes: { type: "array", items: { type: "object", properties: { title: { type: "string", description: "Where and when, a few words." }, shots: { type: "array", items: { type: "object", properties: {
          seconds: { type: "integer", minimum: 3, maximum: 7 },
          visual: { type: "string", description: "What we see." },
          cast: { type: "array", items: { type: "string" }, description: "Who is in the shot, by cast name." },
          who: { type: "string", description: "Who speaks, by cast name. Leave out for no line." },
          line: { type: "string", description: "What they say, 4 to 14 words." },
          sound: { type: "string" },
          camera: { type: "string", description: "Framing, then movement, e.g. Close-up, slow push in." },
        }, required: ["seconds", "visual"] } } }, required: ["title", "shots"] } },
      },
      required: ["cast", "scenes"],
    },
    annotations: { title: "Save an episode's storyboard", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "save_scene",
    title: "Save one scene of an episode",
    description: "Replace one scene of an AI Video Studio episode with new shots, when the member asks to change that scene. The other scenes stay as they are. The new shots need new pictures.",
    inputSchema: {
      type: "object",
      properties: {
        episode_id: { type: "integer" },
        scene: { type: "integer", minimum: 1 },
        title: { type: "string" },
        shots: { type: "array", items: { type: "object", properties: { seconds: { type: "integer", minimum: 3, maximum: 7 }, visual: { type: "string" }, cast: { type: "array", items: { type: "string" } }, who: { type: "string" }, line: { type: "string" }, sound: { type: "string" }, camera: { type: "string" } }, required: ["seconds", "visual"] } },
      },
      required: ["episode_id", "scene", "shots"],
    },
    annotations: { title: "Save one scene of an episode", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "save_shot_picture",
    title: "Send a shot's picture",
    description: "Send the picture you made for one shot of an AI Video Studio episode. Put the picture file in image. Make it in the episode's shape, with no words in it, and keep every character exactly as in their portrait.",
    inputSchema: { type: "object", properties: { episode_id: { type: "integer" }, shot: { type: "integer", minimum: 1 }, image: FILE_PARAM }, required: ["episode_id", "shot", "image"] },
    annotations: { title: "Send a shot's picture", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { "openai/fileParams": ["image"] },
  },
  {
    name: "save_character_picture",
    title: "Send a character's portrait",
    description: "Send the portrait you made of one character in an AI Video Studio episode (head and shoulders, plain background), so they look the same in every shot of the video. Put the picture file in image.",
    inputSchema: { type: "object", properties: { episode_id: { type: "integer" }, name: { type: "string", description: "The character's cast name." }, image: FILE_PARAM }, required: ["episode_id", "name", "image"] },
    annotations: { title: "Send a character's portrait", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { "openai/fileParams": ["image"] },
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

export async function runTool(name: string, args: any, who: Who, deps: { picture?: (url: string) => Promise<{ buf: Buffer; contentType: string }>; store?: AS.Store; fetcher?: typeof fetch } = {}) {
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
    case "save_image": {
      if (who.app !== "chatgpt") return bad("Images are made in ChatGPT. Ask the member to open ChatGPT from Content Studio.");
      try {
        // routes.ts holds the storage and loads this file, so it is fetched when needed.
        const store = deps.store || (await import("./routes")).storage;
        const r = await AS.saveImage(loc, a.script_id, a.shape, a.image, who.app, { store, picture: deps.picture });
        let draft = "";
        if (AS.draftsOn(S.entry(loc))) {
          try { await AS.sendDraft(loc, r.script.id, { store, png: r.png, fetcher: deps.fetcher }); draft = " It is in their Social Planner as a draft, with the caption."; }
          catch (e: any) { console.error(`[content-studio] draft: ${String(e && e.message).slice(0, 200)}`); draft = " The Social Planner draft could not be saved; the member can send it from Content Studio."; }
        }
        return ok(`Saved the image with "${r.script.title}" in Content Studio.${draft} The member sees it on the script's Image tab: ${studioLink()}`, { script_id: r.script.id, shape: r.script.image?.shape, draft: !!draft && draft.includes("as a draft") });
      } catch (e: any) { return bad(e.message || "That image could not be saved."); }
    }
    case "get_voice_profile": {
      const v = S.entry(loc).voice || null;
      return v ? ok(R.voiceText(v), { voice: v }) : ok("No voice profile is saved in Content Studio yet.", { voice: null });
    }
    case "save_voice_profile": {
      const v = R.readVoice(a, who.app === "chatgpt" || who.app === "claude" ? who.app : "screen");
      if (!v) return bad("Nothing to save: say how the member sounds.");
      S.change(loc, (e) => { e.voice = v; });
      return ok(`Saved the voice profile to Content Studio. Scripts written on the Write tab (${studioLink()}) now use it.`, { voice: v, link: studioLink() });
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
    case "list_video_episodes": {
      const list = SB.episodeIds(loc).map((id) => SB.own(loc, id)).filter((o): o is SB.Own => !!o).sort((x, y) => y.id - x.id);
      if (!list.length) return ok("No AI Video Studio episodes yet. The member starts one in Content Studio, AI Video Studio.", { episodes: [] });
      const rows = list.map((o) => { const m = SB.missing(o.ep); return { episode_id: o.id, title: o.ep.title, shots: m.total, missingShotPictures: m.shots.length, missingCharacterPictures: m.cast.length }; });
      return ok(rows.map((r) => `- ${r.title} (episode_id ${r.episode_id}): ${r.shots ? `${r.shots} shots, ${r.missingShotPictures} shot pictures and ${r.missingCharacterPictures} character portraits still missing` : "no storyboard yet"}`).join("\n"), { episodes: rows });
    }
    case "get_storyboard": {
      const o = SB.own(loc, a.episode_id);
      if (!o) return bad("No AI Video Studio episode has that id. Use list_video_episodes to find it.");
      const x = (S.entry(loc).ai?.episodes || {})[String(o.id)] || {};
      const sb = SB.storyboardFor(o);
      const idea = { brief: x.brief || "", direction: x.direction || "", length_seconds: x.length || 30 };
      return ok(JSON.stringify({ ...sb, idea }, null, 1), { ...sb, idea });
    }
    case "get_series": {
      const v = V.seriesView(loc);
      const cast = v.cast.map((c) => ({ name: c.name, look: c.look, voice: c.voice, hasPicture: !!c.picture }));
      const data = { series: v.cast.length ? v.name : "", look: v.look, pronunciation: v.pronunciation, cast };
      if (!cast.length) return ok("No series is saved yet. The first storyboard you save with save_storyboard saves the series and its cast. Use the member's series, characters and pictures from this chat.", data);
      return ok([`Series: ${v.name}.`, v.look && `Look: ${v.look}.`, v.pronunciation && `Pronunciation: ${v.pronunciation}.`, "Cast (use these names and looks exactly):", ...cast.map((c) => `- ${c.name}: ${c.look}${c.voice ? `. Sounds: ${c.voice}` : ""}${c.hasPicture ? "" : " (picture still missing)"}`)].filter(Boolean).join("\n"), data);
    }
    case "show_episode": {
      const p = PN.panelFor(loc, a.episode_id, base());
      if (!p) return bad("No AI Video Studio episode has that id. Use list_video_episodes to find it.");
      return ok(PN.panelText(p), p);
    }
    case "save_storyboard": {
      const app: SB.App = who.app === "claude" ? "claude" : "chatgpt";
      let o = a.episode_id === undefined || a.episode_id === null || a.episode_id === "" ? null : SB.own(loc, a.episode_id);
      const fresh = !o && (a.episode_id === undefined || a.episode_id === null || a.episode_id === "");
      if (!o && !fresh) return bad("No AI Video Studio episode has that id. Leave episode_id out to start a new episode, or use list_video_episodes to find it.");
      if (o && o.ep.status === "making") return bad("This episode's video is being made right now. Try again when it is done.");
      if (fresh) {
        // Checked before the episode is made, so a storyboard that cannot be saved leaves nothing behind.
        const title = R.text(a.title, 120);
        if (!title) return bad("Give the episode a title.");
        const names = SB.readCast(a.cast).map((c) => c.name);
        if (!names.length) return bad("Give the cast: each character's name and how they look.");
        const count = SB.readScenes(a.scenes, names).length;
        if (!count) return bad("Give the scenes, each with its shots.");
        if (count > SB.MAX_SHOTS) return bad(`That is ${count} shots; an episode holds ${SB.MAX_SHOTS}. Make the shots longer or the episode shorter.`);
        const made = await V.newEpisode(loc, who.userName, {
          title, brief: R.text(a.logline, 4000) || title, direction: "",
          length: [30, 60, 90].includes(Number(a.length_seconds)) ? Number(a.length_seconds) : 30,
          orientation: V.isOrientation(a.orientation) ? a.orientation : "9:16",
        }, app);
        o = SB.own(loc, made.id);
        if (!o) return bad("That did not work. Try again in a minute.");
      }
      const own = o!;
      try {
        const r = await SB.saveStoryboard(own, a, V.seriesOf(S.entry(loc)).cast || []);
        const first = V.rememberCast(loc, r.members, app, { name: a.series, look: a.look, pronunciation: a.pronunciation });
        S.change(loc, (e) => { const t = e.ai?.episodes?.[String(own.id)]; if (t) { t.approved = []; t.revising = null; if (a.title) t.title = r.title; if (first) t.first = true; } });
        const need = r.members.filter((c) => !c.portrait).map((c) => c.name);
        const has = r.members.filter((c) => c.portrait).map((c) => c.name);
        const next = who.app === "chatgpt"
          ? [
              need.length ? `Send the picture of each of these characters with save_character_picture, using the one already in this chat if there is one: ${need.join(", ")}.` : "",
              has.length ? `${has.join(", ")} ${has.length === 1 ? "uses its" : "use their"} saved series picture, so send no new one.` : "",
              "Then make one picture per shot and send each with save_shot_picture, keeping every character exactly as in their picture.",
              `Call show_episode (episode_id ${own.id}) now so the member sees it, and again when every picture is saved.`,
            ].filter(Boolean).join(" ")
          : "The pictures are made in ChatGPT next; the member opens it from Content Studio.";
        const { members: _m, ...out } = r;
        return ok(`Saved "${r.title}" as episode ${own.id}${first ? `, and saved the series with its cast` : ""}: ${r.scenes} scenes, ${r.shots} shots, cast ${r.cast.join(", ")}. ${next}`, { ...out, episode_id: own.id, seriesSaved: first, picturesNeeded: need });
      } catch (e: any) { return bad(e.message); }
    }
    case "save_scene": {
      const o = SB.own(loc, a.episode_id);
      if (!o) return bad("No AI Video Studio episode has that id. Use list_video_episodes to find it.");
      if (o.ep.status === "making") return bad("This episode's video is being made right now. Try again when it is done.");
      const n = Number(a.scene);
      try {
        const r = await SB.saveScene(o, n, a);
        S.change(loc, (e) => { const t = e.ai?.episodes?.[String(o.id)]; if (t) { t.approved = (t.approved || []).filter((x: number) => x !== n); t.revising = null; } });
        return ok(`Saved scene ${n} with ${r.shots} shots. ${who.app === "chatgpt" ? `Now make a new picture for each shot of scene ${n} and send each with save_shot_picture.` : "Its new pictures are made in ChatGPT next."}`, { ...r, episode_id: o.id });
      } catch (e: any) { return bad(e.message); }
    }
    case "save_shot_picture": {
      const o = SB.own(loc, a.episode_id);
      if (!o) return bad("No AI Video Studio episode has that id. Use list_video_episodes to find it.");
      if (o.ep.status === "making") return bad("This episode's video is being made right now. Try again when it is done.");
      try {
        const r = await SB.saveShotPicture(o, Number(a.shot), a.image, deps.picture);
        S.change(loc, (e) => { const t = e.ai?.episodes?.[String(o.id)]; if (t) t.approved = (t.approved || []).filter((x: number) => x !== r.scene); });
        const left = SB.missing(SB.own(loc, o.id)!.ep);
        return ok(`Saved the picture for shot ${r.shot}. ${left.shots.length || left.cast.length ? `Still missing: ${[left.cast.length ? `portraits of ${left.cast.join(", ")}` : "", left.shots.length ? `pictures for shots ${left.shots.join(", ")}` : ""].filter(Boolean).join(" and ")}.` : "Every picture is in. The member reviews and approves the storyboard in Content Studio."}`, { ...r, missing: left });
      } catch (e: any) { return bad(e.message); }
    }
    case "save_character_picture": {
      const o = SB.own(loc, a.episode_id);
      if (!o) return bad("No AI Video Studio episode has that id. Use list_video_episodes to find it.");
      if (o.ep.status === "making") return bad("This episode's video is being made right now. Try again when it is done.");
      try {
        const { url, ...r } = await SB.saveCharacterPicture(o, a.name, a.image, deps.picture);
        V.setSeriesPortrait(loc, r.name, url);
        const left = SB.missing(SB.own(loc, o.id)!.ep);
        return ok(`Saved ${r.name}'s portrait.${left.cast.length ? ` Portraits still missing: ${left.cast.join(", ")}.` : ""}${left.shots.length ? ` Shot pictures still missing: ${left.shots.join(", ")}.` : ""}`, { ...r, missing: left });
      } catch (e: any) { return bad(e.message); }
    }
    default:
      return null;
  }
}

/** One MCP message in, one answer out (null for a notification). */
export async function handle(msg: any, who: Who, deps: Parameters<typeof runTool>[3] = {}) {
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
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: "leaddash-content-studio", title: "LeadDash Content Studio", version: "1.0.0" },
        instructions: "LeadDash Content Studio holds this member's marketing video scripts, videos and AI Video Studio episodes. Read get_writing_guide before writing a script, show the member what you wrote, and save it with save_script when they ask. When the member asks for content and has not said which, ask one question: a video or an image? For an image for a saved script, make it yourself and save it with save_image. When the member asks you to make an episode and send it to Content Studio, use the series, cast and character pictures already in this chat (or read get_series), write the storyboard in the member's own brand and voice, and save it with save_storyboard, leaving episode_id out for a new episode. In ChatGPT, then send each character picture it asks for with save_character_picture and one picture per shot with save_shot_picture, and call show_episode so the member sees it arrive. Never put a client's name or details in anything. This connection reaches Content Studio only.",
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(p.name || "");
      if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
      try { return reply(await runTool(name, p.arguments, who, deps)); } catch { return reply(bad("That did not work. Try again in a minute.")); }
    }
    case "resources/list": return reply({ resources: [{ uri: PN.PANEL_URI, name: "Content Studio episode", mimeType: PN.PANEL_MIME }] });
    case "resources/templates/list": return reply({ resourceTemplates: [] });
    case "resources/read": {
      if (String(p.uri || "") !== PN.PANEL_URI) return error(-32002, "Resource not found");
      const csp = [base()];
      return reply({ contents: [{ uri: PN.PANEL_URI, mimeType: PN.PANEL_MIME, text: PN.panelHtml(), _meta: { ui: { prefersBorder: true, csp: { resourceDomains: csp, connectDomains: [] } }, "openai/widgetPrefersBorder": true, "openai/widgetCSP": { resource_domains: csp, connect_domains: [] } } }] });
    }
    case "prompts/list": return reply({ prompts: [] });
    default: return error(-32601, `Method not found: ${msg.method}`);
  }
}

/* ---------------- still on Growth? ---------------- */
export type Check = { on: boolean };
/** Is the member still on Growth? null if the LeadDash platform did not answer. */
export async function askPlatform(c: S.Connection, lookup: typeof A.lookupMember = A.lookupMember): Promise<Check | null> {
  try {
    const m = await A.memberNow(c.locationId, c.userEmail, lookup);
    return { on: !!m && m.key === c.locationId };
  } catch {
    return null;
  }
}

/* ---------------- the routes ---------------- */
export function registerStudioConnector(app: Express, deps: { ask?: (c: S.Connection) => Promise<Check | null>; lookup?: typeof A.lookupMember; picture?: (url: string) => Promise<{ buf: Buffer; contentType: string }>; store?: AS.Store; fetcher?: typeof fetch } = {}) {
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
    const answers = (await Promise.all(list.map((m) => handle(m, who, { picture: deps.picture, store: deps.store, fetcher: deps.fetcher })))).filter(Boolean);
    if (!answers.length) return res.status(202).end();
    res.json(Array.isArray(body) ? answers : answers[0]);
  });
  app.get("/studio/mcp", (_req, res) => { open(res); res.setHeader("Allow", "POST"); res.status(405).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Send MCP messages with POST." } }); });
  app.delete("/studio/mcp", (_req, res) => { open(res); res.status(405).end(); });
}
