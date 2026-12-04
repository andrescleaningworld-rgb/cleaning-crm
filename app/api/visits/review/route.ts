// Visits -> "Vehicle stops to review" (lib/pg/visit-review.ts). Staff only:
// this path falls through to proxy.ts's admin gate, and each call checks too.
//
// GET                                          the auto visits waiting for review (minimum stop time applied)
// POST { action: "dismiss", visitIds, reason, ignoreAccount }  "Not a visit" (one or many); ignoreAccount = never pick up stops there again
//
// "Fill in details" saves through POST /api/visits with reviewVisitId (the Add visit form).

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { dismissVehicleStops, vehicleStopsToReview } from "@/lib/pg/visit-review";

const noStore = { "Cache-Control": "no-store" };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, headers: noStore });

export async function GET(request: NextRequest) {
  if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
  try {
    return NextResponse.json({ success: true, ...(await vehicleStopsToReview()) }, { headers: noStore });
  } catch (error) {
    console.error("[visits review GET]", error instanceof Error ? error.message : "failed");
    return refuse("The vehicle stops did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity) return refuse("Log in first.", 401);
  const by = String(identity.name ?? "").trim() || "Staff";
  let body: { action?: unknown; visitIds?: unknown; reason?: unknown; ignoreAccount?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return refuse("That request was not readable.");
  }
  if (body.action !== "dismiss") return refuse("Unknown action.");
  try {
    const visitIds = Array.isArray(body.visitIds) ? body.visitIds.map((v) => String(v ?? "")) : [];
    // ignoreAccount: "Never pick up stops at this account again" (Settings -> Bouncie -> Ignored places).
    const result = await dismissVehicleStops(visitIds, String(body.reason ?? ""), by, body.ignoreAccount === true);
    return NextResponse.json({ success: true, ...result }, { headers: noStore });
  } catch (error) {
    return refuse(error instanceof Error ? error.message : "That did not work.", 500);
  }
}
