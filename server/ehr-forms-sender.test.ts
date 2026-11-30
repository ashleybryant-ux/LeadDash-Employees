import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/* The owner asked an employee who sent a payment plan agreement, and the answer was that forms keep only the date
   (Nov 29, 2026). LeadDash EHR now says who sent each form, and the employees are told to answer from it. */
describe("who sent a form", () => {
  const src = readFileSync(join(__dirname, "ehr.ts"), "utf8");
  it("tells the employee that each form says who sent it", () => {
    expect(src).toMatch(/forms: paperwork sent, the day it was sent, sentBy \(who sent it/);
    expect(src).toMatch(/When asked who sent a form, answer from sentBy/);
  });
  it("still never includes the answers, and uses no long dashes", () => {
    expect(src).toMatch(/The answers themselves are never included\./);
    const line = src.split("\n").find((l) => l.startsWith("forms: paperwork sent")) || "";
    expect(/[–—]/.test(line)).toBe(false);
  });
});
