// Admin-only (proxy.ts default admin gate). One vehicle: GET everything the
// vehicle page shows; POST { action } for each button on it:
//   update      — Edit (name, plate, VIN, year/make/model, photo, driver)
//   mileage     — Update mileage (office: sets the number as typed)
//   logService  — Log service (resets the reminder of that type, records mileage)
//   saveReminder — add / edit a reminder: type, every N miles and/or N months,
//                  last done (mileage, date), on/off; applyAll = every vehicle
//   deleteReminder — remove a reminder (its logs keep their history)
//   linkBouncie — link / unlink a Bouncie vehicle (migration 102), then read its mileage
//   retire / restore — active=false/true (no hard delete)
// Each reminder that comes due puts one paper on the Pin Board; logging that
// service, or turning the reminder off / deleting it, takes it down
// (lib/pg/vehicle-maintenance.ts).
// Postgres only (lib/vehiclesDb.ts); no Sheets access here.
import { NextRequest, NextResponse } from "next/server";
import {
  getVehicle,
  listMileageReadings,
  listServiceItems,
  listServiceLogs,
  applyReminderToAll,
  deleteServiceItem,
  logService,
  recordMileage,
  saveServiceItem,
  setBouncieLink,
  setVehicleActive,
  updateVehicle,
} from "@/lib/vehiclesDb";
import { parseDate, parseMileage, parsePositiveInt, parseVehicleInput } from "@/lib/vehicleInput";
import { SERVICE_TYPES, serviceTypeFor, todayInCompanyTz } from "@/lib/vehicleDue";
import { bouncieVehicleChoices } from "@/lib/pg/bouncie";
import { checkReminderPins, clearReminderPin, maintenanceReady, syncBouncieMileage } from "@/lib/pg/vehicle-maintenance";
import { bouncieGoneImeis } from "@/lib/pg/bouncie-equipment";

/** Linked to a vehicle that is still in Bouncie: Bouncie fills its name, year, make, model, VIN, driver and mileage. */
async function onBouncie(vehicle: { bouncieImei: string | null }): Promise<boolean> {
  return Boolean(vehicle.bouncieImei) && !(await bouncieGoneImeis()).has(vehicle.bouncieImei ?? "");
}
import { getAdminIdentity } from "@/lib/adminSession";
import { logActivity } from "@/lib/activityLog";

type RouteContext = { params: Promise<{ id: string }> };

const bad = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

type PinItem = Parameters<typeof clearReminderPin>[0];

/** The reminder papers on the Pin Board: some taken down, then all checked. Never stops the save. */
async function pinsAfter(what: string, clear: { item: PinItem; why: string }[] = []) {
  try {
    for (const { item, why } of clear) await clearReminderPin(item, why);
    await checkReminderPins();
  } catch (error) {
    console.error(`[vehicles] reminder pins after ${what}:`, error instanceof Error ? error.message : "failed");
  }
}

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const id = Number((await params).id);
    const vehicle = Number.isInteger(id) ? await getVehicle(id) : null;
    if (!vehicle) return bad("Vehicle not found.", 404);
    const [items, logs, readings, gone] = await Promise.all([listServiceItems([id]), listServiceLogs(id), listMileageReadings(id), bouncieGoneImeis()]);
    const notOnBouncie = Boolean(vehicle.bouncieImei && gone.has(vehicle.bouncieImei));
    return NextResponse.json({ success: true, vehicle: { ...vehicle, notOnBouncie }, items, logs, readings });
  } catch (error) {
    console.error("[vehicles/[id] GET]", error);
    return bad("Could not load this vehicle.", 500);
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const id = Number((await params).id);
    const vehicle = Number.isInteger(id) ? await getVehicle(id) : null;
    if (!vehicle) return bad("Vehicle not found.", 404);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const actor = await getAdminIdentity(request);
    const actorName = actor?.name || "Office";
    let detail = "";

    if (action === "update") {
      const typed = parseVehicleInput(body);
      if (typeof typed === "string") return bad(typed);
      // On Bouncie: name, year, make, model, VIN and driver come from Bouncie
      // (driver: Settings -> Bouncie). Only the plate and photo are typed here.
      const input = (await onBouncie(vehicle))
        ? { ...typed, name: vehicle.name, year: vehicle.year, make: vehicle.make, model: vehicle.model, vin: vehicle.vin, driverStaffId: vehicle.driverStaffId }
        : typed;
      await updateVehicle(id, input);
      detail = `Edited ${input.name}`;
    } else if (action === "mileage") {
      const mileage = parseMileage(body.mileage);
      if (mileage === null || Number.isNaN(mileage)) return bad("Type the mileage.");
      if (await onBouncie(vehicle)) return bad("This vehicle's mileage comes from Bouncie. Tap Refresh mileage.");
      await recordMileage({ vehicleId: id, mileage, staffId: actor?.staffId ?? null, source: "office", force: true });
      await pinsAfter("mileage");
      detail = `Mileage set to ${mileage}`;
    } else if (action === "logService") {
      const doneOn = parseDate(body.doneOn) ?? todayInCompanyTz();
      const nextDueDate = parseDate(body.nextDueDate);
      const mileage = parseMileage(body.mileage);
      const cost = body.cost === undefined || body.cost === null || String(body.cost).trim() === "" ? null : Number(body.cost);
      if (doneOn === "invalid" || nextDueDate === "invalid") return bad("Date doesn't look right.");
      if (doneOn > todayInCompanyTz()) return bad("The date can't be in the future.");
      if (Number.isNaN(mileage)) return bad("Mileage doesn't look right.");
      if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 1_000_000)) return bad("Cost doesn't look right.");

      // Type = one of the quick-picks. The reminder of that type (on or off) is
      // marked done, which restarts its countdown and takes its paper down.
      const serviceType = String(body.serviceType ?? "").trim();
      if (!(SERVICE_TYPES as readonly string[]).includes(serviceType)) return bad("Tap what was done.");
      const items = await listServiceItems([id]);
      const sameType = items.filter((i) => serviceTypeFor(i.name) === serviceType);
      const matchingItem = sameType.find((i) => i.active) ?? sameType[0] ?? null;
      const notes = String(body.notes ?? "").trim().slice(0, 1000);
      await logService({
        vehicleId: id,
        serviceItemId: matchingItem?.id ?? null,
        doneOn,
        mileage,
        serviceType,
        notes,
        shop: String(body.shop ?? "").trim().slice(0, 200),
        cost: cost === null ? null : Math.round(cost * 100) / 100,
        receiptUrl: String(body.receiptUrl ?? "").trim().slice(0, 500),
        createdBy: actorName,
        nextDueDate: null,
      });
      await pinsAfter("log service", matchingItem ? [{ item: matchingItem, why: `${serviceType} logged` }] : []);
      detail = `Logged service: ${serviceType}${notes ? ` — ${notes}` : ""}`;
    } else if (action === "saveReminder") {
      const name = serviceTypeFor(String(body.name ?? ""));
      if (!name) return bad("Pick the service.");
      const intervalMiles = parsePositiveInt(body.intervalMiles);
      const intervalMonths = parsePositiveInt(body.intervalMonths);
      if (Number.isNaN(intervalMiles) || (intervalMiles !== null && (intervalMiles < 100 || intervalMiles > 100_000))) return bad("Miles must be 100 to 100,000.");
      if (Number.isNaN(intervalMonths) || (intervalMonths !== null && intervalMonths > 120)) return bad("Months must be 1 to 120.");
      if (intervalMiles === null && intervalMonths === null) return bad("Set every how many miles, every how many months, or both.");
      const lastDoneMileage = parseMileage(body.lastDoneMileage);
      const lastDoneDate = parseDate(body.lastDoneDate);
      if (Number.isNaN(lastDoneMileage)) return bad("Last done mileage doesn't look right.");
      if (lastDoneDate === "invalid") return bad("Last done date doesn't look right.");
      if (lastDoneDate && lastDoneDate > todayInCompanyTz()) return bad("The last done date can't be in the future.");
      const active = body.active !== false;

      const items = await listServiceItems([id]);
      const askedId = body.itemId ? Number(body.itemId) : null;
      const existing = askedId !== null ? (items.find((i) => i.id === askedId) ?? null) : null;
      if (askedId !== null && !existing) return bad("That reminder was not found.");
      // One reminder per service on a vehicle: adding one it already has edits that one.
      const target = existing ?? items.find((i) => serviceTypeFor(i.name) === name) ?? null;
      await saveServiceItem(id, target?.id ?? null, { name, intervalMiles, intervalMonths, dueDate: null, lastDoneDate, lastDoneMileage, active });

      const clear: { item: PinItem; why: string }[] = [];
      // Off, or counted from a new "last done": the old paper comes down (a new one goes up if it is still due).
      if (target && (!active || target.lastDoneMileage !== lastDoneMileage || target.lastDoneDate !== lastDoneDate)) {
        clear.push({ item: target, why: active ? "Reminder changed" : "Reminder turned off" });
      }
      let applied = 0;
      if (body.applyAll === true) {
        const touched = await applyReminderToAll({ name, intervalMiles, intervalMonths, active });
        applied = new Set(touched).size;
        if (!active) {
          for (const item of (await listServiceItems([...new Set(touched)])).filter((i) => serviceTypeFor(i.name) === name)) clear.push({ item, why: "Reminder turned off" });
        }
      }
      await pinsAfter("save reminder", clear);
      const schedule = [intervalMiles ? `every ${intervalMiles} mi` : "", intervalMonths ? `every ${intervalMonths} months` : ""].filter(Boolean).join(" or ");
      detail = `Reminder ${name} ${schedule}, ${active ? "on" : "off"}${applied ? ` (applied to ${applied} vehicles)` : ""}`;
    } else if (action === "deleteReminder") {
      const itemId = Number(body.itemId);
      const item = (await listServiceItems([id])).find((i) => i.id === itemId) ?? null;
      if (!item) return bad("That reminder was not found.");
      await clearReminderPin(item, "Reminder deleted").catch(() => null);
      await deleteServiceItem(id, itemId);
      detail = `Deleted reminder ${item.name}`;
    } else if (action === "linkBouncie") {
      if (!(await maintenanceReady())) return bad("Bouncie mileage is not turned on here yet (migration 102).");
      const imei = String(body.imei ?? "").trim();
      if (imei && !(await bouncieVehicleChoices()).some((choice) => choice.imei === imei && choice.inBouncie)) return bad("That Bouncie vehicle was not found.");
      await setBouncieLink(id, imei || null);
      // Its mileage right away (best effort: the daily check does it too).
      if (imei) await syncBouncieMileage().catch(() => null);
      detail = imei ? "Linked to Bouncie" : "Unlinked from Bouncie";
    } else if (action === "retire" || action === "restore") {
      await setVehicleActive(id, action === "restore");
      if (action === "retire") await pinsAfter("retire", (await listServiceItems([id])).map((item) => ({ item, why: "Vehicle retired" })));
      detail = action === "retire" ? "Retired" : "Restored";
    } else {
      return bad("Unknown action.");
    }

    if (actor?.accountId) {
      await logActivity({
        actorAccountId: actor.accountId,
        actorRole: actor.role ?? "manager",
        actorName,
        action: "update",
        entityType: "vehicle",
        entityId: String(id),
        detail: `${vehicle.name}: ${detail}`,
      });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[vehicles/[id] POST]", error);
    return bad("Could not save. Try again.", 500);
  }
}
