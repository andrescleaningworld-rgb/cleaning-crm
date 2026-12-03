// Where each tracked company vehicle is right now, for the Map page
// (lib/pg/bouncie.ts liveTrackedVehicles). Owner and managers only: this
// path falls through to proxy.ts's admin gate (only /api/bouncie/webhook is
// public), and the role is checked here too. Never used by the sub portal,
// the customer portal, the equipment tablet or the TV board.
//
// Only vehicles with Track visits on and a person assigned. Live position
// only: nothing is stored and no trail is kept. The server keeps the answer
// ~45 s in memory so open Map pages do not call Bouncie each time; the
// browser and the CDN never keep it (no-store).

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { liveTrackedVehicles } from "@/lib/pg/bouncie";

const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (identity?.role !== "owner" && identity?.role !== "manager") {
    return NextResponse.json({ success: false, error: "Only the owner or a manager can see this." }, { status: 403, headers: noStore });
  }
  try {
    const result = await liveTrackedVehicles();
    return NextResponse.json({ success: true, ...result }, { headers: noStore });
  } catch (error) {
    console.error("[bouncie live]", error instanceof Error ? error.message : "failed");
    return NextResponse.json({ success: false, error: "Vehicle positions did not load." }, { status: 500, headers: noStore });
  }
}
