// Recorder: save a recording (only when staff tap Save) and list an account's
// recordings (lib/pg/recordings.ts, migration 108). Staff only: behind the
// staff login in proxy.ts (NOT under /api/muse), checked again here.
//
// GET  ?accountId=   { recordings }   audio addresses are the private "/api/files/..." route (staff login)
// POST { accountId, accountName, source, durationSeconds, transcript, summary, actionItems, customerAsks, audio?: { url, contentType, size } }
//      { id }   audio only when "Keep the audio" was Yes and the file is in the private store's recordings folder

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { listRecordings, privateRecordingUrl, recordingsReady, saveRecording } from "@/lib/pg/recordings";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });
const NOT_READY = "Recordings are not turned on here yet (migration 108).";

export async function GET(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    if (!(await recordingsReady())) return NextResponse.json({ success: true, ready: false, recordings: [] }, noStore);
    const accountId = String(request.nextUrl.searchParams.get("accountId") ?? "").trim();
    if (!accountId) return refuse("Which account?", 400);
    return NextResponse.json({ success: true, ready: true, recordings: await listRecordings(accountId) }, noStore);
  } catch (error) {
    console.error("[recordings GET]", error instanceof Error ? error.message : error);
    return refuse("The recordings did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    if (!(await recordingsReady())) return refuse(NOT_READY, 503);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const accountId = String(body.accountId ?? "").trim().slice(0, 120);
    const transcript = String(body.transcript ?? "").trim();
    if (!accountId) return refuse("Pick the account first.", 400);
    if (!transcript) return refuse("There is no transcript to save.", 400);
    const audio = (body.audio ?? null) as { url?: unknown; contentType?: unknown; size?: unknown } | null;
    const audioUrl = audio ? privateRecordingUrl(audio.url) : "";
    if (audio && !audioUrl) return refuse("The audio was not in the private store, so it was not kept. Save again without it.", 400);
    const id = await saveRecording(
      {
        accountId,
        accountName: String(body.accountName ?? ""),
        source: body.source === "uploaded" ? "uploaded" : "recorded",
        durationSeconds: Number(body.durationSeconds) || 0,
        transcript,
        summary: String(body.summary ?? ""),
        actionItems: body.actionItems,
        customerAsks: body.customerAsks,
        audioUrl,
        audioType: audioUrl ? String(audio?.contentType ?? "") : "",
        audioBytes: audioUrl ? Number(audio?.size) || 0 : 0,
      },
      identity.name || identity.role || ""
    );
    return NextResponse.json({ success: true, id }, noStore);
  } catch (error) {
    console.error("[recordings POST]", error instanceof Error ? error.message : error);
    return refuse("The recording did not save. Try again.", 500);
  }
}
