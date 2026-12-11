// Ava: the person's answer to a read-back (a spoken "yes" or a tap).
// Staff login; the same person, through the same assistant ("claude"). Only
// says yes / no / undo to changes Claude PREPARED (lib/claude/agent.ts), through
// the shared core (lib/assistant/core.ts): each is done once, before it
// expires (5 minutes), and written to the Activity Log as "Ava for <person>".
//
//   { op: "confirm", actionIds: [...] }  yes: every prepared change, in order. One yes for all.
//   { op: "cancel",  actionIds: [...] }  no: dropped, never saved
//   { op: "undo",    actionId? }         put back that one (or the person's last), within 24 hours
// → { success, say, done: [{ actionId, ok, say, canUndo }] }
// Never a delete.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { actorFor, cancelPending, confirm, undo } from "@/lib/assistant/core";
import { UNDO_HINT } from "@/lib/assistant/writes";
import { demoteAfterUndos } from "@/lib/ava/trust";
import { ownerSquares } from "@/lib/ava/nightly";

const noStore = { headers: { "Cache-Control": "no-store" } };
const ids = (value: unknown) => (Array.isArray(value) ? value : [value]).map((id) => String(id ?? "").trim().slice(0, 40)).filter(Boolean).slice(0, 10);
const withoutHint = (say: string) => say.replace(UNDO_HINT.en, "").replace(UNDO_HINT.es, "").trim();

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, say: "Log in first. Nothing was saved." }, { status: 401, ...noStore });
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const language = body.language === "es" ? "es" : "en";
    const who = await actorFor(identity.accountId, "claude", language, { ownerAlwaysOn: true });
    if ("refuse" in who) return NextResponse.json({ success: false, say: who.refuse.say }, { status: who.refuse.status, ...noStore });
    const actor = { ...who.actor, origin: new URL(request.url).origin };
    const op = String(body.op ?? "");

    if (op === "confirm") {
      const list = ids(body.actionIds ?? body.actionId);
      if (list.length === 0) return NextResponse.json({ success: false, say: language === "es" ? "No hay nada esperando." : "Nothing is waiting." }, { status: 400, ...noStore });
      const done: { actionId: string; ok: boolean; say: string; canUndo: boolean }[] = [];
      for (const actionId of list) {
        const result = await confirm(actor, actionId);
        const hint = language === "es" ? UNDO_HINT.es : UNDO_HINT.en;
        done.push({ actionId, ok: result.ok, say: withoutHint(result.say), canUndo: result.ok && result.say.includes(hint) });
      }
      const failed = done.filter((item) => !item.ok).length;
      const say = done.map((item) => item.say).join(" ");
      return NextResponse.json({ success: failed === 0, say, done }, noStore);
    }
    if (op === "cancel") {
      for (const actionId of ids(body.actionIds ?? body.actionId)) await cancelPending(actor, actionId);
      return NextResponse.json({ success: true, say: language === "es" ? "Listo, no lo hice." : "Okay, I didn't do it.", done: [] }, noStore);
    }
    if (op === "undo") {
      const actionId = ids(body.actionId)[0];
      const undone = await undo(actor, actionId);
      // A "Do and tell" kind undone twice in 7 days goes back to "Ask" (and the owner gets a paper).
      if (undone.ok) await demoteAfterUndos(ownerSquares).catch((error) => console.error("[claude act] trust:", error instanceof Error ? error.message : error));
      return NextResponse.json({ success: undone.ok, say: undone.say, done: [] }, { status: undone.ok ? 200 : undone.status, ...noStore });
    }
    return NextResponse.json({ success: false, say: "Unknown answer." }, { status: 400, ...noStore });
  } catch (error) {
    console.error("[claude act]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "That didn't work, nothing was saved. Try again, or do it on the page." }, { status: 500, ...noStore });
  }
}
