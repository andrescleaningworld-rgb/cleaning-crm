// One site photo for the logged-in sub (?size=thumb for the small copy). The
// account's sub is checked on every request, so an old sub gets nothing the
// moment the account moves. The file is sent from here: the sub never sees
// where it is stored. Private, never cached by a shared cache.

import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { subSessionOptions, type SubSessionData } from "@/lib/subSession";
import { sitePhotoFileForSub } from "@/lib/pg/site-photos";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const session = await getIronSession<SubSessionData>(request, NextResponse.json({}), subSessionOptions());
    const email = session.subcontractorEmail?.trim() ?? "";
    if (!email) return new NextResponse("Not logged in.", { status: 401 });
    const { id } = await params;
    const url = await sitePhotoFileForSub(email, Number(id), request.nextUrl.searchParams.get("size") === "thumb");
    if (!url) return new NextResponse("Not available.", { status: 404 });
    const file = await fetch(url, { cache: "no-store" });
    if (!file.ok || !file.body) return new NextResponse("Not available.", { status: 404 });
    return new NextResponse(file.body, {
      headers: {
        "Content-Type": file.headers.get("content-type") || "image/jpeg",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[subcontractor-portal/site-photos/[id] GET]", error instanceof Error ? error.message : error);
    return new NextResponse("Not available.", { status: 500 });
  }
}
