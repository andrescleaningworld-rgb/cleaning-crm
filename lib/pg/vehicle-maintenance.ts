// Equipment -> Vehicles maintenance with Bouncie (migration 102). Server only,
// office only (owner + managers): nothing here goes to the equipment tablet,
// a sub or a customer.
//
//   syncBouncieMileage()  each linked vehicle's mileage from Bouncie's odometer
//                         (daily cron + Refresh). All linked vehicles, whether
//                         or not Track visits is on. Only the odometer: never
//                         a location. Mileage only goes up from Bouncie.
//   checkOilPins()        the oil change paper on the Pin Board, in Andrés's
//                         square, when a vehicle's oil change is due within
//                         500 mi (amber) or overdue (red). Once per oil change:
//                         its item_id is "oil:<vehicle>:<mileage of the last
//                         oil change>", and pinOnce never puts the same one up
//                         twice, so a paper taken down stays down.
//   clearOilPin()         logging an oil change takes the paper down.

import { getSql } from "@/lib/db";
import { OFFICE_SQUARE } from "@/lib/boardPins";
import { listBoardManagers } from "@/lib/pg/board";
import { pinOnce, takeDownPapers, updatePaperNotes } from "@/lib/pg/auto-pins";
import { bouncieOdometers, bouncieReady } from "@/lib/pg/bouncie";
import { isOilChangeItem, oilStatus } from "@/lib/vehicleDue";
import { listServiceItems, listVehicles, recordMileage } from "@/lib/vehiclesDb";

const errorText = (error: unknown) => (error instanceof Error ? error.message : "failed");

let readyCache = false;

/** True once migration 102 is on this database (vehicles.bouncie_imei). */
export async function maintenanceReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles' AND column_name = 'bouncie_imei') AS ok
    `) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

export type MileageSyncResult = {
  /** Linked vehicles looked at. */
  linked: number;
  /** Vehicles whose mileage went up. */
  updated: number;
  /** "" when it worked, else why not. */
  error: string;
};

/** Reads Bouncie's odometers into every linked, in-use vehicle (or just `vehicleId`), then checks the oil change papers. */
export async function syncBouncieMileage(vehicleId?: number): Promise<MileageSyncResult> {
  const result: MileageSyncResult = { linked: 0, updated: 0, error: "" };
  if (!(await maintenanceReady())) return { ...result, error: "Bouncie mileage is not turned on here yet (migration 102)." };
  try {
    const vehicles = (await listVehicles(false)).filter((v) => v.bouncieImei && (vehicleId === undefined || v.id === vehicleId));
    result.linked = vehicles.length;
    if (vehicles.length > 0) {
      const odometers = (await bouncieReady()) ? await bouncieOdometers() : null;
      if (!odometers) {
        result.error = "Bouncie is not connected (Settings -> Bouncie).";
      } else {
        for (const vehicle of vehicles) {
          const odometer = odometers.get(vehicle.bouncieImei ?? "");
          // Only up: a lower Bouncie number is not saved (Update mileage can still correct a typo).
          if (odometer === undefined || (vehicle.currentMileage !== null && odometer <= vehicle.currentMileage)) continue;
          await recordMileage({ vehicleId: vehicle.id, mileage: odometer, staffId: null, source: "bouncie" });
          result.updated += 1;
        }
      }
    }
  } catch (error) {
    result.error = errorText(error);
  }
  // Always, even when Bouncie could not be read: typed-in mileage counts too.
  try {
    await checkOilPins();
  } catch (error) {
    console.error("[vehicle maintenance] oil pins:", errorText(error));
  }
  return result;
}

/** Andrés's square on the Pin Board (the active manager whose first name is Andres, accents aside); the Office square if there is none. */
async function andresSquare(): Promise<string> {
  const plain = (text: string) =>
    text
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");
  const managers = await listBoardManagers().catch(() => []);
  return managers.find((manager) => plain(manager.name).split(/\s+/)[0] === "andres")?.id ?? OFFICE_SQUARE;
}

const paperPrefix = (vehicleId: number) => `oil:${vehicleId}:`;

/** Puts up (once per oil change) the paper for each in-use vehicle whose oil change is due soon or overdue. Returns how many went up now. */
export async function checkOilPins(): Promise<number> {
  const vehicles = await listVehicles(false);
  if (vehicles.length === 0) return 0;
  const items = await listServiceItems(vehicles.map((v) => v.id));
  let square: string | null = null;
  let pinned = 0;
  for (const vehicle of vehicles) {
    const oil = items.find((item) => item.vehicleId === vehicle.id && item.active && isOilChangeItem(item));
    if (!oil || oil.lastDoneMileage === null) continue;
    const status = oilStatus(oil, vehicle.currentMileage);
    if (status.level !== "amber" && status.level !== "red") continue;
    const itemId = `${paperPrefix(vehicle.id)}${oil.lastDoneMileage}`;
    const title = `${vehicle.name}${vehicle.plate ? ` (${vehicle.plate})` : ""}: oil change ${status.level === "red" ? "overdue" : "due soon"}`;
    square ??= await andresSquare();
    const up = await pinOnce({ itemId, title, label: "Oil change", notes: status.text, href: `/equipment/vehicles/${vehicle.id}`, square });
    if (up) pinned += 1;
    // Already there: keep its line current (due soon -> overdue). Never a second paper.
    else await updatePaperNotes(itemId, status.text);
  }
  return pinned;
}

/** An oil change was logged: the vehicle's oil change paper comes down. */
export async function clearOilPin(vehicleId: number): Promise<void> {
  await takeDownPapers(paperPrefix(vehicleId), "Oil change logged");
}
