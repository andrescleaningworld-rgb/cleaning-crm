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
//   checkReminderPins()   one paper on the Pin Board, in Andrés's square, per
//                         reminder (any service: oil, tires, inspection...)
//                         that is due within 500 mi / 30 days (amber) or
//                         overdue (red). Once per time it comes due: the
//                         paper's item_id names the reminder and when it was
//                         last done, and pinOnce never puts the same one up
//                         twice, so a paper taken down stays down. Its words
//                         follow amber -> red.
//   clearReminderPin()    that service logged, or the reminder turned off or
//                         deleted: its paper comes down.

import { getSql } from "@/lib/db";
import { OFFICE_SQUARE } from "@/lib/boardPins";
import { listBoardManagers } from "@/lib/pg/board";
import { pinOnce, takeDownPapers } from "@/lib/pg/auto-pins";
import { bouncieReady, syncFromBouncie } from "@/lib/pg/bouncie";
import { isOilChangeItem, reminderStatus } from "@/lib/vehicleDue";
import { listServiceItems, listVehicles, type VehicleServiceItem } from "@/lib/vehiclesDb";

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

/** The Bouncie vehicle sync (Equipment -> Vehicles from Bouncie), then the reminder papers. */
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
    await checkReminderPins();
  } catch (error) {
    console.error("[vehicle maintenance] reminder pins:", errorText(error));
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

type ReminderItem = Pick<VehicleServiceItem, "id" | "vehicleId" | "name" | "lastDoneMileage" | "lastDoneDate">;

// A reminder's paper ids. The oil change keeps the id it had before (one per
// oil change, by its mileage) so a paper already up is not put up twice.
const oilPrefix = (vehicleId: number) => `oil:${vehicleId}:`;
const reminderPrefix = (itemId: number) => `rem:${itemId}:`;
function paperId(item: ReminderItem): string {
  if (isOilChangeItem(item) && item.lastDoneMileage !== null) return `${oilPrefix(item.vehicleId)}${item.lastDoneMileage}`;
  return `${reminderPrefix(item.id)}${item.lastDoneMileage ?? "-"}:${item.lastDoneDate ?? "-"}`;
}

/** Puts up (once per time it comes due) a paper for each on reminder of each in-use vehicle that is due soon or overdue. Returns how many went up now. */
export async function checkReminderPins(): Promise<number> {
  const vehicles = await listVehicles(false);
  if (vehicles.length === 0) return 0;
  const items = await listServiceItems(vehicles.map((v) => v.id));
  let square: string | null = null;
  let pinned = 0;
  for (const vehicle of vehicles) {
    for (const item of items.filter((i) => i.vehicleId === vehicle.id && i.active)) {
      const status = reminderStatus(item, vehicle.currentMileage);
      if (status.level !== "amber" && status.level !== "red") continue;
      const itemId = paperId(item);
      const title = `${vehicle.name}${vehicle.plate ? ` (${vehicle.plate})` : ""}: ${item.name.toLowerCase()} ${status.level === "red" ? "overdue" : "due soon"}`;
      square ??= await andresSquare();
      const up = await pinOnce({ itemId, title, label: item.name, notes: status.text, href: `/equipment/vehicles/${vehicle.id}`, square });
      if (up) {
        pinned += 1;
        continue;
      }
      // Already there (up or taken down): keep its words current, due soon -> overdue. Never a second paper.
      await getSql()`
        UPDATE handoff_items SET title = ${title.slice(0, 300)}, data = data || jsonb_build_object('notes', ${status.text.slice(0, 600)}::text)
        WHERE kind = 'note' AND item_id = ${itemId} AND (title IS DISTINCT FROM ${title.slice(0, 300)} OR data->>'notes' IS DISTINCT FROM ${status.text.slice(0, 600)}::text)
      `;
    }
  }
  return pinned;
}

/** That service was logged, or the reminder was turned off or deleted: its paper comes down. */
export async function clearReminderPin(item: ReminderItem, why: string): Promise<void> {
  await takeDownPapers(reminderPrefix(item.id), why);
  if (isOilChangeItem(item)) await takeDownPapers(oilPrefix(item.vehicleId), why);
}
