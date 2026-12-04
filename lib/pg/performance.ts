// The subcontractor performance score on Postgres. The rules live in one
// place (buildSubcontractorPerformanceMap in lib/googleSheets.ts); this file
// only hands it the same four row lists the Sheets version reads, built
// from the tables, with each value in the column position the rules expect.

import { getSql } from "@/lib/db";
import { accountLive, HIDDEN_ACCOUNT_IDS } from "@/lib/pg/account-live";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";
import { buildSubcontractorPerformanceMap, type SubcontractorPerformance } from "@/lib/googleSheets";
import { complaintEventsReady } from "@/lib/pg/complaint-events";

const isoOrBlank = (value: unknown) => (value instanceof Date ? value.toISOString() : value ? String(value) : "");

/** A sheet-like row: the given values at their column positions, "" elsewhere. */
function row(width: number, cells: Record<number, unknown>): string[] {
  const out = Array<string>(width).fill("");
  for (const [index, value] of Object.entries(cells)) out[Number(index)] = String(value ?? "");
  return out;
}

/** A row as the Sheets API returns it: nothing after the last cell that has something in it. */
function cutTrailingBlanks(cells: unknown[]): string[] {
  const out = cells.map((c) => String(c ?? ""));
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

export async function getSubcontractorPerformanceMap(): Promise<Map<string, SubcontractorPerformance>> {
  const sql = getSql();
  const eventsReady = await complaintEventsReady().catch(() => false);
  const [accounts, visits, complaints, subs] = (await Promise.all([
    sql.query(
      `SELECT account_name, subcontractor_raw, status, COALESCE(monthly_sub_pay::text, '') AS monthly_sub_pay
       FROM accounts WHERE NOT is_test AND ${accountLive("accounts")} ORDER BY source_row NULLS LAST, pk`
    ),
    sql.query(
      `SELECT visit_id, account_id_raw, account_name, visit_date_raw, visit_type, completed_by, condition_raw, follow_up_needed,
              follow_up_date_old_raw, notes, created_at_raw, updated_at_raw, follow_up_date_raw
       FROM visits WHERE (account_ref IS NULL OR account_ref NOT IN ${HIDDEN_ACCOUNT_IDS}) AND ${COUNTED_VISIT()} ORDER BY sheet_row`
    ),
    // Fast fix bonus: when the sub was first told (else when it was filed), and
    // when it was first marked fixed with proof (complaint_events, migration 075).
    sql.query(
      `SELECT account_name, complaint_date_raw, priority, complaint_validity, status, resolution_date_raw, updated_at_raw,
              to_jsonb(complaints)->>'sub_at_filing' AS sub_at_filing,
              ${eventsReady ? `COALESCE((SELECT min(e.created_at) FROM complaint_events e WHERE e.complaint_id = complaints.id AND e.kind = 'sub_notified' AND e.status = 'sent'), complaints.created_at)` : "NULL"} AS bonus_start,
              ${eventsReady ? `(SELECT min(e.created_at) FROM complaint_events e WHERE e.complaint_id = complaints.id AND e.kind = 'fixed')` : "NULL"} AS fixed_at
       FROM complaints WHERE account_ref IS NULL OR account_ref NOT IN ${HIDDEN_ACCOUNT_IDS} ORDER BY sheet_row`
    ),
    // exclude_from_score: migration 071 (read this way so it works before that runs: nobody excluded).
    sql.query(
      `SELECT display_id_raw, contact_name, company_name, COALESCE((to_jsonb(subcontractors)->>'exclude_from_score')::boolean, false) AS excluded
       FROM subcontractors ORDER BY source_row NULLS LAST, created_at, id`
    ),
  ])) as Record<string, string>[][];
  const subExcluded = (s: Record<string, unknown>) => s.excluded === true;

  return buildSubcontractorPerformanceMap(
    // Accounts A:Z — B name, I subcontractor, K monthly sub pay, Q status
    accounts.map((a) => row(26, { 1: a.account_name, 8: a.subcontractor_raw, 10: a.monthly_sub_pay, 16: a.status })),
    // Visits A:M, every column, cut after the last filled cell exactly as
    // the Sheets API cuts a row. It matters: the rules read a blank
    // condition as 0 when a later cell of the row is filled, and skip the
    // visit when the row ends before the condition column.
    visits.map((v) =>
      cutTrailingBlanks([
        v.visit_id, v.account_id_raw, v.account_name, v.visit_date_raw, v.visit_type, v.completed_by, v.condition_raw,
        v.follow_up_needed, v.follow_up_date_old_raw, v.notes, v.created_at_raw, v.updated_at_raw, v.follow_up_date_raw,
      ])
    ),
    // Complaints A:P — C account name, D date, F priority, G validity, H status, L resolution date, O updated at.
    // Two more cells the sheet never had: Q = "1" when the complaint has its
    // sub saved (migration 031), R = that sub's name. With Q set, the
    // complaint counts for that sub and not for whoever has the account now.
    complaints.map((c) =>
      row(20, {
        2: c.account_name, 3: c.complaint_date_raw, 5: c.priority, 6: c.complaint_validity, 7: c.status, 11: c.resolution_date_raw, 14: c.updated_at_raw,
        16: c.sub_at_filing === null || c.sub_at_filing === undefined ? "" : "1",
        17: c.sub_at_filing ?? "",
        // Fast fix bonus (lib/complaintWeights.ts), Postgres only.
        18: isoOrBlank(c.bonus_start),
        19: isoOrBlank(c.fixed_at),
      })
    ),
    // Subcontractors A:Z — A id, B contact, C company, and past Z: "1" = Exclude from sub score
    subs.map((s) => row(27, { 0: s.display_id_raw, 1: s.contact_name, 2: s.company_name, 26: subExcluded(s) ? "1" : "" }))
  );
}
