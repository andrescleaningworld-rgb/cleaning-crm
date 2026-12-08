// Delete visit (soft delete, migration 116). Server only.
//
// "Delete visit" on the visit page sets visits.deleted_at / deleted_by /
// delete_reason. The row is kept; COUNTED_VISIT (lib/pg/visit-counted.ts)
// hides it everywhere: lists, Last visited, reports, At risk, scores and the
// customer portal. The owner can restore it (the columns are cleared).
//
// Who may delete: the owner, any visit; a manager, only their own visits
// (Completed by is them: their Staff ID, or their name when no ID was saved).
//
// Also here: the same-day check behind "Greg already logged a visit here today
// at 3:42 PM. Save anyway?" on Add visit.

import { getSql } from "@/lib/db";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";

export const DELETE_REASONS = ["Duplicate", "Wrong account", "Entered by mistake", "Other"] as const;
export type DeleteReason = (typeof DELETE_REASONS)[number];

export type VisitActor = { role: "manager" | "owner"; name: string; staffId?: string; accountId?: string };

/** SQL: a name with case, spaces and accents taken out (the same rule as lib/pg/visits.ts). */
const nameKey = (expr: string) => `lower(translate(btrim(${expr}), 'áéíóúÁÉÍÓÚñÑüÜ', 'aeiouAEIOUnNuU'))`;
const keyOf = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

let readyCache = false;
/** Migration 116 is on this database. */
export async function visitDeleteReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'visits' AND column_name IN ('deleted_at', 'deleted_by', 'deleted_by_staff_id', 'delete_reason')
    `) as { n: number }[];
    readyCache = rows[0]?.n === 4;
  } catch {
    return false;
  }
  return readyCache;
}

const NOT_READY = "Delete visit is not set up yet (migration 116 has not run).";

type VisitOwnerRow = {
  visit_id: string;
  account_ref: string | null;
  account_name: string;
  visit_date: string | null;
  completed_by: string;
  completed_by_staff_id: string | null;
  review_status: string;
  deleted_at: string | Date | null;
  deleted_by: string;
  delete_reason: string;
};

async function visitRow(visitId: string): Promise<VisitOwnerRow | null> {
  const rows = (await getSql().query(
    `SELECT visit_id, account_ref, account_name, visit_date::text AS visit_date, completed_by,
            to_jsonb(visits)->>'completed_by_staff_id' AS completed_by_staff_id,
            COALESCE(to_jsonb(visits)->>'review_status', '') AS review_status,
            (to_jsonb(visits)->>'deleted_at')::timestamptz AS deleted_at,
            COALESCE(to_jsonb(visits)->>'deleted_by', '') AS deleted_by,
            COALESCE(to_jsonb(visits)->>'delete_reason', '') AS delete_reason
     FROM visits WHERE btrim(visit_id) = $1::text LIMIT 1`,
    [visitId.trim()]
  )) as VisitOwnerRow[];
  return rows[0] ?? null;
}

/** The visit is this manager's own: Completed by is their Staff ID, or (no ID saved) their name. */
function isOwnVisit(row: VisitOwnerRow, actor: VisitActor): boolean {
  if (row.completed_by_staff_id && actor.staffId) return row.completed_by_staff_id === actor.staffId;
  const mine = keyOf(actor.name);
  return mine !== "" && keyOf(row.completed_by) === mine;
}

export type VisitDeletion = {
  deleted: boolean;
  deletedAt: string;
  deletedBy: string;
  reason: string;
  /** For the page's buttons. */
  canDelete: boolean;
  canRestore: boolean;
  /** Migration 116 is in. */
  ready: boolean;
};

/** The visit page: is it deleted, and may this person delete / restore it. */
export async function visitDeletion(visitId: string, actor: VisitActor | null): Promise<VisitDeletion> {
  const ready = await visitDeleteReady();
  const row = await visitRow(visitId);
  const deleted = Boolean(row?.deleted_at);
  const waiting = row?.review_status === "pending" || row?.review_status === "dismissed";
  return {
    deleted,
    deletedAt: row?.deleted_at ? new Date(row.deleted_at).toISOString() : "",
    deletedBy: row?.deleted_by ?? "",
    reason: row?.delete_reason ?? "",
    // A vehicle stop waiting for review has "Not a visit" instead.
    canDelete: ready && Boolean(row) && !deleted && !waiting && Boolean(actor) && (actor!.role === "owner" || isOwnVisit(row!, actor!)),
    canRestore: ready && deleted && actor?.role === "owner",
    ready,
  };
}

export type DeletedVisitResult = { visitId: string; accountId: string; accountName: string; date: string; completedBy: string; summary: string };

/** "Duplicate — typed twice" from the reason and the note. */
export function reasonText(reason: string, note: string): string {
  const why = DELETE_REASONS.includes(reason as DeleteReason) ? reason : "";
  if (!why) throw new Error("Pick why: Duplicate, Wrong account, Entered by mistake or Other.");
  const extra = note.trim().slice(0, 500);
  if (why === "Other" && !extra) throw new Error("Add a note saying why.");
  return extra ? `${why} — ${extra}` : why;
}

/** Delete visit: hidden everywhere, kept in the database. */
export async function deleteVisit(visitId: string, reason: string, note: string, actor: VisitActor): Promise<DeletedVisitResult> {
  if (!(await visitDeleteReady())) throw new Error(NOT_READY);
  const why = reasonText(reason, note);
  const row = await visitRow(visitId);
  if (!row) throw new Error("Visit not found.");
  if (row.deleted_at) throw new Error("This visit was already deleted.");
  if (row.review_status === "pending") throw new Error("This vehicle stop is waiting for review. Use Not a visit instead.");
  if (actor.role !== "owner" && !isOwnVisit(row, actor)) throw new Error("Managers can delete only their own visits. Ask the owner to delete this one.");
  const updated = (await getSql().query(
    `UPDATE visits SET deleted_at = now(), deleted_by = $2::text, deleted_by_staff_id = NULLIF($3::text, ''), delete_reason = $4::text
     WHERE btrim(visit_id) = $1::text AND deleted_at IS NULL RETURNING visit_id`,
    [row.visit_id.trim(), actor.name.trim() || "Staff", actor.staffId ?? "", why]
  )) as unknown[];
  if (updated.length === 0) throw new Error("This visit was already deleted.");
  return {
    visitId: row.visit_id.trim(),
    accountId: row.account_ref ?? "",
    accountName: row.account_name,
    date: row.visit_date ?? "",
    completedBy: row.completed_by,
    summary: `Deleted — ${why}`,
  };
}

/** Restore: owner only. The visit counts again. */
export async function restoreVisit(visitId: string, actor: VisitActor): Promise<DeletedVisitResult> {
  if (!(await visitDeleteReady())) throw new Error(NOT_READY);
  if (actor.role !== "owner") throw new Error("Only the owner can restore a deleted visit.");
  const row = await visitRow(visitId);
  if (!row) throw new Error("Visit not found.");
  if (!row.deleted_at) throw new Error("This visit is not deleted.");
  await getSql().query(
    `UPDATE visits SET deleted_at = NULL, deleted_by = '', deleted_by_staff_id = NULL, delete_reason = '' WHERE btrim(visit_id) = $1::text`,
    [row.visit_id.trim()]
  );
  return {
    visitId: row.visit_id.trim(),
    accountId: row.account_ref ?? "",
    accountName: row.account_name,
    date: row.visit_date ?? "",
    completedBy: row.completed_by,
    summary: `Restored (was deleted by ${row.deleted_by || "someone"}: ${row.delete_reason || "no reason"})`,
  };
}

export type DeletedVisit = { id: string; accountId: string; accountName: string; date: string; completedBy: string; deletedAt: string; deletedBy: string; reason: string };

/** Visits -> Deleted visits (owner): newest deleted first. Empty before migration 116. */
export async function listDeletedVisits(): Promise<DeletedVisit[]> {
  if (!(await visitDeleteReady())) return [];
  const rows = (await getSql().query(
    `SELECT btrim(visit_id) AS id, COALESCE(account_ref, btrim(account_id_raw), '') AS account_id, account_name, visit_date::text AS visit_date,
            completed_by, deleted_at, deleted_by, delete_reason
     FROM visits WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 500`
  )) as { id: string; account_id: string; account_name: string; visit_date: string | null; completed_by: string; deleted_at: string | Date; deleted_by: string; delete_reason: string }[];
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    date: r.visit_date ?? "",
    completedBy: r.completed_by,
    deletedAt: new Date(r.deleted_at).toISOString(),
    deletedBy: r.deleted_by,
    reason: r.delete_reason,
  }));
}

export type SameDayVisit = { visitId: string; completedBy: string; savedAt: string };

/**
 * Add visit / Fill in details: a visit that counts, for the same account, the
 * same person and the same day, already saved. `except` = the vehicle stop
 * being filled in. null when there is none.
 */
export async function sameDayVisit(input: { accountId: string; accountName: string; date: string; person: string; except?: string }): Promise<SameDayVisit | null> {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : "";
  const person = input.person.trim();
  if (!day || !person || (!input.accountId.trim() && !input.accountName.trim())) return null;
  const rows = (await getSql().query(
    `SELECT btrim(v.visit_id) AS visit_id, btrim(v.completed_by) AS completed_by,
            COALESCE(to_jsonb(v)->>'visit_created_at', '') AS saved_at
     FROM visits v
     WHERE v.visit_date = $1::date AND ${COUNTED_VISIT("v")}
       AND btrim(v.visit_id) <> $5::text
       AND (
         (NULLIF($2::text, '') IS NOT NULL AND (v.account_ref = $2::text OR lower(btrim(v.account_id_raw)) = lower($2::text)))
         OR (NULLIF($2::text, '') IS NULL AND lower(btrim(v.account_name)) = lower(btrim($3::text)))
       )
       AND ${nameKey("v.completed_by")} = ${nameKey("$4::text")}
     ORDER BY v.sheet_row DESC LIMIT 1`,
    [day, input.accountId.trim(), input.accountName.trim(), person, (input.except ?? "").trim()]
  )) as { visit_id: string; completed_by: string; saved_at: string }[];
  const row = rows[0];
  return row ? { visitId: row.visit_id, completedBy: row.completed_by, savedAt: row.saved_at } : null;
}

/** "Greg already logged a visit here today at 3:42 PM. Save anyway?" */
export function sameDayMessage(found: SameDayVisit, date: string): string {
  const todayEastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const when = date === todayEastern ? "today" : `on ${new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  const saved = found.savedAt ? new Date(found.savedAt) : null;
  const at =
    saved && !Number.isNaN(saved.getTime())
      ? ` at ${saved.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}`
      : "";
  const who = found.completedBy.split(/\s+/)[0] || "Someone";
  return `${who} already logged a visit here ${when}${at}. Save anyway?`;
}
