import { TRPCError } from "@trpc/server";
import * as db from "./db";

/**
 * Avery's Inbox, Calendar and Rules tabs in LeadDash EHR (2026-12-25).
 *
 * A Group Partner administrator connects their Google Workspace mailbox on
 * Avery's page in LeadDash EHR and works it there. Everything is done here:
 * the EHR's server only passes the request on with its signed token
 * (ehrTeam.ts), so a slow mailbox or a Google outage never touches LeadDash
 * EHR itself. The practice and the person come from that token.
 *
 * ONE MAILBOX A PRACTICE, AND IT IS THAT PERSON'S OWN
 * The administrator who connects it is the only one who sees it or acts in
 * it. Another administrator is told it is connected and by whom, and
 * nothing else: no sender, no subject, no event.
 *
 * WHAT GOES OUT
 * A reply is sent when the person presses Send, or by itself for a meeting
 * confirmation where they turned that on in Rules. An invitation is sent
 * when they press Send invitation. Nothing else leaves.
 */

const NAMES = ["mail", "mailConnect", "mailFinish", "mailDisconnect", "mailOpen", "mailSend", "mailSaveReply", "mailDraft", "mailSkip", "mailMoveBack", "mailRead", "mailCompose", "mailRules", "outlookConnect", "outlookFinish", "outlookDisconnect", "cal", "calRespond", "calDraft", "calInvite", "calRules"] as const;
export const DESK_CALLS = new Set<string>(NAMES);

type Who = { orgId: number; user: { id: number; email: string | null; name?: string | null }; name: string; tz: string };

const bad = (message: string, code: TRPCError["code"] = "BAD_REQUEST") => new TRPCError({ code, message });
const int = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad("That request is missing a number it needs.");
  return n;
};
const REASONS: Record<string, string> = {
  "not-ready": "Connecting Google is not set up on this server yet.",
  "no-page": "Open this from LeadDash EHR and try again.",
  taken: "Another administrator already connected a mailbox for this practice.",
  gone: "That sign-in took too long or was already used. Press Connect Google again.",
  "not-yours": "That sign-in was started by someone else. Press Connect Google again.",
  reconnect: "Google asked to be connected again. Press Connect Google.",
};

/** What a person may be told when Google or the mailbox says no. Nothing from Google's own answer is passed on. */
function shown(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  const e = err as { message?: string; status?: number; shown?: boolean; code?: string };
  const m = String(e?.message || "");
  if (REASONS[m]) return bad(REASONS[m], m === "not-ready" ? "PRECONDITION_FAILED" : "BAD_REQUEST");
  if (e?.shown) return bad(m, e.status === 412 ? "PRECONDITION_FAILED" : "BAD_REQUEST");
  if (/^\d{3}$/.test(m)) {
    if (m === "401" || m === "400") return bad(REASONS.reconnect, "PRECONDITION_FAILED");
    if (m === "403") return bad("Google did not allow that. Connect Google again and allow every permission it lists.");
    if (m === "404" || m === "410") return bad("Google no longer has that. Refresh and try again.");
    if (m === "429") return bad("Google is busy right now. Try again in a minute.", "TOO_MANY_REQUESTS");
    return bad("Google could not be reached. Try again.");
  }
  // The inbox's own plain sentences (Write the reply first, and so on) are safe to show; anything else is not.
  if (/^[A-Z][^{}<>\n]{3,140}\.$/.test(m) && !/\b(at|Error|undefined|null|sql|token)\b/.test(m)) return bad(m);
  console.error("[ehr-desk] call failed:", m || err);
  return bad("Avery could not do that. Try again.");
}

async function mailView(w: Who) {
  const inbox = await import("./employees/inbox");
  const desk = await import("./employees/desk");
  const link = inbox.linkOf(w.orgId);
  const mine = inbox.mayUse(w.orgId, w.user.id);
  // Outlook beside Google: either one, or both, and always the same person's.
  const outlook = (await import("./employees/outlook")).setup(w.orgId, w.user.id);
  const any = Boolean(link) || outlook.connected;
  const base = { ready: inbox.publicReady() || inbox.mayConnect(w.user.email), connected: Boolean(link), mine, calendar: Boolean(link && inbox.syncOf(link).cal), outlook, since: mine && link?.createdAt ? link.createdAt : null };
  if (any && !mine) {
    // Someone else's mailbox: who connected it, and nothing in it.
    const by = inbox.ownerOf(w.orgId);
    const who = by ? (await db.listMembers(w.orgId)).find((m) => m.userId === by) : null;
    return { ...base, by: String(who?.name || "another administrator").trim(), email: "", lastRead: "", problem: "", counts: { needs: 0, drafted: 0, filedToday: 0, filed: 0, sent: 0, week: 0 }, needs: [], filed: [], sent: [], rules: null, choices: null };
  }
  const v = inbox.view(w.orgId, w.user, w.tz);
  // The mailbox's own Sent folder; this app's record of replies only when the folder cannot be read in time.
  const sent = any ? ((await inbox.sentSoon(w.orgId, 8000)) ?? inbox.sentList(w.orgId)) : [];
  return {
    ...base,
    by: "",
    email: v.email,
    lastRead: v.lastRead,
    problem: v.problem,
    counts: { ...v.counts, sent: sent.length, week: v.week.received },
    needs: v.needs,
    filed: v.filed,
    sent,
    rules: desk.rulesOf(w.orgId).inbox,
    choices: { files: inbox.FILE_KINDS, drafts: inbox.DRAFT_KINDS, every: inbox.EVERY },
  };
}

async function calView(w: Who, ymd: unknown) {
  const cal = await import("./employees/partnerCalendar");
  const desk = await import("./employees/desk");
  const time = desk.rulesOf(w.orgId).time;
  const v = await cal.view(w.orgId, w.tz, ymd);
  return { ...v, hours: { days: time.meetDays, from: time.meetFrom, to: time.meetTo }, meetChoices: await cal.meetChoices(w.orgId) };
}

export async function deskCall(w: Who, name: string, i: Record<string, unknown>) {
  const inbox = await import("./employees/inbox");
  try {
    if (name === "mail") return await mailView(w);
    if (name === "mailConnect") return { url: inbox.startFromEhr(w.orgId, w.user, i.back) };
    if (name === "mailFinish") {
      const row = await inbox.finishFromEhr(w.orgId, w.user.id, i.key);
      await db.logAction({ organizationId: w.orgId, actorType: "human_user", actorName: w.name, action: "Connected Google for Avery", details: `${row.email ?? ""}, from LeadDash EHR` });
      return await mailView(w);
    }

    const outlook = await import("./employees/outlook");
    if (name === "outlookConnect") return { url: outlook.startFromEhr(w.orgId, w.user, i.back) };
    if (name === "outlookFinish") {
      const row = await outlook.finishFromEhr(w.orgId, w.user.id, i.key);
      await db.logAction({ organizationId: w.orgId, actorType: "human_user", actorName: w.name, action: "Connected Outlook for Avery", details: `${row.email ?? ""}, from LeadDash EHR` });
      return await mailView(w);
    }

    // Everything past here is inside the mailbox: only the person whose mailbox it is.
    if (!inbox.linkOf(w.orgId) && !inbox.outlookOf(w.orgId)) throw bad("No mailbox is connected.", "PRECONDITION_FAILED");
    if (!inbox.mayUse(w.orgId, w.user.id)) throw bad("This mailbox belongs to the administrator who connected it.", "FORBIDDEN");

    if (name === "outlookDisconnect") {
      await outlook.disconnect(w.orgId);
      await db.logAction({ organizationId: w.orgId, actorType: "human_user", actorName: w.name, action: "Disconnected Outlook for Avery", details: "From LeadDash EHR" });
      return await mailView(w);
    }
    if (name === "mailDisconnect") {
      await inbox.disconnect(w.orgId);
      await db.logAction({ organizationId: w.orgId, actorType: "human_user", actorName: w.name, action: "Disconnected Google for Avery", details: "From LeadDash EHR" });
      return await mailView(w);
    }
    if (name === "mailOpen") return inbox.open(w.orgId, int(i.id));
    if (name === "mailSend") {
      const id = int(i.id);
      // What is on the screen is what goes: an edit still open is saved first.
      if (typeof i.text === "string" && i.text.trim()) inbox.saveReply(w.orgId, id, i.text);
      await inbox.send(w.orgId, id, w.name);
      return await mailView(w);
    }
    if (name === "mailSaveReply") {
      inbox.saveReply(w.orgId, int(i.id), String(i.text ?? ""));
      return inbox.open(w.orgId, int(i.id));
    }
    if (name === "mailDraft") return await inbox.draftReply(w.orgId, int(i.id));
    if (name === "mailSkip") {
      inbox.skip(w.orgId, int(i.id));
      return await mailView(w);
    }
    if (name === "mailMoveBack") {
      await inbox.moveBack(w.orgId, int(i.id));
      return await mailView(w);
    }
    if (name === "mailRead") {
      // A full mailbox can take a minute to sort. The look goes on here; the answer does not wait past a few seconds.
      await Promise.race([inbox.read(w.orgId).catch(() => null), new Promise((r) => setTimeout(r, 12_000))]);
      return await mailView(w);
    }
    if (name === "mailCompose") {
      const r = await inbox.compose(w.orgId, { to: i.to, subject: i.subject, body: i.body, from: i.from });
      await db.logAction({ organizationId: w.orgId, actorType: "human_user", actorName: w.name, action: "Sent an email from Avery's page", details: "From LeadDash EHR" });
      return r;
    }
    if (name === "mailRules") {
      const desk = await import("./employees/desk");
      const cur = desk.rulesOf(w.orgId).inbox;
      // Senders the person moved back are kept: this screen does not list them.
      desk.saveRules(w.orgId, { inbox: inbox.cleanInbox({ files: i.files as string[], drafts: i.drafts as string[], autoSend: i.autoSend === true, never: i.never as string, every: Number(i.every), keep: cur.keep, scope: (i.scope ?? cur.scope) as "both", from: (i.from ?? cur.from) as "google" }) });
      return await mailView(w);
    }

    const cal = await import("./employees/partnerCalendar");
    if (name === "cal") return await calView(w, i.ymd);
    if (name === "calRespond") {
      await cal.respond(w.orgId, w.tz, { id: i.id, calendarId: i.calendarId, answer: i.answer, date: i.date, time: i.time });
      return await calView(w, i.ymd);
    }
    if (name === "calDraft") return await cal.draft(w.orgId, w.tz, i.line);
    if (name === "calInvite") {
      await cal.invite(w.orgId, w.tz, i);
      return await calView(w, i.ymd);
    }
    if (name === "calRules") {
      const desk = await import("./employees/desk");
      await cal.saveRules(w.orgId, { ids: i.ids, autoAccept: i.autoAccept, meetOn: i.meetOn });
      const days = Array.isArray(i.days) ? Array.from(new Set(i.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort() : null;
      const hhmm = (v: unknown) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "")) ? String(v) : null);
      const from = hhmm(i.from);
      const to = hhmm(i.to);
      if (from && to && from >= to) throw bad("Meeting hours have to end after they start.");
      if (days || (from && to)) desk.saveRules(w.orgId, { time: { ...desk.rulesOf(w.orgId).time, ...(days ? { meetDays: days } : {}), ...(from && to ? { meetFrom: from, meetTo: to } : {}) } });
      return await calView(w, i.ymd);
    }
  } catch (err) {
    throw shown(err);
  }
  throw bad("Avery does not have that.", "NOT_FOUND");
}
