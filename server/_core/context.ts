import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { parse as parseCookies } from "cookie";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { EMBED_HEADER, EMBED_SESSION_COOKIE, SESSION_COOKIE } from "@shared/const";
import { sha256 } from "./crypto";
import { ENV } from "./env";
import { isReviewUser, reviewCanSignIn, sweepExpired } from "../review";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
  sessionTokenHash?: string | null;
};

/**
 * Who is asking. Project Management framed inside LeadDash EHR holds its own sign-in (EMBED_SESSION_COOKIE) and says
 * so with a header: it is then that sign-in and never the app's own, so the frame cannot act as whoever is signed in
 * to the app in the same browser, and the app cannot be taken over by the frame. A request without the header is
 * the app's own sign-in; only when there is none does the frame's count (a file the frame asks for without the header).
 */
export async function authenticateRequest(req: CreateExpressContextOptions["req"]) {
  const cookies = parseCookies(req.headers.cookie ?? "");
  const framed = String(req.headers[EMBED_HEADER] || "") === "ehr";
  if (framed) return authenticateToken(cookies[EMBED_SESSION_COOKIE]);
  const own = await authenticateToken(cookies[SESSION_COOKIE]);
  return own.user || !cookies[EMBED_SESSION_COOKIE] ? own : authenticateToken(cookies[EMBED_SESSION_COOKIE]);
}

async function authenticateToken(token: string | undefined): Promise<{ user: User | null; tokenHash: string | null }> {
  if (!token) return { user: null, tokenHash: null };
  const tokenHash = sha256(token);
  const session = await db.getSessionByTokenHash(tokenHash);
  if (!session) return { user: null, tokenHash: null };
  let user = await db.getUserById(session.userId);
  // Someone taken off ADMIN_EMAILS loses staff access on their next request.
  if (user && user.role === "admin" && !ENV.adminEmails.includes(user.email.toLowerCase())) {
    user = await db.updateUser(user.id, { role: "user" });
    if (user && (await db.countMembershipsForUser(user.id)) === 0) {
      await db.revokeSessionsForUser(user.id);
      return { user: null, tokenHash: null };
    }
  }
  // The app reviewer is signed out the moment review access is off or past its end date.
  if (user && isReviewUser(user)) {
    await sweepExpired();
    if (!reviewCanSignIn(user.email)) {
      await db.revokeSessionsForUser(user.id);
      return { user: null, tokenHash: null };
    }
  }
  return { user, tokenHash: user ? tokenHash : null };
}

export async function createContext(opts: CreateExpressContextOptions): Promise<TrpcContext> {
  let user: User | null = null;
  let sessionTokenHash: string | null = null;
  try {
    const result = await authenticateRequest(opts.req);
    user = result.user;
    sessionTokenHash = result.tokenHash;
  } catch (error) {
    console.error("[auth] session lookup failed:", error);
  }
  return { req: opts.req, res: opts.res, user, sessionTokenHash };
}
