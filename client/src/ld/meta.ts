/** Display facts about each employee job, shared by every screen. */

export type Kind = "coo" | "projects" | "grants" | "speaking" | "prospecting" | "outreach" | "leads" | "social" | "blog" | "website" | "video" | "inbox" | "hiring" | "developer" | "onboarding" | "platform" | "ads" | "billing" | "compliance" | "receptionist" | "cfo" | "growth" | "custom";

export const KIND_META: Record<Kind, { color: string; work: string | null; group: "Leadership" | "Revenue" | "Sales" | "Marketing" | "Operations" | "Other" }> = {
  coo: { color: "#334155", work: "Meetings", group: "Leadership" },
  projects: { color: "#6b4f1d", work: "Projects", group: "Leadership" },
  grants: { color: "#1b6b4a", work: "Opportunities", group: "Revenue" },
  speaking: { color: "#9a4d14", work: "Press", group: "Revenue" },
  prospecting: { color: "#4b3f8f", work: "Prospects", group: "Sales" },
  outreach: { color: "#a1432a", work: "Outreach", group: "Sales" },
  leads: { color: "#1f6f5c", work: "Leads", group: "Sales" },
  social: { color: "#7a3b6e", work: "Posts", group: "Marketing" },
  blog: { color: "#2f5d8a", work: "Articles", group: "Marketing" },
  website: { color: "#4a5a1e", work: "Pages", group: "Marketing" },
  video: { color: "#8a2f3a", work: "Videos", group: "Marketing" },
  ads: { color: "#8a3d2f", work: "Ads", group: "Marketing" },
  inbox: { color: "#3c4a8a", work: "Desk", group: "Operations" },
  hiring: { color: "#0f6e74", work: "Hiring", group: "Operations" },
  developer: { color: "#3b4a6b", work: "Changes", group: "Operations" },
  onboarding: { color: "#7a3e6b", work: "People", group: "Operations" },
  platform: { color: "#2f6f8a", work: "Workflows", group: "Operations" },
  billing: { color: "#5a3d8a", work: "Claims", group: "Operations" },
  compliance: { color: "#8a5a1d", work: "Compliance", group: "Operations" },
  receptionist: { color: "#0f6b5c", work: null, group: "Operations" },
  cfo: { color: "#1d4f6b", work: null, group: "Leadership" },
  growth: { color: "#7a3d1d", work: null, group: "Revenue" },
  custom: { color: "#3d4c45", work: null, group: "Other" },
};

export const KIND_ORDER: Kind[] = ["coo", "projects", "inbox", "leads", "billing", "compliance", "receptionist", "grants", "speaking", "prospecting", "outreach", "social", "blog", "website", "video", "ads", "hiring", "onboarding", "developer", "platform", "cfo", "growth", "custom"];
export const GROUP_ORDER = ["Leadership", "Revenue", "Sales", "Marketing", "Operations", "Other"] as const;
/** The chat list groups employees by department, in this order for each organization type. */
export const DEPARTMENT_ORDER: Record<string, string[]> = {
  business: ["Leadership", "Revenue", "Sales", "Marketing", "Operations", "Other"],
  nonprofit: ["Leadership", "Revenue", "Sales", "Marketing", "Operations", "Other"],
  healthcare: ["Leadership", "Client care", "Billing and compliance", "Growth", "Operations", "Other"],
};
/** In a healthcare practice, the three who read from LeadDash EHR: their own section on the bench and a group in huddles. */
export const EHR_KINDS: Kind[] = ["leads", "billing", "compliance"];
export const EHR_GROUP = "Works with LeadDash EHR";
/** In a healthcare practice, the employees that work with client information. */
export const CLIENT_INFO_KINDS: Kind[] = ["inbox", "leads", "billing", "compliance", "receptionist"];
export function worksWithClientInfo(kind: string | null | undefined, orgType: string | null | undefined) {
  return orgType === "healthcare" && CLIENT_INFO_KINDS.includes((kind ?? "custom") as Kind);
}

/** Portraits live in client/public/avatars/<kind>.webp (256 px, cut from the LeadDash Employees team sheet). */
export const AVATAR_FILES: Partial<Record<Kind, string>> = {
  coo: "/avatars/coo.webp",
  projects: "/avatars/projects.webp",
  grants: "/avatars/grants.webp",
  speaking: "/avatars/speaking.webp",
  prospecting: "/avatars/prospecting.webp",
  outreach: "/avatars/outreach.webp",
  leads: "/avatars/leads.webp",
  social: "/avatars/social.webp",
  blog: "/avatars/blog.webp",
  website: "/avatars/website.webp",
  video: "/avatars/video.webp",
  inbox: "/avatars/inbox.webp",
  hiring: "/avatars/hiring.webp",
  developer: "/avatars/developer.webp",
  onboarding: "/avatars/onboarding.webp",
  platform: "/avatars/platform.webp",
  ads: "/avatars/ads.webp",
  billing: "/avatars/billing.webp",
  cfo: "/avatars/cfo.webp",
  growth: "/avatars/growth.webp",
  compliance: "/avatars/compliance.webp",
  receptionist: "/avatars/receptionist.webp",
  custom: "/avatars/custom.webp",
};

export const SUGGESTIONS: Record<Kind, string[]> = {
  coo: ["Write Monday's agenda", "What did we decide in my last meeting?", "Write up an SOP", "How did we do this week?"],
  projects: ["Plan a launch", "What's behind this week?", "Set up a project meeting", "Send me the status report"],
  grants: ["Find grants for this quarter", "Find pitch competitions", "Apply to the best fit", "Check application status"],
  speaking: ["Find speaking events for the spring", "Find media requests I can answer", "Find podcasts to pitch me to", "Check what's waiting on me"],
  prospecting: ["Find practices in a state", "Find practices hiring", "Find referral partners", "What did you find this week?"],
  outreach: ["Start outreach for new prospects", "Who replied this week?", "Ask Malik about demos"],
  leads: ["How many meetings this week?", "Any new leads?", "Ask Jada who replied"],
  social: ["Write a post for this week", "Schedule my drafts", "Plan next month"],
  blog: ["Write an article about intake mistakes", "Suggest five article topics", "Write a how-to article"],
  website: ["Audit my website", "Mock up my website", "Build a landing page", "Change my last page"],
  video: ["Find video ideas for this week", "Find trends for practice owners", "Plan a 30-second video"],
  ads: ["Write ads for my main offer", "Where do my campaigns stand?", "Another version of the one waiting"],
  inbox: ["Paste an email and I'll draft the reply", "Email someone to set a meeting", "Put a meeting on my calendar"],
  hiring: ["Find LPCs for outreach", "Check hiring status", "Write a job post", "What licenses expire soon?"],
  developer: ["Something's broken", "What are you working on?", "What's ready for me to merge?"],
  onboarding: ["Onboard a new hire", "Someone is leaving", "Onboard a new customer", "Who's being onboarded?"],
  platform: ["Audit my workflows", "Write an SOP from the site", "Put Jordan's page in a funnel", "What needs fixing?"],
  cfo: ["Where do we stand against the goal?", "What is owed and how old is it?", "What would one more clinician add?", "Write the monthly money summary"],
  growth: ["Where did new clients come from?", "Which open hours should we fill first?", "Who stops coming, and when?", "Give me three moves for next month"],
  billing: ["What needs a person today?", "Unpaid claims past 30 days", "Draft the statements", "Which payer should I call first?"],
  compliance: ["What is due in the next 30 days?", "Unsigned notes by clinician", "Add a license renewal", "SOPs past their review date"],
  receptionist: ["What do callers hear from you today?", "We are closed on a holiday", "Change our office hours", "Who takes a call that asks for a person?"],
  custom: ["What can you help with?"],
};

export const GUIDELINE_LABELS: Record<Kind, { focus: string; avoid: string; signAs: string }> = {
  coo: { focus: "What every agenda covers", avoid: "Never put on an agenda", signAs: "Sign invites as" },
  projects: { focus: "How you like plans", avoid: "Never schedule", signAs: "Sign reports as" },
  grants: { focus: "Look for", avoid: "Skip", signAs: "Sign proposals as" },
  speaking: { focus: "Talks to pitch", avoid: "Skip", signAs: "Sign pitches as" },
  social: { focus: "Topics", avoid: "Avoid", signAs: "Sign posts as" },
  blog: { focus: "Topics", avoid: "Avoid", signAs: "Author name" },
  website: { focus: "Pages to focus on", avoid: "Avoid", signAs: "Main call to action" },
  video: { focus: "Formats", avoid: "Avoid", signAs: "On-camera name" },
  ads: { focus: "Offers and audiences to lead with", avoid: "Never say in an ad", signAs: "Brand name in ads" },
  inbox: { focus: "How to reply", avoid: "Never", signAs: "Sign replies as" },
  hiring: { focus: "Roles to fill", avoid: "Never", signAs: "Sign messages as" },
  developer: { focus: "What to work on", avoid: "Never change", signAs: "Sign changes as" },
  onboarding: { focus: "Every onboarding includes", avoid: "Never promise", signAs: "Sign emails as" },
  platform: { focus: "What to check first", avoid: "Never change", signAs: "Name pages as" },
  prospecting: { focus: "Look for", avoid: "Skip", signAs: "Ideal fit" },
  outreach: { focus: "What to lead with", avoid: "Never say", signAs: "Sign emails as" },
  leads: { focus: "How to reply", avoid: "Never promise", signAs: "Sign replies as" },
  billing: { focus: "Flag first", avoid: "Never do on my own", signAs: "Sign statements as" },
  cfo: { focus: "Watch first", avoid: "Never do on my own", signAs: "Sign summaries as" },
  growth: { focus: "Grow first", avoid: "Never do on my own", signAs: "Sign plans as" },
  compliance: { focus: "Track first", avoid: "Never do on my own", signAs: "Sign reminders as" },
  receptionist: { focus: "What callers should hear", avoid: "Never say on a call", signAs: "Name callers hear" },
  custom: { focus: "Focus on", avoid: "Avoid", signAs: "Sign as" },
};

export const ALWAYS_FOLLOWED: Record<Kind, string[]> = {
  cfo: [
    "Reads LeadDash EHR's practice-wide figures through the connection on Integrations. Works from totals and never opens one client's record.",
    "LeadDash EHR keeps no payroll or expenses, so a margin or a cost is your number or an assumption, and is always labeled that way.",
    "Never moves money, changes a rate, or files or changes anything. The owner decides.",
    "Nothing from the practice's figures goes to web search.",
  ],
  growth: [
    "Reads LeadDash EHR's practice-wide counts through the connection on Integrations. Works from counts and never opens one client's record.",
    "Never contacts a client or a referral source, and never posts, sends or publishes anything.",
    "A plan is three moves at most, each resting on a count from your own practice.",
    "Nothing from the practice's figures goes to web search.",
  ],
  billing: [
    "Reads LeadDash EHR through the connection on Integrations; nothing is read until the practice connects it.",
    "Never submits a claim, charges a card, sends a statement or writes anything off. Every fix is made by a person in LeadDash EHR.",
    "Clients are named in the app and in chat; initials in every email, text and push notice. The full detail is in the EHR.",
    "Nothing from a claim or a client goes to web search.",
  ],
  receptionist: [
    "Says she is an automated assistant on every call.",
    "Checks a caller's date of birth in LeadDash EHR before saying anything about a client, and never tells a caller whether someone is a client.",
    "Never gives benefit amounts, balances, a diagnosis or anything clinical on a call.",
    "What callers hear changes only after you say yes to the exact sentence.",
  ],
  compliance: [
    "Sees that a note is unsigned or a plan is due, never what is in it. Counts and dates only, by clinician.",
    "Reminders are drafted and wait for Send.",
    "Credentials, licenses and training dates are what the practice types in; nothing is looked up about a person without being asked.",
    "Clients are named in the app and in chat; initials in every email, text and push notice.",
  ],
  coo: [
    "Invites and recaps wait for your approval unless you set them to go on their own.",
    "Agendas come from what happened this week: Activity, launch reports and the scorecard.",
    "Employees give updates; only people get invites.",
    "No client names or health information in agendas, invites or recaps.",
  ],
  projects: [
    "A new launch plan waits for your approval before anything goes to ClickUp.",
    "Every task has one owner and a due date before its milestone.",
    "KPIs count from what the app already tracks; anything else you enter yourself.",
    "No client names or health information in tasks or reports.",
  ],
  grants: [
    "Every opportunity comes with the host's page.",
    "Nothing is submitted without your Submit tap, which certifies the application.",
    "No invented numbers, awards or credentials. Missing facts become placeholders or a question to you.",
    "When a host restricts AI-written applications, you get an outline and sources to write from.",
    "No client names or health information.",
  ],
  speaking: [
    "Every event and media opportunity comes with its source page.",
    "Nothing is submitted or pitched without your approval.",
    "No invented credentials, talk history or past press.",
  ],
  social: [
    "Posts wait for your approval before anything is posted.",
    "No em dashes, no hype, no invented statistics.",
    "No client names or health information.",
  ],
  blog: [
    "Articles wait for your approval before going to WordPress.",
    "No made-up studies or numbers.",
    "No client names or health information.",
  ],
  website: ["Copy uses the facts in your Brain. Missing facts become placeholders.", "No invented reviews or credentials."],
  video: ["Every trend comes with the page it was found on.", "Plans only. Nothing is posted for you."],
  ads: [
    "One platform at a time: the next set is written only when you approve or skip the one in front of you.",
    "Nothing is posted anywhere. You put each approved set into the platform's ads manager yourself.",
    "No invented numbers, results or testimonials, and no words aimed at a person's condition.",
  ],
  inbox: [
    "Replies wait for your approval before anything is sent.",
    "Clients are named in the app and in chat; initials in every email, text and push notice.",
    "Decisions that belong to you become placeholders.",
  ],
  developer: [
    "Claude only proposes changes. Nothing joins your code until you press Merge, and nothing goes live until you deploy.",
    "Every change says what was fixed and how to check it.",
    "No client data ever goes into a write-up.",
  ],
  platform: [
    "Audits only read. Nothing in the platform changes until you press Fix or Publish.",
    "The login is locked to one sub-account. Every other sub-account is out of reach.",
    "Pages go in as drafts. Nothing goes live until you press Publish.",
    "Passwords are typed into the page directly and never shown to the AI.",
  ],
  onboarding: [
    "Every email waits for your approval.",
    "Imani never changes passwords or removes access. Access removal is a reminder for you on the last day.",
    "A caseload handoff is counts only. No client names or clinical details anywhere.",
    "Plans are worked back from the go-live date, and Nora tracks every step.",
    "No client data from a customer's practice goes into a plan or an email.",
  ],
  hiring: [
    "Scores count only your must-haves and nice-to-haves. Protected traits and gaps in work history are never considered.",
    "Outreach uses work facts people published themselves. No home addresses, personal phones or personal accounts.",
    "Quinn never logs into LinkedIn. You send LinkedIn messages from your own account.",
    "Every message to a candidate waits for your approval.",
    "Prospects nobody acted on are deleted after 90 days.",
  ],
  prospecting: [
    "Every prospect comes with the page it was found on.",
    "Contact details only when the business printed them on its own site.",
    "No home addresses, personal phones or personal accounts.",
  ],
  outreach: [
    "Emails send from your Gmail, never from a shared address.",
    "A sequence stops the moment they book or reply.",
    "Three emails at most, then it stops for good.",
  ],
  leads: [
    "Replies only offer times that are open on your calendar.",
    "For a practice, client inquiries always wait for your approval and never ask about symptoms.",
    "No prices or promises the Brain does not state.",
  ],
  custom: ["Nothing is sent without your approval."],
};

const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const TIME_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/** "Oct 1, 2026". Dates always include the year. */
export function fmtDate(d: Date | string | number | null | undefined) {
  if (!d) return "";
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? "" : DATE_FMT.format(date);
}

export function fmtTime(d: Date | string | number) {
  return TIME_FMT.format(d instanceof Date ? d : new Date(d));
}

export function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "7:39 PM" for today, "Sep 30, 2026" otherwise. */
export function fmtWhen(d: Date | string | number | null | undefined) {
  if (!d) return "";
  const date = d instanceof Date ? d : new Date(d);
  return isSameDay(date, new Date()) ? fmtTime(date) : fmtDate(date);
}

/** "just now", "5 minutes ago", "3 hours ago"; a day or more back, the date with its year. */
export function fmtAgo(d: Date | string | number | null | undefined) {
  if (!d) return "";
  const date = d instanceof Date ? d : new Date(d);
  const mins = Math.round((Date.now() - date.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return fmtDate(date);
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** What each employee's opportunity tabs are called. */
export const OPP_TABS: Record<"grants" | "speaking", { key: "grant" | "pitch" | "accelerator" | "speaking" | "bid" | "media"; label: string }[]> = {
  grants: [
    { key: "grant", label: "Grants" },
    { key: "pitch", label: "Pitch competitions" },
    { key: "accelerator", label: "Accelerators" },
    { key: "bid", label: "Bids" },
  ],
  speaking: [
    { key: "speaking", label: "Speaking" },
    { key: "media", label: "Media" },
  ],
};

export const APP_STATUS: Record<string, { label: string; cls: "green" | "amber" | "gray" | "red" }> = {
  writing: { label: "Writing", cls: "gray" },
  needs_answer: { label: "Needs an answer", cls: "amber" },
  ready: { label: "Waiting for you", cls: "amber" },
  approved: { label: "Approved to send", cls: "green" },
  submitted: { label: "Submitted", cls: "green" },
  awarded: { label: "Awarded", cls: "green" },
  declined: { label: "Declined", cls: "gray" },
  needs_setup: { label: "Needs Grants.gov", cls: "amber" },
  error: { label: "Needs attention", cls: "red" },
};

export const CHANNEL_LABEL: Record<string, string> = {
  form: "Host's online form",
  email: "Email",
  grants_gov: "Grants.gov",
  submittable: "Submittable",
  sessionize: "Sessionize",
  portal: "Host's portal",
};

/** Upload a file as the raw request body. Returns the JSON reply or throws its error. */
export async function uploadFile(slot: string, file: File, params: Record<string, string | number>, onProgress?: (pct: number) => void) {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  q.set("name", file.name);
  // A big file (a video from a phone) reports how far along it is.
  if (onProgress && typeof XMLHttpRequest !== "undefined") {
    return new Promise<any>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `/api/upload/${slot}?${q.toString()}`);
      x.withCredentials = true;
      x.setRequestHeader("content-type", file.type || "application/octet-stream");
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      x.onerror = () => reject(new Error("The connection dropped while uploading. Check your internet and try again."));
      x.onload = () => {
        let data: any = null;
        try {
          data = JSON.parse(x.responseText);
        } catch {
          data = { error: x.status === 413 ? "That file is too large for the server." : "Upload failed." };
        }
        if (x.status >= 200 && x.status < 300) resolve(data);
        else reject(new Error(data?.error || "Upload failed."));
      };
      x.send(file);
    });
  }
  const res = await fetch(`/api/upload/${slot}?${q.toString()}`, {
    method: "POST",
    body: file,
    credentials: "include",
    headers: { "content-type": file.type || "application/octet-stream" },
  });
  const data = await res.json().catch(() => ({ error: res.status === 413 ? "That file is too large for the server." : "Upload failed." }));
  if (!res.ok) throw new Error(data.error || "Upload failed.");
  return data;
}

/** A Claude or ChatGPT export, sent in 40 MB parts so any size gets past the web server's limit. */
export async function uploadHistory(file: File, organizationId: number, onProgress?: (sent: number, total: number) => void) {
  const PART = 40_000_000;
  const total = Math.max(1, Math.ceil(file.size / PART));
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const uploadId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  let data: any = null;
  for (let index = 0; index < total; index++) {
    const offset = index * PART;
    const q = new URLSearchParams({ organizationId: String(organizationId), name: file.name, uploadId, index: String(index), total: String(total), offset: String(offset) });
    let res: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(`/api/upload/history-part?${q.toString()}`, { method: "POST", body: file.slice(offset, offset + PART), credentials: "include", headers: { "content-type": "application/octet-stream" } }).catch(() => null);
      if (res && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
    if (!res) throw new Error("The connection dropped while uploading. Check your internet and try again.");
    data = await res.json().catch(() => ({ error: res!.status === 413 ? "That part is too large for the server." : "Upload failed." }));
    if (!res.ok) throw new Error(data.error || "Upload failed.");
    onProgress?.(Math.min(file.size, offset + PART), file.size);
  }
  return data;
}

/** Opens a generated download in a new tab. */
export function openDownload(r: { url: string; name: string }) {
  const a = document.createElement("a");
  a.href = r.url;
  a.download = r.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const ZONE_NAMES: Record<string, string> = {
  "America/New_York": "Eastern",
  "America/Detroit": "Eastern",
  "America/Chicago": "Central",
  "America/Denver": "Mountain",
  "America/Phoenix": "Arizona",
  "America/Los_Angeles": "Pacific",
  "America/Anchorage": "Alaska",
  "Pacific/Honolulu": "Hawaii",
};

/** A time zone as people say it: "Central" for America/Chicago, the city for the rest ("London", "Mexico City"). */
export function zoneName(tz: string | null | undefined) {
  if (!tz) return "";
  return ZONE_NAMES[tz] ?? (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}

/** The time zone this device is in right now (it changes when the person travels). */
export function deviceZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago";
  } catch {
    return "America/Chicago";
  }
}
