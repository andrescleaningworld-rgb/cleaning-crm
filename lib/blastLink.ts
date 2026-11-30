// The Email Blast's Unsubscribe link: /unsubscribe/<token>. Opens with no
// login. Server only. The same protection as the check-in link
// (lib/checkinLink.ts): the token carries the blast email's id (one row of
// email_blast_recipients), signed with HMAC-SHA256 under its own label with
// the customer portal's secret (nothing new to set up). It works for a year:
// an unsubscribe link should keep working long after the email.
// Id 0 is "Send test to me": the page shows, nothing is saved.

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const UNSUBSCRIBE_PATH = "/unsubscribe";
const LINK_DAYS = 365;

function key(): Buffer {
  const secret = process.env.PORTAL_SESSION_PASSWORD || process.env.SUB_SESSION_PASSWORD || "";
  if (secret.length < 32) throw new Error("PORTAL_SESSION_PASSWORD must be set and at least 32 characters.");
  return Buffer.from(hkdfSync("sha256", secret, "cleaning-crm", "email-blast-unsubscribe-v1", 32));
}

const sign = (body: string) => createHmac("sha256", key()).update(body).digest().subarray(0, 16).toString("base64url");

export function unsubscribeToken(recipientId: number, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ r: recipientId, e: Math.floor(now / 1000) + LINK_DAYS * 86_400 })).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** The blast email's id of a good, unexpired token (0 = the test); null otherwise. */
export function readUnsubscribeToken(token: string, now = Date.now()): number | null {
  const [body, signature, extra] = String(token ?? "").split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { r?: unknown; e?: unknown };
    if (typeof claims.r !== "number" || !Number.isInteger(claims.r) || claims.r < 0 || typeof claims.e !== "number") return null;
    return claims.e * 1000 < now ? null : claims.r;
  } catch {
    return null;
  }
}

export const unsubscribeUrl = (origin: string, token: string) => `${origin.replace(/\/$/, "")}${UNSUBSCRIBE_PATH}/${token}`;
