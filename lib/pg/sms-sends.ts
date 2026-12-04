// The text log (migration 106): one row per text sent through Textbelt,
// written by lib/sms.ts sendSms. Server only.
//
// Only the last 4 digits of the number, never the message. Writing the log
// never changes or stops a text: a failure here is only a console line.
// Before migration 106 runs, nothing is written.

import { getSql } from "@/lib/db";

let ready: boolean | null = null;

async function sendsReady(): Promise<boolean> {
  if (ready) return true;
  try {
    const rows = (await getSql()`SELECT to_regclass('public.sms_sends') IS NOT NULL AS ok`) as { ok: boolean }[];
    ready = rows[0]?.ok === true;
  } catch {
    ready = false;
  }
  return ready;
}

export type SmsSend = {
  phone: string;
  feature: string;
  success: boolean;
  textId?: string | number;
  quotaRemaining?: number;
  error?: string;
};

/** One log row. Never throws. */
export async function recordSmsSend(send: SmsSend): Promise<void> {
  try {
    if (!(await sendsReady())) return;
    const last4 = String(send.phone ?? "").replace(/\D/g, "").slice(-4);
    const quota = typeof send.quotaRemaining === "number" && Number.isFinite(send.quotaRemaining) ? Math.round(send.quotaRemaining) : null;
    await getSql()`
      INSERT INTO sms_sends (to_last4, feature, success, text_id, quota_remaining, error)
      VALUES (${last4}, ${String(send.feature ?? "").slice(0, 120)}, ${send.success}, ${send.textId !== undefined ? String(send.textId) : ""}, ${quota}, ${String(send.error ?? "").slice(0, 300)})
    `;
  } catch (error) {
    console.error("[sms] text log not written:", error instanceof Error ? error.message : error);
  }
}
