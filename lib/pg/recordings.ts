// Saved Recorder recordings (migration 108, account_recordings). Server only.
// A recording is saved only when staff tap Save. The transcript and Muse's
// notes are always kept; the audio only when staff chose "Keep the audio",
// and then only in the PRIVATE file store (lib/files.ts): its address is
// "/api/files/recordings/...", opened with the staff login or a short signed
// link, never a public link. Archived recordings are hidden, never deleted.

import { getSql } from "@/lib/db";
import { FILES_ROUTE, storedPathname, toStoredUrl } from "@/lib/files";

export const RECORDINGS_FOLDER = "recordings";

export type SavedRecording = {
  id: number;
  accountId: string;
  accountName: string;
  source: "recorded" | "uploaded";
  durationSeconds: number;
  transcript: string;
  summary: string;
  actionItems: string[];
  customerAsks: string[];
  /** "" = audio not kept. Else the private "/api/files/..." address. */
  audioUrl: string;
  audioType: string;
  createdBy: string;
  createdAt: string;
};

let readyCache = false;

/** True once migration 108 has run here. */
export async function recordingsReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`SELECT to_regclass('public.account_recordings') IS NOT NULL AS ok`) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map((item) => String(item ?? "").trim().slice(0, 300)).filter(Boolean).slice(0, 10) : []);

/**
 * The audio's address to save: only a file from the private store's
 * recordings folder (an upload's answer). Anything else is refused ("").
 */
export function privateRecordingUrl(url: unknown): string {
  const stored = toStoredUrl(String(url ?? ""));
  if (!stored.startsWith(FILES_ROUTE)) return "";
  const pathname = storedPathname(stored) ?? "";
  return pathname.startsWith(`${RECORDINGS_FOLDER}/`) ? stored : "";
}

export type NewRecording = {
  accountId: string;
  accountName: string;
  source: "recorded" | "uploaded";
  durationSeconds: number;
  transcript: string;
  summary: string;
  actionItems: unknown;
  customerAsks: unknown;
  audioUrl: string;
  audioType: string;
  audioBytes: number;
};

export async function saveRecording(input: NewRecording, by: string): Promise<number> {
  const rows = (await getSql()`
    INSERT INTO account_recordings (account_id, account_name, source, duration_seconds, transcript, summary, action_items, customer_asks, audio_url, audio_type, audio_bytes, created_by)
    VALUES (${input.accountId}, ${input.accountName.slice(0, 200)}, ${input.source}, ${Math.max(0, Math.round(input.durationSeconds))},
            ${input.transcript.slice(0, 200_000)}, ${input.summary.slice(0, 3000)}, ${JSON.stringify(list(input.actionItems))}::jsonb,
            ${JSON.stringify(list(input.customerAsks))}::jsonb, ${input.audioUrl}, ${input.audioType.slice(0, 80)}, ${Math.max(0, Math.round(input.audioBytes))}, ${by.slice(0, 80)})
    RETURNING id
  `) as { id: string }[];
  return Number(rows[0].id);
}

type Row = {
  id: string;
  account_id: string;
  account_name: string;
  source: string;
  duration_seconds: number;
  transcript: string;
  summary: string;
  action_items: unknown;
  customer_asks: unknown;
  audio_url: string;
  audio_type: string;
  created_by: string;
  created_at: string | Date;
};

/** An account's recordings, newest first (not archived). */
export async function listRecordings(accountId: string): Promise<SavedRecording[]> {
  const rows = (await getSql()`
    SELECT id, account_id, account_name, source, duration_seconds, transcript, summary, action_items, customer_asks, audio_url, audio_type, created_by, created_at
    FROM account_recordings WHERE account_id = ${accountId} AND archived_at IS NULL
    ORDER BY created_at DESC LIMIT 50
  `) as Row[];
  return rows.map((row) => ({
    id: Number(row.id),
    accountId: row.account_id,
    accountName: row.account_name,
    source: row.source === "uploaded" ? "uploaded" : "recorded",
    durationSeconds: Number(row.duration_seconds) || 0,
    transcript: row.transcript,
    summary: row.summary,
    actionItems: list(row.action_items),
    customerAsks: list(row.customer_asks),
    audioUrl: row.audio_url,
    audioType: row.audio_type,
    createdBy: row.created_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }));
}
