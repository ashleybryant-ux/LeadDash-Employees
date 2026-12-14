import { TRPCError } from "@trpc/server";
import * as db from "../db";
import { lockedFolders, mustLevel, mustMember, visibleLists, type Viewer } from "./pjAccess";
import { docLevel } from "./pjDocShare";

/**
 * The Activity, Chat and Embed views on a list, and Search Everything.
 * Each one shows only what the viewer can already open.
 */

const when = (d: Date | number) => new Date(d).toISOString();

/** What changed lately on the tasks the viewer can see, newest first: comments and activity lines. */
export function activity(orgId: number, v: Viewer, listId: number | null, limit = 150) {
  const lists = listId ? [mustLevel(orgId, v, listId, "view").list] : visibleLists(orgId, v).map((x) => x.list);
  const listName = new Map(lists.map((l) => [l.id, l.name]));
  const tasks = new Map(db.work.tasks.all(orgId).filter((t) => listName.has(t.listId)).map((t) => [t.id, t]));
  return db.work.comments
    .all(orgId)
    .filter((c) => tasks.has(c.taskId))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id)
    .slice(0, limit)
    .map((c) => {
      const t = tasks.get(c.taskId)!;
      return { id: c.id, kind: c.kind, who: c.authorName, body: c.body.slice(0, 600), taskId: t.id, task: t.name, list: listName.get(t.listId) ?? "", at: when(c.createdAt) };
    });
}

/** Who may read a list's chat: anyone who can open the list. The workspace thread is for members. */
function chatGate(orgId: number, v: Viewer, listId: number | null, need: "view" | "comment") {
  if (listId) mustLevel(orgId, v, listId, need);
  else {
    mustMember(v);
    if (v.kind === "member" && v.role === "reviewer" && need === "comment") throw new TRPCError({ code: "FORBIDDEN", message: "Reviewers can read the chat but not post." });
  }
}

export function chat(orgId: number, v: Viewer, listId: number | null) {
  chatGate(orgId, v, listId, "view");
  return db.work.chat
    .where(orgId, "listId", listId)
    .sort((a, b) => a.id - b.id)
    .slice(-300)
    .map((m) => ({ id: m.id, who: m.authorName, mine: (v.kind === "member" || v.kind === "guest") && v.userId === m.userId, body: m.body, at: when(m.createdAt) }));
}

export function postChat(orgId: number, v: Viewer, listId: number | null, body: string) {
  chatGate(orgId, v, listId, "comment");
  const text = body.trim().slice(0, 4000);
  if (!text) throw new TRPCError({ code: "BAD_REQUEST", message: "Write a message first." });
  if (v.kind !== "member" && v.kind !== "guest") throw new TRPCError({ code: "FORBIDDEN", message: "Sign in to post." });
  db.work.chat.insert({ organizationId: orgId, listId, userId: v.userId, authorName: v.name, body: text });
  return { ok: true };
}

export function removeChat(orgId: number, v: Viewer, id: number) {
  const m = db.work.chat.get(orgId, id);
  if (!m) throw new TRPCError({ code: "NOT_FOUND", message: "That message isn't here." });
  chatGate(orgId, v, m.listId, "view");
  const admin = v.kind === "member" && (v.role === "owner" || v.role === "admin");
  const mine = (v.kind === "member" || v.kind === "guest") && v.userId === m.userId;
  if (!admin && !mine) throw new TRPCError({ code: "FORBIDDEN", message: "Only the person who wrote it or an admin can delete it." });
  db.work.chat.remove(orgId, id);
  return { ok: true };
}

const embedKey = (listId: number | null) => `embed:${listId ?? "all"}`;

/** The web page shown on a list's Embed view. */
export function embed(orgId: number, v: Viewer, listId: number | null) {
  if (listId) mustLevel(orgId, v, listId, "view");
  else mustMember(v);
  return { url: db.work.setting(orgId, embedKey(listId)) ?? "" };
}

export function setEmbed(orgId: number, v: Viewer, listId: number | null, url: string) {
  if (listId) mustLevel(orgId, v, listId, "full");
  else if (!(v.kind === "member" && (v.role === "owner" || v.role === "admin"))) throw new TRPCError({ code: "FORBIDDEN", message: "Only owners and admins can set this page." });
  const u = url.trim();
  if (u && !/^https:\/\/[^\s<>"']{3,1000}$/i.test(u)) throw new TRPCError({ code: "BAD_REQUEST", message: "Use a full web address that starts with https://" });
  db.work.setSetting(orgId, embedKey(listId), u || null);
  return { url: u };
}

/** Search Everything: tasks, lists, folders, docs and comments the viewer can open. */
export function search(orgId: number, v: Viewer, q: string) {
  const words = q.trim().toLowerCase();
  if (words.length < 2) return { tasks: [], lists: [], folders: [], docs: [], comments: [] };
  const has = (s: string | null | undefined) => !!s && s.toLowerCase().includes(words);
  const vis = visibleLists(orgId, v);
  const listName = new Map(vis.map((x) => [x.list.id, x.list.name]));
  const locked = lockedFolders(orgId, v);
  const all = db.work.tasks.all(orgId).filter((t) => listName.has(t.listId));
  const byId = new Map(all.map((t) => [t.id, t]));
  const member = v.kind !== "guest";
  return {
    tasks: all.filter((t) => has(t.name) || has(t.description)).slice(0, 40).map((t) => ({ id: t.id, name: t.name, listId: t.listId, list: listName.get(t.listId) ?? "", status: t.status, done: !!t.closedAt })),
    lists: vis.filter((x) => has(x.list.name)).slice(0, 20).map((x) => ({ id: x.list.id, name: x.list.name })),
    folders: member ? db.work.folders.all(orgId).filter((f) => !f.archivedAt && !locked.has(f.id) && has(f.name)).slice(0, 20).map((f) => ({ id: f.id, name: f.name })) : [],
    docs: db.work.docs.all(orgId).filter((d) => !d.archivedAt && has(d.title) && docLevel(orgId, v, d)).slice(0, 20).map((d) => ({ id: d.id, name: d.title })),
    comments: db.work.comments.all(orgId).filter((c) => c.kind === "comment" && byId.has(c.taskId) && has(c.body)).slice(-20).reverse().map((c) => ({ id: c.id, taskId: c.taskId, task: byId.get(c.taskId)!.name, who: c.authorName, body: c.body.slice(0, 200) })),
  };
}

/** My open tasks with no time planned on my calendar yet, soonest due first. */
export function unscheduled(orgId: number, v: Viewer) {
  if (v.kind !== "member") return [];
  const lists = new Map(visibleLists(orgId, v).map((x) => [x.list.id, x.list.name]));
  const planned = new Set(db.work.taskTimes.where(orgId, "userId", v.userId).filter((t) => t.status === "planned").map((t) => t.taskId));
  return db.work.tasks
    .all(orgId)
    .filter((t) => !t.closedAt && lists.has(t.listId) && !planned.has(t.id))
    .filter((t) => {
      try {
        return (JSON.parse(t.assignees || "[]") as { type: string; id: number }[]).some((a) => a.type === "user" && a.id === v.userId);
      } catch {
        return false;
      }
    })
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.id - b.id)
    .slice(0, 30)
    .map((t) => ({ id: t.id, name: t.name, listId: t.listId, list: lists.get(t.listId) ?? "", dueDate: t.dueDate ?? null }));
}
