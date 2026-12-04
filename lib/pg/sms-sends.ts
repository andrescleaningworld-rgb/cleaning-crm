// The text log (migration 106): one row per text sent through Textbelt,
// written by lib/sms.ts sendSms. Server only.
//
// Only the last 4 digits of the number, never the message. Writing the log
// never changes or stops a text: a failure here is only a console line.
// Before migration 106 runs, nothing is written.
//
// Safety limit (Dec 4 2026, after a Textbelt key was drained): sendSms asks
// smsLimitHit() before every text. Once 30 texts went out in the last hour,
// or 150 in the last 24 hours, it stops sending until the count drops back
// under the limit. The Pin Board and TV show it (smsCredit().paused) and the
// office gets one email per pause. The limits can be changed in Vercel with
// SMS_LIMIT_PER_HOUR / SMS_LIMIT_PER_DAY.

import { getSql } from "@/lib/db";
import { sendStaffNotification } from "@/lib/email";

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

const limitFromEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
};

/** Texts that went out (Textbelt said success) allowed in a rolling hour and a rolling 24 hours. */
export const smsLimits = () => ({ hour: limitFromEnv("SMS_LIMIT_PER_HOUR", 30), day: limitFromEnv("SMS_LIMIT_PER_DAY", 150) });

export type SmsPause = {
  window: "hour" | "day";
  limit: number;
  /** About when sending starts again by itself (the oldest counted text leaves the window). */
  until: string;
};

/**
 * The limit that is reached right now, or null when texts may go out. Fails
 * open (null) when the log cannot be read: a database problem must not stop
 * every text, and with the database down nothing in the app can send anyway.
 */
export async function smsLimitHit(): Promise<SmsPause | null> {
  try {
    if (!(await sendsReady())) return null;
    const limits = smsLimits();
    const rows = (await getSql()`
      SELECT count(*) FILTER (WHERE sent_at > now() - interval '1 hour')::int AS hour_count,
             count(*)::int AS day_count,
             min(sent_at) FILTER (WHERE sent_at > now() - interval '1 hour') AS hour_oldest,
             min(sent_at) AS day_oldest
      FROM sms_sends WHERE success AND sent_at > now() - interval '24 hours'
    `) as { hour_count: number; day_count: number; hour_oldest: string | Date | null; day_oldest: string | Date | null }[];
    const row = rows[0];
    if (!row) return null;
    const later = (at: string | Date | null, ms: number) => new Date((at ? new Date(at).getTime() : Date.now()) + ms).toISOString();
    if (Number(row.day_count) >= limits.day) return { window: "day", limit: limits.day, until: later(row.day_oldest, 24 * 3_600_000) };
    if (Number(row.hour_count) >= limits.hour) return { window: "hour", limit: limits.hour, until: later(row.hour_oldest, 3_600_000) };
    return null;
  } catch (error) {
    console.error("[sms] limit check failed (texts not stopped):", error instanceof Error ? error.message : error);
    return null;
  }
}

const PAUSE_KEY = "sms_limit_alert";
/** Who hears that texts were paused (the same inbox as the low-credit email). */
const PAUSE_ALERT_EMAIL = "info@cleaningworldinc.com";

/** A text was stopped by the limit: one email to the office per pause (not again within the same window). Never throws. */
export async function notePause(pause: SmsPause, feature: string): Promise<void> {
  try {
    const windowMs = pause.window === "hour" ? 3_600_000 : 24 * 3_600_000;
    const rows = (await getSql()`SELECT value FROM feature_settings WHERE key = ${PAUSE_KEY} LIMIT 1`) as { value: { at?: string } | null }[];
    const last = rows[0]?.value?.at ? new Date(rows[0].value.at).getTime() : 0;
    if (Date.now() - last < windowMs) return;
    await getSql()`
      INSERT INTO feature_settings (key, value, updated_by, updated_at) VALUES (${PAUSE_KEY}, ${JSON.stringify({ at: new Date().toISOString(), window: pause.window })}::jsonb, 'Text limit', now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
    `;
    const per = pause.window === "hour" ? "in the last hour" : "in the last 24 hours";
    const restart = new Date(pause.until).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    await sendStaffNotification(PAUSE_ALERT_EMAIL, `Texts paused: ${pause.limit} texts ${per}`, [
      `The app sent ${pause.limit} texts ${per}, its safety limit, so it stopped sending texts.`,
      `The text that was stopped: ${feature}. Every try is in the text log (sms_sends).`,
      `Texts start again by themselves at about ${restart} (New York time).`,
      "If this many texts was not expected, check the text log before then.",
    ]);
  } catch (error) {
    console.error("[sms] pause alert:", error instanceof Error ? error.message : error);
  }
}
