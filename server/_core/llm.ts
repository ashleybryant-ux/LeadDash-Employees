import { TRPCError } from "@trpc/server";
import { ENV } from "./env";
import { carriesClientInfo } from "./baa";
import { SEARCH_PRICE, recordSearch, recordTokens, tokenCost } from "../usage";

/**
 * Two routes to the model:
 *
 * 1. Writing (drafts, proposals, posts, replies) goes through the AssemblyAI
 *    LLM Gateway: the same key, endpoint and BAA DashNotes already uses. It is
 *    OpenAI-compatible and supports JSON-schema structured output.
 *
 * 2. Finding things on the web (grants, speaking events, video trends) needs a
 *    server-side web search tool. SEARCH_PROVIDER picks OpenAI's (the default,
 *    Responses API) or Anthropic's. Nothing from a client chart is ever sent
 *    on this route.
 */

/** A setup problem, not a crash: shown to the person as-is. */
export class AiNotConfiguredError extends TRPCError {
  constructor(message: string) {
    super({ code: "PRECONDITION_FAILED", message });
  }
}

export type JsonSchema = Record<string, unknown>;

type GatewayMessage = { role: "system" | "user" | "assistant"; content: string; cache_control?: { type: "ephemeral" } };

/**
 * Prompt caching: everything before this mark in a system prompt (the handbook,
 * playbook, rules, guidelines and Brain) is the same from one message to the
 * next, so Anthropic keeps it cached and reads it back at a tenth of the price.
 * The task and passages after the mark change every time. Routes without
 * caching just see a paragraph break.
 */
export const CACHE_MARK = "\n\n<<cache>>\n\n";
const plainSystem = (system: string) => system.split(CACHE_MARK).join("\n\n");
/**
 * The same split for the gateway (2026-12-25). Claude there caches only what is marked: cache_control on the
 * system message (AssemblyAI's documented shape, one system message). So everything before the last mark is the
 * system message, marked; what changes with each message (who is asking, the time, the facts, the passages) leads
 * the user message instead, where it costs the same and breaks no cache. Other providers ignore the mark.
 * A prompt with no mark, or caching turned off or refused, goes as it always did.
 */
let gatewayCacheOffUntil = 0;
let lastGateway: Record<string, unknown> = {};
/** The provider's safety system declined the last request: nothing was written, or what was written was cut off. */
const refused = () => lastGateway.finish === "refusal";
/** Models that declined a structured request lately, and until when they are passed over. */
const declinedUntil = new Map<string, number>();
/**
 * The live log, 2026-12-26: the reasoning model declined every chat_decision, with no reason given, while the next
 * model answered the same request. Turning reasoning off for ten minutes meant one paid, declined try every ten
 * minutes, and switched it off for kinds of request it had never declined. A decline is now remembered for that kind
 * of request alone, for a day, so chat goes straight to the model that answers and other work keeps its thinking.
 */
const reasonDeclinedUntil = new Map<string, number>();
const notJson = (schema: string, n: number) => console.warn(`[ai] answer ${n} for ${schema} was not JSON: ${JSON.stringify(lastGateway)}`);
export function gatewayMessages(system: string, prompt: string): GatewayMessage[] {
  const parts = system.split(CACHE_MARK);
  if (!ENV.llmCache || parts.length < 2 || Date.now() < gatewayCacheOffUntil) return [{ role: "system", content: plainSystem(system) }, { role: "user", content: prompt }];
  const changing = parts[parts.length - 1].trim();
  return [
    { role: "system", content: parts.slice(0, -1).join("\n\n"), cache_control: { type: "ephemeral" } },
    { role: "user", content: changing ? `${changing}\n\n${prompt}` : prompt },
  ];
}
/** The same messages with nothing marked, for a gateway that refused the mark. */
const unmarked = (messages: GatewayMessage[]) => messages.map(({ cache_control: _c, ...m }) => m);
/** For tests: forget a remembered refusal. */
export function resetGatewayCache() { gatewayCacheOffUntil = 0; smallModelOffUntil = 0; declinedUntil.clear(); reasonDeclinedUntil.clear(); lastGateway = {}; }
let smallModelOffUntil = 0;

/** The system prompt as Anthropic blocks, with the cached part marked. */
export function cachedSystem(system: string): string | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }[] {
  const i = system.indexOf(CACHE_MARK);
  if (i < 0) return system;
  const head = system.slice(0, i);
  const tail = plainSystem(system.slice(i + CACHE_MARK.length));
  return tail.trim() ? [{ type: "text", text: head, cache_control: { type: "ephemeral" } }, { type: "text", text: tail }] : [{ type: "text", text: head, cache_control: { type: "ephemeral" } }];
}

/* Newer models refuse a temperature setting (2026-11-03: "the AI model does
 * not support temperature", and every employee answer failed). The first
 * refusal is remembered for this model and the call is sent again without
 * it, so a model change on the server never breaks the employees. */
const noTemperature = new Set<string>();

async function callGateway(body: Record<string, unknown>, timeoutMs = 120_000) {
  if (!ENV.assemblyAiKey) {
    throw new AiNotConfiguredError("Writing is not set up yet: ASSEMBLYAI_API_KEY is missing on the server.");
  }
  const send = (b: Record<string, unknown>) =>
    fetch(ENV.llmGatewayUrl, {
      method: "POST",
      headers: { authorization: ENV.assemblyAiKey, "content-type": "application/json" },
      body: JSON.stringify({ model: ENV.llmModel, ...b }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  const withoutTemp = (b: Record<string, unknown>) => {
    const { temperature: _t, ...rest } = b;
    return rest;
  };
  const model = String(body.model || ENV.llmModel);
  const marked = Array.isArray(body.messages) && (body.messages as GatewayMessage[]).some((m) => m.cache_control);
  let res = await send(noTemperature.has(model) ? withoutTemp(body) : body);
  let text = await res.text();
  if (!res.ok && res.status === 400 && /temperature/i.test(text) && "temperature" in body && !noTemperature.has(model)) {
    noTemperature.add(model);
    console.warn(`[ai] ${model} does not take a temperature; sending without it from now on`);
    res = await send(withoutTemp(body));
    text = await res.text();
  }
  // A gateway or model that will not take the cache mark: sent again without it, and left off for ten minutes.
  if (!res.ok && res.status === 400 && marked && /cache/i.test(text)) {
    gatewayCacheOffUntil = Date.now() + 10 * 60_000;
    console.warn(`[ai] the gateway refused the cache mark, sending without it: ${text.slice(0, 160)}`);
    const plain = { ...body, messages: unmarked(body.messages as GatewayMessage[]) };
    res = await send(noTemperature.has(model) ? withoutTemp(plain) : plain);
    text = await res.text();
  }
  if (!res.ok) {
    throw new Error(`AI gateway error ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = JSON.parse(text);
  const u = data?.usage ?? {};
  // What was read from the cache and what was written to it, so the saving shows in the log and in Usage.
  const d = u.prompt_tokens_details ?? {};
  const read = Number(d.cached_tokens) || 0;
  const wrote = (Number(d.cache_creation?.ephemeral_5m_input_tokens) || 0) + (Number(d.cache_creation?.ephemeral_1h_input_tokens) || 0);
  if (data.request_id) console.log(`[ai] gateway request ${data.request_id} (${model})${read || wrote ? `, cache read ${read}, written ${wrote}` : ""}`);
  await recordTokens(String(data?.model || model), Math.max(0, (Number(u.prompt_tokens) || 0) - read - wrote), Number(u.completion_tokens) || 0, read, wrote);
  const content = data?.choices?.[0]?.message?.content;
  // The answer, wherever the gateway put it: plain text, parts, an already-parsed object, or a tool call's arguments.
  const msg = data?.choices?.[0]?.message ?? {};
  const fromParts = Array.isArray(content) ? content.map((p: any) => (typeof p?.text === "string" ? p.text : p?.json ? JSON.stringify(p.json) : p?.input ? JSON.stringify(p.input) : "")).join("") : "";
  const elsewhere = msg.parsed ? JSON.stringify(msg.parsed) : typeof msg.tool_calls?.[0]?.function?.arguments === "string" ? msg.tool_calls[0].function.arguments : "";
  const out = typeof content === "string" && content.trim() ? content : fromParts.trim() ? fromParts : elsewhere ? elsewhere : typeof content === "string" || Array.isArray(content) ? (typeof content === "string" ? content : fromParts) : null;
  // The shape of the last answer, never its words: why it stopped, how long it was, how it began and ended. Read when an answer cannot be parsed.
  const why = data?.choices?.[0]?.stop_details ?? data?.choices?.[0]?.message?.refusal ?? data?.stop_details ?? null;
  lastGateway = { model, why: why ? JSON.stringify(why).slice(0, 240) : "", finish: String(data?.choices?.[0]?.finish_reason ?? "?"), chars: out?.length ?? -1, begins: out ? out.trim().slice(0, 1) : "", ends: out ? out.trim().slice(-1) : "", parts: Array.isArray(content) ? content.map((p: any) => String(p?.type ?? "?")).join(",") : typeof content, tokens: Number(u.completion_tokens) || 0 };
  if (out !== null) return out;
  throw new Error("AI gateway returned no text");
}

/** Plain text (markdown allowed). */
export async function generateText(opts: {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<string> {
  const messages: GatewayMessage[] = gatewayMessages(opts.system, opts.prompt);
  const out = await callGateway(
    {
      messages,
      max_tokens: opts.maxTokens ?? 3000,
      temperature: opts.temperature ?? 0.5,
    },
    opts.timeoutMs
  );
  return out.trim();
}

/**
 * Output constrained to a JSON schema.
 *
 * `reason: true` is for decisions an employee makes in conversation (what the
 * person means, what to do next). When the Anthropic key is set and nothing in
 * the call can carry client information, it runs on the chat model with
 * thinking on, so the employee works the request out before it answers. If
 * that call fails, or `clientInfo` is true, it runs on the gateway as usual.
 */
export async function generateJson<T>(opts: {
  system: string;
  prompt: string;
  schemaName: string;
  schema: JsonSchema;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  reason?: boolean;
  clientInfo?: boolean;
  /** A small routine decision (a browser step): runs on the cheaper browser model when it may. */
  quick?: boolean;
  /** With quick: never fall back to the gateway. Practice calls use this, so they only ever spend on the small model. */
  quickOnly?: boolean;
}): Promise<T> {
  if (opts.reason && reasoningReady(opts.clientInfo)) {
    try {
      return await reasonJson<T>(opts);
    } catch (err) {
      console.warn(`[ai] reasoning route failed, using the gateway: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  if (opts.quick && quickReady(opts.clientInfo)) {
    try {
      return await quickJson<T>(opts);
    } catch (err) {
      if (opts.quickOnly) throw err;
      console.warn(`[ai] quick route failed, using the gateway: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  if (opts.quickOnly) throw new AiNotConfiguredError("The small AI model is not set up on the server, so this cannot run.");
  const messages: GatewayMessage[] = gatewayMessages(opts.system, opts.prompt);
  /* A small routine job (opts.quick) that could not use the direct small-model route, because it carries client
   * information or that route is off, runs on the gateway's small model instead of the writing model. When the
   * gateway refuses that model, the writing model does the job, and the small one is left alone for ten minutes. */
  const small = opts.quick && ENV.llmSmallModel && ENV.llmSmallModel !== ENV.llmModel ? ENV.llmSmallModel : "";
  const ask = async (maxTokens: number) => {
    const body = {
      messages,
      max_tokens: maxTokens,
      temperature: opts.temperature ?? 0.4,
      response_format: {
        type: "json_schema",
        json_schema: { name: opts.schemaName, schema: opts.schema, strict: true },
      },
    };
    if (small && Date.now() >= smallModelOffUntil) {
      try {
        const got = await callGateway({ ...body, model: small }, opts.timeoutMs);
        if (!refused()) return got;
      } catch (err) {
        smallModelOffUntil = Date.now() + 10 * 60_000;
        console.warn(`[ai] the small model (${small}) failed, using ${ENV.llmModel}: ${(err as Error).message.slice(0, 160)}`);
      }
    }
    // A model that declines is not asked again: the next one in line answers.
    const line = Array.from(new Set([ENV.llmModel, "claude-sonnet-4-6", ENV.llmRefusalModel].filter(Boolean))).filter((m) => (declinedUntil.get(m) ?? 0) <= Date.now() || m === ENV.llmRefusalModel);
    let got = "";
    for (const model of line.length ? line : [ENV.llmModel]) {
      got = await callGateway({ ...body, model }, opts.timeoutMs);
      if (!refused()) return got;
      declinedUntil.set(model, Date.now() + 10 * 60_000);
      console.warn(`[ai] ${model} declined ${opts.schemaName} (${lastGateway.why || "no reason given"})`);
    }
    return got;
  };
  const first = opts.maxTokens ?? 4000;
  /* ============================================================
   * THINKING ON THE BAA ROUTE (2026-11-14)
   * ------------------------------------------------------------
   * A conversation decision in a practice's workspace carries client
   * information, so it could not use the direct reasoning route and
   * ran here with no thinking at all: Harper read the forecast and
   * then answered like a form. The gateway takes a reasoning model and
   * a reasoning effort under the same signed BAA, so those decisions
   * are thought through here. When the gateway refuses the request
   * (a model it does not have, a setting it does not take), the plain
   * call below still answers, and the refusal is remembered for ten
   * minutes so every message does not pay for a failed try.
   * ============================================================ */
  let parsed: unknown;
  if (opts.reason && gatewayReasoningReady() && (reasonDeclinedUntil.get(opts.schemaName) ?? 0) <= Date.now()) {
    try {
      parsed = extractJson(await callGateway({
        model: ENV.llmReasonModel,
        messages,
        max_tokens: Math.max(16_000, first),
        reasoning_effort: ENV.chatEffort,
        response_format: { type: "json_schema", json_schema: { name: opts.schemaName, schema: opts.schema, strict: true } },
      }, Math.max(180_000, opts.timeoutMs ?? 0)));
      // Declined by the provider's safety system: the same model declines this kind of request again, so it is left alone for a day.
      if (parsed === undefined && refused()) {
        reasonDeclinedUntil.set(opts.schemaName, Date.now() + 24 * 60 * 60_000);
        console.warn(`[ai] ${ENV.llmReasonModel} declined ${opts.schemaName} (${lastGateway.why || "no reason given"}); answering on the next model`);
      }
    } catch (err) {
      gatewayReasoningOffUntil = Date.now() + 10 * 60_000;
      console.warn(`[ai] reasoning on the gateway failed, answering without it: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  if (parsed === undefined) parsed = extractJson(await ask(first));
  if (parsed === undefined) notJson(opts.schemaName, 1);
  // Every model declined: asking the same ones twice more only costs three times as much. The caller answers another way.
  if (parsed === undefined && refused()) throw new Error("AI returned something that was not valid JSON (every model declined the request)");
  // Cut off before the JSON closed (the answer ran past the token limit): ask once more with room to finish.
  if (parsed === undefined) parsed = extractJson(await ask(Math.min(32_000, Math.max(first * 3, 4000))));
  if (parsed === undefined) notJson(opts.schemaName, 2);
  // Still not JSON (2026-11-14: Harper, after reading a long forecast, answered in prose and the person
  // was shown "not valid JSON"). Asked once more, told plainly what shape the answer has to be.
  if (parsed === undefined) {
    messages.push({ role: "user", content: "Your last answer was not valid JSON. Answer again with exactly one JSON object that matches the schema and nothing before or after it. Keep every text field under 300 words." });
    parsed = extractJson(await ask(Math.min(32_000, Math.max(first * 3, 4000))));
  }
  if (parsed === undefined) throw new Error("AI returned something that was not valid JSON");
  return parsed as T;
}

/** Anthropic is called directly only when it is switched on (ANTHROPIC_DIRECT=on) and has a key. */
export function anthropicOn() {
  return ENV.anthropicDirect && !!ENV.anthropicKey;
}

let gatewayReasoningOffUntil = 0;
/** Reasoning on the gateway: switched on (LLM_REASONING), a key set, and not just refused. Off in tests unless one asks for it. */
export function gatewayReasoningReady() {
  if (process.env.NODE_ENV === "test" && process.env.LLM_REASONING_IN_TESTS !== "1") return false;
  return ENV.llmReasoning && !!ENV.assemblyAiKey && Date.now() >= gatewayReasoningOffUntil;
}
/** For tests: forget a remembered refusal. */
export function resetGatewayReasoning() { gatewayReasoningOffUntil = 0; }

/**
 * The reasoning route is used when it is switched on (CHAT_REASONING, on by
 * default), the Anthropic key is set, and the call carries no client
 * information unless Anthropic's BAA is signed.
 */
export function reasoningReady(clientInfo?: boolean) {
  if (process.env.NODE_ENV === "test") return false;
  if (!ENV.chatReasoning || !anthropicOn()) return false;
  return !clientInfo || carriesClientInfo("anthropic");
}

/**
 * The quick route: the smaller browser model on the Anthropic key, for routine steps that
 * carry no client information (unless Anthropic's BAA is signed). BROWSER_MODEL=off turns it off.
 */
export function quickReady(clientInfo?: boolean) {
  if (process.env.NODE_ENV === "test") return false;
  if (!ENV.browserModel || !anthropicOn()) return false;
  return !clientInfo || carriesClientInfo("anthropic");
}

/** One routine decision on the browser model, no thinking; the answer is held to the schema. */
async function quickJson<T>(opts: { system: string; prompt: string; schema: JsonSchema; maxTokens?: number; timeoutMs?: number }): Promise<T> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: anthropicHeaders(),
    body: JSON.stringify({
      model: ENV.browserModel,
      max_tokens: Math.max(2000, opts.maxTokens ?? 0),
      system: cachedSystem(opts.system),
      messages: [{ role: "user", content: opts.prompt }],
      output_config: { format: { type: "json_schema", schema: opts.schema } },
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw);
  const u = data.usage ?? {};
  await recordTokens(ENV.browserModel, Number(u.input_tokens) || 0, Number(u.output_tokens) || 0, Number(u.cache_read_input_tokens) || 0, Number(u.cache_creation_input_tokens) || 0);
  const text = (data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const parsed = extractJson(text);
  if (parsed === undefined) throw new Error(`no JSON in the answer (stop: ${data.stop_reason})`);
  return parsed as T;
}

/** One decision on the chat model with adaptive thinking; the answer is held to the schema. */
async function reasonJson<T>(opts: { system: string; prompt: string; schema: JsonSchema; maxTokens?: number; timeoutMs?: number }): Promise<T> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: anthropicHeaders(),
    body: JSON.stringify({
      model: ENV.chatModel,
      max_tokens: Math.max(16_000, opts.maxTokens ?? 0),
      system: cachedSystem(opts.system),
      messages: [{ role: "user", content: opts.prompt }],
      thinking: { type: "adaptive" },
      output_config: { effort: ENV.chatEffort, format: { type: "json_schema", schema: opts.schema } },
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw);
  const u = data.usage ?? {};
  await recordTokens(ENV.chatModel, Number(u.input_tokens) || 0, Number(u.output_tokens) || 0, Number(u.cache_read_input_tokens) || 0, Number(u.cache_creation_input_tokens) || 0);
  const text = (data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const parsed = extractJson(text);
  if (parsed === undefined) throw new Error(`no JSON in the answer (stop: ${data.stop_reason})`);
  return parsed as T;
}

/** Finds the first complete JSON object or array in a string. */
/**
 * An object that is almost JSON, mended (2026-12-25). An employee's decision came back unreadable on every turn
 * for a whole evening, and each one was thrown away and asked for again three times. Two faults a model makes
 * can be mended without asking again: a line break typed inside a string, and an answer cut off before it closed
 * (the fields that were finished are kept). Anything else still comes back as not readable.
 */
export function mendJson(text: string): unknown {
  const start = text.indexOf("{");
  if (start === -1) return undefined;
  let out = "";
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastComma = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === "\\") { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      out += ch === "\n" ? "\\n" : ch === "\r" ? "" : ch === "\t" ? "\\t" : ch;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") {
      stack.pop();
      out += ch;
      if (!stack.length) break;
      continue;
    } else if (ch === "," && stack.length === 1) lastComma = out.length;
    out += ch;
  }
  const close = (s: string, st: string[]) => s + st.slice().reverse().join("");
  const tries = [close(inString ? out + '"' : out, stack)];
  // Cut off part way through a field: keep what came before it.
  if (lastComma > 0) tries.push(out.slice(0, lastComma) + "}");
  for (const t of tries) {
    try {
      const v = JSON.parse(t);
      if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length) return v;
    } catch {
      /* try the next */
    }
  }
  return undefined;
}

export function extractJson(text: string): unknown {
  const tagged = text.match(/<json>([\s\S]*?)<\/json>/i);
  const candidates = [tagged?.[1], text];
  for (const raw of candidates) {
    if (!raw) continue;
    const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try {
      return JSON.parse(trimmed);
    } catch {
      /* keep looking */
    }
    const start = trimmed.search(/[[{]/);
    if (start === -1) continue;
    const open = trimmed[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(trimmed.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return mendJson(text);
}

export type SearchResult<T> = {
  data: T;
  /** The searches the model actually ran. */
  queries: string[];
  /** Every page the search returned or the answer cited. */
  sources: { url: string; title: string }[];
  /** What this search cost in dollars (searches plus reading), estimated from the published prices. */
  costUsd: number;
};

/**
 * Headers for a direct Anthropic call. Works with a classic key (sk-ant-api03-)
 * and a personal or service account key (sk-ant-usr-). A personal key that is
 * not scoped to one workspace also needs ANTHROPIC_WORKSPACE_ID.
 */
export function anthropicHeaders(): Record<string, string> {
  const h: Record<string, string> = { "anthropic-version": "2023-06-01", "content-type": "application/json" };
  if (ENV.anthropicKey.startsWith("sk-ant-api")) h["x-api-key"] = ENV.anthropicKey;
  else h.authorization = `Bearer ${ENV.anthropicKey}`;
  if (ENV.anthropicWorkspaceId) h["anthropic-workspace-id"] = ENV.anthropicWorkspaceId;
  return h;
}

/** True when the chosen search provider has its key. */
export function searchReady() {
  return searchRoute() !== null;
}

/**
 * Who runs a web search. Anthropic only when it is switched on; OpenAI when
 * it is the chosen provider; otherwise Google results read and written up by
 * the AssemblyAI gateway; OpenAI last, when that is the only key there is.
 */
export function searchRoute(): "anthropic" | "openai" | "gateway" | null {
  if (ENV.searchProvider === "anthropic" && anthropicOn()) return "anthropic";
  if (ENV.searchProvider === "openai" && ENV.openAiKey) return "openai";
  if (ENV.serperKey && ENV.assemblyAiKey) return "gateway";
  if (ENV.openAiKey) return "openai";
  return null;
}

/** The model web searches run on, for usage records. */
export function searchModel() {
  const route = searchRoute();
  return route === "anthropic" ? ENV.anthropicModel : route === "gateway" ? ENV.llmModel : ENV.openAiSearchModel;
}

type SearchOpts = {
  system: string;
  prompt: string;
  schemaName: string;
  schema: JsonSchema;
  maxUses?: number;
  maxTokens?: number;
};

type Found = { text: string; queries: string[]; sources: Map<string, string>; used: { input: number; output: number; cacheRead: number; searches: number } };

/**
 * Runs a web-search turn on the chosen provider, then returns structured
 * output. The model is told to answer only from what it found, and the parsed
 * result is converted to the schema through the gateway if the model's own
 * JSON is malformed.
 */
export async function searchJson<T>(opts: SearchOpts): Promise<SearchResult<T>> {
  if (!searchReady()) {
    throw new AiNotConfiguredError("Web search is not set up yet: SERPER_API_KEY (Google results) or OPENAI_API_KEY is missing on the server.");
  }
  const maxUses = opts.maxUses ?? ENV.searchMaxUses;
  const system =
    opts.system +
    `\n\nToday's date is ${new Date().toISOString().slice(0, 10)}.` +
    `\nUse web search, at most ${maxUses} searches. Describe only what you found in search results, never from memory. Every item must carry the exact URL of the page it came from.` +
    "\nWhen you are done searching, reply with one JSON object that matches this schema, wrapped in <json></json> tags, and nothing after it:\n" +
    JSON.stringify(opts.schema);

  const route = searchRoute();
  const found = route === "anthropic" ? await searchAnthropic(system, opts, maxUses) : route === "gateway" ? await searchGateway(opts, maxUses) : await searchOpenAi(system, opts);
  const model = searchModel();
  const { used } = found;
  /* The gateway's own calls are already counted as they are made; only its searches are added here. */
  await recordSearch(model, route === "gateway" ? 0 : used.input, route === "gateway" ? 0 : used.output, used.searches, used.cacheRead);

  let parsed = extractJson(found.text);
  if (parsed === undefined) {
    // Let the gateway restructure the findings rather than failing the whole run.
    parsed = await generateJson<T>({
      system: "Convert the research notes into the JSON schema exactly. Do not add facts that are not in the notes.",
      prompt: found.text,
      schemaName: opts.schemaName,
      schema: opts.schema,
    });
  }

  return {
    data: parsed as T,
    queries: found.queries,
    sources: Array.from(found.sources, ([url, title]) => ({ url, title })),
    costUsd: tokenCost(model, used.input, used.output, used.cacheRead) + used.searches * (route === "gateway" ? GOOGLE_PRICE : SEARCH_PRICE),
  };
}

/** About $1 per 1,000 Google result pages. */
const GOOGLE_PRICE = 0.001;

/**
 * Web search with no search-capable model (2026-12-23): the gateway writes
 * the searches, Google results come back through Serper, the top pages are
 * read, and the gateway writes the answer from those notes alone. Nothing
 * here carries client information: the same rule as every other search.
 */
async function searchGateway(opts: SearchOpts, maxUses: number): Promise<Found> {
  const { googleSearch } = await import("./google");
  const { fetchWebpage } = await import("../employees/files");
  const today = new Date().toISOString().slice(0, 10);
  const planned = await generateJson<{ queries: string[] }>({
    system: `You plan web searches. Today's date is ${today}. Write the Google searches that would find what the task needs: specific, different from one another, no more than ${Math.max(1, Math.min(maxUses, 6))}.`,
    prompt: `${opts.system}\n\nTask:\n${opts.prompt}`.slice(0, 12_000),
    schemaName: "search_plan",
    schema: { type: "object", properties: { queries: { type: "array", items: { type: "string" } } }, required: ["queries"], additionalProperties: false },
    maxTokens: 800,
  });
  const queries = (planned.queries ?? []).map((q) => String(q).trim()).filter(Boolean).slice(0, Math.max(1, Math.min(maxUses, 6)));
  const results = await googleSearch(queries, 8);
  const sources = new Map<string, string>();
  for (const r of results) sources.set(r.url, r.title || r.url);
  /* The first few pages are read in full; the rest are known by their title and snippet. */
  const read = await Promise.all(results.slice(0, 6).map(async (r) => {
    try { const page = await fetchWebpage(r.url); return { url: r.url, text: String(page.text || "").replace(/\s+/g, " ").slice(0, 5000) }; } catch { return { url: r.url, text: "" }; }
  }));
  const pageText = new Map(read.map((p) => [p.url, p.text]));
  const notes = results.map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSearch: ${r.query}\nSnippet: ${r.snippet}${pageText.get(r.url) ? `\nPage: ${pageText.get(r.url)}` : ""}`).join("\n\n");
  const text = results.length
    ? await generateText({
        system: opts.system + `\n\nToday's date is ${today}.\nAnswer only from the search notes below, never from memory. Every item must carry the exact URL of the page it came from, copied from the notes. If the notes do not hold something, leave it out.` +
          "\nReply with one JSON object that matches this schema, wrapped in <json></json> tags, and nothing after it:\n" + JSON.stringify(opts.schema),
        prompt: `${opts.prompt}\n\nSEARCH NOTES\n${notes}`.slice(0, 120_000),
        maxTokens: opts.maxTokens ?? 8000,
        timeoutMs: 240_000,
      })
    : "<json>{}</json>";
  return { text, queries, sources, used: { input: 0, output: 0, cacheRead: 0, searches: queries.length } };
}

/** OpenAI Responses API with its web_search tool. One request; the tool runs server-side. */
async function searchOpenAi(system: string, opts: SearchOpts): Promise<Found> {
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${ENV.openAiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: ENV.openAiSearchModel,
      instructions: plainSystem(system),
      input: opts.prompt,
      max_output_tokens: opts.maxTokens ?? 8000,
      tools: [{ type: "web_search", search_context_size: "medium" }],
      include: ["web_search_call.action.sources"],
      store: false,
    }),
    signal: AbortSignal.timeout(240_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Web search error ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw);
  if (data.error) throw new Error(`Web search error: ${String(data.error.message ?? data.error).slice(0, 300)}`);
  const queries: string[] = [];
  const sources = new Map<string, string>();
  let text = "";
  let searches = 0;
  for (const item of data.output ?? []) {
    if (item.type === "web_search_call") {
      searches++;
      const a = item.action ?? {};
      if (a.type === "search" && a.query) queries.push(String(a.query));
      for (const s of a.sources ?? []) if (s?.url) sources.set(s.url, s.title || s.url);
    } else if (item.type === "message") {
      for (const c of item.content ?? []) {
        if (c.type !== "output_text") continue;
        text += c.text ?? "";
        for (const an of c.annotations ?? []) if (an?.type === "url_citation" && an.url) sources.set(an.url, an.title || an.url);
      }
    }
  }
  const u = data.usage ?? {};
  const cacheRead = Number(u.input_tokens_details?.cached_tokens) || 0;
  return {
    text,
    queries,
    sources,
    used: { input: Math.max(0, (Number(u.input_tokens) || 0) - cacheRead), output: Number(u.output_tokens) || 0, cacheRead, searches },
  };
}

/** Anthropic Messages API with its web search tool. pause_turn means a long search was paused; the turn is sent back to resume it. */
async function searchAnthropic(system: string, opts: SearchOpts, maxUses: number): Promise<Found> {
  const messages: any[] = [{ role: "user", content: opts.prompt }];
  const queries: string[] = [];
  const sources = new Map<string, string>();
  let text = "";
  const used = { input: 0, output: 0, cacheRead: 0, searches: 0 };

  for (let round = 0; round < 4; round++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: anthropicHeaders(),
      body: JSON.stringify({
        model: ENV.anthropicModel,
        max_tokens: opts.maxTokens ?? 8000,
        system: cachedSystem(system),
        messages,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: maxUses }],
      }),
      signal: AbortSignal.timeout(240_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`Web search error ${res.status}: ${raw.slice(0, 300)}`);
    const data = JSON.parse(raw);
    used.input += Number(data.usage?.input_tokens) || 0;
    used.output += Number(data.usage?.output_tokens) || 0;
    used.cacheRead += Number(data.usage?.cache_read_input_tokens) || 0;
    // Writing the cache costs a quarter more than plain input, once.
    used.input += Math.round((Number(data.usage?.cache_creation_input_tokens) || 0) * 1.25);
    used.searches += Number(data.usage?.server_tool_use?.web_search_requests) || 0;

    for (const block of data.content ?? []) {
      if (block.type === "server_tool_use" && block.name === "web_search" && block.input?.query) {
        queries.push(String(block.input.query));
      } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
        for (const r of block.content) {
          if (r?.url) sources.set(r.url, r.title || r.url);
        }
      } else if (block.type === "text") {
        text += block.text;
        for (const c of block.citations ?? []) {
          if (c?.url) sources.set(c.url, c.title || c.url);
        }
      }
    }

    if (data.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: data.content });
      continue;
    }
    break;
  }
  return { text, queries, sources, used };
}

/**
 * One or two sentences describing a photo for the team that picks images:
 * setting, outfit, pose, expression, framing and what it suits (headshot,
 * website banner, speaker one-sheet, social post). Empty when the Anthropic key is off.
 */
/** One question about one or more pictures, on the gateway (the usual image parts of a chat request). */
async function gatewayLook(images: { buf: Buffer; mime: string }[], question: string, maxTokens: number): Promise<string> {
  const content = [
    ...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mime};base64,${im.buf.toString("base64")}` } })),
    { type: "text", text: question },
  ];
  return String(await callGateway({ messages: [{ role: "user", content }], max_tokens: maxTokens }, 60_000)).trim();
}

const DESCRIBE_PHOTO = "Describe this photo in one or two plain sentences for a marketing team choosing images: the setting, what the person is wearing, pose and expression, portrait or landscape framing, and what it would suit (headshot, website banner, speaker one-sheet, social post). No preamble.";
const SAME_PERSON = "Is the person in the first photo the same person as in the second photo? Clothes, hair styling and lighting may differ. Answer with one word: yes, no, or unsure.";

export async function describeImage(buf: Buffer, mime: string): Promise<string> {
  if (process.env.NODE_ENV === "test") return "";
  if (!anthropicOn()) {
    if (!ENV.assemblyAiKey) return "";
    return gatewayLook([{ buf, mime }], DESCRIBE_PHOTO, 300).then((t) => t.slice(0, 1000)).catch((err) => {
      console.warn(`[ai] reading a photo on the gateway failed: ${(err as Error).message.slice(0, 200)}`);
      return "";
    });
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: anthropicHeaders(),
    body: JSON.stringify({
      model: ENV.anthropicModel,
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mime, data: buf.toString("base64") } },
            {
              type: "text",
              text: "Describe this photo in one or two plain sentences for a marketing team choosing images: the setting, what the person is wearing, pose and expression, portrait or landscape framing, and what it suits best (headshot, website banner, speaker one-sheet, social post, video thumbnail). Refer to them as \"the person\". No em dashes.",
            },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return "";
  const data: any = await res.json();
  await recordTokens(ENV.anthropicModel, Number(data.usage?.input_tokens) || 0, Number(data.usage?.output_tokens) || 0);
  return String((data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join(" ")).trim().slice(0, 1000);
}

/** Whether two photos show the same person (a twin's video and its consent recording). Null when it can't be told. */
export async function compareFaces(a: Buffer, b: Buffer): Promise<boolean | null> {
  if (process.env.NODE_ENV === "test") return null;
  if (!anthropicOn()) {
    if (!ENV.assemblyAiKey) return null;
    const said = await gatewayLook([{ buf: a, mime: "image/jpeg" }, { buf: b, mime: "image/jpeg" }], SAME_PERSON, 20).catch((err) => {
      console.warn(`[ai] comparing two photos on the gateway failed: ${(err as Error).message.slice(0, 200)}`);
      return "";
    });
    const word = said.toLowerCase();
    return word.startsWith("yes") ? true : word.startsWith("no") ? false : null;
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: anthropicHeaders(),
    body: JSON.stringify({
      model: ENV.anthropicModel,
      max_tokens: 20,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: a.toString("base64") } },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } },
            { type: "text", text: "Is the person in the first photo the same person as in the second photo? Clothes, hair styling and lighting may differ. Answer with one word: yes, no, or unsure." },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data: any = await res.json();
  await recordTokens(ENV.anthropicModel, Number(data.usage?.input_tokens) || 0, Number(data.usage?.output_tokens) || 0);
  const said = String((data.content ?? []).map((x: any) => x.text ?? "").join(" ")).trim().toLowerCase();
  return said.startsWith("yes") ? true : said.startsWith("no") ? false : null;
}

export function aiStatus() {
  return {
    writing: Boolean(ENV.assemblyAiKey),
    webSearch: searchReady(),
    google: Boolean(ENV.serperKey),
    images: Boolean(ENV.openAiKey),
  };
}
