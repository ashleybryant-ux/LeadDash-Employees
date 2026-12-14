import { TRPCError } from "@trpc/server";
import * as db from "../db";
import { lockedFolders, type Viewer } from "./pjAccess";

/**
 * Spaces in Project Management: groups of folders, like ClickUp's Spaces.
 * Every workspace has its own Space (folders with no spaceId), open to the
 * whole team. Owners and admins add more. A private Space shows only to
 * owners, admins and the people added to it.
 */

const COLORS = ["#0d3b2e", "#1d4e89", "#b4472b", "#6b3fa0", "#0b6e7a", "#8a4b08", "#3f4e48", "#c8102e"];

/** The Spaces this viewer can open, in order. */
export function visibleSpaces(orgId: number, v: Viewer) {
  const all = db.work.spaces.all(orgId).sort((a, b) => a.sort - b.sort || a.id - b.id);
  if (v.kind === "guest") return [];
  if (v.kind !== "member" || v.role === "owner" || v.role === "admin") return all;
  const mine = new Set(db.work.spaceMembers.where(orgId, "userId", v.userId).map((m) => m.spaceId));
  return all.filter((s) => !s.private || mine.has(s.id));
}

/** A folder the viewer is kept out of reads as missing. */
export function mustFolder(orgId: number, v: Viewer, folderId: number) {
  if (lockedFolders(orgId, v).has(folderId)) throw new TRPCError({ code: "NOT_FOUND", message: "That folder isn't in this workspace." });
}

/** A whiteboard or form filed in a folder the viewer is kept out of reads as missing. */
export function mustItem(orgId: number, v: Viewer, kind: "board" | "form", id: number) {
  const row = kind === "board" ? db.work.boards.get(orgId, id) : db.work.forms.get(orgId, id);
  if (row?.folderId) mustFolder(orgId, v, row.folderId);
}

/** For the Space form: every Space with who is on it, and the teammates who could be added. */
export async function manage(orgId: number) {
  const members = await db.listMembers(orgId);
  const rows = db.work.spaceMembers.all(orgId);
  return {
    colors: COLORS,
    spaces: db.work.spaces
      .all(orgId)
      .sort((a, b) => a.sort - b.sort || a.id - b.id)
      .map((s) => ({ id: s.id, name: s.name, color: s.color, private: s.private, userIds: rows.filter((r) => r.spaceId === s.id).map((r) => r.userId) })),
    // Owners and admins always see every Space, so they are not picked.
    people: members.filter((m) => m.role !== "owner" && m.role !== "admin").map((m) => ({ id: m.userId, name: m.name || m.email })),
  };
}

export async function save(orgId: number, input: { id?: number; name: string; color: string; private: boolean; userIds: number[] }, by: string) {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new TRPCError({ code: "BAD_REQUEST", message: "Name the Space." });
  const color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : COLORS[0];
  let space;
  if (input.id) {
    space = db.work.spaces.update(orgId, input.id, { name, color, private: input.private });
    if (!space) throw new TRPCError({ code: "NOT_FOUND", message: "That Space isn't in this workspace." });
  } else {
    space = db.work.spaces.insert({ organizationId: orgId, name, color, private: input.private, sort: db.work.spaces.all(orgId).length, createdBy: by });
  }
  // Only people on this workspace can be added.
  const team = new Set((await db.listMembers(orgId)).map((m) => m.userId));
  const want = new Set(input.private ? input.userIds.filter((id) => team.has(id)) : []);
  const have = db.work.spaceMembers.where(orgId, "spaceId", space.id);
  for (const h of have) if (!want.has(h.userId)) db.work.spaceMembers.remove(orgId, h.id);
  for (const id of Array.from(want)) if (!have.some((h) => h.userId === id)) db.work.spaceMembers.insert({ organizationId: orgId, spaceId: space.id, userId: id });
  return space;
}

/** Removes a Space. Its folders move to the workspace's own Space; nothing in them is deleted. */
export function remove(orgId: number, id: number) {
  if (!db.work.spaces.get(orgId, id)) throw new TRPCError({ code: "NOT_FOUND", message: "That Space isn't in this workspace." });
  for (const f of db.work.folders.where(orgId, "spaceId", id)) db.work.folders.update(orgId, f.id, { spaceId: null });
  for (const m of db.work.spaceMembers.where(orgId, "spaceId", id)) db.work.spaceMembers.remove(orgId, m.id);
  db.work.spaces.remove(orgId, id);
}

export function moveFolder(orgId: number, folderId: number, spaceId: number | null) {
  if (!db.work.folders.get(orgId, folderId)) throw new TRPCError({ code: "NOT_FOUND", message: "That folder isn't in this workspace." });
  if (spaceId !== null && !db.work.spaces.get(orgId, spaceId)) throw new TRPCError({ code: "NOT_FOUND", message: "That Space isn't in this workspace." });
  return db.work.folders.update(orgId, folderId, { spaceId })!;
}
