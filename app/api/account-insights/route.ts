// Customer insights for one account (lib/ava/insights.ts): the account page's
// "Customer insights" card. Staff only (proxy.ts keeps /api behind the staff
// login; checked here too). Never used by the customer or sub portal.
// Extra-job spend only for the owner.
//
// GET ?accountId=   { insights }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { accountInsights } from "@/lib/ava/insights";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, ...noStore });
    const accountId = request.nextUrl.searchParams.get("accountId")?.trim() ?? "";
    if (!accountId) return NextResponse.json({ success: false, error: "Pick an account." }, { status: 400, ...noStore });
    const found = await accountInsights([accountId], { withMoney: identity.role === "owner" });
    const insights = found.get(accountId) ?? null;
    if (!insights) return NextResponse.json({ success: false, error: "No such account." }, { status: 404, ...noStore });
    return NextResponse.json({ success: true, insights }, noStore);
  } catch (error) {
    console.error("[account-insights GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "It did not load. Try again." }, { status: 500, ...noStore });
  }
}
