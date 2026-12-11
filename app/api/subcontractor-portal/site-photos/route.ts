// The sub portal's "Site photos" for one account: the setup wizard's photos
// the office did not hide from the team, only while the account is this sub's.
// Identity comes from the sub_session cookie, never from the page. No file
// addresses: each photo loads through ./[id] (the login is checked again).
//
// GET ?accountId=   { photos: [{ id, label }] }

import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { subSessionOptions, type SubSessionData } from "@/lib/subSession";
import { listSitePhotosForSub } from "@/lib/pg/site-photos";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  try {
    const session = await getIronSession<SubSessionData>(request, NextResponse.json({}), subSessionOptions());
    const email = session.subcontractorEmail?.trim() ?? "";
    if (!email) return NextResponse.json({ success: false, error: "Not logged in." }, { status: 401, ...noStore });
    const accountId = request.nextUrl.searchParams.get("accountId")?.trim() ?? "";
    return NextResponse.json({ success: true, photos: await listSitePhotosForSub(email, accountId) }, noStore);
  } catch (error) {
    console.error("[subcontractor-portal/site-photos GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "The photos did not load." }, { status: 500, ...noStore });
  }
}
