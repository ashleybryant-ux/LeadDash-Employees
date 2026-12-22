import { describe, expect, it } from "vitest";
import { caller, makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as team from "./team";
import { pingsFor } from "./notify";

describe("A message typed in LeadDash EHR's Team chat", () => {
  it("pops up in this app for the people it reaches, in any workspace they have open, without the words", async () => {
    const ws = await makeWorkspace("ehr-ping");
    const dana = await makeUser("dana@ehr-ping.test", "user", "Dana Ruiz");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
    // The owner opens Team chat once, so they are on the team.
    await caller(ws.owner).teamChat.channels({ organizationId: ws.orgId });
    const before = pingsFor(ws.owner.id, 0).pings.length;
    await team.send(ws.orgId, { id: dana.id, name: "Dana Ruiz" }, "everyone", "Call the client back about Friday at 3.", [], { byEhr: true });
    const got = pingsFor(ws.owner.id, 0).pings.slice(before);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ orgId: ws.orgId, event: "team_message", title: "Dana Ruiz", url: "/chats/team/everyone" });
    expect(got[0].body).toMatch(/^New message in #/);
    expect(JSON.stringify(got[0])).not.toMatch(/Friday|client back/);
    // The writer gets none, and neither does anyone outside the workspace.
    expect(pingsFor(dana.id, 0).pings.filter((p) => p.title === "Dana Ruiz")).toHaveLength(0);
    const other = await makeWorkspace("ehr-ping-other");
    expect(pingsFor(other.owner.id, 0).pings.filter((p) => p.orgId === ws.orgId)).toHaveLength(0);
  });

  it("stays quiet for a workspace that is only LeadDash EHR's Team chat", async () => {
    const ws = await makeWorkspace("ehr-ping-chat");
    const dana = await makeUser("dana@ehr-ping-chat.test", "user", "Dana Ruiz");
    await db.addOrganizationMember({ organizationId: ws.orgId, userId: dana.id, role: "member" });
    await caller(ws.owner).teamChat.channels({ organizationId: ws.orgId });
    await db.updateOrganization(ws.orgId, { chatOnly: true } as never);
    const before = pingsFor(ws.owner.id, 0).pings.length;
    await team.send(ws.orgId, { id: dana.id, name: "Dana Ruiz" }, "everyone", "Hello", [], { byEhr: true });
    expect(pingsFor(ws.owner.id, 0).pings.length).toBe(before);
  });
});
