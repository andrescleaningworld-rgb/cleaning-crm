// Route planner data ("Plan my route" and "Plan my week", app/routes): active
// accounts with a map point, their manager and their last manager visit
// (lastVisitByAccount, the same dates as the "Last visited" filter). Server
// only. Read only: no lookups on Google while planning.
//
// The map point: the account's own (accounts.latitude_raw / longitude_raw,
// the same points the Map page and "Near Account" use), else the saved
// geocode_cache row for its address. An account with neither is listed as
// "no map point" (planned nowhere, shown by name so it can be fixed).

import { getSql } from "@/lib/db";
import { managerMatches } from "@/lib/managerNames";
import { accountLive } from "@/lib/pg/account-live";
import { lastVisitByAccount } from "@/lib/pg/visits";
import type { RouteStop } from "@/lib/routePlan";

type Row = { id: string; account_name: string; address: string; city: string; zip: string; manager: string; lat: string; lng: string };

/** An active account that can't be planned: it has no map point. */
export type NoPointAccount = { accountId: string; name: string; address: string; lastVisit: string | null };

const toStop = (row: Row, lastVisits: Record<string, string>): RouteStop | null => {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!row.lat || !row.lng || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { accountId: row.id, name: row.account_name || "Unnamed account", address: fullAddress(row), lat, lng, lastVisit: lastVisits[row.id]?.slice(0, 10) || null };
};

const fullAddress = (row: Row) => {
  const town = [row.city, row.zip].filter(Boolean).join(" ");
  return town && !row.address.toLowerCase().includes(row.city.toLowerCase()) ? `${row.address}, ${town}` : row.address;
};

const NUMBER = `'^-?[0-9]+(\\.[0-9]+)?$'`;
/** SQL: the account's own map point, else geocode_cache by its address (as typed, or with its town / NJ / zip). */
const POINT_SQL = `
  CASE WHEN btrim(COALESCE(a.latitude_raw, '')) ~ ${NUMBER} AND btrim(COALESCE(a.longitude_raw, '')) ~ ${NUMBER}
       THEN btrim(a.latitude_raw) ELSE COALESCE(g.latitude::text, '') END AS lat,
  CASE WHEN btrim(COALESCE(a.latitude_raw, '')) ~ ${NUMBER} AND btrim(COALESCE(a.longitude_raw, '')) ~ ${NUMBER}
       THEN btrim(a.longitude_raw) ELSE COALESCE(g.longitude::text, '') END AS lng`;
const CACHE_JOIN = `
  LEFT JOIN LATERAL (
    SELECT c.latitude, c.longitude FROM geocode_cache c
    WHERE btrim(COALESCE(a.address, '')) <> ''
      AND lower(btrim(c.address)) IN (
        lower(btrim(a.address)),
        lower(btrim(a.address) || ', ' || btrim(COALESCE(a.city, ''))),
        lower(btrim(a.address) || ', ' || btrim(COALESCE(a.city, '')) || ', NJ'),
        lower(btrim(a.address) || ', ' || btrim(COALESCE(a.city, '')) || ', NJ ' || btrim(COALESCE(a.zip, ''))))
      AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL
    LIMIT 1
  ) g ON true`;
const COLUMNS = `a.id, btrim(COALESCE(a.account_name, '')) AS account_name, btrim(COALESCE(a.address, '')) AS address,
  btrim(COALESCE(a.city, '')) AS city, btrim(COALESCE(a.zip, '')) AS zip, btrim(COALESCE(a.manager_raw, '')) AS manager, ${POINT_SQL}`;

/** Every active account (one, with `accountId`), with its map point or "" when it has none. */
async function activeRows(accountId?: string): Promise<Row[]> {
  return (await getSql().query(
    `SELECT ${COLUMNS}
     FROM accounts a ${CACHE_JOIN}
     WHERE a.id IS NOT NULL AND NOT a.is_test AND ${accountLive("a")} AND a.status_key = 'active'
       AND ($1::text IS NULL OR a.id = $1)`,
    [accountId ?? null]
  )) as Row[];
}

/** Whole days from a YYYY-MM-DD date to today (both plain dates). */
const daysBetween = (from: string, today: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Active accounts due for a visit: last visit `days` or more days ago, or
 * never visited. `manager` "" = every manager. `today` is Eastern YYYY-MM-DD.
 * Accounts with no map point come back in `noPoint`, by name, not planned.
 */
export async function dueAccounts(input: { manager: string; days: number; today: string }): Promise<{ due: RouteStop[]; noPoint: NoPointAccount[] }> {
  const [rows, lastVisits] = await Promise.all([activeRows(), lastVisitByAccount()]);
  const isDue = (id: string) => {
    const last = lastVisits[id];
    return !last || daysBetween(last.slice(0, 10), input.today) >= input.days;
  };
  const mine = (manager: string) => !input.manager || managerMatches(manager, input.manager);
  const due: RouteStop[] = [];
  const noPoint: NoPointAccount[] = [];
  for (const row of rows) {
    if (!mine(row.manager) || !isDue(row.id)) continue;
    const stop = toStop(row, lastVisits);
    if (stop) due.push(stop);
    else noPoint.push({ accountId: row.id, name: row.account_name || "Unnamed account", address: fullAddress(row), lastVisit: lastVisits[row.id]?.slice(0, 10) || null });
  }
  noPoint.sort((a, b) => (a.lastVisit ?? "").localeCompare(b.lastVisit ?? "") || a.name.localeCompare(b.name));
  return { due, noPoint };
}

/** One active account as a stop (for "+ Add stop", or a picked starting point), or null when it is not active or has no map point. */
export async function stopForAccount(accountId: string): Promise<RouteStop | null> {
  const [rows, lastVisits] = await Promise.all([activeRows(accountId), lastVisitByAccount()]);
  return rows[0] ? toStop(rows[0], lastVisits) : null;
}

/**
 * A stop in a saved week plan, read fresh. `problem` says why it can't be
 * driven to any more ("" = fine): then lat/lng are null and it gets no map link.
 */
export type PlanStop = Omit<RouteStop, "lat" | "lng"> & { lat: number | null; lng: number | null; problem: string };

/** The saved plan's accounts by ID, whatever their status now (deleted ones come back as "not found"). */
export async function planStops(accountIds: string[]): Promise<Record<string, PlanStop>> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  if (!ids.length) return {};
  const [rows, lastVisits] = await Promise.all([
    getSql().query(
      `SELECT ${COLUMNS}, a.status_key
       FROM accounts a ${CACHE_JOIN}
       WHERE a.id = ANY($1::text[]) AND ${accountLive("a")}`,
      [ids]
    ) as unknown as Promise<(Row & { status_key: string })[]>,
    lastVisitByAccount(),
  ]);
  const found: Record<string, PlanStop> = {};
  for (const row of rows) {
    const stop = toStop(row, lastVisits);
    const lastVisit = lastVisits[row.id]?.slice(0, 10) || null;
    const active = row.status_key === "active";
    found[row.id] =
      stop && active
        ? { ...stop, problem: "" }
        : {
            accountId: row.id,
            name: row.account_name || "Unnamed account",
            address: fullAddress(row),
            lastVisit,
            lat: null,
            lng: null,
            problem: active ? "No map point any more." : `Not active any more (${row.status_key || "no status"}).`,
          };
  }
  for (const id of ids) {
    if (!found[id]) found[id] = { accountId: id, name: "Account not found", address: "", lastVisit: null, lat: null, lng: null, problem: "Not found (deleted?)." };
  }
  return found;
}
