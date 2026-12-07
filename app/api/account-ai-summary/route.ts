// The account page's "Summary" button: Muse's three-part summary of one
// account (lib/museAccountSummary.ts; not the tile counts of lib/pg/account-summary.ts). Staff only: proxy.ts keeps every /api
// path behind the staff login unless it is listed as public, and this one is
// not (it is NOT under /api/muse, which is public for the voice agent). The
// login is checked again here.
//
// GET ?accountId=   { summary: { whyAttention, whatHappenedLast, nextActions } }
//
// Read only: nothing is saved, sent or texted. Every failure is a short
// message for the card; the account page never depends on it.
//
// Called by the floating Muse button (app/components/muse-summary.tsx).
// Cost per call (Muse price: $1.25 per million input tokens, $4.25 per
// million output tokens; thinking counts as output): about 665 in + 860 out
// ≈ $0.0045.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { museOn } from "@/lib/muse";
import { museAccountSummary } from "@/lib/museAccountSummary";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    const accountId = String(request.nextUrl.searchParams.get("accountId") ?? "").trim();
    if (!accountId) return refuse("Which account?", 400);
    if (!museOn()) return refuse("The summary is not turned on yet.", 503);
    const summary = await museAccountSummary(accountId);
    if (!summary) return refuse("The summary did not come back. Try again in a minute.", 502);
    return NextResponse.json({ success: true, summary }, noStore);
  } catch (error) {
    console.error("[account-ai-summary GET]", error instanceof Error ? error.message : error);
    return refuse("The summary did not come back. Try again in a minute.", 500);
  }
}
