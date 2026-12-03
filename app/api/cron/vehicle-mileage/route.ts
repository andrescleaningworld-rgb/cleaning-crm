// Public path (proxy.ts PUBLIC_PATHS "/api/cron"): self-gated on CRON_SECRET
// like the other cron routes. Scheduled in vercel.json once a day.
// Every linked Equipment vehicle's mileage from Bouncie's odometer (only the
// odometer, never a location), then the oil change papers on the Pin Board
// (lib/pg/vehicle-maintenance.ts). Does nothing before migrations 101 + 102
// or while Bouncie is not connected; the oil papers are still checked.
import { NextRequest, NextResponse } from "next/server";
import { maintenanceReady, syncBouncieMileage } from "@/lib/pg/vehicle-maintenance";

export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ success: false, error: "Unauthorized." }, { status: 401 });
  }
  try {
    if (!(await maintenanceReady())) return NextResponse.json({ success: true, skipped: "Migration 102 is not on this database." });
    // Also checks the oil change papers, even when Bouncie could not be read.
    const result = await syncBouncieMileage();
    if (result.error) console.error("[cron vehicle-mileage]", result.error);
    return NextResponse.json({ success: !result.error, result });
  } catch (error) {
    console.error("[cron vehicle-mileage]", error instanceof Error ? error.message : "failed");
    return NextResponse.json({ success: false, error: "The vehicle mileage check failed." }, { status: 500 });
  }
}
