// "Plan my route" data: active accounts with a map point (accounts.latitude_raw
// / longitude_raw, the same points the Map page and "Near Account" use), their
// manager and their last manager visit (lastVisitByAccount, the same dates as
// the "Last visited" filter). Server only. Read only.

import { getSql } from "@/lib/db";
import { managerMatches } from "@/lib/managerNames";
import { accountLive } from "@/lib/pg/account-live";
import { lastVisitByAccount } from "@/lib/pg/visits";
import type { RouteStop } from "@/lib/routePlan";

type Row = { id: string; account_name: string; address: string; city: string; zip: string; manager: string; lat: string; lng: string };

const toStop = (row: Row, lastVisits: Record<string, string>): RouteStop | null => {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  const town = [row.city, row.zip].filter(Boolean).join(" ");
  const address = town && !row.address.toLowerCase().includes(row.city.toLowerCase()) ? `${row.address}, ${town}` : row.address;
  return { accountId: row.id, name: row.account_name || "Unnamed account", address, lat, lng, lastVisit: lastVisits[row.id]?.slice(0, 10) || null };
};

async function activeRows(accountId?: string): Promise<Row[]> {
  return (await getSql().query(
    `SELECT a.id, btrim(COALESCE(a.account_name, '')) AS account_name, btrim(COALESCE(a.address, '')) AS address,
            btrim(COALESCE(a.city, '')) AS city, btrim(COALESCE(a.zip, '')) AS zip, btrim(COALESCE(a.manager_raw, '')) AS manager,
            btrim(a.latitude_raw) AS lat, btrim(a.longitude_raw) AS lng
     FROM accounts a
     WHERE a.id IS NOT NULL AND NOT a.is_test AND ${accountLive("a")} AND a.status_key = 'active'
       AND btrim(COALESCE(a.latitude_raw, '')) ~ '^-?[0-9]+(\\.[0-9]+)?$' AND btrim(COALESCE(a.longitude_raw, '')) ~ '^-?[0-9]+(\\.[0-9]+)?$'
       AND ($1::text IS NULL OR a.id = $1)`,
    [accountId ?? null]
  )) as Row[];
}

/** Whole days from a YYYY-MM-DD date to today (both plain dates). */
const daysBetween = (from: string, today: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Active accounts due for a visit: last visit `days` or more days ago, or
 * never visited. `manager` "" = every manager. `today` is Eastern YYYY-MM-DD.
 * Accounts with no map point are counted in `noPoint`, not returned.
 */
export async function dueAccounts(input: { manager: string; days: number; today: string }): Promise<{ due: RouteStop[]; noPoint: number }> {
  const [rows, lastVisits, all] = await Promise.all([
    activeRows(),
    lastVisitByAccount(),
    getSql()`
      SELECT btrim(COALESCE(manager_raw, '')) AS manager, id FROM accounts a
      WHERE a.id IS NOT NULL AND NOT a.is_test AND (to_jsonb(a)->>'deleted_at') IS NULL AND a.status_key = 'active'
    ` as unknown as Promise<{ manager: string; id: string }[]>,
  ]);
  const isDue = (id: string) => {
    const last = lastVisits[id];
    return !last || daysBetween(last.slice(0, 10), input.today) >= input.days;
  };
  const mine = (manager: string) => !input.manager || managerMatches(manager, input.manager);
  const due = rows.filter((row) => mine(row.manager) && isDue(row.id)).map((row) => toStop(row, lastVisits)).filter((stop): stop is RouteStop => stop !== null);
  const withPoint = new Set(due.map((stop) => stop.accountId));
  const noPoint = all.filter((row) => mine(row.manager) && isDue(row.id) && !withPoint.has(row.id)).length;
  return { due, noPoint };
}

/** One active account as a stop (for "+ Add stop"), or null when it is not active or has no map point. */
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
      `SELECT a.id, btrim(COALESCE(a.account_name, '')) AS account_name, btrim(COALESCE(a.address, '')) AS address,
              btrim(COALESCE(a.city, '')) AS city, btrim(COALESCE(a.zip, '')) AS zip, btrim(COALESCE(a.manager_raw, '')) AS manager,
              btrim(COALESCE(a.latitude_raw, '')) AS lat, btrim(COALESCE(a.longitude_raw, '')) AS lng, a.status_key
       FROM accounts a
       WHERE a.id = ANY($1::text[]) AND ${accountLive("a")}`,
      [ids]
    ) as unknown as Promise<(Row & { status_key: string })[]>,
    lastVisitByAccount(),
  ]);
  const found: Record<string, PlanStop> = {};
  for (const row of rows) {
    const stop = row.lat && row.lng ? toStop(row, lastVisits) : null;
    const lastVisit = lastVisits[row.id]?.slice(0, 10) || null;
    const active = row.status_key === "active";
    found[row.id] =
      stop && active
        ? { ...stop, problem: "" }
        : {
            accountId: row.id,
            name: row.account_name || "Unnamed account",
            address: stop?.address ?? row.address,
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
