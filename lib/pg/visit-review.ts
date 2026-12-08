// Visits -> "Vehicle stops to review" (migration 104). Server only, staff only.
//
// Bouncie (lib/pg/bouncie.ts) makes an auto visit when a tracked vehicle stays
// at an account. That visit waits for a person (visits.review_status =
// 'pending') and counts nowhere (lib/pg/visit-counted.ts) until:
//
//   "Fill in details"  the Add visit form, filled in from the stop; Save fills
//                      in THAT SAME visit (no new one) and it counts from then
//                      on ('confirmed'): confirmVehicleVisit()
//   "Not a visit"      gas, lunch, passing by: the stops are marked dismissed
//                      (who, when, why); the auto visit is deleted if it has
//                      no notes, else kept as 'dismissed' (counts nowhere):
//                      dismissVehicleStops()
//
// Short stops: a stop counts only when the vehicle stayed the minimum stop time
// (Settings -> Bouncie, default 5 minutes), or, still parked, once that long
// has passed since it arrived. The rule is read on every list, so it applies
// to stops already found, too. Shorter ones are hidden, never deleted.

import { getSql } from "@/lib/db";
import { HIDDEN_ACCOUNT_IDS } from "@/lib/pg/account-live";
import { takeDownOkPinsAfterVisit } from "@/lib/pg/checkin-follow-up";
import { addIgnoredAccounts, bouncieIgnoreReady, feetFromOfficeSql, getOffice } from "@/lib/pg/bouncie-ignore";

let readyCache = false;

/** True once migration 104 is on this database (visits.review_status and bouncie_stops' dismiss columns). */
export async function visitReviewReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public'
        AND ((table_name = 'visits' AND column_name = 'review_status') OR (table_name = 'bouncie_stops' AND column_name = 'dismiss_reason'))
    `) as { n: number }[];
    readyCache = rows[0]?.n === 2;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

/** One visit's review state: '' (a normal visit, or before migration 104), 'pending', 'confirmed' or 'dismissed'. */
export async function visitReviewStatus(visitId: string): Promise<string> {
  if (!(await visitReviewReady())) return "";
  const rows = (await getSql()`SELECT review_status FROM visits WHERE visit_id = ${visitId.trim()} LIMIT 1`) as { review_status: string }[];
  return rows[0]?.review_status ?? "";
}

export type VehicleStop = {
  /** The auto visit this stop made (one card per auto visit: two stops the same day share it). */
  visitId: string;
  accountId: string;
  accountName: string;
  /** YYYY-MM-DD, the visit's day (Eastern). */
  date: string;
  /** ISO time the vehicle arrived (first stop). "" = no stop found for it. */
  arrivedAt: string;
  /** ISO time it left (last stop). "" = still there. */
  departedAt: string;
  /** Minutes on site, every stop added up; while still there, so far. null = not known. */
  minutes: number | null;
  stillThere: boolean;
  /** Who was driving (Settings -> Bouncie), else the name on the visit. */
  driver: string;
  vehicle: string;
  hasNotes: boolean;
};

const iso = (value: string | Date | null | undefined) => (value ? new Date(value).toISOString() : "");

/**
 * Every auto visit waiting for review whose vehicle stayed at least the
 * minimum stop time, newest first. Empty before migration 104.
 */
export async function vehicleStopsToReview(): Promise<{ ready: boolean; minStopMin: number; stops: VehicleStop[] }> {
  if (!(await visitReviewReady())) return { ready: false, minStopMin: 5, stops: [] };
  const sql = getSql();
  const settings = (await sql`SELECT min_stop_min FROM bouncie_settings WHERE id = 1`) as { min_stop_min: number }[];
  const minStopMin = Number(settings[0]?.min_stop_min ?? 5);
  // Ignored places (migration 105): an account on the ignore list, or every stop
  // within the office radius (its trip's end point, else the account's location).
  // Hidden only: the auto visit stays waiting and counts nowhere.
  const ignoreOn = await bouncieIgnoreReady();
  const office = ignoreOn ? await getOffice() : null;
  const officeOn = Boolean(office && office.lat !== null && office.lon !== null);
  const atOffice = officeOn
    ? feetFromOfficeSql("COALESCE(t.end_lat, ac.latitude)", "COALESCE(t.end_lon, ac.longitude)", "$2::float8", "$3::float8") + " <= $4::float8"
    : "";
  const rows = (await sql.query(
    `SELECT v.visit_id, COALESCE(v.account_ref, '') AS account_id, btrim(v.account_name) AS account_name, v.visit_date::text AS day,
            min(st.arrived_at) AS arrived_at,
            CASE WHEN bool_or(st.departed_at IS NULL) THEN NULL ELSE max(st.departed_at) END AS departed_at,
            bool_or(st.id IS NOT NULL AND st.departed_at IS NULL) AS still_there,
            CASE WHEN count(st.id) = 0 THEN NULL
                 ELSE round(sum(extract(epoch FROM COALESCE(st.departed_at, now()) - st.arrived_at)) / 60)::int END AS minutes,
            COALESCE(min(NULLIF(btrim(sf.name), '')), btrim(v.completed_by)) AS driver,
            COALESCE(min(NULLIF(btrim(bv.nickname), '')), min(NULLIF(btrim(bv.make_model), '')), '') AS vehicle,
            btrim(COALESCE(v.notes, '')) <> '' AS has_notes
     FROM visits v
     LEFT JOIN bouncie_stops st ON st.visit_id = v.visit_id AND st.status = 'visit'
     LEFT JOIN staff sf ON sf.id = st.staff_id
     LEFT JOIN bouncie_vehicles bv ON bv.imei = st.imei
     ${officeOn ? "LEFT JOIN bouncie_trips t ON t.transaction_id = st.arrive_trip LEFT JOIN accounts ac ON ac.id = v.account_ref" : ""}
     WHERE v.review_status = 'pending' AND (to_jsonb(v)->>'deleted_at') IS NULL AND (v.account_ref IS NULL OR v.account_ref NOT IN ${HIDDEN_ACCOUNT_IDS})
       ${ignoreOn ? "AND NOT EXISTS (SELECT 1 FROM bouncie_ignored_accounts ia WHERE ia.account_id = v.account_ref)" : ""}
     GROUP BY v.visit_id, v.account_ref, v.account_name, v.visit_date, v.completed_by, v.notes
     -- At least one stop lasted the minimum (still parked: that long since it arrived).
     -- An auto visit with no stop row left is shown, so it can still be reviewed.
     HAVING (count(st.id) = 0
         OR max(extract(epoch FROM COALESCE(st.departed_at, now()) - st.arrived_at)) >= $1::int * 60)
       ${officeOn ? `AND NOT (count(st.id) > 0 AND bool_and(COALESCE(${atOffice}, false)))` : ""}
     ORDER BY v.visit_date DESC NULLS LAST, min(st.arrived_at) DESC NULLS LAST`,
    officeOn ? [minStopMin, office!.lat, office!.lon, office!.radiusFt] : [minStopMin]
  )) as {
    visit_id: string;
    account_id: string;
    account_name: string;
    day: string | null;
    arrived_at: string | Date | null;
    departed_at: string | Date | null;
    still_there: boolean;
    minutes: number | null;
    driver: string | null;
    vehicle: string;
    has_notes: boolean;
  }[];
  return {
    ready: true,
    minStopMin,
    stops: rows.map((row) => ({
      visitId: row.visit_id,
      accountId: row.account_id,
      accountName: row.account_name,
      date: row.day ?? "",
      arrivedAt: iso(row.arrived_at),
      departedAt: iso(row.departed_at),
      minutes: row.minutes === null ? null : Number(row.minutes),
      stillThere: row.still_there === true,
      driver: row.driver ?? "",
      vehicle: row.vehicle ?? "",
      hasNotes: row.has_notes === true,
    })),
  };
}

export type ConfirmVehicleVisitInput = {
  accountId: string;
  accountName: string;
  visitDate: string;
  visitType: string;
  completedBy: string;
  condition: string;
  followUpNeeded: string;
  followUpDate: string;
  notes: string;
};

/** SQL: a name with case, spaces and accents taken out (the same rule as lib/pg/visits.ts). */
const nameKey = (expr: string) => `lower(translate(btrim(${expr}), 'áéíóúÁÉÍÓÚñÑüÜ', 'aeiouAEIOUnNuU'))`;

/**
 * "Fill in details" saved: the Add visit form's answers go into the SAME auto
 * visit (no new visit is made), and from now on it counts. Only an auto visit
 * still waiting for review; a second Save is refused.
 */
export async function confirmVehicleVisit(visitId: string, input: ConfirmVehicleVisitInput, by: string): Promise<{ id: string }> {
  const id = visitId.trim();
  if (!id) throw new Error("Which vehicle stop is this? Go back to Visits and tap Fill in details again.");
  if (!(await visitReviewReady())) throw new Error("Vehicle stop review is not set up yet (migration 104).");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(input.visitDate) ? input.visitDate : null;
  if (!day) throw new Error("Please enter a visit date.");
  if (!input.accountName.trim()) throw new Error("Please pick the account.");
  const followDay = /^\d{4}-\d{2}-\d{2}$/.test(input.followUpDate) ? input.followUpDate : null;
  const condition = input.condition.trim();
  const score = condition && Number.isFinite(Number(condition)) ? Number(condition) : null;
  const now = new Date().toISOString();

  const sql = getSql();
  const rows = (await sql.query(
    `WITH staff_keys AS (
       SELECT ${nameKey("name")} AS name_key, min(id) AS id FROM staff WHERE btrim(name) <> '' GROUP BY 1 HAVING count(*) = 1
     ),
     picked AS (
       SELECT (SELECT id FROM accounts WHERE id = NULLIF(btrim($3::text), '') AND (to_jsonb(accounts)->>'deleted_at') IS NULL) AS account_id
     )
     UPDATE visits v SET
       account_name = $2::text,
       account_ref = COALESCE(picked.account_id, v.account_ref),
       sub_id = CASE WHEN picked.account_id IS NULL OR picked.account_id = v.account_ref THEN v.sub_id
                     ELSE (SELECT a.subcontractor_id FROM accounts a WHERE a.id = picked.account_id) END,
       visit_date_raw = $4::text, visit_date = $4::date,
       visit_type = $5::text,
       completed_by = $6::text,
       completed_by_staff_id = COALESCE((SELECT k.id FROM staff_keys k WHERE k.name_key = ${nameKey("$6::text")}), v.completed_by_staff_id),
       condition_raw = $7::text, condition_score = $8::numeric,
       follow_up_needed = $9::text,
       follow_up_date_raw = $10::text, follow_up_date = $11::date,
       notes = $12::text,
       updated_at_raw = $13::text, visit_updated_at = $13::timestamptz, updated_at = now(),
       review_status = 'confirmed', reviewed_by = $14::text, reviewed_at = now()
     FROM picked
     WHERE v.visit_id = $1::text AND v.review_status = 'pending'
     RETURNING v.account_ref, v.visit_date::text AS day`,
    [id, input.accountName.trim(), input.accountId, day, input.visitType, input.completedBy, condition, score, input.followUpNeeded, input.followUpDate, followDay, input.notes, now, by]
  )) as { account_ref: string | null; day: string | null }[];
  if (rows.length === 0) throw new Error("This vehicle stop was already reviewed by someone else. Refresh Visits to see the list now.");

  // It counts now: a check-in's "OK: visit within 5 business days" paper comes down (as Add visit does).
  await takeDownOkPinsAfterVisit(rows[0].account_ref, rows[0].day).catch((error) => {
    console.error("[visit-review] check-in paper not cleared:", error instanceof Error ? error.message : error);
  });
  return { id };
}

/**
 * "Not a visit": each auto visit (still waiting for review) and its stops.
 * The stops are kept, marked dismissed with who, when and the reason. The
 * auto visit is deleted only when it has no notes; one with notes is kept
 * as 'dismissed' and counts nowhere. Visits typed in by staff are never touched.
 */
export async function dismissVehicleStops(
  visitIds: string[],
  reason: string,
  by: string,
  /** "Never pick up stops at this account again": the accounts go on the ignore list (migration 105). */
  ignoreAccounts = false
): Promise<{ deleted: number; kept: number; skipped: number; ignored: number }> {
  if (!(await visitReviewReady())) throw new Error("Vehicle stop review is not set up yet (migration 104).");
  const ids = [...new Set(visitIds.map((v) => String(v ?? "").trim()).filter(Boolean))].slice(0, 200);
  if (ids.length === 0) throw new Error("Pick at least one vehicle stop.");
  const why = reason.trim().slice(0, 300);
  const sql = getSql();
  const result = { deleted: 0, kept: 0, skipped: 0, ignored: 0 };
  const accounts: string[] = [];
  for (const id of ids) {
    // Only an auto visit still waiting for review.
    const pending = (await sql.query(
      `SELECT btrim(COALESCE(notes, '')) <> '' AS has_notes, account_ref FROM visits WHERE visit_id = $1::text AND review_status = 'pending'`,
      [id]
    )) as {
      has_notes: boolean;
      account_ref: string | null;
    }[];
    if (pending.length === 0) {
      result.skipped += 1;
      continue;
    }
    if (pending[0].account_ref) accounts.push(pending[0].account_ref);
    await sql.query(
      `UPDATE bouncie_stops SET status = 'dismissed', dismissed_by = $2::text, dismissed_at = now(), dismiss_reason = $3::text
       WHERE visit_id = $1::text AND status = 'visit'`,
      [id, by, why]
    );
    if (!pending[0].has_notes) {
      const gone = (await sql.query(
        `DELETE FROM visits WHERE visit_id = $1::text AND review_status = 'pending' AND btrim(COALESCE(notes, '')) = '' RETURNING visit_id`,
        [id]
      )) as unknown[];
      if (gone.length > 0) {
        result.deleted += 1;
        continue;
      }
    }
    // Has notes (or got some just now): kept, counts nowhere.
    const kept = (await sql.query(
      `UPDATE visits SET review_status = 'dismissed', reviewed_by = $2::text, reviewed_at = now(), review_reason = $3::text
       WHERE visit_id = $1::text AND review_status = 'pending' RETURNING visit_id`,
      [id, by, why]
    )) as unknown[];
    if (kept.length > 0) result.kept += 1;
    else result.skipped += 1;
  }
  if (ignoreAccounts && accounts.length > 0) result.ignored = await addIgnoredAccounts(accounts, by);
  return result;
}
