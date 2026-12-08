// Markate extra work -> Extra Jobs + Sales: the rules, as plain functions (no
// database, no Markate calls). lib/pg/markate-extra-work.ts reads Markate
// (read-only) and the CRM, and uses these to decide what each work order or
// accepted estimate becomes.
//
// The rules (Dec 2026):
//   Source       work orders, plus accepted estimates with no work order. An
//                estimate that became a work order counts once: the work
//                order's amount.
//   Skip         $0 · Withdrawn · Cleaning World's own work orders · base
//                "per Month" lines (Office Cleaning, Common Area Cleaning,
//                Ongoing Facility Cleaning, Porter Service, Monthly Payments,
//                the Settings -> Markate recurring list, or "per month" in
//                the line). A mixed work order keeps only its extra lines.
//   Multi-day    same customer + same job + same price, less than 7 days
//                apart = ONE sale. (A weekly repeat is 7 days apart: one
//                sale per visit.)
//   Amounts      before tax.
//   Matching     CRM accounts only: one account with the same name; several
//                with that name, the one at the same street + zip. A
//                different name at the same address is NOT a match (AME
//                Industrial Realty is not AME Inc.): it waits in "Needs a
//                match", like anything else. Accounts are never created.
//   Done         Completed / Closed / Invoiced in Markate, or the scheduled
//                day has passed (and it was not Withdrawn).

import { itemKey, linePreTax, text, type MarkateItem } from "./markate";
import { nameKey, streetKey, zipOf } from "./markateEmailMatch";

/** The data never goes back before this day, whatever the setting says. */
export const EARLIEST_DAY = "2027-01-01";
/** Each run also looks again at this many days back (late status changes, new visits of a group). */
export const RECHECK_DAYS = 60;
/** Same customer + job + price this close together (in days, less than) = one sale. */
export const GROUP_DAYS = 7;
/** A hand-entered extra job is the same one: same amount within $1, date within 30 days. */
export const SAME_AMOUNT_DOLLARS = 1;
export const SAME_DATE_DAYS = 30;

/** Base monthly lines: never extra work. */
export const BASE_LINE_NAMES = ["Office Cleaning", "Common Area Cleaning", "Ongoing Facility Cleaning", "Porter Service", "Monthly Payments"];

/** Markate work order statuses. */
export const WO_STATUS: Record<string, string> = { "1": "New", "2": "Scheduled", "3": "Completed", "4": "Closed", "5": "Withdrawn", "6": "Invoiced" };
const DONE_STATUSES = new Set(["3", "4", "6"]);
const WITHDRAWN = "5";

export type MarkateWorkOrder = Record<string, unknown> & {
  id?: unknown;
  custom_number?: unknown;
  date_issued?: unknown;
  name?: unknown;
  description?: unknown;
  status?: unknown;
  status_text?: unknown;
  items?: MarkateItem[] | null;
  customer?: Record<string, unknown> | null;
  location?: Record<string, unknown> | null;
  event?: Record<string, unknown> | null;
};

/** One sale to be (or a work order / estimate that is not one, with why). */
export type Candidate = {
  /** "wo:<id>" or "est:<id>"; a group keeps its first work order's key. */
  key: string;
  woIds: string[];
  woNumbers: string[];
  estimateId: string;
  estimateNumber: string;
  customerId: string;
  customerName: string;
  address: string;
  description: string;
  /** Before tax, extra lines only. */
  amount: number;
  /** YYYY-MM-DD: the scheduled day, else the issue day. */
  jobDate: string;
  status: string;
  statusText: string;
  /** null = not done yet. */
  done: { date: string; how: string } | null;
  /** '' = a sale; else why it is skipped. */
  skip: string;
};

export type CrmAccount = { id: string; name: string; address: string; city: string; zip: string; manager: string };

export type Match = { accountId: string; accountName: string; why: "remembered" | "name" | "street" } | { needs: string };

const round = (n: number) => Math.round(n * 100) / 100;

/** A Markate day ("2027-01-05", "2027-01-05 09:00:00", "01/05/2027") as YYYY-MM-DD, '' when unreadable. */
export function dayOf(value: unknown): string {
  const raw = text(value);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return "";
}

/** Whole days from a to b (YYYY-MM-DD). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A base monthly line: on the base list or the Settings recurring list, or says "per month". */
export function isBaseLine(line: MarkateItem, recurringNames: Set<string>): boolean {
  const name = text(line.name);
  const key = itemKey(name);
  if (BASE_LINE_NAMES.some((base) => itemKey(base) === key)) return true;
  if (key && recurringNames.has(key)) return true;
  return /per\s+month/i.test(`${name} ${text(line.description)}`);
}

/** Cleaning World's own (internal) work. */
export const isInternal = (customerName: string) => /cleaning\s*world/i.test(customerName);

export function customerNameOf(customer: Record<string, unknown> | null | undefined): string {
  if (!customer) return "";
  const person = [text(customer.first_name), text(customer.last_name)].filter(Boolean).join(" ");
  return text(customer.company) || text(customer.display_name) || text(customer.name) || person;
}

/** The job, in words: the work order's name, then the extra lines. */
function describe(title: string, lines: MarkateItem[]): string {
  const names = lines.map((line) => text(line.name) || text(line.description).slice(0, 80)).filter(Boolean);
  const head = title || names[0] || "Extra work";
  const rest = names.filter((name) => name !== head);
  return (rest.length ? `${head}: ${rest.join(", ")}` : head).slice(0, 600);
}

/** The extra lines and their amount (before tax). */
function extraOf(items: MarkateItem[] | null | undefined, recurringNames: Set<string>) {
  const all = Array.isArray(items) ? items : [];
  const extra = all.filter((line) => !isBaseLine(line, recurringNames));
  return { all, extra, amount: round(extra.reduce((sum, line) => sum + linePreTax(line), 0)) };
}

/** When a work order counts as done, and how we know. `statusDay` is from its status log, when read. */
export function doneOf(wo: MarkateWorkOrder, today: string, statusDay = ""): Candidate["done"] {
  const status = text(wo.status);
  if (status === WITHDRAWN) return null;
  const end = dayOf(wo.event?.datetime_end_iso ?? wo.event?.datetime_end) || dayOf(wo.event?.datetime_start_iso ?? wo.event?.datetime_start);
  if (DONE_STATUSES.has(status)) return { date: statusDay || end || dayOf(wo.date_issued) || today, how: `${WO_STATUS[status]} in Markate` };
  if (end && end < today) return { date: end, how: "Scheduled day has passed" };
  return null;
}

/** A work order, as a candidate sale (or a skip with why). */
export function fromWorkOrder(wo: MarkateWorkOrder, recurringNames: Set<string>, today: string, statusDay = ""): Candidate {
  const status = text(wo.status);
  const customerName = customerNameOf(wo.customer);
  const { all, extra, amount } = extraOf(wo.items, recurringNames);
  const scheduled = dayOf(wo.event?.datetime_start_iso ?? wo.event?.datetime_start);
  let skip = "";
  if (status === WITHDRAWN) skip = "Withdrawn";
  else if (isInternal(customerName)) skip = "Cleaning World's own work order";
  else if (all.length > 0 && extra.length === 0) skip = "Monthly cleaning only (no extra lines)";
  else if (amount <= 0) skip = "$0";
  return {
    key: `wo:${text(wo.id)}`,
    woIds: [text(wo.id)],
    woNumbers: [text(wo.custom_number) || `WO ${text(wo.id)}`],
    estimateId: "",
    estimateNumber: "",
    customerId: text(wo.customer?.id),
    customerName,
    address: text(wo.location?.address_full) || text(wo.location?.address),
    description: describe(text(wo.name), extra),
    amount,
    jobDate: scheduled || dayOf(wo.date_issued),
    status,
    statusText: WO_STATUS[status] || text(wo.status_text) || status,
    done: skip ? null : doneOf(wo, today, statusDay),
    skip,
  };
}

/** An accepted estimate with no work order, as a candidate sale. Done only once invoiced. */
export function fromEstimate(estimate: Record<string, unknown>, recurringNames: Set<string>, today: string): Candidate {
  const customer = (estimate.customer as Record<string, unknown> | null) ?? null;
  const customerName = customerNameOf(customer) || text(estimate.customer_name);
  const { all, extra, amount } = extraOf(estimate.items as MarkateItem[] | null, recurringNames);
  const letter = text(estimate.status).toUpperCase();
  let skip = "";
  if (isInternal(customerName)) skip = "Cleaning World's own estimate";
  else if (all.length > 0 && extra.length === 0) skip = "Monthly cleaning only (no extra lines)";
  else if (amount <= 0) skip = "$0";
  const day = dayOf(estimate.date_accepted) || dayOf(estimate.date_issued) || dayOf(estimate.datetime_added) || today;
  return {
    key: `est:${text(estimate.id)}`,
    woIds: [],
    woNumbers: [],
    estimateId: text(estimate.id),
    estimateNumber: text(estimate.custom_number) || text(estimate.number) || `EST ${text(estimate.id)}`,
    customerId: text(estimate.customer_id) || text(customer?.id),
    customerName,
    address: text(estimate.address_full) || text((estimate.location as Record<string, unknown> | null)?.address_full) || text(customer?.address),
    description: describe(text(estimate.name) || text(estimate.title), extra),
    amount,
    jobDate: day,
    status: letter,
    statusText: letter === "V" ? "Invoiced" : "Accepted",
    done: !skip && letter === "V" ? { date: day, how: "Invoiced in Markate" } : null,
    skip,
  };
}

/** The job, for "same job": its words, without case or punctuation. */
export const jobKey = (candidate: Pick<Candidate, "description">) => nameKey(candidate.description);

/** Same customer + job + price, less than GROUP_DAYS after the group's last visit. */
export const sameGroup = (a: Pick<Candidate, "customerId" | "description" | "amount" | "jobDate">, b: Pick<Candidate, "customerId" | "description" | "amount" | "jobDate">) =>
  Boolean(a.customerId) && a.customerId === b.customerId && jobKey(a) === jobKey(b) && Math.abs(a.amount - b.amount) < 0.005 && Math.abs(daysBetween(a.jobDate, b.jobDate)) < GROUP_DAYS;

/**
 * Multi-day jobs into one sale: sorted by day, a work order joins the group
 * before it when sameGroup with that group's LAST visit. Skipped ones and
 * estimates are never grouped. The group is done when every visit is.
 */
export function groupMultiDay(candidates: Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  const open: Candidate[] = [];
  const lastDay = new Map<Candidate, string>();
  for (const candidate of [...candidates].sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.key.localeCompare(b.key))) {
    if (candidate.skip || candidate.woIds.length === 0) {
      out.push(candidate);
      continue;
    }
    const group = open.find((g) => sameGroup({ ...g, jobDate: lastDay.get(g) ?? g.jobDate }, candidate));
    if (group) {
      group.woIds.push(...candidate.woIds);
      group.woNumbers.push(...candidate.woNumbers);
      group.done = group.done && candidate.done ? { date: candidate.done.date > group.done.date ? candidate.done.date : group.done.date, how: group.done.how } : null;
      lastDay.set(group, candidate.jobDate);
      continue;
    }
    const copy = { ...candidate, woIds: [...candidate.woIds], woNumbers: [...candidate.woNumbers] };
    open.push(copy);
    lastDay.set(copy, copy.jobDate);
    out.push(copy);
  }
  return out;
}

/** "WO 1234, WO 1235" / "EST-050378": what the job and sale say it came from. */
export const refOf = (candidate: Pick<Candidate, "woNumbers" | "estimateNumber">) => (candidate.woNumbers.length ? candidate.woNumbers.join(", ") : candidate.estimateNumber).slice(0, 200);

/** The remembered-match key for a candidate: its street ("" when none). */
export const streetOf = (candidate: Pick<Candidate, "address">) => streetKey(candidate.address);

/**
 * Which CRM account: a match staff picked before (same customer + street),
 * else exactly one account with the same name (several with that name: the
 * one at the same street + zip). A different name at the same street + zip
 * is never a match. Never a guess: otherwise "Needs a match" with why.
 */
export function matchAccount(candidate: Pick<Candidate, "customerId" | "customerName" | "address">, accounts: CrmAccount[], remembered: Map<string, string>): Match {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const street = streetKey(candidate.address);
  const kept = remembered.get(`${candidate.customerId}|${street}`) ?? remembered.get(`${candidate.customerId}|`);
  const keptAccount = kept ? byId.get(kept) : undefined;
  if (keptAccount) return { accountId: keptAccount.id, accountName: keptAccount.name, why: "remembered" };

  const name = nameKey(candidate.customerName);
  const byName = name ? accounts.filter((account) => nameKey(account.name) === name) : [];
  if (byName.length === 1) return { accountId: byName[0].id, accountName: byName[0].name, why: "name" };

  const zip = zipOf(candidate.address);
  const byStreet = street && zip ? accounts.filter((account) => streetKey(account.address) === street && zipOf(account.zip, account.address) === zip) : [];
  // Several accounts with the name: the street + zip may pick one of them.
  // The street alone never matches: a different customer can share the address.
  if (byName.length > 1) {
    const both = byStreet.filter((account) => byName.includes(account));
    if (both.length === 1) return { accountId: both[0].id, accountName: both[0].name, why: "street" };
    return { needs: `${byName.length} accounts are named "${candidate.customerName}"` };
  }

  if (byStreet.length > 0) {
    const names = byStreet.slice(0, 3).map((account) => account.name).join(", ");
    return { needs: `Same street + zip as ${names}, but a different name. Pick the account, or Skip if it is a different customer` };
  }
  if (!street || !zip) return { needs: "No account with this name, and Markate has no full street + zip" };
  return { needs: "No account with this name or street + zip" };
}

/** One row of the CSV download. */
export function csvLine(values: (string | number)[]): string {
  return values.map((value) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value))).join(",");
}
