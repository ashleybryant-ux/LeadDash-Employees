import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ROSTER, CLIENT_INFO_KINDS, onTeam, GUIDELINE_LABELS, BASE_RULES } from "./employees/roster";
import { PARTNER_KINDS, BIOS } from "./employees/bench";
import { PARTNER_TEAM } from "./ehrTeam";

/**
 * Tanya, the receptionist (2026-11-28): the sixth employee on a Group Partner
 * practice's team. A practice has her and nobody else does; she works under
 * the BAA like the others who meet clients; and in chat she never claims a
 * call she has no record of, or that callers hear something she cannot yet
 * put on the phone.
 */
describe("Tanya, the receptionist", () => {
  const tanya = ROSTER.find((r) => r.kind === "receptionist")!;

  it("is on the roster with her name and job title, for practices only", () => {
    expect(tanya).toMatchObject({ name: "Tanya", roleTitle: "Receptionist", department: "Client care" });
    expect(onTeam("receptionist", "healthcare")).toBe(true);
    expect(onTeam("receptionist", "business")).toBe(false);
    expect(onTeam("receptionist", "nonprofit")).toBe(false);
    expect(CLIENT_INFO_KINDS).toContain("receptionist");
    expect(GUIDELINE_LABELS.receptionist.focus).toBe("What callers should hear");
    // The screens keep their own copy of who works with client information: the two lists agree.
    const meta = fs.readFileSync(path.join(__dirname, "..", "client", "src", "ld", "meta.ts"), "utf8");
    const onScreen = (meta.match(/export const CLIENT_INFO_KINDS: Kind\[\] = \[([^\]]+)\]/) || [])[1].replace(/["\s]/g, "").split(",").sort();
    expect(onScreen).toEqual(CLIENT_INFO_KINDS.slice().sort());
  });

  it("has a seat on Your LeadDash team, right after billing, with a bio and a portrait", () => {
    expect(PARTNER_KINDS).toContain("receptionist");
    expect(PARTNER_TEAM.map((p) => p.kind)).toEqual(["coo", "cfo", "billing", "receptionist", "inbox", "leads", "compliance", "hiring", "growth", "projects"]);
    expect(BIOS.receptionist!.pitch[0]).toMatch(/^Hi, I'm Tanya\./);
    expect(fs.existsSync(path.join(__dirname, "..", "client", "public", "avatars", "receptionist.webp"))).toBe(true);
  });

  it("promises nothing clinical, no amounts, and nothing she cannot do yet", () => {
    const words = [tanya.description, ...tanya.capabilities, ...BIOS.receptionist!.pitch, ...BIOS.receptionist!.support].join(" ");
    expect(words).not.toMatch(/[–—]/);
    expect(words).toMatch(/automated assistant/);
    expect(words).toMatch(/date of birth/);
    const chat = fs.readFileSync(path.join(__dirname, "employees", "chat.ts"), "utf8");
    const talk = chat.slice(chat.indexOf("TALK_BY_KIND.receptionist = `"), chat.indexOf("TALK_BY_KIND.compliance = `"));
    expect(talk).toMatch(/never say how many calls you took/);
    expect(talk).toMatch(/never say that callers hear it now/);
    expect(talk).toMatch(/never tell a caller whether someone is a client/);
    expect(talk).toMatch(/Yes, add it; Change it; Not now/);
    expect(talk).not.toMatch(/[–—]/);
    expect(BASE_RULES).toMatch(/Never use em dashes/);
  });
});
