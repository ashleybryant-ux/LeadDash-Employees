/**
 * Every setting the server reads, in one place. Values come from .env on the
 * server (never committed). See .env.example for the full list.
 */
const list = (value: string | undefined) =>
  (value || "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

export const ENV = {
  isProduction: process.env.NODE_ENV === "production",
  port: parseInt(process.env.PORT || "4100", 10),
  /** Public address of the app, used in sign-in emails. */
  appUrl: (process.env.APP_URL || "http://localhost:4100").replace(/\/+$/, ""),

  // Storage
  databasePath: process.env.DATABASE_PATH || "./data/employees.db",
  uploadsDir: process.env.UPLOADS_DIR || "./data/uploads",

  // Sign-in
  /** Emails that are LeadDash staff (support access to every workspace). */
  adminEmails: list(process.env.ADMIN_EMAILS),
  sessionDays: parseInt(process.env.SESSION_DAYS || "14", 10),

  // Email (Amazon SES, same account as LeadDash EHR)
  sesRegion: process.env.SES_REGION || "us-east-1",
  emailFrom: process.env.EMAIL_FROM || "LeadDash Employees <noreply@leaddash.io>",
  emailReplyTo: process.env.EMAIL_REPLY_TO || "info@leaddash.io",

  // AI
  /** AssemblyAI LLM Gateway key (same key DashNotes uses). Used for all writing. */
  assemblyAiKey: process.env.ASSEMBLYAI_API_KEY || "",
  /** Groq (2026-10-17): the cheapest captions, Whisper at $0.04 an hour. Never for a healthcare practice (no BAA). */
  groqKey: process.env.GROQ_API_KEY || "",
  llmGatewayUrl: process.env.LLM_GATEWAY_URL || "https://llm-gateway.assemblyai.com/v1/chat/completions",
  llmModel: process.env.LLM_MODEL || "claude-sonnet-4-6",
  /**
   * What it costs to run the employees (2026-12-25). The owner, reading the bill: "the most expensive models are
   * being used to do simple stuff." Input was 88% of the cost, and every message sent the same instructions again
   * at full price. Two settings:
   * - LLM_CACHE (on unless "off"): the part of an employee's instructions that is the same from one message to the
   *   next is marked to be cached on the gateway, so it is billed at a fraction after the first call.
   * - LLM_SMALL_MODEL: small routine jobs (sorting one email, reading an invitation) run on this smaller model on
   *   the gateway, under the same BAA. "off" keeps them on LLM_MODEL. A model the gateway refuses falls back to
   *   LLM_MODEL, so a wrong name here never stops the work.
   */
  /**
   * When a model declines to answer (2026-12-25). The server's log, read at last: every one of Avery's decisions
   * that evening came back from claude-sonnet-5-5 with finish "refusal" and no text. That is the AI provider's own
   * safety system declining the request, not a fault in the answer, and asking the same model again gets the same
   * refusal. A refused request goes to the next model instead: LLM_MODEL, then claude-sonnet-4-6, then
   * LLM_REFUSAL_MODEL if one is named (any model on the gateway, another provider's included).
   */
  llmRefusalModel: (process.env.LLM_REFUSAL_MODEL || "").trim(),
  llmCache: (process.env.LLM_CACHE || "on").toLowerCase() !== "off",
  llmSmallModel: (process.env.LLM_SMALL_MODEL ?? "claude-haiku-5-5").trim().toLowerCase() === "off" ? "" : (process.env.LLM_SMALL_MODEL || "claude-haiku-5-5").trim(),
  /**
   * Thinking for chats that carry client information (2026-11-14). Those chats
   * may not use the direct reasoning route until that provider's BAA is signed,
   * so a practice's employees answered without thinking the request through.
   * The gateway (under a signed BAA) offers the same reasoning models, so a
   * decision an employee makes in conversation runs there on this model with
   * reasoning on. LLM_REASONING=off turns it off; CHAT_EFFORT sets how hard it thinks.
   */
  llmReasoning: (process.env.LLM_REASONING || "on").toLowerCase() !== "off",
  llmReasonModel: process.env.LLM_REASON_MODEL || "claude-sonnet-5-5",
  /**
   * Who runs web searches (grants, speaking events, video trends, license
   * checks): "anthropic" (the default: the Anthropic key, its web search tool)
   * or "openai" (the OpenAI key, Responses API web search tool). No search
   * carries client information on either; OpenAI's web search sits outside
   * its BAA, Anthropic's is HIPAA eligible once a BAA is in place.
   */
  searchProvider: (process.env.SEARCH_PROVIDER || "anthropic").toLowerCase() === "openai" ? "openai" : "anthropic",
  openAiSearchModel: process.env.OPENAI_SEARCH_MODEL || "gpt-6.1-sol",
  /**
   * Anthropic is not called directly unless this is "on" (2026-12-23, the
   * owner's decision: "dont use anthropic. use assembly"). With it off, the
   * Anthropic key is never sent anywhere, even when one is set: decisions,
   * browser steps, playbooks and photo reading run on the AssemblyAI gateway,
   * and web search runs on Google results read by the gateway.
   */
  anthropicDirect: (process.env.ANTHROPIC_DIRECT || "off").toLowerCase() === "on",
  /** Anthropic key: used only when ANTHROPIC_DIRECT=on. */
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  /** Needed only for a personal key (sk-ant-usr-) that is not scoped to one workspace. Looks like wrkspc_... */
  anthropicWorkspaceId: process.env.ANTHROPIC_WORKSPACE_ID || "",
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
  /**
   * Chat decisions (what the person means, which step comes next) run on this
   * model with thinking on, through the Anthropic key, whenever no client
   * information can be in the message. CHAT_REASONING=off sends them all to
   * the gateway instead. CHAT_EFFORT is low, medium or high.
   */
  chatReasoning: (process.env.CHAT_REASONING || "on").toLowerCase() !== "off",
  chatModel: process.env.CHAT_MODEL || process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
  chatEffort: (["low", "medium", "high"].includes((process.env.CHAT_EFFORT || "").toLowerCase()) ? process.env.CHAT_EFFORT!.toLowerCase() : "medium") as "low" | "medium" | "high",
  /**
   * Browser steps (which button to press next on a page) run on this smaller model through the
   * Anthropic key when the task carries no client information; BROWSER_MODEL=off keeps them on the
   * gateway. Planning and writing never use it.
   */
  browserModel: (process.env.BROWSER_MODEL ?? "claude-haiku-4-5").trim().toLowerCase() === "off" ? "" : (process.env.BROWSER_MODEL || "claude-haiku-4-5").trim(),
  searchMaxUses: parseInt(process.env.SEARCH_MAX_USES || "6", 10),
  /** Serper.dev key: Google results for opportunity searches, alongside Anthropic's web search. */
  serperKey: process.env.SERPER_API_KEY || "",
  /** Most one "find" request may spend on web searches, in dollars, across its rounds. */
  searchBudgetUsd: parseFloat(process.env.SEARCH_BUDGET_USD || "2"),
  /** ElevenLabs key: when set, huddle voices come from ElevenLabs instead of OpenAI. */
  elevenLabsKey: process.env.ELEVENLABS_API_KEY || "",
  /** fal.ai: pay-per-second video models (Kling talking avatar) for Elena. */
  falKey: process.env.FAL_KEY || "",
  /** Pexels: free licensed stock video for Elena's scenes. Without it she uses the b-roll library and new AI clips. */
  pexelsKey: process.env.PEXELS_API_KEY || "",
  /** Pixabay: free stock video for Elena's scenes (used when Pexels has nothing or isn't set up). */
  pixabayKey: process.env.PIXABAY_API_KEY || "",
  /** GitHub fine-grained token for Kai: issues, pull requests and contents on the owner's repos. */
  githubToken: process.env.GITHUB_TOKEN || "",
  elevenLabsModel: process.env.ELEVENLABS_MODEL || "eleven_flash_v2_5",
  /** Shared with the LeadDash EHR server: signs the sign-in pass a practice opens this app with, and the roster calls the EHR's agency screen makes. */
  ehrLinkSecret: process.env.EHR_LINK_SECRET || "",
  /** Content Studio video storage (S3). Without a bucket, uploads say storage is not set up. Read each time so tests can set them. */
  get studioBucket() {
    return (process.env.CONTENT_STUDIO_BUCKET || "").trim();
  },
  get studioRegion() {
    return (process.env.CONTENT_STUDIO_REGION || process.env.AWS_REGION || "us-east-1").trim();
  },
  /** AI Video Studio: what a member may spend on making videos each month, in cents (default $50). */
  get studioAiMonthlyCents() {
    const n = Number(process.env.STUDIO_AI_MONTHLY_CENTS);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 5000;
  },
  /** AI Video Studio's own LeadDash platform app (Social Planner posting), authorized once at the agency. */
  get studioPlatformClientId() {
    return (process.env.STUDIO_PLATFORM_CLIENT_ID || "").trim();
  },
  get studioPlatformClientSecret() {
    return (process.env.STUDIO_PLATFORM_CLIENT_SECRET || "").trim();
  },
  /** OpenAI key: images, voices when ElevenLabs is not set, and web search when SEARCH_PROVIDER=openai. */
  openAiKey: process.env.OPENAI_API_KEY || "",
  /** LeadDash voices: the Kokoro speech server on this box (OpenAI-style /v1/audio/speech), e.g. http://127.0.0.1:8880/v1. Read each time so tests can set it. */
  get localTtsUrl() {
    return (process.env.LOCAL_TTS_URL || "").trim().replace(/\/+$/, "");
  },
  /** The LeadDash EHR demo's team code (demo.leaddash.io/?team=<code>): Simone's browser skips the demo's sign-up card with it. Read each time so tests can set it. */
  get ehrDemoTeamCode() {
    return (process.env.EHR_DEMO_TEAM_CODE || "").trim();
  },
  imageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2",

  // Card payments for extra work hours (Stripe Checkout). The webhook adds the hours once Stripe says it's paid.
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",

  // Push notifications (Web Push). Generate once with: npx web-push generate-vapid-keys
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || "",
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || "",
  vapidSubject: process.env.VAPID_SUBJECT || "mailto:info@leaddash.io",

  // BidPrime
  /**
   * Days Morgan's automatic BidPrime check runs, as weekday names ("Mon", or "Mon,Thu").
   * Empty runs it every day. "Check BidPrime" in her chat works on any day either way.
   */
  bidprimeDays: process.env.BIDPRIME_DAYS || "",

  // Hiring checks
  /** SAM.gov public API key (free, from a SAM.gov account). Used for the exclusion check. */
  samApiKey: process.env.SAM_API_KEY || "",
  /** Frappe HR (LeadDash's own server): job openings go there on Publish and its applicants come back. All three set, or it is off. */
  frappeUrl: (process.env.FRAPPE_URL || "").replace(/\/+$/, ""),
  frappeApiKey: process.env.FRAPPE_API_KEY || "",
  frappeApiSecret: process.env.FRAPPE_API_SECRET || "",

  // Secrets at rest
  /** 32-byte key, base64 or hex. Encrypts connection secrets in the database. */
  secretsKey: process.env.SECRETS_KEY || "",

  // Full Caseload Playbook (The Business of Healing webinar gift). Business data only, never client information.
  /** The LeadDash platform webhook posts to /api/playbook/hook/<this secret>. Empty turns the playbook off. */
  playbookSecret: process.env.PLAYBOOK_WEBHOOK_SECRET || "",
  /** Private integration token for the LeadDash sub-account (contacts read and write, custom fields read). */
  playbookPlatformToken: process.env.PLAYBOOK_PLATFORM_TOKEN || "",
  playbookLocationId: process.env.PLAYBOOK_LOCATION_ID || "lPJufECTAGI93EJaq84R",
  /** The cheapest model that writes it well; checked 2026-10-29 at $0.10 in / $0.50 out per million tokens. */
  playbookModel: process.env.PLAYBOOK_MODEL || "claude-haiku-5-5",
  /** The webinar checkout (shown until midnight Central on the webinar night) and the registration page (after). */
  playbookCheckoutUrl: process.env.PLAYBOOK_CHECKOUT_URL || "",
  playbookRegisterUrl: process.env.PLAYBOOK_REGISTER_URL || "https://leaddash.io/webinar",
  /** Most playbooks made in one hour, so a flood of form posts can't run up the AI bill. */
  playbookMaxPerHour: parseInt(process.env.PLAYBOOK_MAX_PER_HOUR || "150", 10),
};
