// "What to check" lines for a planned route (lib/museRouteNotes.ts). Asked for
// only when the planner's "What to check" button is tapped. Staff only:
// proxy.ts keeps every /api path behind the staff login unless it is listed
// as public, and this one is not (NOT under /api/muse). Checked again here.
//
// POST { accountIds: string[] } (10 at most)   { notes: { [accountId]: line } }
//
// Cost per tap: see lib/museRouteNotes.ts (about $0.011 for 6 stops).
// Read only: nothing is saved, sent or texted.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { museOn } from "@/lib/muse";
import { MAX_NOTE_STOPS, museRouteNotes } from "@/lib/museRouteNotes";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (identity?.role !== "manager" && identity?.role !== "owner") return refuse("Log in first.", 401);
    const body = (await request.json().catch(() => ({}))) as { accountIds?: unknown };
    const accountIds = Array.isArray(body.accountIds) ? body.accountIds.map((id) => String(id ?? "").trim()).filter(Boolean) : [];
    if (!accountIds.length) return refuse("Which stops?", 400);
    if (accountIds.length > MAX_NOTE_STOPS) return refuse(`Up to ${MAX_NOTE_STOPS} stops at a time.`, 400);
    if (!museOn()) return refuse("Muse is not turned on yet.", 503);
    const notes = await museRouteNotes(accountIds);
    if (!notes) return refuse("Muse did not answer. Try again in a minute.", 502);
    return NextResponse.json({ success: true, notes }, noStore);
  } catch (error) {
    console.error("[route-plan notes POST]", error instanceof Error ? error.message : error);
    return refuse("Muse did not answer. Try again in a minute.", 500);
  }
}
