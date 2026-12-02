// The Photo Checklist "Work Report" (lib/pdf/photo-checklist-report.tsx) as a
// file, and emailing it to the customer. Server only.
//
//   workReportPdf(id)          the PDF of one Photo Checklist visit (the
//                              account's Open PDF, the Pin Board paper, the email)
//   workReportRecipient(id)    who the email goes to by default: the same rule
//                              as the customer check-in (the account's email,
//                              then its main contact, then the others; never a
//                              billing robot such as invoices@ or no-reply@)
//   emailWorkReport(id, to)    one email with the PDF attached, from the usual
//                              sender (lib/email.ts: Cleaning World, replies to
//                              crm@). Only when staff tap Send: never by itself.
//
// Customer-facing words say "team", never "sub".

import { getSql } from "@/lib/db";
import { getSubmissionDetail, getTemplateByAccountId } from "@/lib/checklistDb";
import { linesToHtml, sendHtmlEmail } from "@/lib/email";
import { accountEmailProblem } from "@/lib/emailAddress";
import { pickCheckinEmail } from "@/lib/customerCheckin";
import { logActivity, type ActivityActorRole } from "@/lib/activityLog";
import { renderWorkReportPdf } from "@/lib/pdf/photo-checklist-report";
import { listVisitPhotos, teamNameOf, visitIdOfSubmission } from "@/lib/pg/photo-checklist";
import { TEAM_HUB_TIMEZONE } from "@/lib/teamHubTimezone";

export class WorkReportError extends Error {}

export type WorkReportFile = {
  pdf: Buffer;
  fileName: string;
  placeName: string;
  accountId: string;
  accountName: string;
  /** The visit's day (its start, else Finish). */
  visitAt: string;
  photoCount: number;
};

const fileNameOf = (place: string, at: string) => `Work_Report_${place.replace(/[^a-zA-Z0-9 _-]/g, "").trim().replace(/\s+/g, "_") || "Account"}_${at.slice(0, 10)}.pdf`;

/** The Work Report PDF of one checklist (a Photo Checklist visit). null when the checklist is not found. */
export async function workReportPdf(submissionId: number): Promise<WorkReportFile | null> {
  const detail = await getSubmissionDetail(submissionId);
  if (!detail) return null;
  const visitId = await visitIdOfSubmission(submissionId);
  // The phone photo ids listed in the checklist, with their item.
  const listed = new Map<string, string>();
  for (const section of detail.sections) for (const item of section.items) for (const photo of item.photos ?? []) listed.set(photo, item.key);
  const photos = await listVisitPhotos(visitId ?? `none-${submissionId}`, listed, detail.startedAt);
  const template = await getTemplateByAccountId(detail.accountId);
  const placeName = template?.locationName || detail.locationName || detail.accountName;
  const pdf = await renderWorkReportPdf({
    placeName,
    teamName: await teamNameOf(detail.accountId),
    preparedBy: detail.porterName,
    tabName: detail.tabName,
    startedAt: detail.startedAt,
    finishedAt: detail.submittedAt,
    sections: detail.sections,
    photos,
  });
  return {
    pdf,
    fileName: fileNameOf(placeName, detail.submittedAt),
    placeName,
    accountId: detail.accountId,
    accountName: detail.accountName,
    visitAt: detail.startedAt ?? detail.submittedAt,
    photoCount: photos.filter((photo) => photo.isImage).length,
  };
}

/** The address the email goes to by default, and the account's other addresses to pick from. */
export async function workReportRecipient(accountId: string): Promise<{ email: string; billingOnly: boolean; others: string[] }> {
  const sql = getSql();
  const contacts = ((await sql`SELECT to_regclass('public.account_contacts') IS NOT NULL AS ok`) as { ok: boolean }[])[0]?.ok === true;
  const rows = (await sql.query(
    `SELECT array_remove(ARRAY[NULLIF(btrim(a.email), '')]${contacts ? ` || ARRAY(SELECT btrim(c.email) FROM account_contacts c WHERE c.account_id = a.id AND c.removed_at IS NULL AND btrim(c.email) <> '' ORDER BY c.is_main DESC, c.id)` : ""}, NULL) AS emails
     FROM accounts a WHERE a.id = $1 LIMIT 1`,
    [accountId]
  )) as { emails: string[] | null }[];
  const emails = rows[0]?.emails ?? [];
  const picked = pickCheckinEmail(emails);
  const all = [...new Set(emails.flatMap((value) => String(value).split(/[,;\s]+/)).map((part) => part.trim().toLowerCase()).filter((part) => !accountEmailProblem(part)))];
  return { ...picked, others: all.filter((email) => email !== picked.email.toLowerCase()) };
}

const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: TEAM_HUB_TIMEZONE, weekday: "long", month: "long", day: "numeric" });

/** Emails the Work Report to `to` (one address). Throws WorkReportError with a plain reason when it cannot. */
export async function emailWorkReport(submissionId: number, to: string, by: { name: string; accountId?: string | null; role?: ActivityActorRole }): Promise<{ to: string }> {
  const address = to.trim();
  const problem = accountEmailProblem(address);
  if (!address || problem) throw new WorkReportError(problem || "Type the customer's email.");
  const report = await workReportPdf(submissionId);
  if (!report) throw new WorkReportError("That work report was not found.");
  const day = dayText(report.visitAt);
  const subject = `Work Report: ${report.placeName}, ${day}`;
  const lines = [
    "Hello,",
    "",
    `Attached is the Work Report from our team's visit to ${report.placeName} on ${day}${report.photoCount ? `, with ${report.photoCount} photo${report.photoCount === 1 ? "" : "s"}` : ""}.`,
    "",
    "If anything needs attention, just reply to this email.",
    "",
    "Thank you,",
    "Cleaning World",
  ];
  const sent = await sendHtmlEmail({
    to: [address],
    subject,
    text: lines.join("\n"),
    html: linesToHtml(lines),
    attachments: [{ filename: report.fileName, content: report.pdf, contentType: "application/pdf" }],
    log: { type: "Work Report", accountId: report.accountId, accountName: report.accountName, sentBy: by.name || "Staff" },
  });
  if (!sent) throw new WorkReportError("No email sender is set up here, so nothing was sent.");
  await logActivity({
    actorAccountId: by.accountId ?? null,
    actorRole: by.role ?? "manager",
    actorName: by.name || "Staff",
    action: "update",
    entityType: "account",
    entityId: report.accountId,
    accountId: report.accountId,
    detail: `Work Report (${day}) emailed to ${address}`,
    // The Activity Log's Customers tab, like the check-ins and the Email Blast.
    source: "customer",
  }).catch(() => undefined);
  return { to: address };
}
