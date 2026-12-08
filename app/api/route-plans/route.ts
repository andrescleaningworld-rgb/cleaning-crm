// "Plan my route" (one day) and "Plan my week" (app/routes/week-editor.tsx,
// opened from Visits, Routes and the Map; lib/pg/route-plans.ts, migration 107). Managers
// and the owner only: proxy.ts keeps every /api path behind the staff login
// unless it is listed as public, and this one is not (NOT under /api/muse).
// Checked again here.
//
// GET                                   { plans } saved plans, newest week first
// POST { action: "plan", weekStart, dates, stopsPerDay, notVisitedDays, manager, lat?, lng?, startAccountId?, exceptId? }
//      { start, startNote, days: [{ date, stops }], dueCount, noPoint: [{ accountId, name, address, lastVisit }], alreadyPlanned }   nothing saved
//      Start: start = the plan's own (Plan again); lat/lng = your location; startAccountId = an account you picked;
//      neither = the office (Settings -> Bouncie), or Hackensack's centre
//      while the office has no map point (startNote says so).
//      Most overdue accounts first, each day one area (lib/routePlan.ts planWeek).
//      exceptId: re-planning that saved plan (its own stops are not "already planned").
// POST { action: "create", weekStart, manager, start, notVisitedDays, stopsPerDay, onCalendar, days: [{ date, accountIds }] }
//      { plan, calendarFailed }
//
// Read only toward the rest of the CRM: no visits, no account changes. No Muse.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getOffice } from "@/lib/pg/bouncie-ignore";
import { dueAccounts, stopForAccount } from "@/lib/pg/route-plan";
import { accountsPlannedForWeek, cleanDays, createRoutePlan, listRoutePlans, routePlansReady } from "@/lib/pg/route-plans";
import { HACKENSACK_CENTRE, MAX_STOPS, planWeek, type RouteStart } from "@/lib/routePlan";
import { easternToday } from "@/lib/subInsurance";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });
const NOT_READY = "Saved routes are not turned on here yet (migration 107).";

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const whole = (value: unknown, fallback: number, min: number, max: number) => {
  const n = Math.round(Number(value));
  return value !== null && value !== undefined && value !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const point = (lat: unknown, lng: unknown) => {
  const a = Number(lat);
  const b = Number(lng);
  return lat !== undefined && lat !== null && lat !== "" && lng !== undefined && lng !== null && lng !== "" && Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0)
    ? { lat: a, lng: b }
    : null;
};

async function whoCanPlan(request: NextRequest): Promise<string | null> {
  const identity = await getAdminIdentity(request);
  if (identity?.role !== "manager" && identity?.role !== "owner") return null;
  return (identity.name || identity.role).slice(0, 80);
}

export async function GET(request: NextRequest) {
  try {
    if (!(await whoCanPlan(request))) return refuse("Log in first. Managers and the owner only.", 401);
    if (!(await routePlansReady())) return refuse(NOT_READY, 503);
    return NextResponse.json({ success: true, plans: await listRoutePlans() }, noStore);
  } catch (error) {
    console.error("[route-plans GET]", error instanceof Error ? error.message : error);
    return refuse("The saved routes did not load. Try again in a minute.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const by = await whoCanPlan(request);
    if (!by) return refuse("Log in first. Managers and the owner only.", 401);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (!isDay(body.weekStart)) return refuse("Which week?", 400);
    const weekStart = body.weekStart;
    const manager = String(body.manager ?? "").trim().slice(0, 80);
    const stopsPerDay = whole(body.stopsPerDay, 6, 1, MAX_STOPS);
    const notVisitedDays = whole(body.notVisitedDays, 30, 0, 3650);

    if (body.action === "plan") {
      const dates = [...new Set((Array.isArray(body.dates) ? body.dates : []).filter(isDay))].sort().slice(0, 7);
      if (!dates.length) return refuse("Pick at least one day.", 400);
      let start: RouteStart | null = null;
      let startNote = "";
      const here = point(body.lat, body.lng);
      const startAccountId = String(body.startAccountId ?? "").trim().slice(0, 80);
      // "Plan again": the plan's own start (your location then, or the account picked then).
      const kept = (body.start ?? null) as Record<string, unknown> | null;
      const keptAt = kept ? point(kept.lat, kept.lng) : null;
      if (kept && keptAt) start = { label: String(kept.label ?? "").trim().slice(0, 120) || "Your location", address: String(kept.address ?? "").trim().slice(0, 200), ...keptAt };
      else if (here) start = { label: "Your location", address: "", ...here };
      else if (startAccountId) {
        const from = await stopForAccount(startAccountId);
        if (!from) return refuse("That account has no map point (or is not active). Pick another start.", 400);
        start = { label: from.name, address: from.address, lat: from.lat, lng: from.lng };
      } else {
        const office = await getOffice();
        if (office && office.lat !== null && office.lon !== null) start = { label: "Office", address: office.address, lat: office.lat, lng: office.lon };
        else {
          start = { label: "Hackensack", address: "Hackensack, NJ", ...HACKENSACK_CENTRE };
          startNote = "The office isn't on the map yet, so the route starts from Hackensack's centre. Fix it once in Settings → Bouncie → Find on map.";
        }
      }
      const exceptId = whole(body.exceptId, 0, 0, Number.MAX_SAFE_INTEGER) || null;
      const [{ due, noPoint }, planned] = await Promise.all([
        dueAccounts({ manager, days: notVisitedDays, today: easternToday() }),
        (async () => ((await routePlansReady()) ? accountsPlannedForWeek(weekStart, exceptId) : new Set<string>()))(),
      ]);
      const open = due.filter((stop) => !planned.has(stop.accountId));
      const groups = planWeek(start, open, dates.length, stopsPerDay);
      const days = dates.map((date, index) => ({ date, stops: groups[index] ?? [] }));
      return NextResponse.json({ success: true, start, startNote, days, dueCount: due.length, noPoint, alreadyPlanned: due.length - open.length }, noStore);
    }

    if (body.action === "create") {
      if (!(await routePlansReady())) return refuse(NOT_READY, 503);
      const startIn = (body.start ?? {}) as Record<string, unknown>;
      const at = point(startIn.lat, startIn.lng);
      if (!at) return refuse("Where does the route start?", 400);
      // "Office", "Your location", "Hackensack" or the picked account's name.
      const label = String(startIn.label ?? "").trim().slice(0, 120) || "Office";
      const days = cleanDays(body.days);
      if (!days.length) return refuse("Pick at least one day.", 400);
      const { plan, calendarFailed } = await createRoutePlan(
        {
          weekStart,
          manager,
          start: { label, address: String(startIn.address ?? "").trim().slice(0, 200), ...at },
          notVisitedDays,
          stopsPerDay,
          onCalendar: body.onCalendar === true,
          days,
        },
        by
      );
      return NextResponse.json({ success: true, plan, calendarFailed }, noStore);
    }

    return refuse("Plan or save?", 400);
  } catch (error) {
    console.error("[route-plans POST]", error instanceof Error ? error.message : error);
    return refuse("That did not work. Try again in a minute.", 500);
  }
}
