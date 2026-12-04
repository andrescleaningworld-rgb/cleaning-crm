// Which visits count (migration 104). No imports, so any lib/pg file can use it.
//
// A Bouncie auto visit waiting for review ('pending') or dismissed with "Not
// a visit" ('dismissed') counts nowhere: no visit list, count, report, Last
// visited date, score or customer portal. It shows only in Visits -> "Vehicle
// stops to review" (lib/pg/visit-review.ts) until someone confirms it.

/**
 * SQL: the visit counts. Read through to_jsonb so it also works before
 * migration 104 (then every visit counts, as before). `alias` is the visits
 * table's name or alias in the query.
 */
export const COUNTED_VISIT = (alias = "visits") => `COALESCE(to_jsonb(${alias})->>'review_status', '') NOT IN ('pending', 'dismissed')`;
