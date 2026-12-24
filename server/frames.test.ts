import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EHR_FRAMES, frameHeader } from "./_core/frames";

/** Which pages may be shown in a frame, and by whom. */
describe("Who may frame a page", () => {
  it("lets LeadDash EHR's own addresses frame Project Management and the sign-in that leads to it, and nothing wider", () => {
    expect(frameHeader("/projects")).toEqual(["Content-Security-Policy", EHR_FRAMES]);
    expect(frameHeader("/from-ehr")).toEqual(["Content-Security-Policy", EHR_FRAMES]);
    expect(EHR_FRAMES).toBe("frame-ancestors 'self' https://ehr.leaddash.io https://app.leaddash.io");
    expect(EHR_FRAMES).not.toContain("*");
  });

  it("still refuses a frame everywhere else", () => {
    for (const p of ["/", "/chats", "/team", "/account", "/approvals", "/projects/anything", "/brain", "/api/trpc/auth.me"]) expect(frameHeader(p)).toEqual(["X-Frame-Options", "DENY"]);
    expect(frameHeader("/files/1/a.pdf")).toEqual(["Content-Security-Policy", EHR_FRAMES]);
    expect(frameHeader("/studio")[0]).toBe("Content-Security-Policy");
  });

  it("the embedded view hides the rail and keeps the Project Management menu, and only inside a frame opened with embed=ehr", () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    const embed = read("client/src/ld/embed.ts");
    expect(embed).toContain("window.self !== window.top");
    expect(embed).toContain('get("embed") === "ehr"');
    const css = read("client/src/ld/theme.css");
    expect(css).toContain("html.ld-embed .ld-rail");
    // The Project Management menu stays down the side on every screen; only a narrow frame falls back to the tabs and the drawer.
    expect(css).not.toContain("html.ld-embed .gp-ptree { display: none; }");
    expect(css).toContain("@media (min-width: 761px) { html.ld-embed .pe-tabs { display: none; } }");
    // LeadDash EHR's sign-in lands on Project Management as the embedded view, for the workspace the pass names.
    expect(read("server/ehrLink.ts")).toContain("res.redirect(`/projects?org=${org.id}&embed=ehr${String(req.query.tab || \"\") === \"1\" ? \"&alone=1\" : \"\"}`)");
    // A tab LeadDash EHR opened by itself is the same view, and only when this server marked it so.
    expect(embed).toContain('q.get("embed") === "ehr" && q.get("alone") === "1"');
  });
});
