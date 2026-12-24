export const SESSION_COOKIE = "ld_emp_session";
/**
 * The sign-in Project Management holds when it is shown inside LeadDash EHR (2026-12-24). It is kept apart from the
 * app's own sign-in, so opening Projects and tasks in LeadDash EHR never replaces who is signed in to this app in the
 * same browser. The framed page says it is the frame with the x-ld-embed header.
 */
export const EMBED_SESSION_COOKIE = "ld_emp_session_embed";
export const EMBED_HEADER = "x-ld-embed";
export const UNAUTHED_ERR_MSG = "Please sign in (10001)";
export const NOT_ADMIN_ERR_MSG = "You do not have required permission (10002)";
