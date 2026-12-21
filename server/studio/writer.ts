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
export type Written = { title: string; hooks?: string[]; script?: string; outline?: R.Outline[]; ad?: R.Ad; caption?: R.Caption };
export type Ask = { kind: string; tone: string; topic: string; audience: string; change?: string; previous?: string; want?: R.Want[] };

const str = { type: "string" };
const SCRIPT = {
  hooks: { type: "array", items: str },
  script: str,
  outline: { type: "array", items: { type: "object", additionalProperties: false, properties: { title: str, detail: str }, required: ["title", "detail"] } },
};
const AD = { ad: { type: "object", additionalProperties: false, properties: { primary: str, headline: str, description: str, button: str }, required: ["primary", "headline", "description", "button"] } };
const CAPTION = { caption: { type: "object", additionalProperties: false, properties: { text: str, hashtags: str }, required: ["text", "hashtags"] } };
/** Only the pieces the member asked for are in the answer. */
export function schemaFor(want: R.Want[]) {
  const properties: Record<string, unknown> = { title: str, ...(want.includes("script") ? SCRIPT : {}), ...(want.includes("ad") ? AD : {}), ...(want.includes("caption") ? CAPTION : {}) };
  return { type: "object", additionalProperties: false, properties, required: Object.keys(properties) };
}

export async function writeScript(ask: Ask, voice: R.Voice | null | undefined): Promise<Written> {
  const out = await generateJson<Written>({
    system: R.writerSystem(voice, R.readWant(ask.want)),
    prompt: R.writerPrompt(ask),
    schemaName: "content_studio_script",
    schema: schemaFor(R.readWant(ask.want)),
    maxTokens: 3500,
    temperature: 0.7,
    timeoutMs: 90_000,
  });
  return out;
}

/** One piece written again, one of the fixed ways (R.REDOS). */
export type Redo = { piece: string; how: string; current: string; topic: string; audience: string; tone: string };
export async function rewritePiece(ask: Redo, voice: R.Voice | null | undefined): Promise<string> {
  const out = await generateJson<{ text: string }>({
    system: R.writerSystem(voice).split("\n").filter((l) => !l.startsWith("Answer with")).join("\n"),
    prompt: R.rewritePrompt(ask),
    schemaName: "content_studio_piece",
    schema: { type: "object", additionalProperties: false, properties: { text: str }, required: ["text"] },
    maxTokens: ask.piece === "script" ? 3000 : 500,
    temperature: 0.8,
    timeoutMs: 90_000,
  });
  return String((out && out.text) || "");
}
