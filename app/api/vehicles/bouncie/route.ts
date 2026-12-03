// Equipment -> Vehicles and Bouncie (lib/pg/vehicle-maintenance.ts). Owner
// and managers only: proxy.ts's admin gate, and the role is checked here too.
// Never used by the equipment tablet, subs or customers.
//
// GET                                   ready, connected, the Bouncie vehicles to link (names only)
// POST { action: "refresh", vehicleId? }  the Bouncie sync now (Equipment vehicles + mileage); vehicleId = that one's mileage back

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { bouncieStatus, bouncieVehicleChoices, bouncieReady } from "@/lib/pg/bouncie";
import { maintenanceReady, syncBouncieMileage } from "@/lib/pg/vehicle-maintenance";
import { getVehicle } from "@/lib/vehiclesDb";

export const maxDuration = 60;

const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

async function officeOnly(request: NextRequest): Promise<boolean> {
  const identity = await getAdminIdentity(request);
  return identity?.role === "owner" || identity?.role === "manager";
}

export async function GET(request: NextRequest) {
  if (!(await officeOnly(request))) return refuse("Only the owner or a manager can see this.", 403);
  try {
    const ready = (await maintenanceReady()) && (await bouncieReady());
    if (!ready) return NextResponse.json({ success: true, ready: false, connected: false, choices: [] }, { headers: { "Cache-Control": "no-store" } });
    const [status, choices] = await Promise.all([bouncieStatus(), bouncieVehicleChoices()]);
    return NextResponse.json({ success: true, ready: true, connected: status.connected, choices }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[vehicles/bouncie GET]", error instanceof Error ? error.message : "failed");
    return refuse("Could not load the Bouncie vehicles.", 500);
  }
}

export async function POST(request: NextRequest) {
  if (!(await officeOnly(request))) return refuse("Only the owner or a manager can do this.", 403);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.action !== "refresh") return refuse("Unknown action.");
  try {
    const vehicleId = body.vehicleId === undefined || body.vehicleId === null ? undefined : Number(body.vehicleId);
    if (vehicleId !== undefined && !Number.isInteger(vehicleId)) return refuse("Vehicle not found.", 404);
    const result = await syncBouncieMileage();
    if (result.error) return refuse(result.error);
    const mileage = vehicleId !== undefined ? ((await getVehicle(vehicleId))?.currentMileage ?? null) : null;
    return NextResponse.json({ success: true, ...result, mileage });
  } catch (error) {
    console.error("[vehicles/bouncie POST]", error instanceof Error ? error.message : "failed");
    return refuse("Bouncie mileage did not load. Try again.", 500);
  }
}
