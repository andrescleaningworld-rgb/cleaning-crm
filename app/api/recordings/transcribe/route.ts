// Recorder: one WAV piece (2 minutes, made in the browser by
// app/components/recorder/audio.ts) to text with Meta's speech-to-text
// (lib/museTranscribe.ts). Staff only: proxy.ts keeps every /api path behind
// the staff login unless it is listed as public, and this one is not (NOT
// under /api/muse). Checked again here.
//
// POST body: the WAV bytes (Content-Type audio/wav)   { text, durationMs }
// Cost: $0.003 a minute of audio. Nothing is saved; the audio is not kept here.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { MAX_PIECE_BYTES, transcribeWav } from "@/lib/museTranscribe";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function POST(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_PIECE_BYTES) return refuse("That piece is too big.", 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > MAX_PIECE_BYTES) return refuse("That piece is too big.", 413);
    const result = await transcribeWav(bytes);
    if ("error" in result) return refuse(result.error, result.status);
    return NextResponse.json({ success: true, text: result.text, durationMs: result.durationMs }, noStore);
  } catch (error) {
    console.error("[recordings/transcribe]", error instanceof Error ? error.message : error);
    return refuse("That piece did not transcribe.", 500);
  }
}
