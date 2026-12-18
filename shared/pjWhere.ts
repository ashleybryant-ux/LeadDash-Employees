/**
 * Project Management keeps what is open (a list, a folder, a doc) while the
 * person moves around. These places belong to one workspace, so they cannot
 * stay open when the workspace changes.
 */
const OWN = ["list", "folder", "doc", "board", "form", "portfolio"];

/** True when the open place belongs to one workspace: a list, folder, doc, whiteboard, form, portfolio, or one dashboard. */
export function belongsToWorkspace(where: { scope: string; id?: number }) {
  return OWN.includes(where.scope) || (where.scope === "dash" && !!where.id);
}

/**
 * True when the workspace just changed and the page is still showing a place
 * from the workspace that was left. False on the first load, when the place
 * was picked together with the change (opening something under Other
 * Workspaces), and when the page was opened by a link that names its workspace.
 */
export function leftBehind(wasOrg: number, nowOrg: number, wasWhere: { scope: string; id?: number }, nowWhere: { scope: string; id?: number }, fromLink: boolean) {
  if (!wasOrg || !nowOrg || wasOrg === nowOrg) return false;
  if (fromLink) return false;
  if (wasWhere !== nowWhere) return false;
  return belongsToWorkspace(nowWhere);
}
