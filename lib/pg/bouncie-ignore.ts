// Bouncie ignored places (migration 105). Server only, staff only.
//
// A stop is ignored when it ends within the office radius (whatever account it
// matched), or when its account is on "Never detect stops at these accounts".
// An ignored stop never shows on Visits (banner, review list, Source filter,
// counts) and never makes a waiting auto visit (lib/pg/bouncie.ts marks a new
// one 'ignored'). Stops and auto visits already there are only hidden by the
// review list (lib/pg/visit-review.ts), never changed or deleted.
//
// The office's map point is found from its address with the app's geocoder
// (lib/geocoding.ts) when the address is saved, or the first time it is needed.

import { getSql } from "@/lib/db";
import { geocodeAddress } from "@/lib/geocoding";

let readyCache = false;

/** True once migration 105 is on this database. */
export async function bouncieIgnoreReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.bouncie_ignored_accounts') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bouncie_settings' AND column_name = 'office_radius_ft') AS ok
    `) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

export type OfficePlace = {
  address: string;
  radiusFt: number;
  /** The address's map point; null = no address, or not found yet. */
  lat: number | null;
  lon: number | null;
};

// A lookup that failed is not tried again for an hour (each check would call the geocoder).
let lastFailedLookup: { address: string; at: number } | null = null;

/** The office, with its map point (looked up from the address when it is missing). null before migration 105. */
export async function getOffice(): Promise<OfficePlace | null> {
  if (!(await bouncieIgnoreReady())) return null;
  const rows = (await getSql()`
    SELECT office_address, office_lat, office_lon, office_radius_ft FROM bouncie_settings WHERE id = 1
  `) as { office_address: string; office_lat: number | null; office_lon: number | null; office_radius_ft: number }[];
  const row = rows[0];
  if (!row) return null;
  const office: OfficePlace = {
    address: row.office_address.trim(),
    radiusFt: Number(row.office_radius_ft ?? 500),
    lat: row.office_lat === null ? null : Number(row.office_lat),
    lon: row.office_lon === null ? null : Number(row.office_lon),
  };
  if (office.address && office.lat === null) {
    const recentFail = lastFailedLookup && lastFailedLookup.address === office.address && Date.now() - lastFailedLookup.at < 3_600_000;
    if (!recentFail) {
      const found = await geocodeAddress(office.address).catch(() => null);
      if (found?.ok) {
        office.lat = found.latitude;
        office.lon = found.longitude;
        await getSql()`
          UPDATE bouncie_settings SET office_lat = ${found.latitude}, office_lon = ${found.longitude}
          WHERE id = 1 AND office_address = ${row.office_address} AND office_lat IS NULL
        `;
      } else {
        lastFailedLookup = { address: office.address, at: Date.now() };
      }
    }
  }
  return office;
}

/** Settings -> Bouncie: the office address and radius. The address is looked up on the map now; one that is not found is refused. "" = no office rule. */
export async function saveOffice(input: { address: string; radiusFt: number }, by: string): Promise<OfficePlace | null> {
  if (!(await bouncieIgnoreReady())) throw new Error("Ignored places are not set up yet (migration 105).");
  const address = input.address.trim().slice(0, 300);
  const radius = Math.round(input.radiusFt);
  if (!Number.isFinite(radius) || radius < 50 || radius > 5000) throw new Error("The office radius must be 50 to 5,000 feet.");
  let lat: number | null = null;
  let lon: number | null = null;
  if (address) {
    const found = await geocodeAddress(address);
    if (!found.ok) {
      throw new Error(
        found.kind === "no_results" ? "That office address was not found on the map. Check it and save again." : "The map lookup did not work just now. Try again in a minute."
      );
    }
    lat = found.latitude;
    lon = found.longitude;
  }
  lastFailedLookup = null;
  await getSql()`
    UPDATE bouncie_settings SET office_address = ${address}, office_lat = ${lat}, office_lon = ${lon}, office_radius_ft = ${radius},
           updated_by = ${by}, updated_at = now()
    WHERE id = 1
  `;
  return getOffice();
}

export type IgnoredAccount = { accountId: string; name: string; addedBy: string; addedAt: string };

/** "Never detect stops at these accounts", A to Z. Empty before migration 105. */
export async function listIgnoredAccounts(): Promise<IgnoredAccount[]> {
  if (!(await bouncieIgnoreReady())) return [];
  const rows = (await getSql()`
    SELECT i.account_id, COALESCE(NULLIF(btrim(a.account_name), ''), i.account_id) AS name, i.added_by, i.added_at
    FROM bouncie_ignored_accounts i LEFT JOIN accounts a ON a.id = i.account_id
    ORDER BY lower(COALESCE(NULLIF(btrim(a.account_name), ''), i.account_id))
  `) as { account_id: string; name: string; added_by: string; added_at: string | Date }[];
  return rows.map((row) => ({ accountId: row.account_id, name: row.name, addedBy: row.added_by, addedAt: new Date(row.added_at).toISOString() }));
}

/** Adds accounts (by ID) to the ignore list; ones not on the Accounts list are skipped. Returns how many were added. */
export async function addIgnoredAccounts(accountIds: string[], by: string): Promise<number> {
  if (!(await bouncieIgnoreReady())) throw new Error("Ignored places are not set up yet (migration 105).");
  const ids = [...new Set(accountIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
  if (ids.length === 0) return 0;
  const rows = (await getSql()`
    INSERT INTO bouncie_ignored_accounts (account_id, added_by)
    SELECT a.id, ${by} FROM accounts a WHERE a.id = ANY(${ids}::text[])
    ON CONFLICT (account_id) DO NOTHING
    RETURNING account_id
  `) as unknown[];
  return rows.length;
}

export async function removeIgnoredAccount(accountId: string): Promise<void> {
  if (!(await bouncieIgnoreReady())) throw new Error("Ignored places are not set up yet (migration 105).");
  await getSql()`DELETE FROM bouncie_ignored_accounts WHERE account_id = ${accountId.trim()}`;
}

/** SQL: feet from (lat, lon) to the office point (flat-earth; fine within a few miles). */
export const feetFromOfficeSql = (lat: string, lon: string, officeLat: string, officeLon: string) =>
  `364000 * sqrt(power(${lat} - ${officeLat}, 2) + power((${lon} - ${officeLon}) * cos(radians(${officeLat})), 2))`;

/**
 * A stop at this account, ending at `point`, is ignored: the account is on the
 * ignore list, or the point is within the office radius. No point: the
 * account's own location stands in. False before migration 105.
 */
export async function isIgnoredStop(accountId: string, point: { lat: number; lon: number } | null): Promise<boolean> {
  if (!(await bouncieIgnoreReady())) return false;
  const listed = (await getSql()`SELECT 1 FROM bouncie_ignored_accounts WHERE account_id = ${accountId}`) as unknown[];
  if (listed.length > 0) return true;
  const office = await getOffice();
  if (!office || office.lat === null || office.lon === null) return false;
  let where = point;
  if (!where) {
    const rows = (await getSql()`SELECT latitude, longitude FROM accounts WHERE id = ${accountId}`) as { latitude: number | null; longitude: number | null }[];
    const lat = Number(rows[0]?.latitude);
    const lon = Number(rows[0]?.longitude);
    if (!rows[0] || rows[0].latitude === null || rows[0].longitude === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    where = { lat, lon };
  }
  const dLat = (where.lat - office.lat) * 364_000;
  const dLon = (where.lon - office.lon) * 364_000 * Math.cos((office.lat * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon) <= office.radiusFt;
}

/** The same for a stop already saved: its trip's end point (else its account's location). */
export async function isIgnoredStopById(stopId: number): Promise<boolean> {
  if (!(await bouncieIgnoreReady())) return false;
  const rows = (await getSql()`
    SELECT s.account_id, t.end_lat, t.end_lon FROM bouncie_stops s LEFT JOIN bouncie_trips t ON t.transaction_id = s.arrive_trip WHERE s.id = ${stopId}
  `) as { account_id: string; end_lat: number | null; end_lon: number | null }[];
  const row = rows[0];
  if (!row) return false;
  const point = row.end_lat !== null && row.end_lon !== null ? { lat: Number(row.end_lat), lon: Number(row.end_lon) } : null;
  return isIgnoredStop(row.account_id, point);
}

/**
 * Settings -> Bouncie "Find on map": looks the saved office address up on the
 * map now (one Google lookup) and saves its point. Also used by the route
 * planner's start (app/api/route-plans), which uses Hackensack's centre until
 * this is done. Throws a plain reason when it can't (no address, no key, not found).
 */
export async function findOfficeOnMap(by: string): Promise<void> {
  if (!(await bouncieIgnoreReady())) throw new Error("Ignored places are not set up yet (migration 105).");
  const rows = (await getSql()`SELECT office_address FROM bouncie_settings WHERE id = 1`) as { office_address: string }[];
  const address = String(rows[0]?.office_address ?? "").trim();
  if (!address) throw new Error("Type the office address first, then Save office.");
  const found = await geocodeAddress(address);
  if (!found.ok) {
    if (found.kind === "no_results") throw new Error("That office address was not found on the map. Check it, save it, and try again.");
    // A missing or refused key needs a fix in Vercel, not another try.
    if (/Missing GOOGLE_GEOCODING_API_KEY/.test(found.reason)) throw new Error("The map lookup is not set up: GOOGLE_GEOCODING_API_KEY is missing in Vercel.");
    if (/REQUEST_DENIED/i.test(found.reason)) throw new Error("Google refused the map lookup (REQUEST_DENIED): check GOOGLE_GEOCODING_API_KEY and that the Geocoding API is on for it.");
    throw new Error("The map lookup did not work just now. Try again in a minute.");
  }
  lastFailedLookup = null;
  await getSql()`
    UPDATE bouncie_settings SET office_lat = ${found.latitude}, office_lon = ${found.longitude}, updated_by = ${by}, updated_at = now()
    WHERE id = 1 AND office_address = ${address}
  `;
}
