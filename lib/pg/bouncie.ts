// Bouncie in the database (migration 101). Server only. Staff only: nothing
// here is ever sent to a sub or a customer.
//
//   bouncie_connection   the one Bouncie login, tokens encrypted (lib/bouncie.ts)
//   bouncie_settings     radius (feet) and minimum stop (minutes)
//   bouncie_vehicles     who drives each vehicle, and Track visits on/off
//   bouncie_trips        one row per trip: the same trip is never handled twice
//   bouncie_stops        a stop at an account: arrival, departure, its visit
//
// How a visit is made:
//   1. A tracked vehicle's trip ends (webhook tripEnd, or the 15-minute check
//      reading Bouncie's trip list). Where it ended is the last point of the
//      trip's GPS (Bouncie's tripEnd has no location). Only that point is kept.
//      Where it parked = the FIRST point of the vehicle's NEXT trip when
//      there is one (Bouncie can still be sending the last stretch of the trip
//      that just ended, so its own last point can be short of the real stop);
//      the trip's own last point only while there is no next trip yet. A trip
//      that found no account is looked at once more an hour after it ended.
//   2. The nearest ACTIVE account within the radius gets a stop ("waiting").
//   3. The stop becomes a visit once it has lasted the minimum: when the next
//      trip starts (that start is the departure), or when the check sees the
//      vehicle still parked there after the minimum. Shorter stops ("short")
//      never make a visit.
//   4. The visit: one already there for that account, that person and that
//      day (Eastern) is joined; otherwise a new one is made (visit type
//      "Auto (Bouncie)", visits.source = 'bouncie'). Arrival, departure and
//      time on site come from its stops.
//   5. A visit made here waits for a person (migration 104, review_status
//      'pending'): it counts nowhere until someone confirms it on Visits ->
//      "Vehicle stops to review" (lib/pg/visit-review.ts).
//   6. A stop at the office or at an account on the ignore list (migration
//      105, lib/pg/bouncie-ignore.ts) is kept as 'ignored': never a visit.

import { getSql } from "@/lib/db";
import { addVisit } from "@/lib/pg/visits";
import { visitReviewReady } from "@/lib/pg/visit-review";
import { isIgnoredStop, isIgnoredStopById } from "@/lib/pg/bouncie-ignore";
import { pushBouncieDriversToEquipment, syncEquipmentFromBouncie, type BouncieCar, type EquipmentSyncResult } from "@/lib/pg/bouncie-equipment";
import {
  BouncieApiError,
  BouncieAuthError,
  bouncieGet,
  decryptSecret,
  encryptSecret,
  exchangeCode,
  feetBetween,
  refreshTokens,
  revokeToken,
  text,
  tripEndPoint,
  tripStartPoint,
  when,
  type BouncieTokens,
  type BouncieTrip,
  type BouncieVehicle,
  type Point,
} from "@/lib/bouncie";

export const AUTO_VISIT_TYPE = "Auto (Bouncie)";
const TZ = "America/New_York";

let readyCache = false;

/** True once migration 101 is on this database. */
export async function bouncieReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.bouncie_stops') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'visits' AND column_name = 'source') AS ok
    `) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

const iso = (value: string | Date | null | undefined) => (value ? new Date(value).toISOString() : "");
const errorText = (error: unknown) => (error instanceof Error ? error.message : "failed");

/* ---------- the connection ---------- */

type ConnectionRow = {
  access_token_enc: string;
  refresh_token_enc: string;
  auth_code_enc: string;
  expires_at: string | Date;
  bouncie_user_name: string;
  connected_by: string;
  connected_at: string | Date;
  last_checked_at: string | Date | null;
  last_check_error: string;
  last_webhook_at: string | Date | null;
  /** Migration 111; missing before it. */
  last_auto_run_at?: string | Date | null;
  last_auto_result?: string;
  /** Migration 115; missing before it. */
  last_webhook_refused_at?: string | Date | null;
  last_webhook_refused_reason?: string;
};

async function connectionRow(): Promise<ConnectionRow | null> {
  const rows = (await getSql()`SELECT * FROM bouncie_connection WHERE id = 1`) as ConnectionRow[];
  return rows[0] ?? null;
}

export type BouncieStatus = {
  connected: boolean;
  connectedAt: string;
  connectedBy: string;
  bouncieUser: string;
  lastCheckedAt: string;
  lastError: string;
  lastWebhookAt: string;
  /** The automatic 15-minute check's last call ('' before migration 111 or before its first call). */
  lastAutoRunAt: string;
  lastAutoResult: string;
  /** false when that call was an error or turned away. */
  lastAutoOk: boolean;
  /** The last webhook request refused for its key (migration 115; '' = none). */
  lastWebhookRefusedAt: string;
  lastWebhookRefusedReason: string;
};

const CHECK_RUNNING = "Checking now…";
/** A check holds the lock this long at most: the route's maxDuration (300 s). */
const LOCK_MINUTES = 5;
/** A check stops itself here, well inside the lock and Vercel's limit. */
const CHECK_TIME_LIMIT_MS = 4 * 60_000;
const CUT_OFF = "The check was cut off at the time limit.";

export async function bouncieStatus(): Promise<BouncieStatus> {
  const row = await connectionRow();
  const running = row?.last_check_error === CHECK_RUNNING;
  // Still "Checking now…" after the lock time: that run was cut off and never finished.
  const cutOff = running && (!row?.last_checked_at || Date.now() - new Date(row.last_checked_at).getTime() > LOCK_MINUTES * 60_000);
  const autoResult = row?.last_auto_result ?? "";
  return {
    connected: Boolean(row),
    connectedAt: iso(row?.connected_at),
    connectedBy: row?.connected_by ?? "",
    bouncieUser: row?.bouncie_user_name ?? "",
    lastCheckedAt: iso(row?.last_checked_at),
    lastError: cutOff ? CUT_OFF : running ? "" : (row?.last_check_error ?? ""),
    lastWebhookAt: iso(row?.last_webhook_at),
    lastAutoRunAt: iso(row?.last_auto_run_at),
    lastAutoResult: autoResult,
    lastAutoOk: !/^(Error|Turned away)/.test(autoResult),
    lastWebhookRefusedAt: iso(row?.last_webhook_refused_at),
    lastWebhookRefusedReason: row?.last_webhook_refused_reason ?? "",
  };
}

/**
 * A webhook request refused for its key (Settings -> Bouncie: "Bouncie is
 * sending, but the key doesn't match"). Never the key itself. Never throws:
 * before migration 115, or with no connection row, it records nothing.
 * Anyone who finds the URL can set this line too; it changes nothing else.
 */
export async function recordWebhookRefused(reason: string): Promise<void> {
  try {
    await getSql()`UPDATE bouncie_connection SET last_webhook_refused_at = now(), last_webhook_refused_reason = ${reason.slice(0, 200)} WHERE id = 1`;
  } catch (error) {
    // 42703 = migration 115 has not run here; 42P01 = migration 101 has not.
    const code = (error as { code?: string }).code;
    if (code !== "42703" && code !== "42P01") console.error("[bouncie webhook] record refused:", errorText(error));
  }
}

/**
 * The automatic check's line on Settings -> Bouncie (migration 111). Never
 * throws: before 111, or with no connection row, it records nothing.
 */
export async function recordAutoRun(result: string): Promise<void> {
  try {
    await getSql()`UPDATE bouncie_connection SET last_auto_run_at = now(), last_auto_result = ${result.slice(0, 500)} WHERE id = 1`;
  } catch (error) {
    // 42703 = migration 111 has not run here; 42P01 = migration 101 has not.
    const code = (error as { code?: string }).code;
    if (code !== "42703" && code !== "42P01") console.error("[bouncie auto run] record:", errorText(error));
  }
}

/** One line for an automatic run that finished: "OK: …" or "Error: …". */
export function autoRunText(result: CheckResult): string {
  if (result.busy) return "Skipped: a check was already running.";
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const counts = `${plural(result.vehicles, "vehicle")}, ${plural(result.trips, "trip")}, ${plural(result.stops, "stop")}, ${plural(result.visits, "new visit")}`;
  const before = result.tookOverCutOff ? " (the check before was cut off; this one took over)" : "";
  return result.error ? `Error: ${result.error}${before}` : `OK: ${counts}${before}.`;
}

/** After Connect Bouncie: the tokens and the code, all encrypted. */
export async function saveConnection(code: string, tokens: BouncieTokens, by: string): Promise<void> {
  let userName = "";
  try {
    const user = await bouncieGet<{ name?: unknown; email?: unknown }>(tokens.accessToken, "user");
    userName = text(user.name) || text(user.email);
  } catch {
    // Only a label for the Settings page.
  }
  await getSql()`
    INSERT INTO bouncie_connection (id, access_token_enc, refresh_token_enc, auth_code_enc, expires_at, bouncie_user_name, connected_by, connected_at, refreshed_at, refreshing_until, last_checked_at, last_check_error)
    VALUES (1, ${encryptSecret(tokens.accessToken)}, ${encryptSecret(tokens.refreshToken)}, ${encryptSecret(code)}, ${tokens.expiresAt.toISOString()}, ${userName}, ${by}, now(), NULL, NULL, NULL, '')
    ON CONFLICT (id) DO UPDATE SET
      access_token_enc = EXCLUDED.access_token_enc, refresh_token_enc = EXCLUDED.refresh_token_enc, auth_code_enc = EXCLUDED.auth_code_enc,
      expires_at = EXCLUDED.expires_at, bouncie_user_name = EXCLUDED.bouncie_user_name, connected_by = EXCLUDED.connected_by,
      connected_at = now(), refreshed_at = NULL, refreshing_until = NULL, last_check_error = ''
  `;
}

/** Disconnect: Bouncie is told to forget the login (best effort; its webhooks stop), then it is removed here. Vehicles and visits stay. */
export async function disconnect(): Promise<void> {
  const row = await connectionRow();
  if (!row) return;
  try {
    const refresh = decryptSecret(row.refresh_token_enc);
    if (refresh) await revokeToken(refresh, "refresh_token");
    else await revokeToken(decryptSecret(row.access_token_enc), "access_token");
  } catch (error) {
    console.error("[bouncie disconnect] revoke:", errorText(error));
  }
  await getSql()`DELETE FROM bouncie_connection WHERE id = 1`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A working access token, refreshed when it ends within 5 minutes. A refresh
 * token works only once, so one refresh runs at a time (refreshing_until is
 * the lock); the others wait for it and read the new token. When the refresh
 * token has run out, the saved code gets new tokens (Bouncie's docs, step 3).
 * null when not connected.
 */
async function accessToken(): Promise<string | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = await connectionRow();
    if (!row) return null;
    if (new Date(row.expires_at).getTime() - Date.now() > 5 * 60_000) return decryptSecret(row.access_token_enc);
    const claimed = (await getSql()`
      UPDATE bouncie_connection SET refreshing_until = now() + interval '30 seconds'
      WHERE id = 1 AND (refreshing_until IS NULL OR refreshing_until < now())
      RETURNING id
    `) as unknown[];
    if (claimed.length === 0) {
      await sleep(1500);
      continue;
    }
    try {
      let tokens: BouncieTokens;
      const refresh = decryptSecret(row.refresh_token_enc);
      try {
        if (!refresh) throw new BouncieAuthError("no refresh token");
        tokens = await refreshTokens(refresh);
      } catch (error) {
        if (!(error instanceof BouncieAuthError)) throw error;
        const code = decryptSecret(row.auth_code_enc);
        if (!code) throw new Error("The Bouncie login ran out. Connect Bouncie again.");
        tokens = await exchangeCode(code).catch(() => {
          throw new Error("The Bouncie login ran out. Connect Bouncie again.");
        });
      }
      await getSql()`
        UPDATE bouncie_connection SET access_token_enc = ${encryptSecret(tokens.accessToken)},
          refresh_token_enc = ${tokens.refreshToken ? encryptSecret(tokens.refreshToken) : row.refresh_token_enc},
          expires_at = ${tokens.expiresAt.toISOString()}, refreshed_at = now(), refreshing_until = NULL
        WHERE id = 1
      `;
      return tokens.accessToken;
    } catch (error) {
      await getSql()`UPDATE bouncie_connection SET refreshing_until = NULL WHERE id = 1`;
      throw error;
    }
  }
  throw new Error("The Bouncie login is being renewed. Try again in a minute.");
}

/* ---------- settings ---------- */

export type BouncieSettings = { radiusFt: number; minStopMin: number };

export async function getSettings(): Promise<BouncieSettings> {
  const rows = (await getSql()`SELECT radius_ft, min_stop_min FROM bouncie_settings WHERE id = 1`) as { radius_ft: number; min_stop_min: number }[];
  return { radiusFt: rows[0]?.radius_ft ?? 500, minStopMin: rows[0]?.min_stop_min ?? 5 };
}

export async function saveSettings(input: BouncieSettings, by: string): Promise<BouncieSettings> {
  const radius = Math.round(input.radiusFt);
  const minutes = Math.round(input.minStopMin);
  if (!Number.isFinite(radius) || radius < 50 || radius > 5000) throw new Error("The radius must be 50 to 5,000 feet.");
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) throw new Error("The minimum stop must be 1 to 120 minutes.");
  await getSql()`
    INSERT INTO bouncie_settings (id, radius_ft, min_stop_min, updated_by, updated_at) VALUES (1, ${radius}, ${minutes}, ${by}, now())
    ON CONFLICT (id) DO UPDATE SET radius_ft = EXCLUDED.radius_ft, min_stop_min = EXCLUDED.min_stop_min, updated_by = EXCLUDED.updated_by, updated_at = now()
  `;
  return { radiusFt: radius, minStopMin: minutes };
}

/* ---------- vehicles ---------- */

export type BouncieVehicleRow = {
  imei: string;
  vin: string;
  nickname: string;
  makeModel: string;
  staffId: string;
  staffName: string;
  trackVisits: boolean;
  inBouncie: boolean;
};

export async function listVehicles(): Promise<BouncieVehicleRow[]> {
  const rows = (await getSql()`
    SELECT v.imei, v.vin, v.nickname, v.make_model, v.staff_id, btrim(s.name) AS staff_name, v.track_visits, v.in_bouncie
    FROM bouncie_vehicles v LEFT JOIN staff s ON s.id = v.staff_id
    ORDER BY v.in_bouncie DESC, lower(v.nickname), v.imei
  `) as { imei: string; vin: string; nickname: string; make_model: string; staff_id: string | null; staff_name: string | null; track_visits: boolean; in_bouncie: boolean }[];
  return rows.map((r) => ({
    imei: r.imei,
    vin: r.vin,
    nickname: r.nickname,
    makeModel: r.make_model,
    staffId: r.staff_id ?? "",
    staffName: r.staff_name ?? "",
    trackVisits: r.track_visits,
    inBouncie: r.in_bouncie,
  }));
}

export type BouncieDriver = { staffId: string; name: string; active: boolean; imei: string; trackVisits: boolean };

/**
 * Settings -> Bouncie, employee first: every active Staff member (and anyone
 * inactive who still has a vehicle), with their vehicle and Track visits.
 */
export async function driverList(): Promise<BouncieDriver[]> {
  const rows = (await getSql()`
    SELECT s.id, btrim(s.name) AS name, s.active, v.imei, COALESCE(v.track_visits, FALSE) AS track_visits
    FROM staff s LEFT JOIN bouncie_vehicles v ON v.staff_id = s.id
    WHERE btrim(s.name) <> '' AND (s.active OR v.imei IS NOT NULL)
    ORDER BY lower(btrim(s.name))
  `) as { id: string; name: string; active: boolean; imei: string | null; track_visits: boolean }[];
  return rows.map((r) => ({ staffId: String(r.id), name: r.name, active: r.active, imei: r.imei ?? "", trackVisits: r.track_visits }));
}

/**
 * One employee's vehicle and Track visits. Picking a vehicle another person
 * had takes it from them. "No vehicle" frees theirs and turns tracking off.
 * Track visits needs a vehicle.
 */
export async function saveDriver(input: { staffId: string; imei: string; trackVisits: boolean }, by: string): Promise<void> {
  const staffId = input.staffId.trim();
  const imei = input.imei.trim();
  if (!staffId) throw new Error("Pick a person.");
  const person = (await getSql()`SELECT 1 FROM staff WHERE id = ${staffId}`) as unknown[];
  if (person.length === 0) throw new Error("That person is not on the Staff list.");
  if (input.trackVisits && !imei) throw new Error("Pick their vehicle before turning on Track visits.");
  if (imei) {
    const vehicle = (await getSql()`SELECT in_bouncie FROM bouncie_vehicles WHERE imei = ${imei}`) as { in_bouncie: boolean }[];
    if (!vehicle[0]) throw new Error("That vehicle was not found. Tap Get vehicles from Bouncie.");
    if (!vehicle[0].in_bouncie) throw new Error("That vehicle is no longer in Bouncie.");
  }
  const sql = getSql();
  // Their other vehicle (if any) is freed first: one vehicle per person.
  await sql.transaction([
    sql`UPDATE bouncie_vehicles SET staff_id = NULL, track_visits = FALSE, updated_by = ${by}, updated_at = now() WHERE staff_id = ${staffId} AND imei <> ${imei}`,
    sql`UPDATE bouncie_vehicles SET staff_id = ${staffId}, track_visits = ${input.trackVisits}, updated_by = ${by}, updated_at = now() WHERE imei = ${imei}`,
  ]);
  // Equipment -> Vehicles: the driver follows (Settings -> Bouncie wins). Never stops the save.
  await pushBouncieDriversToEquipment().catch((error) => console.error("[bouncie] equipment drivers:", errorText(error)));
}

async function fetchAllVehicles(access: string): Promise<BouncieVehicle[]> {
  const all: BouncieVehicle[] = [];
  for (let skip = 0; skip < 1000; skip += 50) {
    const page = await bouncieGet<BouncieVehicle[]>(access, "vehicles", { limit: "50", ...(skip > 0 ? { skip: String(skip) } : {}) });
    if (!Array.isArray(page)) break;
    all.push(...page);
    if (page.length < 50) break;
  }
  return all;
}

/**
 * Reads Bouncie's vehicle list into bouncie_vehicles (names and VINs; who
 * drives it and Track stay as set) and fills Equipment -> Vehicles from it
 * (lib/pg/bouncie-equipment.ts). Returns how many Bouncie vehicles there are.
 */
export async function syncVehicles(token?: string): Promise<number> {
  const access = token ?? (await accessToken());
  if (!access) throw new Error("Bouncie is not connected.");
  return (await saveVehicleList(await fetchAllVehicles(access))).count;
}

/**
 * The same sync, with what it did in Equipment -> Vehicles (the daily mileage
 * job and Refresh mileage, lib/pg/vehicle-maintenance.ts). null when Bouncie
 * is not connected.
 */
export async function syncFromBouncie(): Promise<{ count: number; equipment: EquipmentSyncResult } | null> {
  const access = await accessToken();
  if (!access) return null;
  return saveVehicleList(await fetchAllVehicles(access));
}

/** The Bouncie vehicles to pick from (Equipment -> Vehicles link): names only. */
export async function bouncieVehicleChoices(): Promise<{ imei: string; label: string; inBouncie: boolean }[]> {
  if (!(await bouncieReady())) return [];
  const rows = (await getSql()`SELECT imei, nickname, make_model, in_bouncie FROM bouncie_vehicles ORDER BY in_bouncie DESC, lower(nickname), imei`) as {
    imei: string;
    nickname: string;
    make_model: string;
    in_bouncie: boolean;
  }[];
  return rows.map((r) => ({
    imei: r.imei,
    label: r.nickname && r.make_model ? `${r.nickname} (${r.make_model})` : r.nickname || r.make_model || `IMEI ${r.imei}`,
    inBouncie: r.in_bouncie,
  }));
}

async function saveVehicleList(all: BouncieVehicle[]): Promise<{ count: number; equipment: EquipmentSyncResult }> {
  const seen: string[] = [];
  const cars: BouncieCar[] = [];
  for (const vehicle of all) {
    const imei = text(vehicle.imei);
    if (!imei) continue;
    seen.push(imei);
    const makeModel = [text(vehicle.model?.year), text(vehicle.model?.make), text(vehicle.model?.name)].filter(Boolean).join(" ");
    await getSql()`
      INSERT INTO bouncie_vehicles (imei, vin, nickname, make_model, in_bouncie, synced_at)
      VALUES (${imei}, ${text(vehicle.vin)}, ${text(vehicle.nickName)}, ${makeModel}, TRUE, now())
      ON CONFLICT (imei) DO UPDATE SET vin = EXCLUDED.vin, nickname = EXCLUDED.nickname, make_model = EXCLUDED.make_model, in_bouncie = TRUE, synced_at = now()
    `;
    // For Equipment -> Vehicles. Only the odometer: the location Bouncie also sends is never read.
    const odometer = Number(vehicle.stats?.odometer);
    const year = Number(vehicle.model?.year);
    cars.push({
      imei,
      vin: text(vehicle.vin),
      nickname: text(vehicle.nickName),
      year: Number.isInteger(year) ? year : null,
      make: text(vehicle.model?.make),
      model: text(vehicle.model?.name),
      odometer: Number.isFinite(odometer) && odometer >= 0 ? Math.round(odometer) : null,
    });
  }
  // Gone from Bouncie: off, and nobody's vehicle any more.
  await getSql()`UPDATE bouncie_vehicles SET in_bouncie = FALSE, track_visits = FALSE, staff_id = NULL WHERE NOT (imei = ANY(${seen}::text[])) AND in_bouncie`;
  // Equipment -> Vehicles: create / update the matching vehicles (never throws).
  const equipment = await syncEquipmentFromBouncie(cars);
  return { count: seen.length, equipment };
}

type TrackedVehicle = { imei: string; staff_id: string };

async function trackedVehicle(imei: string): Promise<TrackedVehicle | null> {
  const rows = (await getSql()`
    SELECT imei, staff_id FROM bouncie_vehicles WHERE imei = ${imei} AND track_visits AND in_bouncie AND staff_id IS NOT NULL
  `) as TrackedVehicle[];
  return rows[0] ?? null;
}

/* ---------- trips -> stops -> visits ---------- */

/** The nearest Active account within the radius (live accounts with a location). */
async function nearestAccount(point: Point, radiusFt: number): Promise<{ id: string; feet: number } | null> {
  // A box first (1 degree of latitude is about 364,000 ft), then the exact distance.
  const dLat = radiusFt / 364_000;
  const dLon = dLat / Math.max(0.2, Math.cos((point.lat * Math.PI) / 180));
  const rows = (await getSql()`
    SELECT id, latitude, longitude FROM accounts
    WHERE id IS NOT NULL AND (to_jsonb(accounts)->>'deleted_at') IS NULL AND NOT COALESCE(is_test, FALSE)
      AND status_key = 'active'
      AND latitude BETWEEN ${point.lat - dLat} AND ${point.lat + dLat}
      AND longitude BETWEEN ${point.lon - dLon} AND ${point.lon + dLon}
  `) as { id: string; latitude: number; longitude: number }[];
  let best: { id: string; feet: number } | null = null;
  for (const row of rows) {
    const feet = feetBetween(point, { lat: Number(row.latitude), lon: Number(row.longitude) });
    if (feet <= radiusFt && (!best || feet < best.feet)) best = { id: String(row.id), feet };
  }
  return best;
}

async function saveTrip(imei: string, transactionId: string, fields: { startedAt?: Date | null; endedAt?: Date | null }, seen: "webhook" | "check"): Promise<void> {
  await getSql()`
    INSERT INTO bouncie_trips (transaction_id, imei, started_at, ended_at, first_seen)
    VALUES (${transactionId}, ${imei}, ${fields.startedAt?.toISOString() ?? null}, ${fields.endedAt?.toISOString() ?? null}, ${seen})
    ON CONFLICT (transaction_id) DO UPDATE SET
      started_at = COALESCE(bouncie_trips.started_at, EXCLUDED.started_at),
      ended_at = COALESCE(bouncie_trips.ended_at, EXCLUDED.ended_at)
  `;
}

/** A trip started: it is the departure from the vehicle's open stop before it. Once per trip. Untracked vehicles: nothing is kept. */
async function handleTripStart(imei: string, transactionId: string, startedAt: Date, seen: "webhook" | "check", minStopMin: number): Promise<void> {
  if (!(await trackedVehicle(imei))) return;
  await saveTrip(imei, transactionId, { startedAt }, seen);
  const claimed = (await getSql()`
    UPDATE bouncie_trips SET start_done_at = now() WHERE transaction_id = ${transactionId} AND start_done_at IS NULL RETURNING transaction_id
  `) as unknown[];
  if (claimed.length === 0) return;
  const stops = (await getSql()`
    UPDATE bouncie_stops SET departed_at = ${startedAt.toISOString()}, depart_trip = ${transactionId}
    WHERE id = (
      SELECT id FROM bouncie_stops WHERE imei = ${imei} AND departed_at IS NULL AND arrived_at < ${startedAt.toISOString()} AND arrive_trip <> ${transactionId}
      ORDER BY arrived_at DESC LIMIT 1
    )
    RETURNING id
  `) as { id: number }[];
  for (const stop of stops) await settleStop(Number(stop.id), minStopMin);
}

/** "No account nearby" on the first look; RECHECKED once an hour later (never again). */
const NO_ACCOUNT = "no account";
const NO_ACCOUNT_RECHECKED = "no account, rechecked";

type TripEndInput = { imei: string; transactionId: string; endedAt: Date; startedAt?: Date | null; endPoint?: Point | null };

/**
 * A trip ended. Once per trip (end_done_at is the claim); when its location
 * cannot be found yet, the claim is let go so the next check tries again
 * (for a day). Untracked vehicles: nothing about the trip is kept.
 */
async function handleTripEnd(input: TripEndInput, seen: "webhook" | "check", settings: BouncieSettings, token: string | null): Promise<string> {
  const vehicle = await trackedVehicle(input.imei);
  // Not assigned to a tracked person: ignored completely, nothing about the trip is kept.
  if (!vehicle) return "not tracked";
  await saveTrip(input.imei, input.transactionId, { startedAt: input.startedAt, endedAt: input.endedAt }, seen);
  const claimed = (await getSql()`
    UPDATE bouncie_trips SET end_done_at = now() WHERE transaction_id = ${input.transactionId} AND end_done_at IS NULL RETURNING transaction_id
  `) as unknown[];
  if (claimed.length === 0) return "already done";

  try {
    let point = input.endPoint ?? null;
    let startedAt = input.startedAt ?? null;
    if ((!point || !startedAt) && token) {
      const trips = await bouncieGet<BouncieTrip[]>(token, "trips", { imei: input.imei, "transaction-id": input.transactionId, "gps-format": "geojson" });
      const trip = Array.isArray(trips) ? trips.find((t) => text(t.transactionId) === input.transactionId) : undefined;
      if (trip) {
        point ??= tripEndPoint(trip);
        startedAt ??= when(trip.startTime);
      }
    }
    // This trip's start is the departure from the stop before it (if its tripStart was missed).
    if (startedAt) await handleTripStart(input.imei, input.transactionId, startedAt, seen, settings.minStopMin);

    if (!point) {
      const dayOld = Date.now() - input.endedAt.getTime() > 86_400_000;
      await getSql()`
        UPDATE bouncie_trips SET end_outcome = ${dayOld ? "no location" : ""}, end_done_at = ${dayOld ? new Date().toISOString() : null}
        WHERE transaction_id = ${input.transactionId}
      `;
      return dayOld ? "no location" : "location not ready";
    }

    return await stopAtPoint(input, vehicle, point, settings, NO_ACCOUNT);
  } catch (error) {
    // Let the claim go: the next check tries this trip again.
    await getSql()`UPDATE bouncie_trips SET end_done_at = NULL, end_outcome = '' WHERE transaction_id = ${input.transactionId}`;
    throw error;
  }
}

/**
 * The trip ended at this point: the nearest Active account within the radius
 * gets a stop. Saves the point and the outcome on the trip.
 */
async function stopAtPoint(input: TripEndInput, vehicle: TrackedVehicle, point: Point, settings: BouncieSettings, noAccount: string): Promise<string> {
  const account = await nearestAccount(point, settings.radiusFt);
  await getSql()`
    UPDATE bouncie_trips SET end_lat = ${point.lat}, end_lon = ${point.lon}, end_outcome = ${account ? "stop" : noAccount} WHERE transaction_id = ${input.transactionId}
  `;
  if (!account) return "no account";

  // At the office, or at an account on the ignore list (migration 105): kept as 'ignored', never a visit.
  const ignored = await isIgnoredStop(account.id, point);
  const inserted = (await getSql()`
    INSERT INTO bouncie_stops (arrive_trip, imei, staff_id, account_id, distance_ft, arrived_at, status)
    VALUES (${input.transactionId}, ${input.imei}, ${vehicle.staff_id}, ${account.id}, ${Math.round(account.feet)}, ${input.endedAt.toISOString()}, ${ignored ? "ignored" : "waiting"})
    ON CONFLICT (arrive_trip) DO NOTHING
    RETURNING id
  `) as { id: number }[];
  if (inserted.length === 0) return "already done";
  const stopId = Number(inserted[0].id);
  // The next trip may have started before this end was handled: that start is the departure.
  const next = (await getSql()`
    SELECT transaction_id, started_at FROM bouncie_trips
    WHERE imei = ${input.imei} AND transaction_id <> ${input.transactionId} AND started_at IS NOT NULL AND started_at >= ${input.endedAt.toISOString()}
    ORDER BY started_at LIMIT 1
  `) as { transaction_id: string; started_at: string | Date }[];
  if (next[0]) {
    await getSql()`
      UPDATE bouncie_stops SET departed_at = ${iso(next[0].started_at)}, depart_trip = ${next[0].transaction_id} WHERE id = ${stopId} AND departed_at IS NULL
    `;
  }
  await settleStop(stopId, settings.minStopMin);
  return ignored ? "ignored" : "stop";
}

/**
 * A trip that found no account is looked at once more, an hour or more after
 * it ended, with the point given (by then the next trip's start, or the trip's
 * full route). Claimed by its outcome, so it runs once; still nothing nearby
 * = "no account, rechecked", never looked at again.
 */
async function recheckTripEnd(input: TripEndInput, point: Point, settings: BouncieSettings): Promise<string> {
  const vehicle = await trackedVehicle(input.imei);
  if (!vehicle) return "not tracked";
  const claimed = (await getSql()`
    UPDATE bouncie_trips SET end_outcome = 'rechecking'
    WHERE transaction_id = ${input.transactionId} AND end_outcome = ${NO_ACCOUNT} AND end_done_at IS NOT NULL
    RETURNING transaction_id
  `) as unknown[];
  if (claimed.length === 0) return "already done";
  try {
    return await stopAtPoint(input, vehicle, point, settings, NO_ACCOUNT_RECHECKED);
  } catch (error) {
    // Let it go: the next check tries again.
    await getSql()`UPDATE bouncie_trips SET end_outcome = ${NO_ACCOUNT} WHERE transaction_id = ${input.transactionId} AND end_outcome = 'rechecking'`;
    throw error;
  }
}

type StopRow = {
  id: number;
  imei: string;
  staff_id: string | null;
  account_id: string;
  arrived_at: string | Date;
  departed_at: string | Date | null;
  status: string;
};

/** A waiting stop: "short" if it left before the minimum; a visit once it has lasted the minimum. */
async function settleStop(stopId: number, minStopMin: number): Promise<void> {
  const rows = (await getSql()`SELECT id, imei, staff_id, account_id, arrived_at, departed_at, status FROM bouncie_stops WHERE id = ${stopId}`) as StopRow[];
  const stop = rows[0];
  if (!stop || stop.status !== "waiting") return;
  // Tracking was turned off, or the vehicle went to someone else, since it parked: no visit.
  const vehicle = await trackedVehicle(stop.imei);
  if (!vehicle || vehicle.staff_id !== stop.staff_id) {
    await getSql()`UPDATE bouncie_stops SET status = 'off' WHERE id = ${stopId} AND status = 'waiting'`;
    return;
  }
  const arrived = new Date(stop.arrived_at).getTime();
  const minMs = minStopMin * 60_000;
  if (stop.departed_at) {
    if (new Date(stop.departed_at).getTime() - arrived < minMs) {
      await getSql()`UPDATE bouncie_stops SET status = 'short' WHERE id = ${stopId} AND status = 'waiting'`;
      return;
    }
  } else if (Date.now() - arrived < minMs) {
    return; // not long enough yet: the next check looks again
  }
  // Its place went on the ignore list (Settings -> Bouncie) while it waited: never a visit.
  if (await isIgnoredStopById(stopId)) {
    await getSql()`UPDATE bouncie_stops SET status = 'ignored' WHERE id = ${stopId} AND status = 'waiting'`;
    return;
  }
  // Claim it, so two runs never make two visits for one stop.
  const claimed = (await getSql()`UPDATE bouncie_stops SET status = 'visit' WHERE id = ${stopId} AND status = 'waiting' RETURNING id`) as unknown[];
  if (claimed.length === 0) return;
  try {
    const made = await visitForStop(stop);
    await getSql()`UPDATE bouncie_stops SET visit_id = ${made.visitId}, made_visit = ${made.made} WHERE id = ${stopId}`;
  } catch (error) {
    await getSql()`UPDATE bouncie_stops SET status = 'waiting' WHERE id = ${stopId} AND visit_id IS NULL`;
    throw error;
  }
}

/** SQL: a name with case, spaces and accents taken out (the same rule as lib/pg/visits.ts). */
const nameKey = (expr: string) => `lower(translate(btrim(${expr}), 'áéíóúÁÉÍÓÚñÑüÜ', 'aeiouAEIOUnNuU'))`;

/** The visit for this stop: one already there (same account, person and Eastern day) is joined, else a new one is made. */
async function visitForStop(stop: StopRow): Promise<{ visitId: string; made: boolean }> {
  const sql = getSql();
  const facts = (await sql.query(
    `SELECT a.id AS account_id, btrim(a.account_name) AS account_name, btrim(s.name) AS staff_name,
            (($1::timestamptz) AT TIME ZONE '${TZ}')::date::text AS day
     FROM accounts a LEFT JOIN staff s ON s.id = $3::text
     WHERE a.id = $2::text`,
    [iso(stop.arrived_at), stop.account_id, stop.staff_id]
  )) as { account_id: string; account_name: string; staff_name: string | null; day: string }[];
  const fact = facts[0];
  if (!fact) throw new Error("The account for this stop is gone.");
  const staffName = fact.staff_name ?? "";

  const existing = (await sql.query(
    `SELECT visit_id FROM visits
     WHERE account_ref = $1::text AND visit_date = $2::date
       -- Never a visit someone marked "Not a visit" (migration 104).
       AND COALESCE(to_jsonb(visits)->>'review_status', '') <> 'dismissed'
       -- Never a deleted visit (migration 116).
       AND (to_jsonb(visits)->>'deleted_at') IS NULL
       AND (completed_by_staff_id = $3::text OR ($4::text <> '' AND ${nameKey("completed_by")} = ${nameKey("$4::text")}))
     ORDER BY (source = 'bouncie') DESC, sheet_row
     LIMIT 1`,
    [fact.account_id, fact.day, stop.staff_id, staffName]
  )) as { visit_id: string }[];
  if (existing[0]) return { visitId: existing[0].visit_id, made: false };

  const { id } = await addVisit({
    accountId: fact.account_id,
    accountName: fact.account_name,
    visitDate: fact.day,
    visitType: AUTO_VISIT_TYPE,
    completedBy: staffName,
    condition: "",
    followUpNeeded: "",
    followUpDate: "",
    notes: "",
    awaitingReview: true,
  });
  // Waits for a person (migration 104): counts nowhere until "Fill in details" on Visits (lib/pg/visit-review.ts).
  const review = (await visitReviewReady()) ? ", review_status = 'pending'" : "";
  await sql.query(`UPDATE visits SET source = 'bouncie'${review}, completed_by_staff_id = COALESCE($2::text, completed_by_staff_id) WHERE visit_id = $1::text`, [id, stop.staff_id]);
  return { visitId: id, made: true };
}

/* ---------- the webhook ---------- */

export type WebhookEvent = {
  eventType?: unknown;
  imei?: unknown;
  transactionId?: unknown;
  start?: { timestamp?: unknown } | null;
  end?: { timestamp?: unknown } | null;
};

/** One Bouncie webhook event. Only tripStart and tripEnd are used; everything else is ignored. */
export async function handleWebhook(event: WebhookEvent): Promise<string> {
  const type = text(event.eventType);
  if (type !== "tripStart" && type !== "tripEnd") return "ignored";
  const imei = text(event.imei);
  const transactionId = text(event.transactionId);
  if (!imei || !transactionId) return "ignored";
  if (!(await bouncieReady())) return "not ready";
  await getSql()`UPDATE bouncie_connection SET last_webhook_at = now() WHERE id = 1`;
  const settings = await getSettings();

  if (type === "tripStart") {
    const startedAt = when(event.start?.timestamp);
    if (!startedAt) return "ignored";
    // Untracked vehicles: nothing is kept.
    if (!(await trackedVehicle(imei))) return "not tracked";
    await handleTripStart(imei, transactionId, startedAt, "webhook", settings.minStopMin);
    return "start";
  }

  const endedAt = when(event.end?.timestamp);
  if (!endedAt) return "ignored";
  // Only the trip is saved here: right after it ends Bouncie may not have its
  // whole route, so where it parked is decided by the 15-minute check (from
  // the next trip's start when there is one). No token = "location not ready".
  return handleTripEnd({ imei, transactionId, endedAt }, "webhook", settings, null);
}

/* ---------- the check (cron, every 15 minutes) ---------- */

export type CheckResult = {
  busy?: boolean;
  /** The lock was left by a check that was cut off; this one took it over. */
  tookOverCutOff?: boolean;
  vehicles: number;
  trips: number;
  stops: number;
  visits: number;
  error: string;
};

/**
 * The polling fallback: reads the last 2 days of trips for each tracked
 * vehicle (oldest first) and handles any start or end the webhook missed,
 * then turns stops that have lasted the minimum into visits. One check at a
 * time: last_check_error = "Checking now…" is the lock, taken at
 * last_checked_at. A check stops itself after 4 minutes and Vercel ends it at
 * 5 (maxDuration), so a lock older than 5 minutes belongs to a check that was
 * cut off: the next check takes it over and says so.
 */
export async function runCheck(): Promise<CheckResult> {
  const result: CheckResult = { vehicles: 0, trips: 0, stops: 0, visits: 0, error: "" };
  // prev reads the row as it was before this UPDATE (same snapshot), locked FOR UPDATE.
  const claimed = (await getSql().query(
    `UPDATE bouncie_connection c SET last_check_error = $1, last_checked_at = now()
     FROM (SELECT last_check_error AS prev_error FROM bouncie_connection WHERE id = 1 FOR UPDATE) prev
     WHERE c.id = 1
       AND (prev.prev_error <> $1 OR c.last_checked_at IS NULL OR c.last_checked_at < now() - make_interval(mins => $2))
     RETURNING prev.prev_error = $1 AS took_over`,
    [CHECK_RUNNING, LOCK_MINUTES]
  )) as { took_over: boolean }[];
  if (claimed.length === 0) return { ...result, busy: true };
  if (claimed[0].took_over) {
    result.tookOverCutOff = true;
    console.warn("[bouncie check] the check before was cut off; taking over its lock.");
  }
  const startedAt = Date.now();
  const timeLeft = () => {
    if (Date.now() - startedAt > CHECK_TIME_LIMIT_MS) throw new Error("Stopped at the time limit. The next check goes on.");
  };
  try {
    const token = await accessToken();
    if (!token) throw new Error("Bouncie is not connected.");
    result.vehicles = await syncVehicles(token);
    const settings = await getSettings();
    const tracked = (await getSql()`SELECT imei FROM bouncie_vehicles WHERE track_visits AND in_bouncie AND staff_id IS NOT NULL`) as { imei: string }[];
    const visitsBefore = await autoStopCount();
    const now = new Date();
    const from = new Date(now.getTime() - 2 * 86_400_000);
    // Per vehicle, its trips (oldest first): where each trip parked, for the trips handled below too.
    const parkedAt = new Map<string, Point | null>();
    for (const { imei } of tracked) {
      timeLeft();
      const trips = await bouncieGet<BouncieTrip[]>(token, "trips", {
        imei,
        "gps-format": "geojson",
        "starts-after": from.toISOString(),
        "ends-before": new Date(now.getTime() + 60_000).toISOString(),
      });
      const list = (Array.isArray(trips) ? trips : [])
        .map((trip) => ({ trip, id: text(trip.transactionId), start: when(trip.startTime), end: when(trip.endTime) }))
        .filter((t) => t.id && t.start)
        .sort((a, b) => a.start!.getTime() - b.start!.getTime());
      // Where each trip parked: the first point of the next trip, else (no next trip yet) its own last point.
      list.forEach((t, i) => {
        const next = list[i + 1];
        const nextStart = next && t.end && next.start!.getTime() >= t.end.getTime() ? tripStartPoint(next.trip) : null;
        parkedAt.set(t.id, nextStart ?? tripEndPoint(t.trip));
      });
      // "No account nearby" trips that ended an hour or more ago: looked at once more.
      const recheck = new Set(
        (
          (await getSql()`
            SELECT transaction_id FROM bouncie_trips
            WHERE imei = ${imei} AND end_outcome = ${NO_ACCOUNT} AND end_done_at IS NOT NULL
              AND ended_at < now() - interval '1 hour' AND ended_at >= ${from.toISOString()}
          `) as { transaction_id: string }[]
        ).map((row) => row.transaction_id)
      );
      for (const t of list) {
        timeLeft();
        result.trips += 1;
        // Start first (the departure from the stop before), then the end (a new stop). Each runs once per trip.
        await handleTripStart(imei, t.id, t.start!, "check", settings.minStopMin);
        if (!t.end) continue;
        const input = { imei, transactionId: t.id, endedAt: t.end, startedAt: t.start, endPoint: parkedAt.get(t.id) ?? null };
        const point = input.endPoint;
        const outcome =
          recheck.has(t.id) && point
            ? await recheckTripEnd(input, point, settings)
            : await handleTripEnd(input, "check", settings, token);
        if (outcome === "stop") result.stops += 1;
      }
    }
    // Trip ends whose location was not ready last time (the webhook came first).
    const pending = (await getSql()`
      SELECT transaction_id, imei, started_at, ended_at FROM bouncie_trips
      WHERE end_done_at IS NULL AND ended_at IS NOT NULL AND ended_at > now() - interval '1 day'
        AND imei IN (SELECT imei FROM bouncie_vehicles WHERE track_visits AND in_bouncie AND staff_id IS NOT NULL)
      ORDER BY ended_at LIMIT 50
    `) as { transaction_id: string; imei: string; started_at: string | Date | null; ended_at: string | Date }[];
    for (const trip of pending) {
      timeLeft();
      await handleTripEnd(
        {
          imei: trip.imei,
          transactionId: trip.transaction_id,
          endedAt: new Date(trip.ended_at),
          startedAt: trip.started_at ? new Date(trip.started_at) : null,
          endPoint: parkedAt.get(trip.transaction_id) ?? null,
        },
        "check",
        settings,
        token
      );
    }
    // Still parked at an account after the minimum: the visit is made now.
    const waiting = (await getSql()`SELECT id FROM bouncie_stops WHERE status = 'waiting' ORDER BY arrived_at LIMIT 200`) as { id: number }[];
    for (const stop of waiting) {
      timeLeft();
      await settleStop(Number(stop.id), settings.minStopMin);
    }
    result.visits = (await autoStopCount()) - visitsBefore;
  } catch (error) {
    result.error = error instanceof BouncieApiError && error.status === 401 ? "Bouncie refused the login. Connect Bouncie again." : errorText(error);
  } finally {
    await getSql()`UPDATE bouncie_connection SET last_check_error = ${result.error} WHERE id = 1`;
  }
  return result;
}

async function autoStopCount(): Promise<number> {
  const rows = (await getSql()`SELECT count(*)::int AS n FROM bouncie_stops WHERE status = 'visit'`) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/* ---------- what visits show (staff only) ---------- */

export type VisitTimes = {
  /** '' = typed in by staff, 'bouncie' = made by Bouncie. */
  source: string;
  arrivedAt: string;
  departedAt: string;
  /** Minutes on site, all stops added up ("" while the vehicle is still there). */
  minutesOnSite: number | null;
  vehicle: string;
};

/** Per visit id: where it came from, and its Bouncie arrival / departure / time on site. Empty before migration 101. */
export async function visitTimesById(visitId?: string): Promise<Map<string, VisitTimes>> {
  const out = new Map<string, VisitTimes>();
  if (!(await bouncieReady())) return out;
  try {
    const rows = (await getSql().query(
      `SELECT v.visit_id, v.source,
              min(st.arrived_at) AS arrived_at,
              CASE WHEN bool_or(st.departed_at IS NULL) THEN NULL ELSE max(st.departed_at) END AS departed_at,
              CASE WHEN bool_or(st.departed_at IS NULL) THEN NULL
                   ELSE round(sum(extract(epoch FROM st.departed_at - st.arrived_at)) / 60)::int END AS minutes,
              min(NULLIF(btrim(bv.nickname), '')) AS vehicle
       FROM visits v
       LEFT JOIN bouncie_stops st ON st.visit_id = v.visit_id AND st.status = 'visit'
       LEFT JOIN bouncie_vehicles bv ON bv.imei = st.imei
       WHERE (v.source <> '' OR st.id IS NOT NULL) AND ($1::text IS NULL OR v.visit_id = $1::text)
       GROUP BY v.visit_id, v.source`,
      [visitId ?? null]
    )) as { visit_id: string; source: string; arrived_at: string | Date | null; departed_at: string | Date | null; minutes: number | null; vehicle: string | null }[];
    for (const row of rows) {
      out.set(row.visit_id, {
        source: row.source,
        arrivedAt: iso(row.arrived_at),
        departedAt: iso(row.departed_at),
        minutesOnSite: row.minutes === null ? null : Number(row.minutes),
        vehicle: row.vehicle ?? "",
      });
    }
  } catch (error) {
    console.error("[bouncie] visit times:", errorText(error));
  }
  return out;
}

/* ---------- live positions for the Map page (staff only) ---------- */

export type LiveVehicle = {
  imei: string;
  driver: string;
  driverFirst: string;
  vehicle: string;
  lat: number;
  lon: number;
  heading: number | null;
  address: string;
  driving: boolean;
  /** When the last trip ended (stored trip times, migration 101); "" = not known. Only while parked. */
  parkedSince: string;
  /** When Bouncie last heard from the vehicle. */
  updatedAt: string;
  /** The nearest account within the visit radius, if any. */
  nearAccount: { id: string; name: string; feet: number } | null;
  /**
   * Parked within the visit radius of nearAccount, and that place is not an
   * ignored place (office radius, never-detect accounts: bouncie-ignore.ts).
   * The Map shows it as "on site".
   */
  onSite: boolean;
  /**
   * When it got there, from stored times only: the open stop at that account,
   * else the last trip end if that trip ended within the visit radius of where
   * the vehicle is now. "" = not known.
   */
  onSiteSince: string;
};

export type LiveResult = { connected: boolean; vehicles: LiveVehicle[]; checkedAt: string; error: string };

// Live positions are kept in this server's memory only, for LIVE_CACHE_MS, so
// many open Map pages make one Bouncie call. They are never written to the
// database and no trail is built: only where each vehicle is right now.
const LIVE_CACHE_MS = 45_000;
let liveCache: { at: number; result: LiveResult } | null = null;
let liveInFlight: Promise<LiveResult> | null = null;

/**
 * Where each TRACKED vehicle is now (Track visits on and a person assigned in
 * Settings -> Bouncie). Untracked vehicles are never looked at or returned.
 */
export async function liveTrackedVehicles(): Promise<LiveResult> {
  if (liveCache && Date.now() - liveCache.at < LIVE_CACHE_MS) return liveCache.result;
  liveInFlight ??= readLive()
    .then((result) => {
      liveCache = { at: Date.now(), result };
      return result;
    })
    .finally(() => {
      liveInFlight = null;
    });
  return liveInFlight;
}

async function readLive(): Promise<LiveResult> {
  const checkedAt = new Date().toISOString();
  if (!(await bouncieReady())) return { connected: false, vehicles: [], checkedAt, error: "" };
  const tracked = (await getSql()`
    SELECT v.imei, btrim(v.nickname) AS nickname, btrim(v.make_model) AS make_model, btrim(s.name) AS driver
    FROM bouncie_vehicles v JOIN staff s ON s.id = v.staff_id
    WHERE v.track_visits AND v.in_bouncie AND v.staff_id IS NOT NULL
  `) as { imei: string; nickname: string; make_model: string; driver: string }[];
  const token = await accessToken();
  if (!token) return { connected: false, vehicles: [], checkedAt, error: "" };
  if (tracked.length === 0) return { connected: true, vehicles: [], checkedAt, error: "" };

  let all: BouncieVehicle[];
  try {
    // Read only: no saveVehicleList here (that would run the Equipment sync every minute).
    all = await fetchAllVehicles(token);
  } catch (error) {
    return { connected: true, vehicles: [], checkedAt, error: errorText(error) };
  }
  const byImei = new Map(all.map((vehicle) => [text(vehicle.imei), vehicle]));
  const settings = await getSettings();
  const vehicles: LiveVehicle[] = [];
  for (const row of tracked) {
    const live = byImei.get(row.imei);
    const lat = Number(live?.stats?.location?.lat);
    const lon = Number(live?.stats?.location?.lon);
    if (!live || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const driving = live.stats?.isRunning === true;
    const heading = Number(live.stats?.location?.heading);
    let parkedSince = "";
    if (!driving) {
      // The last trip end, only if no trip started after it (stored trip times, never positions).
      const last = (await getSql()`
        SELECT max(ended_at) AS ended, max(started_at) AS started FROM bouncie_trips WHERE imei = ${row.imei}
      `) as { ended: string | Date | null; started: string | Date | null }[];
      const ended = last[0]?.ended ? new Date(last[0].ended) : null;
      const started = last[0]?.started ? new Date(last[0].started) : null;
      if (ended && (!started || ended >= started)) parkedSince = ended.toISOString();
    }
    const near = await nearestAccount({ lat, lon }, settings.radiusFt);
    let nearAccount: LiveVehicle["nearAccount"] = null;
    if (near) {
      const names = (await getSql()`SELECT btrim(account_name) AS name FROM accounts WHERE id = ${near.id}`) as { name: string }[];
      nearAccount = { id: near.id, name: names[0]?.name || "Account", feet: Math.round(near.feet) };
    }
    const onSite = !driving && near !== null && !(await isIgnoredStop(near.id, { lat, lon }).catch(() => false));
    const onSiteSince = onSite && near ? await arrivedAt(row.imei, near.id, { lat, lon }, settings.radiusFt) : "";
    vehicles.push({
      imei: row.imei,
      driver: row.driver,
      driverFirst: row.driver.split(/\s+/)[0] || row.driver,
      vehicle: row.nickname || row.make_model || "Vehicle",
      lat,
      lon,
      heading: Number.isFinite(heading) ? heading : null,
      address: text(live.stats?.location?.address),
      driving,
      parkedSince,
      updatedAt: when(live.stats?.lastUpdated)?.toISOString() ?? "",
      nearAccount,
      onSite,
      onSiteSince,
    });
  }
  return { connected: true, vehicles, checkedAt, error: "" };
}

/**
 * When a parked vehicle got to this account, from stored times (never a stored
 * position): its open stop there, else its last trip end if that trip ended
 * within the visit radius of where it is now. Either only if no trip started
 * after it. "" = not known (the check has not brought the trip in yet).
 */
async function arrivedAt(imei: string, accountId: string, now: Point, radiusFt: number): Promise<string> {
  const rows = (await getSql()`
    SELECT
      (SELECT max(s.arrived_at) FROM bouncie_stops s WHERE s.imei = ${imei} AND s.account_id = ${accountId} AND s.departed_at IS NULL) AS stop_at,
      t.ended_at, t.end_lat, t.end_lon,
      (SELECT max(started_at) FROM bouncie_trips WHERE imei = ${imei}) AS started
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT ended_at, end_lat, end_lon FROM bouncie_trips WHERE imei = ${imei} AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1
    ) t ON TRUE
  `) as { stop_at: string | Date | null; ended_at: string | Date | null; end_lat: number | null; end_lon: number | null; started: string | Date | null }[];
  const row = rows[0];
  if (!row) return "";
  const started = row.started ? new Date(row.started) : null;
  const fresh = (at: Date) => !started || at >= started;
  if (row.stop_at && fresh(new Date(row.stop_at))) return new Date(row.stop_at).toISOString();
  if (row.ended_at && row.end_lat !== null && row.end_lon !== null && fresh(new Date(row.ended_at))) {
    if (feetBetween(now, { lat: Number(row.end_lat), lon: Number(row.end_lon) }) <= radiusFt) return new Date(row.ended_at).toISOString();
  }
  return "";
}
