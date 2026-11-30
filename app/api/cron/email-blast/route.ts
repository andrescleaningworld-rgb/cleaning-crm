// The Email Blast queue (vercel.json, every morning): sends the blast emails
// still waiting because a blast was bigger than the daily limit. Nothing is
// ever sent here that nobody asked for: only rows someone queued by pressing
// Send. Vercel Cron calls it with CRON_SECRET (the same self-check as the
// other crons; /api/cron is public in proxy.ts).

import { NextRequest, NextResponse } from "next/server";
import { sendQueuedBlasts } from "@/lib/pg/email-blast";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await sendQueuedBlasts(request.nextUrl.origin, 240_000);
    return NextResponse.json({ success: true, result });
  } catch (error) {
    console.error("[cron email-blast]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "The blast queue did not run." }, { status: 500 });
  }
}
