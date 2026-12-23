import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Opened from LeadDash EHR, the address carries ?org=<id>. It picks the
 * workspace once. Left in the address, it put that workspace back every time
 * another one was picked, so the switcher looked like it did nothing.
 */
describe("Workspace switcher after opening from LeadDash EHR", () => {
  it("uses the workspace in the address once, then takes it out of the address", () => {
    const app = fs.readFileSync(path.join(__dirname, "..", "client/src/App.tsx"), "utf8");
    const at = app.indexOf('q.get("org")');
    expect(at).toBeGreaterThan(0);
    const effect = app.slice(at, app.indexOf("}, [organizations, currentOrgId, switchOrganization]);", at));
    expect(effect).toContain("switchOrganization(wanted)");
    expect(effect).toContain('q.delete("org")');
    expect(effect).toContain("window.history.replaceState");
    // The rest of the address (a page or a task) is kept.
    expect(effect).toContain("q.toString()");
  });
});
