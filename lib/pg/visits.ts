// Postgres versions of the visit reads/writes: the direct ones in
// lib/googleSheets.ts (Visit page read / edit, VisitEditLog, the customer
// portal's getVisitsByAccountName) and the two Apps Script actions the
// visit list uses (getVisits, addVisit). Same names, arguments, return
// shapes, ordering and error messages, so lib/data/visits.ts can switch.
//
// Every value the app reads back is the text the sheet shows (*_raw for
// dates and the condition score); typed columns next to them are filled on
// the side and never read here. Rows are read in sheet order (sheet_row).

import { getSql } from "@/lib/db";
import { HIDDEN_ACCOUNT_IDS } from "@/lib/pg/account-live";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";
import { takeDownOkPinsAfterVisit } from "@/lib/pg/checkin-follow-up";
import { ACTIVE as ACTIVE_ACCOUNT } from "@/lib/pg/no-schedule";
import { dateOrNull, toISO } from "@/lib/dateUtils";
import type { CustomerVisit, ManagerVisit, ManagerVisitUpdateInput, VisitEditLogEntry, VisitEditLogInput } from "@/lib/googleSheets";

type VisitRow = {
  visit_id: string;
  account_id_raw: string;
  account_name: string;
  visit_date_raw: string;
  visit_type: string;
  completed_by: string;
  condition_raw: string;
  follow_up_needed: string;
  notes: string;
  created_at_raw: string;
  updated_at_raw: string;
  follow_up_date_raw: string;
  sheet_row: number;
};

const VISIT_COLUMNS =
  "visit_id, account_id_raw, account_name, visit_date_raw, visit_type, completed_by, condition_raw, follow_up_needed, notes, created_at_raw, updated_at_raw, follow_up_date_raw, sheet_row";

/** Every visit that counts, in sheet order. `withUnreviewed`: auto visits waiting for review too (one visit's own page). */
async function allVisitRows(withUnreviewed = false): Promise<VisitRow[]> {
  const sql = getSql();
  return (await sql.query(
    `SELECT ${VISIT_COLUMNS} FROM visits
     WHERE (account_ref IS NULL OR account_ref NOT IN ${HIDDEN_ACCOUNT_IDS}) ${withUnreviewed ? "" : `AND ${COUNTED_VISIT()}`}
     ORDER BY sheet_row`
  )) as VisitRow[];
}

/* ---------- the visit's sub and who did it (migration 086) ---------- */

let subColumnsCache = false;
/** Migration 086 is in: visits.sub_id and visits.completed_by_staff_id. */
async function visitSubColumnsReady(): Promise<boolean> {
  if (subColumnsCache) return true;
  try {
    const rows = (await getSql()`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'visits' AND column_name IN ('sub_id', 'completed_by_staff_id')
    `) as { n: number }[];
    subColumnsCache = rows[0]?.n === 2;
  } catch {
    subColumnsCache = false;
  }
  return subColumnsCache;
}

/** SQL: a name with case, spaces and accents taken out ("Andrés" = "andres"). */
const nameKey = (expr: string) => `lower(translate(btrim(${expr}), 'áéíóúÁÉÍÓÚñÑüÜ', 'aeiouAEIOUnNuU'))`;

/** A sub's name as the lists show it: "Company (Contact)" when both are there and differ. */
const SUB_LABEL = `CASE WHEN btrim(s.company_name) <> '' AND btrim(s.contact_name) <> '' AND lower(btrim(s.company_name)) <> lower(btrim(s.contact_name))
  THEN btrim(s.company_name) || ' (' || btrim(s.contact_name) || ')' ELSE COALESCE(NULLIF(btrim(s.company_name), ''), btrim(s.contact_name)) END`;

/**
 * Per visit: its sub (by sub ID, migration 086) and who did it as the Staff
 * list names them: by Staff ID once 086 is in, else by the name written on
 * the visit when exactly one staff member has it, ignoring accents ("Andres"
 * shows as "Andrés"). Nothing is changed. Empty when it cannot be read.
 */
async function visitExtras(): Promise<Map<string, { subId: string; subName: string; staffName: string }>> {
  const out = new Map<string, { subId: string; subName: string; staffName: string }>();
  try {
    const ready = await visitSubColumnsReady();
    const rows = (await getSql().query(
      `WITH staff_keys AS (
         SELECT ${nameKey("name")} AS name_key, min(btrim(name)) AS name FROM staff WHERE btrim(name) <> '' GROUP BY 1 HAVING count(*) = 1
       )
       SELECT v.visit_id,
              ${ready ? "v.sub_id" : "NULL::text"} AS sub_id,
              ${ready ? `(SELECT ${SUB_LABEL} FROM subcontractors s WHERE s.id = v.sub_id)` : "NULL::text"} AS sub_name,
              COALESCE(${ready ? "(SELECT btrim(st.name) FROM staff st WHERE st.id = v.completed_by_staff_id)," : ""} k.name) AS staff_name
       FROM visits v
       LEFT JOIN staff_keys k ON k.name_key = ${nameKey("v.completed_by")}`
    )) as { visit_id: string; sub_id: string | null; sub_name: string | null; staff_name: string | null }[];
    for (const row of rows) out.set(row.visit_id, { subId: row.sub_id ?? "", subName: row.sub_name ?? "", staffName: row.staff_name ?? "" });
  } catch (error) {
    console.error("[visits] sub / staff:", error instanceof Error ? error.message : error);
  }
  return out;
}

/* ---------- typed-column helpers (never read back by the app) ---------- */

// The shared rule first (lib/dateUtils.ts); a day written out in words
// ("October 9, 2026") is still read, as before.
function toDay(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const day = dateOrNull(trimmed);
  if (day) return day;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : toISO(d);
}

function toNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/* ---------- Visit page: read and edit one visit ---------- */

// Same rule as the Sheets version: "3/26/24" and friends become YYYY-MM-DD,
// an already-ISO day is kept, anything unparseable stays as it is.
function normalizeSheetDate(raw: string | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? text : toISO(d);
}

function rowToManagerVisit(r: VisitRow): ManagerVisit {
  return {
    id: r.visit_id.trim(),
    accountId: r.account_id_raw,
    accountName: r.account_name,
    date: normalizeSheetDate(r.visit_date_raw),
    visitType: r.visit_type,
    completedBy: r.completed_by,
    condition: r.condition_raw,
    followUpNeeded: r.follow_up_needed,
    followUpDate: normalizeSheetDate(r.follow_up_date_raw),
    notes: r.notes,
    createdAt: r.created_at_raw,
    updatedAt: r.updated_at_raw,
  };
}

// The Sheets version only looks at rows that have an Account ID (column B,
// which the sheet fills whenever the row has an account name). An auto visit
// waiting for review still opens on its own page.
async function findVisitRow(targetId: string): Promise<VisitRow | null> {
  const rows = (await allVisitRows(true)).filter((r) => r.account_id_raw.trim());
  return rows.find((r) => r.visit_id.trim() === targetId) ?? null;
}

export async function getManagerVisitById(id: string): Promise<ManagerVisit | null> {
  const targetId = id.trim();
  if (!targetId) return null;
  const row = await findVisitRow(targetId);
  return row ? rowToManagerVisit(row) : null;
}

const VISIT_UPDATE_COLUMNS: Record<keyof ManagerVisitUpdateInput, { column: keyof VisitRow; typed?: { column: string; value: (text: string) => unknown } }> = {
  date: { column: "visit_date_raw", typed: { column: "visit_date", value: toDay } },
  visitType: { column: "visit_type" },
  completedBy: { column: "completed_by" },
  condition: { column: "condition_raw", typed: { column: "condition_score", value: toNumber } },
  followUpNeeded: { column: "follow_up_needed" },
  followUpDate: { column: "follow_up_date_raw", typed: { column: "follow_up_date", value: toDay } },
  notes: { column: "notes" },
};

export async function updateManagerVisit(id: string, fields: ManagerVisitUpdateInput): Promise<ManagerVisit> {
  const targetId = id.trim();
  if (!targetId) throw new Error(`Visit "${id}" not found.`);

  const row = await findVisitRow(targetId);
  if (!row) throw new Error(`Visit "${id}" not found.`);

  const merged: VisitRow = { ...row };
  const sets: string[] = [];
  const params: unknown[] = [row.sheet_row];
  const set = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  for (const [key, value] of Object.entries(fields) as [keyof ManagerVisitUpdateInput, string | undefined][]) {
    if (value === undefined) continue;
    const target = VISIT_UPDATE_COLUMNS[key];
    set(target.column, value);
    if (target.typed) set(target.typed.column, target.typed.value(value));
    (merged[target.column] as string) = value;
  }
  const updatedAt = new Date().toISOString();
  set("updated_at_raw", updatedAt);
  set("visit_updated_at", updatedAt);
  merged.updated_at_raw = updatedAt;

  const sql = getSql();
  await sql.query(`UPDATE visits SET ${sets.join(", ")}, updated_at = now() WHERE sheet_row = $1`, params);
  return rowToManagerVisit(merged);
}

/* ---------- Visit edit log ---------- */

// Most recent first, for one visit.
export async function fetchVisitEditLog(visitId: string): Promise<VisitEditLogEntry[]> {
  const targetId = visitId.trim();
  const sql = getSql();
  const rows = (await sql.query(
    `SELECT id, visit_id, edited_by, edited_at_raw, change_summary FROM visit_edit_log ORDER BY sheet_row`
  )) as { id: string; visit_id: string; edited_by: string; edited_at_raw: string; change_summary: string }[];
  return rows
    .map((r) => ({ id: r.id, visitId: r.visit_id, editedBy: r.edited_by, editedAt: r.edited_at_raw, changeSummary: r.change_summary }))
    .filter((e) => e.id && e.visitId === targetId)
    .sort((a, b) => b.editedAt.localeCompare(a.editedAt));
}

export async function appendVisitEditLog(data: VisitEditLogInput): Promise<string> {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const rand = Math.random().toString(36).slice(2, 6);
  const id = `EDIT-${stamp.slice(-8)}-${rand}`;
  const editedAt = new Date().toISOString();
  const sql = getSql();
  await sql.query(
    `INSERT INTO visit_edit_log (id, legacy_key, visit_id, edited_by, edited_at_raw, edited_at, change_summary, sheet_row)
     VALUES ($1, $1, $2, $3, $4::text, $4::timestamptz, $5, (SELECT COALESCE(MAX(sheet_row), 1) + 1 FROM visit_edit_log))`,
    [id, data.visitId, data.editedBy, editedAt, data.changeSummary]
  );
  return id;
}

/* ---------- Customer portal dashboard ---------- */

// Copies the Sheets version exactly, including the columns it reads: it
// takes column B as the account name, F as the visit date, G as the time
// window and H as the status. In this tab those columns are the formula
// Account ID, Completed By, Condition Score and Follow-Up Needed, so in
// practice it finds nothing (no customer's name equals an "ACC-…" value).
// Kept identical on purpose; see the Area 7 report.
export async function getVisitsByAccountName(accountName: string): Promise<CustomerVisit[]> {
  const accountLower = accountName.trim().toLowerCase();
  return (await allVisitRows())
    .map((r) => ({ accountName: r.account_id_raw, visitDate: r.completed_by, timeWindow: r.condition_raw, status: r.follow_up_needed }))
    .filter((v) => v.accountName.trim().toLowerCase() === accountLower && v.visitDate)
    .map(({ visitDate, timeWindow, status }) => ({ visitDate, timeWindow, status }));
}

/* ---------- Apps Script getVisits, rebuilt ---------- */

// What Apps Script answers for a date cell: a real date becomes YYYY-MM-DD,
// text that already starts with an ISO day (including the full ISO
// timestamps the Visit page writes into Updated At) is passed through as it
// is, anything unparseable stays as text.
function scriptDate(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return raw;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? raw : toISO(d);
}

// A cell holding 0 comes back as "" (Apps Script's `value || ""`).
const scriptText = (raw: string): string => (raw.trim() === "0" ? "" : raw);

/** A sub for the Visits filter: the Sub Center's list (subcontractors table). */
export type VisitFilterSub = { id: string; name: string; active: boolean };
/** An account, its current sub (by ID) and manager: the Visits Subcontractor filter and "Not visited". */
export type VisitFilterAccount = { id: string; name: string; subId: string; subName: string; manager: string; /** Active (lib/pg/no-schedule.ts ACTIVE): the only ones "Not visited" lists. */ active: boolean };

/**
 * Visits -> Filter and sort. Visits do not store a sub, so the Subcontractor
 * filter goes by the account's sub now: accounts.subcontractor_id, else the
 * one sub whose company name is exactly the account's Subcontractor text (the
 * same rule as the complaint notice, lib/complaintSubNotice.ts). Subs come
 * A to Z, active first. Accounts: every live account, each with its "active" (lib/pg/no-schedule.ts ACTIVE).
 */
export async function visitFilterLists(): Promise<{ subs: VisitFilterSub[]; accounts: VisitFilterAccount[] }> {
  const sql = getSql();
  const [subs, accounts] = await Promise.all([
    sql.query(
      `SELECT id, btrim(company_name) AS company, btrim(contact_name) AS contact, lower(btrim(status)) AS status
       FROM subcontractors WHERE id IS NOT NULL AND (btrim(company_name) <> '' OR btrim(contact_name) <> '')`
    ) as unknown as Promise<{ id: string; company: string; contact: string; status: string }[]>,
    sql.query(
      `SELECT a.id, btrim(a.account_name) AS name, btrim(a.manager_raw) AS manager, s.id AS sub_id, (${ACTIVE_ACCOUNT}) AS active,
              COALESCE(NULLIF(btrim(s.company_name), ''), btrim(s.contact_name), btrim(a.subcontractor_raw)) AS sub_name
       FROM accounts a
       LEFT JOIN LATERAL (
         SELECT x.id, x.company_name, x.contact_name FROM subcontractors x
         WHERE x.id = a.subcontractor_id
            OR (a.subcontractor_id IS NULL AND btrim(a.subcontractor_raw) <> ''
                AND lower(btrim(x.company_name)) = lower(btrim(a.subcontractor_raw))
                AND (SELECT count(*) FROM subcontractors y WHERE lower(btrim(y.company_name)) = lower(btrim(a.subcontractor_raw))) = 1)
         ORDER BY (x.id = a.subcontractor_id) DESC
         LIMIT 1
       ) s ON true
       WHERE a.id IS NOT NULL AND a.is_test = false AND (to_jsonb(a)->>'deleted_at') IS NULL`
    ) as unknown as Promise<{ id: string; name: string; manager: string; sub_id: string | null; sub_name: string | null; active: boolean }[]>,
  ]);
  // Two subs can share a contact name (two "Giovanna"s): the company tells them apart.
  const label = (s: { company: string; contact: string }) => (s.company && s.contact && s.company.toLowerCase() !== s.contact.toLowerCase() ? `${s.company} (${s.contact})` : s.company || s.contact);
  const subList = subs
    .map((s) => ({ id: String(s.id), name: label(s), active: !["inactive", "paused", "terminated", "removed"].includes(s.status) }))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return {
    subs: subList,
    accounts: accounts.map((a) => ({ id: String(a.id), name: a.name, subId: a.sub_id ? String(a.sub_id) : "", subName: a.sub_name ?? "", manager: a.manager, active: a.active === true })),
  };
}

export type AppsScriptVisit = {
  id: string;
  accountId: string;
  accountName: string;
  date: string;
  visitType: string;
  manager: string;
  completedBy: string;
  subcontractor: string;
  /** The sub the account had on the visit date (migration 086). "" = none. */
  subId: string;
  condition: string;
  score: string;
  followUpNeeded: string;
  followUpDate: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

// The list GET /api/visits returns: every row that has any data, in sheet
// order, with the same keys in the same order as the Apps Script answer.
// Checked against the live answer row by row
// (scripts/migrate/check-visits-apps-script.mts).
export async function getVisitsAppsScriptShape(): Promise<AppsScriptVisit[]> {
  const [visitRows, extras] = await Promise.all([allVisitRows(), visitExtras()]);
  return visitRows.map((r) => {
    const extra = extras.get(r.visit_id);
    // Who did it, as the Staff list names them (one person, however it was typed).
    const who = extra?.staffName || scriptText(r.completed_by);
    return {
    id: scriptText(r.visit_id),
    accountId: scriptText(r.account_id_raw),
    accountName: scriptText(r.account_name),
    date: scriptDate(r.visit_date_raw),
    visitType: scriptText(r.visit_type),
    manager: who,
    completedBy: who,
    // The sub the account had on the visit date, by sub ID (migration 086). "" = none.
    subcontractor: extra?.subName ?? "",
    subId: extra?.subId ?? "",
    condition: scriptText(r.condition_raw),
    score: scriptText(r.condition_raw),
    followUpNeeded: scriptText(r.follow_up_needed),
    followUpDate: scriptDate(r.follow_up_date_raw),
    notes: scriptText(r.notes),
    createdAt: scriptDate(r.created_at_raw),
    updatedAt: scriptDate(r.updated_at_raw),
    };
  });
}

/* ---------- Apps Script addVisit, rebuilt ---------- */

function newYorkParts(options: Intl.DateTimeFormatOptions): Record<string, string> {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", ...options })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value])
  );
}

export type AddVisitInput = {
  /** The account picked on the form: the visit links to it (else by its exact name, as before). */
  accountId?: string;
  accountName: string;
  visitDate: string;
  visitType: string;
  completedBy: string;
  condition: string;
  followUpNeeded: string;
  followUpDate: string;
  notes: string;
  /** A Bouncie auto visit (waits for review): a check-in's OK paper stays up until someone confirms it. */
  awaitingReview?: boolean;
};

// Replaces the Apps Script addVisit action. Its source is not in the repo.
// Rebuilt from the request the app sends and from the 201 rows the action
// has written:
//   - Visit ID is "VISIT-" + 14 digits (the moment it was made, New York time)
//   - Account ID is what the sheet's column-B formula would show for the
//     row: "ACC-" + (row number + 100000) in hex, or blank without a name
//   - Created At and Updated At are "M/D/YYYY H:MM:SS", New York time
//   - the sub is the account's sub now, by sub ID (migration 086), not the
//     text the form shows; who did it is matched to Staff by ID
// Nothing is sent to anyone: no sign was found that Apps Script emails or
// texts when a visit is added. If it does, say so (Area 7 report).
export async function addVisit(data: AddVisitInput): Promise<{ id: string }> {
  const p = newYorkParts({ year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const baseId = `VISIT-${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
  const stamp = `${Number(p.month)}/${Number(p.day)}/${p.year} ${Number(p.hour)}:${p.minute}:${p.second}`;
  const now = new Date().toISOString();

  const sql = getSql();
  // Two visits saved in the same second would share an ID; the second one
  // gets a suffix so the Visit page can still tell them apart.
  const rows = (await sql.query(
    `WITH next AS (SELECT COALESCE(MAX(sheet_row), 1) + 1 AS n FROM visits),
          taken AS (SELECT count(*)::int AS c FROM visits WHERE visit_id = $1::text OR visit_id LIKE $1::text || '-%')
     INSERT INTO visits (
       legacy_key, visit_id, account_id_raw, account_name, account_ref,
       visit_date_raw, visit_date, visit_type, completed_by, condition_raw, condition_score,
       follow_up_needed, notes, created_at_raw, visit_created_at, updated_at_raw, visit_updated_at,
       follow_up_date_raw, follow_up_date, sheet_row)
     SELECT
       ids.vid, ids.vid,
       CASE WHEN btrim($2::text) = '' THEN '' ELSE 'ACC-' || upper(to_hex(next.n + 100000)) END,
       $2::text,
       -- The account picked on the form (its ID), else the one account with that exact name.
       COALESCE(
         (SELECT id FROM accounts WHERE id = NULLIF(btrim($15::text), '') AND (to_jsonb(accounts)->>'deleted_at') IS NULL),
         (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM accounts WHERE (to_jsonb(accounts)->>'deleted_at') IS NULL AND btrim($2::text) <> '' AND lower(btrim(account_name)) = lower(btrim($2::text)))
       ),
       $3::text, $4::date, $5::text, $6::text, $7::text, $8::numeric, $9::text, $10::text,
       $11::text, $12::timestamptz, $11::text, $12::timestamptz, $13::text, $14::date, next.n
     FROM next, taken, LATERAL (SELECT CASE WHEN taken.c = 0 THEN $1::text ELSE $1::text || '-' || (taken.c + 1)::text END AS vid) ids
     RETURNING visit_id, account_ref`,
    [
      baseId,
      data.accountName,
      data.visitDate,
      toDay(data.visitDate),
      data.visitType,
      data.completedBy,
      data.condition,
      toNumber(data.condition),
      data.followUpNeeded,
      data.notes,
      stamp,
      now,
      data.followUpDate,
      toDay(data.followUpDate),
      data.accountId ?? "",
    ]
  )) as { visit_id: string; account_ref: string | null }[];
  const visitId = rows[0].visit_id;
  // A check-in's "OK: visit within 5 business days" paper comes down. A failure here never undoes the visit.
  // Not for an auto visit waiting for review: confirmVehicleVisit (lib/pg/visit-review.ts) does it then.
  if (!data.awaitingReview) {
    await takeDownOkPinsAfterVisit(rows[0].account_ref, toDay(data.visitDate)).catch((error) => {
      console.error("[visits] check-in paper not cleared:", error instanceof Error ? error.message : error);
    });
  }
  // Migration 086: the account's sub now (kept even if the account changes subs
  // later) and who did it by Staff ID. A failure here never undoes the visit.
  if (await visitSubColumnsReady()) {
    try {
      await sql.query(
        `WITH staff_keys AS (
           SELECT ${nameKey("name")} AS name_key, min(id) AS id FROM staff WHERE btrim(name) <> '' GROUP BY 1 HAVING count(*) = 1
         )
         UPDATE visits v SET
           sub_id = (SELECT a.subcontractor_id FROM accounts a WHERE a.id = v.account_ref),
           sub_source = CASE WHEN (SELECT a.subcontractor_id FROM accounts a WHERE a.id = v.account_ref) IS NULL THEN '' ELSE 'saved' END,
           completed_by_staff_id = (SELECT k.id FROM staff_keys k WHERE k.name_key = ${nameKey("v.completed_by")})
         WHERE v.visit_id = $1::text`,
        [visitId]
      );
    } catch (error) {
      console.error("[visits] sub / staff not saved:", error instanceof Error ? error.message : error);
    }
  }
  return { id: visitId };
}

/**
 * Each account's last manager visit, as "YYYY-MM-DD" by account ID (the
 * Accounts list's "Last visited" filter, its sort and its Print column).
 * A visit counts by its account link, or, when it has none, by an exact
 * account name that only one account has. Visits dated after today (Eastern) are not counted.
 * Accounts with no visit are not in the map. Auto visits waiting for review do not count (COUNTED_VISIT).
 * `range` (Visits -> "Not visited"): only visits from `from` to `to` count.
 */
export async function lastVisitByAccount(range: { from?: string; to?: string } = {}): Promise<Record<string, string>> {
  const sql = getSql();
  const isoDay = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
  const from = isoDay(range.from);
  const to = isoDay(range.to);
  const inRange = `AND ($1::date IS NULL OR v.visit_date >= $1::date) AND ($2::date IS NULL OR v.visit_date <= $2::date) AND ${COUNTED_VISIT("v")}`;
  const rows = (await sql.query(
    `WITH today AS (SELECT (now() AT TIME ZONE 'America/New_York')::date AS d),
     linked AS (
       SELECT v.account_ref AS id, max(v.visit_date) AS last_visit
       FROM visits v, today
       WHERE v.account_ref IS NOT NULL AND v.visit_date IS NOT NULL AND v.visit_date <= today.d ${inRange}
       GROUP BY v.account_ref
     ),
     -- Names that belong to exactly one account: a visit with no link counts
     -- only then (the same rule as AccountLink), never for two accounts at once.
     unique_names AS (
       SELECT lower(btrim(a.account_name)) AS name_key, min(a.id) AS id
       FROM accounts a
       WHERE a.id IS NOT NULL AND (to_jsonb(a)->>'deleted_at') IS NULL AND btrim(a.account_name) <> ''
       GROUP BY lower(btrim(a.account_name))
       HAVING count(*) = 1
     ),
     named AS (
       SELECT u.id, max(v.visit_date) AS last_visit
       FROM visits v
       CROSS JOIN today
       JOIN unique_names u ON u.name_key = lower(btrim(v.account_name))
       WHERE v.account_ref IS NULL AND btrim(v.account_name) <> '' AND v.visit_date IS NOT NULL AND v.visit_date <= today.d ${inRange}
       GROUP BY u.id
     )
     SELECT id, max(last_visit)::text AS last_visit
     FROM (SELECT id, last_visit FROM linked UNION ALL SELECT id, last_visit FROM named) both_ways
     GROUP BY id`,
    [from, to]
  )) as { id: string; last_visit: string | null }[];
  const byAccount: Record<string, string> = {};
  for (const row of rows) {
    const id = String(row.id ?? "").trim();
    if (id && row.last_visit) byAccount[id] = row.last_visit.slice(0, 10);
  }
  return byAccount;
}
