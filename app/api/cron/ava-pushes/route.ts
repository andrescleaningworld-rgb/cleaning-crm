// Ava's pushes (lib/ava/pushes.ts), every 15 minutes: queue each person's
// morning brief when its time comes, then send what is due (quiet hours and
// pushes on/off are checked again at that moment). Vercel Cron with
// CRON_SECRET (/api/cron is public in proxy.ts). Does nothing before
// migration 117 or for people with no brief time and nothing queued.

import { NextRequest, NextResponse } from "next/server";
import { queueMorningBriefs, sendDuePushes } from "@/lib/ava/pushes";

export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const briefs = await queueMorningBriefs();
    const sent = await sendDuePushes();
    return NextResponse.json({ success: true, briefs, ...sent });
  } catch (error) {
    console.error("[cron ava-pushes]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "Ava's pushes did not run." }, { status: 500 });
  }
}
