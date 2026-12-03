// Equipment -> Vehicles maintenance with Bouncie (migration 102). Server only,
// office only (owner + managers): nothing here goes to the equipment tablet,
// a sub or a customer.
//
//   syncBouncieMileage()  the Bouncie vehicle sync (daily cron + Refresh): fills
//                         Equipment -> Vehicles from Bouncie, including the
//                         mileage, which is Bouncie's odometer up or down
//                         (lib/pg/bouncie-equipment.ts). All Bouncie vehicles,
//                         whether or not Track visits is on. Only the
//                         odometer: never a location.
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
import { bouncieReady, syncFromBouncie } from "@/lib/pg/bouncie";
import { isOilChangeItem, oilStatus } from "@/lib/vehicleDue";
import { listServiceItems, listVehicles } from "@/lib/vehiclesDb";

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
  /** Equipment vehicles linked to Bouncie. */
  linked: number;
  /** Equipment vehicles made from Bouncie this time. */
  created: number;
  /** Vehicles whose mileage changed (up or down). */
  updated: number;
  /** "" when it worked, else why not. */
  error: string;
};

/** The Bouncie vehicle sync (Equipment -> Vehicles from Bouncie), then the oil change papers. */
export async function syncBouncieMileage(): Promise<MileageSyncResult> {
  const result: MileageSyncResult = { linked: 0, created: 0, updated: 0, error: "" };
  if (!(await maintenanceReady())) return { ...result, error: "Bouncie mileage is not turned on here yet (migration 102)." };
  try {
    const synced = (await bouncieReady()) ? await syncFromBouncie() : null;
    if (!synced) {
      result.error = "Bouncie is not connected (Settings -> Bouncie).";
    } else {
      result.linked = synced.equipment.linked;
      result.created = synced.equipment.created;
      result.updated = synced.equipment.mileageChanged;
      result.error = synced.equipment.error;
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
