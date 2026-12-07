// Extra Jobs: the shared words and rules for /extra-jobs. Plain TS with no
// server imports, so client components can use it directly. The database
// side is lib/pg/extra-jobs.ts.

import { ONE_TIME_PERCENT, RECURRING_PERCENT, validateRecurringDates } from "./salesCommission";

export const EXTRA_JOBS_RULE = "Extra jobs not in the app don't get paid.";

/**
 * An extra job's commission (migration 078): One-time 10% (every job before
 * 078) or Recurring 4%, paid every month from its start to its end date. Its
 * Sale gets the same % and dates (lib/salesCommission.ts).
 */
export type ExtraJobCommission = "one_time" | "recurring";

export const EXTRA_JOB_COMMISSIONS: { value: ExtraJobCommission; label: string }[] = [
  { value: "one_time", label: "One-time 10%" },
  { value: "recurring", label: "Recurring 4%" },
];

export const commissionPercentOf = (type: ExtraJobCommission) => (type === "recurring" ? RECURRING_PERCENT : ONE_TIME_PERCENT);

/** "One-time 10%", "Recurring 4%, Jan 1, 2027 – Dec 31, 2027", or "Recurring 4%, Jan 1, 2027 – ongoing" with no end date. */
export function commissionLabel(job: { commissionType: ExtraJobCommission; recurringStartDate: string; recurringEndDate: string }): string {
  if (job.commissionType !== "recurring") return "One-time 10%";
  if (!job.recurringStartDate) return "Recurring 4%";
  return `Recurring 4%, ${dayLabel(job.recurringStartDate, false)} – ${job.recurringEndDate ? dayLabel(job.recurringEndDate, false) : "ongoing"}`;
}

/** "markate": made by the Markate extra work import (migration 109); never picked on the form. */
export type ExtraJobSource = "call" | "text" | "email" | "portal" | "markate";

export const SOURCES: { value: ExtraJobSource; label: string }[] = [
  { value: "call", label: "Call" },
  { value: "text", label: "Text" },
  { value: "email", label: "Email" },
  { value: "portal", label: "Portal" },
];

export const SOURCE_LABEL: Record<ExtraJobSource, string> = { call: "Call", text: "Text", email: "Email", portal: "Portal", markate: "From Markate" };

export type ExtraJobStatus = "setup" | "done" | "cancelled";

export const STATUS_LABEL: Record<ExtraJobStatus, string> = { setup: "Set up", done: "Ready to invoice", cancelled: "Cancelled" };

/**
 * "No charge to customer" (migration 098): the customer is not billed, there
 * is no Who sold it and no Sale or commission. The sub is still paid.
 *   NO_CHARGE         the short badge (list, Pin Board)
 *   NO_CHARGE_LONG    what the form, the job page and the sub copy say (never "sub": a customer may see it)
 *   NO_CHARGE_OFFICE  what the office copy and the office emails say, so nobody invoices it
 */
export const NO_CHARGE = "No charge";
export const NO_CHARGE_LONG = "No charge to customer";
export const noChargeOfficeLabel = (job: { inHouse: boolean; subPay: number | null }) =>
  job.inHouse ? "No charge — do not invoice" : job.subPay === null ? "No charge — no sub pay entered" : "No charge — sub pay only";

/** No charge job with the Sub pay box left blank (migration 099): the office checks with the account manager before paying. */
export const NO_SUB_PAY = "Not entered";
export const NO_SUB_PAY_CHECK = "Check with the account manager before paying the sub.";

/** The sub pay, or "Not entered" when it was left blank on a No charge job. */
export const subPayLabel = (job: { subPay: number | null }) => (job.subPay === null ? NO_SUB_PAY : money(job.subPay));

/** The status in words: a done No charge job is "Sub pay only", not "Ready to invoice" (its own tab on the list). */
export const statusLabel = (job: { status: ExtraJobStatus; noCharge: boolean; inHouse?: boolean; subPay?: number | null }) =>
  job.status === "done" && job.noCharge ? (!job.inHouse && job.subPay === null ? "Done · No sub pay entered" : "Done · Sub pay only") : STATUS_LABEL[job.status];

/** The customer price, or "No charge". */
export const priceLabel = (job: { customerPrice: number; noCharge: boolean }) => (job.noCharge ? NO_CHARGE : money(job.customerPrice));

export type ExtraJobPhoto = { id: string; url: string; fileName: string; uploadedBy: string; uploadedAt: string };

/** An approved estimate file (migration 061): a PDF or a photo. Office only: it has our prices. */
export type ExtraJobEstimate = { id: string; url: string; fileName: string; contentType: string; uploadedBy: string; uploadedAt: string };

/** True for a PDF estimate (shown as a file, not a picture). */
export const isPdfEstimate = (estimate: Pick<ExtraJobEstimate, "contentType" | "fileName" | "url">) =>
  /pdf/i.test(estimate.contentType) || /\.pdf$/i.test(estimate.fileName || estimate.url);

/** The Sub choice for a job our own crew does instead of a sub (migration 067). Not a sub: no sub row, no sub pay. */
export const IN_HOUSE = "In-house";
export const IN_HOUSE_LONG = "In-house (Cleaning World crew)";
/** What the sub copy of the work order says for an in-house job. */
export const IN_HOUSE_WORK_ORDER = "In-house – Cleaning World crew";

/** Who does the job, in a few words: the sub's name, or "In-house". */
export const subLabel = (job: { inHouse: boolean; subName: string }) => (job.inHouse ? IN_HOUSE : job.subName);

/** "Estimate ✓" on the list and the board, when a job has one. */
export const ESTIMATE_BADGE = "Estimate ✓";

export type ExtraJob = {
  id: string;
  jobNumber: string;
  /** The optional "Customer WO #" (was "WO / Estimate #"): free text, may be empty. Not our job number. Prints on both copies. */
  woNumber: string;
  /** The optional "Estimate #", when the estimate came from Markate (migration 061). Office only: never on the sub copy. */
  estimateNumber: string;
  accountId: string;
  accountName: string;
  source: ExtraJobSource;
  description: string;
  /** YYYY-MM-DD */
  jobDate: string;
  customerPrice: number;
  subId: string;
  subName: string;
  /** null: left blank on a No charge job (migration 099); the office checks with the account manager before paying. */
  subPay: number | null;
  /** Done by Cleaning World's own crew, not a sub (migration 067). Then subId and subName are "" and subPay is 0. */
  inHouse: boolean;
  /** In-house only, optional: who on the crew did it. */
  crewNames: string;
  /** No charge to customer (migration 098): customerPrice 0, no soldBy, no Sale. */
  noCharge: boolean;
  soldBy: string;
  /** One-time 10% or Recurring 4% (migration 078; before it, every job is One-time). */
  commissionType: ExtraJobCommission;
  /** Recurring only, YYYY-MM-DD; "" for a one-time job. */
  recurringStartDate: string;
  recurringEndDate: string;
  manager: string;
  status: ExtraJobStatus;
  saleId: string;
  createdBy: string;
  createdAt: string;
  doneBy: string;
  doneAt: string;
  doneNote: string;
  cancelledBy: string;
  cancelledAt: string;
  cancelReason: string;
  /** The last change made while the job was on "Set up". */
  editedBy: string;
  editedAt: string;
  /** False when the email to the office did not go out, so the screen can say so. */
  setupEmailed: boolean;
  doneEmailed: boolean;
  cancelEmailed: boolean;
  photos: ExtraJobPhoto[];
  /** The approved estimate file(s), oldest first. Office only. */
  estimates: ExtraJobEstimate[];
  /** False until migration 061 runs here: no Estimate # box, no estimate upload. */
  estimatesOn: boolean;
};

/** What the work order needs from the account. The sub copy prints these; it never prints the price. */
export type ExtraJobAccount = { address: string; city: string; zip: string; keyAccess: string; hasKey: string; alarmCode: string; contactName: string; phone: string };

export type NewExtraJob = {
  accountId: string;
  accountName: string;
  source: ExtraJobSource;
  description: string;
  jobDate: string;
  customerPrice: number;
  subId: string;
  subName: string;
  /** null: left blank, only on a No charge job (migration 099). */
  subPay: number | null;
  /** In-house (migration 067): no sub and no sub pay. Left out = a sub job. */
  inHouse?: boolean;
  crewNames?: string;
  /** No charge to customer (migration 098). Left out = the customer pays. */
  noCharge?: boolean;
  soldBy: string;
  woNumber: string;
  /** Optional; saved only once migration 061 has run. */
  estimateNumber?: string;
  /** Left out = One-time. Recurring needs both dates (migration 078). */
  commissionType?: ExtraJobCommission;
  recurringStartDate?: string;
  recurringEndDate?: string;
};

export type AccountChoice = { id: string; name: string; subId: string; manager: string; address: string; active: boolean };

export type FormChoices = {
  accounts: AccountChoice[];
  subs: { id: string; name: string }[];
  sellers: string[];
  me: string;
  /** False until migration 067 runs here: no In-house choice on the form. */
  inHouseOn?: boolean;
  /** False until migration 078 runs here: no One-time / Recurring choice (every job is One-time). */
  commissionOn?: boolean;
  /** False until migration 098 runs here: no "No charge to customer" choice (the customer always pays). */
  noChargeOn?: boolean;
};

/** total: the sub pay that was entered; notEntered: No charge jobs with no sub pay yet (check with the account manager). */
export type PayRow = { subId: string; subName: string; jobs: ExtraJob[]; total: number; notEntered: number };

export function money(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number.isFinite(value) ? value : 0);
}

/** A YYYY-MM-DD day in plain words, built in local time so it never shows as the day before. */
export function dayLabel(day: string, withWeekday = true): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Date(y, m - 1, d, 12).toLocaleDateString("en-US", { ...(withWeekday ? { weekday: "short" as const } : {}), month: "short", day: "numeric", year: "numeric" });
}

export function isDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** The first and last day of the month a day is in: the default pay period. */
export function monthOf(day: string): { from: string; to: string } {
  const [y, m] = day.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, "0");
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

export function todayDay(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * The account search on the quick form: the text may be anywhere in the name
 * or the address ("boat" finds "JKs Boathouse"), active accounts come first,
 * and at most `limit` are shown. Fewer than 2 letters finds nothing.
 */
export function searchAccounts(accounts: AccountChoice[], text: string, limit = 8): AccountChoice[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (text.trim().length < 2) return [];
  const rank = (account: AccountChoice) => {
    const name = account.name.toLowerCase();
    const first = words[0];
    // Active first; then a name that starts with what was typed, a name that has it, an address that has it.
    return (account.active ? 0 : 10) + (name.startsWith(first) ? 0 : name.includes(first) ? 1 : 2);
  };
  return accounts
    .filter((account) => {
      const haystack = `${account.name} ${account.address}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Text search on the Extra Jobs page: job number, Customer WO #, Estimate #, account, the job, the sub. */
export function jobMatches(job: ExtraJob, text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [job.jobNumber, job.woNumber, job.estimateNumber, job.accountName, job.description, job.inHouse ? `${IN_HOUSE} ${job.crewNames}` : job.subName, job.soldBy].join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Checks the quick form. Returns what to tell the person, or "" when it is fine. */
export function checkNewExtraJob(job: NewExtraJob): string {
  if (!job.accountName.trim()) return "Pick the account.";
  if (!job.description.trim()) return "Write what the job is.";
  if (!isDay(job.jobDate)) return "Pick the date.";
  // No charge: no price, nobody sold it, no commission. The sub pay is still needed.
  if (!job.noCharge && (!Number.isFinite(job.customerPrice) || job.customerPrice <= 0)) return "Enter the customer price.";
  if (!job.inHouse && !job.subName.trim()) return "Pick the sub.";
  // Sub pay: required when the customer pays. On a No charge job it may be left blank (null).
  if (!job.inHouse && !(job.noCharge && job.subPay === null) && (job.subPay === null || !Number.isFinite(job.subPay) || job.subPay < 0)) return "Enter the sub pay.";
  if (job.noCharge) return "";
  if (!job.soldBy.trim()) return "Pick who sold it.";
  if (job.commissionType === "recurring") {
    // The start date is needed; the end date is optional (blank = ongoing), but must be a real day when it is there.
    if (!isDay(job.recurringStartDate ?? "")) return "Recurring (4%) needs a start date.";
    if (job.recurringEndDate && !isDay(job.recurringEndDate)) return "Invalid recurring end date.";
    const problem = validateRecurringDates(RECURRING_PERCENT, job.recurringStartDate ?? "", job.recurringEndDate ?? "");
    if (problem) return problem;
  }
  return "";
}
