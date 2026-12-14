import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import { sha256 } from "./_core/crypto";
import { SESSION_COOKIE } from "../shared/const";
import { registerUploads } from "./uploads";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(() => {
  const app = express();
  registerUploads(app);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("Training: a lesson video uploaded from the course editor (2026-12-13)", () => {
  it("keeps an admin's video in this workspace, and turns away other files and people who are not admins", async () => {
    const { orgId, owner } = await makeWorkspace("training-video");
    const staff = await makeUser("learner@training-video.test", "user", "Casey Learner");
    await db.addOrganizationMember({ organizationId: orgId, userId: staff.id, role: "chat" });
    await db.createSession(owner.id, sha256("tv-owner"), new Date(Date.now() + 3600_000), null);
    await db.createSession(staff.id, sha256("tv-staff"), new Date(Date.now() + 3600_000), null);
    const send = (who: string, name: string, body: Buffer, type: string) =>
      fetch(`${base}/api/upload/training_video?organizationId=${orgId}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${who}`, "content-type": type }, body });

    const ok = await send("tv-owner", "Welcome.mp4", Buffer.from("not a real video, only bytes"), "video/mp4");
    expect(ok.status).toBe(200);
    expect((await ok.json()).url).toMatch(new RegExp(`^/files/org-${orgId}/training/.+\\.mp4$`));

    expect((await send("tv-owner", "notes.pdf", Buffer.from("x"), "application/pdf")).status).toBe(400);
    expect((await send("tv-owner", "empty.mp4", Buffer.alloc(0), "video/mp4")).status).toBe(400);
    const no = await send("tv-staff", "Welcome.mp4", Buffer.from("bytes"), "video/mp4");
    expect(no.status).toBe(403);
    expect((await no.json()).error).toMatch(/workspace admin/);
  });
});
