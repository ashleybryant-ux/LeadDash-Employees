import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { badgeLabel, plainTitle, titleWithCount, unreadCount } from "@shared/tabBadge";

/**
 * Unread team chat on the browser tab and the app icon: the count in front of
 * the tab title, a red dot on the tab icon, and the same count on the app
 * icon. Team chat only, and all of it clears when the messages are read.
 */
describe("unread team chat on the tab", () => {
  it("puts the count in front of the tab title", () => {
    expect(titleWithCount("LeadDash Employees", 2)).toBe("(2) LeadDash Employees");
    expect(titleWithCount("LeadDash Employees", 1)).toBe("(1) LeadDash Employees");
  });

  it("shows no count when everything is read", () => {
    expect(titleWithCount("LeadDash Employees", 0)).toBe("LeadDash Employees");
    expect(titleWithCount("(4) LeadDash Employees", 0)).toBe("LeadDash Employees");
  });

  it("replaces an old count and never stacks two", () => {
    expect(titleWithCount("(2) LeadDash Employees", 5)).toBe("(5) LeadDash Employees");
    expect(titleWithCount("(99+) LeadDash Employees", 3)).toBe("(3) LeadDash Employees");
    expect(plainTitle("(12) LeadDash Employees")).toBe("LeadDash Employees");
  });

  it("stops at 99+ so the title stays short", () => {
    expect(badgeLabel(99)).toBe("99");
    expect(badgeLabel(100)).toBe("99+");
    expect(titleWithCount("LeadDash Employees", 250)).toBe("(99+) LeadDash Employees");
  });

  it("reads anything that is not a real count as nothing unread", () => {
    [undefined, null, "", "x", -3, 0, Number.NaN].forEach((v) => {
      expect(unreadCount(v)).toBe(0);
      expect(badgeLabel(v)).toBe("");
    });
    expect(unreadCount(2.9)).toBe(2);
  });

  it("leaves a title alone when brackets are part of its name", () => {
    expect(plainTitle("Notes (draft)")).toBe("Notes (draft)");
    expect(titleWithCount("Notes (draft)", 2)).toBe("(2) Notes (draft)");
  });

  it("is mounted once for a signed-in person and counts team chat only", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const app = fs.readFileSync(path.join(root, "client/src/App.tsx"), "utf8");
    expect(app.match(/<TabBadge \/>/g)?.length).toBe(1);
    expect(app.indexOf("<TabBadge />")).toBeGreaterThan(app.indexOf("if (!user) return <SignIn />"));
    const badge = fs.readFileSync(path.join(root, "client/src/ld/TabBadge.tsx"), "utf8");
    expect(badge).toContain("useUnreadElsewhere()");
    expect(badge).not.toMatch(/approval|employeeChat|Notification\.requestPermission/i);
    expect(badge).toContain("setAppBadge");
    expect(badge).toContain("clearAppBadge");
    expect(badge).not.toMatch(/[–—]/);
  });
});
