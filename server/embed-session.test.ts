import { describe, expect, it } from "vitest";
import { makeUser } from "./test/helpers";
import * as db from "./db";
import { authenticateRequest } from "./_core/context";
import { sha256 } from "./_core/crypto";
import { EMBED_HEADER, EMBED_SESSION_COOKIE, SESSION_COOKIE } from "@shared/const";

/**
 * Project Management framed inside LeadDash EHR holds a sign-in of its own
 * (2026-12-24). Opening a practice's Projects and tasks used to replace the
 * app's own sign-in in the same browser, so the owner found herself in
 * another workspace as another person.
 */
describe("the framed sign-in is kept apart from the app's own", () => {
  const req = (cookies: Record<string, string>, framed = false) => ({ headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; "), ...(framed ? { [EMBED_HEADER]: "ehr" } : {}) } }) as never;
  const session = async (userId: number, token: string) => db.createSession(userId, sha256(token), new Date(Date.now() + 86400_000), null);

  it("answers the app as its own person and the frame as the frame's", async () => {
    const own = await makeUser("own@embed-session.test", "user", "Olive Own");
    const staff = await makeUser("staff@embed-session.test", "user", "Sam Staff");
    await session(own.id, "own-token-1");
    await session(staff.id, "frame-token-1");
    const both = { [SESSION_COOKIE]: "own-token-1", [EMBED_SESSION_COOKIE]: "frame-token-1" };
    expect((await authenticateRequest(req(both))).user?.id).toBe(own.id);
    expect((await authenticateRequest(req(both, true))).user?.id).toBe(staff.id);
    // The frame never falls back to the app's sign-in.
    expect((await authenticateRequest(req({ [SESSION_COOKIE]: "own-token-1" }, true))).user).toBeNull();
    // With no sign-in of its own, a request from the frame's browser is the frame's person (a file it asks for).
    expect((await authenticateRequest(req({ [EMBED_SESSION_COOKIE]: "frame-token-1" }))).user?.id).toBe(staff.id);
    expect((await authenticateRequest(req({}))).user).toBeNull();
  });

  it("starts the frame's sign-in for Projects and tasks and the app's for everything else", async () => {
    const src = (await import("node:fs")).readFileSync("server/ehrLink.ts", "utf8");
    expect(src).toContain('await startSession(user.id, req, res, { embed: String(req.query.to || "") === "projects" });');
    const tenant = (await import("node:fs")).readFileSync("client/src/contexts/TenantContext.tsx", "utf8");
    expect(tenant).toContain("isEmbed() ? sessionStorage : localStorage");
    expect(tenant).not.toContain("localStorage.setItem(STORAGE_KEY");
  });
});
