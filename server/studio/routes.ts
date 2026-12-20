import type { Express, Request, Response } from "express";
import { ENV } from "../_core/env";
import { sendEmail } from "../_core/email";
import * as R from "./rules";
import * as S from "./store";
import { connectorUrl } from "./connector";

/**
 * Content Studio for LeadDash EHR (2026-12-20).
 *
 * The screen is drawn in LeadDash EHR (Grow, Content Studio). Its scripts,
 * videos, captions and ChatGPT and Claude connections live here. The browser
 * never talks to this server for it: LeadDash EHR's server checks the member's
 * sign-in and that the practice has Content Studio (LeadDash Growth), then
 * calls POST /api/ehr-studio/<name> with a pass it signed with the secret the
 * two servers share (use "studio", five minutes) naming the practice and the
 * member, and whether they administer the practice. The practice is always
 * the pass's; nothing in the body can name another.
 *
 * Videos go to the S3 bucket in CONTENT_STUDIO_BUCKET, under
 * content-studio/<practice>/<video>/. The browser uploads and plays through
 * short-lived signed links, so a video never passes through either server.
 * Every video is deleted 30 days after upload, with reminder emails 7 and 2
 * days before. Captions come from AssemblyAI (ASSEMBLYAI_API_KEY), from a
 * signed link to the video, with filler words kept so they can be cut; the
 * transcript is deleted at AssemblyAI once the words are back.
 */

type Pass = { use: "studio"; loc: string; practice?: string; user: { id: string; email?: string; name?: string }; admin?: boolean };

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
    edit: v.edit || null, hasWords: Array.isArray(v.words) && v.words.length > 0, savedToMedia: v.savedToMedia || null, transcript: v.transcript ? v.transcript.status : "",
  };
}
export const used = (e: S.Entry) => e.videos.reduce((n, v) => n + (v.status === "ready" ? Number(v.size) || 0 : 0) + (v.edited && v.edited.status === "ready" ? Number(v.edited.size) || 0 : 0), 0);
const findVideo = (e: S.Entry, id: unknown) => e.videos.find((v) => v.id === String(id || "")) || null;
const needStorage = () => { if (!storage.ready()) throw new Fail(503, "Video storage is not set up yet. LeadDash has been told.", "NO_STORAGE"); };

/* ---------------- the calls ---------------- */
export async function call(p: Pass, name: string, body: any) {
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
        settings: { emailReminders: e.settings.emailReminders !== false, saveToMedia: e.settings.saveToMedia !== false, captionsReady: !!ENV.assemblyAiKey },
        connectorUrl: connectorUrl(),
        connections: S.forPractice(loc).filter((c) => p.admin || c.userId === me).map((c) => S.view(c, me)),
        scripts: e.scripts.slice().sort((x, y) => String(y.savedAt).localeCompare(String(x.savedAt))),
        videos: e.videos.filter((v) => v.status === "ready").sort((x, y) => String(y.uploadedAt).localeCompare(String(x.uploadedAt))).map(view),
        storage: { ready: storage.ready(), used: used(e), cap: R.STORAGE_CAP_BYTES, keepDays: R.KEEP_DAYS },
      };
    }
    case "settings": {
      if (!p.admin) throw new Fail(403, "Only a practice administrator can change these settings.");
      S.change(loc, (e) => {
        if (typeof b.emailReminders === "boolean") e.settings.emailReminders = b.emailReminders;
        if (typeof b.saveToMedia === "boolean") e.settings.saveToMedia = b.saveToMedia;
      });
      return { saved: true };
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
      return { script: out };
    }
    case "scriptDelete": {
      S.change(loc, (e) => { e.scripts = e.scripts.filter((s) => s.id !== String(b.id || "")); });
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
    /* For the Media library on the LeadDash platform, which LeadDash EHR's server uploads to with the practice's own connection. */
    case "mediaFile": {
      needStorage();
      const v = findVideo(S.entry(loc), b.id);
      if (!v || v.status !== "ready") throw new Fail(404, "That video is gone.");
      const edited = !!(v.edited && v.edited.status === "ready");
      const key = edited ? v.edited!.key : v.key;
      return { url: await storage.getUrl(key, "", 6 * 3600), name: `${v.name || "Video"}${edited ? " (edited)" : ""}.${key.split(".").pop()}` };
    }
    case "mediaSaved": {
      const at = new Date().toISOString();
      S.change(loc, (x) => { const t = findVideo(x, b.id); if (t) t.savedToMedia = at; });
      return { savedAt: at };
    }
    case "prompter": {
      needStorage();
      const key = PROMPTER[String(b.os || "")];
      if (!key) throw new Fail(404, "Not found.");
      if ((await storage.sizeOf(key)) <= 0) throw new Fail(404, "The teleprompter download is not up yet. LeadDash has been told.");
      return { url: await storage.getUrl(key, key.split("/").pop(), 3600) };
    }
    default:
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
        await mail(v.byEmail, `Your video "${v.name}" is deleted in ${due} days`, `Your Content Studio video "${v.name}" will be deleted on ${when}.\n\nDownload it or save it to your Media library before then. Your script stays saved.\n\nLeadDash EHR`)
          .catch((er: any) => console.error(`[content-studio] reminder not sent: ${er.message}`));
      }
    }
  }
}

export function registerStudio(app: Express) {
  app.post("/api/ehr-studio/:name", async (req: Request, res: Response) => {
    const p = S.readPass<Pass>(String(req.headers["x-ehr-studio"] || ""), "studio");
    if (!p || !p.loc || !p.user || !p.user.id) return res.status(401).json({ ok: false, error: "That pass was not signed by LeadDash EHR." });
    try {
      res.json({ ok: true, result: (await call(p, String(req.params.name || ""), req.body)) ?? null });
    } catch (err) {
      if (err instanceof Fail) return res.status(err.status).json({ ok: false, error: err.message, code: err.code || undefined });
      console.error("[content-studio] call failed:", err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, error: "Content Studio could not do that. Try again." });
    }
  });
  if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    setInterval(() => { sweep().catch((e) => console.error(`[content-studio] sweep: ${e.message}`)); }, 60 * 60 * 1000).unref();
    setTimeout(() => { sweep().catch((e) => console.error(`[content-studio] sweep: ${e.message}`)); }, 5 * 60 * 1000).unref();
  }
}
