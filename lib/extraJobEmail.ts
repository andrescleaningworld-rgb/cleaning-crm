// The emails the office gets about an extra job: set up, done, cancelled. Sent through the same
// sender as complaints (lib/email.ts sendInternalNotification: the office
// addresses, the provider picked by EMAIL_PROVIDER, the dry-run switch).
// Server only.

import { sendInternalNotification, type EmailAttachment } from "@/lib/email";
import { absoluteFileLink, openStoredFile } from "@/lib/files";
import { IN_HOUSE_LONG, NO_SUB_PAY_CHECK, SOURCE_LABEL, dayLabel, money, noChargeOfficeLabel, type ExtraJob } from "@/lib/extraJobs";

const MAX_PHOTOS = 3;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

function facts(job: ExtraJob): string[] {
  return [
    `Job number: ${job.jobNumber}`,
    ...(job.woNumber ? [`Customer WO #: ${job.woNumber}`] : []),
    ...(job.estimateNumber ? [`Estimate #: ${job.estimateNumber}`] : []),
    `Account: ${job.accountName}`,
    `Job: ${job.description}`,
    `Date: ${dayLabel(job.jobDate)}`,
    // No charge (migration 098): said plainly, so nobody invoices it.
    job.noCharge ? `Customer price: ${noChargeOfficeLabel(job)}` : `Customer price: ${money(job.customerPrice)}`,
    // In-house: our own crew, so there is no sub and no sub pay.
    ...(job.inHouse ? [`Sub: ${IN_HOUSE_LONG}`, ...(job.crewNames ? [`Who did it: ${job.crewNames}`] : [])] : [`Sub: ${job.subName}`, job.subPay === null ? `Sub pay: not entered. ${NO_SUB_PAY_CHECK}` : `Sub pay: ${money(job.subPay)}`]),
    `Manager: ${job.createdBy}`,
    ...(job.noCharge ? [] : [`Sold by: ${job.soldBy}`]),
    `Came in by: ${SOURCE_LABEL[job.source]}`,
  ];
}

/** "New extra job": sent when a manager sets one up. */
export async function sendExtraJobSetUp(job: ExtraJob, origin: string): Promise<boolean> {
  return sendInternalNotification(`New extra job${job.noCharge ? `, ${noChargeOfficeLabel(job)}` : ""}: ${job.accountName} (${job.jobNumber})`, [
    job.noCharge ? `A manager set up a new extra job. ${noChargeOfficeLabel(job)}: do not invoice the customer. No Sale was made for it.` : "A manager set up a new extra job.",
    "",
    ...facts(job),
    "",
    `Open it: ${origin}/extra-jobs/${job.id}`,
  ]);
}

/** "Extra job cancelled": a short note, sent when a manager cancels one. */
export async function sendExtraJobCancelled(job: ExtraJob, origin: string): Promise<boolean> {
  return sendInternalNotification(`Extra job cancelled: ${job.accountName} (${job.jobNumber})`, [
    job.noCharge ? "This extra job was cancelled. It was No charge to customer, so there is nothing to invoice." : "This extra job was cancelled. Do not invoice it. Its Sale is cancelled too.",
    "",
    `Job number: ${job.jobNumber}`,
    ...(job.woNumber ? [`Customer WO #: ${job.woNumber}`] : []),
    ...(job.estimateNumber ? [`Estimate #: ${job.estimateNumber}`] : []),
    `Account: ${job.accountName}`,
    `Job: ${job.description}`,
    `Date: ${dayLabel(job.jobDate)}`,
    `Cancelled by: ${job.cancelledBy}`,
    `Reason: ${job.cancelReason}`,
    "",
    `Open it: ${origin}/extra-jobs/${job.id}`,
  ]);
}

async function photoAttachments(job: ExtraJob): Promise<EmailAttachment[]> {
  const attachments: EmailAttachment[] = [];
  for (const [index, photo] of job.photos.slice(0, MAX_PHOTOS).entries()) {
    try {
      // Private or public storage (lib/files.ts).
      const file = await openStoredFile(photo.url);
      if (!file) continue;
      const content = Buffer.from(file.data);
      if (content.length > MAX_PHOTO_BYTES) continue;
      const extension = /\.(jpe?g|png|webp|heic|heif)$/i.exec(photo.fileName || photo.url)?.[0].toLowerCase() ?? ".jpg";
      attachments.push({ filename: `${job.jobNumber}-after-${index + 1}${extension}`, content, contentType: file.contentType });
    } catch {
      // A photo that cannot be fetched is still linked in the email below.
    }
  }
  return attachments;
}

/** The approved estimate(s), for invoicing: a link each. None: said so, never a reason to hold the email. */
function estimateLines(job: ExtraJob, origin: string): string[] {
  if (!job.estimatesOn) return [];
  if (job.estimates.length === 0) return ["Approved estimate: none attached", ""];
  // A private file's link opens after logging in to the CRM (lib/files.ts).
  return [`Approved estimate (${job.estimates.length}):`, ...job.estimates.map((estimate) => absoluteFileLink(origin, estimate.url)), ""];
}

/** "Extra job done, ready to invoice": sent when the manager marks it Done. Carries the after photos, if any, and links the approved estimate. */
export async function sendExtraJobDone(job: ExtraJob, origin: string): Promise<boolean> {
  const attachments = await photoAttachments(job);
  return sendInternalNotification(
    job.noCharge ? `Extra job done, ${noChargeOfficeLabel(job)}: ${job.accountName} (${job.jobNumber})` : `Extra job done, ready to invoice: ${job.accountName} (${job.jobNumber})`,
    [
      job.noCharge
        ? `This extra job is done. ${noChargeOfficeLabel(job)}. Do not invoice the customer.${job.inHouse ? "" : job.subPay === null ? ` ${NO_SUB_PAY_CHECK}` : " Pay the sub as usual (Extra jobs to pay)."}`
        : "This extra job is done. It is ready to invoice.",
      "",
      ...facts(job),
      `Marked done by: ${job.doneBy}`,
      ...(job.doneNote ? [`Note: ${job.doneNote}`] : []),
      "",
      ...estimateLines(job, origin),
      ...(job.photos.length > 0 ? [`After photos (${job.photos.length}):`, ...job.photos.map((photo) => absoluteFileLink(origin, photo.url))] : ["No photo (labor only)"]),
      "",
      `Office copy of the work order: ${origin}/extra-jobs/${job.id}/work-order?copy=office`,
      `Open it: ${origin}/extra-jobs/${job.id}`,
    ],
    attachments
  );
}
