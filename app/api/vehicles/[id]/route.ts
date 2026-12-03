// Admin-only (proxy.ts default admin gate). One vehicle: GET everything the
// vehicle page shows; POST { action } for each button on it:
//   update      — Edit (name, plate, VIN, year/make/model, photo, driver)
//   mileage     — Update mileage (office: sets the number as typed)
//   logService  — Log service (marks the item done, records mileage)
//   saveItem    — add / edit a service item (itemId omitted = add)
//   oilInterval — the oil change reminder: every N miles (+ the last one's mileage)
//   linkBouncie — link / unlink a Bouncie vehicle (migration 102), then read its mileage
//   retire / restore — active=false/true (no hard delete)
// Only oil changes remind (by mileage); every other service is just logged.
// An oil change logged takes its Pin Board paper down (lib/pg/vehicle-maintenance.ts).
// Postgres only (lib/vehiclesDb.ts); no Sheets access here.
import { NextRequest, NextResponse } from "next/server";
import {
  getVehicle,
  listMileageReadings,
  listServiceItems,
  listServiceLogs,
  logService,
  recordMileage,
  saveServiceItem,
  setBouncieLink,
  setVehicleActive,
  updateVehicle,
} from "@/lib/vehiclesDb";
import { parseDate, parseMileage, parsePositiveInt, parseServiceItemInput, parseVehicleInput } from "@/lib/vehicleInput";
import { DEFAULT_OIL_MILES, OIL_CHANGE, SERVICE_TYPES, isOilChangeItem, todayInCompanyTz } from "@/lib/vehicleDue";
import { bouncieVehicleChoices } from "@/lib/pg/bouncie";
import { checkOilPins, clearOilPin, maintenanceReady, syncBouncieMileage } from "@/lib/pg/vehicle-maintenance";
import { bouncieGoneImeis } from "@/lib/pg/bouncie-equipment";

/** Linked to a vehicle that is still in Bouncie: Bouncie fills its name, year, make, model, VIN, driver and mileage. */
async function onBouncie(vehicle: { bouncieImei: string | null }): Promise<boolean> {
  return Boolean(vehicle.bouncieImei) && !(await bouncieGoneImeis()).has(vehicle.bouncieImei ?? "");
}
import { getAdminIdentity } from "@/lib/adminSession";
import { logActivity } from "@/lib/activityLog";

type RouteContext = { params: Promise<{ id: string }> };

const bad = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

/** The oil change paper on the Pin Board: checked after anything that moves the countdown. Never stops the save. */
async function oilPinsAfter(what: string, clearVehicleId?: number) {
  try {
    if (clearVehicleId !== undefined) await clearOilPin(clearVehicleId);
    await checkOilPins();
  } catch (error) {
    console.error(`[vehicles] oil pins after ${what}:`, error instanceof Error ? error.message : "failed");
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
      await oilPinsAfter("mileage");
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

      // Type = one of the quick-picks. Only "Oil change" has a reminder: logging
      // it marks the reminder done, which restarts its countdown. The rest are just logged.
      const serviceType = String(body.serviceType ?? "").trim();
      if (!(SERVICE_TYPES as readonly string[]).includes(serviceType)) return bad("Tap what was done.");
      const isOil = serviceType === OIL_CHANGE;
      const items = await listServiceItems([id]);
      const matchingItem = isOil ? (items.find((i) => i.active && isOilChangeItem(i)) ?? null) : null;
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
        nextDueDate: isOil ? null : nextDueDate,
      });
      await oilPinsAfter("log service", isOil ? id : undefined);
      detail = `Logged service: ${serviceType}${notes ? ` — ${notes}` : ""}`;
    } else if (action === "saveItem") {
      const input = parseServiceItemInput(body);
      if (typeof input === "string") return bad(input);
      const itemId = body.itemId ? Number(body.itemId) : null;
      await saveServiceItem(id, itemId, input);
      detail = `${itemId ? "Edited" : "Added"} service item: ${input.name}`;
    } else if (action === "oilInterval") {
      // The oil change reminder: every N miles (mileage only), and where the countdown starts.
      const intervalMiles = parsePositiveInt(body.intervalMiles);
      const lastDoneMileage = parseMileage(body.lastDoneMileage);
      if (intervalMiles === null || Number.isNaN(intervalMiles) || intervalMiles < 500 || intervalMiles > 50_000) return bad("Type the miles between oil changes (500 to 50,000).");
      if (Number.isNaN(lastDoneMileage)) return bad("Mileage doesn't look right.");
      const oil = (await listServiceItems([id])).find((i) => isOilChangeItem(i)) ?? null;
      await saveServiceItem(id, oil?.id ?? null, {
        name: OIL_CHANGE,
        intervalMiles,
        intervalMonths: null,
        dueDate: null,
        lastDoneDate: oil?.lastDoneDate ?? null,
        lastDoneMileage: lastDoneMileage ?? oil?.lastDoneMileage ?? null,
        active: true,
      });
      await oilPinsAfter("oil interval");
      detail = `Oil change every ${intervalMiles} mi${intervalMiles === DEFAULT_OIL_MILES ? " (default)" : ""}`;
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
      if (action === "retire") await oilPinsAfter("retire", id);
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
