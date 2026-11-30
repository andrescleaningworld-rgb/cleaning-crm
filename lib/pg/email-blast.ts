// Email Blast: the database side (migration 094). Server only. Words, types
// and the email: lib/emailBlast.ts. Unsubscribe link: lib/blastLink.ts.
//
// Built on the customer check-in (lib/pg/customer-checkin.ts), not a second
// email system: the same address rule (pickCheckinEmail: the account's
// email, then its contacts', never a billing robot), the same saved lists
// (checkin_lists), the same sender (lib/email.ts, crm@ on Resend) and the
// same Email log. Nothing is sent by itself: a blast goes out only when
// someone presses Send on the confirm screen.
//
//   previewBlast()      who gets it, who is left out and why, the email
//   sendBlast()         writes the blast and one 'queued' row per email,
//                       then sends what today's limit allows
//   sendQueuedBlasts()  sends what is still queued (every Send, and the daily
//                       job /api/cron/email-blast): a big blast goes out over
//                       the next days by itself
// Without an attachment, emails go in Resend batches (up to 100 in one
// call). Resend's batch takes no attachments, so a blast with one goes one
// email at a time, a little over half a second apart.
//
// The daily limit (Settings, 90 to start) is ONE total shared with the
// customer check-ins (lib/pg/email-daily-limit.ts): every blast and check-in
// email sent that day (New York day), sent or failed, counts against it, so
// together they never pass Resend's 100 a day. It can be turned off.
//
// A row is claimed (queued -> sent) before its email goes, so two runs never
// send the same one; a failed send is marked 'failed' with the reason.
//
// Left out: test and cancelled accounts, no email, billing inbox only, the
// same address already on another account in the blast, and (promotion
// only) accounts that unsubscribed from blasts or stopped the check-in
// emails. A service notice goes to everyone picked.

import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import { sendHtmlEmail, sendHtmlEmailBatch, type BatchEmail, type EmailAttachment } from "@/lib/email";
import { openStoredFile } from "@/lib/files";
import { blastRoomToday } from "@/lib/pg/email-daily-limit";
import { accountLive } from "@/lib/pg/account-live";
import { unsubscribeToken, unsubscribeUrl } from "@/lib/blastLink";
import { BILLING_ONLY_REASON, pickCheckinEmail } from "@/lib/customerCheckin";
import {
  asBlastKind,
  blastEmail,
  blastKindText,
  firstNameOf,
  type BlastAttachment,
  type BlastAudience,
  type BlastKind,
  type BlastRecipient,
  type BlastSkip,
  type BlastStatus,
  type BlastSummary,
  type BlastTemplate,
} from "@/lib/emailBlast";

const clean = (value: unknown) => String(value ?? "").trim();
const iso = (value: unknown) => {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
};
/** Resend allows 2 calls a second: a little more than half a second between them. */
const SEND_GAP_MS = 600;
/** One run stops starting new sends after this long (the routes allow 300 s); the rest stay queued. */
const RUN_BUDGET_MS = 240_000;
/** At most this many emails in one run (with the limit off, the next run sends the rest). */
const RUN_MAX = 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let readyCache = false;

/** Migration 094 is in. */
export async function blastReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.email_blasts') IS NOT NULL
         AND to_regclass('public.email_blast_recipients') IS NOT NULL
         AND to_regclass('public.email_blast_optouts') IS NOT NULL
         AND to_regclass('public.email_blast_templates') IS NOT NULL AS ok
    `) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

export const BLAST_NOT_READY = "Email Blast needs migration 094 first.";

async function tableExists(name: string): Promise<boolean> {
  const rows = (await getSql()`SELECT to_regclass(${`public.${name}`}) IS NOT NULL AS ok`) as { ok: boolean }[];
  return rows[0]?.ok === true;
}

/* ---------- who gets it ---------- */

type Candidate = {
  id: string;
  account_name: string;
  status_key: string;
  is_test: boolean;
  email: string;
  billing_only: boolean;
  contact_name: string;
  unsubscribed: boolean;
  stopped_checkins: boolean;
};

/** Each account with what decides whether it gets the blast, and the address and contact name it goes to. */
async function candidates(accountIds: string[]): Promise<Candidate[]> {
  const ids = [...new Set(accountIds.map(clean).filter(Boolean))];
  if (ids.length === 0) return [];
  const [contacts, checkinStops] = await Promise.all([tableExists("account_contacts"), tableExists("customer_checkin_optouts")]);
  const rows = (await getSql().query(
    `SELECT a.id, a.account_name, a.status_key, a.is_test,
            -- Every address on file with its person, in order: the account's, its main contact's, its other contacts'.
            json_build_array(json_build_object('e', btrim(COALESCE(a.email, '')), 'n', btrim(COALESCE(a.contact_name, ''))))::jsonb
            ${contacts ? `|| COALESCE((SELECT jsonb_agg(jsonb_build_object('e', btrim(c.email), 'n', btrim(c.name)) ORDER BY c.is_main DESC, c.id) FROM account_contacts c WHERE c.account_id = a.id AND c.removed_at IS NULL AND btrim(c.email) <> ''), '[]'::jsonb)` : ""} AS people,
            EXISTS (SELECT 1 FROM email_blast_optouts o WHERE o.account_id = a.id) AS unsubscribed,
            ${checkinStops ? "EXISTS (SELECT 1 FROM customer_checkin_optouts o WHERE o.account_id = a.id)" : "false"} AS stopped_checkins
     FROM accounts a
     WHERE a.id = ANY($1::text[]) AND ${accountLive("a")}
     ORDER BY a.account_name`,
    [ids]
  )) as (Omit<Candidate, "email" | "billing_only" | "contact_name"> & { people: { e: string; n: string }[] | null })[];
  return rows.map(({ people, ...row }) => {
    const list = (people ?? []).filter((p) => clean(p.e));
    const picked = pickCheckinEmail(list.map((p) => p.e));
    // The name that goes with the picked address ("Maria" from "Maria Lopez").
    const owner = list.find((p) => p.e.toLowerCase().split(/[,;\s]+/).includes(picked.email.toLowerCase()));
    return { ...row, email: picked.email, billing_only: picked.billingOnly, contact_name: firstNameOf(clean(owner?.n)) };
  });
}

const isCancelled = (c: Candidate) => ["cancelled", "canceled"].includes(clean(c.status_key).toLowerCase());

/** Why this account is left out ("" = it gets one). */
function skipReason(c: Candidate, kind: BlastKind): string {
  if (c.is_test) return "Test account";
  if (isCancelled(c)) return "Cancelled";
  if (kind === "promotion" && c.unsubscribed) return "Unsubscribed";
  if (kind === "promotion" && c.stopped_checkins) return "Stopped the check-in emails";
  if (c.billing_only) return BILLING_ONLY_REASON;
  if (!c.email) return "No email";
  return "";
}

type Split = { going: Candidate[]; skipped: BlastSkip[] };

/** Who gets it and who is left out (and why). The same address on two accounts goes once. */
async function split(accountIds: string[], kind: BlastKind): Promise<Split> {
  const list = await candidates(accountIds);
  const found = new Set(list.map((c) => c.id));
  const skipped: BlastSkip[] = [...new Set(accountIds.map(clean))]
    .filter((id) => id && !found.has(id))
    .map((id) => ({ accountId: id, accountName: id, reason: "Account not found" }));
  const going: Candidate[] = [];
  const byEmail = new Map<string, string>();
  for (const c of list) {
    const reason = skipReason(c, kind);
    const twin = c.email ? byEmail.get(c.email.toLowerCase()) : undefined;
    if (reason) skipped.push({ accountId: c.id, accountName: c.account_name, reason });
    else if (twin) skipped.push({ accountId: c.id, accountName: c.account_name, reason: `Same email as ${twin}` });
    else {
      byEmail.set(c.email.toLowerCase(), c.account_name);
      going.push(c);
    }
  }
  return { going, skipped };
}

/* ---------- the daily limit ---------- */

async function queuedCount(): Promise<number> {
  const rows = (await getSql()`SELECT count(*)::int AS n FROM email_blast_recipients WHERE status = 'queued'`) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/** What is left of the daily total shared with check-ins (lib/pg/email-daily-limit.ts; Infinity when the limit is off). */
const todayLeft = blastRoomToday;

/* ---------- preview, test, send ---------- */

export type BlastDraft = {
  kind: BlastKind;
  subject: string;
  body: string;
  attachment: BlastAttachment | null;
  templateId: number | null;
  templateName: string;
};

export type BlastPreview = {
  willSend: { accountId: string; accountName: string; email: string }[];
  skipped: BlastSkip[];
  /** How many can still go today (null = no limit); the rest wait for the next days. */
  todayLeft: number | null;
  dailyLimit: number;
  /** Already waiting from earlier blasts (they go first). */
  alreadyQueued: number;
  /** The email the first account will get. */
  sample: { accountName: string; to: string; subject: string; html: string } | null;
};

export async function previewBlast(accountIds: string[], draft: BlastDraft, origin: string): Promise<BlastPreview> {
  const { going, skipped } = await split(accountIds, draft.kind);
  const [limit, alreadyQueued] = await Promise.all([todayLeft(), queuedCount()]);
  const first = going[0];
  const sample = first
    ? {
        accountName: first.account_name,
        to: first.email,
        ...blastEmail({ ...draft, customerName: first.contact_name, accountName: first.account_name, unsubscribeUrl: unsubscribeUrl(origin, unsubscribeToken(0)) }),
      }
    : null;
  return {
    willSend: going.map((c) => ({ accountId: c.id, accountName: c.account_name, email: c.email })),
    skipped,
    todayLeft: limit.limitOn ? limit.left : null,
    dailyLimit: limit.dailyLimit,
    alreadyQueued,
    sample: sample ? { accountName: sample.accountName, to: sample.to, subject: sample.subject, html: sample.html } : null,
  };
}

/** The email of the person logged in: their row on the Managers list (by Staff ID, else by name). "" when none. */
export async function staffEmail(identity: { staffId?: string; name?: string }): Promise<string> {
  const rows = (await getSql()`
    SELECT btrim(email) AS email FROM managers
    WHERE btrim(email) <> ''
      AND ((${clean(identity.staffId)}::text <> '' AND staff_id = ${clean(identity.staffId)}::text) OR lower(btrim(name)) = lower(${clean(identity.name)}::text))
    ORDER BY (staff_id = ${clean(identity.staffId)}::text) DESC NULLS LAST, row_no
    LIMIT 1
  `) as { email: string }[];
  return pickCheckinEmail([rows[0]?.email ?? ""]).email || clean(rows[0]?.email).split(/[,;\s]+/)[0] || "";
}

async function attachmentFile(attachment: BlastAttachment | null): Promise<EmailAttachment | null> {
  if (!attachment?.url) return null;
  const file = await openStoredFile(attachment.url);
  if (!file) throw new Error("The attached file could not be opened. Attach it again.");
  return { filename: attachment.name || "attachment", content: Buffer.from(file.data), contentType: attachment.type || file.contentType };
}

/** "Send test to me": the real email (as the first account would get it, or a sample) to the person logged in only. */
export async function sendTestBlast(input: { to: string; draft: BlastDraft; accountIds: string[]; by: string; origin: string }): Promise<void> {
  const first = (await split(input.accountIds.slice(0, 50), input.draft.kind)).going[0];
  const email = blastEmail({
    ...input.draft,
    customerName: first?.contact_name ?? "",
    accountName: first?.account_name ?? "Test Account",
    unsubscribeUrl: unsubscribeUrl(input.origin, unsubscribeToken(0)),
    test: true,
  });
  const file = await attachmentFile(input.draft.attachment);
  const sent = await sendHtmlEmail({
    to: [input.to],
    ...email,
    ...(file ? { attachments: [file] } : {}),
    log: { type: "Email Blast (test)", sentBy: input.by },
  });
  if (!sent) throw new Error("Email is not set up on this server, so nothing was sent.");
}

export type BlastSendResult = { blastId: number; total: number; sent: number; failed: number; skipped: number; queued: number };

/** Press of Send (after the confirm screen): the blast, one queued row per email, then as many sent as today allows. */
export async function sendBlast(input: {
  accountIds: string[];
  draft: BlastDraft;
  audience: BlastAudience;
  audienceLabel: string;
  by: string;
  origin: string;
}): Promise<BlastSendResult> {
  const sql = getSql();
  const { draft } = input;
  const { going, skipped } = await split(input.accountIds, draft.kind);
  if (going.length === 0) throw new Error("Nobody to send to: every account was left out.");
  const created = (await sql`
    INSERT INTO email_blasts (created_by, kind, template_id, template_name, subject, body, attachment_url, attachment_name, attachment_type, attachment_size, audience, audience_label, skipped)
    VALUES (${input.by}, ${draft.kind}, ${draft.templateId}, ${draft.templateName}, ${draft.subject}, ${draft.body},
            ${draft.attachment?.url ?? ""}, ${draft.attachment?.name ?? ""}, ${draft.attachment?.type ?? ""}, ${draft.attachment?.size ?? 0},
            ${input.audience}, ${input.audienceLabel}, ${JSON.stringify(skipped)}::jsonb)
    RETURNING id
  `) as { id: string }[];
  const blastId = Number(created[0].id);
  await sql.query(
    `INSERT INTO email_blast_recipients (blast_id, account_id, account_name, contact_name, email)
     SELECT $1, x.id, x.name, x.contact, x.email FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) WITH ORDINALITY AS x(id, name, contact, email, n) ORDER BY x.n`,
    [blastId, going.map((c) => c.id), going.map((c) => c.account_name), going.map((c) => c.contact_name), going.map((c) => c.email)]
  );

  await sendQueuedBlasts(input.origin);
  const summary = await blastSummary(blastId);
  // A blast that waits for the next days gets its line now too (the finished line comes when the last email goes).
  if (summary && summary.queued > 0) {
    await logActivity({
      actorAccountId: null,
      actorRole: "manager",
      actorName: input.by,
      action: "create",
      entityType: "email_blast",
      entityId: String(blastId),
      source: "customer",
      detail: `Email Blast started (${blastKindText(draft.kind)}${draft.templateName ? `, template "${draft.templateName}"` : ""}): "${draft.subject}" to ${summary.total} account${summary.total === 1 ? "" : "s"}. ${summary.sent} sent, ${summary.failed} failed, ${skipped.length} skipped; ${summary.queued} wait for the next days.`,
    }).catch(() => undefined);
  }
  return {
    blastId,
    total: summary?.total ?? going.length,
    sent: summary?.sent ?? 0,
    failed: summary?.failed ?? 0,
    skipped: skipped.length,
    queued: summary?.queued ?? 0,
  };
}

type QueuedRow = {
  id: string;
  blast_id: string;
  account_id: string;
  account_name: string;
  contact_name: string;
  email: string;
  kind: BlastKind;
  subject: string;
  body: string;
  created_by: string;
  attachment_url: string;
  attachment_name: string;
  attachment_type: string;
  attachment_size: number;
};

/** One email of a queued row, ready to go. */
function emailOf(row: QueuedRow, origin: string): BatchEmail {
  const kind = asBlastKind(row.kind);
  const unsub = kind === "promotion" ? unsubscribeUrl(origin, unsubscribeToken(Number(row.id))) : "";
  const email = blastEmail({ kind, subject: row.subject, body: row.body, customerName: row.contact_name, accountName: row.account_name, unsubscribeUrl: unsub });
  return {
    to: row.email,
    ...email,
    // Gmail / Outlook show their own "Unsubscribe" with these (one tap, RFC 8058).
    ...(unsub ? { headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
    log: { type: "Email Blast", accountId: row.account_id, accountName: row.account_name, sentBy: row.created_by || "Office" },
  };
}

/**
 * Sends the queued blast emails, oldest first, up to what is left of today's
 * limit. Each account is checked again first (cancelled; promotion:
 * unsubscribed since): those are 'skipped'. Every Send and the daily job
 * call this. Writes the Activity Log line of each blast that is now done.
 */
export async function sendQueuedBlasts(origin: string, budgetMs = RUN_BUDGET_MS): Promise<{ sent: number; failed: number; skipped: number; stillQueued: number }> {
  if (!(await blastReady())) return { sent: 0, failed: 0, skipped: 0, stillQueued: 0 };
  const sql = getSql();
  const started = Date.now();
  const limit = await todayLeft();
  let left = Math.min(limit.left, RUN_MAX);
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  const rows =
    left > 0
      ? ((await sql.query(
          `SELECT r.id::text, r.blast_id::text, r.account_id, r.account_name, r.contact_name, r.email, b.kind, b.subject, b.body, b.created_by,
                  b.attachment_url, b.attachment_name, b.attachment_type, b.attachment_size
           FROM email_blast_recipients r JOIN email_blasts b ON b.id = r.blast_id
           WHERE r.status = 'queued' ORDER BY r.created_at, r.id LIMIT $1`,
          [left]
        )) as QueuedRow[])
      : [];

  // Checked again: an account cancelled, or (promotion) unsubscribed, since the blast was sent.
  const info = new Map((await candidates(rows.map((r) => r.account_id))).map((c) => [c.id, c]));
  const ready: QueuedRow[] = [];
  for (const row of rows) {
    const c = info.get(row.account_id);
    const reason = !c ? "Account not found" : c.is_test ? "Test account" : isCancelled(c) ? "Cancelled" : asBlastKind(row.kind) === "promotion" && c.unsubscribed ? "Unsubscribed" : "";
    if (reason) {
      await sql`UPDATE email_blast_recipients SET status = 'skipped', error = ${reason} WHERE id = ${Number(row.id)} AND status = 'queued'`;
      skipped += 1;
    } else ready.push(row);
  }

  // One blast at a time, in order: no attachment -> Resend batches; an attachment -> one by one.
  const blastIds = [...new Set(ready.map((row) => row.blast_id))];
  for (const blastId of blastIds) {
    if (left <= 0 || Date.now() - started > budgetMs) break;
    const mine = ready.filter((row) => row.blast_id === blastId).slice(0, left);
    const head = mine[0];
    let file: EmailAttachment | null = null;
    if (head.attachment_url) {
      try {
        file = await attachmentFile({ url: head.attachment_url, name: head.attachment_name, type: head.attachment_type, size: head.attachment_size });
      } catch (error) {
        // Without its file the blast waits (nothing is sent without the attachment); it shows as waiting.
        console.error("[email-blast] attachment:", error instanceof Error ? error.message : error);
        continue;
      }
    }
    if (!file) {
      for (let start = 0; start < mine.length; start += 100) {
        if (Date.now() - started > budgetMs) break;
        const chunk = mine.slice(start, start + 100);
        // Claim them first: a second run at the same time skips these.
        const claimed = (await sql.query(
          `UPDATE email_blast_recipients SET status = 'sent', sent_at = now() WHERE id = ANY($1::bigint[]) AND status = 'queued' RETURNING id::text`,
          [chunk.map((row) => Number(row.id))]
        )) as { id: string }[];
        const mineNow = new Set(claimed.map((row) => row.id));
        const going = chunk.filter((row) => mineNow.has(row.id));
        if (going.length === 0) continue;
        left -= going.length;
        const results = await sendHtmlEmailBatch(going.map((row) => emailOf(row, origin)));
        for (const [index, row] of going.entries()) {
          const result = results[index];
          if (result?.ok) {
            sent += 1;
            if (result.id) await sql`UPDATE email_blast_recipients SET provider_id = ${result.id} WHERE id = ${Number(row.id)}`;
          } else {
            failed += 1;
            await sql`UPDATE email_blast_recipients SET status = 'failed', error = ${(result?.error || "The email did not go.").slice(0, 500)} WHERE id = ${Number(row.id)}`;
          }
        }
        await wait(SEND_GAP_MS);
      }
    } else {
      for (const row of mine) {
        if (left <= 0 || Date.now() - started > budgetMs) break;
        const id = Number(row.id);
        const claimed = (await sql`UPDATE email_blast_recipients SET status = 'sent', sent_at = now() WHERE id = ${id} AND status = 'queued' RETURNING id`) as unknown[];
        if (claimed.length === 0) continue;
        left -= 1;
        let error = "";
        try {
          if (!(await sendHtmlEmail({ ...emailOf(row, origin), to: [row.email], attachments: [file] }))) error = "Email is not set up on this server.";
        } catch (sendError) {
          error = sendError instanceof Error ? sendError.message : "The email did not go.";
        }
        if (error) {
          failed += 1;
          await sql`UPDATE email_blast_recipients SET status = 'failed', error = ${error.slice(0, 500)} WHERE id = ${id}`;
        } else sent += 1;
        await wait(SEND_GAP_MS);
      }
    }
  }

  await logFinishedBlasts().catch((error) => console.error("[email-blast] activity log:", error instanceof Error ? error.message : error));
  return { sent, failed, skipped, stillQueued: await queuedCount() };
}

/** The Activity Log (Customers tab) line of each blast whose last email went: who, the subject, how many sent / skipped / failed. Once per blast. */
async function logFinishedBlasts(): Promise<void> {
  const sql = getSql();
  const done = (await sql`
    UPDATE email_blasts b SET logged_done_at = now()
    WHERE b.logged_done_at IS NULL AND NOT EXISTS (SELECT 1 FROM email_blast_recipients r WHERE r.blast_id = b.id AND r.status = 'queued')
    RETURNING b.id::text
  `) as { id: string }[];
  for (const { id } of done) {
    const b = await blastSummary(Number(id));
    if (!b) continue;
    await logActivity({
      actorAccountId: null,
      actorRole: "manager",
      actorName: b.createdBy || "Office",
      action: "create",
      entityType: "email_blast",
      entityId: id,
      source: "customer",
      detail: `Email Blast sent (${blastKindText(b.kind)}${b.templateName ? `, template "${b.templateName}"` : ""}): "${b.subject}" (${b.audienceLabel || b.audience}). ${b.sent} sent, ${b.skipped} skipped, ${b.failed} failed.`,
    });
  }
}

/* ---------- history ---------- */

type SummaryDb = {
  id: string;
  created_at: string | Date;
  created_by: string;
  kind: string;
  template_name: string;
  subject: string;
  audience: BlastAudience;
  audience_label: string;
  attachment_name: string;
  skipped_n: number;
  total: number;
  sent: number;
  queued: number;
  failed: number;
  skipped_rows: number;
};

const SUMMARY_SELECT = `SELECT b.id::text, b.created_at, b.created_by, b.kind, b.template_name, b.subject, b.audience, b.audience_label, b.attachment_name,
    jsonb_array_length(b.skipped)::int AS skipped_n,
    count(r.id) FILTER (WHERE r.status <> 'skipped')::int AS total,
    count(r.id) FILTER (WHERE r.status = 'sent')::int AS sent,
    count(r.id) FILTER (WHERE r.status = 'queued')::int AS queued,
    count(r.id) FILTER (WHERE r.status = 'failed')::int AS failed,
    count(r.id) FILTER (WHERE r.status = 'skipped')::int AS skipped_rows
  FROM email_blasts b LEFT JOIN email_blast_recipients r ON r.blast_id = b.id`;

function toSummary(b: SummaryDb): BlastSummary {
  return {
    id: Number(b.id),
    createdAt: iso(b.created_at),
    createdBy: clean(b.created_by),
    kind: asBlastKind(b.kind),
    templateName: clean(b.template_name),
    subject: clean(b.subject),
    audience: b.audience,
    audienceLabel: clean(b.audience_label),
    attachmentName: clean(b.attachment_name),
    total: b.total,
    sent: b.sent,
    queued: b.queued,
    failed: b.failed,
    skipped: b.skipped_n + b.skipped_rows,
  };
}

async function blastSummary(id: number): Promise<BlastSummary | null> {
  const rows = (await getSql().query(`${SUMMARY_SELECT} WHERE b.id = $1 GROUP BY b.id`, [id])) as SummaryDb[];
  return rows[0] ? toSummary(rows[0]) : null;
}

/** History: one line per blast, newest first. */
export async function listBlasts(limit = 200): Promise<BlastSummary[]> {
  const rows = (await getSql().query(`${SUMMARY_SELECT} GROUP BY b.id ORDER BY b.created_at DESC LIMIT $1`, [limit])) as SummaryDb[];
  return rows.map(toSummary);
}

/** One blast: every email in it, the ones left out (and why), and the message. */
export async function blastDetail(
  id: number,
  origin: string
): Promise<{ blast: BlastSummary; recipients: BlastRecipient[]; skipped: BlastSkip[]; sample: { subject: string; html: string } } | null> {
  const sql = getSql();
  const blast = await blastSummary(id);
  if (!blast) return null;
  const [rows, extra] = await Promise.all([
    sql`SELECT id::text, account_id, account_name, email, status, sent_at, error FROM email_blast_recipients WHERE blast_id = ${id} ORDER BY lower(account_name), id` as unknown as Promise<
      { id: string; account_id: string; account_name: string; email: string; status: BlastStatus; sent_at: string | Date | null; error: string }[]
    >,
    sql`SELECT skipped, subject, body, kind FROM email_blasts WHERE id = ${id}` as unknown as Promise<{ skipped: BlastSkip[]; subject: string; body: string; kind: string }[]>,
  ]);
  const b = extra[0];
  const email = blastEmail({ kind: asBlastKind(b?.kind), subject: b?.subject ?? "", body: b?.body ?? "", customerName: "", accountName: "", unsubscribeUrl: unsubscribeUrl(origin, unsubscribeToken(0)) });
  return {
    blast,
    recipients: rows.map((r) => ({ id: Number(r.id), accountId: r.account_id, accountName: clean(r.account_name), email: clean(r.email), status: r.status, sentAt: iso(r.sent_at), error: clean(r.error) })),
    skipped: b?.skipped ?? [],
    sample: { subject: email.subject, html: email.html },
  };
}

/** The accounts that unsubscribed from blasts, newest first. */
export async function listUnsubscribed(): Promise<{ accountId: string; accountName: string; email: string; at: string }[]> {
  const rows = (await getSql()`
    SELECT o.account_id, COALESCE(NULLIF(btrim(a.account_name), ''), o.account_id) AS name, o.email, o.created_at
    FROM email_blast_optouts o LEFT JOIN accounts a ON a.id = o.account_id ORDER BY o.created_at DESC
  `) as { account_id: string; name: string; email: string; created_at: string | Date }[];
  return rows.map((r) => ({ accountId: r.account_id, accountName: r.name, email: clean(r.email), at: iso(r.created_at) }));
}

/* ---------- templates ---------- */

type TemplateDb = {
  id: string;
  name: string;
  kind: string;
  subject: string;
  body: string;
  attachment_url: string;
  attachment_name: string;
  attachment_type: string;
  attachment_size: number;
  created_by: string;
  updated_at: string | Date;
};

const toTemplate = (t: TemplateDb): BlastTemplate => ({
  id: Number(t.id),
  name: t.name,
  kind: asBlastKind(t.kind),
  subject: t.subject,
  body: t.body,
  attachment: t.attachment_url ? { url: t.attachment_url, name: t.attachment_name, type: t.attachment_type, size: t.attachment_size } : null,
  createdBy: clean(t.created_by),
  updatedAt: iso(t.updated_at),
});

export async function listTemplates(): Promise<BlastTemplate[]> {
  const rows = (await getSql()`
    SELECT id::text, name, kind, subject, body, attachment_url, attachment_name, attachment_type, attachment_size, created_by, updated_at
    FROM email_blast_templates ORDER BY lower(name)
  `) as TemplateDb[];
  return rows.map(toTemplate);
}

/** New template (no id) or changes to one (id). Throws a plain-words error when the name is empty or taken. */
export async function saveTemplate(input: { id?: number | null; name: string; draft: Omit<BlastDraft, "templateId" | "templateName">; by: string }): Promise<number> {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error("Give the template a name.");
  const sql = getSql();
  const taken = (await sql`SELECT 1 FROM email_blast_templates WHERE lower(btrim(name)) = lower(${name}) AND id <> ${input.id ?? 0}`) as unknown[];
  if (taken.length) throw new Error(`There is already a template called "${name}".`);
  const d = input.draft;
  const a = d.attachment;
  if (input.id) {
    const updated = (await sql`
      UPDATE email_blast_templates SET name = ${name}, kind = ${d.kind}, subject = ${d.subject}, body = ${d.body},
        attachment_url = ${a?.url ?? ""}, attachment_name = ${a?.name ?? ""}, attachment_type = ${a?.type ?? ""}, attachment_size = ${a?.size ?? 0}, updated_at = now()
      WHERE id = ${input.id} RETURNING id
    `) as unknown[];
    if (!updated.length) throw new Error("That template is gone.");
    return input.id;
  }
  const created = (await sql`
    INSERT INTO email_blast_templates (name, kind, subject, body, attachment_url, attachment_name, attachment_type, attachment_size, created_by)
    VALUES (${name}, ${d.kind}, ${d.subject}, ${d.body}, ${a?.url ?? ""}, ${a?.name ?? ""}, ${a?.type ?? ""}, ${a?.size ?? 0}, ${input.by})
    RETURNING id
  `) as { id: string }[];
  return Number(created[0].id);
}

/** A copy named "<name> (copy)" (or "(copy 2)"…). */
export async function duplicateTemplate(id: number, by: string): Promise<number> {
  const source = (await listTemplates()).find((t) => t.id === id);
  if (!source) throw new Error("That template is gone.");
  const names = new Set((await listTemplates()).map((t) => t.name.toLowerCase()));
  let name = `${source.name} (copy)`;
  for (let n = 2; names.has(name.toLowerCase()); n += 1) name = `${source.name} (copy ${n})`;
  return saveTemplate({ name, draft: { kind: source.kind, subject: source.subject, body: source.body, attachment: source.attachment }, by });
}

/** The template goes; blasts sent from it keep its name in History. */
export async function deleteTemplate(id: number): Promise<void> {
  await getSql()`DELETE FROM email_blast_templates WHERE id = ${id}`;
}

/* ---------- Unsubscribe (app/unsubscribe) ---------- */

/** The account a blast email went to, or null. */
async function recipientOf(id: number): Promise<{ account_id: string; account_name: string; email: string; blast_id: string } | null> {
  const rows = (await getSql()`SELECT account_id, account_name, email, blast_id::text FROM email_blast_recipients WHERE id = ${id} AND status = 'sent'`) as {
    account_id: string;
    account_name: string;
    email: string;
    blast_id: string;
  }[];
  return rows[0] ?? null;
}

/** True when the link is for a blast email that went out (the page shows the Unsubscribe button). */
export async function unsubscribeLinkOk(id: number): Promise<boolean> {
  if (id === 0) return true;
  if (!(await blastReady())) return false;
  return (await recipientOf(id)) !== null;
}

/**
 * Unsubscribe: the account gets no more blast promotions. Welcome packets,
 * check-ins, complaint emails and service notices are not affected. Kept in
 * the Activity Log (Customers tab). "gone" = the link is not for a sent email.
 */
export async function unsubscribe(id: number): Promise<"done" | "gone"> {
  if (id === 0) return "done";
  if (!(await blastReady())) return "gone";
  const row = await recipientOf(id);
  if (!row) return "gone";
  const added = (await getSql()`
    INSERT INTO email_blast_optouts (account_id, email, blast_id) VALUES (${row.account_id}, ${row.email}, ${Number(row.blast_id)})
    ON CONFLICT (account_id) DO NOTHING RETURNING account_id
  `) as unknown[];
  if (added.length) {
    await logActivity({
      actorAccountId: null,
      actorRole: "customer",
      actorName: row.account_name || row.email || "Customer",
      action: "update",
      entityType: "account",
      entityId: row.account_id,
      accountId: row.account_id,
      source: "customer",
      detail: `Unsubscribed from Email Blast promotions (${row.email}). Still gets service notices, check-ins and complaint emails.`,
    }).catch(() => undefined);
  }
  return "done";
}
