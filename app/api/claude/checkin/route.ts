// The Personal Assistant's heads-up (lib/claude/personal.ts headsUp): when
// someone opens the assistant, one sentence for them by first name: papers
// stuck in their board square, new complaints on their accounts, to-dos due
// today. Staff login; the same on/off as the assistant. Read only.
//
// GET ?language=en|es → { success, say, stuckPins, newComplaints, dueToday }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { actorFor } from "@/lib/assistant/core";
import { headsUp } from "@/lib/claude/personal";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, say: "Log in first." }, { status: 401, ...noStore });
    const language = request.nextUrl.searchParams.get("language") === "es" ? "es" : "en";
    const who = await actorFor(identity.accountId, "claude", language, { ownerAlwaysOn: true });
    if ("refuse" in who) return NextResponse.json({ success: false, say: who.refuse.say }, { status: who.refuse.status, ...noStore });
    return NextResponse.json({ success: true, ...(await headsUp(who.actor)) }, noStore);
  } catch (error) {
    console.error("[claude checkin]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, say: "" }, { status: 500, ...noStore });
  }
}
