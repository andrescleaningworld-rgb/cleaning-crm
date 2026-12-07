// Muse models (Meta) inside the CRM. Server only. A second AI next to the
// existing Claude calls (lib/translate.ts, lib/aiTaskPage.ts,
// lib/checklistDocumentExtract.ts, lib/checklistEstimateBuild.ts), which
// stay as they are: nothing here replaces them.
//
// Same rules as lib/translate.ts: every call has a short timeout and never
// throws; a failure (no key, timeout, rate limit, a reply that does not fit
// the shape) gives null, so the caller carries on without it.
//
// The key is MODEL_API_KEY in Vercel, never in code. Without it, museClient()
// is null and every Muse call gives null.
//
// Meta's Messages API speaks Anthropic's format (dev.meta.ai/docs/protocols/messages,
// read Dec 7 2026), so this uses the Anthropic SDK pointed at Meta:
//   - baseURL is https://api.meta.ai with NO /v1: the SDK adds /v1/messages itself.
//   - The key goes as a bearer token (authToken). apiKey is set to null on
//     purpose: otherwise the SDK picks up ANTHROPIC_API_KEY by itself and
//     would send the Claude key to Meta.
//   - Answers in a shape: Meta's docs disagree on whether output_config.format
//     works on Messages, and a named tool_choice returns 400 there, so Muse is
//     asked for JSON in plain text and the reply is checked with Zod here.

import Anthropic, { APIError } from "@anthropic-ai/sdk";
import { z } from "zod";

export const MUSE_BASE_URL = "https://api.meta.ai";

// One model for now. Meta lists muse-wonder-1.0 as "in preview"; add a
// second model only after GET https://api.meta.ai/v1/models (with the key)
// shows it for this account and a test call on /v1/messages works.
export const MUSE_MODEL = "muse-spark-1.3";

const TIMEOUT_MS = 30_000;

export type MuseEffort = "low" | "medium" | "high" | "xhigh";

/** The Muse client, or null when MODEL_API_KEY is not set. */
export function museClient(): Anthropic | null {
  const key = (process.env.MODEL_API_KEY ?? "").trim();
  if (!key) return null;
  return new Anthropic({ apiKey: null, authToken: key, baseURL: MUSE_BASE_URL });
}

/** MODEL_API_KEY is set. Says nothing about whether Muse answers. */
export function museOn(): boolean {
  return (process.env.MODEL_API_KEY ?? "").trim() !== "";
}

/** The JSON object in a reply: the reply itself, or inside a ```json block, or from the first { to the last }. */
function jsonIn(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidates = [text, fenced, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next form
    }
  }
  return undefined;
}

/**
 * One Muse answer in the given shape (a Zod object schema), or null. Never
 * throws. `label` names the caller in the log line; the prompt and the
 * answer are never logged.
 *
 * effort: how hard Muse thinks first (Meta's Messages docs, Reasoning:
 * thinking {type:"adaptive"} + output_config.effort low | medium | high |
 * xhigh). Left out, Muse Spark thinks at "high". Thinking cannot be turned
 * off (type "disabled" is a 400), and thinking tokens are billed as output.
 */
export async function museStructured<T extends z.ZodType>(input: {
  label: string;
  schema: T;
  system: string;
  content: string;
  maxTokens?: number;
  effort?: MuseEffort;
  /** Told the tokens used (input, output incl. thinking), for cost logs. */
  onUsage?: (usage: { input: number; output: number }) => void;
}): Promise<z.infer<T> | null> {
  const client = museClient();
  if (!client) return null;
  try {
    const shape = JSON.stringify(z.toJSONSchema(input.schema));
    const message = await client.messages.create(
      {
        model: MUSE_MODEL,
        max_tokens: input.maxTokens ?? 4096,
        system: `${input.system}\n\nAnswer with ONLY one JSON object that matches this JSON Schema. No other text, no code fence.\n${shape}`,
        messages: [{ role: "user", content: input.content }],
        ...(input.effort ? { thinking: { type: "adaptive" as const }, output_config: { effort: input.effort } } : {}),
      },
      { timeout: TIMEOUT_MS, maxRetries: 1 }
    );
    input.onUsage?.({ input: message.usage?.input_tokens ?? 0, output: message.usage?.output_tokens ?? 0 });
    if (message.stop_reason === "refusal") return null;
    const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("").trim();
    const checked = input.schema.safeParse(jsonIn(text));
    if (!checked.success) {
      console.error(`[muse] ${input.label}: the reply did not fit the shape (stop_reason=${message.stop_reason})`);
      return null;
    }
    return checked.data;
  } catch (error) {
    console.error(`[muse] ${input.label} failed:`, error instanceof APIError ? `${error.status ?? ""} ${error.message}` : error instanceof Error ? error.message : error);
    return null;
  }
}
