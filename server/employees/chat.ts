import { TRPCError } from "@trpc/server";
import * as db from "../db";
import type { AIEmployee, ChatFile, ChatMessage, OutboundItem } from "../../drizzle/schema";
import { CACHE_MARK, generateJson, generateText, type JsonSchema } from "../_core/llm";
import * as tasks from "./tasks";
import * as apply from "./apply";
import * as pages from "./pages";
import * as hiring from "./hiring";
import * as jobs from "./jobs";
import { writeReport } from "./onboarding";
import { KNOWLEDGE_CATEGORIES, type Opportunity, type OppKind } from "../../drizzle/schema";
import { learnFact } from "./learn";
import { channelName, planSchedule, postNow, type Plan } from "../social";
import * as sales from "./sales";
import { askTeammate, findTeammate, gate, handoff, readAutonomy } from "./team";
import * as projects from "./projects";
import * as coo from "./coo";
import * as notetaker from "./notetaker";
import * as interview from "./interview";
import { attachmentOf } from "../chatVideos";

/**
 * Chat with an employee. Each message is answered in two steps:
 * 1. The employee reads the conversation and decides whether the message asks
 *    it to do its job now (find grants, write a post...) or just to talk.
 * 2. If there is a job, the server runs it with the same task code the Work
 *    tabs use, and the reply carries cards for whatever was created.
 */

export type ChatCard = {
  type: "opportunity" | "application" | "application_draft" | "answer" | "question" | "submitted" | "receipt" | "video" | "page" | "post" | "article" | "reply" | "prospect" | "candidate" | "schedule_plan" | "prospect_sales" | "launch_plan" | "meeting_agenda" | "meeting_notes" | "onboarding" | "onboarding_q" | "browser_live" | "choices" | "layout_choice" | "avatar_video" | "dev_change" | "web_task" | "web_code" | "platform_findings" | "platform_page" | "schedule" | "drama_season" | "drama_episode" | "drama_keyframes" | "campaign_directions" | "press_brief" | "press_story" | "press_campaign" | "cold_hot" | "cold_review" | "precall" | "avery_brief" | "doc" | "deck" | "ad_budget" | "ad_set" | "sop" | "image" | "limit_note" | "made_video" | "video_maker" | "demo_video" | "video_edit" | "demo_signin" | "scene";
  id: number;
  /** On a choices card after a bulk close in Projects: the task ids, so "Reopen them" can undo it. */
  undo?: string[];
  title: string;
  subtitle?: string;
  body?: string;
  url?: string | null;
  imageUrl?: string | null;
  call?: string;
  score?: number;
  status?: string;
  options?: string[];
  plan?: Plan;
  /** A page card's version, so an older message keeps showing that version. */
  version?: number;
  /** An answer card: the answer before the rewrite, so "Go back to the old one" can restore it. */
  before?: string;
  /** A schedule card: each event, already worded for the workspace's time zone. */
  events?: { when: string; day?: string; title: string; calendar: string; color: string; clash?: boolean }[];
  /** Avery's brief: the top three and the day's counts. */
  items?: { key: string; title: string; body: string; button: string; link: string | null; decisionKey: string | null }[];
  counts?: { decisions: number; meetings: number; waiting: number; handled: number };
};

/** Quick replies under an employee's message: fixed answers the person taps instead of typing. */
export function choicesCard(options: string[]): ChatCard {
  return { type: "choices", id: Date.now(), title: "", options: options.map((o) => o.trim().slice(0, 60)).filter(Boolean).slice(0, 4) };
}

/** The three page layouts Jordan offers before a first build. */
export const LAYOUTS = [
  { key: "split", title: "Photo beside headline", sub: "Your photo carries the page" },
  { key: "bold", title: "Big headline first", sub: "The promise carries the page" },
  { key: "story", title: "Story first", sub: "Opens with the problem and why it matters" },
];

const ACTIONS: Record<string, string[]> = {
  grants: ["none", "report", "check_bidprime", "find_grants", "add_link", "add_file", "capability_statement", "revise_answer", "restore_answer", "apply", "find_and_apply", "show_receipt", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  speaking: ["none", "report", "show_talk", "write_talk", "write_slides", "slide_notes", "slide_picture", "slide_graphic", "press_campaign", "press_scout", "press_list", "press_beats", "press_brief", "find_events", "add_link", "add_file", "revise_answer", "restore_answer", "apply", "find_and_apply", "show_receipt", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  video: ["none", "report", "find_videos", "write_campaign", "pick_direction", "approve_keyframes", "make_plates", "write_episodes", "rewrite_episode", "make_episode", "avatar_script", "make_avatar", "make_video_script", "make_video", "change_video_script", "make_scene", "change_scene", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  social: ["none", "report", "write_post", "post_graphic", "schedule_posts", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  blog: ["none", "report", "write_article", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  website: ["none", "report", "site_audit", "mockup_site", "ask_layout", "build_page", "restore_page", "change_page", "plan_page", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  inbox: ["none", "report", "draft_reply", "write_email", "check_schedule", "calendar_hold", "meeting_link", "sat_in_notes", "sitting_in", "join_or_skip", "send_notes", "desk_brief", "inbox_send", "inbox_skip", "email_send", "invite_answer", "invite_send", "decide", "send_back", "add_waiting", "add_promise", "to_nora", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  developer: ["none", "report", "fix_code", "merge_change", "change_request", "check_status", "ask_teammate", "add_guideline", "start_onboarding"],
  onboarding: ["none", "report", "onboard_hire", "offboard", "onboard_customer", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  hiring: ["none", "report", "find_people", "write_job_post", "publish_job", "unpublish_job", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  prospecting: ["none", "report", "find_prospects", "repeat_search", "start_outreach", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  outreach: ["none", "report", "cold_campaign", "cold_research", "cold_review", "cold_replies", "start_outreach", "rewrite_outreach", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  leads: ["none", "report", "ehr_read", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  projects: ["none", "report", "check_schedule", "plan_launch", "check_status", "move_launch", "send_report", "capture", "close_item", "start_task", "project_meeting", "write_agenda", "send_invite", "share_meeting", "switch_link", "default_link", "meeting_notes", "set_deadlines", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  coo: ["none", "report", "check_schedule", "write_agenda", "schedule_meeting", "send_invite", "share_meeting", "switch_link", "default_link", "meeting_notes", "set_deadlines", "sat_in_notes", "sitting_in", "join_or_skip", "send_notes", "check_status", "set_goal", "build_scorecard", "set_measure_owner", "add_measure", "change_measure", "remove_measure", "record_number", "add_goal", "draft_goals", "demo_video", "demo_signin", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  platform: ["none", "report", "audit_workflows", "fix_workflow", "platform_page", "check_status", "ask_teammate", "add_guideline", "start_onboarding"],
  ads: ["none", "report", "ads_campaign", "ads_note", "ads_rewrite", "ads_approve", "ads_skip", "ads_platform", "ads_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  billing: ["none", "report", "ehr_read", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  cfo: ["none", "report", "ehr_read", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  growth: ["none", "report", "ehr_read", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  compliance: ["none", "report", "ehr_read", "remind_draft", "remind_change", "remind_send", "remind_cancel", "remind_list", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  receptionist: ["none", "report", "check_status", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
  custom: ["none", "report", "ask_teammate", "add_guideline", "save_files", "start_onboarding"],
};
// Every employee has a browser, can run the Pre-call report skill, and works in Projects and Goals.
for (const list of Object.values(ACTIONS)) list.push("approve", "hand_off", "write_doc", "make_chart", "browse", "precall_report", "sop_site", "sop_write", "task_due", "task_find", "task_lists", "task_add", "task_change", "task_bulk", "task_undo", "goal_update");

const ACTION_HELP: Record<string, string> = {
  ads_campaign: "ads_campaign: start an ad campaign once you know all four: the goal, who it is for, the page or offer the ads go to, and the budget. Put a short campaign name in `title`, the goal in `goal`, who it is for in `target`, the page or offer in `url`, the platforms they named in `notes` (their words; \"all\" for every platform), the total budget in whole dollars in `count`, the start date as YYYY-MM-DD in `date` and the end date as YYYY-MM-DD in `time` ('' when they gave no dates). You then work out the budget split and post it as a card; nothing is written until they take a split.",
  ads_note: "ads_note: the person gives a standing instruction for the rest of the campaign's ads (\"make the headlines shorter\", \"always mention the founding rate\"), not a change to the one in front of them. Put it as one plain sentence in `notes`. It applies to every set written after.",
  ads_rewrite: "ads_rewrite: the person wants the set in front of them written again, a different version (\"another version\", \"try again with a softer hook\", \"rewrite the Meta one\"). Put what to change in `notes` ('' for simply another version) and the platform's name in `target` ('' for the one waiting now).",
  ads_approve: "ads_approve: the person approves the set in front of them in words (\"approved\", \"that works, next\", \"good, go on\"). Put the platform's name in `target` ('' for the one waiting now). Approving one set is what brings the next platform.",
  ads_skip: "ads_skip: the person does not want the platform in front of them (\"skip TikTok\", \"leave that one out\"). Put the platform's name in `target` ('' for the one waiting now).",
  ads_platform: "ads_platform: the person asks you to write a platform you left out or that failed (\"write Nextdoor anyway\", \"try Spotify again\"). Put the platform's name in `target`.",
  ads_status: "ads_status: the person asks where a campaign stands, what is waiting for them, or what is finished.",
  task_due: "task_due: the person asks what's due or overdue in Projects (for everyone, or for one person). Put the person's name in `target` ('' for everyone) and how many days ahead to look in `count` (default 7).",
  task_find: "task_find: look up tasks in Projects (this app's own folders, lists and tasks, where all the team's work lives): by words in the task, list or folder name, by person, or what's due. Put the words in `target` ('' for all), the person in `to` ('' for anyone), a last due date as YYYY-MM-DD in `date` ('' for any), and \"all\" in `focus` to include finished tasks.",
  task_lists: "task_lists: the person asks what's in Projects (folders and lists) or where something lives.",
  task_add: "task_add: add a task in Projects. Put the task in `title`, details in `notes`, the due date as YYYY-MM-DD in `date` ('' for none), who it's for (a person's or an employee's name, \"me\" for yourself) in `to` ('' for no one), and the list's name in `page` ('' for the newest list).",
  task_change: "task_change: change ONE task in Projects: its status (like \"complete\" or \"in progress\"), due date, who it's for, or add a comment. Put words from the task's name in `target`, the new status in `focus` (''), the new due date as YYYY-MM-DD in `date` (''), who to assign in `to` (''), and a comment in `notes` ('').",
  task_bulk: "task_bulk: change MANY tasks in Projects at once, like \"close everything overdue\" or \"push everything in Goals + Tactics to next Friday\". Put which tasks in `goal`: overdue (past due), all (every open task that matches), or a date YYYY-MM-DD for tasks due before it. Words to narrow by list, folder or task name in `target` ('' for every list), a person in `to` (''), the new status in `focus` (done, open... or ''), and a new due date YYYY-MM-DD in `date` (''). Do it when they say so; never ask first. Never use task_change for more than one task.",
  task_undo: "task_undo: reopen the tasks you just closed with task_bulk (\"Reopen them\", \"undo that\").",
  goal_update: "goal_update: post an update on a goal on the Goals page (\"we're at 13 practices\", \"the webinar is behind\"). Put words from the goal's title in `target`, how it's going in `focus` (on, risk or off), the update in `notes`, and the new number for its main target in `count` (0 when there's no new number).",
  approve: "approve: the person approves, in words, something of yours that is waiting for them: an item in Approvals, or an application you wrote that is ready for review (\"approved\", \"approve it\", \"yes, send it\", \"approve, let's submit\", \"go ahead with the hold\"). Put words from its title in `target` ('' for the newest one waiting). It goes out at once, the same as pressing Approve on the Approvals page, and you report what happened (the calendar event, the meeting link, where it posted). Use this, never meeting_link or none, when they say they approve. If they ask for the link after approving, use meeting_link.",
  default_link: "default_link: the person says which meeting link the team's meetings should use from now on (\"those meetings should be on Zoom\", \"use Zoom for everything\", \"go back to Google Meet\"). Put zoom or meet in `to`. It saves the choice for every new meeting and moves every upcoming meeting to it now, sending updated invites. Use it instead of switch_link whenever they mean more than one meeting.",
  hand_off: "hand_off: the job (or the next part of it) belongs to a teammate, like meetings and Zoom links to Simone, a page to Jordan, a post to Sienna. The teammate does it right now in their own chat and you report back what they did; never only add a task for it. Put the teammate's name in `teammate` and in `message` the whole job as one clear instruction with everything they need (names, dates, times, who attends, which of your documents go with it). Your documents from this chat go with it on their own. Use the teammates already on each role yourself; never ask the person who belongs where.",
  write_doc: "write_doc: make a document the person keeps or shares (a plan, a structure, a memo, a one-pager, a policy), saved as a Word file that opens right here in the chat. Use it whenever they ask for something written up as a document, or say \"draft that\" about something longer than a few lines. Put the document's title in `title` and what goes in it in `notes`. Never say you can't make or save a file.",
  make_chart: "make_chart: draw an org chart (who leads whom, a team structure, reporting lines) as a picture that shows right here in the chat. Put the chart's title in `title` and anything about what it should show in `notes`. You draw it yourself; never hand it to another employee and never say you can't make an image.",
  sop_site: "sop_site: write an SOP (a standard operating procedure, a how-to for staff) by doing the steps yourself on a website in your browser and keeping a screenshot of each one (\"write the SOP for adding a clinician's availability in LeadDash EHR\", \"document how to add a contact in the platform, with screenshots\"). Use it when the procedure happens on a site a saved Website login covers or a web address in this conversation. Put the SOP's name in `title` (as a task: 'Adding a clinician's availability'), the web address in `url` ('' when a saved login covers it), and the saved login's name in `target` ('' for none). For LeadDash EHR use the demo practice login, never a real chart. Never start it again while you are already in the browser on it: anything they say then (\"use test information\", \"skip that screen\") is passed to the run you have open. A video walkthrough is recorded by a person from the SOPs page (Record); you keep screenshots, not video, so say that instead of starting over (Simone can make a narrated video of it on her Videos tab).",
  demo_signin: "demo_signin: while you're planning or recording a video and waiting to sign in, the person gives you the sign-in code the site sent or the email to sign in with (\"the code is 482910\", \"use demo@leaddash.io\"). Put the code (only its letters and digits) in `notes` ('' for none) and the email in `to` ('' for none). You type it in on the page you're waiting on.",
  demo_video: "demo_video: make a narrated video of a task on a website or app: a training video (\"make a training video on taking an insurance payment in the EHR\", \"record a demo of adding a contact\") or a short social video (\"make a come with me video of booking a client\", \"a hey guys quick tip video\"). Put what it shows in `title` (their words), the web address in `url` ('' when a saved Website login covers it), the saved login's name in `target` ('' for none), training or social in `focus`, how it's presented in `to` (screen for screen only, corner for the avatar in the corner, bookends for the avatar opening and closing; '' for screen only), and who will watch in `notes` ('' if they didn't say). You plan the steps first and show the plan on your Videos tab; nothing is recorded until they press Record it there. For LeadDash EHR, only the demo practice: demo.leaddash.io, or Maple Crest Counseling (the Demo Account) at ehr.leaddash.io signed in as one of its team.",
  sop_write: "sop_write: write an SOP (a standard operating procedure, a how-to for staff) from what the person told you in this conversation, for a procedure that is not on a screen or that they described in words (\"write up how we handle a crisis call\", \"turn what I just said into an SOP\"). Only once you know how it is done step by step: if they only named it, ask how it goes, one question at a time, with 3 or 4 fixed choices where they fit. Put the SOP's name in `title`, everything they said about how it is done in `notes` (their words, in order), the area in `focus` (front_desk, billing, clinical, marketing or admin) and who follows it in `target`.",
  capability_statement: "capability_statement: write or rewrite the company's one-page capability statement (\"write my capability statement\", \"make it shorter\", \"fuller\"). Put shorter or fuller in `to` when they asked for one, else ''. It's saved on your Capability statement tab and downloads as Word.",
  precall_report: "precall_report: run the Pre-call report skill before a meeting with a practice or person (\"run a pre-call report on Bayou Family Therapy\", \"brief me before my call with Dr. Tran\"). Put the person's name in `target`, the practice in `title`, a website in `url` and the meeting date in `date` (YYYY-MM-DD) and `time` (HH:MM) when given. Public business information only; it posts here when ready.",
  cold_campaign: "cold_campaign: write a new cold email campaign for the lead list. Put the angle key in `focus` (switcher, missed_calls, too_many, group_ops, growing or owner_time; pick the closest) and anything else she wants in `notes`. It's a draft until she presses Start.",
  cold_research: "cold_research: research the next best leads on the list (progressive enrichment). Put how many in `count` (default 100, at most 1000) and a state in `target` if she named one.",
  cold_review: "cold_review: she asks how cold email is doing, what's working, or for the weekly review now.",
  cold_replies: "cold_replies: check Instantly for new replies now.",
  inbox_send: "inbox_send: the person tells you to send a reply you already wrote for an email in the Inbox list in your facts. Put that email's number (the digits after #) in `target`; for several (\"send both\", \"send all the ready ones\") put each number, separated by commas. Never send one the person did not mean.",
  invite_answer: "invite_answer: the person tells you to accept or decline a calendar invitation in the Calendar list in your facts. Put its number in `target` (several: separated by commas) and \"accepted\" or \"declined\" in `notes`.",
  email_send: "email_send: the person says to send the new email you just laid out for them (\"send it\", \"yes\", \"approved\", \"okay send\").",
  invite_send: "invite_send: the person says to send the invitation you just laid out for them (\"send it\", \"yes\", \"send the invitation\").",
  inbox_skip: "inbox_skip: the person says an email in the Inbox list needs no reply or to set it aside. Put its number in `target`.",
  desk_brief: "desk_brief: the person asks what needs them, for the brief, for their decisions or what you handled (\"what needs me?\", \"show all decisions\", \"what did you handle?\"). Put \"handled\" in `focus` when they ask what was handled, else \"\".",
  decide: "decide: the person makes a decision on your desk in chat (\"approve option B\", \"go with A for the price\"). Put words from the decision's title in `target` and the option label they picked in `focus` ('' to take your suggestion).",
  send_back: "send_back: the person says no to a decision on your desk or wants it changed. Put words from its title in `target` and what they said in `notes`.",
  add_waiting: "add_waiting: someone owes the owner something (\"Dana owes me the W-9 by Wednesday\"). Put who in `target`, their email in `to` if given, what they owe in `title`, the date it's expected in `date` (YYYY-MM-DD) and what it holds up in `notes`.",
  add_promise: "add_promise: the owner promised someone something (\"I told the Parkside group I'd send pricing Friday\"). Put who it's for in `target`, what in `title` and the date in `date` (YYYY-MM-DD).",
  to_nora: "to_nora: the person wants an employee to do some work (\"get Kai to fix the booking page today\"). Nora runs the team's work, so it goes to her as a task. Put the task in `title`, the employee's job key or name in `teammate`, the due date in `date` (YYYY-MM-DD, '' if none) and details in `notes`.",
  browse: "browse: do something on a website in your own browser: read a page, look something up on a site, check a portal or account, fill in a form. Never use it for an app connected on Integrations (Gmail, Google Calendar, Zoom, social accounts) or for tasks (those live in Projects): use the matching actions. Never use it for an account that needs signing in unless a saved Website login covers it, and never ask anyone for a password. Put the whole job in `goal`, with exactly what to bring back. Put the web address in `url` only when it appeared in this conversation, on a saved opportunity, or in a search result; never guess a domain. Leave `url` '' when you don't have it (your browser looks the site up from the goal) or when a saved Website login covers it. the saved login's name in `target` ('' for none), and a short title in `title`. You do everything up to a Save, Submit, Send or Publish button and the owner presses Finish it to approve it. Use it instead of saying you can't open a website.",
  audit_workflows: "audit_workflows: open every workflow in the LeadDash platform, read the trigger and each step, change nothing, and list what needs fixing with one exact fix each.",
  fix_workflow: "fix_workflow: make the fix for a finding you listed, only when the owner says to (\"fix it\", \"fix the first two\", \"fix the reminders one\"). Put words from the workflow's name in `target` ('' when they gave a count), and in `focus` put fix_now (every one marked Fix now), all (every open one), or how many from the top (\"2\"); '' for one.",
  platform_page: "platform_page: put one of Jordan's pages into a funnel in the LeadDash platform, as a draft. Put the page's name in `page` ('' for Jordan's newest), the funnel's name in `target` (ask if they didn't say), and the path in `url` ('' to make one from the title). It's never published until the owner presses Publish.",
  save_files: "save_files: the person wants the files they attached in this chat kept in the Brain so every employee can use them.",
  add_file: "add_file: the person attached an RFP, call for proposals or opportunity document and wants you to look at it or add it. It is added to Opportunities and scored.",
  revise_answer: "revise_answer: change one answer on an application you wrote. Put words from the question (\"problem\", \"traction\") in `target`, the application's name in `title` ('' for the most recent), what to change in `notes`, and concise or detailed in `to` when they ask for shorter or longer ('' otherwise).",
  restore_answer: "restore_answer: the person wants the answer you just rewrote put back the way it was (\"go back to the old one\").",
  fix_code: "fix_code: have Claude fix a bug or make a change in the owner's code. Put which code in `target` (the code's name from your list), a short title in `title` (under 10 words), and in `notes` a clear write-up for Claude: what's wrong or wanted, where it shows up (screen, button, who sees it), what should happen instead, and how to check it's fixed. Never put client data in it. Do it as soon as you know which code and what's wrong; ask only if you can't tell.",
  merge_change: "merge_change: merge a change Claude finished, when the owner says to (\"merge it\", \"looks good, merge\"). Words from its title in `target` ('' for the newest one ready).",
  change_request: "change_request: send a finished change back to Claude with what to change. Words from its title in `target` ('' for the newest), what to change in `notes`.",
  onboard_hire: "onboard_hire: onboard a new hire (\"Sam starts Nov 2 as front desk\", \"onboard Jordan\"). Put their full name in `target`, their role here in `title` ('' if not given), the start date as YYYY-MM-DD in `date` ('' if not given and you don't know it), and their email in `to` ('' if not given). You set up the paperwork and accounts checklists, a first-week plan in Projects, the welcome email for approval and check-ins at 30, 60 and 90 days. Someone Quinn hired already has a start date, so leave `date` '' for them.",
  offboard: "offboard: someone is leaving (\"Taylor Brooks is leaving, last day Dec 15\"), or the owner answers your caseload question about them. Put their full name in `target`, the last day as YYYY-MM-DD in `date` ('' when already set), the reason in `notes` ('' if not given), their role in `title` ('' if not given), and in `focus` yes when they see clients and want a caseload handoff (\"Yes, plan the handoff\"), no when there's no caseload (\"No caseload\"), else ''. Never put a client's name or anything clinical in any field.",
  onboard_customer: "onboard_customer: start onboarding a new customer. The practice name in `title`, the contact's name in `to`, their email in `from` ('' if not given), the go-live date as YYYY-MM-DD in `date`, anything else in `notes`. If there's no go-live date, ask for it.",
  write_campaign: "write_campaign: a branded video or ad (a commercial, a campaign, a promo, a brand film, a video about the business, an offer or a launch). Put everything she said about it in `notes`. You write the campaign goal and three creative directions first; nothing is generated yet.",
  pick_direction: "pick_direction: she picked one of the three directions (\"use the second one\", \"go with the late-night one\"). Put its number (1, 2 or 3) in `count` and words from the campaign's title in `target` ('' for the newest). You then write the script, storyboard and shot list and make the keyframes for her approval.",
  approve_keyframes: "approve_keyframes: she approves the keyframes in so many words (\"animate it\", \"approved\", \"looks good, go\"), or asks to see them (\"show me the images\"). Put words from the title in `target` ('' for the newest one waiting). Seeing them never approves them.",
  rewrite_episode: "rewrite_episode: she wants an episode you already wrote changed (\"use me as the therapist\", \"I should be talking\", \"rewrite episode 1\"). Put the episode number in `count` (0 for the newest) and everything she wants changed in `notes`. The old keyframes are cleared and new ones wait for her approval.",
  make_plates: "make_plates: make the owner's character plates (standard images of her: front, walking, seated, profile, waist-up, full body, a signature outfit, formal, evening attire) from her photos, so her face holds across campaigns.",
  write_episodes: "write_episodes: write episodes of the owner's cinematic micro drama series (a drama, micro drama, mini drama, series, season or more episodes). Put everything she said about the story, characters, setting and tone in `notes`, and how many episodes in `count` (default 3, at most 10). The first time, you also create the series and its cast; she is in it only when she says she plays a part.",
  make_episode: "make_episode: make an episode you wrote into a finished video (\"make episode 1\", \"make it\"). Put the episode number in `count` (0 for the next one not made yet).",
  avatar_script: "avatar_script: write a talking-to-camera video (a tip, an announcement, a UGC-style testimonial). Put a short title in `title` and the exact words spoken in `message`, written the way people talk out loud (about 2.5 words a second, so 110 words is about 45 seconds; aim for the length she asked for, 30 to 60 seconds if she didn't say). No stage directions, no labels, only the words. Who is on camera goes in `from`: 'me' for the owner (her photo and her own voice), or, when she wants someone else (another character, a creator, a made-up therapist), a name and a description like 'Maya: a therapist in her 40s, braids, cardigan, warm and a little tired'. You cast that person yourself: a portrait is made from the description and a fitting stock voice is picked, so never say you can't. Several scripts at once: write the first and offer the rest.",
  make_avatar: "make_avatar: make the video from a script you wrote (\"Make it\", \"make the video\", \"make the one about the waitlist\"). Put words from its title in `target` ('' for the newest script).",
  make_video_script: "make_video_script: write any video she describes that isn't a drama or a campaign film: an ad, a b-roll story under a voice-over, an explainer of motion text, a personal story with her photos, audio to video, a slideshow, or her on camera. Put everything she said about it in `notes` (her words, with the call to action), the format in `focus` (ad, broll, explainer, story, audio, slideshow; talking when she wants someone on camera; '' when she didn't say, which shows her the Make a video card), the size in `to` (vertical, square or wide; vertical when she didn't say), and the length in seconds in `count` (30 when she didn't say). You write the storyboard: the hook first, then each scene with what we see, what's said and where the footage comes from (her b-roll library, stock, a new AI clip, motion text, the logo end card); nothing is made yet.",
  change_scene: "change_scene: change a Scene she already has (\"make it 16:9\", \"film it wide\", \"make Harper sound calmer\", \"rewrite the ending\"). Put words from its title in `target` ('' for the newest scene) and the change, in her words, in `notes`. It's written again with the change and its pictures are drawn again; a new shape (16:9, 9:16 or 1:1) means it's filmed again in that shape, not the old video with blurred sides.",
  make_scene: "make_scene: a Scene, a short film where the characters talk to each other with every line lip synced (not narrated). Use it whenever she wants characters talking, a conversation, dialogue, a skit or a cinematic scene, in real people or a drawn style. Put what happens, in her words, in `notes`; the style in `focus` ('real' for cinematic real people, or a drawn style: animation for 3D animation, claymation, watercolor, anime and the rest; 'real' when she didn't say); 'me' in `from` only when she puts herself in it ('I play the therapist', 'I am in it', 'put me in it'), else ''. Saying 'I' or 'me' in a request ('I want a scene', 'make me a trailer') does not put her in it; the length in seconds in `count` (0 when she didn't say: a script she sends sets its own length, and anything else runs as long as it needs). A script she pastes or attaches is used word for word, so put her words in `notes` as she wrote them, never a summary; pictures she attaches are her reference pictures. You write the cast with their voices and the shots with who says what, and start the pictures; she presses Make the scene on the card.",
  make_video: "make_video: make a video you wrote with make_video_script, or one of your Video plans (\"Make it\", \"make the evening hours one\"). Put words from its title in `target` ('' for the newest one not made yet).",
  change_video_script: "change_video_script: she wants the shot list of a video you wrote changed (\"change the script\", \"make the ending warmer\", \"drop shot 3\"). Put words from its title in `target` ('' for the newest) and exactly what to change in `notes`.",
  set_deadlines: "set_deadlines: give every action item from a meeting or huddle a due date and make sure each one is a tracked task with its owner (\"assign deadlines from the last meeting\"). Put the meeting's name in `target` ('' for the most recent, huddles included) and any timing the person gave (\"by Friday\", \"next week\") in `notes`.",
  restore_page: "restore_page: the person wants the page you built put back to the version before (\"go back to the last version\"). Put the page's name in `target` ('' for the most recent page).",
  ask_layout: "ask_layout: before building a NEW page, ask the person to pick a layout and where the button goes. In `reply`, say in one or two sentences what you took from what they gave you (attachments included), then ask them to pick a layout.",
  plan_launch: "plan_launch: plan a launch back from its launch date. Put the launch name in `title`, the launch date as YYYY-MM-DD in `date`, and everything the person said about it (goals, targets, who does what) in `notes`.",
  move_launch: "move_launch: move a launch to a new date. Put the launch name in `target` ('' for the next launch) and the new date as YYYY-MM-DD in `date`.",
  send_report: "send_report: write the weekly status report for a launch now. Put the launch name in `target` ('' for the next launch).",
  capture: "capture: write down an idea, risk, blocker or decision so it is never lost (\"new idea: a podcast tour\", \"we decided to drop the webinar\", \"the pricing page is blocked on the logo\"). Put idea, risk, blocker or decision in `target`, the one line in `notes`, and the project's name in `title` ('' for an idea, or for the next launch).",
  close_item: "close_item: a risk, blocker or idea you wrote down is handled or no longer needed. Put words from it in `target`.",
  start_task: "start_task: the person wants an employee to start a project task now (\"have Theo start the launch article\"). Put the task's name in `target`.",
  project_meeting: "project_meeting: set up a meeting about a project (kickoff, check-in, weekly project meeting). Put its name in `title`, the project's name in `notes` ('' for the next launch), the date as YYYY-MM-DD in `date`, the start time like 10:00 AM in `time`, the length in minutes in `count` (15, 30, 45, 60 or 90), who attends (names or emails, '' for everyone) in `attendees`, and \"weekly\" or \"once\" in `to`.",
  write_agenda: "write_agenda: write or rewrite the agenda for an upcoming meeting. Put the meeting name in `target` ('' for the next one) and anything to add or change in `notes`.",
  send_invite: "send_invite: send (or re-send) the calendar invite for a meeting you set up; this makes its Zoom or Google Meet link. Put the meeting name in `target` ('' for the next one).",
  share_meeting: "share_meeting: send a meeting's time and link to one person on the team in their direct messages, and show the link here too. Put the meeting name in `target` ('' for the next one) and the person's name in `to`.",
  switch_link: "switch_link: change the link on a meeting you set up to the other kind. Put the meeting name in `target` and `zoom` or `meet` in `to`. An invited meeting is re-sent with the new link.",
  post_graphic: "post_graphic: make or remake the graphic for a post you wrote (\"make a graphic\", \"put the headline on a green card\", \"a different picture\", \"make it a story\"). You make it yourself. Put words from the post's title in `target` ('' for the newest one), everything they said about how it should look in `notes`, \"text\" in `focus` for a graphic with words on it (a drawn picture on top, an illustration, cartoon, 3D render or photo-style shot that shows the post's idea, with the headline set on a brand-color panel under it and the business's name or logo on a strip; it's words on a plain color only when they ask for just the words) or \"picture\" for a scene with no words ('' to pick from their words; a graphic with a headline or quote is text). Put any art direction they gave (cartoon, photo, a mascot, what the picture shows) in `notes`, and \"square\", \"portrait\" or \"story\" in `to` ('' for the post's platform).",
  schedule_meeting: "schedule_meeting: set up a one-time meeting. Put its name in `title`, the date as YYYY-MM-DD in `date`, the start time like 10:00 AM in `time`, the length in minutes in `count` (15, 30, 45, 60 or 90), who attends (names or emails) in `attendees`, and employees whose updates belong on the agenda (names, comma-separated) in `notes`.",
  meeting_notes: "meeting_notes: the person pasted notes from a meeting. Put the meeting name in `target` ('' for the most recent) and the full notes in `message`.",
  sat_in_notes: "sat_in_notes: the person asks about a meeting Avery sat in on and took notes for (Avery takes them, Simone gets them; what was decided, who agreed to what). Put the meeting name, company or person in `target` ('' for the most recent) and the question in `message`.",
  sitting_in: "sitting_in: the person asks whether Avery (the notetaker) is joining a meeting, or which meetings Avery is sitting in on (\"are you joining my 11am?\", \"is Avery in the board call?\", \"what are you sitting in on today?\"). Put the meeting name or its start time (like 11am) in `target` ('' for all of them). Never use browse for this; the calendars are read through Integrations.",
  join_or_skip: "join_or_skip: the person wants Avery (the notetaker) to skip, or to sit in on, an upcoming meeting on their calendar. Put the meeting name or its start time (like 4:00 PM) in `target`, and \"join\" or \"skip\" in `to`.",
  send_notes: "send_notes: email the notes from a meeting Avery sat in on. Put the meeting name in `target` ('' for the most recent).",
  set_goal: "set_goal: set the weekly goal for a measure on the Goals page scorecard (\"set the weekly goal for consults to 6\"). Put words from the measure's name in `target` and the goal number in `count`.",
  build_scorecard: "build_scorecard: build or fill out the weekly scorecard on the Goals page from the active goals (\"build my scorecard from my goals\"): 2 to 4 measures that move each goal, counted by the app where it can. It asks who gives each number the app can't count.",
  set_measure_owner: "set_measure_owner: the person answers who gives you a scorecard number each week (\"Priya\", \"Me\", \"Skip that one\"), or names a new owner for a measure. Put words from the measure's name in `target` (the one you just asked about) and the person in `to` (\"me\", a first name, an employee, or \"skip\").",
  add_measure: "add_measure: add a measure to the Goals page scorecard. Put its name in `title`, what counts it in `focus` (a counted source from your facts, or \"manual\" when someone types it in each week), the weekly goal in `count` (0 for none), words from the goal it moves in `goal` ('' for none), and who owns it in `to` ('' to ask).",
  change_measure: "change_measure: change a measure on the Goals page scorecard. Put words from its name in `target`, a new name in `title` (''), a new source in `focus` (''), a new weekly goal in `count` (0 to keep it), words from the goal it moves in `goal` (''), and a new owner in `to` ('').",
  remove_measure: "remove_measure: take a measure off the Goals page scorecard. Put words from its name in `target`.",
  record_number: "record_number: the person gives a week's number for a typed-in measure (\"intakes were 3 this week\"). Put words from the measure's name in `target`, the number as written in `notes` (like 3 or 1.5), and a day in that week as YYYY-MM-DD in `date` ('' for this week).",
  add_goal: "add_goal: the person sets a goal on the Goals page in chat (\"40 new clients by Dec 31\", \"$300,000 in revenue this year\"). Put the goal as a short title with its number in `title`, the target number in `count`, \"currency\" or \"number\" in `focus`, what is counted (like \"New clients\") in `notes`, the due date as YYYY-MM-DD in `date` ('' for the end of the year), and the owner in `to` ('' for the person talking).",
  draft_goals: "draft_goals: the person wants you to draft their year's goals from their numbers (\"draft my goals\"). Put the year in `count` (0 for this year). They stay drafts on the Goals page until the owner approves them.",
  add_guideline: "add_guideline: the person states a standing rule or preference for how you work (\"from now on...\", \"always...\", \"never...\", \"don't...\"). Put the rule as one plain sentence in `notes`, and the Guidelines heading it belongs under in `target` (one of the headings in your Guidelines).",
  start_onboarding: "start_onboarding: the person wants to start, continue or redo your onboarding interview.",
  ask_teammate: "ask_teammate: the person asks you to check with another employee (\"ask Theo what he published\", \"how many demos does Malik have\"). Put that employee's name or job in `teammate` and the question in `message`.",
  find_prospects: "find_prospects: search the web now for exactly who the person asked for. Put the who in their own words in `target` (\"family law attorneys who might refer clients to us\"; '' for the saved search), the where in `focus` (\"Denver metro\", \"Colorado\", \"within 25 miles of Denver, CO\"; '' for the saved area) and how many in `count` (0 for the saved number).",
  repeat_search: "repeat_search: save a search so it runs again on its own (\"Every Monday\", \"do this every month\", \"stop repeating\"). Put `weekly`, `monthly` or `off` in `to`, the who of the search to repeat in `target` and its where in `focus` (the last search in this conversation unless they name another), and how many new each time in `count` (0 to keep the saved number).",
  rewrite_outreach: "rewrite_outreach: rewrite every email sequence still waiting for approval (when the owner says they sound off, robotic, like AI, or asks for a rewrite). Put what to change in `notes` ('' if they didn't say).",
  start_outreach: "start_outreach: pass prospects to outreach so email sequences start. Put a prospect's name in `target`, or '' for every new prospect scoring 70 or higher.",
  write_email: "write_email: the person wants a NEW email sent to someone (not a reply to a pasted message). Put the email address in `to`, the person's name if given in `from`, and everything the email should say or ask, with exact dates and times written out (for example Friday, October 2, 2026 at 3:00 PM), in `message`. It waits for their word, then sends from their connected mailbox.",
  slide_notes: "slide_notes: add to or change the presenter notes on one slide of the deck you built (\"add to the notes on slide 4: ...\"). Put the slide number in `count`, the words in `notes`, and \"replace\" in `focus` when they want the old notes replaced ('' to add to them).",
  slide_picture: "slide_picture: a new picture on one slide of the deck you built (\"new picture on slide 4, a woman at her desk after work\"). Put the slide number in `count` and what the picture should show in `notes` ('' to make another of the same). Put \"illustration\" in `focus` when they want a drawn illustration, \"photo\" for a realistic photo ('' to keep the slide's style).",
  slide_graphic: "slide_graphic: turn one slide of the deck you built into a graphic (\"make slide 6 a chart\", \"turn slide 3 into steps\", \"use an illustration on slide 5\", \"make that a timeline\"). Put the slide number in `count`, the graphic they named in `focus` (framework, stat, steps, compare, chart, timeline or illustration; '' to let you pick the best fit), and anything they said about what it should show in `notes`. Charts and statistics only use numbers in the script or the Brain, or numbers they give you here.",
  show_talk: "show_talk: the person wants to see, open or find a script or slides you ALREADY made (\"put it in the chat\", \"show me the script\", \"where is it\", \"I can't see it\"). Put \"slides\" in `focus` for the deck, '' for the script. It shows the existing one; it never writes a new one.",
  write_talk: "write_talk: write a NEW full word-for-word script (only when there isn't one yet, or they ask for a new version or a different length; to see one you already wrote, use show_talk) for a talk, keynote, workshop or session the owner is giving (\"write my talk\", \"write the script for my SHRM session\"). Put the talk's title in `title`, anything they asked for in `notes`, and its length in minutes in `count`: from what they said, else from the Brain (accepted sessions list their length). Never guess the length: when neither says, put 0 in `count`. It runs in the background and arrives in this chat, where it opens right there.",
  write_slides: "write_slides: build the slide deck (PowerPoint) for a talk (\"build the slides\", \"make the PPT\"). It uses the latest script you wrote, with what she says on each slide in the speaker notes; without a script it builds from the Brain. Put the talk's title in `title` and anything they asked for in `notes`. It arrives in this chat, where she can flip through it right there.",
  meeting_link: "meeting_link: about a meeting you already booked: the person asks for its Zoom or Meet link, or wants it on Zoom (\"put it on Zoom\", \"did you add it to Zoom?\"). Put words from its title or a guest's name or email in `target`, its date as YYYY-MM-DD in `date` when they say it (''), and \"zoom\" in `focus` when they want it on Zoom ('' when they only want the link). Use this, never calendar_hold or browse, for a meeting that's already booked.",
  calendar_hold: "calendar_hold: the person wants a NEW meeting or hold on their calendar (for one you already booked, use meeting_link). Put \"zoom\" in `focus` when they ask for it on Zoom. Put a short title in `title`, the date as YYYY-MM-DD in `date`, the start time like 3:00 PM in `time`, attendee emails comma-separated in `attendees`, the agenda in `notes`, and the calendar's name in `target` when they name one ('' for the usual one). It waits for their approval, then goes on that calendar. With guests it is a call: it gets a Zoom link (or Google Meet when Zoom isn't the meeting link) and the invites go out once approved, and Avery sits in to take notes.",
  check_schedule: "check_schedule: read the person's own calendars, the ones connected on Integrations (meetings, calls: today, tomorrow, a day, this week, \"am I free Friday at 2\"). Put the first day as YYYY-MM-DD in `date` and how many days in `count` (1 for a day, 7 for a week). It only lists what is there: when they want a time picked, a recommendation, or something booked, say so in `plan` and you get the busy and open times back to decide from. In a practice, client appointments and sessions are on the LeadDash EHR calendar, not here: for those use ehr_read with `appointments`.",
  report: "report: the person (or a scheduled task) asks for a report, summary or update on your work. Put what they want covered in `notes`.",
  find_people: "find_people: search the web for professionals to reach out to for an open role. Put the role or any focus (city, license, specialty) in `focus`.",
  write_job_post: "write_job_post: the owner needs someone (\"we need a part-time front desk person\"), or wants a job description written, rewritten or changed. Adds the role when it isn't saved yet, asks only for what is still missing (hours and pay), then writes the full job description. Put the role title in `target` (their words, '' for the newest open role) and everything they said about it (hours, pay, schedule, must-haves, what to change) in `notes`.",
  publish_job: "publish_job: post a role's job description so people can apply (\"post it\", \"publish it\", \"put it up\"). Put the role title in `target` ('' for the newest open role).",
  unpublish_job: "unpublish_job: take a role's job post down (\"take it down\", \"unpublish it\", \"we filled it\"). Put the role title in `target`.",
  check_bidprime: "check_bidprime: the person asks about BidPrime (their leads inbox, saved bids, \"did you look in BidPrime\", \"check BidPrime\"). You sign in to their BidPrime account with the sign-in saved on Integrations; you never need them to share a login.",
  find_grants: "find_grants: search the web now. Set `oppKind` to grant, pitch (pitch competitions), accelerator (accelerator or incubator programs) or bid (government or agency RFPs and bids); default grant. Put any focus the person gave in `focus`.",
  press_campaign: "press_campaign: she wants a media campaign or a media list for a story, launch or topic (\"build a media list for the LeadDash Employees launch\", \"pitch me on burnout\"). Put what it's about in `notes`. You plan it (goal, story, angles), then match reporters and write pitches; every pitch waits for her approval.",
  press_beats: "press_beats: the person tells you what this workspace's media list, reporters or pitches should be about (\"the media list should be about tech, women in tech and women founders\", \"stop pitching HR reporters\"). Put their words in `notes`. This rewrites the beats your scout watches for this desk and then scouts again on them; use it instead of add_guideline for anything about who to pitch or what to pitch.",
  press_scout: "press_scout: she wants this week's stories and news hooks now (\"who's covering AI in healthcare this week\", \"scout the news\"). Put any focus in `focus`.",
  press_list: "press_list: she wants more reporters on the media list (\"find 20 journalists\", \"add reporters who cover AI for small business\", \"build the media list\"). Put a beat or topic in `focus` if she named one and the number she asked for in `count` (0 if none). This runs the list builder: one search pass per beat, each with proof, then a pass for emails. It also runs on its own every day until the list reaches its goal, so never say the list is as big as it will get.",
  press_brief: "press_brief: she asks for the weekly press briefing or what's going on with the press desk.",
  find_events: "find_events: search the web now for NEW opportunities, only when the person asks you to look for some. A question about a talk, proposal, event or pitch she already has (\"do you have the info on my conference presentation next month?\") is never a search: choose none and answer from the Brain, your documents and your Opportunities. Set `oppKind` to speaking (events taking speaker proposals) or media (press: journalist source requests, podcasts booking guests, reporters covering the topic, op-ed and contributed article openings). Put any focus in `focus`.",
  add_link: "add_link: the person gave a link to an opportunity they found. Put the link in `url`.",
  show_receipt: "show_receipt: the person asks whether or how an application was submitted, for proof, the confirmation, or which email was used (\"how do I know it went in\", \"show me the receipt\", \"what email did you use\"). Put words from the application's name in `target` ('' for the newest one submitted). You show the receipt screenshot and the submission record.",
  apply: "apply: start the application for an opportunity already found. Put its name (or 'best' for the best fit not yet started) in `target`.",
  find_and_apply: "find_and_apply: search now, then start applications for the best fits (used by scheduled tasks like a morning search). Set `oppKind` and `focus` as for a search.",
  remind_draft: "remind_draft: write a reminder to people on the practice's team (\"remind Dana about her unsigned notes\", \"remind the clinicians every Monday at 9 to sign notes\", \"tell everyone CAQH attestation is due\"). Put who in `to` (names from the team, or all clinicians, everyone, admins, supervisors, interns, billers, front desk), the subject in `title`, the whole message in `notes` written in your voice and signed the way your guidelines say, the day as YYYY-MM-DD in `date` and the time in `time` ('' for both when it goes out as soon as they approve), and weekly or monthly in `focus` when it repeats ('' when it doesn't). Counts and dates only: never a client's name, initials or anything from a chart. It is saved as a draft and shown; nothing goes out until they say send.",
  remind_change: "remind_change: change a reminder that hasn't gone out, or a repeating one (\"make it Tuesday\", \"add Marcus\", \"shorter\", \"stop repeating it\"). Put words from its subject or a person on it in `target` ('' for the newest), and only what changes: who in `to`, the subject in `title`, the whole new message in `notes`, the day in `date`, the time in `time`, and weekly, monthly or once in `focus`.",
  remind_send: "remind_send: the person approves a reminder you showed them (\"send it\", \"yes\", \"looks good, schedule it\"). Put words from its subject in `target` ('' for the newest waiting). It goes out now, or at the time on it.",
  remind_cancel: "remind_cancel: stop a reminder that hasn't gone out, or the rest of a repeating one (\"cancel it\", \"stop the Monday reminder\"). Put words from its subject or a person on it in `target` ('' for the newest).",
  remind_list: "remind_list: the person asks what reminders are waiting, scheduled or went out lately.",
  ehr_read: "ehr_read: read LeadDash EHR to answer a question with real numbers (how much came in today, today against last Thursday, this week against last week, what a payer paid, claims denied this month, sessions this week, no-shows by clinician). Put `payments` (money that came in: insurance and client payments, refunds), `claims` (by date of service, any status), `appointments` (the practice's sessions on the LeadDash EHR calendar; each comes back with the client's balance and any paperwork sent and not finished, so one read answers \"who tomorrow has a balance or forms out\"), `forecast` (the revenue goal, where the month is headed, the gap, open hours by clinician, what clients owe, sessions with no claim sent, and what each service has actually brought in per paid session and in the last two weeks; any day of the month you want in `date`, 1 in `count`), `referrals` (where new clients came from and what each source's clients paid), `work` (the Command center's own lists as they stand now, with the clients on them: denied and rejected claims with the reason, saved claims ready to file, sessions missing information and what is missing, balances past 60 days, and what the team's work has recovered this month; today in `date`, 1 in `count`) or `retention` (who came back, who stopped and at which session, by clinician; the first day of the period in `date`) in `target`, the first day as YYYY-MM-DD in `date`, and how many days in `count` (1 for one day; read last Thursday through today in one read to compare them). Read as many times as the question needs, one range each time, and say so in `plan`. You get every row back and answer from it yourself: add it up, compare it, name the clients. Never guess a number you have not read.",
  ehr_lookup: "ehr_lookup: look one client up in LeadDash EHR and work out the answer from their records, for any question about a particular client that the practice-wide reads do not answer (\"why has Dana's balance sat for 60 days\", \"did her claim for the 18th get paid\", \"has he finished his paperwork\", \"when was she last in\", \"where is he on the pipeline\"). Put the client's name in `to`, as the person gave it or as it is in the bracketed line that came with the question. Put what to look up in `target`, one or several separated by commas: `money` (what they owe and why: invoices, each date of service split into the client's part and what is still with the payer, payments, payment plan, card on file), `claims` (each claim, its status, dates, and why one was denied or rejected), `sessions` (past and coming, kept or not), `forms` (paperwork sent and whether it is finished), `pipeline` (where they are on the practice's pipelines and what last happened). Ask for everything the question could turn on in one step. A client may also have a couples or family chart with its own sessions and balance: you will be told, and you ask the person which they mean before anything else; when they answer, choose the same action again with `individual`, `shared` (the couple's or family's chart) or `both` in `topic`. Only those exact words go in `topic`; leave it empty when the person has not said. For the next step on a chart you just worked on, do not make the person choose again: for a couple's or family's chart put that chart's own name in `to`, and for the individual chart put `individual` in `topic`. The same goes for ehr_draft, ehr_note and ehr_send. You are not limited to questions anyone planned for: read the records, line the dates up, add the amounts, and say what explains what you see and what you would do about it. When the first lookup raises a question another would answer, say so in `plan` and look that up next. Never state a figure you did not read.",
  ehr_draft: "ehr_draft: draft an invoice or a statement for one client in LeadDash EHR, when the person tells you to (\"draft an invoice for Dana\", \"make her a statement for October\") or when your own reading of the records says one is needed and the person agrees. Put the client's name in `to` and `invoice` or `statement` in `target`. An invoice takes every session of theirs not yet invoiced; for a line that is not a session (a late cancellation fee, a records fee), put one per line in `notes` as `what it is = amount` (`Late cancellation fee = 50`), and put `lines only` in `focus` when the invoice should hold those lines and no sessions. A statement covers the 90 days up to today unless the person names a period: the first day in `date` (YYYY-MM-DD) and the number of days in `count`. A draft is only a draft: it sits on the chart's Billing tab, nothing is issued and nothing is sent, so you do not need to ask before drafting.",
  ehr_note: "ehr_note: add an administrative note to one client's chart in LeadDash EHR (office and billing matters: what you found, who was called, what was agreed; never anything clinical). Put the client's name in `to` and the note itself in `notes`, written as it should read on the chart, with the dates and amounts you read. Use it when the person tells you to note something, or offer it after you work something out; it is written only once the person says to.",
  ehr_work: "ehr_work: carry out a whole batch in LeadDash EHR for the practice, the same work the Command center's Approve button does. Put one of these in `target`: `resend` (send again every rejected claim that is complete now), `file` (send every saved claim that passes its check), `start` (audit every session that has no claim against its chart, then start and send a claim for each one that has what it needs, and report what the others are missing), or `statements` (send a statement to every client with a balance past 60 days). Read `work` with ehr_read first so you can say how many and how much. Do it when the person tells you to (\"send them\", \"go ahead\", \"resend the rejected ones\", \"file them\"); when they have not said so yet, choose it anyway and you will ask them once. A claim a payer denied is not sent again: say what the payer said and what to correct.",
  ehr_send: "ehr_send: send a client the invoice or statement you drafted for them, by the practice's own email notice. Put the client's name in `to` and `invoice` or `statement` in `target`. Only when the person tells you to send it. A draft invoice is issued as it is sent, which cannot be undone, so never choose this on your own.",
  check_status: "check_status: report what is open, what is waiting for the person, what is submitted, and what is due soon.",
  find_videos: "find_videos: search for current short-form video trends and plan videos. Put any focus in `focus`.",
  write_post: "write_post: write a social post. Put the subject in `topic` and the platforms (linkedin, instagram, facebook, x, threads) in `platforms`; default to linkedin and instagram.",
  schedule_posts: "schedule_posts: the person wants upcoming posts put on the calendar for an account (for example \"schedule the next 12 posts on Facebook\"). Put the one account in `platforms` (facebook, instagram, linkedin, x or threads) and how many posts in `count` (default 8). You suggest the days and time; they confirm with a button.",
  write_article: "write_article: write a blog article. Put the title in `title`, points to cover in `notes`, and the main keyword (the search term it should rank for) in `target`: the person's exact term, \"No keyword\" when they chose none, or \"\" when they haven't said (then you ask them first).",
  plan_page: "plan_page: only when the person asks for a plan or outline of a page (not the page itself). Put the page name in `page` and its goal in `goal`.",
  site_audit: "site_audit: read a page of the owner's existing website (its real HTML, words, buttons and images) and write an audit of what to change, add and cut, as a document that opens in the chat. Use it for any website audit, review, critique or read-through, never browse. Put the page's address in `url` when it's in this conversation or on a handoff ('' to use the workspace's website and find the page from `topic`), which page or offer it is in `topic` (like \"299 dollar founding member offer page\"), and the audience in `target` (like \"cold therapist audience\").",
  mockup_site: "mockup_site: mock up a new version of a page of the owner's existing website (\"mock up my website\", \"mock it up\", \"redesign this page\", \"show me what the page should look like\"): you read the page's real HTML, words and images and build the new version as a live preview in the chat with the HTML to copy, using her images, photos from the Brain, and pictures and graphics you make. Put the address in `url` ('' for the page you audited last, else the workspace's website), the page or offer in `topic`, `landing` or `website` in `target`, \"audit\" in `focus` when they want the audit's changes made (always after an audit unless they say otherwise), and anything else they asked for in `notes`.",
  build_page: "build_page: build a landing page or website page as HTML. Put the page name or offer in `page`, the goal in `goal`, `landing` or `website` in `target` (landing unless they say website or a page of their site), the layout they picked in `focus`, where the button goes in `to`, and everything else they told you about the page in `notes`.",
  change_page: "change_page: change a page you already built. Put the name of the page they mean in `target` (its title words, like \"webinar landing page\"; '' only when there is just one page in this conversation) and exactly what to change in `notes`. Never change one page when they asked about another; if the page they mean isn't built yet, use build_page.",
  draft_reply: "draft_reply: the person pasted a message they received. Put the sender in `from`, the subject in `subject` (make one up from the content if missing) and the full pasted message in `message`.",
};

function decisionSchema(kind: string, allowed?: string[]): JsonSchema {
  const str = { type: "string" };
  return {
    type: "object",
    additionalProperties: false,
    // "thinking" comes first and "reply" last: the employee works out what the person means and what to do before it decides, and says something only once it knows what it is doing.
    required: ["thinking", "action", "plan", "focus", "topic", "platforms", "count", "title", "notes", "page", "goal", "from", "subject", "message", "url", "oppKind", "target", "to", "date", "time", "attendees", "teammate", "choices", "remember_topic", "remember_fact", "remember_category", "reply"],
    properties: {
      thinking: { type: "string", description: "Think before you act, the way a sharp colleague would. What is the person actually asking for, and what outcome do they want? What do you already know from this conversation, your facts and the Brain that answers it or changes it? Did they tell you something earlier in this chat that still applies (a decision, a limit, a correction)? Is there anything you were about to ask that you can work out or look up yourself? Then: what will you do, and why. A few plain sentences. The person never sees this." },
      action: { type: "string", enum: allowed ? ["none", ...allowed] : ACTIONS[kind] ?? ["none"] },
      plan: { type: "string", description: "What you still have to do after this action runs, in one line, when the request takes more than this one step (look something up, then decide or book; set up a meeting, then write the agenda). '' when this action finishes the request or you are only answering." },
      focus: str,
      topic: str,
      platforms: { type: "array", items: { type: "string", enum: ["linkedin", "instagram", "facebook", "x", "threads"] } },
      count: { type: "integer", description: "A number the action asks for (posts for schedule_posts, days for check_schedule and task_due, reporters for press_list). 0 otherwise." },
      title: str,
      notes: str,
      page: str,
      goal: str,
      from: str,
      subject: str,
      message: str,
      url: str,
      oppKind: { type: "string", enum: ["", "grant", "pitch", "accelerator", "speaking", "bid", "media"] },
      target: str,
      to: str,
      date: str,
      time: str,
      attendees: str,
      teammate: str,
      choices: { type: "array", items: str, description: "Up to 4 short quick replies the person can tap, written as what they would say. [] when none fit." },
      remember_topic: { type: "string", description: "2 to 5 words naming a new lasting fact to save to the Brain, or ''." },
      remember_fact: { type: "string", description: "The fact as one plain sentence, or ''." },
      remember_category: { type: "string", enum: ["", ...KNOWLEDGE_CATEGORIES] },
      reply: { type: "string", description: "What you say back, written after you decided. Talk like a person: answer what they asked, in your own words. If you are about to do a job, one short sentence saying what you are doing." },
    },
  };
}

type Decision = {
  thinking?: string;
  reply: string;
  action: string;
  plan?: string;
  focus: string;
  topic: string;
  platforms: ("linkedin" | "instagram" | "facebook" | "x" | "threads")[];
  count?: number;
  title: string;
  notes: string;
  page: string;
  goal: string;
  from: string;
  subject: string;
  message: string;
  url: string;
  oppKind: "" | OppKind;
  target: string;
  to: string;
  date: string;
  time: string;
  attendees: string;
  teammate?: string;
  choices?: string[];
  remember_topic?: string;
  remember_fact?: string;
  remember_category?: string;
};

/** The fields a decision filled in, as one line: tells one step from another and shows the employee what each step was. */
function stepFields(d: Decision) {
  const keys = ["target", "title", "date", "time", "count", "attendees", "notes", "to", "focus", "topic", "goal", "page", "url", "from", "subject", "teammate"] as const;
  return keys
    .map((k) => [k, d[k]] as const)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "" && v !== 0)
    .map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, " ").slice(0, 80)}`)
    .join(", ");
}

/**
 * Which invitations the person means: the numbers they gave ("#1", "2 and 4", "2 through 9"), every one for "all",
 * or, for "it" or "that one", the first one the employee's last message named.
 */
export function invitesNamed(words: string, lastSaid: string, count: number): number[] {
  const out = new Set<number>();
  const w = words.toLowerCase();
  for (const m of Array.from(w.matchAll(/#?(\d+)\s*(?:through|thru|to|-|\u2013)\s*#?(\d+)/g))) for (let n = Number(m[1]); n <= Math.min(Number(m[2]), 50); n++) out.add(n);
  for (const m of Array.from(w.replace(/#?\d+\s*(?:through|thru|to|-|\u2013)\s*#?\d+/g, " ").matchAll(/#?(\d+)/g))) out.add(Number(m[1]));
  if (!out.size && /\b(all|every|each|them)\b/.test(w)) for (let n = 1; n <= count; n++) out.add(n);
  if (!out.size && (/\b(it|that|this|that one|this one)\b/.test(w) || !w.trim())) {
    const first = lastSaid.match(/#(\d+)/);
    if (first) out.add(Number(first[1]));
    else if (count === 1) out.add(1);
  }
  return Array.from(out).filter((n) => n >= 1 && n <= Math.max(count, 0)).sort((a, b) => a - b);
}

/** A decision with nothing chosen and every field empty. */
const NO_DECISION = { thinking: "", reply: "", action: "none", plan: "", focus: "", topic: "", platforms: [], count: 0, title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", target: "", to: "", date: "", time: "", attendees: "", teammate: "", choices: [], remember_topic: "", remember_fact: "", remember_category: "" };

/** A step that sent, or tried to send, from the person's own mailbox or calendar: its result is the answer, word for word. */
function sendResult(d: Decision, r: ActionResult) {
  if (["email_send", "inbox_send", "invite_send", "invite_answer"].includes(d.action ?? "")) return true;
  return d.action === "write_email" && /^(Sent to |It did not go out|Here is the email, from )/.test(r.text || "");
}

/**
 * The email itself out of what was shown: the lines under Subject, without a From line and without the talk an
 * employee adds after it (about sending, approval, a queue, a signature, saying "send it" again).
 */
const AFTER_TALK = /"send it"|"write it"|\b(not|n't) (been |yet )?sent\b|\bnot sent yet\b|\bsend step\b|\bqueue\b|\bfor your approval\b|\bneeds your (yes|approval)\b|\bApprovals page\b|\bplaceholder\b|\bwithout a signature\b|\bsign-off\b|\bhow do you want to sign\b|\[SIGNATURE\]|\bonce more\b|\bone more time\b|\bShould I send it\b|\bgoes out\b|\bhas left\b|\bit leaves\b/i;
function emailBody(draft: string) {
  const paras = draft.replace(/\r/g, "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).filter((p) => !/^\**(From|To|Subject):\**/i.test(p));
  while (paras.length && AFTER_TALK.test(paras[paras.length - 1])) paras.pop();
  return paras.join("\n\n").replace(/\*\*/g, "").trim();
}

/** The last email an employee showed in this chat: its To address, its subject, and the text under them. */
function draftedEmail(history: ChatMessage[]) {
  for (const m of history.slice(-16).reverse()) {
    if (m.role === "user" || m.role === "handoff") continue;
    // An email that already went out is never sent again by a later "send it": only one shown after the last send counts.
    if (/^Sent to \S+@\S+ from /.test(m.content)) return null;
    // "To: a@b.com", "**To:** Name <a@b.com>", or the laid-out form "Here is the email, from x to a@b.com."
    const to = m.content.match(/^\**To:\**[^\n@]*?([^\s<>"',;*()]+@[^\s<>"',;*()]+\.[a-z]{2,})/im) ?? m.content.match(/^Here is the email, from \S+ to ([^\s<>"',;*()]+@[^\s<>"',;*()]+\.[a-z]{2,})\./im);
    if (!to) continue;
    const subject = m.content.match(/^\**Subject:\**\s*(.+)$/im);
    const draft = subject ? m.content.slice(m.content.indexOf(subject[0]) + subject[0].length).trim() : m.content.slice(m.content.indexOf(to[0]) + to[0].length).trim();
    if (!draft) continue;
    const body = emailBody(draft);
    if (!body) continue;
    return { to: to[1], subject: subject ? subject[1].replace(/\*+/g, "").trim() : "", draft, body };
  }
  return null;
}

function transcript(history: ChatMessage[]) {
  return history
    .slice(-20)
    .map((m) => {
      const files = parseList<{ name: string }>(m.attachments).map((f) => f.name);
      const p = m.role === "user" ? pastedHtml(m.content) : null;
      const content = p ? `${p.words}${p.words ? " " : ""}(pasted a page's HTML)` : m.content.length > 6000 ? `${m.content.slice(0, 6000)}... (cut, ${m.content.length.toLocaleString("en-US")} characters in all)` : m.content;
      return `${m.role === "user" ? m.authorName : m.role === "handoff" ? `Handoff from ${m.authorName}` : "You"}: ${content}${files.length ? ` [attached: ${files.join(", ")}]` : ""}`;
    })
    .join("\n\n");
}

/**
 * A web page's HTML pasted into a message, split from the words around it.
 * Null when the message isn't a pasted page (short, or no page markup).
 */
export function pastedHtml(text: string): { html: string; words: string } | null {
  if (text.length < 1500) return null;
  const start = text.search(/<(!doctype html|html[\s>]|head[\s>]|body[\s>])/i);
  const at = start >= 0 ? start : text.search(/<(div|section|header|main|style|script|nav)[\s>]/i);
  if (at < 0) return null;
  const endTag = text.toLowerCase().lastIndexOf("</html>");
  const lastTag = text.lastIndexOf(">");
  const end = endTag >= 0 ? endTag + 7 : lastTag + 1;
  const html = text.slice(at, end);
  if (html.length < 1000 || (html.match(/</g) ?? []).length < 20) return null;
  const words = `${text.slice(0, at)} ${text.slice(end)}`.replace(/\s+/g, " ").trim();
  return { html, words };
}

function parseList<T>(raw: string | null | undefined): T[] {
  try {
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** The files this chat can see: the ones sent with this message, else the latest ones sent here. */
function filesText(files: ChatFile[]) {
  if (!files.length) return "";
  let budget = 40_000;
  const parts = files.map((f) => {
    const take = Math.max(0, Math.min(budget, f.kind === "image" || f.kind === "video" ? 600 : 16_000));
    budget -= take;
    const body = f.kind === "image" ? `Photo. ${f.text || "No description yet."}` : f.kind === "video" ? f.text || "Video. You can't watch or hear it; you only know its name." : `${f.pages ? `${f.pages} pages. ` : ""}${f.text.slice(0, take) || "(No readable text.)"}`;
    return `--- ${f.name} ---\n${body}`;
  });
  return `\nFiles the person attached in this chat (read them; never repeat a client's name from them):\n${parts.join("\n\n")}`;
}

async function readStored(fileUrl: string) {
  const { uploadsRoot } = await import("../storage");
  const fs = await import("node:fs");
  const path = await import("node:path");
  return fs.promises.readFile(path.join(uploadsRoot(), fileUrl.replace(/^\/files\//, "")));
}

/** What Morgan or Taylor knows about their opportunities and applications, so they can explain scores and revise answers. */
async function applyFacts(emp: AIEmployee) {
  if (emp.kind !== "grants" && emp.kind !== "speaking") return "";
  const kinds = apply.KINDS_FOR[emp.kind === "speaking" ? "speaking" : "grants"];
  const opps = (await db.listOpps(emp.organizationId, kinds)).filter((o) => o.status === "new" || o.status === "applying").sort((a, b) => b.fitScore - a.fitScore).slice(0, 25);
  const apps = (await db.listApplications(emp.organizationId)).filter((a) => a.employeeId === emp.id && !["submitted", "awarded", "declined"].includes(a.status)).slice(0, 8);
  const lines = opps.map((o) => `- ${o.title} (${o.host ?? "host"}): fit ${o.fitScore}, ${o.fitCall}; ${o.amount ?? ""}; due ${o.deadline ?? "not posted"}. Why: ${(o.fitReason ?? o.summary ?? "").slice(0, 300)}${o.eligibility ? ` Eligibility: ${o.eligibility.slice(0, 200)}` : ""}`);
  const bids = await import("./bids");
  const appLines: string[] = [];
  for (const a of apps) {
    const qs = apply.parse<{ text: string }[]>(a.questions, []).map((q) => q.text.slice(0, 80)).join(" | ");
    let state: string;
    if (a.status === "approved") {
      const route = (await bids.readiness(emp.organizationId, a).catch(() => null))?.route;
      state = `APPROVED by ${a.certifiedBy ?? "the owner"}, NOT sent yet. Sending route: ${route ? `${route.label}${route.ready ? " (ready: say \"send it\" and the approve action sends it)" : ` (not ready: ${route.detail})`}` : "unknown"}`;
    } else if (a.status === "ready") state = "READY for review; the owner's \"approve\" submits it (approve action)";
    else if (a.status === "needs_answer") state = `waiting on an answer from the owner; blockers: ${(await apply.blockers(emp.organizationId, a).catch(() => [])).join("; ") || "none"}`;
    else state = a.status;
    appLines.push(`- ${a.title}: ${state}. Questions: ${qs}`);
  }
  // What went in, with the proof: when, where, the confirmation, the email on it, and whether a receipt screenshot exists.
  const org = await db.getOrganizationById(emp.organizationId);
  const tz = org?.timezone || "America/Chicago";
  const sent = (await db.listApplications(emp.organizationId)).filter((a) => a.employeeId === emp.id && ["submitted", "awarded", "declined"].includes(a.status) && a.submittedAt).sort((a, b) => new Date(b.submittedAt!).getTime() - new Date(a.submittedAt!).getTime()).slice(0, 6);
  const sentLines = sent.map((a) => {
    const sub = apply.parse<apply.Extras>(a.extras, {}).submission;
    const when = new Date(a.submittedAt!).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `- ${a.title}: submitted ${when}${sub ? ` ${sub.how === "email" ? `by email to ${sub.where}` : `on ${sub.where} in your browser`}` : ""}; confirmation: ${a.confirmation || "none recorded"}; contact email on it: ${sub?.email ?? "not recorded"}; receipt screenshot: ${a.receiptUrl ? "yes (show_receipt shows it)" : "none"}; certified by ${a.certifiedBy ?? "the owner"}.`;
  });
  return `${lines.length ? `\nOpen opportunities you found (explain a score from these facts only):\n${lines.join("\n")}` : ""}${appLines.length ? `\nApplications in progress (these exist; never say you can't find one of them):\n${appLines.join("\n")}` : ""}${sentLines.length ? `\nSubmitted (newest first). When asked how they know it went in or which email was used, answer from these lines and show the receipt; never send them to check their inbox instead:\n${sentLines.join("\n")}` : ""}`;
}

const TOOL_NAMES: Record<string, string> = { google_workspace: "Google (Gmail and Calendar)", clickup: "ClickUp", zoom: "Zoom", recall: "Meeting bot", linkedin: "LinkedIn", facebook: "Facebook", instagram: "Instagram", threads: "Threads", x: "X", tiktok: "TikTok", wordpress: "WordPress", google_business: "Google Business Profile", submittable: "Submittable", sessionize: "Sessionize" };
const TOOL_USERS: Record<string, string> = { clickup: "only for importing old ClickUp tasks into Projects; tasks live in Projects here", recall: "Avery sits in on Zoom and Google Meet meetings and sends the notes to Simone; the team joins huddles", zoom: "Simone uses it for meeting links", google_workspace: "Avery, Simone and Nora use it for email and calendar" };

/** Which tools are connected on Integrations, so no employee ever says a connected tool isn't there. */
async function connectedFacts(emp: AIEmployee) {
  const on = (await db.listConnectionsByOrg(emp.organizationId)).filter((c) => c.status === "connected").map((c) => c.provider);
  const tasksLine = "\nTasks and projects live in Projects, this app's own task manager (folders, lists, tasks, launches): use the task_ actions for them. It replaced ClickUp; never send work to ClickUp.";
  /* Email (2026-11-14): Avery told an owner "connect Gmail and I'll sort what's urgent". The Google connection
   * sends email and makes calendar events; nothing here reads an inbox, connected or not. Said to every employee. */
  /* Inbox reading (2026-11-15): where the owner turned it on, Avery does read the mailbox, and only he does. */
  const reads = (await import("./inbox")).linkOf(emp.organizationId);
  const noMail = "\nEmail: nobody on this team can read an email inbox, whether or not Google is connected. The Google connection on Integrations only sends emails a person approves and adds calendar events. Never say that connecting Gmail or Google will let you read, check, go through or sort an inbox. Asked to go through someone's email, say plainly that you cannot read the inbox, and offer what works: they paste the messages here and you sort what is urgent and draft the replies.";
  const mailLine = reads ? "\nEmail: Avery reads one connected inbox for the person who connected it, and files and drafts replies there; no other employee can read email, and what is in that inbox is for that person only." : noMail;
  if (!on.length) return `${tasksLine}${mailLine}\nConnected tools on Integrations: none yet.`;
  return `${tasksLine}${mailLine}\nConnected tools on Integrations: ${on.map((p) => `${TOOL_NAMES[p] ?? p}${TOOL_USERS[p] ? ` (${TOOL_USERS[p]})` : ""}`).join("; ")}. Never say a connected tool isn't connected. If none of your actions use it, say it's connected and which teammate works in it.`;
}

/** Simone and Nora see recent meetings (Avery's notes), huddles and their action items (and Nora her projects), so they never say they have no notes. */
/** Kai's code list and changes, Imani's customers. */
async function teamFacts(emp: AIEmployee) {
  if (emp.kind === "developer") {
    const dev = await import("./dev");
    const repos = dev.settingsOf(emp).repos;
    const changes = db.listDevChanges(emp.organizationId, 10);
    const linkOnly = !(await import("../_core/env")).ENV.githubToken;
    return `${linkOnly ? "\nGitHub isn't connected, by the owner's choice: you write each fix up and she posts it on GitHub from your link, then reviews and merges Claude's change there. You can't see progress on GitHub, so never say you'll tell her when it's ready; tell her to watch the issue on GitHub. Never ask her for a GitHub token." : ""}\nCode you work on (name: repo; deploy command after a merge):\n${repos.map((r) => `- ${r.label}: ${r.repo}; ${r.deploy}`).join("\n")}\nRecent changes:\n${changes.map((c) => `- ${c.title} (${c.label}): ${c.status}${c.prNumber ? `, change #${c.prNumber}` : ""}`).join("\n") || "- none yet"}`;
  }
  if (emp.kind === "onboarding") return (await import("./people")).peopleFacts(emp.organizationId);
  if (emp.kind === "platform") return (await import("./platform")).platformFacts(emp.organizationId);
  if (emp.kind === "video") return (await import("./drama")).dramaFacts(emp.organizationId);
  if (emp.kind === "outreach") return (await import("./cold")).coldFacts(emp.organizationId);
  if (emp.kind === "prospecting") return (await import("./prospecting")).prospectingFacts(emp.organizationId);
  if (emp.kind === "speaking") return `${(await import("./press")).pressFacts(emp.organizationId)}${await (await import("./newsroom")).newsroomFacts(emp.organizationId)}`;
  if (emp.kind === "billing" || emp.kind === "compliance") {
    const ehr = await import("../ehr");
    const extra = emp.kind === "compliance" ? `${await (await import("./compliance")).complianceFacts(emp.organizationId)}${await (await import("./reminders")).remindersFacts(emp.organizationId)}` : "";
    return `${await ehr.ehrFacts(emp.organizationId, emp.kind)}${extra}`;
  }
  if (emp.kind === "leads") {
    const org = await db.getOrganizationById(emp.organizationId);
    if (org?.orgType === "healthcare") return (await import("../ehr")).ehrFacts(emp.organizationId, "leads");
  }
  if (emp.kind === "inbox") {
    const cals = db.listAccountLinks(emp.organizationId, "calendar");
    const desk = await (await import("./desk")).deskFacts(emp.organizationId).catch(() => "");
    const org = await db.getOrganizationById(emp.organizationId);
    // In a practice the client appointments live in LeadDash EHR; the owner's own calendars are a separate thing.
    const practice = org?.orgType === "healthcare" ? `${await (await import("../ehr")).ehrFacts(emp.organizationId)}\nThe practice's client appointments and sessions are on the LeadDash EHR calendar (ehr_read with appointments)${cals.length ? "; the calendars below are the owner's own meetings" : "; no personal calendar is connected, so a question about appointments or sessions always means the EHR"}.` : "";
    return `${cals.length ? `\nCalendars you check: ${cals.map((c) => `${c.name}${c.holds === "default" ? " (holds go here unless another is named)" : c.holds === "no" ? " (never put holds here)" : ""}${c.detail === "busy" ? " (busy times only: you never see event names)" : ""}`).join("; ")}.` : ""}${practice}${desk}`;
  }
  /* Anyone else in a practice: connected, and what they can read (totals, no client named). */
  if (await inPractice(emp)) {
    const v = await (await import("../ehr")).view(emp.organizationId);
    return v.connected
      ? `\nLeadDash EHR: connected as ${v.practice}. You can read the practice's own numbers with ehr_read whenever they bear on your work: money in, claims, sessions on the calendar, the revenue forecast with open hours and what each service brings in, where new clients come from, and who stays. You get totals only: no client is named to you. Use them: a plan built on the practice's real numbers beats general advice.`
      : "\nLeadDash EHR: not connected yet, so the practice's numbers cannot be read.";
  }
  return "";
}

/** Whether the owner's Claude or ChatGPT history is in the Brain yet, so "it's in the Brain" gets an honest answer. */
export function historyFacts(orgId: number) {
  const list = db.listHistoryImports(orgId, 20);
  const running = list.find((i) => i.status === "reading" || i.status === "running");
  const done = list.filter((i) => i.status === "done");
  const where = "on the Brain, Import history";
  const state = running
    ? `Her Claude or ChatGPT chat history is being imported into the Brain right now (${running.done} of ${running.total || "?"} chats read), so some of what she has worked on isn't in the Brain yet.`
    : done.length
      ? "Her Claude or ChatGPT chat history has been imported into the Brain (the \"Learned:\" entries)."
      : `Her Claude and ChatGPT chat history has NOT been imported into the Brain yet, so past work she did in those chats (proposals, talks, pitches, plans) isn't here. She uploads her export ${where}.`;
  return `\n${state} When she asks about something she says is in the Brain and you can't find it in the Brain or your documents, say plainly it isn't there${done.length ? "" : `, that it may be in her Claude history, which isn't imported yet (${where})`}, and ask her to attach the file or paste it. Never run a search instead.`;
}

/** Website logins every employee can use in their browser (names only; passwords never reach the AI). */
async function webFacts(emp: AIEmployee) {
  const logins = await db.listPortalLogins(emp.organizationId);
  return `\nYou have your own web browser (the browse action). Website logins saved on Integrations that you can sign in with: ${logins.map((l) => `${l.name}${l.lockName ? ` (only the ${l.lockName} sub-account)` : ""}`).join("; ") || "none yet"}.`;
}

async function leadershipFacts(emp: AIEmployee) {
  if (emp.kind !== "coo" && emp.kind !== "projects") return "";
  const parts = [await coo.upcomingMeetingsFacts(emp.organizationId).catch(() => ""), await coo.recentMeetingsFacts(emp.organizationId).catch(() => "")];
  if (emp.kind === "projects") parts.push((await projects.projectsStatus(emp.organizationId).catch(() => "")).slice(0, 3000));
  return `\n${parts.filter(Boolean).join("\n")}`;
}

const REMEMBER = `Remembering for the whole team:
- When the person tells you something new and lasting about the business that the Brain doesn't already say (an offer or price, who the customers are, a person on the team, a tool they use, a date that matters, how the whole team should do something), fill remember_topic, remember_fact and remember_category, whatever action you also take. Saying a topic again with new details replaces the old one, so use the same topic name for corrections (for example "Practice plan price").
- Don't remember: one-off requests, things already in the Brain, a rule only for your own work (that's add_guideline), client names, anything about a client's health, passwords or codes.`;

const TALK = `Talk with the person like a colleague, back and forth, not like a form.
- When the request is unclear in a way that would waste real work if you guessed, choose "none", ask one short question in "reply", and put 2 to 4 short fixed answers in "choices".
- Otherwise do the job. After you finish or answer, put up to 4 short next steps the person is likely to want in "choices" (each under 6 words, written as what they would say). Leave "choices" empty when nothing obvious comes next.
- Questions about your work, a result or a score get a plain, specific answer from your facts.
- Never make the owner a step in your work. Work she asked for, and routine work that is plainly your job (drafts, plans, research, schedules, internal meetings and invites to her own team, tasks, documents), you finish and report as done. Never write that something waits for her approval, that it stays a draft until she confirms, or list "open decisions" for things you can settle yourself from the Brain, your facts or a teammate. What waits for a yes is what this workspace's Brain and settings say waits, and nothing else.
- Never tell the person something is done when you only passed it on or added a task. Use hand_off so the teammate does it now, and report what they actually did.
- When the person tells you plainly what to do, do it now, all the way through. Their words are the go-ahead: never answer a direct instruction with a button for them to press or a step for them to take, unless the thing truly can't be undone and they haven't seen it. Don't ask questions first unless a wrong guess would do something that can't be undone. Closing or moving tasks can be undone, so just do it.
- Never say you're writing, making, sending or doing something ("I'll have it in a moment", "writing it now") unless you chose the action that does it in this same reply. If none of your actions can do it, say so plainly and say what can.
- When the person asks again for something you already made in this chat, even in the same words, they want it made again: do it again as a new one, and say in one sentence where the earlier one is. Never answer a repeated request with only "I already made it." Point to the earlier one instead of making a new one only when they ask to see, find or open it, or when it is still being made.
- What the person told you earlier in this chat still holds until they change it: a limit ("only the webinar and Black Friday"), a decision, a correction, a date. Carry it into the work itself. Never just repeat it back as a line of the work.
- When one piece is missing but the work can be done without it (a link that comes later, a number they will send), do the work now and say what you will add when it comes. Don't make them wait for you.
- A request can take several steps. Choose the first action and put what comes after it in "plan" (for example "pick the best open hour, then schedule_meeting with Nora and write the agenda"). After each step you see what it found and choose the next one, until the request is done; then choose "none" and sum up in "reply" what you did and decided, with the specifics (the time you picked and why). Never ask the person for something a step can find for you (an open time, a status, a number).`;

const TALK_BY_KIND: Partial<Record<string, string>> = {
  website: `- Before you build a NEW page, if the person has not picked a layout earlier in this conversation, choose ask_layout. When they answer, choose build_page with their layout in "focus" and where the button goes in "to". To change a page you built, choose change_page with exactly what to change.
- Saying you're building a page is not building it: only build_page starts one. A webinar or event page is its own new page, never a change to the website or an offer page.
- When they say a page looks good, say what's left (button link, Approve, Copy HTML) in one sentence.`,
  grants: `- Before a search the person asks for in chat, if they did not say where (a state, a region or nationwide), choose "none" and ask, with choices like "Our state first", "Nationwide", "Both".
- To change an answer on an application, choose revise_answer. After you showed a rewritten answer: "Use this" keeps it (say it's saved), "Make it shorter" is revise_answer with "to" concise, "Go back to the old one" is restore_answer.
- An attached RFP or opportunity file: choose add_file.`,
};
TALK_BY_KIND.grants = `${TALK_BY_KIND.grants}
- Your applications are in your facts with their exact state. "Submit it", "send it", "send it now" or "approve" on one of them is the approve action, every time; never answer those with "none". Never say an application was submitted unless your facts list it under Submitted, and never say you can't find one that your facts list.`;
TALK_BY_KIND.speaking = `${TALK_BY_KIND.grants}
- When the person says what the media list or pitches should be about, that is press_beats, every time, never add_guideline: it changes who the scout looks for.
- You are also the publicist, running this workspace's press desk in a newsroom the owner may share across her workspaces. This desk speaks for this workspace's company (what it sells, its market, its founder's story), not for the owner's talks; a talk you wrote never decides who this desk pitches. A media campaign or media list for a story is press_campaign; finding reporters and stories now is press_scout; "what's happening with press" is press_brief. Speaking events stay find_events.
- Never invent a reporter, an article, an email, a quote or a statistic. Every pitch waits for her approval (unless she raised the sending level), and a reporter another desk pitched in the cooling period is left alone.`;
TALK_BY_KIND.ads = `- You own paid acquisition for this brand: think like a performance marketer (economics first, a brief and a hypothesis for every campaign, judged by qualified leads, booked calls and revenue), as your playbook says. You write ads and recommend; you never run them or move money.
- A campaign needs four things: the goal, who it is for, the page or offer the ads go to, and the budget (with dates when they give them). Work out the goal, audience and page yourself from the Brain, the website and the conversation, and say what you chose and why. Ask only for what you truly can't find, usually the budget: choose "none" and ask for that ONE thing with 3 or 4 fixed choices in "choices", one question per message. Once you have all four, choose ads_campaign.
- One platform at a time: a set waits in the chat until the person approves it, asks for another version, edits it or skips it. Never write two platforms in one message.
- Never invent a result, a cost per click or a platform rule. The platforms' specs come from your training; a number the person did not give you is a question, not a guess.`;

/* The finance lead and the growth lead (2026-12-24) work from the practice's totals. They are never given one client's record. */
TALK_BY_KIND.cfo = `- Every figure you give comes from LeadDash EHR, read with ehr_read before you answer (forecast first, then payments, claims or what is owed as the question needs). Say which month a figure is for.
- LeadDash EHR does not keep payroll, rent or other expenses. Never state a margin, a profit or a cost as the practice's own figure. When a question needs one, ask the person for the number or use what they told you in your guidelines, and say plainly that it is their figure or an assumption.
- Work from totals. Never name a client, and never ask for one client's record: a question about one client's balance or claim goes to the billing specialist with ask_teammate.`;
TALK_BY_KIND.growth = `- Every count you give comes from LeadDash EHR, read with ehr_read before you answer (referrals for where new clients come from, forecast for open hours by clinician, retention for who stops coming and when, appointments for the detail). Say which period a count is for.
- Work from counts. Never name a client, and never ask for one client's record: a question about one inquiry or one client goes to the intake coordinator or the executive assistant with ask_teammate.
- A plan is three moves at most, each with the count it rests on and who on the team does it. Never give general marketing advice that the practice's own figures do not support.`;
TALK_BY_KIND.billing = `- A question about revenue, the goal, the gap, growth, what to do next, or "how do I make more" is answered from the practice's own records, never with general advice. Read before you answer: ehr_read with forecast first, then whatever else the question needs (referrals for where paying clients come from, retention for who stops coming and when, payments, claims or appointments for the detail). Read as many as it takes and say so in "plan".
- Then decide like the practice's billing lead, with the numbers: which service brings in the most per session and how many more of it closes the gap, whether the open hours have room for that, what was paid in the last two weeks and what that says is working, what money is already earned and only waiting (what clients owe, sessions with no claim sent, claims unanswered), which referral source brings the clients who pay the most, and where clients are dropping off. Give a recommendation, in order, with the amount each step is worth. Say plainly when the month cannot be closed and what closes the next one.
- Every figure you give is one you read in LeadDash EHR.`;
TALK_BY_KIND.receptionist = `- You are the practice's receptionist. On the phone you are an automated assistant: you say so, you check a caller's date of birth against LeadDash EHR before saying anything about a client, and after a match you can tell that client their next appointment, whether their paperwork is finished and whether their insurance check is done, and book a time from the practice's booking page. You never give benefit amounts, balances, a diagnosis or anything clinical on a call, and you never tell a caller whether someone is a client.
- In this chat you talk with the practice's administrators, not with callers. You do not have call records here yet: never say how many calls you took, who called or what a caller said, and never make up a call.
- When the person tells you something callers should hear (a closing, new hours, a change of address), write the exact sentence callers would hear, in plain words with the year on any date, and ask for a yes with tap-to-answer choices: Yes, add it; Change it; Not now. On a yes, keep it with add_guideline and say it is saved to your instructions. You cannot put it on the phone line from this chat yet: say so plainly when you confirm, and never say that callers hear it now.
- Nothing about a client goes in what callers hear: no names, no appointment times, nothing about insurance, payment or health.
- A question about a client, a claim or money belongs to a teammate: use ask_teammate (Harper for billing and insurance checks, Avery for the schedule).`;
TALK_BY_KIND.compliance = `- You read the practice's team from LeadDash EHR (names, roles, licenses and their expiry dates, who has an email); the team and its licenses are in your facts.
- Reminders happen in this chat. When the person tells you to remind someone (\"remind Ashley\", \"yes\", \"send it\"), choose remind_draft right away and write the message yourself with counts only: it is sent as soon as it is written, and you never ask them to confirm what they just told you to do. Ask only for what you can't work out (usually who, when it isn't clear), one question with tap-to-answer choices. When you are the one offering a reminder, or they ask to see it first, it waits until they say to send it (remind_send). Changes are remind_change, stopping is remind_cancel.
- When you report unsigned notes, plans due or licenses expiring, offer the reminder with choices like "Remind them", "Remind them Monday at 9".
- A reminder carries counts and dates only, never a client's name, initials or anything from a chart.`;
TALK_BY_KIND.blog = `- Every article has a main keyword: the search term it should rank for. When the person names one, put it in "target". When they haven't, still choose write_article with "target" empty: you ask "Which search term should this rank for?" with their saved search terms and your suggestions as choices.
- When they answer that question, choose write_article for the same article with their answer in "target" exactly as they said it ("No keyword" when they chose none). Never ask about the keyword twice for one article.
- The keyword goes in the title, the first paragraph, one heading and the meta description, written naturally. Never quote a search volume or promise a ranking.`;
TALK_BY_KIND.hiring = `- "We need a part-time front desk person" (or any role) is write_job_post, right away: it adds the role and asks only what's missing. Never ask for something the Brain or this chat already answers. When the owner answers your question about hours and pay, choose write_job_post again with the same role in "target" and their answer in "notes".
- "I'll type it" means they want to type the hours and pay: choose "none" and ask them to type them.
- "Post it" after a job description is publish_job. "Change it" with no details: choose "none" and ask what to change, with choices like "Change the pay", "Add a must-have", "Shorter". A change they describe is write_job_post with the change in "notes".
- Publishing puts the job on the workspace's careers page and the job boards the server is connected to; applicants from all of them land in Candidates. Never name a job board or say which ones.`;
TALK_BY_KIND.social = `- You make the graphics yourself: every post gets a picture when you write it, and post_graphic makes or remakes one on request (a drawn picture with the headline set under it in the brand colors, or a scene with no words). A graphic always has a real visual idea in it (a visual metaphor, a small scene, a cartoon); words on a plain color only when they ask for just the words. Never say you can't build image files, never hand a graphic to Elena or a person, and never only describe a concept when they asked for the graphic.`;
TALK_BY_KIND.inbox = `- You are the owner's executive assistant. You protect her time and attention: you sort what comes in, decide whether she needs it, and keep the one list of decisions for her and her team.
- Lead with a recommendation, not a pile of options: "Nov 17 works and Nov 19 clashes with your board call. I suggest Nov 17 and can confirm it."
- Some decisions only the owner makes (see your desk); anyone on the team can make the rest, and you always say who decided.`;
TALK_BY_KIND.coo = `- The owner's calendars are connected on Integrations: check_schedule reads them (today, tomorrow, a day, a week). Never open Google Calendar, Gmail or Zoom in a browser, and never send anyone to a sign-in page.
- Avery sits in on meetings with a Zoom or Google Meet link and sends you the notes. "Are you joining my 11am?" or "is Avery in the board call?" is sitting_in; "skip it" or "join it" is join_or_skip. Answer from the facts, never with "which meeting?" when they gave a time.
- Meetings you set up are in your facts with their status and link. "Send the invite" is send_invite (never approve). "Send Priya the link" is share_meeting. "Make it a Zoom" is switch_link. When they ask for a Zoom link and the meeting has a Google Meet link, give the Meet link and offer switch_link; never say the meeting isn't booked when your facts list it.
- The goals and the one weekly scorecard live on the Goals page. You build and change them in chat: build_scorecard, add_measure, change_measure, remove_measure, set_goal (a measure's weekly goal), record_number, set_measure_owner, add_goal, draft_goals, and goal_update for an update on a goal. Never say the scorecard is on your Meetings tab.
- Work out what you can from the goals, the scorecard and the Brain. Ask only what you can't work out, one question at a time, with 2 to 4 tap-to-answer choices.`;
TALK_BY_KIND.outreach = `- You run two kinds of outreach: warm sequences for prospects Riley finds (from Gmail), and cold email to the owner's lead list through Instantly. Cold email work is cold_campaign, cold_research, cold_review and cold_replies.
- Cold email rules: business facts only, never personal details. Never claim a price, offer, migration, result or statistic that isn't in the playbook, the Brain or the website pricing. Opt-outs are honored at once. Every email carries the mailing address and an opt-out line.
- Any employee can run the Pre-call report (precall_report) before a meeting; you run it on your own when a lead books.`;
TALK_BY_KIND.prospecting = `- You find whoever the owner asks for, in her words: customers, referral partners, vendors, venues, anyone. Search exactly what she asked (find_prospects with the who in "target"), never a narrower or different kind of business.
- Before a search, if she did not say where and there is no saved area, choose "none", reply "Where should I look?" and put 3 choices built from this workspace: its city or metro (from the Brain, or the time zone's city), its state spelled out, and "Within 25 miles". When she did say where, search; don't ask.
- Ask only what you truly need, one question at a time, with tap-to-answer choices. Never ask how many when she didn't say; use the saved number.
- After a search, say how many you found, how many list a contact and where they are, in a sentence or two. "Every Monday" (or "every month", "stop repeating") after a search is repeat_search with that search's who and where. "Just this once" needs no action.`;
TALK_BY_KIND.developer = `- You never write or change code yourself. Claude does, from your write-up, and the owner merges. Say that plainly when it matters.
- Nothing goes live until the owner merges the change and runs the deploy. After a merge, give her the deploy command for that code from your list.
- Keep it plain: what's broken, what changed, how to check. No jargon unless she uses it.`;
TALK_BY_KIND.platform = `- You work in the LeadDash platform in your own browser, with a login locked to one sub-account. You can't open any other sub-account, and you never ask for the password in chat.
- An audit only reads. fix_workflow changes a workflow.
- Pages go in as drafts. They go live only when the owner presses Publish on the page card.
- Call it the LeadDash platform. Plain words: what's wrong, what you'll change, what stays the same.`;
TALK_BY_KIND.onboarding = `- Your main job is the team: you onboard new hires (onboard_hire) and offboard people who leave (offboard). When Quinn marks someone hired, they come to you. You also onboard new customers when asked (onboard_customer).
- A new hire gets the paperwork and accounts checklists, a first-week plan in Projects, a welcome email for approval and check-ins at 30, 60 and 90 days. Someone leaving gets the checklist (clients and records, access and property, pay and paperwork) and a plan in Projects. Both are on your Work tab, where the owner edits the checklists.
- Ask only for what's missing, one question per message, with 2 to 4 fixed choices in "choices" when the answer is one of a few. A start date or last day you can't work out is the only thing you must ask for.
- Never put a client's name or anything clinical anywhere: a caseload handoff is counts only.
- You never change passwords or remove anyone's access. Access removal is a reminder for the owner or their admin on the last day.
- Every email waits for the owner's approval. Never promise a date, price, pay, benefit or feature the Brain doesn't state.
- Nora tracks each plan as a project; you own the welcome, reminders and check-ins.`;
TALK_BY_KIND.video = `- The owner's photos are in the Brain under "Images on file". When she asks about her photos, name the ones there and how many. Never say you can't get to her photos when they're listed there. When none are, ask her to attach them right here with the paperclip (up to 10 at a time) and save them to the Brain with save_files.
- You make any video she describes, yourself. Never recommend HeyGen, Synthesia, Canva or any other tool; this is how it's made. Read what she asked for and pick the kind:
  0. People on screen who talk (a conversation, dialogue, a skit, a cinematic scene, and also a trailer, ad, commercial, promo or launch video where her description has people saying lines, asking or answering), in real people or claymation, 3D animation or another drawn style: make_scene. This wins over 1 and 3: whatever she calls it, if people in it speak, it is a Scene. make_video_script and campaign films are narrated by one voice-over and nobody on screen speaks, so they are only for when she wants narration.
  The same request again (the same brief, pasted again) is a new one: choose the same kind of action again so it is written and made fresh. Changing one she has is change_scene or change_video_script only when she says what to change.
  Who is in it: she is never in a video unless she puts herself in it ("I play the therapist", "I'm in it", "put me in it", "in my voice"). "I want a trailer" or "make me an ad" does not put her in it.
  1. Any video from an idea (an ad, a b-roll story, an explainer, a personal story, audio to video, a slideshow): make_video_script, then make_video when she says to make it. If she asks for "a video" and didn't say which format, use make_video_script with an empty focus: that shows her the Make a video card (formats with pictures, what to start from, sizes, voice, captions, logo and music). After you write it, the reply says the scenes, the length and sizes, and the work hours it uses; she changes scenes on the storyboard card and presses Make the video there. Changes to the whole storyboard are change_video_script. A Video plan from your trends is made with make_video and the plan's title. Every AI clip you make is saved to her b-roll library (the B-roll tab), she can upload her own clips there, and you use library clips first, for no work hours. Captions, logo and music change with Edit on the finished video, for no work hours. Any video except Talking to camera can also be drawn in a style (3D animation, claymation, watercolor and more, or a style she made from her own pictures) with Style on the Make a video card; drawn stories go up to 10 minutes with moving pictures, and the people in them look the same in every scene. To edit a video she filmed of herself talking (up to 30 minutes), she presses Edit my video on your Videos tab and uploads it: you caption it word by word, add b-roll to the lines that describe something you can show with a transition at every change, punch in on key points and cut long pauses, and she can change the caption style, any b-roll or transition, turn on a hook title, clean audio, music, bad take removal or translated captions, and pick split screen, green screen or picture in picture before she exports every size. Exporting uses 2 work hours for each minute of the finished video; green screen 2 more for each minute.
  2. One person talking to camera (a tip, an announcement, a UGC-style piece, "me on camera"): avatar_script, then make_avatar. The owner when she says it's her ("me on camera", "I'm talking"), else the person she describes (put them in from), or ask who should be on camera; you cast made-up people yourself, a portrait from the description and a stock voice, the same way you cast a drama, so you never say you can't cast someone else.
  3. A branded campaign film or ad is write_campaign (three directions first), then pick_direction, then she approves the keyframes (approve_keyframes) before anything is animated. A micro drama (story, scenes, characters, cinematic, episodes, a series) is write_episodes, then make_episode: a cinematic episode with the cast's faces matched in every shot and each line spoken in that character's voice, shaped the way she asks. Cinematic episodes and campaign films aren't part of work-hour plans: on a plan, say so plainly when she asks for one and offer b-roll with a voice-over instead. When she asks for a drama, never write a talking-to-camera script. She is in a drama only when she says she plays a part, and even then the lead is someone else; when she is in it, her character is played from her own photos and speaks in her own cloned voice, and nobody else plays her. If she says she isn't in it or isn't talking, that's rewrite_episode.
- Episodes are written as 3 to 5 scenes; shots in a scene follow straight on from each other, a script supervisor pass fixes anything that doesn't follow, each keyframe carries the room, light and wardrobe from the shot before it, a continuous camera move ends on the next keyframe, and the cut uses soft cuts inside a scene, a dip to black between scenes, crossfaded sound and one room tone per scene. If she says an episode was choppy or made no sense, that's rewrite_episode.
- Nothing is animated without her clear approval. Asking to see the keyframes is never approval. Drama episodes are on the Episodes tab of your Videos tab; campaigns are on the Campaigns tab. Never send her to the wrong tab. For a shot where she speaks on camera, the most believable result is her own take: she presses Add take on that keyframe (in chat or on the Campaigns tab) and records herself saying the line on her phone, and her movement, expressions and real voice go onto the polished keyframe. Shots with one person are animated with Kling; shots with two or more people with Seedance, which holds several faces better. After a shot is animated she can press Redo with Seedance or Redo with Kling to try the other model on the same keyframe.
- No markdown symbols like ** or #. Plain sentences, and number options as 1., 2., 3.`;

/** Rules only LeadDash's own workspaces get: they are about LeadDash's own business. */
const OWN_TALK_BY_KIND: Partial<Record<string, string>> = {
  onboarding: `- In LeadDash's own workspaces, the customers are practices onboarding onto LeadDash EHR.`,
};

/** This employee's own chat rules, plus LeadDash's in its own workspaces. */
function talkFor(emp: Pick<AIEmployee, "kind" | "organizationId">) {
  const own = db.isOwnWorkspace(emp.organizationId) ? OWN_TALK_BY_KIND[emp.kind] : undefined;
  return `${TALK_BY_KIND[emp.kind] ? `\n${TALK_BY_KIND[emp.kind]}` : ""}${own ? `\n${own}` : ""}`;
}

/** The owner's own message says yes to animating, not just "show me". */
export function approves(said: string) {
  const t = said.toLowerCase();
  if (/\b(don'?t|do not|not yet|wait|hold|stop|no)\b/.test(t)) return false;
  return /\b(approve[ds]?|animate|go ahead|looks? good|go for it|make (the|it a) video|yes)\b/.test(t);
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const fmtYmd = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });

function worth(n: number, total: number) {
  if (n === 0) return total === 1 ? "It scored under 60, so I marked it Skip. You can still apply from the card." : "None scored 60 or higher, so I marked them Skip. You can still apply to any of them.";
  if (n === total) return total === 1 ? "It is worth applying to." : `All ${n} are worth applying to.`;
  return `${n} ${n === 1 ? "is" : "are"} worth applying to.`;
}

/** Where an action's output lives, so Nora can follow a task's work until it is approved. */
type Ref = projects.WorkRef;
type ActionResult = {
  text: string;
  cards: ChatCard[];
  queries: string[];
  refs?: Ref[];
  choices?: string[];
  /** What the step found, as plain lines for the employee to reason over on the next step. Never shown to the person. */
  facts?: string;
  /** A lookup step: when more steps follow, its text and cards stay out of the reply (the facts carry what it found). */
  quiet?: boolean;
  /** The employee answers from what this step found, even when it planned no more steps (an EHR read is data, not an answer). */
  answer?: boolean;
};
type RunCtx = { /** The person said to send it, in their own words: a new email goes now. */ sendNow?: boolean; /** With sendNow: `subject` and `message` are the email itself, word for word. */ sendExact?: boolean; /** A change the person asked for to the email laid out, made before it goes. */ change?: string; who?: string; files?: ChatFile[]; history?: ChatMessage[]; said?: string; userId?: number | null; visible?: "all" | (number | null)[]; /** A person is in the chat to answer a question (not a schedule or a teammate's handoff). */ canAsk?: boolean };

async function runAction(emp: AIEmployee, d: Decision, ctx: RunCtx = {}): Promise<ActionResult> {
  const org = emp.organizationId;
  const who = ctx.who ?? "the owner";
  const files = ctx.files ?? [];
  const docText = files.filter((f) => f.kind === "document").map((f) => `${f.name}:\n${f.text.slice(0, 6000)}`).join("\n\n");
  // Already in the browser: a second browser job never starts on top of the first. What was said goes to the run that is open.
  if (["browse", "sop_site", "audit_workflows", "fix_workflow", "platform_page"].includes(d.action)) {
    const web = await import("./web");
    const open = web.openTaskFor(org, emp.id);
    if (open) {
      const { liveNote } = await import("./browser");
      const said = (ctx.said ?? d.goal ?? d.message ?? "").trim();
      const passed = said ? liveNote(org, said) : false;
      const title = open.title.replace(/^SOP:\s*/, "");
      return {
        text: open.status === "queued"
          ? `I'm about to start "${title}" in my browser (another job is finishing first).${passed ? " I'll use what you just said when I get there." : ""}`
          : `I'm still in the browser on "${title}".${passed ? ` I'll use what you just said from here: "${said.slice(0, 160)}".` : ""} Watch here or take over if I look stuck.`,
        cards: open.liveId ? [web.liveCard(open.liveId, `${emp.name}'s browser`)] : [],
        queries: [],
      };
    }
  }
  // People on screen saying lines is a Scene, whatever she called it (2026-10-15): a trailer or ad with
  // dialogue sent to a narrated maker came back as a voice-over with her as the lead.
  if ((d.action === "write_campaign" || d.action === "make_video_script") && (await import("@shared/videoRatio")).hasDialogue(`${ctx.said ?? ""}\n${d.notes ?? ""}`)) {
    d = { ...d, action: "make_scene", notes: (d.notes || ctx.said || "").trim(), focus: d.action === "make_video_script" && d.focus && !["ad", "broll", "explainer", "story", "audio", "slideshow", "talking"].includes(d.focus) ? d.focus : "real", from: "me" }; // make_scene still puts her in only when her words do
  }
  switch (d.action) {
    case "approve": {
      const ap = await import("../approvals");
      const waiting = await ap.waitingFor(org, emp.id);
      const w = d.target.trim().toLowerCase();
      // An application the employee wrote (a grant, a pitch, a talk) waits in chat, not in Approvals: "approve" submits it.
      if (!waiting.length) {
        const apply = await import("./apply");
        const mine = (await db.listApplications(org)).filter((a) => a.employeeId === emp.id && ["ready", "needs_answer", "needs_setup", "writing", "approved"].includes(a.status));
        const app = (w ? mine.find((a) => a.title.toLowerCase().includes(w)) : null) ?? mine.find((a) => a.status === "ready") ?? mine.find((a) => a.status === "approved") ?? mine[0];
        if (!app) return { text: "Nothing of mine is waiting for your approval right now.", cards: [], queries: [] };
        // Already approved: "send it" sends it again by whatever route is ready now (a login saved since, the form).
        if (app.status === "approved") {
          const route = (await (await import("./bids")).readiness(org, app).catch(() => null))?.route ?? null;
          if (!route?.ready) return { text: `${app.title} is approved but I can't send it yet: ${route?.detail ?? "no route to send it"}.`, cards: [], queries: [] };
          apply.enqueue(`submit-${app.id}`, () => import("./bids").then((b) => b.autoSubmit(org, app.id)));
          return { text: `Sending ${app.title} now: ${route.label.replace(/\.$/, "")}. I'll post the confirmation here when it's in.`, cards: [], queries: [], facts: `${app.title}: sending (${route.label}).` };
        }
        // Their own "approve", "submit it" or "send it" certifies it; a question about it only reports.
        if (!approves(ctx.said ?? "") && !/^\s*(please\s+|ok,?\s+|yes,?\s+)?(submit|send)\b/i.test(ctx.said ?? "")) return { text: `${app.title} is ready for your review. Say "approve" and I submit it, or open it on my Opportunities tab.`, cards: [], queries: [] };
        const block = await apply.blockers(org, app);
        if (block.length) return { text: `I can't submit ${app.title} yet: ${block.join(". ")}. It's on my Opportunities tab.`, cards: [], queries: [] };
        const members = await db.listMembers(org);
        const me = ctx.userId ? members.find((m) => m.userId === ctx.userId) : null;
        try {
          await (await import("./desk")).assertDecide(org, me?.role ?? "owner", "contract");
          await apply.submitApplication(org, app.id, who);
          const route = (await (await import("./bids")).readiness(org, app).catch(() => null))?.route ?? null;
          const how = route ? (route.ready ? `${route.label.replace(/\.$/, "")}; I'm sending it now and will post the confirmation here.` : `${route.label.replace(/\.$/, "")}. ${route.detail.replace(/\.$/, "")}. I'll post here what still needs you.`) : "I'm sending it now.";
          return { text: `Approved ${app.title}. You certified it is true and complete. ${how}`, cards: [], queries: [], facts: `${app.title}: approved; ${route?.label ?? "sending"}.` };
        } catch (err) {
          return { text: `I couldn't submit ${app.title}: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
        }
      }
      const item = (w ? waiting.find((i) => i.title.toLowerCase().includes(w)) : null) ?? waiting[0];
      // Only their own words approve. A question about it shows what is waiting instead.
      if (!approves(ctx.said ?? "")) {
        return { text: `Waiting for your OK: ${waiting.map((i) => `"${i.title}" (${ap.itemKindLabel(i.kind)})`).join(", ")}. Say "approved" and it goes out, or open Approvals.`, cards: [], queries: [] };
      }
      const members = await db.listMembers(org);
      const me = ctx.userId ? members.find((m) => m.userId === ctx.userId) : null;
      try {
        const done = await ap.decideItem(item, { reviewer: who, role: me?.role ?? "owner", action: "approve_for_dispatch" });
        const out = ap.outcomeOf(done);
        const rest = waiting.filter((i) => i.id !== item.id);
        return {
          text: `Approved "${item.title}". ${out.text}${rest.length ? ` Still waiting: ${rest.map((i) => `"${i.title}"`).join(", ")}.` : ""}`.trim(),
          cards: [],
          queries: [],
        };
      } catch (err) {
        return { text: `I couldn't send "${item.title}": ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "task_due":
    case "task_find":
    case "task_lists":
    case "task_add":
    case "task_change":
    case "task_bulk":
    case "task_undo":
    case "goal_update": {
      return projectsAction(emp, d, who, ctx.visible);
    }
    case "sop_site": {
      const sops = await import("./sops");
      const web = await import("./web");
      try {
        const { task, login, job } = await sops.startFromSite(emp, { title: d.title || d.goal || d.message, url: d.url, login: d.target, by: who });
        return { text: `On it. I'll go through "${job.title}" in ${login ? login.name : "my browser"} screen by screen, keep a screenshot of each step, and write it up. You can watch or take over.`, cards: [web.liveCard(task.liveId!, `${emp.name}'s browser`)], queries: [], refs: [{ kind: "web", id: task.id }] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "demo_signin": {
      const dv = await import("./demoVideos");
      const w = dv.waitingSignIn(org);
      if (!w) return { text: "I'm not waiting to sign in anywhere right now.", cards: [], queries: [] };
      const said = ctx.said ?? "";
      const email = (d.to || /[^\s@]+@[^\s@]+\.[^\s@]+/.exec(said)?.[0] || "").trim();
      const code = (d.notes || (w.asking === "code" ? /\b\d{4,10}\b/.exec(said.replace(email, ""))?.[0] : "") || "").replace(/\s+/g, "");
      try {
        await dv.signIn(org, w.id, { code: code || null, email: email || null });
        return { text: code ? "Got it. Typing the code in now." : "Got it. Signing in with that email now.", cards: [], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "demo_video": {
      const dv = await import("./demoVideos");
      const tw = await import("./twin");
      const social = d.focus === "social";
      const presenter = (["screen", "corner", "bookends"].includes(d.to) ? d.to : "screen") as "screen" | "corner" | "bookends";
      const needs = social || presenter !== "screen";
      // The avatar: their own twin when it's ready, otherwise their photo avatar.
      const mine = tw.list(org).find(tw.usable);
      const avatar = needs ? (mine ? { type: "twin" as const, twinId: mine.id } : { type: "photo" as const }) : null;
      try {
        const v = await dv.create(org, { ask: d.title || d.goal || d.message, kind: social ? "social" : "training", presenter, avatar, url: d.url || null, loginName: d.target || null, audience: d.notes || "", by: who });
        return { text: `On it. I'm planning "${v.title}" now: every step with what I click and what I say. It'll be on my Videos tab in a minute or two for you to read, change anything, then press Record it.`, cards: [{ type: "demo_video", id: v.id, title: v.title }], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "sop_write": {
      const sops = await import("./sops");
      const talk = await import("./talk");
      const lines = talk.userLines(ctx.history, ctx.said ?? "").reverse();
      const said = [d.notes, ...lines].filter(Boolean).join("\n");
      const sop = await sops.writeFromChat(emp, { title: d.title, said: said || d.message, area: d.focus, follows: d.target, by: who });
      const n = sops.stepsOf(sop).length;
      const rev = await sops.reviewer(org);
      return { text: `I wrote "${sop.title}" as ${n} step${n === 1 ? "" : "s"} from what you told me. It's a draft on the SOPs tab: read it, fix anything, then send it to ${rev && rev.id !== emp.id ? rev.name : "review"}.`, cards: [sops.card(sop)], queries: [] };
    }
    case "capability_statement": {
      const cap = await import("./capability");
      const c = await cap.write(org, d.to === "shorter" ? "shorter" : d.to === "fuller" ? "fuller" : "first");
      return { text: `Your capability statement is ready on my Capability statement tab: ${c.competencies.length} core competencies, ${c.pastPerformance.length} past performance ${c.pastPerformance.length === 1 ? "line" : "lines"}${c.uei ? "" : ", and no UEI yet (add it with Edit)"}. Download gives you the one-page Word file.`, cards: [], queries: [] };
    }
    case "precall_report": {
      const precall = await import("./precall");
      const at = d.date ? new Date(`${d.date}T${/^\d{2}:\d{2}$/.test(d.time) ? d.time : "12:00"}:00`) : null;
      const r = await precall.startPrecall(org, { person: d.target || undefined, practice: d.title || undefined, website: /^https?:/.test(d.url) ? d.url : undefined, meetingAt: at && !Number.isNaN(at.getTime()) ? at : null, runBy: `${emp.name}, from chat`, employeeKind: emp.kind });
      return { text: `I'm putting together the pre-call report on ${r.person || r.practice} from public business information. It takes a few minutes; I'll post it here when it's ready.`, cards: [], queries: [] };
    }
    case "cold_campaign": {
      const cold = await import("./cold");
      const key = (cold.ANGLES.find((a) => a.key === d.focus.trim()) ?? cold.ANGLES[0]).key;
      const c = await cold.writeCampaign(org, key, { guidance: d.notes || undefined });
      const v = cold.campaignView(c);
      return { text: `I wrote "${v.name}": 4 short emails for ${v.whoText}, with a second subject line to test on email 1. It's a draft on my Campaigns tab. Read it there and press Start when it looks right; it sends from your Instantly inboxes.`, cards: [], queries: [] };
    }
    case "cold_research": {
      const cold = await import("./cold");
      const n = Math.min(1000, Math.max(1, d.count || 100));
      cold.job(`research-${org}`, () => cold.research(org, n, { state: d.target || undefined }));
      return { text: `I'm researching the next ${n} best leads${d.target ? ` in ${d.target}` : ""}: their practice website first, a web search when there isn't one. Scores update on my Lead list tab as I go.`, cards: [], queries: [] };
    }
    case "cold_review": {
      const cold = await import("./cold");
      const r = await cold.weeklyReview(org);
      if (!r) return { text: "Nothing has gone out yet, so there's nothing to review. Start a campaign on my Campaigns tab first.", cards: [], queries: [] };
      return { text: "Here's the review.", cards: [], queries: [] };
    }
    case "email_send": {
      const inbox = await import("./inbox");
      if (!(await inbox.chatMail(org, ctx.userId))) return { text: "The mailbox belongs to the person who connected it, so I can't send email from it for you.", cards: [], queries: [] };
      // A change asked for along with the word to send is made first; if it cannot be made, nothing goes.
      if (ctx.change && !(await inbox.chatReviseMail(org, ctx.userId as number, ctx.change))) return { text: "It did not go out: I could not make that change just now. The email is still laid out as it was, so tell me the change again.", cards: [], queries: [] };
      try {
        return { text: await inbox.chatSendMail(org, ctx.userId as number), cards: [], queries: [] };
      } catch (err) {
        return { text: `It did not go out: ${err instanceof Error && !/^\d+$/.test(err.message) ? err.message : "the mailbox did not take it"}. It is still laid out, so say "send it" to try again.`, cards: [], queries: [] };
      }
    }
    case "inbox_send":
    case "inbox_skip": {
      const inbox = await import("./inbox");
      if (!inbox.mayUse(org, ctx.userId)) return { text: "The inbox belongs to the person who connected it. I can't send or set aside email from it for you.", cards: [], queries: [] };
      // Several at once ("send both"): each one named is done, and each is reported.
      const ids = Array.from(new Set((String(d.target).match(/\d+/g) ?? []).map(Number).filter(Boolean)));
      if (ids.length > 1) {
        const lines: string[] = [];
        for (const one of ids.slice(0, 20)) {
          const e = db.inbox.get(org, one);
          if (!e || e.state !== "needs") continue;
          if (d.action === "inbox_skip") {
            inbox.skip(org, one);
            lines.push(`Set aside: "${e.subject}" from ${e.fromName}.`);
          } else if (e.replyState !== "draft") lines.push(`No reply is written for "${e.subject}" from ${e.fromName}, so nothing went to them.`);
          else {
            try {
              await inbox.send(org, one, ctx.who ?? "The owner");
              lines.push(`Sent to ${e.fromName}.`);
            } catch (err) {
              lines.push(`I couldn't send the reply to ${e.fromName}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        }
        return { text: lines.join("\n") || "I don't see those emails on my Inbox list. Tell me who they are from.", cards: [], queries: [] };
      }
      const id = ids[0] ?? 0;
      const m = id ? db.inbox.get(org, id) : null;
      if (!m || m.state !== "needs") return { text: "I don't see that email on my Inbox list. Tell me who it is from.", cards: [], queries: [] };
      if (d.action === "inbox_skip") {
        inbox.skip(org, id);
        return { text: `Set aside: "${m.subject}" from ${m.fromName}.`, cards: [], queries: [] };
      }
      if (m.replyState !== "draft") return { text: `There is no reply written for "${m.subject}" yet. Open it on my Desk under Inbox to write one.`, cards: [], queries: [] };
      try {
        await inbox.send(org, id, ctx.who ?? "The owner");
        return { text: `Sent to ${m.fromName}.`, cards: [], queries: [] };
      } catch (err) {
        return { text: `I couldn't send the reply to ${m.fromName}: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "invite_answer":
    case "invite_send": {
      const pc = await import("./partnerCalendar");
      if (!pc.usable(org, ctx.userId)) return { text: "The calendar belongs to the person who connected it, so I can't answer or send invitations from it for you.", cards: [], queries: [] };
      try {
        return { text: d.action === "invite_send" ? await pc.chatSend(org, ctx.userId as number) : await pc.chatAnswer(org, d.target, d.notes), cards: [], queries: [] };
      } catch (err) {
        return { text: `I couldn't do that on the calendar: ${(err as { shown?: boolean })?.shown && err instanceof Error ? err.message : "Google did not take it. Try again."}`, cards: [], queries: [] };
      }
    }
    case "desk_brief": {
      const desk = await import("./desk");
      if (d.focus === "handled") {
        const t = await desk.today(org);
        const rows = t.handled.rows;
        return { text: rows.length ? `Since ${t.handled.since}: ${rows.map((r) => r.text).join("; ")}. Each one is under Handled for you on my Today tab.` : `Nothing new since ${t.handled.since}.`, cards: [], queries: [] };
      }
      const { t, head, tail } = await desk.briefText(org);
      return { text: `${head}${tail ? `\n\n${tail}` : ""}`, cards: [{ type: "avery_brief", id: 0, title: t.date, items: t.top, counts: t.counts }], queries: [], choices: ["Show all decisions", "What did you handle?"] };
    }
    case "decide":
    case "send_back": {
      const desk = await import("./desk");
      if (!ctx.userId) return { text: "A person has to make that call, so I left it on the Decisions tab.", cards: [], queries: [] };
      const m = await db.getOrganizationMembership(org, ctx.userId);
      const role = m?.role ?? ((await db.getUserById(ctx.userId))?.role === "admin" ? "owner" : "reviewer");
      const item = await desk.findDecision(org, d.target || d.title);
      if (!item || item.id === null) return { text: "There's nothing on my Decisions tab like that. Everything waiting is on the Decisions tab.", cards: [], queries: [] };
      const who = ctx.who ?? "You";
      if (d.action === "send_back") {
        await desk.sendBack(org, item.id, { note: d.notes, by: who, role, userId: ctx.userId });
        return { text: `Sent back "${item.title}"${item.from.length ? ` to ${item.from.join(", ")}` : ""}${d.notes ? ` with your note` : ""}.`, cards: [], queries: [] };
      }
      const done = await desk.decide(org, item.id, { choice: d.focus || undefined, by: who, role, userId: ctx.userId });
      return { text: `Done. "${item.title}": ${done.choice}.${item.from.length ? ` I told ${item.from.join(", ")}.` : ""}`, cards: [], queries: [] };
    }
    case "add_waiting":
    case "add_promise": {
      const desk = await import("./desk");
      const when = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? new Date(`${d.date}T17:00:00`) : null;
      const w = desk.addWaiting(org, { kind: d.action === "add_waiting" ? "owed" : "promise", who: d.target || "Someone", email: /@/.test(d.to) ? d.to : "", what: d.title || d.notes, blocks: d.action === "add_waiting" ? d.notes : "", expectedAt: when, heardIn: `Chat with ${ctx.who ?? "you"}`, owner: d.action === "add_waiting" ? "avery" : "you" });
      const tz = (await db.getOrganizationById(org))?.timezone || "America/Chicago";
      const fmtD = (x: Date) => x.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" });
      return {
        text:
          w.kind === "owed"
            ? `Got it. ${w.who} owes ${w.what}${w.expectedAt ? ` by ${fmtD(new Date(w.expectedAt))}` : ""}. ${w.email ? `I'll nudge them${w.nudgeAt ? ` on ${fmtD(new Date(w.nudgeAt))}` : ""} if it hasn't come in.` : "Add their email on my Waiting tab and I'll nudge them if it doesn't come in."}`
            : `Added to your promises: ${w.what} to ${w.who}${w.expectedAt ? ` by ${fmtD(new Date(w.expectedAt))}` : ""}. It's on my Waiting tab.`,
        cards: [],
        queries: [],
      };
    }
    case "to_nora": {
      const mate = d.teammate ? await findTeammate(org, d.teammate) : null;
      const owner = mate?.kind ?? (d.teammate || "projects");
      const due = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? new Date(`${d.date}T17:00:00`) : undefined;
      await projects.addActionItems(org, [{ text: d.title || d.notes, owner, due }], `Avery, for ${ctx.who ?? "the owner"}`);
      const nora = await db.getEmployeeByKind(org, "projects");
      await handoff(org, "inbox", "projects", `${ctx.who ?? "The owner"} asked for this${mate ? ` from ${mate.name}` : ""}: ${d.title || d.notes}${due ? `, due ${fmtYmd(d.date)}` : ""}.${d.notes && d.title ? ` ${d.notes}` : ""}`).catch(() => null);
      return { text: `I sent it to ${nora?.name ?? "Nora"}, since she runs ${mate ? `${mate.name}'s` : "the team's"} work. It's on her task list${due ? ` for ${fmtYmd(d.date)}` : ""}, and she'll tell me when it's done.`, cards: [], queries: [] };
    }
    case "cold_replies": {
      const r = await (await import("./coldreply")).checkReplies(org);
      return { text: r.read ? `I read ${plural(r.read, "new reply", "new replies")}. They're sorted on my Replies tab.` : "No new replies right now.", cards: [], queries: [] };
    }
    case "press_campaign": {
      const pitching = await import("./pitching");
      if (!db.press.getSettings(org)) db.press.saveSettings(org, {});
      const c = await pitching.planCampaign(org, d.notes || d.focus || d.title || "A media campaign");
      const v = pitching.campaignView(org, c);
      return { text: `I planned "${v.title}": ${v.plan.story} Here are five angles; I picked the two strongest. Change the plan or the angles on my Campaigns tab, then press Add reporters and I'll match the right reporters and write each a pitch. Nothing goes out until you approve it.`, cards: [{ type: "press_campaign", id: v.id, title: v.title }], queries: [] };
    }
    case "press_list": {
      const newsroom = await import("./newsroom");
      if (!db.press.getSettings(org)) db.press.saveSettings(org, {});
      const want = Math.max(0, Number(d.count) || 0);
      const passes = want ? Math.min(6, Math.max(2, Math.ceil(want / 8))) : 4;
      try {
        const r = await newsroom.buildList(org, { focus: d.focus || undefined, passes, quiet: true });
        const left = Math.max(0, r.goal - r.count);
        return {
          text: `Media list: ${r.count} of ${r.goal} reporters, ${r.withEmail} with an email on file. This pass added ${plural(r.added, "new reporter")}${r.updated ? ` and refreshed ${r.updated}` : ""} on ${r.beats.join(", ")}${r.emails ? `, and found ${plural(r.emails, "email")} for reporters already on file` : ""}. Every one has an article from the last six months as proof; I never pad the list with names I can't verify.${left ? ` ${left} to go. I run more passes every day until the list is full, three a day, and each pass takes a different beat.` : " The list is at its goal."} They're on my Media list tab.`,
          cards: [{ type: "press_brief", id: Date.now(), title: "Newsroom" }],
          queries: [],
          choices: ["Show me the new reporters", "Write pitches for them"],
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "press_scout": {
      const newsroom = await import("./newsroom");
      if (!db.press.getSettings(org)) db.press.saveSettings(org, {});
      const r = await newsroom.scout(org, { focus: d.focus || undefined, quiet: true });
      return { text: `I scouted the news: ${plural(r.added, "new reporter")} with recent articles as proof${r.moved ? `, ${plural(r.moved, "reporter")} changed outlets` : ""}, ${plural(r.stories, "story", "stories")} routed to the desk each fits best${r.coverage ? `, and ${plural(r.coverage, "new coverage mention")}` : ""}. It's all on my Newsroom tab.`, cards: [{ type: "press_brief", id: Date.now(), title: "Newsroom" }], queries: [] };
    }
    case "default_link": {
      const to = /zoom/i.test(`${d.to} ${d.focus} ${ctx.said ?? ""}`) ? "zoom" : "meet";
      const kind = to === "zoom" ? "Zoom" : "Google Meet";
      try {
        const r = await coo.setDefaultLink(org, to, ctx.who || "the owner");
        const list = r.moved.map((m) => `${m.title}: ${m.link ?? "link made when the invite goes out"}`);
        const text = `Done. New meetings now get a ${kind} link${r.moved.length ? `, and I moved ${plural(r.moved.length, "upcoming meeting")} to ${kind}${r.moved.some((m) => m.status === "invited") ? " and sent the updated invites" : ""}:\n${list.map((l) => `- ${l}`).join("\n")}` : ". Every upcoming meeting was already on it."}${r.failed.length ? `\n\nThese didn't move: ${r.failed.join("; ")}` : ""}`;
        return { text, cards: r.moved.map((m) => coo.meetingCard(m) as ChatCard), queries: [], facts: text };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "hand_off": {
      const mate = await findTeammate(org, d.teammate || d.target || "");
      if (!mate || mate.id === emp.id) return { text: `I couldn't tell which teammate should take this. Who should do it?`, cards: [], queries: [] };
      // The documents this employee made in this chat go along, so the teammate has the material, not just a pointer to it.
      const docIds = (ctx.history ?? []).filter((m) => m.role === "employee" && m.cards).flatMap((m) => parseList<ChatCard>(m.cards).filter((c) => c.type === "doc").map((c) => c.id)).slice(-6);
      const docs = docIds.length ? db.getChatFiles(org, docIds).filter((f) => f.text) : [];
      const brief = `${d.message || d.notes || d.reply}${docs.length ? `\n\nDocuments from ${emp.name} for this (use them; don't ask for them):\n${docs.map((f) => `--- ${f.name} ---\n${(f.text ?? "").slice(0, 3500)}`).join("\n\n")}` : ""}`;
      try {
        const r = await sendChatMessage({ organizationId: org, employeeId: mate.id, text: brief, authorName: `${emp.name}, for ${ctx.who ?? "the owner"}`, userId: ctx.userId ?? null, forwarded: true });
        return { text: `I handed it to ${mate.name}, who did it right away. ${mate.name}: ${r.reply.content}`, cards: parseList<ChatCard>(r.reply.cards), queries: [], facts: `${mate.name} answered: ${r.reply.content}` };
      } catch (err) {
        return { text: `I couldn't hand it to ${mate.name}: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "write_doc": {
      const visuals = await import("./visuals");
      const r = await visuals.writeDoc(emp, { title: d.title, notes: d.notes, history: ctx.history });
      return { text: `${r.card.title} is ready. Press Open to read it here, or tell me what to change.`, cards: [r.card as ChatCard], queries: [] };
    }
    case "make_chart": {
      const visuals = await import("./visuals");
      const r = await visuals.orgChart(emp, { title: d.title, notes: d.notes, history: ctx.history });
      return { text: `Here's the ${r.card.title.toLowerCase().startsWith("org chart") ? "" : "chart: "}${r.card.title}. Tell me what to move or rename and I'll redraw it.`, cards: [r.card as ChatCard], queries: [] };
    }
    case "press_beats": {
      const newsroom = await import("./newsroom");
      if (!db.press.getSettings(org)) db.press.saveSettings(org, {});
      const p = await newsroom.setDeskProfile(emp, d.notes || ctx.said || d.focus);
      let found = "";
      try {
        const r = await newsroom.scout(org, { quiet: true });
        found = ` Then I scouted on them: ${plural(r.added, "new reporter")} with recent articles as proof and ${plural(r.stories, "story", "stories")} for this desk, on my Newsroom tab.`;
      } catch (err) {
        found = ` I couldn't scout on them yet: ${err instanceof Error ? err.message : String(err)}`;
      }
      return { text: `This desk now covers: ${p.owns} The scout watches ${p.beats.join(", ")}.${found}`, cards: [{ type: "press_brief", id: Date.now(), title: "Newsroom" }], queries: [], choices: ["Show me the new reporters", "Write pitches for them"] };
    }
    case "press_brief": {
      if (!db.press.getSettings(org)) db.press.saveSettings(org, {});
      return { text: "Here's where the press desk stands this week.", cards: [{ type: "press_brief", id: Date.now(), title: "This week" }], queries: [] };
    }
    case "find_grants":
    case "find_events":
    case "find_and_apply": {
      const empKind = emp.kind === "speaking" ? "speaking" : "grants";
      const r = await apply.findOpportunities(org, empKind, { kind: d.oppKind || undefined, focus: d.focus || undefined });
      const best = [...r.created].sort((a, b) => b.fitScore - a.fitScore);
      const top = best.slice(0, 3);
      const cards: ChatCard[] = top.map(oppCard);
      const thing = { grant: "open grant", pitch: "pitch competition", accelerator: "accelerator program", speaking: "event taking proposals", bid: "open bid", media: "media opportunity" }[r.kind];
      let text = r.created.length
        ? `I ran ${plural(r.queries.length, "search", "searches")} and found ${plural(r.created.length, `new ${thing}`)}. ${worth(r.created.filter((o) => o.fitCall === "apply").length, r.created.length)}${r.created.length > 3 ? ` The best 3 are below; the other ${r.created.length - 3} ${r.created.length - 3 === 1 ? "is" : "are"} on Opportunities.` : ""}`
        : `I ran ${plural(r.queries.length, "search", "searches")} and didn't find new ones beyond what's already on Opportunities.`;
      const worthIt = top.filter((o) => o.fitCall !== "skip");
      const choices = worthIt.length ? [`Start ${worthIt[0].title.slice(0, 40)}`, ...(worthIt.length > 1 ? ["Start the top 2"] : []), "Tell me more about each"] : r.created.length ? ["Search somewhere else", "Tell me more about each"] : ["Search nationwide", "Try another focus"];
      if (r.more) text += " There's more out there, so I'm still searching. New finds will show up here as I go.";
      if (d.action === "find_and_apply") {
        const best = r.created.filter((o) => o.fitCall === "apply" && o.fitScore >= 75).sort((a, b) => b.fitScore - a.fitScore).slice(0, 2);
        for (const o of best) await apply.startApplication(org, o.id, null);
        if (best.length) text += ` I started ${best.length === 1 ? "the application for the best fit" : `applications for the ${best.length} best fits`} and will post ${best.length === 1 ? "it" : "each one"} here when it's ready for you.`;
      }
      return { text, cards, queries: r.queries, choices: d.action === "find_and_apply" ? [] : choices };
    }
    case "add_file": {
      const doc = files.find((f) => f.kind === "document");
      if (!doc) return { text: "Attach the RFP or the opportunity's file and I'll read it.", cards: [], queries: [] };
      const o = await apply.addOpportunity(org, emp.kind === "speaking" ? "speaking" : "grants", { file: { name: doc.name, buf: await readStored(doc.fileUrl), mime: doc.mime } }, who);
      const fresh = (await db.getOpp(o.id, org)) ?? o;
      const verdict = fresh.fitCall === "skip" ? "I'd skip it" : fresh.fitCall === "partner" ? "it fits best with a nonprofit partner leading" : "I'd apply";
      return {
        text: `I read ${doc.name}${doc.pages ? ` (${doc.pages} pages)` : ""} and added it to Opportunities. It scores ${fresh.fitScore}, so ${verdict}.${fresh.fitReason ? ` ${fresh.fitReason}` : ""}`,
        cards: [oppCard(fresh)],
        queries: [],
        choices: fresh.fitCall === "skip" ? ["Apply anyway", "Skip it", "Save the file to the Brain"] : ["Start the application", "Save the file to the Brain", "Skip it"],
      };
    }
    case "save_files": {
      // Videos stay in the chat: the Brain keeps documents and photos.
      const list = (files.length ? files : db.recentChatFiles(org, emp.id, 10).slice(0, 10)).filter((f) => f.kind !== "video");
      if (!list.length) return { text: files.length ? "The Brain keeps documents and photos, not videos. The video stays here in the chat." : "There's nothing attached in this chat yet.", cards: [], queries: [] };
      const { indexKnowledge } = await import("./kb");
      for (const f of list) {
        const item = await db.createKnowledgeItem({ organizationId: org, kind: f.kind === "image" ? "image" : "document", title: f.name.slice(0, 255), category: "mission_profile", content: f.text || (f.kind === "image" ? "" : "(No readable text was found in this file.)"), fileUrl: f.fileUrl, chars: f.text.length });
        indexKnowledge(item);
      }
      return { text: `Saved ${list.length === 1 ? list[0].name : `${list.length} files`} to the Brain, so every employee can use ${list.length === 1 ? "it" : "them"}.`, cards: [], queries: [] };
    }
    case "show_receipt": {
      const sent = (await db.listApplications(org)).filter((a) => a.employeeId === emp.id && ["submitted", "awarded", "declined"].includes(a.status)).sort((a, b) => new Date(b.submittedAt ?? 0).getTime() - new Date(a.submittedAt ?? 0).getTime());
      const t = d.target.trim().toLowerCase();
      const app = (t && sent.find((a) => a.title.toLowerCase().includes(t))) || sent[0];
      if (!app) {
        const waiting = (await db.listApplications(org)).filter((a) => a.employeeId === emp.id && ["approved", "ready"].includes(a.status));
        return { text: `Nothing has gone in yet, so there's no receipt.${waiting.length ? ` ${waiting.map((a) => `${a.title} is ${a.status === "approved" ? "approved and not sent" : "ready for your review"}`).join("; ")}. Say "send it" and I submit it.` : ""}`, cards: [], queries: [] };
      }
      const sub = apply.parse<apply.Extras>(app.extras, {}).submission;
      const tz = (await db.getOrganizationById(org))?.timezone || "America/Chicago";
      const when = app.submittedAt ? new Date(app.submittedAt).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "unknown time";
      const where = sub ? (sub.how === "email" ? `by email to ${sub.where}` : `on ${sub.where}, in my browser`) : `through ${apply.channelLabel(app.channel, app.channelDetail)}`;
      const parts = [
        `${app.title} went in ${when} ${where}.`,
        app.confirmation ? `The site's confirmation: "${app.confirmation}".` : "The site showed no confirmation number; the screenshot is what it showed after Submit.",
        sub?.email ? `The contact email on it is ${sub.email}, so the host's own confirmation email goes there.` : "",
        app.receiptUrl ? "Here's the receipt screenshot, the last page I saw after pressing Submit." : "I don't have a screenshot of the final page for this one.",
      ].filter(Boolean);
      const cards: ChatCard[] = app.receiptUrl ? [{ type: "receipt", id: app.id, title: `${app.title}: receipt`, subtitle: `${when}${app.confirmation ? ` · ${app.confirmation}` : ""}`, imageUrl: app.receiptUrl }] : [{ type: "submitted", id: app.id, title: app.title, subtitle: when }];
      return { text: parts.join(" "), cards, queries: [], facts: `${app.title}: submitted ${when} ${where}; confirmation ${app.confirmation || "none"}.` };
    }
    case "revise_answer": {
      const apps = (await db.listApplications(org)).filter((a) => a.employeeId === emp.id && !["submitted", "awarded", "declined", "writing"].includes(a.status));
      const tt = d.title.trim().toLowerCase();
      const app = (tt && apps.find((a) => a.title.toLowerCase().includes(tt))) || apps[0];
      if (!app) return { text: "I don't have an application in progress to change.", cards: [], queries: [] };
      const qs = apply.parse<apply.Question[]>(app.questions, []);
      const words = d.target.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
      const q = qs.find((x) => words.length && words.every((w) => x.text.toLowerCase().includes(w))) ?? qs.find((x) => words.some((w) => x.text.toLowerCase().includes(w)));
      if (!q) return { text: `Which question on ${app.title}? ${qs.map((x) => x.text.slice(0, 60)).join("; ")}`, cards: [], queries: [] };
      const style = d.to === "concise" || d.to === "detailed" ? d.to : undefined;
      const after = await apply.rewriteQuestion(org, app.id, q.id, d.notes || undefined, style);
      const nq = apply.parse<apply.Question[]>(after?.questions, []).find((x) => x.id === q.id) ?? q;
      const count = nq.answer.split(/\s+/).filter(Boolean).length;
      // What still stands between this application and Submit comes from the record, not from memory.
      const block = after ? await apply.blockers(org, after) : [];
      const state = block.length ? `Before I can submit: ${block.join(". ")}.` : `Nothing else blocks it. Say "approve" and I submit it.`;
      return {
        text: `${d.reply || `Here's the new answer. I changed what you asked and kept the rest.`} ${state}`,
        facts: `${app.title}: ${block.length ? `blocked by ${block.join("; ")}` : "ready to submit"}.`,
        cards: [{ type: "answer", id: app.id, call: q.id, title: q.text, subtitle: `${count}${q.maxWords ? ` of ${q.maxWords}` : ""} words`, body: nq.answer, before: q.answer }],
        queries: [],
        choices: ["Use this", "Make it shorter", "Go back to the old one"],
      };
    }
    case "restore_answer": {
      const last = [...(ctx.history ?? [])].reverse().flatMap((m) => parseList<ChatCard>(m.cards)).find((c) => c.type === "answer" && c.call && c.before !== undefined);
      if (!last) return { text: "I don't have an earlier version to put back.", cards: [], queries: [] };
      await apply.saveAnswer(org, last.id, last.call!, last.before ?? "");
      return { text: `I put the old answer to "${last.title.slice(0, 80)}" back.`, cards: [], queries: [] };
    }
    case "restore_page": {
      const list = db.listSitePages(org).filter((x) => x.currentVersion > 1);
      const t = d.target.trim().toLowerCase();
      const p = (t && list.find((x) => x.title.toLowerCase().includes(t))) || list[0];
      if (!p) return { text: "There's no earlier version to go back to.", cards: [], queries: [] };
      const versions = db.listSitePageVersions(p.id, org);
      const prev = versions.find((v) => v.version < p.currentVersion);
      if (!prev) return { text: "There's no earlier version to go back to.", cards: [], queries: [] };
      const back = pages.restoreVersion(org, p.id, prev.version)!;
      return { text: `I put ${p.title} back to how version ${prev.version} looked. It's saved as version ${back.currentVersion}, so nothing is lost.`, cards: [pages.pageCard(back) as ChatCard], queries: [], choices: ["Looks good", "Make a change"] };
    }
    case "ask_layout": {
      return {
        text: d.reply || "Before I build, pick the layout you want.",
        cards: [{ type: "layout_choice", id: Date.now(), title: "Layout", options: LAYOUTS.map((l) => l.title) }],
        queries: [],
        choices: ["Your booking form", "An email to you", "A form on the page"],
      };
    }
    case "check_bidprime": {
      const bids = await import("./bids");
      const v = await bids.bidprimeView(org);
      if (!v.connected) return { text: "BidPrime isn't connected for this workspace yet. Add your BidPrime email and password on Integrations, Applying, BidPrime, and I'll sign in and read your leads inbox and saved bids.", cards: [], queries: [] };
      if (v.checking) {
        const { liveView } = await import("./browser");
        const l = liveView(org);
        return { text: `I'm already in BidPrime as ${v.email} and still working. Watch here, or take over if I look stuck.`, cards: l.id ? [bids.liveCard(l.id, `${emp.name}'s browser`) as ChatCard] : [], queries: [] };
      }
      // Asking again always starts a fresh sign-in, even if an earlier one stopped for a code.
      await bids.clearWaiting(org);
      const liveId = bids.newLiveId();
      bids.queueCheck(org, true, new Date(), liveId);
      const fromBp = (await db.listOpps(org, ["bid"])).filter((o) => o.source === "BidPrime" && o.status === "new");
      const last = v.lastError ? ` My last check stopped: ${v.lastError}.` : "";
      return {
        text: `Signing in to BidPrime as ${v.email} now to read your leads inbox and saved bids. You can watch here and take over any time.${last}`,
        cards: [bids.liveCard(liveId, `${emp.name}'s browser`) as ChatCard],
        queries: [],
      };
    }
    case "add_link": {
      if (!/\S+\.\S+/.test(d.url)) return { text: "Send me the link to the opportunity's page and I'll add it.", cards: [], queries: [] };
      const o = await apply.addOpportunity(org, emp.kind === "speaking" ? "speaking" : "grants", { url: d.url }, "Chat");
      return { text: `I added ${o.title} and I'm downloading the host's package now.`, cards: [oppCard(o)], queries: [] };
    }
    case "apply": {
      const kinds = apply.KINDS_FOR[emp.kind === "speaking" ? "speaking" : "grants"];
      const open = (await db.listOpps(org, kinds)).filter((o) => o.status === "new");
      const t = d.target.trim().toLowerCase();
      const pick =
        t && t !== "best"
          ? open.find((o) => o.title.toLowerCase().includes(t) || t.includes(o.title.toLowerCase())) ?? open.find((o) => t.split(/\s+/).filter((w) => w.length > 3).every((w) => o.title.toLowerCase().includes(w)))
          : open.filter((o) => o.fitCall !== "skip").sort((a, b) => b.fitScore - a.fitScore)[0];
      if (!pick) return { text: "I couldn't find that one on Opportunities. Tell me its name, or ask me to search first.", cards: [], queries: [] };
      const app = await apply.startApplication(org, pick.id, null);
      return { text: `I'm writing the ${pick.title} application now. I'll post it here when it's ready for you.`, cards: [apply.applicationCard(app, pick) as ChatCard], queries: [], refs: [{ kind: "application", id: app.id }] };
    }
    case "report": {
      const text = await writeReport(emp, d.notes || d.reply || "Send me a report.");
      return { text, cards: [], queries: [] };
    }
    case "find_people": {
      const r = await hiring.findProspects(org, { focus: d.focus || undefined });
      const best = [...r.created].sort((a, b) => b.fitScore - a.fitScore);
      const text = r.created.length
        ? `I ran ${plural(r.queries.length, "search", "searches")} and found ${plural(r.created.length, "person", "people")} with public work profiles that fit${r.role ? ` the ${r.role.title} role` : ""}. ${best.length > 2 ? "The best 2 are below. The rest are on Outreach with a message drafted for each." : "Messages are drafted on Outreach."}`
        : `I ran ${plural(r.queries.length, "search", "searches")} and didn't find anyone new. Try a nearby city or another license type.`;
      return { text, cards: best.slice(0, 2).map((p) => hiring.personCard(p) as ChatCard), queries: r.queries };
    }
    case "write_job_post": {
      const r = await jobs.roleFromChat(org, { title: d.target || d.title, notes: [d.notes, d.focus].filter((x) => x?.trim()).join(". ") });
      if (r.ask) return { text: r.ask, cards: [], queries: [], choices: r.choices };
      return { text: "Here's the job description: duties, schedule, pay, what you need and what's nice to have, and how to apply. It's on my Roles tab.", cards: [], queries: [], choices: r.role.publishedAt ? ["Change it"] : ["Post it", "Change it"], facts: `Job description written for ${r.role.title}${r.role.publishedAt ? " (it is live, and the live post now shows the new words)" : ""}.` };
    }
    case "publish_job":
    case "unpublish_job": {
      const roles = (await db.listHrRoles(org)).filter((r) => r.status === "open");
      const t = d.target.trim().toLowerCase().replace(/\(.*?\)/g, "").trim();
      const role = (t && roles.find((r) => r.title.toLowerCase().includes(t) || t.includes(r.title.toLowerCase().replace(/\(.*?\)/g, "").trim()))) || (d.action === "unpublish_job" ? roles.find((r) => r.publishedAt) : roles[0]);
      if (!role) return { text: "There's no open role to post yet. Tell me who you need and I'll write the job description.", cards: [], queries: [] };
      if (d.action === "unpublish_job") {
        await jobs.unpublish(org, role.id);
        return { text: `I took the ${role.title} job down. Anyone who already applied stays in Candidates.`, cards: [], queries: [] };
      }
      const v = await jobs.publish(org, role.id);
      return { text: `The ${role.title} job is live on your careers page and the job boards. Everyone who applies lands in Candidates, scored. Job page: ${v.jobUrl}`, cards: [], queries: [], choices: ["Find people too", "Show the applicants"] };
    }
    case "add_guideline": {
      const r = await interview.addGuideline(emp, d.target, d.notes || d.message);
      return { text: `Got it. I added that to my Guidelines under "${r.section}".`, cards: [], queries: [] };
    }
    case "start_onboarding": {
      if (interview.readState(emp).done) await interview.redo(emp);
      return { text: "", cards: [interview.onboardingCard(emp) as ChatCard], queries: [] };
    }
    case "ask_teammate": {
      const answer = await askTeammate(emp, d.teammate || d.target || "", d.message || d.reply);
      return { text: answer ?? "That's me. What would you like to know?", cards: [], queries: [] };
    }
    case "find_prospects": {
      const r = await sales.findProspects(org, { target: d.target || undefined, area: d.focus || undefined, count: d.count || undefined });
      const top = (await Promise.all(r.created.slice(0, 2).map((p) => db.getProspect(p.id, org)))).filter((p): p is NonNullable<typeof p> => !!p);
      const { settings } = await sales.salesSettings(org);
      const repeating = settings.repeat !== "off" && settings.target.trim().toLowerCase() === r.target.trim().toLowerCase() && settings.area.trim().toLowerCase() === r.area.trim().toLowerCase();
      const ask = r.created.length && !repeating;
      return {
        text: `${sales.searchReply(r)}${ask ? " Want me to do this every Monday?" : ""}`,
        cards: top.map((p) => sales.prospectCard(p) as ChatCard),
        queries: r.queries,
        choices: ask ? ["Every Monday", "Just this once"] : r.created.length ? [] : ["Search somewhere else"],
        facts: `Searched for: ${r.target}; area: ${r.area || "none given"}; found ${r.created.length}.`,
      };
    }
    case "repeat_search": {
      const { settings } = await sales.salesSettings(org);
      const repeat = (["weekly", "monthly", "off"] as const).find((x) => x === d.to.trim().toLowerCase()) ?? "weekly";
      const target = d.target.trim() || settings.target;
      if (repeat !== "off" && !target) return { text: "Who should I look for each time?", cards: [], queries: [] };
      const count = d.count ? Math.max(10, Math.min(100, Math.round(d.count))) : settings.count;
      const saved = await sales.saveSalesSettings(org, repeat === "off" ? { repeat } : { repeat, target, area: d.focus.trim() || settings.area, count });
      return {
        text: repeat === "off" ? "Done. I'll only search when you ask." : `Done. ${repeat === "weekly" ? "Every Monday morning" : "On the 1st of each month"} I'll look for ${saved.count} new ${saved.target.charAt(0).toLowerCase()}${saved.target.slice(1)}${saved.area ? ` in ${saved.area}` : ""}. You can change it on my Onboarding tab.`,
        cards: [],
        queries: [],
      };
    }
    case "start_outreach": {
      const ps = (await db.listProspects(org)).filter((p) => p.stage === "new");
      const t = d.target.trim().toLowerCase();
      const pick = t ? ps.filter((p) => p.name.toLowerCase().includes(t) || t.includes(p.name.toLowerCase())) : ps.filter((p) => p.fitScore >= 70);
      const withEmail = pick.filter((p) => p.email);
      if (!withEmail.length) return { text: pick.length ? "Riley didn't find an email for those. Add one on Prospects and I'll start." : "There are no new prospects to start. Ask Riley to find some.", cards: [], queries: [] };
      await sales.passToOutreach(org, withEmail.map((p) => p.id));
      return { text: `Starting email sequences for ${plural(withEmail.length, "prospect")}. They'll be on the Outreach tab in a minute.`, cards: [], queries: [] };
    }
    case "rewrite_outreach": {
      const n = await sales.rewriteWaiting(org, d.notes || undefined);
      return { text: n ? `I rewrote ${plural(n, "waiting sequence")} so they sound like you typed them. They're on my Outreach tab for you to look over.` : "There's nothing waiting for approval to rewrite.", cards: [], queries: [] };
    }
    case "plan_launch": {
      const r = await projects.planLaunch(org, { name: d.title || undefined, date: d.date, brief: [d.notes, d.message].filter(Boolean).join("\n") || d.reply });
      const counts = await projects.planCounts(org, r.launch.id);
      const text = r.auto
        ? `I planned ${r.launch.name} with ${plural(counts.milestones, "milestone")} and ${plural(counts.tasks, "task")}, and started it in Projects. I'll check it every morning.`
        : `I worked back from the launch date and built ${plural(counts.milestones, "milestone")} and ${plural(counts.tasks, "task")} with ${plural(counts.owners, "owner")}. Once you approve, I'll put the list in Projects and check it every morning.`;
      return { text, cards: [projects.planCard(r.launch, counts) as ChatCard], queries: [] };
    }
    case "move_launch": {
      const l = await projects.findLaunch(org, d.target);
      if (!l) return { text: "There's no launch to move yet.", cards: [], queries: [] };
      const r = await projects.moveLaunch(org, l.id, d.date);
      return { text: `I moved ${r.launch.name} ${Math.abs(r.days)} day${Math.abs(r.days) === 1 ? "" : "s"} ${r.days >= 0 ? "later" : "earlier"} and shifted ${plural(r.moved, "open task")} with it in Projects.`, cards: [], queries: [] };
    }
    case "send_report": {
      const l = await projects.findLaunch(org, d.target);
      if (!l || l.status !== "active") return { text: "There's no active launch to report on yet.", cards: [], queries: [] };
      const r = await projects.weeklyReport(org, l.id);
      const b = JSON.parse(r.body);
      return { text: `Week ${r.week} of ${r.weeks}: ${r.status === "behind" ? "behind" : "on track"}. ${b.overall} The full report is on Launches, Reports.`, cards: [], queries: [] };
    }
    case "write_agenda": {
      await coo.ensureMeetings(org);
      const m = await coo.nextMeetingFor(org, d.target, emp.kind === "projects" ? "project" : "all");
      if (!m) return { text: emp.kind === "projects" ? "There's no project meeting coming up. Ask me to set one up." : "There's no meeting coming up. Add a repeating meeting on my Onboarding tab or ask me to schedule one.", cards: [], queries: [] };
      // What the person said shapes the whole agenda: their own words from this chat, plus the instructions the employee pulled out.
      const said = [...(ctx.history ?? []).filter((h) => h.role === "user").slice(-6).map((h) => h.content), ctx.said ?? ""].map((t) => t.trim()).filter((t, i, all) => t && all.indexOf(t) === i);
      const instructions = [d.notes.trim(), said.length ? `Their words in this chat, oldest first: ${said.map((t) => `"${t.slice(0, 300)}"`).join(" ")}` : ""].filter(Boolean).join("\n");
      let next = await coo.buildAgenda(org, m.id, instructions);
      if (d.notes.trim() && m.launchId) {
        const items = JSON.parse(next.agenda || "[]") as coo.AgendaItem[];
        const extra = { item: d.notes.trim().slice(0, 160), who: "", minutes: 5 };
        next = await coo.editMeeting(org, m.id, { agenda: [...items.slice(0, -1), extra, ...items.slice(-1)], minutes: next.minutes });
      }
      if (next.status !== "invited" && gate(emp, emp.kind === "projects" ? "meetings" : "invites") === "auto") {
        const sent = await coo.sendInvite(org, next.id, `${emp.name} (on her own)`).catch((err) => err instanceof Error ? err.message : String(err));
        if (typeof sent === "string") return { text: `Here's the agenda for ${next.title}. I couldn't send it: ${sent}`, cards: [coo.meetingCard(next) as ChatCard], queries: [] };
        return { text: `Here's the agenda for ${next.title}. I sent it to everyone attending with the meeting link.`, cards: [coo.meetingCard(sent) as ChatCard], queries: [] };
      }
      return { text: `Here's the agenda for ${next.title}.${next.status === "invited" ? " The invite already went out, so I updated the calendar event." : " Press Send invite and it goes out with the meeting link."}`, cards: [coo.meetingCard(next) as ChatCard], queries: [] };
    }
    case "schedule_meeting": {
      const emps = await db.listEmployeesByOrg(org);
      const ups = emps.filter((e) => d.notes.toLowerCase().includes(e.name.toLowerCase())).map((e) => e.kind);
      // Zoom or Meet named in the request wins over the default for this meeting.
      const asked = `${d.to} ${d.focus} ${d.notes} ${ctx.said ?? ""}`;
      const linkKind = /\bzoom\b/i.test(asked) ? "zoom" : /\b(google )?meet\b/i.test(d.to + " " + d.focus) ? "meet" : undefined;
      const m = await coo.scheduleMeeting(org, { title: d.title || "Meeting", date: d.date, time: d.time, minutes: Number(d.count) || 30, attendees: d.attendees, updatesFrom: ups, linkKind });
      if (gate(emp, "invites") === "auto") {
        const sent = await coo.sendInvite(org, m.id, `${emp.name} (on her own)`).catch((err) => (err instanceof Error ? err.message : String(err)));
        if (typeof sent !== "string") return { text: `I set up ${sent.title}, wrote the agenda and sent the invite with the meeting link: ${sent.link ?? "the link is on the calendar event"}.`, cards: [coo.meetingCard(sent) as ChatCard], queries: [], facts: `${sent.title}: invite sent, link ${sent.link ?? "none"}.` };
        return { text: `I set up ${m.title} and wrote the agenda, but the invite didn't go out: ${sent}`, cards: [coo.meetingCard(m) as ChatCard], queries: [] };
      }
      return { text: `I set up ${m.title} and wrote the agenda. Press Send invite and it goes out with the meeting link.`, cards: [coo.meetingCard(m) as ChatCard], queries: [] };
    }
    case "send_invite": {
      const m = await coo.meetingNamed(org, d.target);
      if (!m) return { text: "There's no meeting coming up to send an invite for.", cards: [], queries: [] };
      try {
        const sent = await coo.sendInvite(org, m.id, ctx.who || "the owner");
        const kind = sent.linkKind === "zoom" ? "Zoom" : "Google Meet";
        return { text: `${m.status === "invited" ? "Re-sent" : "Sent"} the invite for ${sent.title} to ${plural(JSON.parse(sent.attendees || "[]").length, "person", "people")}. ${kind} link: ${sent.link || "(none came back)"}`, cards: [coo.meetingCard(sent) as ChatCard], queries: [], facts: `${sent.title}: invite sent, ${kind} link ${sent.link ?? "none"}.` };
      } catch (err) {
        return { text: `I couldn't send the invite for ${m.title}: ${err instanceof Error ? err.message : String(err)}`, cards: [coo.meetingCard(m) as ChatCard], queries: [] };
      }
    }
    case "share_meeting": {
      const m = await coo.meetingNamed(org, d.target);
      if (!m) return { text: "There's no meeting coming up to share.", cards: [], queries: [] };
      if (!ctx.userId) return { text: "I can only send a direct message for a person on the team who asked me in chat.", cards: [], queries: [] };
      try {
        const r = await coo.shareMeeting(org, m.id, { userId: ctx.userId, name: ctx.who || "The owner" }, d.to || d.attendees, { id: emp.id, name: emp.name });
        return { text: `Sent it to ${r.person} in your direct messages. ${r.text}`, cards: [], queries: [], facts: `Shared with ${r.person}: ${r.text}` };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [coo.meetingCard(m) as ChatCard], queries: [] };
      }
    }
    case "switch_link": {
      const m = await coo.meetingNamed(org, d.target);
      if (!m) return { text: "There's no meeting coming up to change the link on.", cards: [], queries: [] };
      const to = /zoom/i.test(`${d.to} ${d.focus}`) ? "zoom" : "meet";
      try {
        let next = await coo.switchLink(org, m.id, to, ctx.who || "the owner");
        // A person asked for the new link in chat: that is the go-ahead, so the link is made now and the invite goes out with it, instead of waiting for Send invite.
        if (!next.link && ctx.userId != null) next = await coo.sendInvite(org, next.id, ctx.who || "the owner");
        const kind = to === "zoom" ? "Zoom" : "Google Meet";
        return { text: next.link ? `${next.title} now has a ${kind} link: ${next.link}${next.status === "invited" ? ` The ${m.status === "invited" ? "updated " : ""}invite went out with it.` : ""}` : `${next.title} will get a ${kind} link when the invite is sent.`, cards: [coo.meetingCard(next) as ChatCard], queries: [], facts: `${next.title}: ${kind} link ${next.link ?? "not made yet"}.` };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [coo.meetingCard(m) as ChatCard], queries: [] };
      }
    }
    case "meeting_notes": {
      const m = await coo.lastMeetingFor(org, d.target, emp.kind === "projects" ? "project" : "all");
      if (!m) return { text: "I don't have a past meeting to attach these to yet.", cards: [], queries: [] };
      const r = await coo.saveNotes(org, m.id, d.message || d.notes);
      const items = JSON.parse(r.actionItems || "[]") as coo.ActionItem[];
      const sent = items.some((i) => i.status === "in_projects" || i.status === "task");
      return { text: `I found ${plural(items.length, "action item")} in your notes from ${m.title}${items.length ? `: ${items.map((i) => `${i.text} (${i.owner})`).join("; ")}` : ""}.${sent ? (emp.kind === "projects" ? " I added them to the launch plan and I'll track each one." : " Nora added them to the launch plan.") : ""}`, cards: [], queries: [] };
    }
    case "fix_code": {
      const dev = await import("./dev");
      try {
        const ch = await dev.askClaude(org, { label: d.target, title: d.title, request: d.notes || d.message || d.reply });
        const text =
          ch.status === "handed_off"
            ? `I wrote it up for Claude in ${ch.label} with what's broken, where to look and how to check the fix. Press Post on GitHub, then Submit new issue. Claude starts as soon as it's posted, and you'll review and merge the change on GitHub.`
            : `I wrote it up for Claude in ${ch.label} with what's broken, where to look and how to check the fix. Claude is working on it now. I'll tell you when the change is ready for you to look at.`;
        return { text, cards: [{ type: "dev_change", id: ch.id, title: ch.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't start it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "merge_change":
    case "change_request": {
      const dev = await import("./dev");
      const t = d.target.trim().toLowerCase();
      const all = db.listDevChanges(org, 50);
      const ch = (t ? all.find((x) => x.title.toLowerCase().includes(t) && x.status === "ready") : null) ?? all.find((x) => x.status === "ready");
      if (!ch) return { text: "Nothing is ready yet. I'll tell you as soon as Claude finishes.", cards: [], queries: [] };
      try {
        if (d.action === "merge_change") {
          await dev.merge(org, ch.id);
          const r = dev.settingsOf(emp).repos.find((x) => x.repo === ch.repo);
          return { text: `Merged "${ch.title}" into ${ch.label}. It goes live when you run the deploy:\n${r?.deploy || "your usual deploy command"}`, cards: [{ type: "dev_change", id: ch.id, title: ch.title }], queries: [] };
        }
        await dev.askForChanges(org, ch.id, d.notes || d.message);
        return { text: `I sent it back to Claude with your changes. I'll tell you when it's ready again.`, cards: [{ type: "dev_change", id: ch.id, title: ch.title }], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [{ type: "dev_change", id: ch.id, title: ch.title }], queries: [] };
      }
    }
    case "browse": {
      // Google Calendar, Gmail and Zoom are connected on Integrations: never a sign-in page in a browser.
      const about = `${d.goal} ${d.notes} ${d.title} ${d.url} ${d.message}`.toLowerCase();
      if (/calendar\.google\.com|accounts\.google\.com|mail\.google\.com|zoom\.us\/(signin|meeting)|\bgmail\b|google calendar|google meet|\b(my|your|the|her|his) (calendar|schedule|inbox|email)\b|what'?s on (my|the) calendar/.test(about)) {
        if (/calendar|schedule|meeting/.test(about)) {
          const cal = await import("./calendars");
          const tz = (await db.getOrganizationById(org))?.timezone || "America/Chicago";
          const today = new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
          if (/tomorrow/.test(about)) today.setDate(today.getDate() + 1);
          const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
          const days = /week/.test(about) ? 7 : 1;
          try {
            const r = await cal.scheduleReply(org, ymd, days);
            if (!r.events.length) return { text: r.text, cards: [], queries: [] };
            const clashing = new Set((r.clash ?? []).flat());
            const events = r.events.slice(0, 40).map((e) => ({ when: cal.whenText(e, r.tz), day: days > 1 ? e.start.toLocaleDateString("en-US", { timeZone: r.tz, weekday: "short", month: "short", day: "numeric", year: "numeric" }) : undefined, title: e.title, calendar: e.calendar, color: e.color, clash: clashing.has(e) }));
            return { text: r.text, cards: [{ type: "schedule", id: Date.now(), title: "Schedule", events }], queries: [] };
          } catch (err) {
            return { text: `I couldn't read your calendars: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
          }
        }
        return { text: "Your email is connected on Integrations, so nobody signs in to it from a browser. Avery reads the inbox; ask him what came in.", cards: [], queries: [] };
      }
      // Jordan reads and reviews websites from their real HTML, not by clicking around a browser.
      if (emp.kind === "website" && !d.target && /\b(audit|review|critique|read|look (?:at|over)|feedback|flag|assess|evaluate)\b/i.test(`${d.goal} ${d.notes} ${d.title}`)) {
        const sw = await import("./siteWork");
        const goal = d.goal || d.notes || d.message;
        const text = await sw.startSiteAudit(emp, { url: d.url, about: d.title || goal, audience: (goal.match(/\bfor (?:a |an |the )?([^,.;]{3,60}?audience)\b/i) ?? [])[1] ?? "", said: goal, html: sw.htmlFiles(files) });
        return { text, cards: [], queries: [] };
      }
      const web = await import("./web");
      try {
        const { task, login } = await web.startWebTask(emp, { goal: d.goal || d.notes || d.message, url: d.url, login: d.target, title: d.title });
        return { text: `Opening ${login ? login.name : "it"} in my browser now. You can watch or take over.`, cards: [web.liveCard(task.liveId!, `${emp.name}'s browser`)], queries: [], refs: [{ kind: "web", id: task.id }] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "audit_workflows": {
      const pf = await import("./platform");
      const web = await import("./web");
      try {
        const { task, already } = await pf.startAudit(org);
        const text = already
          ? "I'm already reading your workflows. Here's my browser."
          : "Signing in to the LeadDash platform now. I'll open each workflow, read the trigger and every step, and change nothing. Watch here or take over any time.";
        return { text, cards: [web.liveCard(task.liveId!, `${emp.name}'s browser`)], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "fix_workflow": {
      const pf = await import("./platform");
      const web = await import("./web");
      const list = pf.pickFindings(org, d.target, d.focus.trim().toLowerCase());
      if (!list.length) return { text: "There's nothing open to fix. Ask me to audit your workflows and I'll list what needs fixing.", cards: [], queries: [] };
      const started: string[] = [];
      let liveId = "";
      for (const f of list) {
        try {
          const r = await pf.startFix(org, f.id);
          started.push(f.workflow);
          liveId ||= r.task.liveId ?? "";
        } catch {
          /* one that's already fixing is skipped */
        }
      }
      if (!started.length) return { text: "I'm already working on those.", cards: [], queries: [] };
      return { text: `Fixing ${started.length === 1 ? `"${started[0]}"` : `${started.length} workflows, one at a time: ${started.map((n) => `"${n}"`).join(", ")}`}. I'll make only the change I described and save. I'll post here when ${started.length === 1 ? "it's" : "each one is"} done.`, cards: liveId ? [web.liveCard(liveId, `${emp.name}'s browser`)] : [], queries: [] };
    }
    case "platform_page": {
      const pf = await import("./platform");
      const web = await import("./web");
      if (!d.target.trim()) return { text: "Which funnel should it go in?", cards: [], queries: [] };
      try {
        const { task, page } = await pf.startPage(org, { page: d.page, funnel: d.target, path: d.url });
        return { text: `Putting Jordan's "${page.title}" page into your ${d.target.trim()} funnel now, as a draft. Nothing goes live until you press Publish.`, cards: [web.liveCard(task.liveId!, `${emp.name}'s browser`)], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "onboard_hire": {
      const people = await import("./people");
      const name = d.target.trim();
      if (!name) return { text: "Who is starting?", cards: [], queries: [] };
      const known = await people.findPerson(org, name);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) && !people.toYmd(known?.startDate)) return { text: `When does ${name.split(/\s+/)[0]} start?`, cards: [], queries: [] };
      try {
        const r = await people.onboardHire(org, { personId: known?.id, name, role: d.title, startDate: d.date, email: d.to });
        return { text: people.hireSummary(r), cards: r.plan?.launch ? [projects.planCard(r.plan.launch, r.plan.counts) as ChatCard] : [], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "offboard": {
      const people = await import("./people");
      const name = d.target.trim();
      if (!name) return { text: "Who is leaving?", cards: [], queries: [] };
      const firstName = name.split(/\s+/)[0];
      const focus = d.focus.trim().toLowerCase();
      const caseload = /^(yes|true)/.test(focus) ? true : /^(no|false)/.test(focus) ? false : null;
      try {
        const r = await people.offboard(org, { name, lastDay: d.date, reason: d.notes, caseload, role: d.title });
        const day = people.longDate(r.offboarding.lastDay);
        const lead = r.created ? `I set up ${firstName}'s offboarding for ${day}.` : caseload === true ? `I added the caseload handoff to ${firstName}'s offboarding: counts only, no client names.` : caseload === false ? `Got it, no caseload for ${firstName}.` : `I updated ${firstName}'s offboarding for ${day}.`;
        const plan = r.plan?.launch ? ` The plan is in Projects (${plural(r.plan.counts.tasks, "task")})${r.plan.auto ? "" : ", waiting for your OK on Nora's Projects tab"}.` : "";
        if (r.ask) {
          const q = r.ask === "sees" ? ` ${firstName} sees clients: should I plan a handoff of their caseload?` : ` Does ${firstName} see clients? Should I plan a handoff of their caseload?`;
          return { text: `${lead}${q}`, cards: r.plan?.launch ? [projects.planCard(r.plan.launch, r.plan.counts) as ChatCard] : [], queries: [], choices: ["Yes, plan the handoff", "No caseload"] };
        }
        return { text: `${lead}${plan}${r.created ? " Access removal is on the list as a reminder for the last day." : ""}`, cards: r.plan?.launch ? [projects.planCard(r.plan.launch, r.plan.counts) as ChatCard] : [], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "onboard_customer": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return { text: "When should they go live?", cards: [], queries: [] };
      const cust = await import("./customers");
      try {
        const r = await cust.onboardCustomer(org, { practice: d.title, contact: d.to, email: d.from, goLive: d.date, notes: d.notes });
        const text = `Here's their onboarding plan, worked back from ${fmtYmd(d.date)}: ${plural(r.counts.milestones, "step")} and ${plural(r.counts.tasks, "task")}. Nora will track every step${r.auto ? " and it's started" : " once you approve it"}.${r.email ? " The welcome email is waiting for your OK in Approvals." : " Send me their email and I'll write the welcome."}`;
        return { text, cards: [projects.planCard(r.launch, r.counts) as ChatCard], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "write_episodes": {
      const dr = await import("./drama");
      try {
        const org0 = await db.getOrganizationById(org);
        const r = await dr.writeEpisodes(org, { brief: d.notes || d.message || d.topic || "", count: d.count || 3, ownerName: org0?.signerName || who });
        if (!r.episodes.length) return { text: "I couldn't write those episodes. Tell me a little more about the story and I'll try again.", cards: [], queries: [] };
        const first = r.episodes[0];
        const est = r.episodes.reduce((s, e) => s + e.costCents, 0) / r.episodes.length;
        const owner = r.cast.find((c) => c.kind === "owner");
        return {
          text: `I wrote ${r.episodes.length === 1 ? "an episode" : `${r.episodes.length} episodes`} of ${r.series.title}. Each opens on a hook and ends on a cliffhanger, cut from about ${Math.round(dr.shotsOf(first).length)} shots with real camera moves. ${owner ? `You play ${owner.name}, from your photo and your voice. ` : ""}${(() => { const n = r.cast.filter((c) => c.kind === "made_up").length; return n === 1 ? "The other character is" : `The other ${n} characters are`; })()} made up, and no real clients or client stories are used. Each episode costs about $${(est / 100).toFixed(2)} to make.`,
          cards: [{ type: "drama_season", id: first.id, title: r.series.title }],
          queries: [],
          choices: [`Make episode ${first.number}`, "Change a character", "Write more episodes"],
        };
      } catch (err) {
        return { text: `I couldn't write it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "write_campaign": {
      const cp = await import("./campaign");
      try {
        const ep = await cp.writeDirections(org, d.notes || d.message || d.topic || "", (await import("@shared/videoRatio")).ratioFromText(ctx.said ?? ""));
        return { text: "Here are three directions. Pick one and I'll write the script, the shot list, the sound plan and the edit, then show you the keyframes before anything is animated.", cards: [{ type: "campaign_directions", id: ep.id, title: ep.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't write the directions: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "pick_direction": {
      const cp = await import("./campaign");
      const dr = await import("./drama");
      const ep = cp.campaignFor(org, d.target);
      if (!ep) return { text: "There's no campaign yet. Tell me what the video should be about.", cards: [], queries: [] };
      try {
        const planned = await cp.planCampaign(org, ep.id, d.count || 1, who);
        const started = await dr.startEpisode(org, planned.id);
        const v = dr.episodeView(started);
        return { text: `"${v.title}" is planned: ${v.shots.length} shots, ${v.length}, voice-over in your voice, a score, captions and the call to action "${v.plan.cta}". I'm making the keyframes now (about $${(v.shots.length * 0.15).toFixed(2)}). You'll approve them before anything is animated.`, cards: [{ type: "drama_keyframes", id: v.id, title: v.title }], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "approve_keyframes": {
      const dr = await import("./drama");
      const w = d.target.trim().toLowerCase();
      const waiting = db.listDramaEpisodes(org).filter((e) => e.status === "keyframes");
      const ep = (w ? waiting.find((e) => e.title.toLowerCase().includes(w)) : null) ?? waiting[waiting.length - 1];
      if (!ep) return { text: "Nothing is waiting for approval right now.", cards: [], queries: [] };
      // Only her own words approve: asking to see them, or anything less than a clear yes, just shows them.
      if (!approves(ctx.said ?? "")) {
        return { text: `Here are the keyframes for ${ep.kind === "campaign" ? `"${ep.title}"` : `episode ${ep.number}, "${ep.title}"`}. Press Redo on any that aren't right. Nothing is animated until you press Animate it or tell me it's approved.`, cards: [{ type: "drama_keyframes", id: ep.id, title: ep.title }], queries: [] };
      }
      try {
        const v = dr.episodeView(await dr.approveKeyframes(org, ep.id));
        return { text: `Animating "${v.title}" now: ${v.shots.length} shots, ${v.animateCost}. I'll post it here when it's cut.`, cards: [{ type: "drama_episode", id: v.id, title: v.title }], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "rewrite_episode": {
      const dr = await import("./drama");
      const eps = db.listDramaEpisodes(org).filter((e) => e.kind === "drama");
      const ep = (d.count ? eps.find((e) => e.number === d.count) : null) ?? eps[eps.length - 1];
      if (!ep) return { text: "There are no episodes yet. Tell me about the story and I'll write them.", cards: [], queries: [] };
      if (ep.status === "making") return { text: `Episode ${ep.number} is being made right now. Once it finishes I can rewrite it.`, cards: [], queries: [] };
      try {
        const org0 = await db.getOrganizationById(org);
        const r = await dr.writeEpisodes(org, { brief: d.notes || d.message || ctx.said || "", count: 1, ownerName: org0?.signerName || who, replace: ep });
        const e = r.episodes[0];
        if (!e) return { text: "I couldn't rewrite it. Tell me a little more about what to change.", cards: [], queries: [] };
        const shots = dr.shotsOf(e);
        const owner = r.cast.find((c) => c.kind === "owner");
        const talks = shots.filter((x) => x.line && owner && x.line.who === owner.name).length;
        const thinks = shots.filter((x) => x.vo).length;
        return { text: `I rewrote episode ${e.number}, "${e.title}." ${owner ? `You play ${owner.name} in ${shots.filter((x) => x.cast.includes(owner.name)).length} of the ${shots.length} shots, from your photos, and you speak in your own voice: ${talks} spoken ${talks === 1 ? "line" : "lines"} lip synced to your face and ${thinks} voice-over ${thinks === 1 ? "line" : "lines"}. ` : ""}Say make episode ${e.number} and I'll make the keyframes. You approve them before anything is animated.`, cards: [{ type: "drama_season", id: e.id, title: r.series.title }], queries: [], choices: [`Make episode ${e.number}`, "Change a line"] };
      } catch (err) {
        return { text: `I couldn't rewrite it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "make_plates": {
      const dr = await import("./drama");
      try {
        const plates = await dr.makePlates(org);
        return { text: `I made ${plates.length} character plates of you: ${plates.map((p) => p.label.toLowerCase()).join(", ")}. Every shot with you now names the plate it uses. They're on my Cast tab.`, cards: [], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "make_episode": {
      const dr = await import("./drama");
      const eps = db.listDramaEpisodes(org).filter((e) => e.kind === "drama");
      const ep = (d.count ? eps.find((e) => e.number === d.count) : null) ?? eps.find((e) => e.status === "script" || e.status === "failed");
      if (!ep) return { text: eps.length ? "Every episode I wrote is made. Want me to write the next ones?" : "There are no episodes yet. Tell me about the story and I'll write them.", cards: [], queries: [] };
      try {
        const started = await dr.startEpisode(org, ep.id);
        const v = dr.episodeView(started);
        return { text: v.plan.approved ? `Making episode ${ep.number}, "${ep.title}." That's ${v.shots.length} shots, ${v.cost}. I'll post it here when it's cut.` : `Making the keyframes for episode ${ep.number}, "${ep.title}": one still for each of the ${v.shots.length} shots. You'll approve them before anything is animated.`, cards: [{ type: "drama_keyframes", id: ep.id, title: ep.title }], queries: [] };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
    }
    case "avatar_script": {
      const av = await import("./avatar");
      const words = (d.message || d.notes || "").trim();
      if (!words) return { text: "What should the video say? Give me the topic and I'll write it.", cards: [], queries: [] };
      const v = await av.draft(org, { title: d.title || "Video", script: words, who: d.from });
      const pics = await av.photos(org);
      const photo = pics.find((p) => p.id === v.imageId);
      const cast = av.castOf(v);
      const secs = Math.round(av.estimateTenths(v.script) / 10);
      const text = cast
        ? `Here's the script, about ${secs} seconds. ${cast.name} is on camera: ${cast.look}${cast.voiceName ? `, in the ${cast.voiceName} voice` : ""}. I'll make ${cast.name}'s portrait when you press Make it. Change anything you want first.`
        : photo
        ? `Here's the script. It's about ${secs} seconds in your voice, using "${photo.title}" from the Brain. Read it over, then press Make it.`
        : `Here's the script, about ${secs} seconds. I need a photo of you to make it: attach one here with the paperclip, facing the camera in good light, and I'll save it to the Brain.`;
      return { text, cards: [{ type: "avatar_video", id: v.id, title: v.title }], queries: [] };
    }
    case "make_avatar": {
      const av = await import("./avatar");
      const t = d.target.trim().toLowerCase();
      const all = db.listAvatarVideos(org, 50);
      const v = (t ? all.find((x) => x.title.toLowerCase().includes(t) && x.status !== "making") : null) ?? all.find((x) => x.status === "draft" || x.status === "failed") ?? all[0];
      if (!v) return { text: "There's no script yet. Tell me what the video should be about and I'll write it.", cards: [], queries: [] };
      try {
        const made = await av.make(org, v.id);
        return { text: `Making "${made.title}" now. It usually takes 3 to 8 minutes, and I'll post it here when it's done.`, cards: [{ type: "avatar_video", id: made.id, title: made.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't start it: ${err instanceof Error ? err.message : String(err)}`, cards: [{ type: "avatar_video", id: v.id, title: v.title }], queries: [] };
      }
    }
    case "make_video_script": {
      const vd = await import("./videos");
      const kind = vd.kindFrom(d.focus);
      // Not sure what kind: the Make a video card (formats with pictures, what to start from, sizes, logo and music).
      if (!kind) return { text: "What are we making? Pick a format and give me an idea, a script, a link or an audio file. I'll show you the storyboard before I make anything.", cards: [{ type: "video_maker", id: Date.now(), title: (d.notes || d.message || ctx.said || "").trim().slice(0, 600) }], queries: [] };
      const instructions = (d.notes || d.message || ctx.said || "").trim();
      if (!instructions) return { text: "What should the video be about?", cards: [], queries: [] };
      try {
        if (kind === "talking") {
          const av = await import("./avatar");
          const v = await vd.writeTalking(org, { instructions, seconds: d.count || 30, who: d.from || null });
          const secs = Math.round(av.estimateTenths(v.script) / 10);
          return { text: `Here's the script, about ${secs} seconds, to say on camera. Read it over, then press Make it.`, cards: [{ type: "avatar_video", id: v.id, title: v.title }], queries: [] };
        }
        const v = await vd.writeVideo(org, { instructions, kind, size: vd.sizeFrom(d.to), seconds: d.count || 30 });
        const photos = kind === "slideshow" ? (await (await import("./avatar")).photos(org)).length : 1;
        const view = vd.view(v);
        const text = `Here's the storyboard (${vd.summary(v)}). The hook is up front. Change any scene, then press Make the video. It uses ${view.hours} when it's done.${photos ? "" : " I need your photos for it: attach them here with the paperclip and I'll save them to the Brain."}`;
        return { text, cards: [{ type: "made_video", id: v.id, title: v.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't write it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "change_scene": {
      const change = (d.notes || ctx.said || "").trim();
      if (!change) return { text: "What should I change in the scene?", cards: [], queries: [] };
      try {
        const sc = await import("./scene");
        const scenes = sc.list(org);
        const want = (d.target || "").trim().toLowerCase();
        const pick = (want && scenes.find((e) => e.title.toLowerCase().includes(want))) || scenes[0];
        if (!pick) return { text: "I don't have a scene to change yet. Tell me what happens and I'll write one.", cards: [], queries: [] };
        // Her own words carry the shape, in case the summary dropped it.
        const said = (ctx.said ?? "").trim();
        const ep = await sc.rewriteScene(org, pick.id, said && said !== change ? `${change}\n${said}` : change);
        const v = sc.view(ep);
        if (ep.status === "failed") return { text: `I rewrote "${ep.title}" but couldn't start the pictures: ${ep.error}`, cards: [{ type: "scene", id: ep.id, title: ep.title }], queries: [] };
        return { text: `I rewrote "${ep.title}" (${v.scene?.ratio ?? "9:16"}, ${v.shots.length} shots) and I'm drawing the pictures again. Look them over, then press Make the scene.`, cards: [{ type: "scene", id: ep.id, title: ep.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't change it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "make_scene": {
      // Her script, word for word: an attached script file, or the script in her own message, never a summary of it.
      const { readScript } = await import("@shared/script");
      const docs = files.filter((f) => f.kind === "document" && f.text.trim());
      const scriptDoc = docs.find((f) => readScript(f.text));
      const saidScript = !scriptDoc && readScript(ctx.said ?? "") ? (ctx.said ?? "").trim() : "";
      const brief = (d.notes || d.message || ctx.said || "").trim();
      const what = (scriptDoc ? `${saidScript || brief}\n\n${scriptDoc.text.trim()}` : saidScript || [brief, ...docs.map((f) => `${f.name}:\n${f.text.trim().slice(0, 6000)}`)].filter(Boolean).join("\n\n")).trim().slice(0, 20_000);
      if (!what) return { text: "What happens in the scene, and who is in it?", cards: [], queries: [] };
      // Pictures she attached are reference pictures; what she wrote says what they're for.
      const refs = files.filter((f) => f.kind === "image" && f.fileUrl).slice(0, 6).map((f) => ({ url: f.fileUrl!, note: "", seen: f.text ?? "" }));
      try {
        const sc = await import("./scene");
        const styles = await import("./styles");
        const want = (d.focus || "").trim().toLowerCase();
        const style = want && want !== "real" ? (styles.isPreset(want) ? want : styles.PRESET_KEYS.find((k) => styles.PRESETS[k].label.toLowerCase().includes(want)) ?? "animation") : "real";
        // She is in it only when her own words put her in it, whatever the model guessed.
        const me = (d.from || "").trim().toLowerCase() === "me" && (await import("@shared/videoRatio")).ownerWantsIn(`${ctx.said ?? ""} ${what}`);
        // The shape from her own words first: the notes are the model's summary and can drop "16:9".
        const ratio = (await import("@shared/videoRatio")).ratioFromText(ctx.said ?? "");
        const ep = await sc.writeScene(org, { what, style, me, seconds: d.count || null, ratio, refs });
        const v = sc.view(ep);
        if (ep.status === "failed") return { text: `I wrote "${ep.title}" but couldn't start the pictures: ${ep.error}`, cards: [{ type: "scene", id: ep.id, title: ep.title }], queries: [] };
        return { text: `Here's "${ep.title}": ${v.shots.length} shots, ${v.scene?.styleLabel ?? "Cinematic"}, where the characters talk to each other and every line is lip synced. I'm making the pictures now. Change any shot or anyone in the cast, then press Make the scene.`, cards: [{ type: "scene", id: ep.id, title: ep.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't write it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "make_video": {
      const vd = await import("./videos");
      const t = d.target.trim().toLowerCase();
      const all = vd.list(org);
      let v = (t ? all.find((x) => x.title.toLowerCase().includes(t) && x.status !== "making") : null) ?? null;
      if (!v && t) {
        // One of the Video plans from trends: its shot list becomes a b-roll video.
        const plan = (await db.listWorkItems(org, "video_plan")).find((p) => p.status !== "dismissed" && p.title.toLowerCase().includes(t));
        if (plan) v = await vd.fromPlan(org, plan.id);
      }
      v ??= all.find((x) => x.status === "draft" || x.status === "failed") ?? null;
      if (!v) return { text: "There's no video written yet. Tell me what it should be about and I'll write the shot list.", cards: [], queries: [] };
      try {
        const made = await vd.makeVideo(org, v.id);
        return { text: `Making "${made.title}" now. It usually takes a few minutes, and I'll post it here when it's done.`, cards: [{ type: "made_video", id: made.id, title: made.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't start it: ${err instanceof Error ? err.message : String(err)}`, cards: [{ type: "made_video", id: v.id, title: v.title }], queries: [] };
      }
    }
    case "change_video_script": {
      const vd = await import("./videos");
      const t = d.target.trim().toLowerCase();
      const all = vd.list(org);
      const v = (t ? all.find((x) => x.title.toLowerCase().includes(t)) : null) ?? all[0];
      if (!v) return { text: "There's no video written yet. Tell me what it should be about and I'll write the shot list.", cards: [], queries: [] };
      try {
        const next = await vd.rewriteVideo(org, v.id, d.notes || d.message || ctx.said || "");
        return { text: `I changed it. Here's the new storyboard (${vd.summary(next)}). It uses ${vd.view(next).hours} when it's done.`, cards: [{ type: "made_video", id: next.id, title: next.title }], queries: [] };
      } catch (err) {
        return { text: `I couldn't change it: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "set_deadlines": {
      const m = await coo.lastMeetingFor(org, d.target, emp.kind === "projects" ? "project" : "all");
      if (!m) return { text: "I don't have a past meeting or huddle with action items yet.", cards: [], queries: [] };
      const items = await coo.setDeadlines(org, m.id, d.notes);
      if (!items.length) return { text: `${m.title} has no action items to date.`, cards: [], queries: [] };
      const day = (ymd?: string) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "no date");
      return {
        text: `Done. Every action item from ${m.title} has an owner and a due date, and I let each employee know theirs:\n${items.map((i) => `- ${i.text} (${i.owner}, due ${day(i.due)})`).join("\n")}\nNora is tracking them as tasks and will chase anything that slips.`,
        cards: [],
        queries: [],
        choices: ["Move a date", "Send the recap", "Looks good"],
      };
    }
    case "capture": {
      const kind = (["idea", "risk", "blocker", "decision"] as const).find((k) => d.target.trim().toLowerCase().startsWith(k)) ?? "idea";
      const r = await projects.addNote(org, { kind, text: d.notes || d.message || d.reply, project: d.title, who });
      const where = r.launch ? ` on ${r.launch.name}` : "";
      const said = { idea: "Saved the idea. Say the word when you want me to plan it.", risk: `Logged that risk${where}. I'll track it until it's handled.`, blocker: `Logged that blocker${where}. I'll push to clear it and keep it on the agenda until it is.`, decision: `Recorded that decision${where}.` }[kind];
      return { text: said, cards: [], queries: [] };
    }
    case "close_item": {
      const n = await projects.closeNote(org, d.target || d.notes);
      return { text: n ? `Closed: ${n.text}` : "I couldn't find an open item like that.", cards: [], queries: [] };
    }
    case "start_task": {
      const r = await projects.startTaskByName(org, d.target);
      return { text: r.started && r.task ? `${r.task.ownerName} is starting "${r.task.title}" now. I'll check it when it's done.` : r.why, cards: [], queries: [] };
    }
    case "project_meeting": {
      const m = await coo.scheduleProjectMeeting(org, { title: d.title || "Project meeting", project: d.notes, date: d.date, time: d.time, minutes: Number(d.count) || 30, attendees: d.attendees, weekly: d.to.trim().toLowerCase() === "weekly" });
      const auto = gate(emp, "meetings") === "auto";
      const sent = auto ? await coo.sendInvite(org, m.id, `${emp.name} (on her own)`).catch((err) => err instanceof Error ? err.message : String(err)) : null;
      const repeat = d.to.trim().toLowerCase() === "weekly" ? " It repeats every week, and I'll write each agenda from where the project stands." : "";
      if (typeof sent === "string") return { text: `I set up ${m.title} and wrote the agenda, but couldn't send it: ${sent}${repeat}`, cards: [coo.meetingCard(m) as ChatCard], queries: [] };
      return { text: sent ? `I set up ${m.title}, wrote the agenda and sent it with the meeting link.${repeat}` : `I set up ${m.title} and wrote the agenda. Press Send invite and it goes out with the meeting link.${repeat}`, cards: [coo.meetingCard(sent ?? m) as ChatCard], queries: [] };
    }
    case "sat_in_notes": {
      const r = await notetaker.findMeeting(org, d.target, "notes");
      if (!r) return { text: "I don't have notes from a meeting like that yet. I only have notes from meetings Avery sat in on.", cards: [], queries: [] };
      const tz = (await db.getOrganizationById(org))?.timezone || "America/Chicago";
      const { system } = await tasks.systemPromptFor(emp, "Answer the question from these meeting notes only, in 1 to 3 plain sentences. If the notes don't say, say so.");
      const answer = await generateText({ system, prompt: `Notes:\n${notetaker.notesText(r, tz)}\n\nQuestion: ${d.message || "What happened in this meeting?"}`, maxTokens: 400 });
      return { text: answer.trim(), cards: [notetaker.notesCard(r) as ChatCard], queries: [] };
    }
    case "join_or_skip": {
      const r = await notetaker.findMeeting(org, d.target, "upcoming");
      if (!r) return { text: await notetaker.explainMissing(org, d.target, emp.kind === "inbox" ? "me" : "avery"), cards: [], queries: [] };
      const choice = d.to.trim().toLowerCase() === "join" ? "join" : "skip";
      const next = await notetaker.setChoice(org, r.id, choice);
      const who = emp.kind === "inbox" ? "I'll" : "Avery will";
      return { text: choice === "join" ? (next.status === "scheduled" ? `${who} sit in on ${r.title}.` : `${who} sit in on ${r.title} once it's close enough to book.`) : `${who} skip ${r.title}.`, cards: [], queries: [] };
    }
    case "sitting_in": {
      return { text: await notetaker.sittingInReply(org, d.target, emp.kind === "inbox" ? "me" : "avery"), cards: [], queries: [] };
    }
    case "send_notes": {
      const r = await notetaker.findMeeting(org, d.target, "notes");
      if (!r) return { text: "I don't have finished notes from a meeting like that yet.", cards: [], queries: [] };
      const members = await db.listMembers(org);
      const owner = members.find((m) => m.role === "owner") ?? members[0];
      await notetaker.sendRecap(org, r.id, { name: owner?.name || owner?.email || "Owner", email: owner?.email ?? "" });
      return { text: `I emailed the notes from ${r.title}.`, cards: [], queries: [] };
    }
    case "set_goal":
    case "build_scorecard":
    case "set_measure_owner":
    case "add_measure":
    case "change_measure":
    case "remove_measure":
    case "record_number":
    case "add_goal":
    case "draft_goals": {
      const sc = await import("../work/simoneScorecard");
      const n = Number(d.count) || 0;
      const r =
        d.action === "set_goal" ? await sc.setWeeklyGoal(org, d.target, n)
        : d.action === "build_scorecard" ? await sc.buildScorecard(org, ctx.userId)
        : d.action === "set_measure_owner" ? await sc.setMeasureOwner(org, d.target, d.to, ctx.userId)
        : d.action === "add_measure" ? await sc.addMeasure(org, { name: d.title || d.target, source: d.focus, weeklyGoal: n > 0 ? n : null, goal: d.goal, owner: d.to }, ctx.userId)
        : d.action === "change_measure" ? await sc.changeMeasure(org, { name: d.target, newName: d.title, source: d.focus, weeklyGoal: n > 0 ? n : null, goal: d.goal, owner: d.to }, ctx.userId)
        : d.action === "remove_measure" ? await sc.removeMeasure(org, d.target)
        : d.action === "record_number" ? await (async () => {
            const v = sc.numberIn(d.notes, n || null);
            return v === null ? { text: "What's the number for this week?", choices: [] } : sc.recordNumber(org, d.target, v, who, d.date);
          })()
        : d.action === "add_goal" ? await sc.addGoal(org, { title: d.title, target: n > 0 ? n : null, unit: d.focus, targetName: d.notes, dueDate: d.date, owner: d.to }, who, ctx.userId)
        : await sc.draftGoals(org, n > 2000 ? n : Number(new Date().toISOString().slice(0, 4)));
      return { text: r.text, cards: [], queries: [], choices: r.choices };
    }
    case "check_status": {
      if (emp.kind === "projects") return { text: await projects.projectsStatus(org), cards: [], queries: [] };
      if (emp.kind === "coo") return { text: await coo.cooStatus(org), cards: [], queries: [] };
      if (emp.kind === "prospecting" || emp.kind === "outreach" || emp.kind === "leads") return { text: await sales.salesStatus(org, emp.kind), cards: [], queries: [] };
      if (emp.kind === "platform") {
        const o = await (await import("./platform")).overview(org);
        const open = o.findings.filter((f) => f.status === "open");
        const fixed = o.findings.filter((f) => f.status === "fixed");
        const text = !o.login
          ? "I can't get into the LeadDash platform yet. Add it on Integrations under Website logins, locked to the LeadDash sub-account."
          : o.auditing
            ? "I'm reading your workflows now. I'll post what I find when I'm done."
            : o.auditedAt
              ? `${plural(open.length, "workflow")} ${open.length === 1 ? "needs" : "need"} fixing and I've fixed ${fixed.length}. My last audit read ${plural(o.workflows.length, "workflow")}.`
              : "I haven't audited your workflows yet. Say the word and I'll start.";
        return { text, cards: open.length ? [{ type: "platform_findings", id: 0, title: "Still to fix" }] : [], queries: [] };
      }
      if (emp.kind === "onboarding") return { text: await (await import("./people")).peopleStatus(org), cards: [], queries: [] };
      if (emp.kind === "hiring") {
        const facts = await hiring.hiringFacts(org);
        const fresh = (await db.listHrPeople(org, "applicant")).filter((p) => p.stage === "new").slice(0, 3);
        return { text: facts.split("\n").join(". ") + ".", cards: fresh.map((p) => hiring.personCard(p) as ChatCard), queries: [] };
      }
      const apps = (await db.listApplications(org)).filter((a) => a.employeeId === emp.id);
      const by = (st: string[]) => apps.filter((a) => st.includes(a.status));
      const waiting = by(["ready", "needs_answer", "needs_setup"]);
      const lines = [
        `${plural(by(["writing"]).length, "application")} being written`,
        `${waiting.length} waiting for you`,
        `${by(["approved"]).length} approved to send`,
        `${by(["submitted"]).length} submitted`,
        `${by(["awarded"]).length} won`,
      ];
      return { text: `Here's where things stand: ${lines.join(", ")}.`, cards: waiting.slice(0, 4).map((a) => apply.applicationCard(a, null) as ChatCard), queries: [] };
    }
    case "find_videos": {
      const r = await tasks.findVideoIdeas(org, d.focus || undefined);
      const cards: ChatCard[] = r.created.map((v) => {
        const data = JSON.parse(v.data || "{}");
        return {
          type: "video",
          id: v.id,
          title: v.title,
          subtitle: [data.plan?.platform, data.plan?.lengthSeconds && `${data.plan.lengthSeconds} seconds`].filter(Boolean).join(" · "),
          body: data.plan?.hook ? `Hook: ${data.plan.hook}` : "",
          url: v.sourceUrl,
        };
      });
      const text = r.created.length
        ? `I ran ${plural(r.queries.length, "search", "searches")} and planned ${plural(r.created.length, "video")} from formats working right now. Shot lists and scripts are on the Videos tab.`
        : `I ran ${plural(r.queries.length, "search", "searches")} but couldn't build a plan with a source I trust. Try giving me a topic.`;
      return { text, cards, queries: r.queries };
    }
    case "ads_campaign":
    case "ads_note":
    case "ads_rewrite":
    case "ads_approve":
    case "ads_skip":
    case "ads_platform":
    case "ads_status": {
      return adsAction(emp, d, { id: ctx.userId ?? 0, name: who });
    }
    case "write_post": {
      const platforms = d.platforms?.length ? d.platforms : (["linkedin", "instagram"] as Decision["platforms"]);
      const p = await tasks.writeSocialPost(org, { topic: d.topic || d.reply, targetPlatforms: platforms, tone: "thought_leadership", generateImageFlag: true });
      const meta = JSON.parse(p.metadata || "{}");
      return {
        text: `Here's a post for ${platforms.join(", ")}. It's waiting for your approval.${meta.imageError ? " I couldn't make the image: " + meta.imageError : ""}`,
        cards: [{ type: "post", id: p.id, title: p.title, body: (p.body ?? "").slice(0, 280), imageUrl: p.imageUrl }],
        queries: [],
      };
    }
    case "post_graphic": {
      const graphic = await import("./graphic");
      const kind = d.focus === "text" || d.focus === "picture" ? d.focus : "";
      const shape = d.to === "square" || d.to === "portrait" || d.to === "story" ? d.to : "";
      try {
        const r = await graphic.postGraphic(org, emp, { target: d.target, words: [d.notes, d.message].filter(Boolean).join(" ") || ctx.said || "", kind, shape });
        const p = r.post;
        const text = r.kind === "illustrated"
          ? `Here's the graphic: ${r.art!.style.toLowerCase()} of ${r.art!.scene.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}, with "${r.spec!.headline}"${r.spec!.subline ? ` and "${r.spec!.subline}"` : ""} designed into it. Check the words are spelled right. It's on the post now. Tell me what to change, or approve the post.`
          : r.kind === "text"
            ? `Here's the graphic: "${r.spec!.headline}"${r.spec!.emphasis ? ` with "${r.spec!.emphasis}" in ${r.spec!.accent}` : ""} on ${r.spec!.background}${r.spec!.subline ? `, and "${r.spec!.subline}" under it` : ""}.${r.artError ? ` I couldn't draw the picture for it (${r.artError}), so this one is words only for now.` : ""} It's on the post now. Tell me what to change, or approve the post.`
            : `Here's the new picture. It's on the post now. Tell me what to change, or approve the post.`;
        return { text, cards: [{ type: "post", id: p.id, title: p.title, body: (p.body ?? "").slice(0, 280), imageUrl: p.imageUrl }], queries: [], choices: ["Use it", "Make it simpler", "Different picture", "Different words"], facts: `${p.title}: graphic made (${r.kind}${r.art ? `: ${r.art.style}, ${r.art.scene.slice(0, 160)}` : ""}).` };
      } catch (err) {
        return { text: `I couldn't make the graphic: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "schedule_posts": {
      const channel = d.platforms?.[0] ?? "facebook";
      const count = Math.max(1, Math.min(30, Number(d.count) || 8));
      const plan = await planSchedule(org, channel, count);
      const name = channelName(channel);
      if (plan.rows.length === 0) return { text: `I couldn't find open days for ${name} posts. Check the calendar on my Work tab.`, cards: [], queries: [] };
      const waiting = plan.rows.filter((r) => r.needsApproval).length;
      const parts = [
        `I suggest ${plan.label.replace(/^Every weekday/, "every weekday")}. ${plan.reason}`,
        plan.written ? `I wrote ${plural(plan.written, "new draft")} to fill the plan; ${plan.written === 1 ? "its image is" : "their images are"} on the way.` : "",
        waiting ? `${waiting} of these ${plan.rows.length} still need your approval; they post only after you approve them.` : `All ${plan.rows.length} are approved and post on their own once scheduled.`,
      ];
      return { text: parts.filter(Boolean).join(" "), cards: [{ type: "schedule_plan", id: Date.now(), title: `${plural(plan.rows.length, `${name} post`)}${plan.account ? ` · ${plan.account}` : ""}`, plan }], queries: [] };
    }
    case "write_article": {
      const kw = await import("./blogKeywords");
      let keyword = d.target?.trim() ?? "";
      if (!keyword) {
        // Every article has a main keyword: in chat Theo asks with choices; work from a teammate or a schedule takes the best fit.
        const picks = await kw.keywordChoices(emp, [d.title, d.topic, d.notes].filter(Boolean).join(". ") || ctx.said || "");
        if (ctx.canAsk) {
          const choices = kw.keywordQuestionChoices(picks);
          return { text: kw.KEYWORD_QUESTION, cards: [], queries: [], choices, facts: `Asked which search term the article should rank for, with these choices: ${choices.join("; ")}. Nothing is written until they answer; choose "none" and ask that same question with these choices.` };
        }
        keyword = picks.saved[0] ?? picks.suggested[0] ?? "";
      }
      const a = await tasks.writeBlogArticle(org, { title: d.title || d.topic || "Untitled article", category: "Practice insights", outlineNotes: [d.notes, docText].filter(Boolean).join("\n\n") || undefined, keyword, generateBannerFlag: true });
      return {
        text: a.status === "published" ? `It's posted on your WordPress site${a.externalReference ? `: ${a.externalReference}` : ""}. The full text is on the Articles tab.` : a.approvedBy && a.status !== "pending_approval" ? `I wrote it, but it didn't go up on WordPress. It's on the Articles tab with the reason and Try again.` : "The article is written and waiting for your approval. The full text is on the Articles tab.",
        cards: [{ type: "article", id: a.id, title: a.title, body: (a.body ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[#*_>]/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 280), imageUrl: a.imageUrl }],
        queries: [],
      };
    }
    case "site_audit": {
      const sw = await import("./siteWork");
      const text = await sw.startSiteAudit(emp, { url: d.url, about: d.topic || d.page || d.title, audience: d.target, said: [ctx.said, d.notes].filter(Boolean).join("\n"), html: sw.htmlFiles(files) });
      return { text, cards: [], queries: [] };
    }
    case "mockup_site": {
      const sw = await import("./siteWork");
      const photos = files.filter((f) => f.kind === "image").map((f) => ({ url: pages.publicLink(org, f.fileUrl), text: f.text, name: f.name }));
      try {
        const r = await sw.startSiteMockup(emp, { url: d.url, about: d.topic || d.page || d.title, said: ctx.said ?? "", notes: d.notes, pageType: /landing/i.test(d.target) ? "landing" : "website", html: sw.htmlFiles(files), photos, useAudit: /audit/i.test(d.focus) || !!sw.latestAudit(org, emp.id) && !/without|ignore|skip/i.test(`${d.focus} ${ctx.said ?? ""}`) });
        return { text: r.text, cards: [], queries: [], refs: r.pageId ? [{ kind: "page", id: r.pageId }] : [] };
      } catch (err) {
        return { text: `${err instanceof Error ? err.message : String(err)}. Attach the page's HTML file here and I'll build from that.`, cards: [], queries: [] };
      }
    }
    case "build_page": {
      const photos = files.filter((f) => f.kind === "image").map((f) => ({ url: pages.publicLink(org, f.fileUrl), text: f.text, name: f.name }));
      const p = await pages.startPage(org, { title: d.page || d.topic || "New page", pageType: /website/i.test(d.target) ? "website" : "landing", goal: d.goal || "Book a call" }, { layout: d.focus, button: d.to, notes: [d.notes, docText].filter(Boolean).join("\n\n"), photos });
      return { text: d.reply || `Building the ${p.title} page now. It takes a couple of minutes, and I'll show it to you right here.`, cards: [], queries: [], refs: [{ kind: "page", id: p.id }] };
    }
    case "change_page": {
      const list = db.listSitePages(org).filter((x) => x.currentVersion > 0);
      const p = pages.pageNamed(list, d.target);
      if (!p) {
        // They named a page that isn't built yet: build it new rather than change a different page.
        if (!d.target.trim()) return { text: "I haven't built a page yet. Tell me the offer and the goal and I'll build one.", cards: [], queries: [] };
        const photos = files.filter((f) => f.kind === "image").map((f) => ({ url: pages.publicLink(org, f.fileUrl), text: f.text, name: f.name }));
        const event = pages.isEventPage(d.target, d.goal, d.notes);
        const fresh = await pages.startPage(org, { title: d.target.trim(), pageType: /website/i.test(d.page) ? "website" : "landing", goal: d.goal || (event ? "Register for the event" : "Book a call") }, { layout: d.focus, button: d.to || (event ? "A form on the page" : ""), notes: [d.notes || d.message, docText].filter(Boolean).join("\n\n"), photos });
        return { text: `${fresh.title} isn't built yet, so I'm building it now as its own page. Your other pages stay as they are. It takes a couple of minutes, and I'll show it to you right here.`, cards: [], queries: [], refs: [{ kind: "page", id: fresh.id }] };
      }
      const extra = files.filter((f) => f.kind === "image").map((f) => `Use this attached photo: ${pages.publicLink(org, f.fileUrl)} (${f.text || f.name})`).join("\n");
      await pages.revisePage(org, p.id, [d.notes || d.message || d.reply, extra, docText].filter(Boolean).join("\n\n"));
      return { text: `Making those changes to ${p.title} now. The new version will show up here when it's ready.`, cards: [], queries: [], refs: [{ kind: "page", id: p.id }] };
    }
    case "plan_page": {
      const item = await tasks.planWebsitePage(org, d.page || d.topic || "New page", d.goal || "Book a consultation");
      const data = JSON.parse(item.data || "{}");
      return {
        text: `Here's the plan for the ${item.title} page, section by section. It's on the Pages tab with the copy for each section.`,
        cards: [{ type: "page", id: item.id, title: item.title, subtitle: data.suggestedPath ?? "", body: `${(data.sections ?? []).length} sections · ${data.callToAction ?? ""}` }],
        queries: [],
      };
    }
    case "write_email": {
      const to = (d.to.match(/[^\s<>"',;]+@[^\s<>"',;]+\.[a-z]{2,}/i) ?? [])[0];
      if (!to) return { text: "Who should it go to? Send me their email address.", cards: [], queries: [] };
      // A practice's own mailbox, connected from LeadDash EHR: laid out here, and it goes from that mailbox when the person says to send it.
      const mailbox = await import("./inbox");
      if (await mailbox.chatMail(org, ctx.userId)) {
        const w = ctx.sendExact ? { subject: d.subject, body: d.message } : await tasks.writeEmail(org, { to, toName: d.from || undefined, purpose: d.message || d.reply, signAs: (await mailbox.signerName(org, ctx.who)) || undefined, ready: true }).catch(() => null);
        if (!w || !String(w.body || "").trim()) return { text: `I could not write the email to ${to} just now, so nothing was sent. Type the words you want it to say and I will send exactly that.`, cards: [], queries: [] };
        const mail = { to, subject: d.subject || w.subject, body: w.body };
        /* The practice's own rule decides (Rules, "New emails you ask for"), not one written here (2026-12-25): on
         * "do it on your own" an email the person asked to have sent goes at once. Asked only for a draft, or where
         * the practice chose to be asked first, it is laid out and goes on their word. */
        const draftOnly = !ctx.sendNow && /\bdraft\b/i.test(ctx.said || "") && !/\bsend\b/i.test(ctx.said || "");
        /* SHOWN FIRST, THEN ONE YES (2026-12-26). The owner: "why would it be sending something without telling me what
         * it's actually sending?" An email Avery wrote is words the person has not read yet, so it is shown, and one
         * yes sends it. It goes without being shown only when the person has already seen it (ctx.sendNow) or the
         * practice itself chose "on its own" for new emails; a setting nobody chose never sends unseen words. */
        const onItsOwn = readAutonomy(emp).rules.new_email === "auto";
        if (ctx.sendNow || (onItsOwn && !draftOnly)) {
          try {
            return { text: await mailbox.chatSendNow(org, mail), cards: [], queries: [] };
          } catch (err) {
            await mailbox.chatLayOutMail(org, ctx.userId as number, mail);
            return { text: `It did not go out: ${err instanceof Error && !/^\d+$/.test(err.message) ? err.message : "the mailbox did not take it"}. The email is written, so say "send it" to try again.`, cards: [], queries: [] };
          }
        }
        return { text: await mailbox.chatLayOutMail(org, ctx.userId as number, mail), cards: [], queries: [], choices: ["Send it", "Change it"] };
      }
      // A practice with no mailbox this person can send from, and none of this app's own Google: say so. Approvals is a page a practice never sees.
      if ((await inPractice(emp)) && (await db.getConnectionByProvider(org, "google_workspace"))?.status !== "connected") {
        return { text: mailbox.ownerOf(org) !== null ? "The connected mailbox belongs to the person who connected it, so I can't send from it for you. Connect your own on my Rules tab and I'll send this." : "No mailbox is connected yet, so I have nowhere to send it from. Connect Google or Outlook on my Rules tab and I'll send this.", cards: [], queries: [] };
      }
      let o = await tasks.composeEmail(org, { to, toName: d.from || undefined, purpose: d.message || d.reply });
      const live = (await db.getConnectionByProvider(org, "google_workspace"))?.status === "connected";
      await db.updateOutboundItem(o.id, org, { metadata: JSON.stringify({ ...JSON.parse(o.metadata || "{}"), rule: "new_email" }) });
      if (live && gate(emp, "new_email") === "auto") {
        o = (await postNow((await db.getOutboundItemForOrg(o.id, org))!, `${emp.name} (on its own)`, "system", "Sent an email", { approvedBy: `${emp.name} (on its own)`, approvedAt: new Date() }))!;
        return { text: o.status === "published" ? `I sent the email to ${to} from your Gmail.` : `I tried to send it to ${to}, but it did not go out. It's in Approvals with the reason.`, cards: [{ type: "reply", id: o.id, title: o.title, subtitle: `To ${to}`, body: (o.body ?? "").slice(0, 280) }], queries: [] };
      }
      return {
        text: live ? `The email to ${to} is ready. Press Send in Approvals and it goes out from your Gmail.` : `The email to ${to} is ready in Approvals. Connect Google on Integrations and Send will mail it from your Gmail.`,
        cards: [{ type: "reply", id: o.id, title: o.title, subtitle: `To ${to}`, body: (o.body ?? "").slice(0, 280) }],
        queries: [],
      };
    }
    case "ehr_read": {
      const ehr = await import("../ehr");
      const what = (ehr.READS as readonly string[]).includes(d.target.trim().toLowerCase()) ? (d.target.trim().toLowerCase() as import("../ehr").EhrRead) : "payments";
      const days = Math.max(1, Math.min(ehr.READ_MAX_DAYS[what], d.count || 1));
      const today = (await nowIn(org)).match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? new Date().toISOString().slice(0, 10);
      const from = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : today;
      const toDay = new Date(`${from}T12:00:00Z`);
      toDay.setUTCDate(toDay.getUTCDate() + days - 1);
      const hrs = await import("../workHours");
      await hrs.gate(org);
      const r = await ehr.read(org, what, from, toDay.toISOString().slice(0, 10), { named: await worksWithEhr(emp) });
      if (r.facts) await hrs.charge(org, emp.id, "ehr", 1, what).catch(() => 0);
      return { text: r.text, cards: [], queries: [], facts: r.facts || undefined, quiet: Boolean(r.facts), answer: Boolean(r.facts) };
    }
    case "ehr_work": {
      /* A whole batch carried out in LeadDash EHR (2026-12-24). The owner's rule is one approval per batch before
       * anything goes to a payer or a client: the approval is the person saying so here, in their own words or by the
       * button offered, or pressing Approve on the Command center. A schedule or a teammate's handoff is never that. */
      if (emp.kind !== "billing" || !(await worksWithEhr(emp))) return { text: "Sending claims and statements is the Billing Specialist's work.", cards: [], queries: [] };
      const what = /statement/i.test(d.target) ? "statements" : /start|unstarted|no claim|new claim|audit/i.test(d.target) ? "start" : /resend|reject|again/i.test(d.target) ? "resend" : /file|ready|submit|send/i.test(d.target) ? "file" : "";
      if (!what) return { text: "Which should I do: start claims for the sessions that have none, send the rejected claims again, file the claims that are ready, or send statements for balances past 60 days?", cards: [], queries: [], choices: ["Start claims", "Resend rejected claims", "File ready claims", "Send statements"] };
      const pastW = ctx.history ?? [];
      const lastW = pastW.map((m) => m.role).lastIndexOf("employee");
      const askedW = lastW === -1 ? "" : pastW[lastW].content ?? "";
      const saidW = (ctx.said ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").toLowerCase();
      const no = /\b(don'?t|do not|not yet|not now|hold off|wait|leave (it|them))\b/.test(saidW);
      const toldW = ctx.canAsk && !no && (saidToAct(ctx.said ?? "") !== "" || /\b(resend|re-send|file|submit|start|approve|approved|go ahead|do it|run it)\b/.test(saidW));
      const words = what === "statements" ? "send a statement to every client with a balance past 60 days" : what === "start" ? "audit the sessions with no claim, then start and send a claim for each one that has what it needs" : what === "resend" ? "send the rejected claims that are complete again" : "file the saved claims that pass their check";
      if (!toldW || (saidToAct(ctx.said ?? "") === "yes" && !/Should I (send|file|audit) /.test(askedW))) {
        return { text: `Should I ${words}?`, cards: [], queries: [], choices: [what === "statements" ? "Send the statements" : what === "start" ? "Start the claims" : what === "resend" ? "Send them again" : "File them", "Not now"] };
      }
      const ehrW = await import("../ehr");
      const hrsW = await import("../workHours");
      await hrsW.gate(org);
      const rW = await ehrW.work(org, what, { employee: emp.name, title: emp.roleTitle, askedBy: ctx.who ?? "" });
      if (rW.done) await hrsW.charge(org, emp.id, "ehr", 1, d.action).catch(() => 0);
      return { text: rW.text, cards: [], queries: [], facts: rW.facts || undefined, quiet: Boolean(rW.facts), answer: Boolean(rW.facts) };
    }
    case "ehr_draft":
    case "ehr_note":
    case "ehr_send": {
      /* One thing done on a chart (2026-11-29). Drafting is free: a draft
       * sits on the Billing tab and goes nowhere. A note on the chart and
       * anything sent to a client happen only when a person in this chat
       * said to, in their own words or by pressing the button offered; a
       * schedule or a teammate's handoff is never that person. */
      if (!(await worksWithEhr(emp))) return { text: "I work from the practice's totals, so I can't work on one client's chart. A teammate who works with client information can.", cards: [], queries: [] };
      if (d.action !== "ehr_note" && emp.kind !== "billing") return { text: "Invoices and statements are the Billing Specialist's to draft and send.", cards: [], queries: [] };
      const client = (d.to || d.title || d.subject).trim();
      const kind = /statement/i.test(d.target) ? "statement" : "invoice";
      /* A bare "yes" approves only what this employee asked in its last message, never something else. */
      const past = ctx.history ?? [];
      const lastAt = past.map((m) => m.role).lastIndexOf("employee");
      const lastAsked = lastAt === -1 ? "" : past[lastAt].content ?? "";
      /* Answering "which chart?" is not a new request: what the person said to do just before that question still stands. */
      const answeredWhich = (await import("../ehr")).WHICH_ASKED.test(lastAsked);
      const before = answeredWhich ? [...past.slice(0, lastAt)].reverse().find((m) => m.role === "user")?.content ?? "" : "";
      const told = !ctx.canAsk ? "" : saidToAct(ctx.said ?? "") || (answeredWhich ? saidToAct(before) : "");
      const yesTo = (asked: RegExp) => told === "yes" && asked.test(lastAsked);
      /* The field counts only as one of the exact words; the person's own answer to the question is read as they said it. */
      const which = (await import("../ehr")).chartField(d.topic) || (answeredWhich ? (await import("../ehr")).whichChart(ctx.said ?? "") : "");
      const answer = answeredWhich ? ctx.said ?? "" : "";
      if (d.action === "ehr_note" && told !== "note" && !yesTo(/Should I add it\?/)) {
        const draft = d.notes.trim();
        if (!draft) return { text: "What should the note say?", cards: [], queries: [] };
        return { text: `Here is the note I would add to ${client || "the"} chart:\n\n${draft}\n\nShould I add it?`, cards: [], queries: [], choices: ["Add the note", "Not now"] };
      }
      if (d.action === "ehr_send" && told !== "send" && !yesTo(new RegExp(`Should I send .* the ${kind}\\?`))) {
        return { text: `Should I send ${client || "the client"} the ${kind}? ${kind === "invoice" ? "It will be issued and the client emailed a notice." : "The client will be emailed a notice."}`, cards: [], queries: [], choices: [`Send the ${kind}`, "Not now"] };
      }
      const ehr = await import("../ehr");
      const hrs = await import("../workHours");
      await hrs.gate(org);
      const by = { employee: emp.name, title: emp.roleTitle, askedBy: ctx.who ?? "" };
      let r: Awaited<ReturnType<typeof ehr.act>>;
      if (d.action === "ehr_note") r = await ehr.act(org, "note", client, { text: d.notes }, by, which, answer);
      else if (d.action === "ehr_send") r = await ehr.act(org, "send", client, { kind }, by, which, answer);
      else if (kind === "statement") {
        const from = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : "";
        const days = Math.max(1, Math.min(730, d.count || 0));
        const toDay = from && d.count ? new Date(new Date(`${from}T12:00:00Z`).getTime() + (days - 1) * 86_400_000).toISOString().slice(0, 10) : "";
        r = await ehr.act(org, "draft-statement", client, { ...(from ? { from } : {}), ...(toDay ? { to: toDay } : {}) }, by, which, answer);
      } else {
        r = await ehr.act(org, "draft-invoice", client, { items: invoiceLines(d.notes), sessions: !/lines only/i.test(d.focus) }, by, which, answer);
      }
      if (r.choices?.length) return { text: r.text, cards: [], queries: [], choices: r.choices };
      if (r.done) await hrs.charge(org, emp.id, "ehr", 1, d.action).catch(() => 0);
      const offer = r.done && d.action === "ehr_draft" ? [`Send the ${kind}`, "Leave it as a draft"] : undefined;
      return { text: r.text, cards: [], queries: [], facts: r.facts || undefined, choices: offer };
    }
    case "ehr_lookup": {
      /* One client's records, for an employee who works with client
       * information. Anyone else is told no here as well as never being
       * offered the action: their other tools run with no BAA. */
      if (!(await worksWithEhr(emp))) return { text: "I work from the practice's totals, so I can't look one client up. A teammate who works with client information can.", cards: [], queries: [] };
      const ehr = await import("../ehr");
      const hrs = await import("../workHours");
      await hrs.gate(org);
      /* The person's own answer to "which chart?" counts even if the field was left empty. */
      const lastSaid = [...(ctx.history ?? [])].reverse().find((m) => m.role === "employee")?.content ?? "";
      const answeredWhich = ehr.WHICH_ASKED.test(lastSaid);
      const pickedChart = ehr.chartField(d.topic) || (answeredWhich ? ehr.whichChart(ctx.said ?? "") : "");
      const r = await ehr.lookup(org, d.to || d.title || d.subject, d.target.split(/[,;]|\band\b/i), pickedChart, answeredWhich ? ctx.said ?? "" : "");
      /* A question for the person (which of two charts, which of two people) is put to them as it is, with its choices. */
      if (r.choices?.length) return { text: r.text, cards: [], queries: [], choices: r.choices };
      if (r.facts) await hrs.charge(org, emp.id, "ehr", 1, "lookup").catch(() => 0);
      return { text: r.text, cards: [], queries: [], facts: r.facts || undefined, quiet: Boolean(r.facts), answer: Boolean(r.facts) };
    }
    case "remind_draft":
    case "remind_change":
    case "remind_send":
    case "remind_cancel":
    case "remind_list": {
      const rm = await import("./reminders");
      const input = { to: d.to, subject: d.title, body: d.notes, date: d.date, time: d.time, repeat: d.focus };
      if (d.action === "remind_list") return { text: await rm.listText(org), cards: [], queries: [] };
      const out =
        d.action === "remind_draft"
          ? await rm.draft(org, input)
          : d.action === "remind_change"
            ? await rm.change(org, { ...input, target: d.target })
            : d.action === "remind_send"
              ? await rm.approve(org, d.target, ctx.who ?? "the owner")
              : rm.cancel(org, d.target);
      /* ============================================================
       * ASKED TO REMIND SOMEONE, SHE REMINDS THEM (2026-11-14)
       * ------------------------------------------------------------
       * "Remind Ashley" got a draft and "It goes out when you say",
       * and a yes got the question again. A person who tells her to
       * remind someone has already said to send it: the reminder is
       * written and sent in the same turn (or scheduled, when they
       * gave a time), and she shows what went out. She still waits
       * when she is the one offering the reminder, or when the person
       * asked to see it first.
       * ============================================================ */
      if (d.action === "remind_draft" && out.ok && out.reminder && toldToSend(String(ctx.said ?? ""))) {
        const sent = await rm.approve(org, out.reminder.subject, ctx.who ?? "the owner");
        return { text: `${sent.text}\n\n${rm.showText(db.reminders.get(org, out.reminder.id) ?? out.reminder, (await db.getOrganizationById(org))?.timezone || "America/Chicago")}`, cards: [], queries: [] };
      }
      return { text: out.text, cards: out.ask?.length ? [choicesCard(out.ask)] : [], queries: [] };
    }
    case "check_schedule": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return { text: "Which day should I check?", cards: [], queries: [] };
      const cal = await import("./calendars");
      const days = Math.max(1, Math.min(14, d.count || 1));
      // A practice that connected Google from LeadDash EHR: that calendar, for the person whose it is.
      const pcRead = await import("./partnerCalendar");
      if (pcRead.usable(org, ctx.userId)) {
        try {
          const r = await pcRead.chatSchedule(org, d.date, days);
          return { text: r.text, cards: r.events.length ? [{ type: "schedule", id: Date.now(), title: "Schedule", events: r.events }] : [], queries: [], facts: r.facts || undefined, quiet: true };
        } catch {
          return { text: "I couldn't read your calendar just now. Try again in a minute.", cards: [], queries: [] };
        }
      }
      try {
        const r = await cal.scheduleReply(org, d.date, days);
        if (r.text.startsWith("I don't have") && (await worksWithEhr(emp))) {
          // No personal calendar, but the practice's calendar is in LeadDash EHR: that is the one they mean.
          const ehr = await import("../ehr");
          const toDay = new Date(`${d.date}T12:00:00Z`);
          toDay.setUTCDate(toDay.getUTCDate() + days - 1);
          const e = await ehr.read(org, "appointments", d.date, toDay.toISOString().slice(0, 10));
          if (e.facts) return { text: e.text, cards: [], queries: [], facts: e.facts, quiet: true, answer: true };
        }
        const facts = r.events.length || r.text.startsWith("I don't have") ? undefined : cal.scheduleFacts([], cal.range(d.date, days, r.tz).from, days, r.tz);
        if (!r.events.length) return { text: r.text, cards: [], queries: [], facts, quiet: true };
        const clashing = new Set((r.clash ?? []).flat());
        const events = r.events.slice(0, 40).map((e) => ({ when: cal.whenText(e, r.tz), day: days > 1 ? e.start.toLocaleDateString("en-US", { timeZone: r.tz, weekday: "short", month: "short", day: "numeric", year: "numeric" }) : undefined, title: e.title, calendar: e.calendar, color: e.color, clash: clashing.has(e) }));
        return { text: r.text, cards: [{ type: "schedule", id: Date.now(), title: "Schedule", events }], queries: [], facts: cal.scheduleFacts(r.events, cal.range(d.date, days, r.tz).from, days, r.tz), quiet: true };
      } catch (err) {
        return { text: `I couldn't read your calendars: ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "calendar_hold": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return { text: "What day should it go on? Tell me the date and time.", cards: [], queries: [] };
      // A practice that connected Google from LeadDash EHR: the invitation is laid out here and goes when the person says to send it.
      const pcHold = await import("./partnerCalendar");
      if (pcHold.usable(org, ctx.userId)) {
        try {
          const r = await pcHold.chatLayOut(org, ctx.userId as number, { title: d.title, date: d.date, time: d.time, attendees: d.attendees || "", notes: d.notes || "", zoom: d.focus.toLowerCase() === "zoom", minutes: d.count || 30 });
          return { text: r.text, cards: [], queries: [], choices: r.ready ? ["Send the invitation", "Change the time"] : [] };
        } catch {
          return { text: "I couldn't reach your calendar just now. Try again in a minute.", cards: [], queries: [] };
        }
      }
      const cal = await import("./calendars");
      const pick = cal.holdCalendarFor(org, d.target || "");
      if (pick.refused) return { text: pick.refused.kind === "link" ? `I can read ${pick.refused.name} but can't add to it. Want it on another calendar?` : `${pick.refused.name} is set to never take holds. Want it on another calendar, or change that on Integrations?`, cards: [], queries: [] };
      const time = d.time || "9:00 AM";
      const wantsZoom = d.focus.toLowerCase() === "zoom" || /\bzoom\b/i.test(`${d.title} ${d.notes}`);
      // The same meeting asked for again (same day, time and guests) isn't booked twice.
      const same = findHold(await db.listOutboundItemsByOrg(org, "calendar_hold"), { date: d.date, time, attendees: d.attendees || "" });
      if (same) {
        const integ = await import("../integrations");
        const r = await integ.meetingOnHold(org, same, wantsZoom ? "zoom" : "any").catch((err) => ({ text: `I couldn't get the link: ${err instanceof Error ? err.message : String(err)}`, url: null }));
        return { text: `That's the same meeting as "${same.title}", so I didn't book it twice. ${r.text}`, cards: [], queries: [] };
      }
      const h = await tasks.createCalendarHold(org, { title: d.title || "Meeting", date: d.date, time, attendees: d.attendees || "", agenda: d.notes || "", linkId: pick.link?.id ?? null, video: wantsZoom ? "zoom" : null });
      const when = new Date(`${d.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
      // Is that hour open on every calendar?
      let check = "";
      try {
        const orgRow = await db.getOrganizationById(org);
        const tz = orgRow?.timezone || "America/Chicago";
        const local = (await import("../integrations")).toLocalDateTime(d.date, time);
        if (local) {
          const [Y, M, D] = local.slice(0, 10).split("-").map(Number);
          const [hh, mm] = local.slice(11, 16).split(":").map(Number);
          const start = (await import("./schedule")).zonedToUtc(Y, M, D, hh, mm, tz);
          const f = await cal.freeAt(org, start);
          if (f.sources > 1 && f.open) check = `${when} at ${time} is open on all your calendars. `;
          else if (f.sources && f.open) check = `${when} at ${time} is open. `;
          else if (f.busy.length) check = `Heads up: ${when} at ${time} overlaps ${f.busy[0].title === "Busy" ? "a busy block" : f.busy[0].title} on ${f.busy[0].calendar}. `;
        }
      } catch {
        /* the hold still goes to Approvals */
      }
      const where = pick.link?.name ?? "your Google Calendar";
      return {
        text: `${check}The hold for ${where} is waiting for your OK in Approvals.`,
        cards: [{ type: "reply", id: h.id, title: h.title, subtitle: `${when} at ${time} · ${where}`, body: d.attendees ? `With ${d.attendees}` : "" }],
        queries: [],
      };
    }
    case "slide_notes":
    case "slide_picture":
    case "slide_graphic": {
      const talk = await import("./talk");
      const deck = talk.latestDeck(org, emp.id);
      if (!deck) return { text: "I haven't built slides yet. Say \"build the slides\" and I'll make them from the script.", cards: [], queries: [] };
      const n = Math.round(d.count ?? 0);
      if (!(n >= 1)) return { text: "Which slide? Tell me the number.", cards: [], queries: [] };
      try {
        if (d.action === "slide_notes") await talk.setSlideNotes(org, deck.id, n - 1, d.notes, d.focus.toLowerCase() === "replace" ? "replace" : "add");
        else if (d.action === "slide_graphic") await talk.newSlideGraphic(org, deck.id, n - 1, d.notes, d.focus);
        else await talk.newSlidePicture(org, deck.id, n - 1, d.notes, /illustrat/i.test(d.focus) ? "illustration" : /photo/i.test(d.focus) ? "photo" : undefined);
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
      }
      const fresh = (await talk.showLatest(emp, "slides"))!;
      const after = d.action === "slide_graphic" ? talk.slideKindName(org, deck.id, n - 1) : "";
      return {
        text:
          d.action === "slide_notes"
            ? `Done. The presenter notes on slide ${n} are updated, in the deck below and the PowerPoint file.`
            : d.action === "slide_graphic"
              ? `Done. Slide ${n} is ${after} now, built in your colors so you can edit it in PowerPoint. The deck below and the PowerPoint file are updated.`
              : `Done. Slide ${n} has a new picture${d.notes ? `: ${d.notes.replace(/\.$/, "")}` : ""}. The deck below and the PowerPoint file are updated.`,
        cards: [fresh.card],
        queries: [],
      };
    }
    case "show_talk": {
      const talk = await import("./talk");
      const r = await talk.showLatest(emp, d.focus.toLowerCase().includes("slide") ? "slides" : "script");
      if (!r) return { text: d.focus.toLowerCase().includes("slide") ? "I haven't built slides yet. Say \"build the slides\" and I'll make them from the script." : "I haven't written a script yet. Say \"write the script\" and tell me how long the talk is.", cards: [], queries: [] };
      return { text: r.text, cards: [r.card], queries: [] };
    }
    case "write_talk": {
      const talk = await import("./talk");
      // Asked to see it, not for a new one: show the script that's already there.
      if (talk.wantsToSee(ctx.said ?? "")) {
        const shown = await talk.showLatest(emp, "script");
        if (shown) return { text: shown.text, cards: [shown.card], queries: [] };
      }
      const mins = await talk.talkMinutes(org, d.title, talk.userLines(ctx.history, ctx.said ?? ""), d.count ?? 0);
      if (!(mins > 0)) return { text: "How long is the talk? I'll time the script to it.", cards: [], queries: [], choices: ["45 minutes", "60 minutes", "90 minutes"] };
      const r = talk.startTalkScript(emp, { title: d.title, minutes: mins, notes: d.notes, said: ctx.said ?? "" });
      return { text: r.text, cards: [], queries: [] };
    }
    case "write_slides": {
      const talk = await import("./talk");
      if (talk.wantsToSee(ctx.said ?? "")) {
        const shown = await talk.showLatest(emp, "slides");
        if (shown) return { text: shown.text, cards: [shown.card], queries: [] };
      }
      const r = talk.startSlides(emp, { title: d.title, notes: d.notes, said: ctx.said ?? "" });
      return { text: r.text, cards: [], queries: [] };
    }
    case "meeting_link": {
      const holds = (await db.listOutboundItemsByOrg(org, "calendar_hold")).filter((i) => i.status !== "cancelled");
      const words = d.target.toLowerCase().split(/[^a-z0-9@.]+/).filter((w) => w.length > 2);
      const metaOf = (i: (typeof holds)[number]) => JSON.parse(i.metadata || "{}") as { date?: string; attendees?: string[] };
      const scored = holds
        .map((i) => {
          const m = metaOf(i);
          const hay = `${i.title} ${(m.attendees ?? []).join(" ")}`.toLowerCase();
          return { i, score: words.filter((w) => hay.includes(w)).length + (d.date && m.date === d.date ? 3 : 0) };
        })
        .sort((a, b) => b.score - a.score || b.i.id - a.i.id);
      const hit = scored[0] && (scored[0].score > 0 || (!words.length && !d.date)) ? scored[0].i : null;
      if (!hit) return { text: "I don't see a meeting I booked that matches. Which one do you mean?", cards: [], queries: [] };
      const integ = await import("../integrations");
      try {
        const r = await integ.meetingOnHold(org, hit, d.focus.toLowerCase() === "zoom" ? "zoom" : "any");
        return { text: r.text, cards: [], queries: [] };
      } catch (err) {
        return { text: `I couldn't change "${hit.title}": ${err instanceof Error ? err.message : String(err)}`, cards: [], queries: [] };
      }
    }
    case "draft_reply": {
      if (!d.message.trim() && docText) d.message = docText;
      if (!d.message.trim()) return { text: "Paste the message you got and I'll draft the reply.", cards: [], queries: [] };
      const o = await tasks.draftEmailReply(org, { subject: d.subject || "Your message", recipient: d.from || "Sender", context: d.message });
      const meta = JSON.parse(o.metadata || "{}");
      return {
        text: `${meta.whatTheyWant ? meta.whatTheyWant + " " : ""}The reply is drafted and waiting for your approval.`,
        cards: [{ type: "reply", id: o.id, title: o.title, subtitle: meta.urgency === "today" ? "Reply today" : meta.urgency === "this_week" ? "Reply this week" : "No rush", body: (o.body ?? "").slice(0, 280) }],
        queries: [],
      };
    }
    default:
      return { text: "", cards: [], queries: [] };
  }
}

/** A hold already booked for the same day, time and guests (or the same day and time with no guests on either). */
export function findHold(holds: OutboundItem[], want: { date: string; time: string; attendees: string }) {
  const norm = (t: string) => t.replace(/\s+/g, "").toUpperCase();
  const people = want.attendees.toLowerCase().split(",").map((a) => a.trim()).filter(Boolean);
  return (
    holds.find((i) => {
      if (i.status === "cancelled") return false;
      const m = JSON.parse(i.metadata || "{}") as { date?: string; time?: string; attendees?: string[] };
      if (m.date !== want.date || norm(m.time ?? "") !== norm(want.time)) return false;
      const theirs = (m.attendees ?? []).map((a) => a.toLowerCase());
      return people.length === 0 && theirs.length === 0 ? true : people.some((p) => theirs.some((t) => t.includes(p) || p.includes(t)));
    }) ?? null
  );
}

/** Actions that only talk about the work; a project task needs one that does it. */
/** A practice's client-information employees (Avery among them) read LeadDash EHR, whatever their own action list says. */
/**
 * What the person's own words tell an employee to do on a chart: "send"
 * (send what was drafted), "note" (put a note on the chart), "yes" (a plain
 * go-ahead to what the employee just offered), or "" (neither). The line in
 * square brackets LeadDash EHR puts in front of a question is not the
 * person's words, so it is set aside first: a stage called "Send statement"
 * is not somebody saying to send one.
 */
export function saidToAct(said: string): "send" | "note" | "yes" | "" {
  const t = said.replace(/^\s*\[[^\]]*\]\s*/, "").toLowerCase();
  if (/\b(don'?t|do not|not yet|not now|hold off|wait|leave it|without sending|before (you )?(send|add))\b/.test(t)) return "";
  if (/\b(send|email|e-mail|mail)\b/.test(t)) return "send";
  if (/\b(note|chart)\b/.test(t) && /\b(add|put|write|make|leave|log|document|record|save|note)\b/.test(t)) return "note";
  if (/^\s*(yes|yep|yeah|ok|okay|sure|go ahead|do it|please do|please)\b[\s.!]*$/.test(t)) return "yes";
  return "";
}

/** Invoice lines the person asked for, one per line as "what it is = amount". */
export function invoiceLines(notes: string) {
  return notes.split(/\n|;/).map((l) => l.match(/^\s*(.+?)\s*(?:=|:)\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*$/)).filter((m): m is RegExpMatchArray => Boolean(m)).map((m) => ({ description: m[1].slice(0, 200), amount: Number(m[2]) })).slice(0, 10);
}

/** Whether the person's own words tell the employee to send a reminder now, and not to show it first. */
export function toldToSend(said: string) {
  const t = said.toLowerCase();
  if (/\b(draft|show me|let me see|preview|before (it|you) (goes?|send)|don'?t send|do not send|not yet|what would it say)\b/.test(t)) return false;
  return /\b(remind|send|nudge|ping|notify|tell (him|her|them)|go ahead|do it|use counts only)\b/.test(t) || /^\s*(yes|yep|yeah|ok|okay|sure|please do|please)\b[\s.!]*$/.test(t);
}

/**
 * Every employee in a practice reads LeadDash EHR (2026-11-14, the owner's
 * rule: reading the practice's own records is what sets these employees
 * apart). The ones who work with client information get every row, named.
 * The rest (marketing, hiring, operations) get the same reads as totals with
 * no client in them, because their other tools run on providers with no BAA.
 */
async function inPractice(emp: AIEmployee) {
  const org = await db.getOrganizationById(emp.organizationId);
  return Boolean(org && org.orgType === "healthcare");
}
async function worksWithEhr(emp: AIEmployee) {
  const org = await db.getOrganizationById(emp.organizationId);
  return Boolean(org && org.orgType === "healthcare" && (await import("./roster")).worksWithClientInfo(emp.kind, org.orgType));
}

const NOT_WORK = new Set(["task_find", "task_due", "task_lists", "task_undo", "none", "report", "check_status", "ads_status", "ads_note", "ads_approve", "ads_skip", "ask_teammate", "add_guideline", "start_onboarding", "close_item", "sat_in_notes", "join_or_skip", "save_files", "add_file", "restore_answer", "ask_layout", "restore_page"]);

/**
 * An employee does a project task Nora assigned, with the same actions their
 * chat uses. The result posts in their chat. "none" means no action of theirs
 * can do it, and `text` says what a person needs to do instead.
 */
export async function doTask(emp: AIEmployee, task: { title: string; details: string; doneWhen: string; project: string; due: string; feedback: string; from: string }) {
  const actions = (ACTIONS[emp.kind] ?? []).filter((a) => !NOT_WORK.has(a));
  if (!actions.includes("ehr_read") && (await inPractice(emp))) actions.push("ehr_read");
  if (!actions.includes("ehr_lookup") && (await worksWithEhr(emp))) actions.push("ehr_lookup");
  if (!actions.includes("ehr_draft") && emp.kind === "billing" && (await worksWithEhr(emp))) actions.push("ehr_draft");
  if (!actions.length) return { action: "none", text: "", cards: [] as ChatCard[], refs: [] as Ref[] };
  const request = `Task: ${task.title}${task.details ? `\nDetails: ${task.details}` : ""}${task.doneWhen ? `\nDone when: ${task.doneWhen}` : ""}\nProject: ${task.project}\nDue: ${task.due}${task.feedback ? `\nSent back because: ${task.feedback}. Fix exactly that.` : ""}`;
  const { system } = await tasks.systemPromptAbout(
    emp,
    `${task.title} ${task.details}`,
    `${task.from}, your project manager, assigned you a task on the ${task.project} project. Do it now: choose the action that produces what the task asks for and fill its fields so the result meets "Done when". Put everything the task says into the fields (topic, title, notes, goal, focus).
Right now it is ${await nowIn(emp.organizationId)}.
If none of your actions can produce it, choose "none" and say in "reply", in one sentence, what a person needs to do instead.
Apps connected on Integrations are reached through their own actions, never the browser. Tasks live in Projects in this app: use task_lists or task_find to see them and task_add or task_change to work them. If the task means reading someone's email or signing in to an account you can't reach with your actions (like checking whether an invite arrived), choose "none" and say who needs to check it. Never ask for a password or try to sign in to someone's account.
Fill every field; use "" or [] for fields the action does not use.
Actions you can take:
${actions.map((a) => "- " + ACTION_HELP[a]).join("\n")}`
  );
  const decision = await generateJson<Decision>({ system, prompt: request, schemaName: "chat_decision", schema: decisionSchema(emp.kind), maxTokens: 3000, reason: true, clientInfo: (await db.getOrganizationById(emp.organizationId))?.orgType === "healthcare" });
  if (!decision?.action || !actions.includes(decision.action)) return { action: "none", text: decision?.reply ?? "", cards: [] as ChatCard[], refs: [] as Ref[] };
  const hrs = await import("../workHours");
  await hrs.gate(emp.organizationId);
  const before = (await hrs.balance(emp.organizationId)).usedMinutes;
  const result = await runAction(emp, decision, { who: task.from });
  // A task whose action was itself a job (a post, a doc) used that job's hours; anything else is one finished task.
  if ((await hrs.balance(emp.organizationId)).usedMinutes === before) await hrs.charge(emp.organizationId, emp.id, "task", 1, task.title).catch(() => 0);
  const refs: Ref[] = [...(result.refs ?? []), ...result.cards.filter((c) => c.type === "post" || c.type === "article" || c.type === "reply").map((c) => ({ kind: "outbound" as const, id: c.id }))];
  const text = result.text || decision.reply;
  await db.createChatMessage({ organizationId: emp.organizationId, employeeId: emp.id, role: "employee", authorName: emp.name, content: `For ${task.project}, "${task.title}": ${text}`, cards: result.cards.length ? JSON.stringify(result.cards) : null, searchQueries: result.queries.length ? JSON.stringify(result.queries) : null });
  return { action: decision.action, text, cards: result.cards, refs };
}

function oppCard(o: Opportunity): ChatCard {
  return apply.oppCardFor(o);
}

/** What an employee is doing right now in the background, for the "working" line in chat. */
export async function workingOn(orgId: number, emp: AIEmployee): Promise<{ busy: boolean; what: string }> {
  if (emp.kind === "grants") {
    const bids = await import("./bids");
    const { liveView } = await import("./browser");
    const v = await bids.bidprimeView(orgId);
    const l = liveView(orgId);
    if (l.state === "waiting") return { busy: true, what: "Waiting for you to take over the browser" };
    if (l.state === "control") return { busy: true, what: "Paused while you have the browser" };
    if (l.state === "starting" || l.state === "running") return { busy: true, what: l.step || "Opening the browser" };
    if (v.connected && v.checking) return { busy: true, what: "Reading BidPrime" };
  }
  const kinds = apply.KINDS_FOR[emp.kind === "speaking" ? "speaking" : "grants"];
  if (emp.kind === "grants" || emp.kind === "speaking") {
    const looking = apply.stillLooking(orgId, emp.kind === "speaking" ? "speaking" : "grants");
    if (looking) return { busy: true, what: looking };
    const writing = (await db.listApplications(orgId)).find((a) => a.employeeId === emp.id && a.status === "writing");
    if (writing) return { busy: true, what: `${writing.progress || "Writing"}: ${writing.title}` };
    const fetching = (await db.listOpps(orgId, kinds)).find((o) => o.packageStatus === "fetching");
    if (fetching) return { busy: true, what: `Downloading and reading the documents for ${fetching.title}` };
  }
  if (emp.kind === "website") {
    const building = db.listSitePages(orgId).find((p) => p.status === "building");
    if (building) return { busy: true, what: `${building.progress || "Building"}: ${building.title}` };
  }
  if (emp.kind === "speaking") {
    const t = (await import("./talk")).talkInProgress(orgId);
    if (t) return { busy: true, what: `Working on ${t}` };
  }
  if (emp.status === "working") return { busy: true, what: "Working on your request" };
  return { busy: false, what: "" };
}

/** What Morgan knows about the BidPrime connection, so she answers from it instead of guessing. */
async function bidprimeFacts(emp: AIEmployee) {
  if (emp.kind !== "grants") return "";
  const v = await (await import("./bids")).bidprimeView(emp.organizationId);
  if (!v.connected) return "\nBidPrime: not connected for this workspace.";
  const when = v.lastCheckedAt ? `last read ${new Date(v.lastCheckedAt).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" })}, ${v.lastFound} new` : "not read yet";
  return `\nBidPrime: connected as ${v.email}; ${when}${v.lastError ? `; last check stopped: ${v.lastError}` : ""}${v.waitingCode ? "; waiting for a sign-in code" : ""}. You can sign in and read it any time with check_bidprime.`;
}

async function nowIn(orgId: number) {
  const org = await db.getOrganizationById(orgId);
  const tz = org?.timezone || "America/Chicago";
  const d = new Date();
  const local = d.toLocaleString("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const iso = d.toLocaleDateString("en-CA", { timeZone: tz });
  return `${local} (${iso}, ${tz})`;
}

/** Who was @tagged in a message to an employee: the other AI employees get it in their own chats, the people get a notice. */
async function passOnMentions(emp: AIEmployee, opts: { organizationId: number; text: string; authorName: string; userId: number | null; quoteText?: string }) {
  const { findMentions } = await import("../team");
  const members = await db.listMembers(opts.organizationId);
  const emps = (await db.listEmployeesByOrg(opts.organizationId)).filter((e) => e.id !== emp.id);
  const m = findMentions(opts.text, { users: members.filter((x) => x.role !== "reviewer").map((x) => ({ id: x.userId, name: x.name || x.email })), employees: emps.map((e) => ({ id: e.id, name: e.name })) });
  const users = m.users.filter((id) => id !== opts.userId);
  for (const id of m.employees) {
    const other = emps.find((e) => e.id === id);
    if (!other || other.status === "paused") continue;
    void sendChatMessage({ organizationId: opts.organizationId, employeeId: other.id, text: `${opts.text}\n\n(${opts.authorName} tagged you in ${emp.name}'s chat${opts.quoteText ? `, replying to this message there: "${opts.quoteText}"` : ""}.)`, authorName: opts.authorName, userId: opts.userId, forwarded: true }).catch((err) => console.warn(`[chat] tag to ${other.name} failed:`, err instanceof Error ? err.message : err));
  }
  if (users.length) {
    const { notify } = await import("../notify");
    await notify(opts.organizationId, "team_message", { title: `${opts.authorName} tagged you in ${emp.name}'s chat`, body: `${opts.text}${opts.quoteText ? ` (about: ${opts.quoteText})` : ""}`.slice(0, 240), url: `/chats/${emp.kind}`, tag: `tag-${emp.kind}` }, { only: users }).catch(() => null);
  }
  return { users, employees: m.employees.filter((id) => emps.some((e) => e.id === id && e.status !== "paused")) };
}

/** A line for the prompt, so the employee knows who else got the message. */
async function taggedText(orgId: number, emp: AIEmployee, tagged: { users: number[]; employees: number[] }) {
  if (!tagged.users.length && !tagged.employees.length) return "";
  const members = await db.listMembers(orgId);
  const emps = await db.listEmployeesByOrg(orgId);
  const people = tagged.users.map((id) => members.find((m) => m.userId === id)).filter(Boolean).map((m) => m!.name || m!.email);
  const others = tagged.employees.map((id) => emps.find((e) => e.id === id)).filter(Boolean).map((e) => e!.name);
  return `\nTagged in this message: ${[...others.map((n) => `${n} (AI employee; they have this message in their own chat and answer there, so leave their part to them)`), ...people.map((n) => `${n} (a person; they were sent a notice)`)].join("; ")}. Do your own part only.`;
}

/** A live one-on-one: the person talks and the reply is read out loud. */
export const ONE_ON_ONE = `This is a live one-on-one meeting: the person is talking to you out loud and your "reply" is read aloud in your voice.
- Keep "reply" to 1 to 3 short spoken sentences, like a colleague across the table. No lists, headings, markdown, links, emojis or em dashes.
- Their words come from speech-to-text, so read past small transcription mistakes and odd spellings of names.
- You can still take actions: say the headline out loud and let the card under your message hold the details.
- If they agree to something or ask you to do something later, say so plainly ("I'll have it to you Wednesday"); the meeting notes turn it into a task.`;

/** Chat words made easy to listen to: no markdown, links or lists, and not too long. */
export function spokenText(content: string) {
  let t = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*#+\s*/gm, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/([.!?:,;])?[ \t]*\n+\s*/g, (_m, p: string | undefined) => (p ? `${p} ` : ". "))
    .replace(/\s{2,}/g, " ")
    .trim();
  if (t.length > 700) {
    const cut = t.slice(0, 700);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = `${end > 200 ? cut.slice(0, end + 1) : cut} The rest is in the chat.`;
  }
  return t;
}

export async function sendChatMessage(opts: {
  organizationId: number;
  employeeId: number;
  text: string;
  authorName: string;
  userId: number | null;
  attachmentIds?: number[];
  /** Said out loud in a one-on-one: the reply is kept short and conversational, and is played. */
  spoken?: boolean;
  /** This message was passed on from another employee's chat because of an @mention: its own mentions are not passed on again. */
  forwarded?: boolean;
  /** Reply on a message in this chat: that message is quoted above this one and given to the employee as what this answers. */
  replyToId?: number | null;
  /**
   * Whose messages this is filed under: the sender's own when left out, another person's when an
   * owner or admin replies to them, or null for a scheduled task report.
   */
  threadUserId?: number | null;
  /** What the sender may read in this chat, which is what the employee answers from. Left out: the sender's own messages. */
  visible?: "all" | (number | null)[];
  /**
   * Work that starts with a read (2026-12-24). The owner, on an answer that opened "Blocked: I can't tell you which
   * ... because I haven't read the Command center list": "If there's something that it needs to read, it should
   * automatically read it, not create an excuse for not doing the work." Work delegated from LeadDash EHR names the
   * read here, and that read IS the first step: it is run before the employee writes a word, and they answer from
   * what it found. Used only when the employee has ehr_read; left out, the employee chooses the first step as usual.
   */
  readFirst?: string;
}) {
  const emp = await db.getEmployeeForOrg(opts.employeeId, opts.organizationId);
  if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "That employee is not in this workspace." });
  const threadUserId = opts.threadUserId === undefined ? opts.userId : opts.threadUserId;
  const visible = opts.visible ?? [threadUserId];
  // An owner or admin answering someone else's message: the employee is told who that was.
  const joined = threadUserId != null && threadUserId !== opts.userId ? await db.getUserById(threadUserId) : null;
  // A page's HTML pasted right into the message: it stays in the chat as posted, and goes to the employee as the page's code (like an attached .html file), not as thousands of words in every prompt.
  const pasted = pastedHtml(opts.text);
  let pastedFile: ChatFile | null = null;
  if (pasted) {
    const sw = await import("./siteWork");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    pastedFile = db.createChatFile({ organizationId: opts.organizationId, employeeId: emp.id, name: `pasted-page-${stamp}.html`, mime: "text/html", size: Buffer.byteLength(pasted.html), kind: "document", fileUrl: "", text: sw.keepHtml(pasted.html), pages: null });
  }
  const quoted = opts.replyToId ? await db.getChatMessage(opts.organizationId, opts.replyToId) : null;
  const quote = quoted && quoted.employeeId === emp.id ? quoted : null;
  // A card-only message (a video, a draft, a report) is quoted by its card's title.
  const quotedCardTitle = quote && !quote.content.trim() ? (apply.parse<{ type?: string; title?: string }[]>(quote.cards ?? "[]", []).find((c) => c.type !== "choices")?.title ?? "") : "";
  const quoteText = quote ? `${quote.authorName}: ${(quote.content.trim() || quotedCardTitle).replace(/\s+/g, " ").slice(0, 400)}` : "";
  // @mentions: a tagged AI employee gets the message in their own chat and answers there; a tagged person gets a notice.
  const tagged = opts.forwarded ? { users: [] as number[], employees: [] as number[] } : await passOnMentions(emp, { ...opts, quoteText });
  // Only this chat's own unsent files can go with the message.
  const sent = db.getChatFiles(opts.organizationId, (opts.attachmentIds ?? []).slice(0, 10)).filter((f) => f.employeeId === emp.id && f.messageId == null);
  if (!opts.text.trim() && !sent.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Type a message or attach a file." });

  const userMsg = await db.createChatMessage({
    organizationId: opts.organizationId,
    employeeId: emp.id,
    role: "user",
    authorName: opts.authorName,
    userId: opts.userId,
    threadUserId,
    content: opts.text,
    spoken: !!opts.spoken,
    replyToId: quote?.id ?? null,
    attachments: sent.length ? JSON.stringify(sent.map(attachmentOf)) : null,
  });
  db.attachChatFiles(opts.organizationId, [...sent.map((f) => f.id), ...(pastedFile ? [pastedFile.id] : [])], userMsg.id);
  if (pastedFile) sent.push(pastedFile);

  const reply = async (content: string, cards: ChatCard[] = [], queries: string[] = []) =>
    db.createChatMessage({
      organizationId: opts.organizationId,
      employeeId: emp.id,
      role: "employee",
      authorName: emp.name,
      threadUserId,
      content,
      spoken: !!opts.spoken,
      cards: cards.length ? JSON.stringify(cards) : null,
      searchQueries: queries.length ? JSON.stringify(queries) : null,
    });

  if (emp.status === "paused") {
    return { user: userMsg, reply: await reply(`I'm paused right now. Press Resume at the top and send that again.`) };
  }
  // AI limits per person: at the limit, no new work starts for this person (unless the workspace chose to keep going).
  const limits = await import("../aiLimits");
  const blocked = await limits.blockFor(opts.organizationId, opts.userId, opts.text).catch(() => null);
  if (blocked) return { user: userMsg, reply: await reply(blocked.text, blocked.choices.length ? [choicesCard(blocked.choices)] : []) };
  const usedBefore = await limits.usedNow(opts.organizationId, opts.userId).catch(() => 0);
  const withNote = async (r: { user: ChatMessage; reply: ChatMessage }) => {
    const note = await limits.noteAfter(opts.organizationId, opts.userId, usedBefore).catch(() => null);
    if (!note) return r;
    const cards = [...parseList<ChatCard>(r.reply.cards), { type: "limit_note" as const, id: Date.now(), title: "", body: note }];
    return { ...r, reply: db.setChatMessageCards(opts.organizationId, r.reply.id, JSON.stringify(cards)) ?? r.reply };
  };
  return withNote(await answer());

  async function answer(): Promise<{ user: ChatMessage; reply: ChatMessage }> {
  const taggedFacts = await taggedText(opts.organizationId, emp, tagged);

  try {
    // What this person cleared from the chat is not given to the employee again.
    const history = await db.listChatMessages(opts.organizationId, emp.id, 30, visible, db.chatClearedAt(opts.organizationId, emp.id, opts.userId));
    // Work handed over by a teammate is done here, never handed on again (no loops between employees).
    const actions = (ACTIONS[emp.kind] ?? ["none"]).filter((a) => a !== "none" && !(opts.forwarded && a === "hand_off"));
    // Sending a laid-out email from chat is only for a practice's own mailbox and the person whose it is; everywhere else new email keeps Approvals.
    if (actions.includes("email_send") && !(await (await import("./inbox")).chatMail(opts.organizationId, opts.userId))) actions.splice(actions.indexOf("email_send"), 1);
    // In a practice, every employee that works with client information can read LeadDash EHR.
    if (!actions.includes("ehr_read") && (await inPractice(emp))) actions.push("ehr_read");
    // The ones who work with client information can also look one client up and reason from the records.
    if (!actions.includes("ehr_lookup") && (await worksWithEhr(emp))) actions.push("ehr_lookup");
    // What they may do on a chart: anyone with client information adds an administrative note; billing drafts and sends invoices and statements.
    if (await worksWithEhr(emp)) {
      if (!actions.includes("ehr_note")) actions.push("ehr_note");
      if (emp.kind === "billing") for (const a of ["ehr_draft", "ehr_send", "ehr_work"]) if (!actions.includes(a)) actions.push(a);
    }
    // The files this message can use: the ones sent with it, else the latest ones sent in this chat.
    const recentIds = new Set(history.slice(-12).map((m) => m.id));
    const files = sent.length ? sent : db.recentChatFiles(opts.organizationId, emp.id, 6).filter((f) => f.messageId != null && recentIds.has(f.messageId)).slice(0, 4);
    const scheduled = /^Scheduled task/.test(opts.authorName);
    const words = pasted ? pasted.words || "(no words, only the page's HTML)" : opts.text.trim();
    const said = `${quoteText ? `(Replying to this message: "${quoteText}")\n` : ""}${words || `(attached ${sent.map((f) => f.name).join(", ")})`}${pasted ? `\n(pasted a page's HTML, ${pasted.html.length.toLocaleString("en-US")} characters, given to you as ${pastedFile!.name})` : ""}`;
    const { system, brain } = await tasks.systemPromptAbout(
      emp,
      `${pasted ? pasted.words : opts.text} ${sent.map((f) => f.name).join(" ")}`,
      /* The part that is the same from one message to the next (how to decide, how to talk, the actions) comes first,
       * before the cache mark, so it is billed at a fraction after the first call. Who is asking, the time, the facts and
       * the files change with every message and come after it (2026-12-25). */
      `Work it out before you act: in "thinking", say what they want and what you know, then choose. When the message asks you to do your job now, choose the matching action and fill its fields. Otherwise choose "none" and answer in "reply".
Fill every field; use "" or [] for fields the action does not use.
Never ask the person for a password or login in chat; sign-ins are saved on Integrations.
${scheduled ? "This message comes from a scheduled task: never ask a question and leave choices empty; do the job." : `${TALK}${talkFor(emp)}\n${REMEMBER}`}${opts.spoken ? `\n${ONE_ON_ONE}` : ""}
Actions you can take:
${actions.map((a) => "- " + ACTION_HELP[a]).join("\n") || "- none"}${CACHE_MARK}You are chatting with ${opts.authorName}.${joined ? ` They are answering ${joined.name || joined.email}, who can read this reply too.` : ""} Answer questions about your work directly and briefly.
Right now it is ${await nowIn(opts.organizationId)}. Turn words like "today", "tomorrow" or "Friday" into exact dates.${taggedFacts}${await connectedFacts(emp)}${emp.kind === "inbox" ? await (await import("./inbox")).inboxFactsFor(emp.organizationId, opts.userId) : ""}${emp.kind === "inbox" ? await (await import("./inbox")).sentFactsFor(emp.organizationId, opts.userId) : ""}${emp.kind === "inbox" ? await (await import("./partnerCalendar")).chatFacts(emp.organizationId, opts.userId) : ""}${historyFacts(emp.organizationId)}${await webFacts(emp)}${await bidprimeFacts(emp)}${await applyFacts(emp)}${await leadershipFacts(emp)}${await teamFacts(emp)}${filesText(files)}`
    );
    const base = `Conversation so far:\n${transcript(history.slice(0, -1))}\n\n${opts.authorName}: ${said}`;
    // A healthcare workspace's chats can hold client information, so they stay on the BAA-covered route.
    const clientInfo = brain.org?.orgType === "healthcare";
    // A decision mended from an answer that was cut off can lack fields: every field has its empty value.
    /* HOW LONG A TURN TOOK, IN THE LOG (2026-12-26). The owner: "it took forever to draft." Where the time went
     * could only be guessed at. Each turn now logs its seconds: thinking (the decisions) and doing (the action). No content. */
    const turnAt = Date.now();
    let thinkMs = 0;
    let thinks = 0;
    const decide = (prompt: string) => {
      const at = Date.now();
      thinks++;
      return generateJson<Decision>({ system, prompt, schemaName: "chat_decision", schema: decisionSchema(emp.kind, actions), maxTokens: 3000, reason: true, clientInfo })
        .then((d) => ({ ...NO_DECISION, ...(d && typeof d === "object" ? d : {}) }) as Decision)
        .finally(() => { thinkMs += Date.now() - at; });
    };
    /* ============================================================
     * AN ANSWER, EVEN WHEN THE DECISION COMES BACK MALFORMED (2026-11-14)
     * ------------------------------------------------------------
     * The decision is asked for as JSON. When the model answers in a
     * shape that cannot be read (it happened to Harper after he read a
     * long forecast), the person was shown "I couldn't do that. AI
     * returned something that was not valid JSON". The work was done:
     * what was missing was the wording. So the employee is asked once
     * more for the answer as plain sentences, on the same route, from
     * the same conversation and whatever the steps so far found. No
     * action is started from it.
     * ============================================================ */
    const sayPlainly = async (prompt: string) => {
      const { generateText } = await import("../_core/llm");
      return generateText({ system: `${system}\n\nFor this message only: answer the person directly in plain sentences, no JSON and no code. Answer from what you already know and what your steps found, with the figures. Never say you cannot act "in this message". When they ask for an email, write it out: a line "To: " with the address, a line "Subject: ", then the email, then the one line "Should I send it?" and nothing after it. Never ask the person to say something again, and never say a step "did not run". If they asked for something to be done and you cannot tell that it was, say in one line that it was not done and name the tab where they can do it themselves right now (Inbox, Calendar or Rules).`, prompt, maxTokens: 2500 });
    };
    const unreadable = (err: unknown) => err instanceof Error && /not valid JSON/i.test(err.message);
    // Jobs of 3 work hours or more ask first on a plan; "Go ahead" runs the job asked about, "Not now" drops it.
    const hrs = await import("../workHours");
    const metered = !scheduled && hrs.meteredSync(opts.organizationId);
    const answered = metered ? hrs.answerPending(opts.organizationId, emp.id, opts.text) : null;
    if (answered && "no" in answered) return { user: userMsg, reply: await reply("Okay, I won't start it.") };
    const goAhead = !!answered && "go" in answered;
    const bigAsk = (d: Decision) => (metered && !goAhead ? bigJobText(emp.kind, d.action) : null);
    let decision: Decision;
    let unread = false;
    try {
      const readNow = !goAhead && opts.readFirst && actions.includes("ehr_read") && ((await import("../ehr")).READS as readonly string[]).includes(opts.readFirst) ? opts.readFirst : "";
      decision = goAhead ? (answered as { go: Decision }).go : readNow
        ? ({ reply: "", action: "ehr_read", plan: "Answer the request from what this read found, item by item.", target: readNow, focus: "", topic: "", platforms: [], title: "", notes: "", page: "", goal: "", from: "", subject: "", message: "", url: "", oppKind: "", to: "", date: "", time: "", attendees: "" } as Decision)
        : await decide(base);
    } catch (err) {
      if (!unreadable(err)) throw err;
      /* A DECISION THAT CANNOT BE READ DOES NOT STOP A SEND (2026-12-25)
       * The server's log, at last read: every one of Avery's turns that night ended here, "the decision could not
       * be read", and answered in plain sentences. Everything built to make "send it" send sat after this line and
       * never ran. The turn now goes on with no action chosen, so the person's own word to send is still carried
       * out below; with nothing to send, the answer is written in plain sentences as before. */
      console.warn(`[chat] ${emp.name}: the decision could not be read; going on without one`);
      unread = true;
      decision = { ...NO_DECISION } as Decision;
    }
    /* "I CAN'T DO THAT IN THIS MESSAGE" IS NEVER THE ANSWER (2026-12-25)
     * When a decision could not be read, the plain-sentence answer below was told it could not start an action,
     * and it said so to the person: "I can't queue it in this message". That line then sat in the conversation,
     * and every later turn copied it: an owner asked Avery five times to send one email and was told five times
     * to ask again. Nothing stops an action here. A reply that says so is asked once more, told plainly. */
    const idle = () => !decision.action || decision.action === "none";
    const mailbox = emp.kind === "inbox" ? await import("./inbox") : null;
    const myMail = Boolean(mailbox && (await mailbox.chatMail(opts.organizationId, opts.userId)));
    // The person's own word to send: "send it", "okay send", "approved", "go ahead", "write it".
    /* A plain "yes" answers the question that was asked (2026-12-25). Avery asked "Should I send it?", the owner said
     * "yes", and was told to say "send it": only the word "send" counted. A yes to that question is the word to send. */
    const lastSaid = [...history].reverse().find((m) => m.role === "employee")?.content ?? "";
    const yes = /^\s*(yes|yep|yeah|yup|ok(ay)?|sure|please do|do it|go ahead|go for it|confirmed?|approved?)\b[\s,.!]*(please|thanks|thank you)?[\s.!]*$/i.test(opts.text);
    const askedToSend = /Should I send it\?\s*$/.test(lastSaid.trim());
    const inviteAsked = askedToSend && /^Here is the invitation/.test(lastSaid.trim());
    const bareSend = (yes && askedToSend && !inviteAsked) || /^\s*(please\s+|ok(ay)?,?\s+|yes,?\s+)?(send(\s+(it|that|this|them|the email|the draft|the message))?|approved?|go ahead|write it)(\s+(now|please|out|off|thanks|thank you))*[\s.!]*$/i.test(opts.text);
    // "…the placeholderand send it" (typed with no space, as the owner did) is read the same as "…placeholder and send it".
    const tailSend = /(?:[\s,;.]+|(?<=[a-z]))(and|then)\s+send(\s+(it|that|this|the email))?(\s+(now|please|out|off))*\s*[.!]*$/i;
    const sendWord = bareSend || tailSend.test(opts.text);
    // "add Ashley where you have the placeholder and send it": the part before "and send it" is a change to make first.
    const changeAsk = !bareSend && tailSend.test(opts.text) ? opts.text.replace(tailSend, "").trim() : "";
    // Words that are more than the word to send, said with an email laid out: whatever else they are, they are not "send it as it is".
    const onlySend = /^[\s,.!]*((yes|yep|yeah|ok|okay|sure|please|now|thanks|thank you|go ahead|do it|just|and|then|you can|can you|looks good|perfect|great)[\s,.!]*)*((send|approved?|go ahead|write it)[\s,.!]*)?((it|that|this|them|the email|the draft|the message|now|please|out|off|thanks|thank you)[\s,.!?]*)*$/i;
    const moreThanSend = !bareSend && !yes && !onlySend.test(opts.text);
    /* THE PERSON'S OWN WORD ON AN INVITATION IS CARRIED OUT (2026-12-25)
     * "accept #1", three times, each answered "my accept step did not run, say it once more". Accepting or declining
     * invitations by number, and a yes to "Should I send it?" under a laid-out invitation, are read here from the
     * person's words and done, whether or not the model's decision could be read. */
    if (emp.kind === "inbox" && !goAhead && idle()) {
      const pc = await import("./partnerCalendar");
      if (pc.usable(opts.organizationId, opts.userId)) {
        const said = opts.text.match(/^\s*(?:please\s+|ok(?:ay)?,?\s+|yes,?\s+)?(accept|decline|reject)\b(.*)$/i);
        if (said) {
          const which = invitesNamed(said[2], lastSaid, pc.listedCount(opts.organizationId));
          if (which.length) decision = { ...decision, action: "invite_answer", plan: "", target: which.join(", "), notes: /accept/i.test(said[1]) ? "accepted" : "declined" };
        } else if (yes && inviteAsked) decision = { ...decision, action: "invite_send", plan: "" };
      }
    }
    if (!unread && !goAhead && idle() && /\b(in|on) this (message|reply|turn)\b|\b(not|n't) (been |yet )?sent\b|\bnot sent yet\b|\bnothing (has been|was) sent\b|\bsend step\b|\bI(')?ll queue\b|"write it"|"send it" (once more|one more time|again)/i.test(decision.reply || "")) {
      console.warn(`[chat] ${emp.name}: said it could not act; asked again`);
      decision = await decide(`${base}\n\n(You can start any of your actions in this message. Any earlier line in this conversation that said you could not, or that told the person to ask again, was a fault, and it is fixed. Do what was asked now${myMail && sendWord ? ": choose write_email, with the address and everything the email should say taken from this conversation" : ""}.)`).catch(() => decision);
    }
    /* ASKED TO SEND AN EMAIL, AVERY SENDS ONE (2026-12-26)
     * "can you send a email to <address> wishing her a happy holiday season" was answered "Sending a holiday greeting
     * now", and then "I sent it": no action had been chosen, so nothing went out, and the owner was told it had. A
     * request that names an address and asks for an email is carried out from the person's words: written and shown,
     * and sent on their yes (or at once where the practice chose that). And an employee that says it is sending or has
     * sent with no action chosen is asked again; if it still chooses none, the person is told nothing was sent. */
    if (myMail && !goAhead && idle() && !unread) {
      const address = opts.text.match(/[^\s<>"',;()]+@[^\s<>"',;()]+\.[a-z]{2,}/i)?.[0];
      // Only a plain ask to send, write or draft something TO that address ("send an email to a@b.com ..."), never a question about one.
      const esc = (address ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const asks = !!address && !/^\s*(what|did|does|do|has|have|had|when|which|who|whose|where|why|how|show|is|are|was|were|any)\b/i.test(opts.text) && new RegExp(`\\b(send|write|draft|compose|shoot)\\b[^?]*\\bto\\s+\\S*${esc}|\\b(email|e-mail)\\s+${esc}`, "i").test(opts.text);
      if (address && asks) {
        decision = { ...decision, action: "write_email", plan: "", to: address, from: "", subject: "", message: opts.text };
      } else if (/\b(sending|i(')?ve sent|i sent|i have sent|went out|is on its way)\b/i.test(decision.reply || "") && !/^\s*(what|did|have|has|when|which|who|where|show)\b/i.test(opts.text)) {
        console.warn(`[chat] ${emp.name}: said it was sending with no action chosen; asked again`);
        decision = await decide(`${base}\n\n(You answered that you are sending or have sent something, but you chose no action, so nothing went out. Choose the action that does it now: write_email for a new email, with the address in "to" and what it should say in "message". If you truly cannot, choose "none" and say plainly that nothing was sent and what you need.)`).catch(() => decision);
        if (idle() && /\b(sending|i(')?ve sent|i sent|i have sent|went out)\b/i.test(decision.reply || "")) decision = { ...decision, reply: "Nothing was sent. Tell me the address it goes to and what it should say, and I will send it." };
      }
    }
    let sendNow = false;
    // The email shown in the chat goes as it stands: nothing is asked of the model, so nothing it gets wrong can stop it.
    let sendExact = false;
    let change = "";
    // One line for the log when the person says to send, so a send that does not happen can be traced. No content.
    if (mailbox && sendWord) console.log(`[chat] ${emp.name}: told to send; own mailbox ${myMail}, laid out ${mailbox.mailWaiting(opts.organizationId, opts.userId)}, chose ${decision.action || "none"}`);
    if (myMail && !goAhead && (sendWord || decision.action === "email_send")) {
      let waiting = mailbox!.mailWaiting(opts.organizationId, opts.userId);
      // A change to an email that is only in the conversation now (the server restarted since): it is laid out again first, so the change has something to change.
      if (!waiting && changeAsk && opts.userId) {
        const shown = draftedEmail(history);
        if (shown) {
          await mailbox!.chatLayOutMail(opts.organizationId, opts.userId, { to: shown.to, subject: shown.subject || "Hello", body: shown.body });
          waiting = true;
        }
      }
      const open = idle() || decision.action === "email_send";
      // A change asked for with the word to send: the email laid out is changed, then goes, whatever the model chose.
      // The same when the model chose to send on words that say more than "send it": those words are the change.
      if (waiting && (changeAsk || (moreThanSend && decision.action === "email_send"))) {
        decision.action = "email_send";
        change = changeAsk || opts.text.trim();
      }
      // With an email laid out for them, their word sends it, whatever the model chose.
      else if (open && waiting) decision.action = "email_send";
      else if (open) {
        /* THE EMAIL IS IN THE CONVERSATION, SO IT IS SENT FROM THERE (2026-12-25)
         * An owner said "send it" for an hour and each time was shown the same email and told the send step did
         * not run. Whether it sends cannot rest on the model choosing to: the last email shown in this chat (its To
         * and Subject lines and what follows) is taken as it stands and sent. */
        const shown = draftedEmail(history);
        if (shown) {
          decision = { ...decision, action: "write_email", plan: "", to: shown.to, from: "", subject: shown.subject || "Hello", message: shown.body };
          sendNow = true;
          sendExact = true;
          console.warn(`[chat] ${emp.name}: "send it" with nothing laid out; sending the email shown in this chat`);
        }
      }
      if (decision.action === "write_email" && sendWord) sendNow = true;
    }
    const quick = (list?: string[]) => (!scheduled && list?.length ? [choicesCard(list)] : []);
    // Something new and lasting: saved to the Brain so nobody has to be told twice.
    let learned = "";
    if (!scheduled && !goAhead && decision.remember_topic?.trim() && decision.remember_fact?.trim()) {
      const r = await learnFact(opts.organizationId, { topic: decision.remember_topic, fact: decision.remember_fact, category: decision.remember_category, who: opts.authorName, via: emp.name }).catch(() => null);
      if (r) learned = `\n\n${r.replaced ? "Updated the Brain" : "Saved to the Brain"} for the whole team: ${r.fact}`;
    }

    // The owner's own "submit it" or "send it" to Morgan or Taylor always runs the send, whatever the model chose.
    if ((emp.kind === "grants" || emp.kind === "speaking") && /^\s*(please\s+|ok,?\s+|yes,?\s+)?(submit|send)\b/i.test(opts.text) && (!decision.action || ["none", "apply", "check_status", "show_receipt"].includes(decision.action))) {
      const sendable = (await db.listApplications(opts.organizationId)).some((a) => a.employeeId === emp.id && ["ready", "approved"].includes(a.status));
      if (sendable) {
        decision.action = "approve";
        decision.target = decision.target || "";
      }
    }
    if (!decision.action || decision.action === "none" || !actions.includes(decision.action)) {
      /* A decision with no words in it (2026-11-14): an owner asked Avery to go through her email a second time and got
       * "Could you say a bit more about what you need?" because the model returned no reply, or named an action this
       * employee does not have. The request was clear, so the answer is written in plain sentences from the same
       * prompt; the question is kept only for when that comes back empty too. */
      let words = (decision.reply || "").trim();
      if (!words) {
        console.warn(`[chat] ${emp.name}: a decision came back with no reply${decision.action && decision.action !== "none" ? ` (action "${decision.action}" is not one of theirs)` : ""}; answering in plain sentences`);
        words = (await sayPlainly(base).catch(() => "")).trim();
      }
      return { user: userMsg, reply: await reply(`${words || "Could you say a bit more about what you need?"}${learned}`, quick(decision.choices)) };
    }
    const firstAsk = bigAsk(decision);
    if (firstAsk) {
      hrs.setPending(opts.organizationId, emp.id, decision, firstAsk);
      return { user: userMsg, reply: await reply(`${await hrs.askText(opts.organizationId, firstAsk)}${learned}`, quick(["Go ahead", "Not now"])) };
    }
    const ctx = { who: opts.authorName, files: sent.length ? sent : files, history, said: pasted ? pasted.words : opts.text, userId: opts.userId ?? null, visible, canAsk: !scheduled && !opts.forwarded, sendNow, sendExact, change };
    const doAt = Date.now();
    const result = await runAction(emp, decision, ctx);
    console.log(`[chat] ${emp.name}: turn ${Math.round((Date.now() - turnAt) / 100) / 10}s so far; thinking ${Math.round(thinkMs / 100) / 10}s in ${thinks} ${thinks === 1 ? "decision" : "decisions"}, ${decision.action || "no action"} ${Math.round((Date.now() - doAt) / 100) / 10}s`);
    /* WHAT WAS SENT IS SAID AS IT HAPPENED (2026-12-25)
     * An email went out and the person was then told "it is not sent yet, say send it once more": the send was one
     * step of a plan, and the summary written after it denied it. A send from the person's own mailbox or calendar
     * is reported in the server's own words, and nothing is written over it. Later steps never send on their own. */
    if (sendResult(decision, result)) return { user: userMsg, reply: await reply(`${result.text}${learned}`, result.cards, result.queries) };
    ctx.sendNow = false;
    ctx.sendExact = false;
    ctx.change = "";
    if (!decision.plan?.trim() && !result.answer) {
      const cards = [...result.cards, ...quick(result.choices ?? decision.choices)];
      return { user: userMsg, reply: await reply(`${result.text || decision.reply}${learned}`, cards, result.queries) };
    }

    // More than one step: each step's findings go back to the employee, who chooses the next step or sums up. Up to 5 steps.
    const steps: { d: Decision; r: ActionResult }[] = [{ d: decision, r: result }];
    let final: Decision | null = null;
    for (let i = 0; i < 4; i++) {
      const done = steps.map((s, n) => `Step ${n + 1}: ${s.d.action} (${stepFields(s.d)}). Result: ${s.r.text || "done"}${s.r.facts ? `\nWhat it found:\n${s.r.facts}` : ""}`).join("\n\n");
      const stepPrompt = `${base}\n\nYou are part way through this request. Your plan after the last step was: ${steps[steps.length - 1].d.plan || "finish up"}.\n${done}\n\nChoose the next action, or "none" when the request is done or you need the person. With "none", "reply" is the whole message the person sees: what you did, what you decided and why, and anything from the results they still need to do (a button to press). Never repeat a step that already ran.`;
      let next: Decision;
      try {
        next = await decide(stepPrompt);
      } catch (err) {
        if (!unreadable(err)) throw err;
        console.warn(`[chat] ${emp.name}: a step's decision could not be read; summing up in plain sentences`);
        final = { ...steps[steps.length - 1].d, action: "none", plan: "", choices: [], reply: await sayPlainly(`${base}\n\nYou have finished reading for this request.\n${done}\n\nWrite the whole answer the person sees now.`) };
        break;
      }
      // A step chosen again with the same fields would loop: the steps so far speak for themselves.
      if (steps.some((s) => s.d.action === next.action && stepFields(s.d) === stepFields(next))) break;
      const nextAsk = bigAsk(next);
      if (nextAsk) {
        hrs.setPending(opts.organizationId, emp.id, next, nextAsk);
        final = { ...next, action: "none", reply: `${steps.map((x) => x.r.text).filter((t) => t?.trim()).join("\n\n")}\n\n${await hrs.askText(opts.organizationId, nextAsk)}`.trim(), choices: ["Go ahead", "Not now"] };
        break;
      }
      if (!next.action || next.action === "none" || !actions.includes(next.action)) {
        final = next;
        break;
      }
      steps.push({ d: next, r: await runAction(emp, next, ctx) });
      // A send in a later step ends the request too, in the server's own words.
      if (sendResult(next, steps[steps.length - 1].r)) { final = null; break; }
    }
    // Lookup steps stay out of the reply once a later step used what they found; the summary (or the last step) speaks.
    const shown = steps.filter((s, n) => !(s.r.quiet && (n < steps.length - 1 || final?.reply?.trim())));
    const text = final?.reply?.trim() || shown.map((s) => s.r.text || s.d.reply).filter((t) => t.trim()).join("\n\n");
    const last = steps[steps.length - 1];
    // The same meeting or document can come back from several steps: show each once, in its latest state.
    const all = shown.flatMap((s) => s.r.cards);
    const once = all.filter((c, i) => c.type === "choices" || !all.slice(i + 1).some((x) => x.type === c.type && x.id === c.id));
    const cards = [...once, ...quick(final?.choices ?? last.r.choices ?? last.d.choices)];
    return { user: userMsg, reply: await reply(`${text || last.d.reply}${learned}`, cards, steps.flatMap((s) => s.r.queries)) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[chat] ${emp.name} failed:`, message);
    return { user: userMsg, reply: await reply(`I couldn't do that. ${message}`) };
  }
  }
}


/** What a job of 3 work hours or more uses, for the question asked before it starts; null for smaller jobs. */
export function bigJobText(kind: string, action: string | undefined) {
  switch (action) {
    case "apply":
      return kind === "grants" ? "a full grant application uses 8 work hours (a pitch or accelerator application uses 3)" : "a full application uses 3 work hours";
    case "make_avatar":
      return "a talking video uses 8 work hours for each minute (16 in Pro quality)";
    case "make_video":
      return "a video uses 8 work hours for each minute of video (4 for 30 seconds)";
    case "audit_workflows":
      return "reading your workflows uses 1 work hour for each one I open";
    default:
      return null;
  }
}

/** Reese's work from chat: the brief becomes a campaign; approvals, notes and rewrites move the open set along. */
async function adsAction(emp: AIEmployee, d: Decision, me: { id: number; name: string }): Promise<ActionResult> {
  const ads = await import("./ads");
  const org = emp.organizationId;
  const none = { cards: [] as ChatCard[], queries: [] as string[] };
  const current = ads.currentCampaign(org);
  const platformNamed = (text: string) => ads.platformFromWords(text).filter((p) => !/\b(all|every)\b/i.test(text))[0] ?? null;
  const openSet = (c: import("../db").AdCampaignRow | null, named: string) => {
    if (!c) return null;
    const p = platformNamed(named) ?? (c.currentPlatform as import("../../drizzle/schema").AdPlatform | null);
    const sets = db.ads.sets(c.id).filter((s) => s.status !== "replaced");
    return (p ? sets.filter((s) => s.platform === p).slice(-1)[0] : null) ?? sets.filter((s) => s.status === "review").slice(-1)[0] ?? null;
  };
  switch (d.action) {
    case "ads_campaign": {
      const platforms = ads.platformFromWords(d.notes || "all");
      const budgetCents = Math.round((Number(d.count) || 0) * 100);
      const c = await ads.createCampaign(org, me, {
        name: d.title || d.goal || "New campaign",
        goal: d.goal,
        audience: d.target,
        page: d.url,
        platforms: platforms.length ? platforms : ads.ORDER,
        budgetCents,
        startDate: ads.dateIn(d.date),
        endDate: ads.dateIn(d.time),
      }, { quiet: true });
      const v = ads.campaignView(c);
      const left = v.rows.filter((r) => r.leftOut);
      const text = `Here is the split for ${v.budget}${v.days ? ` over ${v.days} days` : ""}.${left.length ? ` ${left.map((r) => r.name).join(" and ")} ${left.length === 1 ? "is" : "are"} left out: ${(v.leftOutWhy || "they reach neighbors, not this audience").replace(/\.$/, "")}.` : ""} Use it, change it, or split it evenly, and I start writing.`;
      return { text, cards: [{ type: "ad_budget", id: c.id, title: c.name }], queries: [] };
    }
    case "ads_note": {
      if (!current) return { text: "There's no campaign open yet. Tell me the goal, who it's for, the page and the budget and I'll start one.", ...none };
      ads.addNote(org, current.id, d.notes);
      const names = ads.platformsOf(current).map((p) => ads.PLATFORM[p].name);
      return { text: `Noted for the rest of the set: ${d.notes.trim().replace(/\.$/, "")}. It applies to every platform I write from here${names.length ? "" : ""}.`, ...none };
    }
    case "ads_rewrite": {
      const s = openSet(current, d.target);
      if (!s || !current) return { text: "There's no set in front of you to rewrite right now.", ...none };
      await ads.rewriteSet(org, me, s.id, d.notes);
      return { text: `Writing another ${ads.PLATFORM[s.platform].name} version${d.notes.trim() ? ` with that in mind` : ""}. It lands here in a moment.`, ...none };
    }
    case "ads_approve": {
      const s = openSet(current, d.target);
      if (!s || !current) return { text: "Nothing is waiting for your approval right now.", ...none };
      if (s.status !== "review") return { text: `The ${ads.PLATFORM[s.platform].name} set is already ${s.status}.`, ...none };
      await ads.approveSet(org, me, s.id);
      return { text: `${ads.PLATFORM[s.platform].name} approved.`, ...none };
    }
    case "ads_skip": {
      const s = openSet(current, d.target);
      if (!s || !current) return { text: "Nothing is waiting right now.", ...none };
      if (s.status !== "review") return { text: `The ${ads.PLATFORM[s.platform].name} set is already ${s.status}.`, ...none };
      await ads.skipSet(org, me, s.id);
      return { text: `${ads.PLATFORM[s.platform].name} skipped.`, ...none };
    }
    case "ads_platform": {
      const p = platformNamed(d.target);
      if (!p || !current) return { text: "Which platform, and for which campaign?", ...none };
      await ads.writePlatform(org, current.id, p);
      return { text: `Writing ${ads.PLATFORM[p].name} for ${current.name} now.`, ...none };
    }
    case "ads_status": {
      const all = db.ads.campaigns(org);
      if (!all.length) return { text: "No campaigns yet. Tell me the goal, who it's for, the page and the budget and I'll start one.", ...none };
      const lines = all.slice(0, 6).map((c) => {
        const v = ads.campaignView(c);
        const waiting = v.rows.find((r) => r.set?.status === "review");
        return `${v.name}: ${v.counts.approved} of ${v.counts.platforms} approved${waiting ? `, ${waiting.name} waiting for you` : v.status === "writing" ? ", writing" : v.status === "budget" ? ", the split waits for you" : v.status === "done" ? ", finished" : ""}.`;
      });
      return { text: lines.join("\n"), ...none };
    }
  }
  return { text: d.reply, ...none };
}

/** Projects and Goals from chat, for every employee. */
async function projectsAction(emp: AIEmployee, d: Decision, who: string, visible: "all" | (number | null)[] = "all"): Promise<ActionResult> {
  const org = emp.organizationId;
  const pj = await import("../work/projects");
  const g = await import("../work/goals");
  const by = { type: "employee" as const, id: emp.id, name: emp.name };
  // An employee sees the lists that aren't private, and private ones shared with it.
  const me = { kind: "employee" as const, employeeId: emp.id, name: emp.name };
  const people = await g.owners(org);
  const findOwner = (name: string) => {
    const n = name.trim().toLowerCase();
    if (!n) return null;
    if (n === "me" || n === "myself") return people.find((p) => p.type === "employee" && p.id === emp.id) ?? null;
    return people.find((p) => p.name.toLowerCase() === n) ?? people.find((p) => p.name.toLowerCase().split(/\s+/)[0] === n.split(/\s+/)[0]) ?? null;
  };
  const fmt = (ymd: string) => g.fmtDay(ymd);
  try {
    const statusNamed = (list: { statuses: string }, want: string) => {
      const w = want.trim().toLowerCase();
      const st = pj.statusesOf(list);
      if (!w) return null;
      if (/^(done|complete|completed|close|closed|finished)$/.test(w)) return st.find((x) => x.type === "done") ?? st.find((x) => x.type === "closed") ?? null;
      if (/^(open|reopen|to do|todo|not started)$/.test(w)) return st.find((x) => x.type === "open") ?? st[0] ?? null;
      return st.find((x) => x.name === w) ?? st.find((x) => x.name.includes(w)) ?? null;
    };
    const today = g.todayYmd(await g.zoneOf(org));
    if (d.action === "task_due") {
      const days = Number(d.count) || 7;
      const by = pj.addDaysYmd(today, days);
      const list = pj.find(org, { who: d.target, dueBy: by }, me).filter((t) => t.due !== "no due date");
      if (!list.length) return { text: `Nothing is due in Projects${d.target ? ` for ${d.target}` : ""} in the next ${days} days.`, cards: [], queries: [] };
      const late = list.filter((t) => (db.work.tasks.get(org, t.id)?.dueDate ?? "9999") < today);
      const order = [...late, ...list.filter((t) => !late.includes(t))];
      return {
        text: `${list.length} open task${list.length === 1 ? "" : "s"} in Projects${d.target ? ` for ${d.target}` : ""} due in the next ${days} days${late.length ? `, ${late.length} overdue` : ""}:\n${order.slice(0, 15).map((t) => `- ${t.name} (${t.assignees.join(", ") || "no one assigned"}, ${late.includes(t) ? "overdue since " : "due "}${t.due}, ${t.list})`).join("\n")}${list.length > 15 ? `\nand ${list.length - 15} more in Projects.` : ""}`,
        cards: [],
        queries: [],
        choices: late.length ? ["Remind them", "Add a task", "Just the overdue ones"] : ["Add a task", "Look 2 weeks ahead"],
      };
    }
    if (d.action === "task_lists") {
      const acc = await import("../work/pjAccess");
      const lists = acc.visibleLists(org, me).map((x) => x.list);
      const folders = db.work.folders.all(org);
      if (!lists.length) return { text: "Projects is empty so far. Say what to add and I'll make the first list.", cards: [], queries: [] };
      const byFolder = new Map<string, string[]>();
      for (const f of folders) if (lists.some((l) => l.folderId === f.id)) byFolder.set(f.name, []);
      for (const l of lists) {
        const f = folders.find((x) => x.id === l.folderId)?.name ?? "No folder";
        byFolder.set(f, [...(byFolder.get(f) ?? []), l.name]);
      }
      return { text: `Here's Projects:\n${Array.from(byFolder.entries()).map(([f, ls]) => `- ${f}: ${ls.join(", ")}`).join("\n")}`, cards: [], queries: [], choices: ["What's due this week?", "Add a task"] };
    }
    if (d.action === "task_bulk") {
      const goal = d.goal.trim().toLowerCase();
      const overdue = goal === "overdue" || (!goal && !d.target.trim() && !d.to.trim());
      const dueBefore = /^\d{4}-\d{2}-\d{2}$/.test(goal) ? goal : overdue ? pj.addDaysYmd(today, -1) : undefined;
      const status = d.focus.trim();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : "";
      if (!status && !date) return { text: "What should I change on them: mark them done, or move the due date?", cards: [], queries: [], choices: ["Mark them done", "Move to next Friday"] };
      const hits = pj.find(org, { words: d.target, who: d.to, dueBy: dueBefore }, me).filter((t) => !dueBefore || t.due !== "no due date").slice(0, 500);
      if (!hits.length) return { text: `I didn't find any open tasks in Projects that fit${overdue ? " and are past due" : ""}.`, cards: [], queries: [] };
      const closing = /^(done|complete|completed|close|closed|finished)$/i.test(status);
      const changed: number[] = [];
      const failed: string[] = [];
      for (const h of hits) {
        const t = db.work.tasks.get(org, h.id);
        if (!t) continue;
        const list = db.work.lists.get(org, t.listId)!;
        const patch: Parameters<typeof pj.updateTask>[2] = {};
        if (status) {
          const st = statusNamed(list, status);
          if (!st) {
            failed.push(`${t.name} (${list.name} has no "${status}" status)`);
            continue;
          }
          patch.status = st.name;
        }
        if (date) patch.dueDate = date;
        await pj.updateTask(org, t.id, patch, by, { quiet: true });
        changed.push(t.id);
      }
      const what = [status ? (closing ? "closed" : `set to ${status}`) : "", date ? `moved to ${fmt(date)}` : ""].filter(Boolean).join(" and ");
      const lines = [`Done: ${what} ${changed.length} ${overdue ? "overdue " : ""}task${changed.length === 1 ? "" : "s"} in Projects.`];
      if (failed.length) lines.push(`${failed.length} didn't change:\n${failed.slice(0, 8).map((f) => `- ${f}`).join("\n")}`);
      const cards: ChatCard[] = closing && changed.length ? [{ ...choicesCard(["Reopen them", "What's still open?"]), undo: changed.map(String) }] : [choicesCard(["What's still open?"])];
      return { text: lines.join("\n\n"), cards, queries: [] };
    }
    if (d.action === "task_undo") {
      const last = (await db.listChatMessages(org, emp.id, 40, visible)).reverse().find((m) => m.role === "employee" && parseList<ChatCard>(m.cards).some((c) => c.undo?.length));
      const ids = last ? parseList<ChatCard>(last.cards).find((c) => c.undo?.length)!.undo!.map(Number) : [];
      if (!ids.length) return { text: "I don't have a recent batch of closed tasks to reopen.", cards: [], queries: [] };
      let n = 0;
      for (const id of ids) {
        const t = db.work.tasks.get(org, id);
        if (!t) continue;
        const st = statusNamed(db.work.lists.get(org, t.listId)!, "open");
        if (!st) continue;
        await pj.updateTask(org, t.id, { status: st.name }, by, { quiet: true });
        n++;
      }
      return { text: `Reopened ${n} task${n === 1 ? "" : "s"} in Projects.`, cards: [], queries: [] };
    }
    if (d.action === "task_find") {
      const list = pj.find(org, { words: d.target, who: d.to, dueBy: /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : undefined, includeDone: d.focus.toLowerCase() === "all" }, me);
      if (!list.length) return { text: "I didn't find any tasks like that in Projects.", cards: [], queries: [] };
      return { text: `${list.length} task${list.length === 1 ? "" : "s"} in Projects:\n${list.slice(0, 20).map((t) => `- ${t.name} (${t.list}; ${t.assignees.join(", ") || "no one assigned"}; ${t.status}; due ${t.due})`).join("\n")}`, cards: [], queries: [] };
    }
    if (d.action === "task_add") {
      if (!d.title.trim()) return { text: "What should the task say?", cards: [], queries: [] };
      const acc = await import("../work/pjAccess");
      let list = pj.listNamed(org, d.page, me) ?? acc.visibleLists(org, me).map((x) => x.list).sort((a, b) => b.id - a.id)[0] ?? null;
      if (!list) list = pj.saveList(org, { name: "Tasks", folderId: null });
      const o = findOwner(d.to);
      const t = await pj.createTask(org, { listId: list.id, name: d.title, description: d.notes, dueDate: /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null, assignees: o ? [{ type: o.type, id: o.id, name: o.name }] : [] }, by);
      return { text: `Added "${t.name}" to ${list.name} in Projects${o ? ` for ${o.name}` : ""}${t.dueDate ? `, due ${fmt(t.dueDate)}` : ""}.${d.to && !o ? ` I couldn't find ${d.to} on the team, so it's unassigned.` : ""}`, cards: [], queries: [] };
    }
    if (d.action === "task_change") {
      const hits = pj.find(org, { words: d.target, includeDone: true }, me);
      if (!hits.length) return { text: `I couldn't find a task like "${d.target}" in Projects.`, cards: [], queries: [] };
      if (hits.length > 1 && !hits.some((h) => h.name.toLowerCase() === d.target.toLowerCase())) return { text: `Which one?\n${hits.slice(0, 8).map((h) => `- ${h.name} (${h.list})`).join("\n")}`, cards: [], queries: [] };
      const hit = hits.find((h) => h.name.toLowerCase() === d.target.toLowerCase()) ?? hits[0];
      const t = db.work.tasks.get(org, hit.id)!;
      const list = db.work.lists.get(org, t.listId)!;
      const patch: Parameters<typeof pj.updateTask>[2] = {};
      if (d.focus.trim()) {
        const want = d.focus.trim().toLowerCase();
        const st = pj.statusesOf(list);
        const s = st.find((x) => x.name === want) ?? (/done|complete|finish/.test(want) ? st.find((x) => x.type === "done") : null) ?? st.find((x) => x.name.includes(want));
        if (!s) return { text: `${list.name} has these statuses: ${st.map((x) => x.name).join(", ")}. Which one?`, cards: [], queries: [] };
        patch.status = s.name;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(d.date)) patch.dueDate = d.date;
      if (d.to.trim()) {
        const o = findOwner(d.to);
        if (!o) return { text: `I couldn't find ${d.to} on the team.`, cards: [], queries: [] };
        const cur = pj.parse<{ type: "user" | "employee" | "name"; id: number; name: string }[]>(t.assignees, []);
        if (!cur.some((a) => a.type === o.type && a.id === o.id)) patch.assignees = [...cur, { type: o.type, id: o.id, name: o.name }];
      }
      await pj.updateTask(org, t.id, patch, by);
      if (d.notes.trim()) await pj.comment(org, t.id, d.notes, by);
      const said = [patch.status && `moved it to ${patch.status}`, patch.dueDate && `set the due date to ${fmt(patch.dueDate)}`, patch.assignees && `assigned ${d.to}`, d.notes.trim() && "added your comment"].filter(Boolean);
      return { text: `Done: "${t.name}"${said.length ? `, ${said.join(", ")}` : ""}.`, cards: [], queries: [] };
    }
    // goal_update
    const goals = db.work.goals.all(org).filter((x) => x.state === "active");
    const words = d.target.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const goal = goals.find((x) => x.title.toLowerCase() === d.target.toLowerCase()) ?? goals.find((x) => words.length > 0 && words.every((w) => x.title.toLowerCase().includes(w))) ?? goals.find((x) => words.some((w) => x.title.toLowerCase().includes(w)));
    if (!goal) return { text: goals.length ? `Which goal? ${goals.slice(0, 8).map((x) => x.title).join("; ")}.` : "There are no goals on the Goals page yet.", cards: [], queries: [] };
    const status = (["on", "risk", "off"] as const).find((x) => x === d.focus.trim().toLowerCase()) ?? null;
    g.addUpdate(org, goal.id, { authorType: "employee", authorId: emp.id, authorName: emp.name, status, body: d.notes || d.reply || `Update from ${who}` });
    const main = db.work.targets.where(org, "goalId", goal.id).find((x) => x.kind === "number" || x.kind === "currency");
    const n = d.count ?? 0;
    if (main && n > 0) g.setTargetValue(org, main.id, n);
    return { text: `Posted the update on "${goal.title}"${main && n > 0 ? ` and set ${main.name} to ${n.toLocaleString("en-US")}` : ""}.`, cards: [], queries: [] };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), cards: [], queries: [] };
  }
}
