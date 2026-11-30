// Email Blast: the words, the types and the email itself. Plain TS (no
// server imports), safe in the browser. Sending, history, templates:
// lib/pg/email-blast.ts. Unsubscribe link: lib/blastLink.ts.
//
// One email (subject, message, one optional PDF / picture) to many accounts.
// Built on the customer check-in: the same picker and saved lists, the same
// sender (crm@ on Resend), the same Welcome Packet frame for the email. Sent
// only after the confirm screen. Customer-facing words never say "sub": it
// is "your cleaning team".
//
// Two types:
//   promotion  (default) ends with an Unsubscribe link; accounts that
//              unsubscribed are skipped.
//   service    a service notice (holiday schedule, closures, policy changes):
//              goes to every account picked, with no Unsubscribe link.

import { WELCOME_COLORS as C, welcomeDocumentHtml, welcomeEsc as esc, welcomeFooterHtml, welcomeTopHtml } from "@/lib/welcomePacket";

export type BlastKind = "promotion" | "service";
export type BlastAudience = "all" | "manager" | "list" | "picked";
export type BlastStatus = "queued" | "sent" | "failed" | "skipped";

export const BLAST_KINDS: { value: BlastKind; label: string; text: string }[] = [
  { value: "promotion", label: "Promotion", text: "Has an Unsubscribe link. Skips accounts that unsubscribed." },
  { value: "service", label: "Service notice", text: "About their service (holidays, closures, policy). Goes to everyone picked. No Unsubscribe link." },
];

export const blastKindText = (kind: string) => (kind === "service" ? "Service notice" : "Promotion");
export const asBlastKind = (value: unknown): BlastKind => (value === "service" ? "service" : "promotion");

export const BLAST_AUDIENCE_TEXT: Record<BlastAudience, string> = {
  all: "All active accounts",
  manager: "By manager",
  list: "Saved list",
  picked: "Picked accounts",
};

export const BLAST_STATUS_TEXT: Record<BlastStatus, string> = { queued: "Waiting", sent: "Sent", failed: "Failed", skipped: "Skipped" };

/** The daily limit to start with (Resend's free plan allows 100 a day, every email counts; 10 stay free for the rest of the CRM). */
export const BLAST_DEFAULT_DAILY_LIMIT = 90;

/** The attachment: one PDF or picture, up to 10 MB (Resend takes 40 MB per email; most inboxes stop around 20). */
export const BLAST_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const BLAST_ATTACHMENT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp"];
export const BLAST_ATTACHMENT_EXTENSIONS = /\.(pdf|jpe?g|png|gif|webp)$/i;
export const BLAST_FOLDER = "email-blast";

export const SUBJECT_MAX = 200;
export const BODY_MAX = 10_000;

/** The placeholders the message and subject may use. */
export const BLAST_PLACEHOLDERS = [
  { key: "{{customer_name}}", text: "the contact's name (or \"there\")" },
  { key: "{{account_name}}", text: "the account's name" },
];

/** {{customer_name}} / {{account_name}} filled in. A missing contact name reads "there" ("Hi there,"). */
export function fillPlaceholders(text: string, values: { customerName: string; accountName: string }): string {
  const customer = values.customerName.trim() || "there";
  const account = values.accountName.trim() || "your location";
  return text.replace(/\{\{\s*customer_name\s*\}\}/gi, customer).replace(/\{\{\s*account_name\s*\}\}/gi, account);
}

/**
 * Text still in [BRACKETS] (a template's "[DATE]", "[YOUR MESSAGE]"…), to be
 * filled in before sending: each one once, as written. Empty when none is left.
 */
export function leftoverBrackets(...texts: string[]): string[] {
  const found = texts.flatMap((value) => value.match(/\[[^[\]\n]{1,60}\]/g) ?? []);
  return [...new Set(found)];
}

/** The first name of a contact ("Maria Lopez" -> "Maria"); "" when none. */
export function firstNameOf(name: string): string {
  const first = name.trim().split(/[\s,/&]+/)[0] ?? "";
  return /[a-z]/i.test(first) ? first : "";
}

export type BlastEmailInput = {
  subject: string;
  body: string;
  customerName: string;
  accountName: string;
  kind: BlastKind;
  /** Promotion only: the account's own Unsubscribe link. */
  unsubscribeUrl?: string;
  /** "[TEST] " in front of the subject, and a line saying it is a test. */
  test?: boolean;
};

const paragraphsHtml = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(
      (part) =>
        `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:${C.text};">${esc(part)
          .replace(/\n/g, "<br>")
          .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" style="color:${C.bar};">${url}</a>`)}</p>`
    )
    .join("");

/** The email one account gets: placeholders filled, the Welcome Packet frame, and (promotion) the Unsubscribe link. */
export function blastEmail(input: BlastEmailInput): { subject: string; html: string; text: string } {
  const values = { customerName: input.customerName, accountName: input.accountName };
  const subject = `${input.test ? "[TEST] " : ""}${fillPlaceholders(input.subject, values).replace(/\s+/g, " ").trim()}`;
  const body = fillPlaceholders(input.body, values).trim();
  const unsubscribe = input.kind === "promotion" && input.unsubscribeUrl ? input.unsubscribeUrl : "";
  const title = fillPlaceholders(input.subject, values).trim();
  const html =
    welcomeTopHtml(title) +
    (input.test
      ? `<div style="background:#fef3c7;padding:10px 16px;font-size:14px;color:#92400e;">This is a test. Only you got it.</div>`
      : "") +
    `<div style="background:#ffffff;padding:18px 16px 8px;">${paragraphsHtml(body)}</div>` +
    welcomeFooterHtml() +
    (unsubscribe
      ? `<p style="margin:12px 0 0;font-size:12px;color:${C.muted};text-align:center;">Don't want emails like this? <a href="${esc(unsubscribe)}" style="color:${C.muted};">Unsubscribe</a>.</p>`
      : "");
  const text = [...(input.test ? ["This is a test. Only you got it.", ""] : []), body, ...(unsubscribe ? ["", `Unsubscribe: ${unsubscribe}`] : [])].join("\n");
  return { subject, html: welcomeDocumentHtml(subject, html), text };
}

/* ---------- what the staff page reads ---------- */

export type BlastSkip = { accountId: string; accountName: string; reason: string };

export type BlastTemplate = {
  id: number;
  name: string;
  kind: BlastKind;
  subject: string;
  body: string;
  attachment: BlastAttachment | null;
  createdBy: string;
  updatedAt: string;
};

export type BlastAttachment = { url: string; name: string; type: string; size: number };

export type BlastSummary = {
  id: number;
  createdAt: string;
  createdBy: string;
  kind: BlastKind;
  templateName: string;
  subject: string;
  audience: BlastAudience;
  audienceLabel: string;
  attachmentName: string;
  total: number;
  sent: number;
  queued: number;
  failed: number;
  /** Left out when it was sent, and the ones skipped when their turn came. */
  skipped: number;
};

export type BlastRecipient = {
  id: number;
  accountId: string;
  accountName: string;
  email: string;
  status: BlastStatus;
  sentAt: string;
  error: string;
};

/** "120 of 300 sent, the rest go out over the next days." */
export function blastProgressText(b: Pick<BlastSummary, "total" | "sent" | "queued" | "failed">): string {
  const parts = [`${b.sent} of ${b.total} sent`];
  if (b.failed) parts.push(`${b.failed} failed`);
  if (b.queued) parts.push(b.queued === 1 ? "1 waits for tomorrow" : `the other ${b.queued} go out over the next days`);
  return parts.join(", ");
}

/** "1.2 MB" */
export function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
