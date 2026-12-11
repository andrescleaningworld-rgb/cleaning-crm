// Site photos for the team (migration 118): the setup wizard's site survey
// photos (photo_index, kind 'Site survey') for the sub currently assigned to
// the account. Every read checks the account's sub at that moment, so when an
// account moves to another sub, the old sub loses the photos right away.
// Photos marked "Hide from team" (or, not chosen yet, labeled alarm, keys or
// code) never go to the sub. The sub never gets a file address: the photo is
// sent through /api/subcontractor-portal/site-photos/[id] after the login check.

import { getSql } from "@/lib/db";
import { isHiddenFromTeam } from "@/lib/sitePhotos";

let ready = false;
/** Migration 118 is in. */
export async function teamPhotosReady(): Promise<boolean> {
  if (ready) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'photo_index' AND column_name = 'hidden_from_team') AS ok
    `) as { ok: boolean }[];
    ready = rows[0]?.ok === true;
  } catch {
    ready = false;
  }
  return ready;
}

/** The one sub record with this login email (none when two records share it), the same rule as the portal's documents. */
const SUB_BY_EMAIL = `(SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM subcontractors WHERE btrim($1) <> '' AND lower(btrim(email)) = lower(btrim($1)))`;
/** The account is this sub's right now, and still being cleaned. */
const ACCOUNT_IS_THEIRS = `a.is_test = false AND (to_jsonb(a) ->> 'deleted_at') IS NULL AND a.status_key NOT IN ('cancelled', 'inactive') AND a.subcontractor_id = ${SUB_BY_EMAIL}`;

/** $1 = the sub's login email, $2 = the account id. Exported for the rolled-back test. */
export const LIST_FOR_SUB_SQL = `SELECT p.id, p.url, p.thumb_url, p.caption, p.hidden_from_team
     FROM photo_index p JOIN accounts a ON a.id = p.account_id
     WHERE p.kind = 'Site survey' AND p.account_id = $2 AND ${ACCOUNT_IS_THEIRS}
     ORDER BY p.taken_at ASC, p.id ASC`;
/** $1 = the sub's login email, $2 = the photo id. */
export const ONE_FOR_SUB_SQL = `SELECT p.id, p.url, p.thumb_url, p.caption, p.hidden_from_team
     FROM photo_index p JOIN accounts a ON a.id = p.account_id
     WHERE p.id = $2 AND p.kind = 'Site survey' AND ${ACCOUNT_IS_THEIRS}
     LIMIT 1`;

export type Row = { id: number | string; url: string; thumb_url: string; caption: string; hidden_from_team: boolean | null };

export type TeamPhoto = { id: number; label: string };

/** The site photos this sub may see for one account ([] when it isn't theirs). */
export async function listSitePhotosForSub(email: string, accountId: string): Promise<TeamPhoto[]> {
  if (!email.trim() || !accountId.trim() || !(await teamPhotosReady())) return [];
  const rows = (await getSql().query(LIST_FOR_SUB_SQL, [email, accountId.trim()])) as Row[];
  return rows.filter((row) => !isHiddenFromTeam(row.hidden_from_team, row.caption)).map((row) => ({ id: Number(row.id), label: String(row.caption ?? "").trim() }));
}

/** One photo's file address, only when this sub may see it right now. */
export async function sitePhotoFileForSub(email: string, photoId: number, thumb: boolean): Promise<string | null> {
  if (!email.trim() || !Number.isSafeInteger(photoId) || !(await teamPhotosReady())) return null;
  const rows = (await getSql().query(ONE_FOR_SUB_SQL, [email, photoId])) as Row[];
  const row = rows[0];
  if (!row || isHiddenFromTeam(row.hidden_from_team, row.caption)) return null;
  return (thumb && String(row.thumb_url ?? "").trim()) || row.url;
}

/** "Hide from team" on one site survey photo of this account (office). */
export async function setHiddenFromTeam(accountId: string, photoId: number, hidden: boolean): Promise<void> {
  if (!(await teamPhotosReady())) throw new Error("Hide from team works once the database update (migration 118) is in.");
  const rows = (await getSql()`
    UPDATE photo_index SET hidden_from_team = ${hidden}
    WHERE id = ${photoId} AND account_id = ${accountId} AND kind = 'Site survey'
    RETURNING id
  `) as unknown[];
  if (rows.length === 0) throw new Error("That photo is gone.");
}
