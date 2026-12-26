import { describe, expect, it } from "vitest";
import { aboutPage, ehrMailPage, ehrMailPrivacyPage, privacyPage, termsPage } from "./public-pages";

describe("public pages", () => {
  it("About names the app, says what it does, explains the Google access and links the privacy policy", () => {
    const html = aboutPage();
    expect(html).toContain("LeadDash Employees");
    expect(html).toContain("gmail.send");
    expect(html).toContain("calendar.events");
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });

  it("Privacy carries Google's Limited Use statement", () => {
    expect(privacyPage()).toContain("will adhere to the <a href=\"https://developers.google.com/terms/api-services-user-data-policy\">Google API Services User Data Policy</a>, including the Limited Use requirements");
  });

  it("About names the app in its main heading and links to the sign-in screen", () => {
    const html = aboutPage();
    expect(html).toContain("<h1>LeadDash Employees</h1>");
    expect(html).toContain('href="/signin"');
  });

  it("Terms name the company and Oklahoma law", () => {
    const html = termsPage();
    expect(html).toContain("LeadDash Marketing LLC");
    expect(html).toContain("State of Oklahoma");
  });

  it("LeadDash EHR's mail pages name the app, the permissions asked for, and their own privacy policy", () => {
    const home = ehrMailPage();
    expect(home).toContain("<h1>LeadDash EHR</h1>");
    expect(home).toContain("gmail.modify");
    expect(home).toContain("calendar.events");
    expect(home).toContain('href="/ehr-mail/privacy"');
    expect(home).not.toContain("LeadDash Employees");
    const privacy = ehrMailPrivacyPage();
    expect(privacy).toContain("including the Limited Use requirements");
    expect(privacy).toContain("every email kept from that mailbox is deleted");
    // It reads mail, so it must never carry the other app's "we never read your inbox" line.
    expect(privacy).not.toContain("do not read");
    expect(home + privacy).not.toMatch(/[\u2013\u2014]/);
  });

  it("the Employees pages keep their own name and links", () => {
    const html = privacyPage();
    expect(html).toContain("LeadDash Employees</a>");
    expect(html).toContain('href="/terms"');
    expect(html).not.toContain("/ehr-mail");
  });
});
