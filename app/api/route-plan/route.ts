// One account as a route stop, for the route planner's "+ Add stop"
// (app/routes/week-editor.tsx). Planning itself is app/api/route-plans.
// Staff only: proxy.ts keeps every /api path behind the staff login unless it
// is listed as public, and this one is not (it is NOT under /api/muse). The
// login is checked again here; managers and the owner only, like the last
// visit dates it reads.
//
// GET ?account=<id>   { stop }   404 when it is not active or has no map point
//
// Read only: nothing is saved, and no visit is created (Bouncie logs the real stops).

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { stopForAccount } from "@/lib/pg/route-plan";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (identity?.role !== "manager" && identity?.role !== "owner") return refuse("Log in first.", 401);
    const accountId = String(request.nextUrl.searchParams.get("account") ?? "").trim();
    if (!accountId) return refuse("Which account?", 400);
    const stop = await stopForAccount(accountId);
    if (!stop) return refuse("That account is not active or has no map point yet.", 404);
    return NextResponse.json({ success: true, stop }, noStore);
  } catch (error) {
    console.error("[route-plan GET]", error instanceof Error ? error.message : error);
    return refuse("That account did not load. Try again in a minute.", 500);
  }
}
