// Speech to text by Meta (Muse Voice Transcribe) for the Recorder. Server only.
//
// Meta's file endpoint (dev.meta.ai/docs/api-reference/voice/transcribe):
//   POST https://api.meta.ai/v1/asr/transcribe, Bearer MODEL_API_KEY,
//   multipart/form-data with two parts: "request" (JSON settings) and "audio".
//   Only WAV: mono, 16-bit PCM, 16 or 24 kHz. At most 10 minutes and 32 MB.
// The browser makes those WAV pieces itself (app/components/recorder/audio.ts):
// 2 minutes each at 16 kHz (about 3.8 MB), under Vercel's 4.5 MB request limit.
//
// Cost: $0.18 per hour of audio ($0.003 a minute), billed per whole second.
// Failed requests and 429s are not billed. Muse's notes afterwards: see
// lib/museRecording.ts.
//
// Never logs the audio or the words. Never throws: { error } instead.

import { museOn } from "@/lib/muse";

export const TRANSCRIBE_MODEL = "muse-voice-transcribe-1.0";
const TRANSCRIBE_URL = "https://api.meta.ai/v1/asr/transcribe";
const TIMEOUT_MS = 120_000;
/** What one piece may be: Vercel takes 4.5 MB a request; the browser sends about 3.8 MB. */
export const MAX_PIECE_BYTES = 4_300_000;

export type TranscribeResult = { text: string; durationMs: number } | { error: string; status: number };

/** A RIFF/WAVE file: the first bytes say so. */
export function looksLikeWav(bytes: Uint8Array): boolean {
  const tag = (from: number) => String.fromCharCode(...bytes.slice(from, from + 4));
  return bytes.length > 44 && tag(0) === "RIFF" && tag(8) === "WAVE";
}

/** One WAV piece to text. */
export async function transcribeWav(wav: Uint8Array): Promise<TranscribeResult> {
  if (!museOn()) return { error: "Muse is not turned on yet.", status: 503 };
  if (!looksLikeWav(wav)) return { error: "That piece is not WAV audio.", status: 400 };
  const form = new FormData();
  // English first; Spanish too (staff and customers speak both). A hint, not forced.
  form.append("request", new Blob([JSON.stringify({ model: TRANSCRIBE_MODEL, audioEncoding: "WAV", mode: "PUSH_TO_TALK", languageBias: ["English", "Spanish"] })], { type: "application/json" }));
  form.append("audio", new Blob([wav.slice().buffer as ArrayBuffer], { type: "audio/wav" }), "piece.wav");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${(process.env.MODEL_API_KEY ?? "").trim()}`, Accept: "application/json" },
      body: form,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      console.error(`[muse transcribe] ${response.status}`);
      if (response.status === 429) return { error: "Muse is busy. Trying again…", status: 429 };
      return { error: "That piece did not transcribe.", status: 502 };
    }
    const data = (await response.json().catch(() => ({}))) as { transcript?: unknown; audioDurationMs?: unknown };
    return { text: typeof data.transcript === "string" ? data.transcript.trim() : "", durationMs: Number(data.audioDurationMs) || 0 };
  } catch (error) {
    console.error("[muse transcribe]", controller.signal.aborted ? "timed out" : error instanceof Error ? error.message : error);
    return { error: controller.signal.aborted ? "That piece took too long." : "That piece did not transcribe.", status: 502 };
  } finally {
    clearTimeout(timer);
  }
}
