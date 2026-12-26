import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeUser, makeWorkspace } from "./test/helpers";
import * as db from "./db";
import * as inbox from "./employees/inbox";
import * as outlook from "./employees/outlook";
import * as desk from "./employees/desk";

/* Microsoft and Google, stood in for: nothing in these tests reaches the network. */
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const idToken = (tid: string) => `x.${b64(JSON.stringify({ tid }))}.y`;
const OUT: Record<string, { name: string; address: string; subject: string; body: string; categories?: string[] }> = {
  o1: { name: "Lena Brooks", address: "lena@mercy.example", subject: "Teams call about the school contract", body: "Could we talk for 30 minutes next week? OUTLOOK-SECRET-BODY" },
  o2: { name: "Small Business Weekly", address: "news@weekly.example", subject: "Five tax moves", body: "Read our newsletter." },
  o3: { name: "A Friend", address: "friend@home.example", subject: "Dinner", body: "Saturday?", categories: ["Personal"] },
};
let net: { calls: { url: string; method: string; body: any }[]; tid: string; email: string; scope: string; refresh: string; gmail: string[]; older?: { gmail: string[]; outlook: string[] } };

function stub() {
  net = { calls: [], tid: "11111111-2222-3333-4444-555555555555", email: "Ashley@YourClinic.org", scope: "openid email User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite", refresh: "MS-REFRESH-ONE", gmail: ["m1"] };
  vi.stubGlobal("fetch", async (url: any, init: any = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    let body: any = init.body;
    try {
      body = JSON.parse(init.body);
    } catch {
      /* a form */
    }
    net.calls.push({ url: u, method, body });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status });
    // Microsoft
    if (u.includes("login.microsoftonline.com") && u.endsWith("/token")) return json({ access_token: "ms-at", refresh_token: net.refresh, expires_in: 3600, scope: net.scope, id_token: idToken(net.tid) });
    if (u.includes("graph.microsoft.com")) {
      if (u.includes("/me?")) return json({ mail: net.email, userPrincipalName: net.email });
      // A second page of older mail, handed out only when the test sets one.
      if (u.includes("skiptoken=OLDER")) return json({ value: (net.older?.outlook ?? []).map((id) => ({ id, conversationId: `c-${id}`, internetMessageId: `<${id}@out.example>`, subject: "An old thread", from: { emailAddress: { name: "Old Sender", address: "old@years.example" } }, receivedDateTime: "2024-03-01T15:00:00Z", body: { contentType: "text", content: "From long ago." }, categories: [] })) });
      if (u.includes("/mailFolders/inbox/messages")) return json({ ...(net.older ? { "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$skiptoken=OLDER" } : {}), value: Object.entries(OUT).map(([id, m]) => ({ id, conversationId: `c-${id}`, internetMessageId: `<${id}@out.example>`, subject: m.subject, from: { emailAddress: { name: m.name, address: m.address } }, receivedDateTime: new Date(Date.now() - 3600_000).toISOString(), body: { contentType: "text", content: m.body }, categories: m.categories ?? [] })) });
      if (/\/childFolders/.test(u)) return method === "POST" ? json({ id: `F_${body.displayName}` }) : json({ value: [] });
      if (/\/me\/mailFolders(\?|$)/.test(u)) return method === "POST" ? json({ id: "F_Avery" }) : json({ value: [] });
      if (/\/messages\/o\d\/(move|reply)$/.test(u) || u.endsWith("/me/sendMail")) return new Response(null, { status: 202 });
      return new Response("{}", { status: 500 });
    }
    // Google
    if (u.includes("oauth2.googleapis.com/token")) return json({ access_token: "at", refresh_token: "G-REFRESH", expires_in: 3600 });
    if (u.includes("oauth2.googleapis.com/revoke")) return json({});
    if (u.endsWith("/profile")) return json({ emailAddress: "ashleyb@leaddash.io" });
    if (u.includes("/labels")) return method === "POST" ? json({ id: `L_${body.name}` }) : json({ labels: [] });
    if (u.includes("/messages/send")) return json({ id: "sent1" });
    if (/\/messages\/m\d\/modify/.test(u)) return json({});
    if (u.includes("/messages?") && u.includes("pageToken=OLDER")) return json({ messages: (net.older?.gmail ?? []).map((id) => ({ id })) });
    if (u.includes("/messages?")) return json({ messages: net.gmail.map((id) => ({ id })), ...(net.older ? { nextPageToken: "OLDER" } : {}) });
    if (/\/messages\/m9\?/.test(u)) return json({ id: "m9", threadId: "t-m9", internalDate: String(Date.parse("2024-03-01T15:00:00Z")), snippet: "", payload: { headers: [{ name: "From", value: "Old Friend <old@years.example>" }, { name: "Subject", value: "From two years ago" }, { name: "Message-ID", value: "<m9@mail.example>" }], mimeType: "text/plain", body: { data: b64("Still waiting on an answer.") } } });
    if (/\/messages\/m1\?/.test(u)) return json({ id: "m1", threadId: "t-m1", internalDate: String(Date.now() - 7200_000), snippet: "", payload: { headers: [{ name: "From", value: "Dana Whitfield <dana@client.example>" }, { name: "Subject", value: "Referral" }, { name: "Message-ID", value: "<m1@mail.example>" }], mimeType: "text/plain", body: { data: b64("Do you have an intake slot?") } } });
    return new Response("{}", { status: 500 });
  });
}

async function mockSorter() {
  const llm = await import("./_core/llm");
  return vi.spyOn(llm, "generateJson").mockImplementation(async (opts: any) => {
    if (opts.schemaName !== "inbox_sort") return {} as any;
    if (/Weekly/.test(opts.prompt)) return { kind: "newsletter", why: "", reply: "", confirmation: false } as any;
    return { kind: "person", why: "Wants a time to talk.", reply: "Happy to talk.\n\nOwner", confirmation: false } as any;
  });
}

/** The return address, called the way Express would. */
function comeBack(query: Record<string, string>) {
  let handler: any;
  outlook.registerOutlook({ get: (_p: string, h: any) => (handler = h) } as any);
  const out = { to: "", status: 200, text: "" };
  const res: any = { redirect: (u: string) => (out.to = u), status: (c: number) => ((out.status = c), res), type: () => res, send: (t: string) => (out.text = t) };
  return handler({ query }, res).then(() => out);
}
const BACK = "https://ehr.leaddash.io/partner";
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
async function connectOutlook(orgId: number, user: { id: number; email: string | null }) {
  const url = outlook.startFromEhr(orgId, user, BACK);
  const back = await comeBack({ state: stateOf(url), code: "the-code" });
  const key = new URL(back.to).searchParams.get("outlook")!;
  const row = await outlook.finishFromEhr(orgId, user.id, key);
  // The first look starts on connect: wait for it, so no test leaves one running.
  await inbox.read(orgId);
  return row;
}

beforeEach(() => {
  process.env.GOOGLE_INBOX_CLIENT_ID = "inbox-client";
  process.env.GOOGLE_INBOX_CLIENT_SECRET = "inbox-secret";
  process.env.MICROSOFT_CLIENT_ID = "ms-client";
  process.env.MICROSOFT_CLIENT_SECRET = "ms-secret-value";
  stub();
});
afterEach(() => {
  for (const k of ["GOOGLE_INBOX_CLIENT_ID", "GOOGLE_INBOX_CLIENT_SECRET", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"]) delete process.env[k];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Avery's Outlook mailbox", () => {
  it("connects from LeadDash EHR: mail is asked for, only the person who started it can claim it, and the token is never kept in the clear", async () => {
    const w = await makeWorkspace("outlook1");
    await mockSorter();
    const url = outlook.startFromEhr(w.orgId, w.owner, BACK);
    const q = new URL(url).searchParams;
    expect(url.startsWith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?")).toBe(true);
    expect(q.get("scope")).toBe("openid email offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite");
    expect(q.get("redirect_uri")!.endsWith("/api/oauth/outlook/callback")).toBe(true);
    // Only LeadDash EHR's own pages are returned to.
    expect(() => outlook.startFromEhr(w.orgId, w.owner, "https://evil.example/partner")).toThrow("no-page");

    const back = await comeBack({ state: q.get("state")!, code: "the-code" });
    const landed = new URL(back.to);
    expect(landed.origin + landed.pathname).toBe(BACK);
    const key = landed.searchParams.get("outlook")!;
    expect(key.length).toBeGreaterThan(20);
    expect(inbox.outlookOf(w.orgId)).toBeNull();
    // A state is used once.
    expect((await comeBack({ state: q.get("state")!, code: "the-code" })).status).toBe(400);

    const other = await makeUser("outlook1-other");
    await expect(outlook.finishFromEhr(w.orgId, other.id, key)).rejects.toThrow("not-yours");
    await expect(outlook.finishFromEhr(w.orgId, w.owner.id, key)).rejects.toThrow("gone");

    const row = await connectOutlook(w.orgId, w.owner);
    expect(row.kind).toBe("microsoft");
    expect(row.email).toBe("ashley@yourclinic.org");
    expect(String(row.secretsEncrypted)).not.toContain("MS-REFRESH-ONE");
    expect(JSON.stringify(db.listAccountLinks(w.orgId, "inbox"))).not.toContain("ms-at");
    // Gmail is a different mailbox: none is connected here.
    expect(inbox.linkOf(w.orgId)).toBeNull();
    expect(inbox.mayUse(w.orgId, w.owner.id)).toBe(true);
    expect(inbox.mayUse(w.orgId, other.id)).toBe(false);
  });

  it("refuses a free outlook.com mailbox, a sign-in without mail, and a person who backed out", async () => {
    const w = await makeWorkspace("outlook2");
    net.tid = "9188040d-6c67-4c5b-b112-36a304b66dad";
    let back = await comeBack({ state: stateOf(outlook.startFromEhr(w.orgId, w.owner, BACK)), code: "c" });
    expect(new URL(back.to).searchParams.get("outlookError")).toBe("free");
    net.tid = "11111111-2222-3333-4444-555555555555";
    net.email = "someone@hotmail.com";
    back = await comeBack({ state: stateOf(outlook.startFromEhr(w.orgId, w.owner, BACK)), code: "c" });
    expect(new URL(back.to).searchParams.get("outlookError")).toBe("free");
    net.email = "ashley@yourclinic.org";
    net.scope = "openid email User.Read Calendars.ReadWrite";
    back = await comeBack({ state: stateOf(outlook.startFromEhr(w.orgId, w.owner, BACK)), code: "c" });
    expect(new URL(back.to).searchParams.get("outlookError")).toBe("nomail");
    back = await comeBack({ state: stateOf(outlook.startFromEhr(w.orgId, w.owner, BACK)), error: "access_denied" });
    expect(new URL(back.to).searchParams.get("outlookError")).toBe("cancelled");
    back = await comeBack({ state: stateOf(outlook.startFromEhr(w.orgId, w.owner, BACK)), error: "access_denied", error_description: "AADSTS65001: needs admin" });
    expect(new URL(back.to).searchParams.get("outlookError")).toBe("admin");
    expect(inbox.outlookOf(w.orgId)).toBeNull();
  });

  it("reads Gmail and Outlook into one list, files Outlook mail into a folder, and answers from the mailbox the email came to", async () => {
    const w = await makeWorkspace("outlook3");
    await mockSorter();
    await inbox.finishConnect(w.orgId, "code", w.owner.id);
    await connectOutlook(w.orgId, w.owner);
    await inbox.read(w.orgId);
    const v = inbox.view(w.orgId, w.owner, "America/Chicago");
    expect(v.needs.map((m) => `${m.box}:${m.fromName}`).sort()).toEqual(["google:Dana Whitfield", "outlook:Lena Brooks"]);
    expect(v.filed.map((m) => `${m.box}:${m.label}`)).toEqual(["outlook:Newsletters"]);
    // Mail under the "never" category was not looked at.
    expect(JSON.stringify(v)).not.toContain("Dinner");
    // The body is kept encrypted.
    expect(JSON.stringify(db.inbox.list(w.orgId, "needs"))).not.toContain("OUTLOOK-SECRET-BODY");
    // Filed: the folder is made under Avery, and the email moved there.
    expect(net.calls.some((c) => c.method === "POST" && /\/me\/mailFolders$/.test(c.url) && c.body.displayName === "Avery")).toBe(true);
    expect(net.calls.some((c) => /\/messages\/o2\/move$/.test(c.url) && c.body.destinationId === "F_Newsletters")).toBe(true);
    // Nothing was sent by reading.
    expect(net.calls.some((c) => /\/reply$|\/sendMail$|\/messages\/send/.test(c.url))).toBe(false);

    const lena = v.needs.find((m) => m.box === "outlook")!;
    const dana = v.needs.find((m) => m.box === "google")!;
    await inbox.send(w.orgId, lena.id, "Owner");
    expect(net.calls.some((c) => /graph\.microsoft\.com.*\/messages\/o1\/reply$/.test(c.url) && /Happy to talk/.test(c.body.comment))).toBe(true);
    expect(net.calls.some((c) => c.url.includes("/messages/send"))).toBe(false);
    await inbox.send(w.orgId, dana.id, "Owner");
    expect(net.calls.filter((c) => c.url.includes("gmail.googleapis.com") && c.url.includes("/messages/send")).length).toBe(1);
    expect(net.calls.filter((c) => /\/reply$/.test(c.url)).length).toBe(1);
    // A second press does not send again.
    await inbox.send(w.orgId, lena.id, "Owner");
    expect(net.calls.filter((c) => /\/reply$/.test(c.url)).length).toBe(1);

    // A new email goes out from the mailbox asked for, else the one in Rules.
    expect((await inbox.compose(w.orgId, { to: "a@b.example", subject: "Hello", body: "Hi", from: "outlook" })).from).toBe("ashley@yourclinic.org");
    const sm = net.calls.find((c) => c.url.endsWith("/me/sendMail"))!;
    expect(sm.body.message.toRecipients).toEqual([{ emailAddress: { address: "a@b.example" } }]);
    expect((await inbox.compose(w.orgId, { to: "a@b.example", subject: "Hello", body: "Hi" })).from).toBe("ashleyb@leaddash.io");
    desk.saveRules(w.orgId, { inbox: { ...desk.rulesOf(w.orgId).inbox, from: "outlook" } });
    expect((await inbox.compose(w.orgId, { to: "a@b.example", subject: "Hello", body: "Hi" })).from).toBe("ashley@yourclinic.org");

    // Move back: to the Outlook Inbox, and that sender is not filed again.
    const news = inbox.view(w.orgId, w.owner, "America/Chicago").filed[0];
    await inbox.moveBack(w.orgId, news.id);
    expect(net.calls.some((c) => /\/messages\/o2\/move$/.test(c.url) && c.body.destinationId === "inbox")).toBe(true);
    expect(desk.rulesOf(w.orgId).inbox.keep).toContain("news@weekly.example");

    // Disconnect Outlook: its emails go, Gmail and its emails stay.
    await outlook.disconnect(w.orgId);
    expect(inbox.outlookOf(w.orgId)).toBeNull();
    expect(inbox.linkOf(w.orgId)?.email).toBe("ashleyb@leaddash.io");
    const left = [...db.inbox.list(w.orgId, "needs"), ...db.inbox.list(w.orgId, "done"), ...db.inbox.list(w.orgId, "filed")];
    expect(left.length).toBe(1);
    expect(left[0].fromName).toBe("Dana Whitfield");
  });

  it("is one person's inbox: nobody else can add a mailbox, and each practice has its own", async () => {
    const w = await makeWorkspace("outlook4");
    const b = await makeWorkspace("outlook4b");
    await mockSorter();
    await inbox.finishConnect(w.orgId, "code", w.owner.id);
    const other = await makeUser("outlook4-other");
    expect(() => outlook.startFromEhr(w.orgId, { id: other.id, email: other.email }, BACK)).toThrow("taken");
    await connectOutlook(w.orgId, w.owner);
    // The other way round: Outlook first, then someone else's Gmail is refused.
    await connectOutlook(b.orgId, b.owner);
    await expect(inbox.finishConnect(b.orgId, "code", other.id)).rejects.toThrow("taken");
    // A key from one practice does not connect in another.
    const url = outlook.startFromEhr(w.orgId, w.owner, BACK);
    const key = new URL((await comeBack({ state: stateOf(url), code: "c" })).to).searchParams.get("outlook")!;
    await expect(outlook.finishFromEhr(b.orgId, w.owner.id, key)).rejects.toThrow("not-yours");
    await inbox.read(w.orgId);
    expect(db.inbox.list(b.orgId, "needs").every((m) => m.organizationId === b.orgId)).toBe(true);
    expect(db.inbox.list(w.orgId, "needs").every((m) => m.organizationId === w.orgId)).toBe(true);
    expect(db.inbox.list(w.orgId, "needs").some((m) => m.fromName === "Lena Brooks")).toBe(true);
  });

  it("follows Rules: Google only leaves Outlook unread, Outlook only leaves Gmail unread, and a newer Microsoft sign-in is the one kept", async () => {
    const w = await makeWorkspace("outlook5");
    await mockSorter();
    await inbox.finishConnect(w.orgId, "code", w.owner.id);
    net.refresh = "MS-REFRESH-ONE";
    await connectOutlook(w.orgId, w.owner);
    // The first read happened on connect; start clean.
    db.inbox.clear(w.orgId, inbox.outlookOf(w.orgId)!.id);
    db.inbox.clear(w.orgId, inbox.linkOf(w.orgId)!.id);
    expect(inbox.cleanInbox({ scope: "nonsense" as any, from: "nonsense" as any })).toMatchObject({ scope: "both", from: "google" });
    desk.saveRules(w.orgId, { inbox: { ...desk.rulesOf(w.orgId).inbox, scope: "google" } });
    await inbox.read(w.orgId);
    expect(db.inbox.list(w.orgId, "needs").map((m) => m.fromName)).toEqual(["Dana Whitfield"]);
    db.inbox.clear(w.orgId, inbox.linkOf(w.orgId)!.id);
    desk.saveRules(w.orgId, { inbox: { ...desk.rulesOf(w.orgId).inbox, scope: "outlook" } });
    await inbox.read(w.orgId);
    expect(db.inbox.list(w.orgId, "needs").map((m) => m.fromName)).toEqual(["Lena Brooks"]);

    // Microsoft hands a new lasting sign-in with each fresh token.
    const link = inbox.outlookOf(w.orgId)!;
    const { decryptJson, encryptJson } = await import("./_core/crypto");
    db.updateAccountLink(link.id, w.orgId, { secretsEncrypted: encryptJson({ accessToken: "old", refreshToken: "MS-REFRESH-ONE", expiresAt: Date.now() - 1000 }) });
    net.refresh = "MS-REFRESH-TWO";
    expect(await outlook.tokenOf(inbox.outlookOf(w.orgId)!)).toBe("ms-at");
    expect(decryptJson<{ refreshToken: string }>(inbox.outlookOf(w.orgId)!.secretsEncrypted)?.refreshToken).toBe("MS-REFRESH-TWO");
  });

  it("has no date limit: mail of any age still in the Inbox is read, on the pages after the mail already read", async () => {
    const w = await makeWorkspace("outlook6");
    await mockSorter();
    await inbox.finishConnect(w.orgId, "code", w.owner.id);
    await connectOutlook(w.orgId, w.owner);
    await inbox.read(w.orgId);
    const lists = () => net.calls.filter((c) => c.method === "GET" && (/gmail\.googleapis\.com.*\/messages\?/.test(c.url) || c.url.includes("/mailFolders/inbox/messages")));
    // Neither mailbox is asked for a date range.
    expect(lists().length).toBeGreaterThan(0);
    expect(lists().some((c) => /newer_than|older_than|after%3A|receivedDateTime(%20|\+)ge|%24filter|\$filter/.test(c.url))).toBe(false);

    // Older mail sits on the next page, behind mail already read: the next look reaches it.
    net.older = { gmail: ["m9"], outlook: ["o9"] };
    await inbox.read(w.orgId);
    expect(net.calls.some((c) => c.url.includes("pageToken=OLDER"))).toBe(true);
    expect(net.calls.some((c) => c.url.includes("skiptoken=OLDER"))).toBe(true);
    const v = inbox.view(w.orgId, w.owner, "America/Chicago");
    expect(v.needs.map((m) => `${m.box}:${m.fromName}`).sort()).toEqual(["google:Dana Whitfield", "google:Old Friend", "outlook:Lena Brooks", "outlook:Old Sender"]);

    // Once everything is read, a look walks the pages, finds nothing new, and stops.
    const before = db.inbox.list(w.orgId, "needs").length;
    await inbox.read(w.orgId);
    expect(db.inbox.list(w.orgId, "needs").length).toBe(before);
  });
});
