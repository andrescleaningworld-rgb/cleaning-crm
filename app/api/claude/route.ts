// Ava (app/claude, made with Claude): one thing the person said or typed → Claude works
// it out (lib/claude/agent.ts) → a short spoken answer, cards, and the
// changes it prepared (nothing saved yet). Staff login only (proxy.ts default
// gate; checked again here). Runs as that person ("Ava for <person>" in the
// Activity Log); the owner's per-person on/off in Settings → Assistants
// applies, the owner is always on.
//
// GET                                   { success, engine: "claude" | "muse", ready }
// POST { text, history?: [{ role, text }], language? }
//   → { success, say, language, pending: [{ actionId, name, say, expiresAt }], cards: [{ title, detail, href }] }
//
// While Settings → Assistants says "Muse" (rollback), POST refuses and the
// buttons open Muse instead.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { assistantEngine } from "@/lib/claude/engine";
import { actorFor } from "@/lib/assistant/core";
import { languageOfText, runAgent, type AgentTurn } from "@/lib/claude/agent";
import { logQuestion } from "@/lib/ava/learning";

// A few look-ups and Claude's thinking: well under a minute, with room.
export const maxDuration = 120;

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  if (!(await getAdminIdentity(request))) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, ...noStore });
  return NextResponse.json({ success: true, engine: await assistantEngine(), ready: Boolean(process.env.ANTHROPIC_API_KEY?.trim()) }, noStore);
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, say: "Log in first." }, { status: 401, ...noStore });
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const text = String(body.text ?? "").trim().slice(0, 2000);
    const before = body.language === "es" ? "es" : "en";
    const language = languageOfText(text, before);
    if (!text) return NextResponse.json({ success: false, say: language === "es" ? "No te escuché." : "I didn't hear anything.", language }, { status: 400, ...noStore });
    if ((await assistantEngine()) !== "claude") {
      return NextResponse.json({ success: false, say: language === "es" ? "Ava está apagada. Usa Muse." : "Ava is turned off. Use Muse.", language, engine: "muse" }, { status: 409, ...noStore });
    }

    const who = await actorFor(identity.accountId, "claude", language, { ownerAlwaysOn: true });
    if ("refuse" in who) return NextResponse.json({ success: false, say: who.refuse.say, language }, { status: who.refuse.status, ...noStore });
    const actor = { ...who.actor, origin: new URL(request.url).origin };

    const history: AgentTurn[] = (Array.isArray(body.history) ? body.history : [])
      .slice(-8)
      .map((turn) => turn as Record<string, unknown>)
      .filter((turn) => turn && (turn.role === "user" || turn.role === "assistant"))
      .map((turn) => ({ role: turn.role as AgentTurn["role"], text: String(turn.text ?? "").slice(0, 1500) }));

    const { guide, ...answer } = await runAgent(actor, text, history);
    // For the nightly guide-gap and question-pattern paper (migration 117; quiet before it).
    await logQuestion(actor, text, guide ?? { searched: false, missed: false });
    return NextResponse.json({ success: answer.ok, ...answer }, noStore);
  } catch (error) {
    console.error("[claude POST]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "Something went wrong. Try again in a minute." }, { status: 500, ...noStore });
  }
}
