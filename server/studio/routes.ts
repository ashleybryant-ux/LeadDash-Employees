import express, { type Express, type Response } from "express";
import { ENV } from "../_core/env";
import { sendEmail } from "../_core/email";
import * as R from "./rules";
import * as S from "./store";
import { connectorUrl } from "./connector";
import * as A from "./account";
import * as V from "./video";
import * as P from "./platform";
import { rewritePiece, writeScript } from "./writer";
import * as AS from "./assets";
import { authenticateRequest } from "../_core/context";

/**
 * Content Studio (2026-12-20): the screen at /studio and its calls.
 *
 * For LeadDash Growth members, added to the LeadDash platform menu, and
 * running on this server only. The member signs in with their email and a
 * code (account.ts); every /studio/api call carries that session, and the
 * member's own Content Studio is the only one it reaches.
 *
 * Videos go to the S3 bucket in CONTENT_STUDIO_BUCKET, under
 * content-studio/<member>/<video>/. The browser uploads and plays through
 * short-lived signed links, so a video never passes through this server.
 * Every video is deleted 30 days after upload, with reminder emails 7 and 2
 * days before. Captions come from AssemblyAI (ASSEMBLYAI_API_KEY), from a
 * signed link to the video, with filler words kept so they can be cut; the
 * transcript is deleted at AssemblyAI once the words are back.
 */

export type Pass = { loc: string; user: { id: string; email?: string; name?: string }; admin?: boolean };

const AAI = "https://api.assemblyai.com/v2";
const PROMPTER: Record<string, string> = { mac: "prompter/LeadDash-Prompter-Mac-Apple-chip.zip", "mac-intel": "prompter/LeadDash-Prompter-Mac-Intel.zip", windows: "prompter/LeadDash-Prompter-Windows.zip" };

class Fail extends Error {
  constructor(public status: number, message: string, public code = "") { super(message); }
}

/* ---------------- storage ---------------- */
type S3Kit = { sdk: any; presign: any; client: any; bucket: string };
let kit: S3Kit | null = null;
async function s3(): Promise<S3Kit | null> {
  const bucket = ENV.studioBucket;
  if (!bucket) return null;
  if (kit && kit.bucket === bucket) return kit;
  const sdk: any = await import("@aws-sdk/client-s3");
  const presign: any = await import("@aws-sdk/s3-request-presigner");
  kit = { sdk, presign, client: new sdk.S3Client({ region: ENV.studioRegion }), bucket };
  return kit;
}
export const storage = {
  ready: () => !!ENV.studioBucket,
  async putUrl(key: string, type: string) { const s = (await s3())!; return s.presign.getSignedUrl(s.client, new s.sdk.PutObjectCommand({ Bucket: s.bucket, Key: key, ContentType: type }), { expiresIn: 3600 }); },
  async getUrl(key: string, filename = "", secs = 3600) {
    const s = (await s3())!;
    const extra = filename ? { ResponseContentDisposition: `attachment; filename="${String(filename).replace(/[^A-Za-z0-9 ._-]/g, "")}"` } : {};
    return s.presign.getSignedUrl(s.client, new s.sdk.GetObjectCommand({ Bucket: s.bucket, Key: key, ...extra }), { expiresIn: secs });
  },
  async put(key: string, data: Buffer, type: string) { const s = (await s3())!; await s.client.send(new s.sdk.PutObjectCommand({ Bucket: s.bucket, Key: key, Body: data, ContentType: type })); },
  async sizeOf(key: string) { const s = (await s3())!; try { const h = await s.client.send(new s.sdk.HeadObjectCommand({ Bucket: s.bucket, Key: key })); return Number(h.ContentLength) || 0; } catch { return -1; } },
  async remove(key?: string) { const s = await s3(); if (!s || !key) return; try { await s.client.send(new s.sdk.DeleteObjectCommand({ Bucket: s.bucket, Key: key })); } catch (e: any) { console.error(`[content-studio] delete ${key}: ${e.message}`); } },
};
const aai = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${AAI}${path}`, { method, headers: { authorization: ENV.assemblyAiKey, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`AssemblyAI answered ${r.status}`);
  return method === "DELETE" ? null : ((await r.json()) as any);
};

/* ---------------- the screen's view ---------------- */
export function view(v: S.Video) {
  return {
    id: v.id, name: v.name, size: v.size || 0, type: v.type, status: v.status, durationSec: v.durationSec || 0, width: v.width || 0, height: v.height || 0,
    uploadedAt: v.uploadedAt || null, by: v.byName || "", deletesAt: v.uploadedAt ? R.deletesAt(v.uploadedAt) : null, daysLeft: v.uploadedAt ? R.daysLeft(v.uploadedAt) : R.KEEP_DAYS,
    edited: v.edited && v.edited.status === "ready" ? { size: v.edited.size || 0, type: v.edited.type, at: v.edited.at } : null,
    edit: v.edit || null, hasWords: Array.isArray(v.words) && v.words.length > 0, transcript: v.transcript ? v.transcript.status : "",
  };
}
export const used = (e: S.Entry) => e.videos.reduce((n, v) => n + (v.status === "ready" ? Number(v.size) || 0 : 0) + (v.edited && v.edited.status === "ready" ? Number(v.edited.size) || 0 : 0), 0);
const findVideo = (e: S.Entry, id: unknown) => e.videos.find((v) => v.id === String(id || "")) || null;
const needStorage = () => { if (!storage.ready()) throw new Fail(503, "Video storage is not set up yet. LeadDash has been told.", "NO_STORAGE"); };

/* ---------------- the calls ---------------- */
const whoOf = (p: Pass): V.Who => ({ loc: String(p.loc), name: R.text(p.user.name || "", 120), email: R.text(p.user.email || "", 200), staff: String(p.loc).startsWith("ld-staff-") });
export type CallDeps = { write?: typeof writeScript; rewrite?: typeof rewritePiece; store?: AS.Store; fetcher?: typeof fetch };
const today = () => new Date().toISOString().slice(0, 10);
export async function call(p: Pass, name: string, body: any, deps: CallDeps = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const loc = String(p.loc);
  const me = String(p.user.id);
  const who = R.text(p.user.name || p.user.email || "", 120);
  switch (name) {
    case "screen": {
      const e = S.entry(loc);
      return {
        admin: !!p.admin,
        kinds: R.KINDS.map((k) => ({ key: k.key, label: k.label, sub: k.sub, length: k.length })),
        tones: R.TONES.map((t) => ({ key: t.key, label: t.label, words: t.words })),
        settings: { emailReminders: e.settings.emailReminders !== false, captionsReady: !!ENV.assemblyAiKey },
        connectorUrl: connectorUrl(),
        voice: e.voice || null,
        voiceFields: R.VOICE_FIELDS.map((f) => ({ key: f.key, label: f.label })),
        writesLeft: Math.max(0, R.WRITES_A_DAY - (e.writes && e.writes.day === today() ? e.writes.n : 0)),
        connections: S.forPractice(loc).filter((c) => p.admin || c.userId === me).map((c) => S.view(c, me)),
        scripts: await Promise.all(e.scripts.slice().sort((x, y) => String(y.savedAt).localeCompare(String(x.savedAt))).map(async (s) => {
          const { image, planner, imageWant: _w, ...rest } = s;
          const st = deps.store || storage;
          return { ...rest, image: image && st.ready() ? { shape: image.shape, at: image.at, from: image.from, url: await st.getUrl(image.key).catch(() => ""), download: await st.getUrl(image.key, `${s.title}.png`).catch(() => "") } : null, planner: planner ? { at: planner.at } : null };
        })),
        planner: AS.plannerView(loc),
        shapes: Object.entries(R.SHAPES).map(([key, v]) => ({ key, label: v.label })),
        videos: e.videos.filter((v) => v.status === "ready").sort((x, y) => String(y.uploadedAt).localeCompare(String(x.uploadedAt))).map(view),
        storage: { ready: storage.ready(), used: used(e), cap: R.STORAGE_CAP_BYTES, keepDays: R.KEEP_DAYS },
      };
    }
    case "settings": {
      if (!p.admin) throw new Fail(403, "Only a practice administrator can change these settings.");
      S.change(loc, (e) => {
        if (typeof b.emailReminders === "boolean") e.settings.emailReminders = b.emailReminders;
      });
      return { saved: true };
    }
    /* Written here, on the Write tab, in the member's voice (2026-12-21). Nothing is saved until they select Save script. */
    case "write": {
      const topic = R.text(b.topic, 1200);
      if (topic.length < 8) throw new Fail(400, "Say what the video is about first.");
      const e = S.entry(loc);
      const used = e.writes && e.writes.day === today() ? e.writes.n : 0;
      if (used >= R.WRITES_A_DAY) throw new Fail(429, `That is ${R.WRITES_A_DAY} scripts today. Write more tomorrow, or select Paste script.`, "WRITES");
      const want = R.readWant(b.want);
      const ask = { kind: R.kindOf(b.kind) ? String(b.kind) : "ad", tone: String(b.tone || "warm"), topic, audience: R.text(b.audience, 300), change: R.CHANGES[String(b.change || "")] ? String(b.change) : "", previous: b.change ? String(b.previous || "").slice(0, 6000) : "", want };
      let out;
      try {
        out = await (deps.write || writeScript)(ask, e.voice || null);
      } catch (err: any) {
        console.error(`[content-studio] write: ${String(err && err.message).slice(0, 200)}`);
        throw new Fail(503, "The script could not be written right now. Try again in a minute.", "WRITER");
      }
      S.change(loc, (x) => { x.writes = { day: today(), n: (x.writes && x.writes.day === today() ? x.writes.n : 0) + 1 }; });
      const dashes = (s: unknown) => String(s === undefined || s === null ? "" : s).replace(/\s*[\u2013\u2014]\s*/g, ", ");
      const written = R.readScript({ title: dashes(out && out.title), kind: ask.kind, topic, hooks: Array.isArray(out && out.hooks) ? out.hooks!.map(dashes) : [], script: dashes(out && out.script), outline: Array.isArray(out && out.outline) ? out.outline!.map((o: any) => ({ title: dashes(o && o.title), detail: dashes(o && o.detail) })) : [],
        ad: want.includes("ad") && out && out.ad ? Object.fromEntries(Object.entries(out.ad).map(([k, v]) => [k, dashes(v)])) : null,
        caption: want.includes("caption") && out && out.caption ? { text: dashes(out.caption.text), hashtags: dashes(out.caption.hashtags) } : null });
      if (!written.script && !written.hooks.length && !written.ad && !written.caption) throw new Fail(503, "The script came back empty. Try again.", "WRITER");
      return { written: { ...written, hooks: written.hooks.slice(0, 5) }, voice: !!e.voice, writesLeft: Math.max(0, R.WRITES_A_DAY - used - 1) };
    }
    /* One piece written again, one of the fixed ways (2026-12-21). It comes back to the screen; nothing is saved until Save. */
    case "rewrite": {
      const piece = String(b.piece || "");
      const how = String(b.how || "");
      if (!R.PIECES[piece] || !R.REDOS[how]) throw new Fail(400, "Choose what to redo and how.");
      const current = String(b.current || "").slice(0, 20000).trim();
      const topic = R.text(b.topic, 1200) || current.slice(0, 300);
      if (!current) throw new Fail(400, "There is nothing to redo yet.");
      const e = S.entry(loc);
      const used = e.writes && e.writes.day === today() ? e.writes.n : 0;
      if (used >= R.WRITES_A_DAY) throw new Fail(429, `That is ${R.WRITES_A_DAY} today. Redo more tomorrow, or select Edit.`, "WRITES");
      let out = "";
      try { out = await (deps.rewrite || rewritePiece)({ piece, how, current, topic, audience: R.text(b.audience, 300), tone: String(b.tone || "warm") }, e.voice || null); }
      catch (err: any) { console.error(`[content-studio] rewrite: ${String(err && err.message).slice(0, 200)}`); throw new Fail(503, "That could not be written right now. Try again in a minute.", "WRITER"); }
      S.change(loc, (x) => { x.writes = { day: today(), n: (x.writes && x.writes.day === today() ? x.writes.n : 0) + 1 }; });
      const textOut = piece === "script" ? R.dash(String(out)).replace(/\s*\u2013\s*/g, ", ").slice(0, 20000).trim() : R.dash(R.text(String(out).replace(/\u2013/g, ", "), 2200));
      if (!textOut) throw new Fail(503, "That came back empty. Try again.", "WRITER");
      return { text: textOut, writesLeft: Math.max(0, R.WRITES_A_DAY - used - 1) };
    }
    /* A script's image is made in the member's ChatGPT: this saves the shape they picked and gives the words ChatGPT opens with. */
    case "imageAsk": {
      const s = S.change(loc, (e) => { const x = e.scripts.find((q) => q.id === String(b.id || "")); if (x) x.imageWant = R.shapeOf(b.shape); return x || null; });
      if (!s) throw new Fail(404, "Save the script first.");
      const words = AS.imageAsk(s, R.shapeOf(b.shape));
      return { ask: words, url: `https://chatgpt.com/?q=${encodeURIComponent(words)}` };
    }
    case "plannerConnect": {
      try { return await AS.connect(loc, String(p.user.email || ""), String(b.locationId || ""), deps.fetcher); }
      catch (e: any) { throw new Fail(e.status || 502, e.message, e.code || ""); }
    }
    case "plannerDisconnect": {
      S.change(loc, (e) => { e.ai = { ...(e.ai || {}), platform: null }; });
      return { planner: AS.plannerView(loc) };
    }
    case "plannerMode": {
      S.change(loc, (e) => { e.settings.plannerDraft = b.draft !== false; });
      return { planner: AS.plannerView(loc) };
    }
    case "plannerDraft": {
      try { return { draft: await AS.sendDraft(loc, String(b.id || ""), { store: deps.store || storage, fetcher: deps.fetcher }) }; }
      catch (e: any) { throw new Fail(e.status || 502, e.message, e.code || ""); }
    }
    case "voiceSave": {
      const v = R.readVoice(b, "screen");
      if (!v) throw new Fail(400, "Fill in at least one line.");
      S.change(loc, (e) => { e.voice = v; });
      return { voice: v };
    }
    case "disconnect": {
      const c = S.find(String(b.id || ""));
      if (!c || c.locationId !== loc || (c.userId !== me && !p.admin)) throw new Fail(404, "That connection is gone.");
      S.remove(c.id);
      return { app: S.appLabel(c.app) };
    }
    case "scriptSave": {
      const s: R.Script = { ...R.readScript(b), id: S.uid("scr"), savedAt: new Date().toISOString(), savedBy: who, source: "screen" };
      S.change(loc, (e) => { e.scripts = [s, ...e.scripts].slice(0, 500); });
      return { script: s };
    }
    case "scriptUpdate": {
      const out = S.change(loc, (e) => {
        const i = e.scripts.findIndex((s) => s.id === String(b.id || ""));
        if (i === -1) return null;
        e.scripts[i] = { ...e.scripts[i], ...R.readScript(b), savedAt: new Date().toISOString(), savedBy: who };
        return e.scripts[i];
      });
      if (!out) throw new Fail(404, "That script is gone.");
      // A draft already in the Social Planner follows the change, so a redo never leaves the old caption there.
      if (out.planner) void AS.sendDraft(loc, out.id, { store: deps.store || storage, fetcher: deps.fetcher }).catch((e) => console.error(`[content-studio] draft update: ${String(e && e.message).slice(0, 200)}`));
      return { script: out };
    }
    case "scriptDelete": {
      const gone = S.change(loc, (e) => { const s = e.scripts.find((x) => x.id === String(b.id || "")); e.scripts = e.scripts.filter((x) => x.id !== String(b.id || "")); return s || null; });
      if (gone && gone.image) void (deps.store || storage).remove(gone.image.key);
      return { deleted: true };
    }
    case "videoStart": {
      needStorage();
      const size = Number(b.size) || 0;
      if (!R.typeOk(b.type)) throw new Fail(400, "Upload an MP4, MOV or WebM video.");
      if (size <= 0 || size > R.MAX_UPLOAD_BYTES) throw new Fail(400, "A video can be up to 4 GB.");
      if (used(S.entry(loc)) + size > R.STORAGE_CAP_BYTES) throw new Fail(409, "This would go over the 25 GB of storage. Delete a video you no longer need first.");
      const id = S.uid("vid");
      const key = `content-studio/${loc}/${id}/original.${R.VIDEO_TYPES[b.type]}`;
      const v: S.Video = { id, name: R.text(b.name, 140) || "Video", type: b.type, size, key, status: "uploading", startedAt: new Date().toISOString(), byName: who, byEmail: R.text(p.user.email, 200) };
      S.change(loc, (x) => { x.videos = [...x.videos, v]; });
      return { videoId: id, uploadUrl: await storage.putUrl(key, b.type) };
    }
    case "videoReady": {
      needStorage();
      const v = findVideo(S.entry(loc), b.id);
      if (!v) throw new Fail(404, "That video is gone.");
      const real = await storage.sizeOf(v.key);
      if (real <= 0) throw new Fail(409, "The upload did not finish. Try it again.");
      const out = S.change(loc, (x) => {
        const t = findVideo(x, v.id);
        if (!t) return null;
        Object.assign(t, { status: "ready", size: real, uploadedAt: new Date().toISOString(), durationSec: Math.max(0, Number(b.durationSec) || 0), width: Number(b.width) || 0, height: Number(b.height) || 0, remindersSent: [] });
        return t;
      });
      if (!out) throw new Fail(404, "That video is gone.");
      return { video: view(out) };
    }
    case "videoUrl": {
      needStorage();
      const v = findVideo(S.entry(loc), b.id);
      if (!v || v.status !== "ready") throw new Fail(404, "That video is gone.");
      const edited = b.which === "edited" && v.edited && v.edited.status === "ready";
      const key = edited ? v.edited!.key : v.key;
      const ext = key.split(".").pop();
      const download = b.download ? `${v.name.replace(/[^A-Za-z0-9 ._-]/g, "") || "video"}${edited ? " edited" : ""}.${ext}` : "";
      return { url: await storage.getUrl(key, download, 6 * 3600) };
    }
    case "videoDelete": {
      const v = findVideo(S.entry(loc), b.id);
      if (!v) return { deleted: true };
      await storage.remove(v.key);
      if (v.edited) await storage.remove(v.edited.key);
      S.change(loc, (x) => { x.videos = x.videos.filter((t) => t.id !== v.id); });
      return { deleted: true };
    }
    case "videoEdit": {
      const out = S.change(loc, (x) => {
        const t = findVideo(x, b.id);
        if (!t) return null;
        t.edit = {
          trimStart: Math.max(0, Number(b.trimStart) || 0), trimEnd: Math.max(0, Number(b.trimEnd) || 0),
          removeFillers: b.removeFillers !== false, removePauses: b.removePauses !== false,
          captions: ["bold", "clean", "boxed", "off"].includes(b.captions) ? b.captions : "bold",
          logo: ["top-left", "top-right", "off"].includes(b.logo) ? b.logo : "off",
          size: ["wide", "tall", "square"].includes(b.size) ? b.size : "wide",
        };
        if (Array.isArray(b.words)) t.words = R.cleanup(b.words).words.slice(0, 20000);
        return t;
      });
      if (!out) throw new Fail(404, "That video is gone.");
      return { edit: out.edit, words: out.words || [] };
    }
    case "transcribe": {
      needStorage();
      if (!ENV.assemblyAiKey) throw new Fail(503, "Captions are not set up yet. LeadDash has been told.", "NO_TRANSCRIBE");
      const v = findVideo(S.entry(loc), b.id);
      if (!v || v.status !== "ready") throw new Fail(404, "That video is gone.");
      if (v.transcript && v.transcript.status === "working" && Date.now() - Date.parse(v.transcript.at) < 3 * 3600 * 1000) return { status: "working" };
      let jobId = "";
      try {
        const d = await aai("POST", "/transcript", {
          audio_url: await storage.getUrl(v.key, "", 6 * 3600),
          speech_models: process.env.ASSEMBLYAI_MODEL ? [process.env.ASSEMBLYAI_MODEL] : ["universal-2", "universal-3-5-pro"],
          punctuate: true, format_text: true, disfluencies: true,
        });
        jobId = String((d && d.id) || "");
      } catch (e: any) {
        console.error(`[content-studio] transcript start: ${e.message}`);
      }
      if (!jobId) throw new Fail(502, "The transcript did not start. Try again in a minute.");
      S.change(loc, (x) => { const t = findVideo(x, v.id); if (t) t.transcript = { id: jobId, status: "working", at: new Date().toISOString() }; });
      return { status: "working" };
    }
    case "words": {
      let v = findVideo(S.entry(loc), b.id);
      if (!v) throw new Fail(404, "That video is gone.");
      const tr = v.transcript || null;
      const mark = (status: "ready" | "error", words?: R.Word[]) =>
        S.change(loc, (x) => { const t = findVideo(x, v!.id); if (t) { if (words) t.words = words; t.transcript = { status, at: new Date().toISOString() }; } return t; }) || v;
      if (tr && tr.status === "working" && Date.now() - Date.parse(tr.at) > 3 * 3600 * 1000) {
        v = mark("error");
      } else if (tr && tr.status === "working" && tr.id && ENV.assemblyAiKey) {
        try {
          const d = await aai("GET", `/transcript/${encodeURIComponent(tr.id)}`);
          if (d && d.status === "completed") {
            const got = (Array.isArray(d.words) ? d.words : []).map((w: any) => ({ word: w.text, start: (Number(w.start) || 0) / 1000, end: (Number(w.end) || 0) / 1000 }));
            v = mark("ready", R.cleanup(got).words.slice(0, 20000));
            aai("DELETE", `/transcript/${encodeURIComponent(tr.id)}`).catch((er) => console.error(`[content-studio] transcript not deleted at AssemblyAI: ${er.message}`));
          } else if (d && d.status === "error") {
            console.error(`[content-studio] transcript failed: ${d.error || "no reason given"}`);
            v = mark("error");
          }
        } catch (e: any) {
          console.error(`[content-studio] transcript check: ${e.message}`);
        }
      }
      const c = R.cleanup(v!.words || []);
      return { status: v!.transcript ? v!.transcript.status : c.words.length ? "ready" : "", words: c.words, fillers: c.fillers, pauses: c.pauses };
    }
    case "editedStart": {
      needStorage();
      const type = String(b.type || "").split(";")[0];
      if (!["video/webm", "video/mp4"].includes(type)) throw new Fail(400, "That edited video type cannot be kept.");
      const e = S.entry(loc);
      const v = findVideo(e, b.id);
      if (!v) throw new Fail(404, "That video is gone.");
      const old = v.edited && v.edited.status === "ready" ? Number(v.edited.size) || 0 : 0;
      if (used(e) - old + (Number(b.size) || 0) > R.STORAGE_CAP_BYTES) throw new Fail(409, "This would go over the 25 GB of storage. Delete a video you no longer need first.");
      const key = `content-studio/${loc}/${v.id}/edited-${Date.now().toString(36)}.${type === "video/mp4" ? "mp4" : "webm"}`;
      S.change(loc, (x) => { const t = findVideo(x, v.id); if (t) t.pendingEdited = { key, type }; });
      return { uploadUrl: await storage.putUrl(key, type) };
    }
    case "editedReady": {
      needStorage();
      const v = findVideo(S.entry(loc), b.id);
      if (!v || !v.pendingEdited) throw new Fail(404, "That video is gone.");
      const real = await storage.sizeOf(v.pendingEdited.key);
      if (real <= 0) throw new Fail(409, "The edited video did not finish uploading. Try again.");
      const old = v.edited && v.edited.key;
      const pending = v.pendingEdited;
      S.change(loc, (x) => { const t = findVideo(x, v.id); if (!t) return; t.edited = { key: pending.key, type: pending.type, size: real, status: "ready", at: new Date().toISOString() }; t.pendingEdited = null; });
      if (old && old !== pending.key) await storage.remove(old);
      return { saved: true };
    }
    case "prompter": {
      needStorage();
      const key = PROMPTER[String(b.os || "")];
      if (!key) throw new Fail(404, "Not found.");
      if ((await storage.sizeOf(key)) <= 0) throw new Fail(404, "The teleprompter download is not up yet. LeadDash has been told.");
      return { url: await storage.getUrl(key, key.split("/").pop(), 3600) };
    }
    case "aiPlatformLink":
      return { linked: await V.linkPlatform(whoOf(p), String(b.locationId || "")) };
    case "aiPlatformUnlink":
      V.unlinkPlatform(whoOf(p));
      return { linked: null };
    case "aiPlatformAuthorize":
      return { url: V.authorizeLink(whoOf(p)) };
    default:
      // AI Video Studio (video.ts).
      if (name.startsWith("ai")) return V.call(whoOf(p), name, b, { ready: storage.ready, put: storage.put, used, cap: R.STORAGE_CAP_BYTES });
      throw new Fail(404, "Content Studio does not know that request.");
  }
}

/* ---------------- the sweep: delete at 30 days, remind at 7 and 2 ---------------- */
export async function sweep(now = Date.now(), mail: (to: string, subject: string, text: string) => Promise<unknown> = sendEmail) {
  for (const loc of S.everyPractice()) {
    const e = S.entry(loc);
    for (const v of e.videos) {
      if (v.status === "uploading" && Date.parse(v.startedAt || "") < now - 24 * 3600 * 1000) {
        await storage.remove(v.key);
        S.change(loc, (x) => { x.videos = x.videos.filter((t) => t.id !== v.id); });
        continue;
      }
      if (v.status !== "ready" || !v.uploadedAt) continue;
      if (R.expired(v.uploadedAt, now)) {
        await storage.remove(v.key);
        if (v.edited) await storage.remove(v.edited.key);
        S.change(loc, (x) => { x.videos = x.videos.filter((t) => t.id !== v.id); });
        continue;
      }
      const due = R.reminderDue(v, now);
      if (due === null) continue;
      S.change(loc, (x) => { const t = findVideo(x, v.id); if (t) t.remindersSent = [...(t.remindersSent || []), due]; });
      if (e.settings.emailReminders !== false && v.byEmail) {
        const when = new Date(R.deletesAt(v.uploadedAt) || now).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
        await mail(v.byEmail, `Your video "${v.name}" is deleted in ${due} days`, `Your Content Studio video "${v.name}" will be deleted on ${when}.\n\nDownload it before then. Your script stays saved.\n\nLeadDash`)
          .catch((er: any) => console.error(`[content-studio] reminder not sent: ${er.message}`));
      }
    }
  }
}

/** The screen's routes. Each one is a call for the signed-in member, whose own Content Studio is the only one it reaches. */
export function registerStudio(app: Express, deps: { lookup?: typeof A.lookupMember; mail?: typeof sendEmail; write?: typeof writeScript } & CallDeps = {}) {
  const door = A.requireMember(deps.lookup);
  const passOf = (req: A.StudioRequest): Pass => ({ loc: req.member!.key, user: { id: req.member!.key, email: req.member!.email, name: req.member!.name }, admin: true });
  const answer = async (req: A.StudioRequest, res: Response, name: string, body: unknown) => {
    try {
      res.json({ success: true, ...((await call(passOf(req), name, body, { write: deps.write, rewrite: deps.rewrite, store: deps.store, fetcher: deps.fetcher })) as object) });
    } catch (err) {
      if (err instanceof Fail || err instanceof V.Fail) return res.status(err.status).json({ success: false, error: err.message, code: err.code || undefined });
      console.error("[content-studio] call failed:", err instanceof Error ? err.message : err);
      res.status(500).json({ success: false, error: "Content Studio could not do that. Try again." });
    }
  };
  const route = (method: "get" | "post" | "put" | "delete", path: string, name: string, bodyOf: (req: A.StudioRequest) => unknown, limit = "100kb") =>
    (app as any)[method](`/studio/api${path}`, express.json({ limit }), door, (req: A.StudioRequest, res: Response) => answer(req, res, name, bodyOf(req)));
  const id = (req: A.StudioRequest) => ({ id: req.params.id });
  const withId = (req: A.StudioRequest) => ({ ...(req.body || {}), id: req.params.id });

  /* signing in */
  app.post("/studio/api/sign-in/code", express.json({ limit: "4kb" }), async (req, res) => {
    const email = String((req.body && req.body.email) || "").trim().toLowerCase();
    if (A.tooMany(`ip:${req.ip || ""}`, 30) || A.tooMany(`email:${email}`, 5)) return res.status(429).json({ success: false, error: "Too many tries. Try again in 15 minutes." });
    try {
      await A.sendCode(email, { lookup: deps.lookup, mail: deps.mail });
    } catch (e: any) {
      console.error(`[content-studio] sign-in lookup: ${e.message}`);
      return res.status(503).json({ success: false, error: "Sign-in is not available right now. Try again in a few minutes." });
    }
    res.json({ success: true });
  });
  app.post("/studio/api/sign-in/verify", express.json({ limit: "4kb" }), (req, res) => {
    const b = req.body || {};
    if (A.tooMany(`verify:${req.ip || ""}`, 30)) return res.status(429).json({ success: false, error: "Too many tries. Try again in 15 minutes." });
    const session = A.verifyCode(String(b.email || ""), String(b.code || ""));
    if (!session) return res.status(400).json({ success: false, error: "That code did not work. Check it, or send a new one." });
    res.json({ success: true, session });
  });
  /* A person already signed in to the Employees app opens Content Studio with no second sign-in (2026-12-21).
   * The Employees session cookie is read here and nowhere else in Content Studio; the answer is this person's own pass. */
  app.post("/studio/api/sign-in/employees", express.json({ limit: "1kb" }), async (req, res) => {
    try {
      const { user } = await authenticateRequest(req as any);
      const m = user ? await A.employeeMember(user.id) : null;
      if (!m) return res.status(401).json({ success: false, error: "Sign in to Content Studio.", code: "SIGN_IN" });
      res.json({ success: true, session: A.sessionFor(m) });
    } catch (e: any) {
      console.error(`[content-studio] employees sign-in: ${String(e && e.message).slice(0, 200)}`);
      res.status(503).json({ success: false, error: "Sign-in is not available right now. Try again in a few minutes." });
    }
  });
  app.get("/studio/api/me", door, (req: A.StudioRequest, res) => res.json({ success: true, name: req.member!.name, email: req.member!.email, employees: A.isEmployeeKey(req.member!.key) }));

  route("get", "", "screen", () => ({}));
  route("put", "/settings", "settings", (req) => req.body, "20kb");
  route("delete", "/connections/:id", "disconnect", id);
  route("post", "/write", "write", (req) => req.body, "40kb");
  route("put", "/voice", "voiceSave", (req) => req.body, "20kb");
  route("post", "/rewrite", "rewrite", (req) => req.body, "60kb");
  route("post", "/scripts/:id/image-ask", "imageAsk", withId, "4kb");
  route("post", "/scripts/:id/draft", "plannerDraft", withId, "4kb");
  route("post", "/planner/connect", "plannerConnect", (req) => req.body, "4kb");
  route("post", "/planner/disconnect", "plannerDisconnect", (req) => req.body, "4kb");
  route("put", "/planner/mode", "plannerMode", (req) => req.body, "4kb");
  route("post", "/scripts", "scriptSave", (req) => req.body);
  route("put", "/scripts/:id", "scriptUpdate", withId);
  route("delete", "/scripts/:id", "scriptDelete", id);
  route("post", "/videos/start", "videoStart", (req) => req.body, "10kb");
  route("post", "/videos/:id/ready", "videoReady", withId, "10kb");
  route("get", "/videos/:id/url", "videoUrl", (req) => ({ id: req.params.id, which: req.query.which === "edited" ? "edited" : "", download: req.query.download === "1" }));
  route("delete", "/videos/:id", "videoDelete", id);
  route("put", "/videos/:id/edit", "videoEdit", withId, "2mb");
  route("post", "/videos/:id/transcribe", "transcribe", id);
  route("get", "/videos/:id/words", "words", id);
  route("post", "/videos/:id/edited/start", "editedStart", withId, "10kb");
  route("post", "/videos/:id/edited/ready", "editedReady", id);
  route("get", "/prompter/:os", "prompter", (req) => ({ os: req.params.os }));

  /* AI Video Studio */
  route("get", "/ai", "aiScreen", () => ({}));
  route("put", "/ai/series", "aiSeries", (req) => req.body, "20kb");
  route("post", "/ai/drafts", "aiDraft", (req) => req.body, "20kb");
  route("delete", "/ai/drafts/:id", "aiDraftDismiss", id);
  route("get", "/ai/episodes/:id", "aiEpisode", id);
  route("delete", "/ai/episodes/:id", "aiDelete", id);
  route("put", "/ai/episodes/:id/orientation", "aiOrientation", withId, "4kb");
  route("put", "/ai/episodes/:id/scenes/:scene", "aiSceneSave", (req) => ({ ...(req.body || {}), id: req.params.id, scene: req.params.scene }), "40kb");
  route("post", "/ai/episodes/:id/scenes/:scene/revise", "aiSceneRevise", (req) => ({ ...(req.body || {}), id: req.params.id, scene: req.params.scene }), "8kb");
  route("post", "/ai/episodes/:id/scenes/:scene/approve", "aiSceneApprove", (req) => ({ ...(req.body || {}), id: req.params.id, scene: req.params.scene }), "4kb");
  route("post", "/ai/episodes/:id/ask", "aiAsk", withId, "4kb");
  route("put", "/ai/episodes/:id/production", "aiProduction", withId, "4kb");
  route("post", "/ai/episodes/:id/make", "aiMake", id);
  route("post", "/ai/episodes/:id/export", "aiExport", withId, "4kb");
  route("get", "/ai/episodes/:id/accounts", "aiAccounts", id);
  route("post", "/ai/episodes/:id/schedule", "aiSchedule", withId, "20kb");
  route("post", "/ai/platform/link", "aiPlatformLink", (req) => req.body, "4kb");
  route("delete", "/ai/platform/link", "aiPlatformUnlink", () => ({}));
  route("post", "/ai/platform/authorize", "aiPlatformAuthorize", () => ({}));

  // A picture or clip from the member's own AI Video Studio workspace, by a signed six-hour pass (video.ts mediaUrl).
  app.get("/studio/media/:pass", (req, res) => {
    const file = V.mediaFile(req.params.pass);
    if (!file) return res.status(404).send("Not found");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(file);
  });
  // The LeadDash platform sends LeadDash staff back here after authorizing Social Planner posting at the agency.
  app.get("/studio/platform/callback", async (req, res) => {
    const code = String(req.query.code || "");
    if (!code || !V.stateOk(String(req.query.state || ""))) return res.redirect("/studio?platform=failed");
    try {
      await P.handleCallback(code);
      res.redirect("/studio?platform=connected");
    } catch (e: any) {
      console.error(`[content-studio] Social Planner authorization: ${e.message}`);
      res.redirect("/studio?platform=failed");
    }
  });

  if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    setInterval(() => { sweep().catch((e) => console.error(`[content-studio] sweep: ${e.message}`)); }, 60 * 60 * 1000).unref();
    setTimeout(() => { sweep().catch((e) => console.error(`[content-studio] sweep: ${e.message}`)); }, 5 * 60 * 1000).unref();
  }
}
