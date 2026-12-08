// Which visits count (migration 104). No imports, so any lib/pg file can use it.
//
// A Bouncie auto visit waiting for review ('pending') or dismissed with "Not
// a visit" ('dismissed') counts nowhere: no visit list, count, report, Last
// visited date, score or customer portal. It shows only in Visits -> "Vehicle
// stops to review" (lib/pg/visit-review.ts) until someone confirms it.
//
// A visit deleted with "Delete visit" (migration 116, deleted_at set) also
// counts nowhere. The row is kept; the owner can restore it (lib/pg/visit-delete.ts).

/** SQL: the visit was not deleted with "Delete visit" (migration 116; before it, no visit is). */
export const NOT_DELETED_VISIT = (alias = "visits") => `(to_jsonb(${alias})->>'deleted_at') IS NULL`;

/**
 * SQL: the visit counts. Read through to_jsonb so it also works before
 * migrations 104 and 116 (then every visit counts, as before). `alias` is the
 * visits table's name or alias in the query. In brackets, so it is safe next to OR.
 */
export const COUNTED_VISIT = (alias = "visits") =>
  `(COALESCE(to_jsonb(${alias})->>'review_status', '') NOT IN ('pending', 'dismissed') AND ${NOT_DELETED_VISIT(alias)})`;
