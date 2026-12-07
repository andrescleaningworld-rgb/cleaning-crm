// Markate extra work -> Extra Jobs + Sales (migration 109). Server only.
//
// READ-ONLY against Markate: only GET calls (markateReader). It reads work
// orders (newest issued first, stopping at the start day), accepted
// estimates, and invoices (the only place an estimate is tied to its work
// order). The rules are in lib/markateExtraWork.ts.
//
// A real run (the cron every 30 minutes, only when Settings -> Markate ->
// Extra work is switched ON) writes:
//   - an Extra Job, source "markate" (markate_ref "WO 1234"), for the
//     account's manager, sub pay left blank, Done when Markate says so
//   - its Sale: One-time 10% commission, sold by the account's manager,
//     dated the job day (createExtraJob makes it)
//   - a "Fill in sub pay" paper in the manager's Pin Board square
//   - or a link to a hand-entered extra job that is the same work (same WO /
//     EST #, or same amount within $1 and a date within 30 days)
//   - a log row for everything it saw (created, linked, skipped + why,
//     needs a match)
// A dry run (owner, Settings) does the same reading and deciding and writes
// nothing at all.

import { getSql } from "@/lib/db";
import { text } from "@/lib/markate";
import {
  EARLIEST_DAY,
  RECHECK_DAYS,
  SAME_AMOUNT_DOLLARS,
  SAME_DATE_DAYS,
  addDays,
  daysBetween,
  dayOf,
  fromEstimate,
  fromWorkOrder,
  groupMultiDay,
  jobKey,
  matchAccount,
  refOf,
  streetOf,
  type Candidate,
  type CrmAccount,
  type MarkateWorkOrder,
} from "@/lib/markateExtraWork";
import { itemKey } from "@/lib/markate";
import { listRecurringItems, markateReader, markateReady } from "@/lib/pg/markate";
import { createExtraJob, subPayBlankReady } from "@/lib/pg/extra-jobs";
import { managerSquareFinder, pinOnce } from "@/lib/pg/auto-pins";

const PAGE_SIZE = 50;
const MAX_PAGES = 60;
/** A run stops reading Markate after this long (the route has 300 s). */
const BUDGET_MS = 230_000;
/** Sale IDs are made from the time to the second: one new sale a second at most. */
const SALE_GAP_MS = 1_100;
/** A paper's item_id: "mksub-<extra job id>". */
export const SUB_PAY_PAPER = "mksub-";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const todayNy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
type Call = <T>(path: string, query?: Record<string, string>) => Promise<T>;

/* ---------- ready, settings ---------- */

export async function extraWorkReady(): Promise<boolean> {
  try {
    const rows = (await getSql()`SELECT to_regclass('public.markate_extra_settings') IS NOT NULL AS ok`) as { ok: boolean }[];
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

export type ExtraWorkSettings = {
  importOn: boolean;
  startDate: string;
  updatedBy: string;
  updatedAt: string;
  running: boolean;
  lastRunAt: string;
  lastRunError: string;
  lastRunCounts: Record<string, number>;
};

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : "");

export async function extraWorkSettings(): Promise<ExtraWorkSettings> {
  const rows = (await getSql()`
    SELECT import_on, start_date::text AS start_date, updated_by, updated_at, running_since > now() - interval '10 minutes' AS running,
           last_run_at, last_run_error, last_run_counts
    FROM markate_extra_settings WHERE id = 1
  `) as { import_on: boolean; start_date: string; updated_by: string; updated_at: string | null; running: boolean | null; last_run_at: string | null; last_run_error: string; last_run_counts: Record<string, number> }[];
  const row = rows[0];
  return {
    importOn: row?.import_on === true,
    startDate: row?.start_date ?? EARLIEST_DAY,
    updatedBy: row?.updated_by ?? "",
    updatedAt: iso(row?.updated_at),
    running: row?.running === true,
    lastRunAt: iso(row?.last_run_at),
    lastRunError: row?.last_run_error ?? "",
    lastRunCounts: row?.last_run_counts ?? {},
  };
}

/** The switch and the start day. The start day is never before 2027-01-01 (also a database rule). */
export async function saveExtraWorkSettings(input: { importOn: boolean; startDate: string }, by: string): Promise<string | null> {
  const day = dayOf(input.startDate);
  if (!day) return "Pick the start day.";
  if (day < EARLIEST_DAY) return "The start day cannot be before Jan 1, 2027.";
  await getSql()`
    INSERT INTO markate_extra_settings (id, import_on, start_date, updated_by, updated_at) VALUES (1, ${input.importOn}, ${day}::date, ${by}, now())
    ON CONFLICT (id) DO UPDATE SET import_on = EXCLUDED.import_on, start_date = EXCLUDED.start_date, updated_by = EXCLUDED.updated_by, updated_at = now()
  `;
  return null;
}

/** One real run at a time (a run that died frees the lock after 10 minutes). */
async function claimRun(): Promise<boolean> {
  const rows = (await getSql()`
    UPDATE markate_extra_settings SET running_since = now()
    WHERE id = 1 AND (running_since IS NULL OR running_since < now() - interval '10 minutes')
    RETURNING id
  `) as unknown[];
  return rows.length > 0;
}

async function endRun(counts: Record<string, number>, error: string): Promise<void> {
  await getSql()`
    UPDATE markate_extra_settings SET running_since = NULL, last_run_at = now(), last_run_error = ${error.slice(0, 500)}, last_run_counts = ${JSON.stringify(counts)}::jsonb
    WHERE id = 1
  `;
}

/* ---------- reading Markate (GET only) ---------- */

/** The list in a Markate reply: under `key` as documented, else the first list in it. */
function listIn(reply: Record<string, unknown>, key: string): Record<string, unknown>[] {
  if (Array.isArray(reply[key])) return reply[key] as Record<string, unknown>[];
  for (const value of Object.values(reply)) if (Array.isArray(value)) return value as Record<string, unknown>[];
  return [];
}

/** Ids in the fields of a record whose name matches (e.g. work_order_id, work_orders: [{id}]). */
function linkedIds(record: Record<string, unknown>, field: RegExp): string[] {
  const ids: string[] = [];
  for (const [name, value] of Object.entries(record)) {
    if (!field.test(name) || !value) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const one of values) {
      const id = typeof one === "object" && one ? text((one as Record<string, unknown>).id) : text(one);
      if (id && id !== "0") ids.push(id);
    }
  }
  return ids;
}

/** The day a done work order reached its status, from its status log ('' when the log says nothing usable). */
async function statusDay(call: Call, wo: MarkateWorkOrder): Promise<string> {
  try {
    const reply = await call<Record<string, unknown>>("work_order/status_logs", { work_order_id: text(wo.id) });
    const rows = listIn(reply, "status_logs").filter((row) => text(row.status) === text(wo.status));
    const days = rows.map((row) => dayOf(row.datetime_added ?? row.datetime ?? row.date ?? row.created_at)).filter(Boolean).sort();
    return days[days.length - 1] ?? "";
  } catch {
    return "";
  }
}

export type ReadResult = {
  candidates: Candidate[];
  /** Every work order read in the window, by Markate status ("Completed": 12). */
  statusCounts: Record<string, number>;
  workOrdersRead: number;
  estimatesRead: number;
  finished: boolean;
  notes: string[];
};

/**
 * Reads Markate for work orders and accepted estimates whose job day is in
 * [from, to] and that were issued on or after `issuedFrom`.
 */
export async function readMarkate(call: Call, window: { from: string; to: string; issuedFrom: string }, startedAt = Date.now()): Promise<ReadResult> {
  const today = todayNy();
  const recurringNames = new Set((await listRecurringItems()).map((item) => itemKey(item.name)));
  const notes: string[] = [];
  const statusCounts: Record<string, number> = {};
  const outOfTime = () => Date.now() - startedAt > BUDGET_MS;
  let finished = true;

  /** Pages a list, newest first, until a page is all older than issuedFrom. */
  async function readList(path: string, key: string, query: Record<string, string>, dayOfRow: (row: Record<string, unknown>) => string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (outOfTime()) {
        finished = false;
        notes.push(`Stopped reading ${key.replace("_", " ")} at the time limit (page ${page}).`);
        break;
      }
      const rows = listIn(await call<Record<string, unknown>>(path, { ...query, page: String(page), rows_per_page: String(PAGE_SIZE) }), key);
      if (rows.length === 0) break;
      let anyNewEnough = false;
      for (const row of rows) {
        const day = dayOfRow(row);
        if (!day || day >= window.issuedFrom) {
          anyNewEnough = true;
          out.push(row);
        }
      }
      if (!anyNewEnough || rows.length < PAGE_SIZE) break;
      if (page === MAX_PAGES) {
        finished = false;
        notes.push(`Read the first ${MAX_PAGES} pages of ${key.replace("_", " ")} only.`);
      }
    }
    return out;
  }

  // 1. Work orders.
  const listed = (await readList("work_orders", "work_orders", { order: "date_issued_desc" }, (row) => dayOf(row.date_issued))) as MarkateWorkOrder[];
  const workOrders: MarkateWorkOrder[] = [];
  for (const row of listed) {
    // The list may leave the lines out: then the work order itself.
    let wo = row;
    if (!Array.isArray(row.items) && !outOfTime()) {
      try {
        const reply = await call<Record<string, unknown>>(`work_orders/${text(row.id)}`);
        wo = ((reply.work_order as MarkateWorkOrder) ?? (reply as MarkateWorkOrder)) || row;
      } catch {
        wo = row;
      }
    }
    workOrders.push(wo);
  }

  // 2. Which estimates became which work orders: the invoices (estimate_id + work_order_id), and the records' own link fields.
  const estimateOfWo = new Map<string, string>();
  const woOfEstimate = new Map<string, string>();
  const link = (estimateId: string, woId: string) => {
    if (!estimateId || !woId) return;
    woOfEstimate.set(estimateId, woId);
    if (!estimateOfWo.has(woId)) estimateOfWo.set(woId, estimateId);
  };
  for (const wo of workOrders) for (const estimateId of linkedIds(wo, /^estimate(_id|s)?$/i)) link(estimateId, text(wo.id));
  try {
    const invoices = await readList("invoices", "invoices", { order: "date_issued_desc" }, (row) => dayOf(row.date_issued));
    for (const invoice of invoices) link(text(invoice.estimate_id), text(invoice.work_order_id));
  } catch (error) {
    notes.push(`Invoices could not be read (${error instanceof Error ? error.message : "error"}); estimate-to-work-order links come only from the work orders and estimates.`);
  }

  // 3. Accepted estimates (status A, and V = invoiced).
  const estimates: Record<string, unknown>[] = [];
  for (const status of ["A", "V"]) {
    try {
      const rows = await readList("estimates", "estimates", { status, order: "date-accepted-desc" }, (row) => dayOf(row.date_issued));
      for (const row of rows) if (!estimates.some((seen) => text(seen.id) === text(row.id))) estimates.push(row);
    } catch (error) {
      notes.push(`Estimates (${status}) could not be read: ${error instanceof Error ? error.message : "error"}.`);
    }
  }
  for (const estimate of estimates) for (const woId of linkedIds(estimate, /^work_?orders?(_id)?$/i)) link(text(estimate.id), woId);
  const estimateNumbers = new Map(estimates.map((estimate) => [text(estimate.id), text(estimate.custom_number) || text(estimate.number)]));

  // 4. Candidates. Only job days inside the window; never before 2027 in a real run (the caller's window).
  const inWindow = (day: string) => Boolean(day) && day >= window.from && day <= window.to;
  const candidates: Candidate[] = [];
  for (const wo of workOrders) {
    const quick = fromWorkOrder(wo, recurringNames, today);
    if (!inWindow(quick.jobDate)) continue;
    statusCounts[quick.statusText] = (statusCounts[quick.statusText] ?? 0) + 1;
    const needsLog = !quick.skip && ["3", "4", "6"].includes(quick.status) && !outOfTime();
    const candidate = needsLog ? fromWorkOrder(wo, recurringNames, today, await statusDay(call, wo)) : quick;
    const estimateId = estimateOfWo.get(text(wo.id)) ?? "";
    if (estimateId) {
      candidate.estimateId = estimateId;
      candidate.estimateNumber = estimateNumbers.get(estimateId) || `EST ${estimateId}`;
    }
    candidates.push(candidate);
  }
  for (const estimate of estimates) {
    const candidate = fromEstimate(estimate, recurringNames, today);
    if (!inWindow(candidate.jobDate)) continue;
    const woId = woOfEstimate.get(candidate.estimateId);
    if (woId) {
      // Counted once: on its work order (or left out with it).
      candidate.skip = `Became work order ${workOrders.find((wo) => text(wo.id) === woId)?.custom_number ?? woId}: counted there`;
      candidate.done = null;
    }
    candidates.push(candidate);
  }

  return { candidates: groupMultiDay(candidates), statusCounts, workOrdersRead: workOrders.length, estimatesRead: estimates.length, finished, notes };
}

/* ---------- the CRM side ---------- */

async function crmAccounts(): Promise<CrmAccount[]> {
  const rows = (await getSql().query(
    `SELECT a.id, a.account_name, a.address, a.city, a.zip, COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), '') AS manager
     FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
     WHERE NOT a.is_test AND a.id IS NOT NULL AND btrim(a.account_name) <> '' AND (to_jsonb(a)->>'deleted_at') IS NULL`
  )) as { id: string; account_name: string; address: string; city: string; zip: string; manager: string }[];
  return rows.map((r) => ({ id: r.id, name: r.account_name.trim(), address: r.address ?? "", city: r.city ?? "", zip: r.zip ?? "", manager: r.manager ?? "" }));
}

async function rememberedMatches(): Promise<Map<string, string>> {
  const rows = (await getSql()`SELECT customer_id, street_key, account_id FROM markate_customer_accounts`) as { customer_id: string; street_key: string; account_id: string }[];
  return new Map(rows.map((r) => [`${r.customer_id}|${r.street_key}`, r.account_id]));
}

type LogRow = {
  id: string;
  sale_key: string;
  wo_ids: string[];
  wo_numbers: string;
  estimate_id: string;
  estimate_number: string;
  customer_id: string;
  customer_name: string;
  address: string;
  description: string;
  amount: string;
  job_date: string | null;
  markate_status: string;
  done_date: string | null;
  done_how: string;
  outcome: string;
  reason: string;
  account_id: string;
  account_name: string;
  extra_job_id: string;
};

const LOG_COLUMNS = `id::text, sale_key, wo_ids, wo_numbers, estimate_id, estimate_number, customer_id, customer_name, address, description, amount::text,
  job_date::text, markate_status, done_date::text, done_how, outcome, reason, account_id, account_name, extra_job_id`;

/** The log rows that already cover any of these work orders / sale keys. */
async function loggedFor(candidates: Candidate[]): Promise<{ byKey: Map<string, LogRow>; byWo: Map<string, LogRow> }> {
  const keys = candidates.map((c) => c.key);
  const wos = candidates.flatMap((c) => c.woIds);
  const rows = (await getSql().query(`SELECT ${LOG_COLUMNS} FROM markate_extra_sales WHERE sale_key = ANY($1::text[]) OR wo_ids && $2::text[]`, [keys, wos])) as LogRow[];
  const byKey = new Map(rows.map((r) => [r.sale_key, r]));
  const byWo = new Map<string, LogRow>();
  for (const row of rows) for (const wo of row.wo_ids ?? []) byWo.set(wo, row);
  return { byKey, byWo };
}

/** A sale already logged that this new visit belongs to (same customer + job + price, less than 7 days after it). */
async function loggedGroup(candidate: Candidate): Promise<LogRow | null> {
  if (!candidate.customerId || candidate.woIds.length === 0) return null;
  const rows = (await getSql().query(
    `SELECT ${LOG_COLUMNS} FROM markate_extra_sales
     WHERE customer_id = $1 AND outcome IN ('created', 'linked') AND cardinality(wo_ids) > 0 AND abs(amount - $2::numeric) < 0.005
       AND job_date BETWEEN $3::date - 13 AND $3::date + 6`,
    [candidate.customerId, candidate.amount, candidate.jobDate]
  )) as LogRow[];
  return rows.find((row) => jobKey({ description: row.description }) === jobKey(candidate)) ?? null;
}

/** A hand-entered extra job that is this same work. */
async function handEntered(candidate: Candidate, accountId: string): Promise<{ id: string; job_number: string; sale_id: string; why: string } | null> {
  const numbers = [...candidate.woNumbers, candidate.estimateNumber].map((n) => n.trim().toLowerCase()).filter(Boolean);
  const sql = getSql();
  if (numbers.length) {
    const byNumber = (await sql.query(
      `SELECT id::text, job_number, sale_id FROM extra_jobs
       WHERE status <> 'cancelled' AND markate_ref = '' AND (lower(btrim(wo_number)) = ANY($1::text[]) OR lower(btrim(COALESCE(estimate_number, ''))) = ANY($1::text[]))
       ORDER BY created_at LIMIT 1`,
      [numbers]
    )) as { id: string; job_number: string; sale_id: string }[];
    if (byNumber[0]) return { ...byNumber[0], why: "same WO / EST number" };
  }
  const byAmount = (await sql.query(
    `SELECT id::text, job_number, sale_id FROM extra_jobs
     WHERE status <> 'cancelled' AND markate_ref = '' AND account_id = $1 AND abs(customer_price - $2::numeric) <= $3 AND abs(job_date - $4::date) <= $5
     ORDER BY abs(job_date - $4::date), created_at LIMIT 1`,
    [accountId, candidate.amount, SAME_AMOUNT_DOLLARS, candidate.jobDate, SAME_DATE_DAYS]
  )) as { id: string; job_number: string; sale_id: string }[];
  return byAmount[0] ? { ...byAmount[0], why: `same amount within $${SAME_AMOUNT_DOLLARS}, date within ${SAME_DATE_DAYS} days` } : null;
}

/** Saves (or updates) the log row for a candidate. */
async function writeLog(candidate: Candidate, outcome: string, extra: { reason?: string; accountId?: string; accountName?: string; extraJobId?: string; saleId?: string; by?: string }): Promise<void> {
  await getSql().query(
    `INSERT INTO markate_extra_sales (sale_key, wo_ids, wo_numbers, estimate_id, estimate_number, customer_id, customer_name, address, description, amount, job_date,
       markate_status, done_date, done_how, outcome, reason, account_id, account_name, extra_job_id, sale_id, decided_by)
     VALUES ($1, $2::text[], $3, $4, $5, $6, $7, $8, $9, $10::numeric, NULLIF($11, '')::date, $12, NULLIF($13, '')::date, $14, $15, $16, $17, $18, $19, $20, $21)
     ON CONFLICT (sale_key) DO UPDATE SET wo_ids = EXCLUDED.wo_ids, wo_numbers = EXCLUDED.wo_numbers, markate_status = EXCLUDED.markate_status,
       done_date = EXCLUDED.done_date, done_how = EXCLUDED.done_how, outcome = EXCLUDED.outcome, reason = EXCLUDED.reason, account_id = EXCLUDED.account_id,
       account_name = EXCLUDED.account_name, extra_job_id = EXCLUDED.extra_job_id, sale_id = EXCLUDED.sale_id, decided_by = EXCLUDED.decided_by, updated_at = now()`,
    [
      candidate.key,
      candidate.woIds,
      candidate.woNumbers.join(", "),
      candidate.estimateId,
      candidate.estimateNumber,
      candidate.customerId,
      candidate.customerName,
      candidate.address,
      candidate.description,
      candidate.amount,
      candidate.jobDate,
      candidate.statusText,
      candidate.done?.date ?? "",
      candidate.done?.how ?? "",
      outcome,
      (extra.reason ?? candidate.skip).slice(0, 300),
      extra.accountId ?? "",
      extra.accountName ?? "",
      extra.extraJobId ?? "",
      extra.saleId ?? "",
      extra.by ?? "Markate",
    ]
  );
}

/** Marks a Markate extra job Done (only while it is still on Set up). */
async function markDone(jobId: string, done: NonNullable<Candidate["done"]>): Promise<void> {
  await getSql()`
    UPDATE extra_jobs SET status = 'done', done_by = 'Markate', done_at = ${`${done.date}T17:00:00Z`}::timestamptz, done_note = ${done.how}
    WHERE id = ${jobId}::bigint AND status = 'setup'
  `;
}

/** The Extra Job + Sale + "Fill in sub pay" paper for one sale. */
async function createFor(candidate: Candidate, account: CrmAccount, squareOf: (manager: string) => string): Promise<{ jobId: string; saleId: string }> {
  const ref = refOf(candidate);
  const job = await createExtraJob(
    {
      accountId: account.id,
      accountName: account.name,
      source: "markate",
      description: candidate.description,
      jobDate: candidate.jobDate,
      customerPrice: candidate.amount,
      subId: "",
      subName: "",
      // Left blank: the manager fills it in (the paper below), or taps In-house.
      subPay: null,
      soldBy: account.manager,
      woNumber: candidate.woNumbers.join(", ").slice(0, 60),
      estimateNumber: candidate.estimateNumber,
      commissionType: "one_time",
    },
    "Markate"
  );
  const sql = getSql();
  await sql`UPDATE extra_jobs SET manager = ${account.manager}, markate_ref = ${ref} WHERE id = ${job.id}::bigint`;
  if (job.saleId) {
    await sql`
      UPDATE sales SET markate_ref = ${ref}, sale_date = ${candidate.jobDate}::date, sale_date_raw = ${candidate.jobDate},
        notes = ${`From Markate ${ref}: extra job ${job.jobNumber}, ${candidate.jobDate}. Amount before tax.`}
      WHERE sale_id = ${job.saleId} AND markate_ref = ''
    `;
  }
  if (candidate.done) await markDone(job.id, candidate.done);
  await pinOnce({
    itemId: `${SUB_PAY_PAPER}${job.id}`,
    title: `Fill in sub pay: ${account.name} (${job.jobNumber})`,
    label: "From Markate",
    notes: `${candidate.description.slice(0, 200)} · ${money(candidate.amount)} · ${ref}. Pick the sub and the sub pay, or tap In-house.`,
    href: `/extra-jobs/${job.id}`,
    square: squareOf(account.manager),
    accountId: account.id,
    accountName: account.name,
  });
  return { jobId: job.id, saleId: job.saleId };
}

/** Links a hand-entered job (and its Sale) to the Markate work. */
async function linkTo(job: { id: string; sale_id: string }, candidate: Candidate): Promise<void> {
  const ref = refOf(candidate);
  const sql = getSql();
  await sql`UPDATE extra_jobs SET markate_ref = ${ref} WHERE id = ${job.id}::bigint AND markate_ref = ''`;
  if (job.sale_id) await sql`UPDATE sales SET markate_ref = ${ref} WHERE sale_id = ${job.sale_id} AND markate_ref = ''`;
}

/* ---------- a run ---------- */

export type Outcome = "created" | "linked" | "skipped" | "needs_match" | "already";

export type ResultRow = {
  key: string;
  refs: string;
  customer: string;
  address: string;
  jobDate: string;
  amount: number;
  description: string;
  status: string;
  done: string;
  outcome: Outcome;
  reason: string;
  account: string;
};

export type RunResult = {
  dryRun: boolean;
  from: string;
  to: string;
  rows: ResultRow[];
  counts: Record<Outcome, number>;
  totals: Record<Outcome, number>;
  statusCounts: Record<string, number>;
  workOrdersRead: number;
  estimatesRead: number;
  finished: boolean;
  notes: string[];
  busy?: boolean;
  error?: string;
};

const emptyCounts = (): Record<Outcome, number> => ({ created: 0, linked: 0, skipped: 0, needs_match: 0, already: 0 });

/**
 * A dry run (writes nothing) for any days, or the real import (the cron,
 * only when switched on): job days from the start day (never before
 * 2027-01-01), re-reading the last 60 days each time.
 */
export async function runExtraWork(options: { dryRun: true; from: string; to: string } | { dryRun: false }): Promise<RunResult> {
  const today = todayNy();
  const result: RunResult = { dryRun: options.dryRun, from: "", to: "", rows: [], counts: emptyCounts(), totals: emptyCounts(), statusCounts: {}, workOrdersRead: 0, estimatesRead: 0, finished: true, notes: [] };
  if (!(await markateReady()) || !(await extraWorkReady())) return { ...result, error: "The Markate extra work tables are not on this database (migration 109)." };

  let window: { from: string; to: string; issuedFrom: string };
  if (options.dryRun) {
    const from = dayOf(options.from);
    const to = dayOf(options.to);
    if (!from || !to || to < from) return { ...result, error: "Pick a start and an end day." };
    if (daysBetween(from, to) > 366) return { ...result, error: "Pick at most a year at a time." };
    // Work orders issued up to a month before the first day can be scheduled inside it.
    window = { from, to, issuedFrom: addDays(from, -31) };
  } else {
    const settings = await extraWorkSettings();
    if (!settings.importOn) return { ...result, error: "Switched off." };
    if (!(await subPayBlankReady())) return { ...result, error: "Sub pay cannot be left blank on this database yet (migration 099)." };
    const start = settings.startDate < EARLIEST_DAY ? EARLIEST_DAY : settings.startDate;
    if (today < start) return { ...result, from: start, to: start, notes: [`Starts on ${start}.`] };
    const recheck = addDays(today, -RECHECK_DAYS);
    const issuedFrom = settings.lastRunAt && recheck > start ? recheck : start;
    window = { from: start, to: addDays(today, 366), issuedFrom };
    if (!(await claimRun())) return { ...result, busy: true };
  }
  result.from = window.from;
  result.to = window.to;

  const counts: Record<string, number> = {};
  let error = "";
  try {
    const call = await markateReader(BUDGET_MS + 30_000);
    if (!call) throw new Error("Markate is not connected.");
    const read = await readMarkate(call, window);
    Object.assign(result, { statusCounts: read.statusCounts, workOrdersRead: read.workOrdersRead, estimatesRead: read.estimatesRead, finished: read.finished });
    result.notes.push(...read.notes);

    const accounts = await crmAccounts();
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const remembered = await rememberedMatches();
    const squareOf = await managerSquareFinder();
    const logged = await loggedFor(read.candidates);
    let lastCreate = 0;

    for (const candidate of read.candidates) {
      const row: ResultRow = {
        key: candidate.key,
        refs: refOf(candidate),
        customer: candidate.customerName,
        address: candidate.address,
        jobDate: candidate.jobDate,
        amount: candidate.amount,
        description: candidate.description,
        status: candidate.statusText,
        done: candidate.done ? `${candidate.done.how} (${candidate.done.date})` : "",
        outcome: "skipped",
        reason: candidate.skip,
        account: "",
      };
      const add = (outcome: Outcome, reason: string, account = "") => {
        row.outcome = outcome;
        row.reason = reason;
        row.account = account;
        result.rows.push(row);
        result.counts[outcome] += 1;
        result.totals[outcome] = Math.round((result.totals[outcome] + candidate.amount) * 100) / 100;
      };

      // Already in the log: a real run only brings Done up to date.
      const known = logged.byKey.get(candidate.key) ?? candidate.woIds.map((wo) => logged.byWo.get(wo)).find(Boolean);
      if (known && known.outcome !== "needs_match") {
        add("already", known.outcome === "skipped" ? `Skipped before: ${known.reason}` : known.outcome === "dismissed" ? "Skipped by staff" : `Already ${known.outcome}`, known.account_name);
        if (!options.dryRun && candidate.done && !known.done_date && known.extra_job_id) {
          await markDone(known.extra_job_id, candidate.done);
          await getSql()`UPDATE markate_extra_sales SET done_date = ${candidate.done.date}::date, done_how = ${candidate.done.how}, markate_status = ${candidate.statusText}, updated_at = now() WHERE id = ${known.id}::bigint`;
        }
        continue;
      }

      if (candidate.skip) {
        add("skipped", candidate.skip);
        if (!options.dryRun) await writeLog(candidate, "skipped", {});
        continue;
      }

      // A later visit of a multi-day job already logged: joins that sale.
      const group = await loggedGroup(candidate);
      if (group) {
        add("already", `Same job as ${group.wo_numbers || group.sale_key} (one sale for a multi-day job)`, group.account_name);
        if (!options.dryRun) {
          await getSql()`UPDATE markate_extra_sales SET wo_ids = (SELECT array_agg(DISTINCT x) FROM unnest(wo_ids || ${candidate.woIds}::text[]) x),
            wo_numbers = wo_numbers || ', ' || ${candidate.woNumbers.join(", ")}, updated_at = now() WHERE id = ${group.id}::bigint`;
        }
        continue;
      }

      const match = matchAccount(candidate, accounts, remembered);
      if ("needs" in match) {
        add("needs_match", match.needs);
        if (!options.dryRun) await writeLog(candidate, "needs_match", { reason: match.needs });
        continue;
      }
      const account = byId.get(match.accountId)!;
      const matchedBy = match.why === "name" ? "name" : match.why === "street" ? "street + zip" : "picked before";

      const same = await handEntered(candidate, account.id);
      if (same) {
        add("linked", `Linked to ${same.job_number} (${same.why})`, account.name);
        if (!options.dryRun) {
          await linkTo(same, candidate);
          await writeLog(candidate, "linked", { reason: `Linked to ${same.job_number} (${same.why}); account by ${matchedBy}`, accountId: account.id, accountName: account.name, extraJobId: same.id, saleId: same.sale_id });
        }
        continue;
      }

      if (options.dryRun) {
        add("created", `Would create an extra job + sale (account by ${matchedBy})`, account.name);
        continue;
      }
      if (Date.now() - lastCreate < SALE_GAP_MS) await sleep(SALE_GAP_MS - (Date.now() - lastCreate));
      const made = await createFor(candidate, account, squareOf);
      lastCreate = Date.now();
      add("created", `Extra job + sale created (account by ${matchedBy})`, account.name);
      await writeLog(candidate, "created", { reason: `Account by ${matchedBy}`, accountId: account.id, accountName: account.name, extraJobId: made.jobId, saleId: made.saleId });
    }

    if (!options.dryRun) await takeDownFilledPapers();
  } catch (failure) {
    error = failure instanceof Error ? failure.message : "The run failed.";
    result.error = error;
  } finally {
    if (!options.dryRun) {
      for (const [key, n] of Object.entries(result.counts)) counts[key] = n;
      await endRun(counts, error);
    }
  }
  return result;
}

/* ---------- Needs a match, the log ---------- */

export type LogEntry = {
  id: string;
  refs: string;
  customer: string;
  address: string;
  description: string;
  amount: number;
  jobDate: string;
  status: string;
  done: string;
  outcome: string;
  reason: string;
  accountName: string;
  extraJobId: string;
  decidedBy: string;
  foundAt: string;
};

export async function listExtraWorkLog(which: "needs_match" | "recent"): Promise<LogEntry[]> {
  const rows = (await getSql().query(
    `SELECT ${LOG_COLUMNS}, decided_by, found_at FROM markate_extra_sales
     WHERE ${which === "needs_match" ? "outcome = 'needs_match'" : "true"}
     ORDER BY ${which === "needs_match" ? "job_date, id" : "updated_at DESC, id DESC"} LIMIT 300`
  )) as (LogRow & { decided_by: string; found_at: string })[];
  return rows.map((r) => ({
    id: r.id,
    refs: r.wo_numbers || r.estimate_number,
    customer: r.customer_name,
    address: r.address,
    description: r.description,
    amount: Number(r.amount) || 0,
    jobDate: r.job_date ?? "",
    status: r.markate_status,
    done: r.done_date ? `${r.done_how} (${r.done_date})` : "",
    outcome: r.outcome,
    reason: r.reason,
    accountName: r.account_name,
    extraJobId: r.extra_job_id,
    decidedBy: r.decided_by,
    foundAt: iso(r.found_at),
  }));
}

/** The log row back as a candidate (to create it once staff picked the account). */
function candidateOf(row: LogRow): Candidate {
  return {
    key: row.sale_key,
    woIds: row.wo_ids ?? [],
    woNumbers: row.wo_numbers ? row.wo_numbers.split(", ") : [],
    estimateId: row.estimate_id,
    estimateNumber: row.estimate_number,
    customerId: row.customer_id,
    customerName: row.customer_name,
    address: row.address,
    description: row.description,
    amount: Number(row.amount) || 0,
    jobDate: row.job_date ?? todayNy(),
    status: row.markate_status,
    statusText: row.markate_status,
    done: row.done_date ? { date: row.done_date, how: row.done_how } : null,
    skip: "",
  };
}

/**
 * "Needs a match" -> staff picked the account: remembered for this Markate
 * customer + street, and this sale (and the others waiting for the same
 * customer + street) are linked or created now. Works even with the switch
 * off: staff decided it.
 */
export async function pickAccount(logId: string, accountId: string, by: string): Promise<{ done: number } | { error: string }> {
  const sql = getSql();
  const rows = (await sql.query(`SELECT ${LOG_COLUMNS} FROM markate_extra_sales WHERE id = $1::bigint AND outcome = 'needs_match'`, [logId])) as LogRow[];
  const row = rows[0];
  if (!row) return { error: "That one was already decided." };
  const account = (await crmAccounts()).find((a) => a.id === accountId);
  if (!account) return { error: "That account was not found." };
  if (!(await subPayBlankReady())) return { error: "Sub pay cannot be left blank on this database yet (migration 099)." };
  const street = streetOf(row);
  if (row.customer_id) {
    await sql`
      INSERT INTO markate_customer_accounts (customer_id, street_key, account_id, picked_by) VALUES (${row.customer_id}, ${street}, ${account.id}, ${by})
      ON CONFLICT (customer_id, street_key) DO UPDATE SET account_id = EXCLUDED.account_id, picked_by = EXCLUDED.picked_by, picked_at = now()
    `;
  }
  const waiting = row.customer_id
    ? ((await sql.query(`SELECT ${LOG_COLUMNS} FROM markate_extra_sales WHERE outcome = 'needs_match' AND customer_id = $1 ORDER BY job_date, id`, [row.customer_id])) as LogRow[]).filter(
        (other) => other.id === row.id || streetOf(other) === street
      )
    : [row];
  const squareOf = await managerSquareFinder();
  let done = 0;
  for (const one of waiting) {
    const candidate = candidateOf(one);
    const same = await handEntered(candidate, account.id);
    if (same) {
      await linkTo(same, candidate);
      await writeLog(candidate, "linked", { reason: `Linked to ${same.job_number} (${same.why}); account picked by ${by}`, accountId: account.id, accountName: account.name, extraJobId: same.id, saleId: same.sale_id, by });
    } else {
      if (done > 0) await sleep(SALE_GAP_MS);
      const made = await createFor(candidate, account, squareOf);
      await writeLog(candidate, "created", { reason: `Account picked by ${by}`, accountId: account.id, accountName: account.name, extraJobId: made.jobId, saleId: made.saleId, by });
    }
    done += 1;
  }
  return { done };
}

/** "Needs a match" -> Skip: never comes in. */
export async function dismissMatch(logId: string, by: string): Promise<boolean> {
  const rows = (await getSql()`
    UPDATE markate_extra_sales SET outcome = 'dismissed', reason = ${`Skipped by ${by}`}, decided_by = ${by}, updated_at = now()
    WHERE id = ${logId}::bigint AND outcome = 'needs_match' RETURNING id
  `) as unknown[];
  return rows.length > 0;
}

/* ---------- the "Fill in sub pay" paper ---------- */

/** Takes one job's "Fill in sub pay" paper down. */
async function takeDownPaper(jobId: string, why: string): Promise<void> {
  await getSql()`
    UPDATE handoff_items SET board_done_at = now(), board_done_by = ${why.slice(0, 120)}
    WHERE kind = 'note' AND item_id = ${`${SUB_PAY_PAPER}${jobId}`} AND board_done_at IS NULL
  `;
}

/** "In-house, no sub pay" on the paper: our own crew did it, so no sub and $0 sub pay; the paper comes down. */
export async function markInHouse(jobId: string, by: string): Promise<"ok" | "not-found"> {
  const rows = (await getSql()`
    UPDATE extra_jobs SET performed_by = 'in_house', crew_names = '', sub_id = '', sub_name = '', sub_pay = 0, edited_by = ${by}, edited_at = now()
    WHERE id = ${jobId}::bigint AND source = 'markate' AND status <> 'cancelled'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) return "not-found";
  await takeDownPaper(jobId, `In-house, no sub pay (${by})`);
  return "ok";
}

/** Papers whose job now has its sub pay (or is in-house or cancelled) come down by themselves. */
async function takeDownFilledPapers(): Promise<void> {
  const rows = (await getSql()`
    SELECT substring(h.item_id from ${SUB_PAY_PAPER.length + 1}) AS job_id FROM handoff_items h
    JOIN extra_jobs j ON j.id::text = substring(h.item_id from ${SUB_PAY_PAPER.length + 1})
    WHERE h.kind = 'note' AND left(h.item_id, ${SUB_PAY_PAPER.length}) = ${SUB_PAY_PAPER} AND h.board_done_at IS NULL
      AND (j.sub_pay IS NOT NULL OR j.performed_by = 'in_house' OR j.status = 'cancelled')
  `) as { job_id: string }[];
  for (const row of rows) await takeDownPaper(row.job_id, "Sub pay filled in");
}

/** For the paper's sub pay box: the job and the sub list (the account's own sub first picked). */
export async function subPayChoices(jobId: string): Promise<{ job: { id: string; jobNumber: string; accountName: string; description: string; amount: number; subId: string; subPay: number | null; inHouse: boolean; status: string }; subs: { id: string; name: string }[] } | null> {
  const sql = getSql();
  const jobs = (await sql`
    SELECT j.id::text, j.job_number, j.account_name, j.description, j.customer_price::text AS amount, j.sub_pay::text AS sub_pay, j.performed_by, j.status,
           COALESCE(NULLIF(j.sub_id, ''), a.subcontractor_id, '') AS sub_id
    FROM extra_jobs j LEFT JOIN accounts a ON a.id = j.account_id
    WHERE j.id = ${jobId}::bigint AND j.source = 'markate'
  `) as { id: string; job_number: string; account_name: string; description: string; amount: string; sub_pay: string | null; performed_by: string; status: string; sub_id: string }[];
  const job = jobs[0];
  if (!job) return null;
  const subs = (await sql`
    SELECT id, COALESCE(NULLIF(btrim(contact_name), ''), NULLIF(btrim(company_name), ''), id) AS name FROM subcontractors
    WHERE lower(btrim(status)) NOT IN ('inactive', 'terminated', 'archived')
    ORDER BY lower(COALESCE(NULLIF(btrim(contact_name), ''), NULLIF(btrim(company_name), ''), id))
  `) as { id: string; name: string }[];
  return {
    job: {
      id: job.id,
      jobNumber: job.job_number,
      accountName: job.account_name,
      description: job.description,
      amount: Number(job.amount) || 0,
      subId: job.sub_id ?? "",
      subPay: job.sub_pay === null ? null : Number(job.sub_pay) || 0,
      inHouse: job.performed_by === "in_house",
      status: job.status,
    },
    subs,
  };
}

/**
 * "Fill in sub pay" on the paper: the sub and the sub pay of a Markate extra
 * job, also once it is Done (a Markate job often comes in already done, and
 * the Extra Job form locks done jobs). The paper comes down.
 */
export async function setSubPay(jobId: string, subId: string, subPay: number, by: string): Promise<"ok" | "not-found" | "no-sub"> {
  const sql = getSql();
  const subs = (await sql`SELECT id, COALESCE(NULLIF(btrim(contact_name), ''), NULLIF(btrim(company_name), ''), id) AS name FROM subcontractors WHERE id = ${subId}`) as { id: string; name: string }[];
  if (!subs[0]) return "no-sub";
  const rows = (await sql`
    UPDATE extra_jobs SET performed_by = 'sub', crew_names = '', sub_id = ${subs[0].id}, sub_name = ${subs[0].name}, sub_pay = ${subPay}, edited_by = ${by}, edited_at = now()
    WHERE id = ${jobId}::bigint AND source = 'markate' AND status <> 'cancelled'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) return "not-found";
  await takeDownPaper(jobId, `Sub pay filled in (${by})`);
  return "ok";
}
