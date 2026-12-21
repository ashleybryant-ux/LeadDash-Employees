import { generateJson } from "../_core/llm";
import * as R from "./rules";

/**
 * The writer on Content Studio's Write tab (2026-12-21).
 *
 * Ashley's rule: the member writes in Content Studio, not in a chat. This uses
 * the Employees app's own writing route (the gateway in _core/llm.ts), the
 * member's voice profile and the brief on the screen. A script is marketing:
 * nothing from a client's chart is ever in the request, and the writer is told
 * to leave out any client detail the member typed.
 */
export type Written = { title: string; hooks: string[]; script: string; outline: R.Outline[] };
export type Ask = { kind: string; tone: string; topic: string; audience: string; change?: string; previous?: string };

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    hooks: { type: "array", items: { type: "string" } },
    script: { type: "string" },
    outline: { type: "array", items: { type: "object", additionalProperties: false, properties: { title: { type: "string" }, detail: { type: "string" } }, required: ["title", "detail"] } },
  },
  required: ["title", "hooks", "script", "outline"],
};

export async function writeScript(ask: Ask, voice: R.Voice | null | undefined): Promise<Written> {
  const out = await generateJson<Written>({
    system: R.writerSystem(voice),
    prompt: R.writerPrompt(ask),
    schemaName: "content_studio_script",
    schema: SCHEMA,
    maxTokens: 3500,
    temperature: 0.7,
    timeoutMs: 90_000,
  });
  return out;
}
