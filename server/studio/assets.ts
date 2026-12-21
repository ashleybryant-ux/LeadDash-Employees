import { ENV } from "../_core/env";
import * as P from "./platform";
import * as R from "./rules";
import * as S from "./store";
import * as SB from "./storyboard";

/**
 * A script's image, and Social Planner drafts (2026-12-21).
 *
 * Ashley's rules: after a script is written the member chooses Video or Image. The image is made
 * in the member's own ChatGPT and saved here through the connector (save_image), cut to the shape
 * they picked. When something is done it goes to their LeadDash platform Social Planner as a
 * draft, with the caption, unless they chose to keep it here. A redo changes the same draft.
 *
 * The sub-account is found from the member's own email at the agency (platform.ts locationsFor),
 * so nobody can send drafts to a sub-account they are not a user of. Nothing here is about a client.
 */

export type Store = {
  ready(): boolean;
  put(key: string, data: Buffer, type: string): Promise<void>;
  getUrl(key: string, filename?: string, secs?: number): Promise<string>;
  remove(key?: string): Promise<void>;
};
export class Fail extends Error {
  constructor(public status: number, message: string, public code = "") { super(message); }
}
type Picture = (url: string) => Promise<{ buf: Buffer; contentType: string }>;
const staffEmail = (email: string) => ENV.adminEmails.map((x) => x.toLowerCase()).includes(String(email || "").toLowerCase());
const find = (loc: string, id: unknown) => S.entry(loc).scripts.find((s) => s.id === String(id || "")) || null;
const patch = (loc: string, id: string, fn: (s: R.Script) => void) =>
  S.change(loc, (e) => { const s = e.scripts.find((x) => x.id === id); if (s) fn(s); return s || null; });

/** The caption a draft carries: the caption and its hashtags, or the title when no caption was written. */
export const captionOf = (s: Pick<R.Script, "title" | "caption">) => [s.caption?.text, s.caption?.hashtags].filter(Boolean).join("\n\n") || s.title;
/** Whether finished things go to the Social Planner as a draft. On unless the member chose Keep it here. */
export const draftsOn = (e: S.Entry) => e.settings.plannerDraft !== false && !!e.ai?.platform;

/* ---------------- the Social Planner connection ---------------- */
export function plannerView(loc: string) {
  const e = S.entry(loc);
  const st = P.status();
  return { ready: st.configured && st.authorized, linked: e.ai?.platform ? { name: e.ai.platform.account || e.ai.platform.name || "Connected", at: e.ai.platform.linkedAt } : null, draft: e.settings.plannerDraft !== false };
}
/**
 * Connects the member's own sub-account. With no id it is found from their email; several
 * sub-accounts come back as choices. An id is only kept when the email is a user of it.
 */
export async function connect(loc: string, email: string, locationId = "", fetcher: typeof fetch = fetch) {
  const st = P.status();
  if (!st.configured || !st.authorized) throw new Fail(503, "Social Planner is not connected to Content Studio yet. LeadDash has been told.", "NO_PLATFORM");
  const want = String(locationId || "").trim();
  if (want && !/^[A-Za-z0-9]{10,40}$/.test(want)) throw new Fail(400, "That is not a sub-account ID.");
  let found: { locationId: string; userId: string; name: string }[] = [];
  try { found = await P.locationsFor(email, fetcher); } catch (e: any) { throw new Fail(502, e.message || "The LeadDash platform could not be reached.", "PLATFORM"); }
  let pick = want ? found.find((x) => x.locationId === want) || null : found.length === 1 ? found[0] : null;
  if (!pick && want) {
    // Typed in: kept only when this email is a user there (LeadDash staff may use any sub-account they name).
    const u = await P.userFor(want, email, fetcher).catch(() => null) || (staffEmail(email) ? await P.anyUser(want, fetcher).catch(() => null) : null);
    if (!u) throw new Fail(403, "Your email is not a user of that LeadDash platform account.", "NOT_USER");
    pick = { locationId: want, userId: u.id, name: u.name };
  }
  if (!pick) {
    if (!found.length) return { linked: null, choices: [], none: true };
    return { linked: null, choices: await Promise.all(found.slice(0, 8).map(async (x) => ({ locationId: x.locationId, name: (await P.locationName(x.locationId, fetcher)) || x.locationId }))), none: false };
  }
  const account = await P.locationName(pick.locationId, fetcher);
  const link = { locationId: pick.locationId, userId: pick.userId, name: pick.name, account, linkedAt: new Date().toISOString() };
  S.change(loc, (e) => { e.ai = { ...(e.ai || {}), platform: link }; });
  return { linked: { name: account || pick.name, at: link.linkedAt }, choices: [], none: false };
}

/* ---------------- a script's image ---------------- */
const imageKey = (loc: string, id: string) => `content-studio/${loc}/images/${id}-${Date.now()}.png`;
/** save_image: the picture ChatGPT made, cut to the shape, kept with the script. */
export async function saveImage(loc: string, scriptId: unknown, shape: unknown, image: unknown, from: string, io: { store: Store; picture?: Picture }) {
  const s = find(loc, scriptId);
  if (!s) throw new Fail(404, "No saved script has that id. Use list_scripts to find it.");
  if (!io.store.ready()) throw new Fail(503, "Content Studio cannot keep pictures right now.");
  const sh = R.SHAPES[String(shape)] ? String(shape) : R.shapeOf(s.imageWant);
  const png = await SB.picture(image, R.SHAPES[sh].w, R.SHAPES[sh].h, io.picture);
  const key = imageKey(loc, s.id);
  await io.store.put(key, png, "image/png");
  const old = s.image?.key;
  const saved = patch(loc, s.id, (x) => { x.image = { key, shape: sh, at: new Date().toISOString(), from }; });
  if (old && old !== key) void io.store.remove(old);
  return { script: saved!, png };
}

/* ---------------- Social Planner drafts ---------------- */
/** Sends a script's caption and image to the Social Planner as a draft, or changes the draft already there. */
export async function sendDraft(loc: string, scriptId: string, io: { store: Store; png?: Buffer; fetcher?: typeof fetch }) {
  const e = S.entry(loc);
  const link = e.ai?.platform;
  const s = e.scripts.find((x) => x.id === scriptId);
  if (!s) throw new Fail(404, "That script is gone.");
  if (!link) throw new Fail(409, "Connect Social Planner first.", "NO_LINK");
  const fetcher = io.fetcher || fetch;
  let mediaUrl = s.planner && s.image && s.planner.mediaKey === s.image.key ? s.planner.mediaUrl || "" : "";
  if (s.image && !mediaUrl) {
    const png = io.png || Buffer.from(await (await fetcher(await io.store.getUrl(s.image.key), { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
    mediaUrl = await P.uploadVideo(link.locationId, png, `${s.title.replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 60) || "image"}.png`, fetcher, "image/png");
  }
  const body = P.draftBody({ caption: captionOf(s), media: s.image && mediaUrl ? { url: mediaUrl, type: "image/png" } : null, userId: link.userId });
  let postId = "";
  try { postId = await P.saveDraft(link.locationId, body, s.planner?.postId || "", fetcher); }
  catch (err) { if (!s.planner?.postId) throw err; postId = await P.saveDraft(link.locationId, body, "", fetcher); } // the old draft was deleted in the Social Planner
  const draft: R.PlannerDraft = { postId, at: new Date().toISOString(), ...(s.image && mediaUrl ? { mediaUrl, mediaKey: s.image.key } : {}) };
  patch(loc, s.id, (x) => { x.planner = draft; });
  return draft;
}
/** A finished AI Video Studio video, as a draft with its title as the caption. Returns the draft's id. */
export async function videoDraft(loc: string, title: string, data: Buffer, fetcher: typeof fetch = fetch) {
  const link = S.entry(loc).ai?.platform;
  if (!link) return "";
  const url = await P.uploadVideo(link.locationId, data, `${title.replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 60) || "video"}.mp4`, fetcher);
  return P.saveDraft(link.locationId, P.draftBody({ caption: title, media: { url, type: "video/mp4" }, userId: link.userId }), "", fetcher);
}
/** The words ChatGPT is opened with to make a script's image. */
export function imageAsk(s: R.Script, shape: string) {
  const sh = R.SHAPES[R.shapeOf(shape)];
  return [
    `Make one ${sh.label.toLowerCase()} image for my Content Studio script "${s.title}" (script id ${s.id}), in my brand's look.`,
    s.caption?.text ? `It goes with this caption: ${s.caption.text}` : s.topic ? `It is about: ${s.topic}` : "",
    "Keep any words in the image short. Nothing about a client.",
    `Then save it to LeadDash Content Studio with save_image (script_id "${s.id}", shape "${R.shapeOf(shape)}").`,
  ].filter(Boolean).join("\n");
}
