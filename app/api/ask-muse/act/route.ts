// Ask Muse: what happens after the person taps a button on Muse's card. Staff
// login. The card is a read-back made by app/api/ask-muse through the shared
// assistant actions (lib/assistant/core.ts), so this only says yes, no or
// undo to it, as the same person:
//   { op: "confirm", actionId }   Yes: saved now, once, before it expires (5 minutes)
//   { op: "cancel",  actionId }   No: dropped, never saved
//   { op: "undo",    actionId }   Undo: put back, within 24 hours (when that action can be)
// Each answer has `say`: what was done, or why not. The Activity Log has it
// as "Ask Muse for <person>". Never a delete.
import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { actorFor, cancelPending, confirm, undo } from "@/lib/assistant/core";
import { UNDO_HINT } from "@/lib/assistant/writes";

const clean = (value: unknown, max = 60) => String(value ?? "").trim().slice(0, max);
const noStore = { headers: { "Cache-Control": "no-store" } };

/** "Say undo that to take it back." is for voice; the chat has an Undo button. */
const forTheChat = (say: string) => say.replace(UNDO_HINT.en, "").replace(UNDO_HINT.es, "").trim();

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, say: "Log in first. Nothing was saved." }, { status: 401, ...noStore });
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const language = body.language === "es" ? "es" : "en";
    const who = await actorFor(identity.accountId, "ask-muse", language, { ownerAlwaysOn: true });
    if ("refuse" in who) return NextResponse.json({ success: false, say: who.refuse.say }, { status: who.refuse.status, ...noStore });
    const actor = { ...who.actor, origin: new URL(request.url).origin };
    const op = clean(body.op, 10);
    const actionId = clean(body.actionId);
    if (!actionId) return NextResponse.json({ success: false, say: "Which one? Ask Muse again." }, { status: 400, ...noStore });

    if (op === "confirm") {
      const done = await confirm(actor, actionId);
      return NextResponse.json({ success: done.ok, say: forTheChat(done.say), canUndo: done.ok && done.say.includes(language === "es" ? UNDO_HINT.es : UNDO_HINT.en) }, { status: done.status, ...noStore });
    }
    if (op === "cancel") {
      await cancelPending(actor, actionId);
      return NextResponse.json({ success: true, say: language === "es" ? "No se guardó." : "Not saved." }, noStore);
    }
    if (op === "undo") {
      const undone = await undo(actor, actionId);
      return NextResponse.json({ success: undone.ok, say: undone.say }, { status: undone.status, ...noStore });
    }
    return NextResponse.json({ success: false, say: "Muse can't do that here." }, { status: 400, ...noStore });
  } catch (error) {
    console.error("[ask-muse act]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "That didn't work, nothing was saved. Try again, or do it on the page." }, { status: 500, ...noStore });
  }
}
