// Ava's nightly check (lib/ava/nightly.ts): data checks → Pin Board papers,
// and the owner's guide-gap / question-pattern paper. Vercel Cron calls it
// once a night with CRON_SECRET (the same self-check as the other crons;
// /api/cron is public in proxy.ts). Does nothing before migration 117.

import { NextRequest, NextResponse } from "next/server";
import { runNightly } from "@/lib/ava/nightly";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  const result = await runNightly({ dryRun: false, by: "cron" });
  // The paper list stays out of the cron log (account names); counts are enough.
  const { papers, ...rest } = result;
  return NextResponse.json({ success: result.errors.length === 0, ...rest, papers: papers.length });
}
