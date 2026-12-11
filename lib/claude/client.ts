// The one Anthropic client for Ava (lib/claude/agent.ts) and her small helper
// jobs (lib/ava/*). Server only. null when ANTHROPIC_API_KEY is not set.

import Anthropic from "@anthropic-ai/sdk";

/** Ava herself: the conversation. */
export const CLAUDE_MODEL = "claude-sonnet-5-5";
/** Small, cheap jobs: note suggestions after a chat, question patterns at night. */
export const HELPER_MODEL = "claude-haiku-5-5";

let anthropic: Anthropic | null = null;
export function claude(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  anthropic ??= new Anthropic();
  return anthropic;
}
