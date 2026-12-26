/* ============================================================
 * AVERY'S OUTLOOK MAILBOX (2026-12-25)
 * ------------------------------------------------------------
 * A Group Partner practice can connect an Outlook mailbox beside Gmail, or
 * in place of it, from LeadDash EHR (Avery's Inbox tab). It is the same
 * person's mail, read into the same list as Gmail (inbox.ts): the same
 * sorting, the same rules, the same "nothing is sent until a person
 * presses Send".
 *
 * One Microsoft app (MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET), the
 * one LeadDash EHR's calendar sync uses, with this server's own return
 * address. Mail is asked for here and nowhere else.
 *
 * A work or school mailbox only. A free outlook.com, hotmail.com or
 * live.com mailbox is refused, as a free gmail.com one is: client email
 * belongs in a mailbox under the practice's own agreement with Microsoft.
 *
 * What is kept is what inbox.ts keeps: who, the subject, when, one line,
 * the reply, and the body (encrypted). The Microsoft token is kept
 * encrypted. Nothing is logged but a count or a status number.
 *
 * Filed mail goes to a folder under "Avery" (Outlook has folders where
 * Gmail has labels). Message ids are asked for in their lasting form, so
 * an email keeps its id when it moves between folders.
 * ============================================================ */
import crypto from "crypto";
import type { Express } from "express";
import * as db from "../db";
import { ENV } from "../_core/env";
import { decryptJson, encryptJson, hasSecretsKey } from "../_core/crypto";
import type { AccountLink } from "../../drizzle/schema";
import { FILED_AS, busyText, ehrPage, note, outlookOf, ownerOf, read, send, sort, syncOf, tell, type Sorted } from "./inbox";

const GRAPH = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com/common/oauth2/v2.0";
export const SCOPES = ["openid", "email", "offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"];
/** Microsoft's own tenant for personal accounts: outlook.com, hotmail.com, live.com and the rest. */
const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const CONSUMER = new Set(["outlook.com", "hotmail.com", "live.com", "msn.com"]);
const PER_READ = 20;
const BODY_MAX = 12_000;

const client = () => {
  const id = (process.env.MICROSOFT_CLIENT_ID || "").trim();
  const secret = (process.env.MICROSOFT_CLIENT_SECRET || "").trim();
  return id && secret ? { id, secret } : null;
};
export const ready = () => hasSecretsKey() && Boolean(client());
const redirectUri = () => `${ENV.appUrl}/api/oauth/outlook/callback`;

type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: number | null };

async function form(body: Record<string, string>) {
  const res = await fetch(`${LOGIN}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(20_000) });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status });
  return data;
}
async function gr(token: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(path.startsWith("http") ? path : `${GRAPH}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/json", prefer: 'IdType="ImmutableId", outlook.body-content-type="text"', ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const data: any = res.status === 202 || res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status });
  return data;
}

export async function tokenOf(link: AccountLink) {
  const t = decryptJson<Tokens>(link.secretsEncrypted);
  const c = client();
  if (!t?.accessToken || !c) throw Object.assign(new Error("reconnect"), { status: 401 });
  if (t.expiresAt && t.expiresAt > Date.now() + 90_000) return t.accessToken;
  if (!t.refreshToken) throw Object.assign(new Error("reconnect"), { status: 401 });
  const d = await form({ grant_type: "refresh_token", refresh_token: t.refreshToken, client_id: c.id, client_secret: c.secret, scope: SCOPES.join(" ") });
  // Microsoft hands a new lasting sign-in with each fresh token: the newest one is the one kept.
  const next: Tokens = { accessToken: d.access_token, refreshToken: d.refresh_token || t.refreshToken, expiresAt: d.expires_in ? Date.now() + Number(d.expires_in) * 1000 : null };
  if (db.getAccountLink(link.id, link.organizationId)) db.updateAccountLink(link.id, link.organizationId, { secretsEncrypted: encryptJson(next), status: "connected", error: null });
  return next.accessToken;
}

// ==========================================
// Connect and disconnect (from LeadDash EHR only)
// ==========================================

type Pending = { orgId: number; userId: number; back: string; exp: number };
const pending = new Map<string, Pending>();
type Granted = { email: string; tokens: Tokens };
const held = new Map<string, { orgId: number; userId: number; g: Granted; exp: number }>();
const sweep = () => {
  const now = Date.now();
  pending.forEach((v, k) => v.exp < now && pending.delete(k));
  held.forEach((v, k) => v.exp < now && held.delete(k));
};

/** Where LeadDash EHR sends an administrator to connect Outlook. The practice and the person come from the signed token, never from the browser. */
export function startFromEhr(orgId: number, user: { id: number; email: string | null }, backRaw: unknown) {
  const back = ehrPage(backRaw);
  if (!back) throw new Error("no-page");
  const c = ready() ? client() : null;
  if (!c) throw new Error("not-ready");
  // The inbox is one person's mail: a second mailbox is theirs too, never someone else's.
  const owner = ownerOf(orgId);
  if (owner !== null && owner !== user.id) throw new Error("taken");
  sweep();
  const state = crypto.randomBytes(24).toString("base64url");
  pending.set(state, { orgId, userId: user.id, back, exp: Date.now() + 10 * 60_000 });
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: redirectUri(), response_type: "code", response_mode: "query", scope: SCOPES.join(" "), prompt: "select_account", state });
  return `${LOGIN}/authorize?${q.toString()}`;
}

const claims = (idToken: unknown): Record<string, unknown> => {
  try {
    return JSON.parse(Buffer.from(String(idToken || "").split(".")[1] || "", "base64url").toString("utf8"));
  } catch {
    return {};
  }
};

/** Microsoft's code for a sign-in: the mailbox it is and its tokens. Mail has to have been allowed. */
async function exchange(code: string): Promise<Granted & { free: boolean }> {
  const c = client();
  if (!c) throw new Error("not-ready");
  const d = await form({ code, grant_type: "authorization_code", client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri(), scope: SCOPES.join(" ") });
  if (!d.access_token || !d.refresh_token) throw new Error("no-token");
  const scopes = String(d.scope || "").toLowerCase().split(/\s+/).map((x) => x.replace(/^https:\/\/graph\.microsoft\.com\//, ""));
  if (!scopes.includes("mail.readwrite") || !scopes.includes("mail.send")) throw new Error("no-mail");
  const me = await gr(d.access_token, "/me?$select=mail,userPrincipalName");
  const email = String(me.mail || me.userPrincipalName || "").toLowerCase();
  if (!email.includes("@")) throw new Error("no-mailbox");
  const free = claims(d.id_token).tid === CONSUMER_TENANT || CONSUMER.has(email.split("@")[1] || "");
  return { email, free, tokens: { accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: d.expires_in ? Date.now() + Number(d.expires_in) * 1000 : null } };
}

/** The EHR page the person landed on claims the sign-in. Only the person who started it, in the practice they started it in. */
export async function finishFromEhr(orgId: number, userId: number, key: unknown) {
  (await import("./inbox")).forgetSent(orgId);
  sweep();
  const k = String(key || "");
  const h = held.get(k);
  if (!h) throw new Error("gone");
  held.delete(k);
  if (h.orgId !== orgId || h.userId !== userId) throw new Error("not-yours");
  const owner = ownerOf(orgId);
  if (owner !== null && owner !== userId) throw new Error("taken");
  const row = { email: h.g.email, secretsEncrypted: encryptJson(h.g.tokens), status: "connected" as const, error: null };
  const existing = outlookOf(orgId);
  let saved: AccountLink;
  if (existing) {
    if (existing.email !== h.g.email) db.inbox.clear(orgId, existing.id);
    saved = db.updateAccountLink(existing.id, orgId, { ...row, sync: JSON.stringify({ by: userId, cal: true }) })!;
  } else saved = db.createAccountLink({ organizationId: orgId, purpose: "inbox", kind: "microsoft", name: "Outlook", sync: JSON.stringify({ by: userId, cal: true }), ...row });
  // The first look starts now. It goes through inbox.read, so "Read now" waits for this one and does not start a second.
  read(orgId).catch(() => null);
  return saved;
}

export function registerOutlook(app: Express) {
  app.get("/api/oauth/outlook/callback", async (req, res) => {
    const state = String(req.query.state || "");
    const p = pending.get(state);
    pending.delete(state);
    if (!p) return res.status(400).type("text/plain").send("That sign-in link has expired. Go back to LeadDash EHR and press Connect Outlook again.");
    // Back to LeadDash EHR with a one-time key, or with a short reason. Nothing is connected until that page claims it.
    const to = (params: Record<string, string>) => res.redirect(`${p.back}?${new URLSearchParams({ tab: "team", avery: "inbox", ...params }).toString()}`);
    if (p.exp < Date.now()) return to({ outlookError: "late" });
    const code = String(req.query.code || "");
    if (req.query.error || !code) return to({ outlookError: /AADSTS(65001|90094)|consent_required/.test(`${req.query.error} ${req.query.error_description}`) ? "admin" : "cancelled" });
    try {
      const g = await exchange(code);
      if (g.free) return to({ outlookError: "free" });
      const key = crypto.randomBytes(24).toString("base64url");
      held.set(key, { orgId: p.orgId, userId: p.userId, g: { email: g.email, tokens: g.tokens }, exp: Date.now() + 5 * 60_000 });
      return to({ outlook: key });
    } catch (err) {
      console.warn("[outlook] connect from the EHR failed:", (err as { status?: number })?.status ?? (err instanceof Error ? err.message : "error"));
      return to({ outlookError: err instanceof Error && err.message === "no-mail" ? "nomail" : "failed" });
    }
  });
}

/** Turning it off: every email kept from this mailbox is deleted. Gmail, if connected, is left as it is. */
export async function disconnect(orgId: number) {
  // The Sent list held in memory goes with the mailbox, so the next person to connect one never sees it.
  (await import("./inbox")).forgetSent(orgId);
  const link = outlookOf(orgId);
  if (!link) return;
  db.inbox.clear(orgId, link.id);
  db.deleteAccountLink(link.id, orgId);
}

// ==========================================
// Reading
// ==========================================

const tidy = (s: string) => String(s || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** The folder a filed email goes to: "Avery", then the name. Made once, and remembered on the link. */
async function folderId(link: AccountLink, token: string, name: string) {
  const known = syncOf(db.getAccountLink(link.id, link.organizationId) ?? link).labels ?? {};
  if (known[name]) return known[name];
  const q = (n: string) => `$filter=${encodeURIComponent(`displayName eq '${n.replace(/'/g, "''")}'`)}&$select=id`;
  let parent: string | undefined = (await gr(token, `/me/mailFolders?${q("Avery")}`)).value?.[0]?.id;
  if (!parent) parent = (await gr(token, "/me/mailFolders", { method: "POST", body: { displayName: "Avery" } })).id;
  if (!parent) return null;
  let id: string | undefined = (await gr(token, `/me/mailFolders/${encodeURIComponent(parent)}/childFolders?${q(name)}`)).value?.[0]?.id;
  if (!id) id = (await gr(token, `/me/mailFolders/${encodeURIComponent(parent)}/childFolders`, { method: "POST", body: { displayName: name } })).id;
  if (id) note(link, { labels: { ...known, [name]: id } });
  return id ?? null;
}

const reading = new Set<number>();
/** Look in the Outlook mailbox now: everything still in the Inbox, however old, newest first and a batch at a time. inbox.read() calls this after Gmail. */
export async function readOnce(orgId: number): Promise<{ added: number; needs: number }> {
  const link = outlookOf(orgId);
  if (!link || !ready() || reading.has(orgId)) return { added: 0, needs: 0 };
  reading.add(orgId);
  let added = 0;
  let needs = 0;
  try {
    const rules = (await import("./desk")).rulesOf(orgId).inbox;
    // Rules set to Google only: this mailbox is left alone.
    if (rules.scope === "google") return { added, needs };
    const token = await tokenOf(link);
    // No date limit (2026-12-25): pages are walked past mail already read until this look has its batch, so older mail is reached on the looks that follow.
    const params = new URLSearchParams({ $top: "50", $orderby: "receivedDateTime desc", $select: "id,conversationId,internetMessageId,subject,from,receivedDateTime,body,bodyPreview,categories,isDraft" });
    const never = rules.never.trim().toLowerCase();
    const fresh: any[] = [];
    let page = `/me/mailFolders/inbox/messages?${params.toString()}`;
    while (page) {
      const list = await gr(token, page);
      const all: any[] = list.value ?? [];
      // Mail the person put under the "never" category is not looked at.
      const msgs = all.filter((m: any) => m && m.id && !m.isDraft && !(never && (m.categories ?? []).some((c: unknown) => String(c).toLowerCase() === never)));
      const have = msgs.length ? db.inbox.has(orgId, link.id, msgs.map((m) => String(m.id))) : new Set<string>();
      for (const m of msgs) if (!have.has(String(m.id)) && fresh.length < PER_READ) fresh.push(m);
      const next = String(list["@odata.nextLink"] || "");
      page = all.length && fresh.length < PER_READ && next.startsWith("https://graph.microsoft.com/") ? next : "";
    }
    fresh.reverse();
    const busy = fresh.length ? await busyText(orgId) : "";
    for (const m of fresh) {
      // Disconnected while reading: stop, and keep nothing more.
      if (!db.getAccountLink(link.id, orgId)) return { added, needs };
      const id = String(m.id);
      const fromEmail = String(m.from?.emailAddress?.address || "").trim().toLowerCase().slice(0, 200);
      const fromName = (String(m.from?.emailAddress?.name || "").trim() || fromEmail.split("@")[0]).slice(0, 120);
      const subject = String(m.subject || "").slice(0, 300);
      const when = new Date(Date.parse(m.receivedDateTime) || Date.now());
      const body = tidy(String(m.body?.content || m.bodyPreview || "")).slice(0, BODY_MAX);
      let s: Sorted;
      try {
        s = await sort(orgId, { from: `${fromName} <${fromEmail}>`, subject, body, when }, busy);
      } catch {
        // The sorter is down: the email waits for a person, and nothing is filed on a guess.
        s = { kind: "other", why: "", reply: "", confirmation: false };
      }
      const filedAs = FILED_AS[s.kind];
      const file = Boolean(filedAs && rules.files.includes(filedAs.rule) && !rules.keep.includes(fromEmail));
      const drafts = s.reply && (s.kind === "person" ? rules.drafts.includes("person") : rules.drafts.includes("list"));
      const row = db.inbox.add({
        organizationId: orgId,
        linkId: link.id,
        externalId: id,
        threadId: String(m.conversationId || ""),
        messageId: String(m.internetMessageId || "").slice(0, 400),
        fromName,
        fromEmail,
        subject,
        receivedAt: when,
        bodyEncrypted: encryptJson({ body }),
        state: file ? "filed" : "needs",
        did: file ? "filed" : drafts ? "drafted" : "decision",
        label: file ? filedAs.label : "",
        why: s.why,
        reply: drafts ? s.reply : "",
        replyState: drafts ? "draft" : "none",
      });
      if (!row) continue;
      added++;
      if (file) {
        const fid = await folderId(link, token, filedAs.label).catch(() => null);
        if (fid) await gr(token, `/me/messages/${encodeURIComponent(id)}/move`, { method: "POST", body: { destinationId: fid } }).catch(() => null);
      } else if (drafts && rules.autoSend && s.confirmation) {
        await send(orgId, row.id, "Avery").catch(() => needs++);
      } else needs++;
    }
    note(link, { lastRead: new Date().toISOString(), problem: "" });
    // One notice for the list: Gmail's read tells when it found something, this one when Gmail is not connected or found nothing new.
    if (needs && added) await tell(orgId, link);
  } catch (err) {
    const status = (err as { status?: number })?.status;
    console.warn("[outlook] read failed:", status ?? "error");
    note(link, { problem: status === 400 || status === 401 ? "Microsoft asked for Outlook to be connected again." : "Outlook could not be read. Avery will try again." });
  } finally {
    reading.delete(orgId);
  }
  return { added, needs };
}

// ==========================================
// What a person does with an email (inbox.ts decides when)
// ==========================================

const linkNow = (orgId: number) => {
  const link = outlookOf(orgId);
  if (!link) throw new Error("Outlook is not connected.");
  return link;
};

/** The reply goes out from the Outlook mailbox, on the same conversation, and shows in its Sent Items. */
export async function reply(orgId: number, externalId: string, text: string) {
  const token = await tokenOf(linkNow(orgId));
  await gr(token, `/me/messages/${encodeURIComponent(externalId)}/reply`, { method: "POST", body: { comment: text } });
}

/** A new email from the Outlook mailbox. */
export async function compose(orgId: number, to: string[], subject: string, body: string) {
  const token = await tokenOf(linkNow(orgId));
  await gr(token, "/me/sendMail", { method: "POST", body: { message: { subject, body: { contentType: "Text", content: body }, toRecipients: to.map((address) => ({ emailAddress: { address } })) }, saveToSentItems: true } });
}

/** What the Outlook mailbox itself sent lately, newest first: read from Sent Items, kept nowhere. */
export async function sentFolder(orgId: number) {
  const token = await tokenOf(linkNow(orgId));
  const params = new URLSearchParams({ $top: "25", $orderby: "sentDateTime desc", $select: "id,subject,toRecipients,sentDateTime,body,bodyPreview" });
  const data = await gr(token, `/me/mailFolders/sentitems/messages?${params}`);
  return ((data.value ?? []) as any[]).map((m) => {
    const to = ((m.toRecipients ?? []) as any[]).map((r) => ({ name: String(r.emailAddress?.name || "").trim(), email: String(r.emailAddress?.address || "").trim().toLowerCase() })).filter((r) => r.email);
    return { to, subject: String(m.subject || ""), sentAt: new Date(m.sentDateTime || Date.now()), body: tidy(String(m.body?.content || m.bodyPreview || "")).slice(0, BODY_MAX) };
  });
}

/** A filed email goes back to the Outlook Inbox. */
export async function moveBack(orgId: number, externalId: string) {
  const token = await tokenOf(linkNow(orgId));
  await gr(token, `/me/messages/${encodeURIComponent(externalId)}/move`, { method: "POST", body: { destinationId: "inbox" } });
}

/** For the screens: what is known about the Outlook connection. Only the person whose mailbox it is gets the address. */
export function setup(orgId: number, userId: number) {
  const link = outlookOf(orgId);
  const mine = Boolean(link && syncOf(link).by === userId);
  const s = link && mine ? syncOf(link) : {};
  return { ready: ready(), connected: Boolean(link), email: mine ? (link?.email ?? "") : "", lastRead: s.lastRead ?? "", problem: s.problem ?? "", since: mine && link?.createdAt ? link.createdAt : null };
}

