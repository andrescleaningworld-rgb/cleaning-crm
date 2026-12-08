// Voice actions for Muse voice (docs/voice-actions-plan.md). One person at a
// time: each person's OWN voice key (made by them while logged in, Settings
// -> Assistants), never a shared key. Authorization: Bearer cwv_...
// proxy.ts lets /api/muse through with no login; lib/assistant/core.ts checks
// the key, that the owner turned this person on, and that their CRM login is
// still good. Every answer has `say`: short and spoken-friendly.
//
// POST { op: "list" }                                  what this person can ask for
// POST { op: "run", name, input?, language? }          a read: answered (say + text)
//                                                      a write: READ BACK only, { actionId, say, expiresAt } (5 minutes)
// POST { op: "confirm", actionId }                     after the person said yes: done, once
// POST { op: "undo", actionId? }                       undo their own (the last one when no id), within 24 hours
// POST { op: "recent" }                                their last actions, spoken
//
// language: "es" for Spanish (the fixed words; data stays as saved).

import { NextRequest, NextResponse } from "next/server";
import { actorFromVoiceKey, confirm, listFor, recent, run, undo, type Answer } from "@/lib/assistant/core";
import { languageOf } from "@/lib/assistant/speak";

const noStore = { headers: { "Cache-Control": "no-store" } };
const reply = (result: Answer) =>
  NextResponse.json(
    { success: result.ok, say: result.say, ...(result.text !== undefined ? { text: result.text } : {}), ...(result.actionId ? { actionId: result.actionId, expiresAt: result.expiresAt } : {}) },
    { status: result.status, ...noStore }
  );

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const language = languageOf(body.language);
    const key = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const who = await actorFromVoiceKey(key, language);
    if ("refuse" in who) return reply(who.refuse);
    const actor = { ...who.actor, origin: new URL(request.url).origin };

    const op = String(body.op ?? "");
    if (op === "list") return NextResponse.json({ success: true, person: actor.name, role: actor.role, actions: listFor(actor) }, noStore);
    if (op === "run") return reply(await run(actor, String(body.name ?? ""), body.input));
    if (op === "confirm") return reply(await confirm(actor, String(body.actionId ?? "")));
    if (op === "undo") return reply(await undo(actor, body.actionId ? String(body.actionId) : undefined));
    if (op === "recent") return reply(await recent(actor));
    return NextResponse.json({ success: false, say: "I can't do that by voice." }, { status: 400, ...noStore });
  } catch (error) {
    console.error("[muse actions]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "Something went wrong. Try again in a minute." }, { status: 500, ...noStore });
  }
}
