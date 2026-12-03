// Equipment -> Vehicles filled from Bouncie. Server only, office only. Runs on
// every Bouncie vehicle sync (lib/pg/bouncie.ts saveVehicleList: Get vehicles
// from Bouncie, right after Connect, the 15-minute check, the daily mileage
// job, Refresh mileage).
//
// For each Bouncie vehicle, the Equipment vehicle is found by VIN first, then
// by its Bouncie link (vehicles.bouncie_imei); only when neither matches is a
// new one made. It is then linked and gets from Bouncie: name (the nickname),
// year, make, model, VIN, and the mileage, which is Bouncie's odometer up or
// down (Bouncie is the truth for linked vehicles). Plate and photo stay as typed.
//
// Driver: who is assigned in Settings -> Bouncie wins. The first time, a
// linked Bouncie vehicle with nobody assigned takes the Equipment vehicle's
// driver (Track visits stays off), so no driver is lost.
//
// Vehicles not on Bouncie are never touched. A vehicle that left Bouncie keeps
// everything; the pages say "Not on Bouncie anymore" (bouncieGoneImeis).
// Only the odometer is read: never a location.

import { getSql } from "@/lib/db";
import { createVehicle, setBouncieLink, setMileageFromBouncie } from "@/lib/vehiclesDb";

export type BouncieCar = { imei: string; vin: string; nickname: string; year: number | null; make: string; model: string; odometer: number | null };

export type EquipmentSyncResult = {
  /** Linked Equipment vehicles after the sync. */
  linked: number;
  created: number;
  /** Mileage changed (up or down). */
  mileageChanged: number;
  error: string;
};

let readyCache = false;

/** Migrations 101 + 102 are in: bouncie_vehicles and vehicles.bouncie_imei. */
async function ready(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.bouncie_vehicles') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles' AND column_name = 'bouncie_imei') AS ok
    `) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

const cut = (value: string, max: number) => value.trim().slice(0, max);

/** Creates or updates the Equipment vehicle for each Bouncie vehicle. Never throws: errors come back in `error`. */
export async function syncEquipmentFromBouncie(cars: BouncieCar[]): Promise<EquipmentSyncResult> {
  const result: EquipmentSyncResult = { linked: 0, created: 0, mileageChanged: 0, error: "" };
  if (!(await ready())) return result;
  const sql = getSql();
  const used = new Set<number>();
  try {
    for (const car of cars) {
      if (!car.imei) continue;
      const vin = cut(car.vin, 17).toUpperCase();
      const year = car.year !== null && Number.isInteger(car.year) && car.year >= 1950 && car.year <= 2100 ? car.year : null;
      const make = cut(car.make, 50);
      const model = cut(car.model, 50);
      const name = cut(car.nickname, 100) || cut([year, make, model].filter(Boolean).join(" "), 100) || `Bouncie ${car.imei.slice(-4)}`;

      // 1. Same VIN. 2. Already linked to this Bouncie vehicle. 3. New.
      let id: number | null = null;
      if (vin) {
        const byVin = (await sql`
          SELECT id FROM vehicles WHERE btrim(vin) <> '' AND upper(btrim(vin)) = ${vin}::text AND NOT (id = ANY(${[...used]}::int[]))
          ORDER BY active DESC, id LIMIT 1
        `) as { id: number }[];
        id = byVin[0]?.id ?? null;
      }
      if (id === null) {
        const byLink = (await sql`SELECT id FROM vehicles WHERE bouncie_imei = ${car.imei} AND NOT (id = ANY(${[...used]}::int[])) LIMIT 1`) as { id: number }[];
        id = byLink[0]?.id ?? null;
      }
      if (id === null) {
        const made = await createVehicle({ name, plate: "", vin, year, make, model, photoUrl: "", driverStaffId: null }, null);
        id = made.id;
        result.created += 1;
      }
      used.add(id);

      await setBouncieLink(id, car.imei);
      await sql`
        UPDATE vehicles SET
          name = ${name}::text,
          vin = CASE WHEN ${vin}::text = '' THEN vin ELSE ${vin}::text END,
          year = COALESCE(${year}::int, year),
          make = CASE WHEN ${make}::text = '' THEN make ELSE ${make}::text END,
          model = CASE WHEN ${model}::text = '' THEN model ELSE ${model}::text END,
          updated_at = now()
        WHERE id = ${id}
          AND (name IS DISTINCT FROM ${name}::text
               OR (${vin}::text <> '' AND vin IS DISTINCT FROM ${vin}::text)
               OR (${year}::int IS NOT NULL AND year IS DISTINCT FROM ${year}::int)
               OR (${make}::text <> '' AND make IS DISTINCT FROM ${make}::text)
               OR (${model}::text <> '' AND model IS DISTINCT FROM ${model}::text))
      `;
      if (car.odometer !== null && (await setMileageFromBouncie(id, car.odometer))) result.mileageChanged += 1;
    }
    result.linked = used.size;
    await fillBouncieDriversFromEquipment();
    await pushBouncieDriversToEquipment();
  } catch (error) {
    result.error = error instanceof Error ? error.message : "failed";
    console.error("[bouncie equipment sync]", result.error);
  }
  return result;
}

/**
 * The first time a vehicle is linked: a Bouncie vehicle with nobody assigned
 * takes the Equipment vehicle's driver (one vehicle per person; Track visits
 * stays off). After that, Settings -> Bouncie decides.
 */
async function fillBouncieDriversFromEquipment(): Promise<void> {
  await getSql()`
    UPDATE bouncie_vehicles bv SET staff_id = pick.driver, updated_by = 'Equipment', updated_at = now()
    FROM (
      SELECT DISTINCT ON (v.driver_staff_id) v.driver_staff_id AS driver, v.bouncie_imei AS imei
      FROM vehicles v JOIN staff s ON s.id = v.driver_staff_id
      WHERE v.bouncie_imei IS NOT NULL AND v.driver_staff_id IS NOT NULL AND v.active
      ORDER BY v.driver_staff_id, v.id
    ) pick
    WHERE bv.imei = pick.imei AND bv.staff_id IS NULL AND bv.in_bouncie
      AND NOT EXISTS (SELECT 1 FROM bouncie_vehicles other WHERE other.staff_id = pick.driver)
  `;
}

/** Settings -> Bouncie wins: each linked Equipment vehicle's driver is the person assigned there (nobody = no driver). */
export async function pushBouncieDriversToEquipment(): Promise<void> {
  if (!(await ready())) return;
  await getSql()`
    UPDATE vehicles v SET driver_staff_id = bv.staff_id, updated_at = now()
    FROM bouncie_vehicles bv
    WHERE v.bouncie_imei = bv.imei AND bv.in_bouncie AND v.driver_staff_id IS DISTINCT FROM bv.staff_id
  `;
}

/** The Bouncie vehicles that are no longer in the Bouncie account ("Not on Bouncie anymore"). */
export async function bouncieGoneImeis(): Promise<Set<string>> {
  if (!(await ready())) return new Set();
  const rows = (await getSql()`SELECT imei FROM bouncie_vehicles WHERE NOT in_bouncie`) as { imei: string }[];
  return new Set(rows.map((r) => r.imei));
}
