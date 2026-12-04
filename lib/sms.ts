// Requires TEXTBELT_API_KEY in .env.local. Best-effort only: every call is
// wrapped so a Textbelt outage or missing key never breaks the caller's
// request — same "never throws" convention as lib/googleCalendar.ts.

import { isOutboundDryRun, logDryRun } from "./outbound";

const SMS_MAX_BYTES = 140;

// Textbelt bills by segment past 140 bytes, and non-ASCII punctuation (curly
// quotes, em dashes, ellipses) silently pushes a message into multi-segment
// GSM-7/UCS-2 encoding — this collapses those back to plain ASCII before
// truncating so callers can build messages from free-text sheet fields
// without hand-sanitizing every string themselves. \n is explicitly kept
// alongside the printable-ASCII range: multi-line bodies (title/description/
// link) rely on it as their only separator, and \x20-\x7E excludes it like
// any other control character — omitting it here silently glued every line
// of a message together with no separator at all.
export function sanitizeSmsText(text: string, maxBytes: number = SMS_MAX_BYTES): string {
  const asciiOnly = text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E\n]/g, "");

  return asciiOnly.length > maxBytes ? asciiOnly.slice(0, maxBytes) : asciiOnly;
}

// Single-segment GSM-7 budget. Callers that want the full body sent
// regardless of segment count (see notifyManagerOfNewToDo and its
// account/complaint equivalents) pass sanitizeSmsText(text, Infinity) rather
// than truncating — this just logs so segment count stays visible.
const SMS_SEGMENT_WARN_LENGTH = 160;

// Exported so the /to-do quota banner (app/api/to-do/sms-quota/route.ts)
// uses the exact same cutoff as this file's own console.warn below, rather
// than a second hardcoded number that could drift out of sync with it.
export const SMS_LOW_QUOTA_THRESHOLD = 50;

// Textbelt's own error text sometimes embeds a live URL containing the
// caller's API key — confirmed live: an "Out of quota" response reads
// "Out of quota. Refill at https://textbelt.com/purchase?key=<the active
// key>". That went straight into console.error unfiltered and leaked a
// real key into Vercel's logs. Strips any URL out of third-party error
// text before it's ever logged, protecting whichever key is active at the
// time regardless of today's specific rotation.
function redactUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, "[URL removed]");
}

// TEXT_LINKS_ALLOWED=1 (in Vercel) puts links back in texts, once Textbelt
// approves links. Default is off: Textbelt refuses every text with a web
// address until the account is verified ("ability to send URLs via text is
// limited to verified accounts"), so no text carries a link until then.
// SMS_INCLUDE_LINKS=1 is the old name of the same switch and still works.
export function smsLinksOn(): boolean {
  return process.env.TEXT_LINKS_ALLOWED === "1" || process.env.SMS_INCLUDE_LINKS === "1";
}

/** Textbelt's credit after this text: the Pin Board warning and the low-credit email (lib/pg/sms-credit.ts). Never throws. */
async function noteCredit(quota: number | undefined): Promise<void> {
  if (typeof quota !== "number") return;
  try {
    const { recordSmsCredit } = await import("@/lib/pg/sms-credit");
    await recordSmsCredit(quota);
  } catch (error) {
    console.error("[sms] credit not saved:", error instanceof Error ? error.message : error);
  }
}

/** One row in the text log (migration 106, lib/pg/sms-sends.ts): last 4 digits, feature, result. Never throws. */
async function logSend(phone: string, feature: string, result: { success: boolean; textId?: string | number; quotaRemaining?: number; error?: string }): Promise<void> {
  try {
    const { recordSmsSend } = await import("@/lib/pg/sms-sends");
    await recordSmsSend({ phone, feature, ...result });
  } catch (error) {
    console.error("[sms] text log not written:", error instanceof Error ? error.message : error);
  }
}

const SMS_NO_LINK_LINE = {
  staff: "Open the Cleaning World app to see it.",
  // Subcontractors use the sub portal, not the staff pages.
  sub: "Open your Cleaning World portal to see it.",
} as const;

/** The last line of a text: the link when links are on, a plain line when they are off. */
export function smsLastLine(link: string, reader: keyof typeof SMS_NO_LINK_LINE): string {
  return smsLinksOn() ? link : SMS_NO_LINK_LINE[reader];
}

// Safety net for sendSms: with links off, any web address still in a message
// is taken out, so one forgotten link cannot get a text refused.
// A web address: http(s)://..., www...., or a bare name such as
// cleaningworld.com/page (but not the end of an email address).
const WEB_ADDRESS = /(?:https?:\/\/|www\.)\S+|(?<![@\w.-])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|us|app|info|biz)\b(?:\/\S*)?/gi;

function hasLink(text: string): boolean {
  return text.search(WEB_ADDRESS) !== -1;
}

function stripLinks(text: string): string {
  return text
    .replace(WEB_ADDRESS, "")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export async function sendSms(
  phone: string,
  rawMessage: string,
  routeContext: string = "unknown"
): Promise<{ success: boolean; quotaRemaining?: number; textId?: string | number; /** Why it failed: Textbelt's own words, web addresses taken out (they can hold the key). */ error?: string }> {
  const last4 = phone.slice(-4);
  const strip = !smsLinksOn() && hasLink(rawMessage);
  const message = strip ? stripLinks(rawMessage) : rawMessage;
  if (strip) {
    console.warn(`[sms] took a web address out of the message (${routeContext}): TEXT_LINKS_ALLOWED is not on`);
  }

  if (isOutboundDryRun()) {
    logDryRun("sms", `(${routeContext}) to ***${last4}: ${message}`);
    return { success: true, textId: "dry-run" };
  }

  // Safety limit (lib/pg/sms-sends.ts): 30 texts an hour, 150 a day. At the
  // limit nothing goes to Textbelt; the try is logged, the board shows
  // "Texts paused" and the office gets one email.
  try {
    const { notePause, smsLimitHit } = await import("@/lib/pg/sms-sends");
    const pause = await smsLimitHit();
    if (pause) {
      const error = `Stopped: safety limit of ${pause.limit} texts ${pause.window === "hour" ? "per hour" : "per day"} reached`;
      console.error(`[sms] ${error} (${routeContext}) to ***${last4}`);
      await logSend(phone, routeContext, { success: false, error });
      await notePause(pause, routeContext);
      return { success: false, error };
    }
  } catch (error) {
    console.error("[sms] limit check failed (texts not stopped):", error instanceof Error ? error.message : error);
  }

  if (message.length > SMS_SEGMENT_WARN_LENGTH) {
    console.warn(
      `[sms] message is ${message.length} chars (${routeContext}) — exceeds one SMS segment (${SMS_SEGMENT_WARN_LENGTH}), Textbelt will send multi-segment`
    );
  }

  try {
    const response = await fetch("https://textbelt.com/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone,
        message,
        key: process.env.TEXTBELT_API_KEY,
      }),
    });

    const data = (await response.json()) as {
      success?: boolean;
      quotaRemaining?: number;
      // Only present when success=true (Textbelt's own docs) — this is what
      // GET https://textbelt.com/status/:textId needs to look up delivery
      // status (DELIVERED/SENT/SENDING/FAILED/UNKNOWN) after the fact.
      // Previously discarded entirely, which made a "logged success but no
      // text arrived" report unactionable — nothing to look up.
      textId?: string | number;
      error?: string;
    };

    // Textbelt's whole reply. Web addresses are taken out first: its error
    // text can hold a link with the key in it.
    console.log(`[sms] textbelt reply (${routeContext}) http=${response.status}: ${redactUrls(JSON.stringify(data))}`);

    if (!data.success) {
      const safeError = data.error ? redactUrls(data.error) : "Textbelt returned success:false";
      console.error(`[sms] failed (${routeContext}) to ***${last4}: ${safeError}`);
      // Textbelt includes quotaRemaining on failure responses too (confirmed
      // live: an "Out of quota" error came back with quotaRemaining:0) — this
      // was previously dropped here, which meant fetchLatestSmsQuota (the
      // /to-do low-quota banner) could only ever see a number from a
      // successful send. With quota actually at 0, every send has been
      // failing, so that banner had no way to ever fire despite the account
      // being fully depleted.
      await noteCredit(data.quotaRemaining);
      await logSend(phone, routeContext, { success: false, quotaRemaining: data.quotaRemaining, error: safeError });
      return { success: false, quotaRemaining: data.quotaRemaining, error: safeError };
    }

    console.log(
      `[sms] sent (${routeContext}) to ***${last4}, quotaRemaining=${data.quotaRemaining}, textId=${data.textId}`
    );
    if (typeof data.quotaRemaining === "number" && data.quotaRemaining < SMS_LOW_QUOTA_THRESHOLD) {
      console.warn(`[sms] quota low: ${data.quotaRemaining} remaining`);
    }
    await noteCredit(data.quotaRemaining);
    await logSend(phone, routeContext, { success: true, quotaRemaining: data.quotaRemaining, textId: data.textId });

    return { success: true, quotaRemaining: data.quotaRemaining, textId: data.textId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[sms] threw (${routeContext}) to ***${last4}:`, redactUrls(message));
    await logSend(phone, routeContext, { success: false, error: `Could not reach Textbelt: ${redactUrls(message)}` });
    return { success: false, error: `Could not reach Textbelt: ${redactUrls(message)}` };
  }
}
