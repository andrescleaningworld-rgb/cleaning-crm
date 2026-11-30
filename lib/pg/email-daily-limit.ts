// ONE daily total for the bulk customer emails: customer check-ins
// (lib/pg/customer-checkin.ts) and the Email Blast (lib/pg/email-blast.ts).
// Server only.
//
// Resend's free plan sends 100 emails a day for the whole CRM. Check-ins and
// blasts share one limit (Settings -> Reminders & check-ins -> Email Blast,
// 90 to start, leaving 10 for everything else): every check-in and blast
// email that went today (New York day), sent or failed, counts against it,
// whichever feature sent it. What does not fit waits in its own queue for
// the next days.
//
// With the limit turned off (a paid Resend plan), blasts have no limit and
// check-ins keep their own cap of CHECKIN_DAILY_LIMIT check-ins a day, as
// before.

import { getSql } from "@/lib/db";
import { CHECKIN_DAILY_LIMIT } from "@/lib/customerCheckin";
import { getFeatureSetting } from "@/lib/pg/feature-settings";

const DAY = `(sent_at AT TIME ZONE 'America/New_York')::date = (now() AT TIME ZONE 'America/New_York')::date`;

async function tableExists(name: string): Promise<boolean> {
  const rows = (await getSql()`SELECT to_regclass(${`public.${name}`}) IS NOT NULL AS ok`) as { ok: boolean }[];
  return rows[0]?.ok === true;
}

/** Emails of one table that used Resend today, sent or failed. 0 before its migration. */
async function countToday(table: "customer_checkins" | "email_blast_recipients"): Promise<number> {
  if (!(await tableExists(table))) return 0;
  const rows = (await getSql().query(`SELECT count(*)::int AS n FROM ${table} WHERE status IN ('sent', 'failed') AND sent_at IS NOT NULL AND ${DAY}`)) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/** Check-in and blast emails that went today, together. */
export async function bulkEmailsToday(): Promise<{ checkins: number; blasts: number; total: number }> {
  const [checkins, blasts] = await Promise.all([countToday("customer_checkins"), countToday("email_blast_recipients")]);
  return { checkins, blasts, total: checkins + blasts };
}

/** How many more blast emails can go today (Infinity with the limit off). */
export async function blastRoomToday(): Promise<{ left: number; limitOn: boolean; dailyLimit: number }> {
  const setting = await getFeatureSetting("emailBlast");
  if (!setting.limitOn) return { left: Number.POSITIVE_INFINITY, limitOn: false, dailyLimit: setting.dailyLimit };
  return { left: Math.max(0, setting.dailyLimit - (await bulkEmailsToday()).total), limitOn: true, dailyLimit: setting.dailyLimit };
}

/** How many more check-ins can go today: what is left of the shared total, never more than CHECKIN_DAILY_LIMIT check-ins in a day. */
export async function checkinRoomToday(): Promise<number> {
  const [setting, today] = await Promise.all([getFeatureSetting("emailBlast"), bulkEmailsToday()]);
  const ownCap = Math.max(0, CHECKIN_DAILY_LIMIT - today.checkins);
  if (!setting.limitOn) return ownCap;
  return Math.min(ownCap, Math.max(0, setting.dailyLimit - today.total));
}
