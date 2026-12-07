// Recorder: Muse's summary, action items and customer asks for a transcript
// (lib/museRecording.ts). Staff only (behind the staff login in proxy.ts,
// NOT under /api/muse; checked again here). Nothing is saved: staff read it
// first and tap Save (../route.ts).
//
// POST { transcript, accountName }   { notes: { summary, actionItems, customerAsks } }
// Cost: about $0.0064 a recording plus $0.00025 a minute of audio.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { museOn } from "@/lib/muse";
import { museRecordingNotes } from "@/lib/museRecording";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function POST(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    const body = (await request.json().catch(() => ({}))) as { transcript?: unknown; accountName?: unknown };
    const transcript = String(body.transcript ?? "").trim();
    if (!transcript) return refuse("There are no words to read.", 400);
    if (!museOn()) return refuse("Muse is not turned on yet.", 503);
    const notes = await museRecordingNotes({ transcript, accountName: String(body.accountName ?? "") });
    if (!notes) return refuse("Muse did not answer. Try again in a minute.", 502);
    return NextResponse.json({ success: true, notes }, noStore);
  } catch (error) {
    console.error("[recordings/notes]", error instanceof Error ? error.message : error);
    return refuse("Muse did not answer. Try again in a minute.", 500);
  }
}
