// One saved week plan (app/routes/[id]; lib/pg/route-plans.ts). Managers and
// the owner only: behind the staff login in proxy.ts (NOT under /api/muse),
// checked again here.
//
// GET                                   { plan, stops } stops fresh from the accounts, by ID
// PUT  { days: [{ date, accountIds }], onCalendar, baseVersion }
//      { plan, stops, calendarFailed } or 409 { updatedBy, updatedAt } when someone saved first
// POST { action: "archive" }            hides it (never deleted); its calendar events go
//
// Read only toward the rest of the CRM: no visits, no account changes.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { archiveRoutePlan, getRoutePlan, routePlansReady, saveRoutePlan, stopsOfPlan } from "@/lib/pg/route-plans";

type RouteContext = { params: Promise<{ id: string }> };

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status, ...noStore });

async function open(request: NextRequest, context: RouteContext): Promise<{ by: string; id: number } | NextResponse> {
  const identity = await getAdminIdentity(request);
  if (identity?.role !== "manager" && identity?.role !== "owner") return refuse("Log in first. Managers and the owner only.", 401);
  if (!(await routePlansReady())) return refuse("Saved routes are not turned on here yet (migration 107).", 503);
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return refuse("Which plan?", 400);
  return { by: (identity.name || identity.role).slice(0, 80), id };
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const who = await open(request, context);
    if (who instanceof NextResponse) return who;
    const plan = await getRoutePlan(who.id);
    if (!plan) return refuse("That plan is not here (archived?).", 404);
    return NextResponse.json({ success: true, plan, stops: await stopsOfPlan(plan) }, noStore);
  } catch (error) {
    console.error("[route-plans/[id] GET]", error instanceof Error ? error.message : error);
    return refuse("The plan did not load. Try again in a minute.", 500);
  }
}

export async function PUT(request: NextRequest, context: RouteContext) {
  try {
    const who = await open(request, context);
    if (who instanceof NextResponse) return who;
    const body = (await request.json().catch(() => ({}))) as { days?: unknown; onCalendar?: unknown; baseVersion?: unknown };
    const baseVersion = String(body.baseVersion ?? "");
    if (!baseVersion) return refuse("Reload the plan and try again.", 400);
    const result = await saveRoutePlan(who.id, { days: (body.days ?? []) as never, onCalendar: body.onCalendar === true, baseVersion }, who.by);
    if (result.kind === "missing") return refuse("That plan is not here (archived?).", 404);
    if (result.kind === "conflict") return refuse("Someone saved this plan after you opened it.", 409, { updatedBy: result.updatedBy, updatedAt: result.updatedAt });
    return NextResponse.json({ success: true, plan: result.plan, stops: await stopsOfPlan(result.plan), calendarFailed: result.calendarFailed }, noStore);
  } catch (error) {
    console.error("[route-plans/[id] PUT]", error instanceof Error ? error.message : error);
    return refuse("The plan did not save. Try again in a minute.", 500);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const who = await open(request, context);
    if (who instanceof NextResponse) return who;
    const body = (await request.json().catch(() => ({}))) as { action?: unknown };
    if (body.action !== "archive") return refuse("Archive?", 400);
    const result = await archiveRoutePlan(who.id, who.by);
    if (!result.archived) return refuse("That plan is not here (archived?).", 404);
    return NextResponse.json({ success: true, calendarFailed: result.calendarFailed }, noStore);
  } catch (error) {
    console.error("[route-plans/[id] POST]", error instanceof Error ? error.message : error);
    return refuse("The plan was not archived. Try again in a minute.", 500);
  }
}
