import { afterEach, describe, expect, it, vi } from "vitest";

process.env.ASSEMBLYAI_API_KEY = "test-aai";
process.env.ANTHROPIC_API_KEY = "test-anthropic";
process.env.OPENAI_API_KEY = "test-openai";

const { ENV } = await import("./_core/env");
const { generateJson, searchJson, searchReady, searchRoute, anthropicOn, extractJson } = await import("./_core/llm");

/* These tests are about the Anthropic route itself, so it is switched on here;
 * the server leaves it off unless ANTHROPIC_DIRECT=on (see the last tests). */
ENV.anthropicDirect = true;

afterEach(() => {
  vi.unstubAllGlobals();
  ENV.searchProvider = "anthropic";
  ENV.openAiKey = "test-openai";
  ENV.anthropicKey = "test-anthropic";
  ENV.anthropicDirect = true;
  ENV.serperKey = "";
});

describe("AI request plumbing", () => {
  it("sends the gateway request the way DashNotes does and parses structured output", async () => {
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      return new Response(JSON.stringify({ request_id: "r1", choices: [{ message: { content: '{"subject":"Hi","body":"There"}' } }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const out = await generateJson<{ subject: string }>({ system: "s", prompt: "p", schemaName: "x", schema: { type: "object" } });
    expect(out.subject).toBe("Hi");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");
    expect(init.headers.authorization).toBe("test-aai");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("claude-sonnet-4-6");
    expect(body.response_format.type).toBe("json_schema");
  });

  it("thinks a conversation decision through on the gateway when it carries client information, and still answers if the gateway refuses", async () => {
    const { resetGatewayReasoning } = await import("./_core/llm");
    process.env.LLM_REASONING_IN_TESTS = "1";
    resetGatewayReasoning();
    try {
      const bodies: any[] = [];
      const ok = vi.fn(async (_url: string, init: any) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"Thought through."}' } }] }), { status: 200 }); });
      vi.stubGlobal("fetch", ok);
      const out = await generateJson<{ reply: string }>({ system: "s", prompt: "p", schemaName: "chat_decision", schema: { type: "object" }, reason: true, clientInfo: true, maxTokens: 3000 });
      expect(out.reply).toBe("Thought through.");
      expect(bodies).toHaveLength(1);
      expect(bodies[0].model).toBe("claude-sonnet-5-5");
      expect(bodies[0].reasoning_effort).toBe("medium");
      expect(bodies[0].max_tokens).toBe(16000);
      expect(bodies[0].temperature).toBeUndefined();
      expect(ok.mock.calls[0][0]).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");

      // Refused: the plain call answers, and the next message does not try again at once.
      bodies.length = 0;
      const refuses = vi.fn(async (_url: string, init: any) => {
        const b = JSON.parse(init.body); bodies.push(b);
        if (b.reasoning_effort) return new Response("model not available", { status: 400 });
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"Plain."}' } }] }), { status: 200 });
      });
      vi.stubGlobal("fetch", refuses);
      const second = await generateJson<{ reply: string }>({ system: "s", prompt: "p", schemaName: "chat_decision", schema: { type: "object" }, reason: true, clientInfo: true });
      expect(second.reply).toBe("Plain.");
      expect(bodies.map((b) => b.model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-4-6"]);
      bodies.length = 0;
      await generateJson<{ reply: string }>({ system: "s", prompt: "p", schemaName: "chat_decision", schema: { type: "object" }, reason: true, clientInfo: true });
      expect(bodies.map((b) => b.model)).toEqual(["claude-sonnet-4-6"]);

      // A draft (no reasoning asked for) is unchanged.
      resetGatewayReasoning();
      bodies.length = 0;
      vi.stubGlobal("fetch", ok);
      await generateJson({ system: "s", prompt: "p", schemaName: "x", schema: { type: "object" } });
      expect(bodies[0].model).toBe("claude-sonnet-4-6");
      expect(bodies[0].reasoning_effort).toBeUndefined();
    } finally {
      delete process.env.LLM_REASONING_IN_TESTS;
      resetGatewayReasoning();
    }
  });

  it("with SEARCH_PROVIDER=openai, runs the search on OpenAI and collects the queries, sources and tagged JSON", async () => {
    ENV.searchProvider = "openai";
    const response = {
      output: [
        { type: "web_search_call", status: "completed", action: { type: "search", query: "grants oklahoma", sources: [{ url: "https://a.org/g", title: "A" }] } },
        { type: "web_search_call", status: "completed", action: { type: "open_page", url: "https://a.org/g" } },
        { type: "web_search_call", status: "completed", action: { type: "search", query: "grants 2027", sources: [] } },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: 'Found one. <json>{"opportunities":[{"title":"G"}]}</json>', annotations: [{ type: "url_citation", url: "https://b.org", title: "B", start_index: 0, end_index: 10 }] }],
        },
      ],
      usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 200 }, output_tokens: 300 },
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(response), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await searchJson<{ opportunities: { title: string }[] }>({ system: "s", prompt: "p", schemaName: "g", schema: { type: "object" }, maxUses: 4 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.headers.authorization).toBe("Bearer test-openai");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("gpt-6.1-sol");
    expect(body.tools[0].type).toBe("web_search");
    expect(body.instructions).toContain("at most 4 searches");
    expect(body.input).toBe("p");
    expect(out.queries).toEqual(["grants oklahoma", "grants 2027"]);
    expect(out.sources.map((s) => s.url)).toEqual(["https://a.org/g", "https://b.org"]);
    expect(out.data.opportunities[0].title).toBe("G");
    // 3 tool calls at $10 per 1,000, plus 1,000 fresh and 200 cached input tokens and 300 output tokens at gpt-6.1-sol prices
    expect(out.costUsd).toBeCloseTo(0.03 + (1000 * 2 + 200 * 0.2 + 300 * 10) / 1_000_000, 6);
  });

  it("says which key is missing for the chosen search provider", async () => {
    expect(ENV.searchProvider).toBe("anthropic");
    ENV.anthropicKey = "";
    ENV.openAiKey = "";
    expect(searchReady()).toBe(false);
    await expect(searchJson({ system: "s", prompt: "p", schemaName: "g", schema: {} })).rejects.toThrow(/SERPER_API_KEY.*OPENAI_API_KEY/);
    ENV.searchProvider = "openai";
    ENV.openAiKey = "test-openai";
    expect(searchReady()).toBe(true);
  });

  it("Anthropic is never called unless it is switched on, even with a key set", async () => {
    ENV.anthropicDirect = false;
    expect(anthropicOn()).toBe(false);
    /* Search goes to OpenAI when that is the only other key, and to Google results read by the gateway when Serper is set. */
    expect(searchRoute()).toBe("openai");
    ENV.serperKey = "test-serper";
    expect(searchRoute()).toBe("gateway");
    ENV.searchProvider = "openai";
    expect(searchRoute()).toBe("openai");
    ENV.searchProvider = "anthropic";
    ENV.openAiKey = "";
    ENV.serperKey = "";
    expect(searchRoute()).toBe(null);
    /* A decision asked for with reasoning runs on the gateway, and nothing is sent to Anthropic. */
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
    }));
    const out = await generateJson<{ ok: boolean }>({ system: "s", prompt: "p", schemaName: "x", schema: { type: "object" }, reason: true, quick: true });
    expect(out.ok).toBe(true);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith("https://llm-gateway.assemblyai.com/"))).toBe(true);
    ENV.anthropicDirect = true;
    expect(anthropicOn()).toBe(true);
    ENV.anthropicKey = "";
    expect(anthropicOn()).toBe(false);
  });

  it("with Anthropic off, a search is planned and written up on the gateway, and no other AI provider is called", async () => {
    ENV.anthropicDirect = false;
    ENV.serperKey = "test-serper";
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"queries":["grants oklahoma 2027","mental health grants"]}' } }] }), { status: 200 });
    }));
    const out = await searchJson<{ opportunities?: unknown[] }>({ system: "s", prompt: "find grants", schemaName: "g", schema: { type: "object" }, maxUses: 4 });
    expect(out.queries).toEqual(["grants oklahoma 2027", "mental health grants"]);
    /* Google results are off in tests, so nothing was found and nothing is made up. */
    expect(out.data).toEqual({});
    expect(out.sources).toEqual([]);
    expect(urls.every((u) => u.startsWith("https://llm-gateway.assemblyai.com/"))).toBe(true);
    /* Two Google result pages at about $1 per 1,000. */
    expect(out.costUsd).toBeCloseTo(0.002, 6);
  });

  it("the server leaves the Anthropic route off unless ANTHROPIC_DIRECT=on", async () => {
    const fs = await import("node:fs");
    const env = fs.readFileSync(new URL("./_core/env.ts", import.meta.url), "utf8");
    expect(env).toContain('anthropicDirect: (process.env.ANTHROPIC_DIRECT || "off").toLowerCase() === "on"');
    /* Every direct call sits behind the switch: no file reads the key by itself. */
    const llm = fs.readFileSync(new URL("./_core/llm.ts", import.meta.url), "utf8");
    const uses = llm.split("\n").filter((l) => l.includes("ENV.anthropicKey"));
    expect(uses.length).toBe(3);
    for (const f of ["./playbook.ts", "./employees/docs.ts"]) {
      const src = fs.readFileSync(new URL(f, import.meta.url), "utf8");
      expect(src).not.toContain("ENV.anthropicKey");
      expect(src).toContain("anthropicOn()");
    }
  });

  it("collects search queries and sources, resumes a paused turn, and reads the tagged JSON", async () => {
    const responses = [
      {
        stop_reason: "pause_turn",
        content: [
          { type: "server_tool_use", name: "web_search", input: { query: "grants oklahoma" } },
          { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://a.org/g", title: "A" }] },
        ],
      },
      {
        stop_reason: "end_turn",
        content: [
          { type: "server_tool_use", name: "web_search", input: { query: "grants 2027" } },
          { type: "text", text: 'Found one. <json>{"opportunities":[{"title":"G"}]}</json>', citations: [{ url: "https://b.org", title: "B" }] },
        ],
      },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(responses.shift()), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await searchJson<{ opportunities: { title: string }[] }>({ system: "s", prompt: "p", schemaName: "g", schema: { type: "object" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out.queries).toEqual(["grants oklahoma", "grants 2027"]);
    expect(out.sources.map((s) => s.url)).toEqual(["https://a.org/g", "https://b.org"]);
    expect(out.data.opportunities[0].title).toBe("G");
    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(body.tools[0].type).toBe("web_search_20250305");
    // the paused assistant turn is sent back unchanged
    expect(JSON.parse((fetchMock.mock.calls[1] as any)[1].body).messages[1].role).toBe("assistant");
  });

  it("finds JSON inside prose or code fences", () => {
    expect(extractJson('Here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('text {"a":{"b":"}"}} more')).toEqual({ a: { b: "}" } });
    expect(extractJson("no json here")).toBeUndefined();
  });
});
