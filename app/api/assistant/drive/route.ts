// Drive mode (app/drive): one spoken turn → one short spoken answer
// (lib/assistant/drive.ts). Staff only: the person's normal CRM login, no
// voice key (proxy.ts default gate; checked again here). The same rules as
// every assistant (lib/assistant/core.ts): the owner's per-person on/off in
// Settings → Assistants, hourly limits, read-back + yes, undo. Saved as
// "muse-voice" in assistant_actions; the Activity Log says "Muse (drive) for
// <person>". The words come from /api/recordings/transcribe (Meta).
//
// POST { text, pendingId?, history?: [{ heard, said }], language? (the last turn's) }
//   → { success, say, language, pendingId?, expiresAt? }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { languageOf } from "@/lib/askMuse";
import { museOn } from "@/lib/muse";
import { actorFor } from "@/lib/assistant/core";
import { driveTurn, type DriveTurn } from "@/lib/assistant/drive";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, say: "Log in first.", error: "Log in first." }, { status: 401, ...noStore });
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const text = String(body.text ?? "").trim().slice(0, 600);
    // A short answer ("yes", "sí", "deshaz eso") keeps the conversation's language; anything longer is read from its words.
    const before = body.language === "es" ? "es" : body.language === "en" ? "en" : null;
    const short = text.split(/s+/).filter(Boolean).length <= 3;
    const language = /^s*(s[ií]|dale|hazlo|claro|deshaz|deshazlo|anula|cancela)/i.test(text) ? "es" : short && before ? before : languageOf(text);
    if (!museOn()) return NextResponse.json({ success: false, say: language === "es" ? "Muse no está listo aquí." : "Muse is not set up here.", language }, { status: 503, ...noStore });

    const who = await actorFor(identity.accountId, "muse-voice", language, { ownerAlwaysOn: true });
    if ("refuse" in who) return NextResponse.json({ success: false, say: who.refuse.say, language }, { status: who.refuse.status, ...noStore });
    const actor = { ...who.actor, via: "Muse (drive)", origin: new URL(request.url).origin };

    const history = (Array.isArray(body.history) ? (body.history as DriveTurn[]) : []).slice(-3);
    const answer = await driveTurn(actor, text, String(body.pendingId ?? ""), history);
    return NextResponse.json({ success: true, language, ...answer }, noStore);
  } catch (error) {
    console.error("[assistant drive]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "Something went wrong. Try again in a minute." }, { status: 500, ...noStore });
  }
}
