// "Plan my route" (app/components/route-planner.tsx): the due accounts near
// each other, in driving order. Staff only: proxy.ts keeps every /api path
// behind the staff login unless it is listed as public, and this one is not
// (it is NOT under /api/muse). The login is checked again here; managers and
// the owner only, like the last visit dates it reads.
//
// GET ?manager=&stops=6&days=30&lat=&lng=   { start, stops, dueCount, noPoint }
//     lat/lng = your location; left out = the office (Bouncie settings).
// GET ?account=<id>                          { stop } for "+ Add stop"
//
// Read only: nothing is saved, and no visit is created (Bouncie logs the
// real stops). No Muse here: the "what to check" lines are ./notes.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getOffice } from "@/lib/pg/bouncie-ignore";
import { dueAccounts, stopForAccount } from "@/lib/pg/route-plan";
import { MAX_STOPS, pickStops, type RouteStart } from "@/lib/routePlan";
import { easternToday } from "@/lib/subInsurance";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

const whole = (value: string | null, fallback: number, min: number, max: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== null && value !== "" ? Math.min(max, Math.max(min, n)) : fallback;
};

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (identity?.role !== "manager" && identity?.role !== "owner") return refuse("Log in first.", 401);
    const params = request.nextUrl.searchParams;

    const accountId = String(params.get("account") ?? "").trim();
    if (accountId) {
      const stop = await stopForAccount(accountId);
      if (!stop) return refuse("That account is not active or has no map point yet.", 404);
      return NextResponse.json({ success: true, stop }, noStore);
    }

    const lat = Number(params.get("lat"));
    const lng = Number(params.get("lng"));
    let start: RouteStart | null = null;
    if (params.get("lat") && params.get("lng") && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      start = { label: "Your location", address: "", lat, lng };
    } else {
      const office = await getOffice();
      if (office?.lat !== null && office?.lat !== undefined && office.lon !== null) {
        start = { label: "Office", address: office.address, lat: office.lat, lng: office.lon };
      }
    }
    if (!start) return refuse("The office has no map point yet (Settings → Bouncie). Use your location instead.", 400);

    const stops = whole(params.get("stops"), 6, 1, MAX_STOPS);
    const days = whole(params.get("days"), 30, 0, 3650);
    const manager = String(params.get("manager") ?? "").trim().slice(0, 80);
    const { due, noPoint } = await dueAccounts({ manager, days, today: easternToday() });
    return NextResponse.json({ success: true, start, stops: pickStops(start, due, stops), dueCount: due.length, noPoint }, noStore);
  } catch (error) {
    console.error("[route-plan GET]", error instanceof Error ? error.message : error);
    return refuse("The route did not load. Try again in a minute.", 500);
  }
}
