// Opening one of Ava's pushes (/claude?push=<id>): the push's words and its
// suggested replies. Only the person's OWN pushes (staff login).
//
// GET ?id=   { push: { id, kind, title, body, replies: { en, es } } }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { openPush } from "@/lib/ava/pushes";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, ...noStore });
  const push = await openPush(identity.accountId, Number(request.nextUrl.searchParams.get("id"))).catch(() => null);
  if (!push) return NextResponse.json({ success: false, error: "That message is gone." }, { status: 404, ...noStore });
  return NextResponse.json({ success: true, push }, noStore);
}
