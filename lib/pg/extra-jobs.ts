// Extra Jobs in Postgres (db/migrations/021_extra_jobs.sql). Postgres only.
// Nothing here reads or writes Google Sheets or Apps Script.
//
// The tables may not exist yet in a database (production does not have them
// until migration 021 is applied there), so every caller first asks
// extraJobsReady() and treats "not ready" as "not set up here yet".
//
// For later, both easy to add from here:
//   - the customer portal asking for an extra job: createExtraJob() with
//     source "portal" and the request's id in portalRequestId;
//   - the Pin Board: listExtraJobs() gives the jobs still on "setup" (pin
//     them) and the ones that are "done" (take them down).

import { getSql } from "@/lib/db";
import {
  commissionPercentOf,
  type ExtraJob,
  type ExtraJobCommission,
  type ExtraJobEstimate,
  type ExtraJobAccount,
  type ExtraJobPhoto,
  type ExtraJobSource,
  type ExtraJobStatus,
  type FormChoices,
  type NewExtraJob,
  type PayRow,
} from "@/lib/extraJobs";
import { appendSale } from "@/lib/pg/sales";

let ready: boolean | null = null;

export async function extraJobsReady(): Promise<boolean> {
  if (ready === true) return true;
  try {
    const sql = getSql();
    // Ready means every Extra Jobs migration is in: the tables (021), the cancel columns (022) and the Customer WO # (023). The estimate (061) has its own check, estimatesReady().
    const rows = (await sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'extra_jobs' AND column_name = 'wo_number') AS ok
    `) as { ok: boolean }[];
    ready = rows[0]?.ok === true;
  } catch {
    ready = false;
  }
  return ready === true;
}

let estimatesOn = false;

/** True once migration 061 is in: the Estimate # and the approved estimate files. Until then both are hidden. */
export async function estimatesReady(): Promise<boolean> {
  if (estimatesOn) return true;
  try {
    const rows = (await getSql()`SELECT to_regclass('public.extra_job_estimates') IS NOT NULL AS ok`) as { ok: boolean }[];
    estimatesOn = rows[0]?.ok === true;
  } catch {
    estimatesOn = false;
  }
  return estimatesOn;
}

let inHouseOn = false;

/** True once migration 067 is in: a job can be In-house (our own crew, no sub). Until then the choice is hidden. */
export async function inHouseReady(): Promise<boolean> {
  if (inHouseOn) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'extra_jobs' AND column_name = 'performed_by') AS ok
    `) as { ok: boolean }[];
    inHouseOn = rows[0]?.ok === true;
  } catch {
    inHouseOn = false;
  }
  return inHouseOn;
}

let commissionOn = false;

/** True once migration 078 is in: a job can be One-time or Recurring. Until then the choice is hidden and every job is One-time. */
export async function commissionTypeReady(): Promise<boolean> {
  if (commissionOn) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'extra_jobs' AND column_name = 'commission_type') AS ok
    `) as { ok: boolean }[];
    commissionOn = rows[0]?.ok === true;
  } catch {
    commissionOn = false;
  }
  return commissionOn;
}

let noChargeOn = false;

/** True once migration 098 is in: a job can be "No charge to customer" (no price, no Sale). Until then the choice is hidden. */
export async function noChargeReady(): Promise<boolean> {
  if (noChargeOn) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'extra_jobs' AND column_name = 'no_charge') AS ok
    `) as { ok: boolean }[];
    noChargeOn = rows[0]?.ok === true;
  } catch {
    noChargeOn = false;
  }
  return noChargeOn;
}

let subPayBlankOn = false;

/** True once migration 099 is in: a No charge job's sub pay may be saved empty. Until then it is still required. */
export async function subPayBlankReady(): Promise<boolean> {
  if (subPayBlankOn) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'extra_jobs' AND column_name = 'sub_pay' AND is_nullable = 'YES') AS ok
    `) as { ok: boolean }[];
    subPayBlankOn = rows[0]?.ok === true;
  } catch {
    subPayBlankOn = false;
  }
  return subPayBlankOn;
}

/** The commission as saved: Recurring keeps its two dates, One-time has none. */
function commissionOf(input: { commissionType?: ExtraJobCommission; recurringStartDate?: string; recurringEndDate?: string }) {
  const type: ExtraJobCommission = input.commissionType === "recurring" ? "recurring" : "one_time";
  return {
    type,
    percent: commissionPercentOf(type),
    start: type === "recurring" ? (input.recurringStartDate ?? "") : "",
    end: type === "recurring" ? (input.recurringEndDate ?? "") : "",
  };
}

/** "Who did it" on an in-house job, as typed. */
const crewNamesOf = (input: { crewNames?: string }) => (input.crewNames ?? "").trim().slice(0, 200);

const iso = (value: string | Date | null | undefined) => (value ? new Date(value).toISOString() : "");

/** The optional Customer WO #, as typed (free text, at most 60 characters). */
const woNumberOf = (input: { woNumber?: string }) => (input.woNumber ?? "").trim().slice(0, 60);
/** The optional Estimate # (Markate), as typed. */
const estimateNumberOf = (input: { estimateNumber?: string }) => (input.estimateNumber ?? "").trim().slice(0, 60);

type JobRow = {
  id: string;
  job_number: string;
  wo_number: string;
  account_id: string;
  account_name: string;
  source: ExtraJobSource;
  description: string;
  job_day: string;
  customer_price: string;
  sub_id: string;
  sub_name: string;
  sub_pay: string | null;
  performed_by: string;
  crew_names: string;
  no_charge: boolean;
  commission_type: string;
  recurring_start: string | null;
  recurring_end: string | null;
  sold_by: string;
  manager: string;
  status: ExtraJobStatus;
  sale_id: string;
  created_by: string;
  created_at: string | Date;
  setup_emailed_at: string | Date | null;
  done_by: string;
  done_at: string | Date | null;
  done_note: string;
  done_emailed_at: string | Date | null;
  cancelled_by: string;
  cancelled_at: string | Date | null;
  cancel_reason: string;
  cancel_emailed_at: string | Date | null;
  edited_by: string;
  edited_at: string | Date | null;
  photos: { id: number; url: string; file_name: string; uploaded_by: string; uploaded_at: string }[] | null;
  estimate_number: string | null;
  estimates: { id: number; url: string; file_name: string; content_type: string; uploaded_by: string; uploaded_at: string }[] | null;
  estimates_on: boolean;
};

function toJob(row: JobRow): ExtraJob {
  const estimates: ExtraJobEstimate[] = (row.estimates ?? []).map((file) => ({
    id: String(file.id),
    url: file.url,
    fileName: file.file_name,
    contentType: file.content_type,
    uploadedBy: file.uploaded_by,
    uploadedAt: iso(file.uploaded_at),
  }));
  const photos: ExtraJobPhoto[] = (row.photos ?? []).map((photo) => ({
    id: String(photo.id),
    url: photo.url,
    fileName: photo.file_name,
    uploadedBy: photo.uploaded_by,
    uploadedAt: iso(photo.uploaded_at),
  }));
  return {
    id: String(row.id),
    jobNumber: row.job_number,
    woNumber: row.wo_number,
    estimateNumber: row.estimate_number ?? "",
    accountId: row.account_id,
    accountName: row.account_name,
    source: row.source,
    description: row.description,
    jobDate: row.job_day,
    customerPrice: Number(row.customer_price) || 0,
    subId: row.sub_id,
    subName: row.sub_name,
    // Empty (migration 099): left blank on a No charge job.
    subPay: row.sub_pay === null ? null : Number(row.sub_pay) || 0,
    inHouse: row.performed_by === "in_house",
    crewNames: row.crew_names ?? "",
    noCharge: row.no_charge === true,
    soldBy: row.sold_by,
    commissionType: row.commission_type === "recurring" ? "recurring" : "one_time",
    recurringStartDate: row.recurring_start ?? "",
    recurringEndDate: row.recurring_end ?? "",
    manager: row.manager,
    status: row.status,
    saleId: row.sale_id,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    doneBy: row.done_by,
    doneAt: iso(row.done_at),
    doneNote: row.done_note,
    cancelledBy: row.cancelled_by,
    cancelledAt: iso(row.cancelled_at),
    cancelReason: row.cancel_reason,
    editedBy: row.edited_by,
    editedAt: iso(row.edited_at),
    setupEmailed: Boolean(row.setup_emailed_at),
    doneEmailed: Boolean(row.done_emailed_at),
    cancelEmailed: Boolean(row.cancel_emailed_at),
    photos,
    estimates,
    estimatesOn: row.estimates_on === true,
  };
}

/** The job query. The Estimate # and the estimate files only once migration 061 is in (before it, empty). */
async function selectJob(): Promise<string> {
  const on = await estimatesReady();
  const estimates = on
    ? `j.estimate_number, true AS estimates_on, COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', e.id, 'url', e.url, 'file_name', e.file_name, 'content_type', e.content_type, 'uploaded_by', e.uploaded_by, 'uploaded_at', e.uploaded_at) ORDER BY e.uploaded_at, e.id)
           FROM extra_job_estimates e WHERE e.job_id = j.id
         ), '[]'::jsonb) AS estimates`
    : `'' AS estimate_number, false AS estimates_on, '[]'::jsonb AS estimates`;
  // In-house (migration 067). Before it, every job is a sub job.
  const inHouse = (await inHouseReady()) ? `j.performed_by, j.crew_names` : `'sub' AS performed_by, '' AS crew_names`;
  // One-time / Recurring (migration 078). Before it, every job is One-time.
  const commission = (await commissionTypeReady())
    ? `j.commission_type, j.recurring_start_date::text AS recurring_start, j.recurring_end_date::text AS recurring_end`
    : `'one_time' AS commission_type, NULL AS recurring_start, NULL AS recurring_end`;
  // No charge to customer (migration 098). Before it, the customer always pays.
  const noCharge = (await noChargeReady()) ? `j.no_charge` : `false AS no_charge`;
  return `
  SELECT j.id::text, j.job_number, j.wo_number, j.account_id, j.account_name, j.source, j.description, j.job_date::text AS job_day,
         j.customer_price::text, j.sub_id, j.sub_name, j.sub_pay::text, ${inHouse}, ${noCharge}, ${commission}, j.sold_by, j.manager, j.status, j.sale_id,
         j.created_by, j.created_at, j.setup_emailed_at, j.done_by, j.done_at, j.done_note, j.done_emailed_at,
         j.cancelled_by, j.cancelled_at, j.cancel_reason, j.cancel_emailed_at, j.edited_by, j.edited_at,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', p.id, 'url', p.url, 'file_name', p.file_name, 'uploaded_by', p.uploaded_by, 'uploaded_at', p.uploaded_at) ORDER BY p.uploaded_at, p.id)
           FROM extra_job_photos p WHERE p.job_id = j.id AND p.moment = 'after'
         ), '[]'::jsonb) AS photos,
         ${estimates}
  FROM extra_jobs j`;
}

/** Every extra job: the ones still to do first (soonest date first), then the done and the cancelled ones (newest first). */
export async function listExtraJobs(): Promise<ExtraJob[]> {
  const sql = getSql();
  const rows = (await sql.query(
    `${await selectJob()} ORDER BY (j.status <> 'setup'), CASE WHEN j.status = 'setup' THEN j.job_date END ASC, COALESCE(j.done_at, j.cancelled_at) DESC NULLS LAST, j.id DESC LIMIT 1000`
  )) as JobRow[];
  return rows.map(toJob);
}

export async function getExtraJob(id: string): Promise<ExtraJob | null> {
  if (!/^\d+$/.test(id)) return null;
  const sql = getSql();
  const rows = (await sql.query(`${await selectJob()} WHERE j.id = $1::bigint`, [id])) as JobRow[];
  return rows[0] ? toJob(rows[0]) : null;
}

/** What the work order prints about the place. */
export async function getJobAccount(accountId: string): Promise<ExtraJobAccount | null> {
  if (!accountId) return null;
  const sql = getSql();
  const rows = (await sql`
    SELECT address, city, zip, key_alarm_access_info, has_key, alarm_code, contact_name, phone FROM accounts WHERE id = ${accountId} LIMIT 1
  `) as { address: string; city: string; zip: string; key_alarm_access_info: string; has_key: string; alarm_code: string; contact_name: string; phone: string }[];
  const row = rows[0];
  if (!row) return null;
  return {
    address: row.address.trim(),
    city: row.city.trim(),
    zip: row.zip.trim(),
    keyAccess: row.key_alarm_access_info.trim(),
    hasKey: row.has_key.trim(),
    alarmCode: row.alarm_code.trim(),
    contactName: row.contact_name.trim(),
    phone: row.phone.trim(),
  };
}

/** The lists the quick form picks from: accounts (with their usual sub), subs, and who can have sold it. */
export async function getFormChoices(me: string): Promise<FormChoices> {
  const sql = getSql();
  const [accounts, subs, sellers] = (await Promise.all([
    sql`
      SELECT a.id, btrim(a.account_name) AS name, COALESCE(a.subcontractor_id, '') AS sub_id,
             COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), '') AS manager,
             btrim(concat_ws(', ', NULLIF(btrim(a.address), ''), NULLIF(btrim(a.city), ''))) AS address,
             (a.status_key = 'active') AS active
      FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
      WHERE a.id IS NOT NULL AND btrim(a.account_name) <> '' AND a.status_key <> 'cancelled' AND (to_jsonb(a)->>'deleted_at') IS NULL
      ORDER BY (a.status_key = 'active') DESC, lower(btrim(a.account_name))
    `,
    sql`
      SELECT id, COALESCE(NULLIF(btrim(contact_name), ''), NULLIF(btrim(company_name), ''), id) AS name
      FROM subcontractors
      WHERE lower(btrim(status)) NOT IN ('inactive', 'terminated', 'archived')
      ORDER BY lower(COALESCE(NULLIF(btrim(contact_name), ''), NULLIF(btrim(company_name), ''), id))
    `,
    sql`SELECT btrim(name) AS name FROM staff WHERE role = 'Manager' AND active AND btrim(name) <> '' AND lower(btrim(name)) <> 'cw' ORDER BY lower(name)`,
  ])) as [{ id: string; name: string; sub_id: string; manager: string; address: string; active: boolean }[], { id: string; name: string }[], { name: string }[]];
  return {
    accounts: accounts.map((row) => ({ id: row.id, name: row.name, subId: row.sub_id, manager: row.manager, address: row.address, active: row.active === true })),
    subs,
    sellers: sellers.map((row) => row.name),
    me,
    inHouseOn: await inHouseReady(),
    commissionOn: await commissionTypeReady(),
    noChargeOn: await noChargeReady(),
  };
}

/**
 * The job's Sale: One-time 10%, or Recurring 4% with its dates. Saved on the
 * job (sale_id). Throws when the Sale cannot be saved.
 */
async function addJobSale(id: string, jobNumber: string, input: NewExtraJob): Promise<void> {
  const sql = getSql();
  const commission = commissionOf(input);
  const managers = (await sql`
    SELECT COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), '') AS manager
    FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id WHERE a.id = ${input.accountId} LIMIT 1
  `) as { manager: string }[];
  const saleId = await appendSale({
    accountId: input.accountId,
    accountName: input.accountName.trim(),
    // The sale is made the day the job is set up; the job itself may be weeks away.
    saleDate: new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }),
    serviceSold: input.description.trim().slice(0, 300),
    // The Sale carries the Customer WO # when there is one, and our job number when there is not.
    workOrderEstimateNumber: woNumberOf(input) || jobNumber,
    soldBy: input.soldBy.trim(),
    amountSold: input.customerPrice,
    commissionPercent: commission.percent,
    status: "Pending",
    notes: `Extra job ${jobNumber}, for ${input.jobDate}. Created by the Extra Jobs page.`,
    serviceType: "Extra Service",
    manager: managers[0]?.manager ?? "",
    recurringStartDate: commission.start,
    recurringEndDate: commission.end,
  });
  await sql`UPDATE extra_jobs SET sale_id = ${saleId} WHERE id = ${id}::bigint`;
}

/**
 * Sets an extra job up and creates its Sale: One-time 10%, or Recurring 4%
 * with its start and end dates (migration 078).
 * If the Sale cannot be saved, the job is not kept either: a job with no
 * Sale would be an extra job nobody gets commission for.
 * No charge to customer (migration 098): price 0, no Who sold it, and no
 * Sale at all (nobody gets commission). The sub pay is kept as typed.
 */
export async function createExtraJob(given: NewExtraJob & { portalRequestId?: string }, by: string): Promise<ExtraJob> {
  const sql = getSql();
  const noCharge = given.noCharge === true && (await noChargeReady());
  const input = noCharge ? { ...given, customerPrice: 0, soldBy: "", commissionType: "one_time" as const, recurringStartDate: "", recurringEndDate: "" } : given;
  const inserted = (await sql`
    INSERT INTO extra_jobs (job_number, wo_number, account_id, account_name, source, portal_request_id, description, job_date, customer_price,
                            sub_id, sub_name, sub_pay, sold_by, manager, created_by)
    VALUES ('EJ-' || nextval('extra_job_number_seq')::text, ${woNumberOf(input)}, ${input.accountId}, ${input.accountName.trim()}, ${input.source}, ${input.portalRequestId ?? ""},
            ${input.description.trim().slice(0, 2000)}, ${input.jobDate}::date, ${input.customerPrice}, ${input.subId}, ${input.subName.trim()}, ${input.subPay},
            ${input.soldBy.trim()}, ${by}, ${by})
    RETURNING id::text, job_number
  `) as { id: string; job_number: string }[];
  const { id, job_number: jobNumber } = inserted[0];
  // The optional Estimate # (migration 061). Before 061 it is not asked for.
  if (estimateNumberOf(input) && (await estimatesReady())) {
    await sql`UPDATE extra_jobs SET estimate_number = ${estimateNumberOf(input)} WHERE id = ${id}::bigint`;
  }
  // In-house (migration 067): our own crew, so the sub fields are already empty and the sub pay 0.
  if (input.inHouse && (await inHouseReady())) {
    await sql`UPDATE extra_jobs SET performed_by = 'in_house', crew_names = ${crewNamesOf(input)} WHERE id = ${id}::bigint`;
  }
  // One-time / Recurring (migration 078). Before 078 the API refuses Recurring, so this is always One-time then.
  const commission = commissionOf(input);
  if (commission.type === "recurring" && (await commissionTypeReady())) {
    await sql`
      UPDATE extra_jobs SET commission_type = 'recurring', recurring_start_date = ${commission.start}::date, recurring_end_date = ${commission.end || null}::date
      WHERE id = ${id}::bigint
    `;
  }

  // No charge: no Sale, no commission.
  if (noCharge) {
    await sql`UPDATE extra_jobs SET no_charge = true WHERE id = ${id}::bigint`;
    return (await getExtraJob(id)) as ExtraJob;
  }

  try {
    await addJobSale(id, jobNumber, input);
  } catch (error) {
    await sql`DELETE FROM extra_jobs WHERE id = ${id}::bigint`;
    throw error;
  }
  return (await getExtraJob(id)) as ExtraJob;
}

export async function addJobPhoto(jobId: string, url: string, fileName: string, by: string): Promise<void> {
  const sql = getSql();
  await sql`INSERT INTO extra_job_photos (job_id, url, file_name, uploaded_by) VALUES (${jobId}::bigint, ${url}, ${fileName.slice(0, 200)}, ${by})`;
}

/** An approved estimate file, already in Blob storage, saved on the job (migration 061). */
export async function addJobEstimate(jobId: string, file: { url: string; fileName: string; contentType: string }, by: string): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO extra_job_estimates (job_id, url, file_name, content_type, uploaded_by)
    VALUES (${jobId}::bigint, ${file.url}, ${file.fileName.slice(0, 200)}, ${file.contentType.slice(0, 100)}, ${by})
  `;
}

/**
 * Marks a job Done (ready to invoice). An after photo is optional: labor-only jobs have none.
 * Returns "not-found", "already" (someone marked it first), "cancelled" or the job.
 */
export async function finishExtraJob(id: string, by: string, note: string): Promise<ExtraJob | "not-found" | "already" | "cancelled"> {
  const job = await getExtraJob(id);
  if (!job) return "not-found";
  if (job.status === "done") return "already";
  if (job.status === "cancelled") return "cancelled";
  const sql = getSql();
  const rows = (await sql`
    UPDATE extra_jobs SET status = 'done', done_by = ${by}, done_at = now(), done_note = ${note.trim().slice(0, 1000)}
    WHERE id = ${id}::bigint AND status = 'setup'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) return "already";
  return (await getExtraJob(id)) as ExtraJob;
}

/** Remembers that the office was told. */
export async function stampEmailed(id: string, which: "setup" | "done" | "cancel"): Promise<void> {
  const sql = getSql();
  if (which === "setup") await sql`UPDATE extra_jobs SET setup_emailed_at = now() WHERE id = ${id}::bigint`;
  else if (which === "done") await sql`UPDATE extra_jobs SET done_emailed_at = now() WHERE id = ${id}::bigint`;
  else await sql`UPDATE extra_jobs SET cancel_emailed_at = now() WHERE id = ${id}::bigint`;
}

/**
 * Changes a job that is still on "Set up": any field of the quick form. Its
 * Sale is changed to match (account, what was sold, who sold it, the amount,
 * One-time 10% or Recurring 4% and its dates). Returns "not-found", "locked" (the job is
 * already done or cancelled) or the job.
 * Changed to No charge (migration 098): its Sale is cancelled (commission 0)
 * and let go. Changed back to Customer pays: a new Sale is made.
 */
export async function updateExtraJob(id: string, given: NewExtraJob, by: string): Promise<ExtraJob | "not-found" | "locked"> {
  const job = await getExtraJob(id);
  if (!job) return "not-found";
  if (job.status !== "setup") return "locked";
  const sql = getSql();
  const noChargeOn = await noChargeReady();
  const noCharge = given.noCharge === true && noChargeOn;
  const input = noCharge ? { ...given, customerPrice: 0, soldBy: "", commissionType: "one_time" as const, recurringStartDate: "", recurringEndDate: "" } : given;
  const rows = (await sql`
    UPDATE extra_jobs SET
      account_id = ${input.accountId}, account_name = ${input.accountName.trim()}, source = ${input.source},
      description = ${input.description.trim().slice(0, 2000)}, job_date = ${input.jobDate}::date, customer_price = ${input.customerPrice},
      sub_id = ${input.subId}, sub_name = ${input.subName.trim()}, sub_pay = ${input.subPay}, sold_by = ${input.soldBy.trim()},
      wo_number = ${woNumberOf(input)}, edited_by = ${by}, edited_at = now()
    WHERE id = ${id}::bigint AND status = 'setup'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) return "locked";
  if (input.estimateNumber !== undefined && (await estimatesReady())) {
    await sql`UPDATE extra_jobs SET estimate_number = ${estimateNumberOf(input)} WHERE id = ${id}::bigint`;
  }
  if (await inHouseReady()) {
    await sql`
      UPDATE extra_jobs SET performed_by = ${input.inHouse ? "in_house" : "sub"}, crew_names = ${input.inHouse ? crewNamesOf(input) : ""}
      WHERE id = ${id}::bigint
    `;
  }

  // One-time / Recurring (migration 078). Before 078 the job stays One-time, as it was.
  const kind = (await commissionTypeReady()) ? commissionOf(input) : commissionOf({ commissionType: "one_time" });
  if (await commissionTypeReady()) {
    await sql`
      UPDATE extra_jobs SET commission_type = ${kind.type},
        recurring_start_date = ${kind.start || null}::date, recurring_end_date = ${kind.end || null}::date
      WHERE id = ${id}::bigint
    `;
  }

  if (noChargeOn) await sql`UPDATE extra_jobs SET no_charge = ${noCharge} WHERE id = ${id}::bigint`;

  // Now No charge: the Sale it had is cancelled (nobody is paid commission) and is no longer the job's.
  if (noCharge) {
    if (job.saleId) {
      const now = new Date().toISOString();
      await sql`
        UPDATE sales s SET
          status = 'Cancelled',
          commission_percent_raw = '0', commission_percent = 0, commission_amount_raw = '0', commission_amount = 0,
          notes = ${`Extra job ${job.jobNumber} was changed to No charge to customer by ${by}.`},
          updated_at_raw = ${now}, sale_updated_at = ${now}::timestamptz, updated_at = now()
        WHERE s.sale_id = ${job.saleId} AND s.notes LIKE ${`Extra job ${job.jobNumber},%`}
      `;
      await sql`UPDATE extra_jobs SET sale_id = '' WHERE id = ${id}::bigint`;
    }
    return (await getExtraJob(id)) as ExtraJob;
  }

  // Was No charge, now the customer pays: it gets its Sale now.
  if (!job.saleId) {
    await addJobSale(id, job.jobNumber, input);
    return (await getExtraJob(id)) as ExtraJob;
  }

  if (job.saleId) {
    const commission = Math.round(input.customerPrice * kind.percent) / 100;
    const now = new Date().toISOString();
    // Only the Sale this job created (its note starts with the job number).
    await sql`
      UPDATE sales s SET
        account_id_raw = ${input.accountId}, account_name = ${input.accountName.trim()},
        account_ref = (SELECT a.id FROM accounts a WHERE a.id = ${input.accountId} LIMIT 1),
        service_sold = ${input.description.trim().slice(0, 300)}, sold_by = ${input.soldBy.trim()},
        work_order_estimate_number = ${woNumberOf(input) || job.jobNumber},
        amount_sold_raw = ${String(input.customerPrice)}, amount_sold = ${input.customerPrice}, amount_raw = ${String(input.customerPrice)},
        commission_percent_raw = ${String(kind.percent)}, commission_percent = ${kind.percent},
        commission_amount_raw = ${String(commission)}, commission_amount = ${commission},
        recurring_start_date_raw = ${kind.start}, recurring_start_date = ${kind.start || null}::date,
        recurring_end_date_raw = ${kind.end}, recurring_end_date = ${kind.end || null}::date,
        notes = ${`Extra job ${job.jobNumber}, for ${input.jobDate}. Created by the Extra Jobs page.`},
        manager = COALESCE((
          SELECT COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), '') FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id WHERE a.id = ${input.accountId} LIMIT 1
        ), s.manager),
        updated_at_raw = ${now}, sale_updated_at = ${now}::timestamptz, updated_at = now()
      WHERE s.sale_id = ${job.saleId} AND s.notes LIKE ${`Extra job ${job.jobNumber},%`}
    `;
  }
  return (await getExtraJob(id)) as ExtraJob;
}

/**
 * Cancels a job that is still on "Set up". The reason is required. Its Sale
 * is cancelled too: Status "Cancelled" and commission 0, so nobody is paid
 * commission for a job that did not happen (the amount stays, for the
 * record). Returns "not-found", "locked" or the job.
 */
export async function cancelExtraJob(id: string, by: string, reason: string): Promise<ExtraJob | "not-found" | "locked"> {
  const job = await getExtraJob(id);
  if (!job) return "not-found";
  if (job.status !== "setup") return "locked";
  const why = reason.trim().slice(0, 1000);
  const sql = getSql();
  const rows = (await sql`
    UPDATE extra_jobs SET status = 'cancelled', cancelled_by = ${by}, cancelled_at = now(), cancel_reason = ${why}
    WHERE id = ${id}::bigint AND status = 'setup'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) return "locked";

  if (job.saleId) {
    const now = new Date().toISOString();
    await sql`
      UPDATE sales s SET
        status = 'Cancelled',
        commission_percent_raw = '0', commission_percent = 0, commission_amount_raw = '0', commission_amount = 0,
        notes = ${`Extra job ${job.jobNumber} was cancelled by ${by}: ${why}`},
        updated_at_raw = ${now}, sale_updated_at = ${now}::timestamptz, updated_at = now()
      WHERE s.sale_id = ${job.saleId} AND s.notes LIKE ${`Extra job ${job.jobNumber},%`}
    `;
  }
  return (await getExtraJob(id)) as ExtraJob;
}

/**
 * "Extra jobs to pay": the Done jobs whose job date is in the pay period,
 * per sub. Jobs that are not in the app, or not marked Done, are not here.
 * In-house jobs are not here either: no sub is paid for them. A No charge job
 * with no sub pay entered (migration 099) is listed as "Not entered" and left
 * out of the total.
 */
export async function getPayReport(from: string, to: string): Promise<PayRow[]> {
  const sql = getSql();
  const rows = (await sql.query(`${await selectJob()} WHERE j.status = 'done' AND j.job_date BETWEEN $1::date AND $2::date ORDER BY lower(j.sub_name), j.job_date, j.id`, [from, to])) as JobRow[];
  const bySub = new Map<string, PayRow>();
  for (const job of rows.map(toJob)) {
    if (job.inHouse) continue;
    const key = job.subId || job.subName.toLowerCase();
    const row = bySub.get(key) ?? { subId: job.subId, subName: job.subName, jobs: [], total: 0, notEntered: 0 };
    row.jobs.push(job);
    // A No charge job with no sub pay entered: listed, not added (the office checks with the account manager first).
    if (job.subPay === null) row.notEntered += 1;
    else row.total = Math.round((row.total + job.subPay) * 100) / 100;
    bySub.set(key, row);
  }
  return [...bySub.values()];
}
