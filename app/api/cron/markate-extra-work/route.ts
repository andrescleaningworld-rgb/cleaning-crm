// Public path (proxy.ts PUBLIC_PATHS "/api/cron"): self-gated on CRON_SECRET
// like the other cron routes. Scheduled in vercel.json every 30 minutes, 15
// minutes after the estimate check.
// Markate extra work -> Extra Jobs + Sales (lib/pg/markate-extra-work.ts):
// does nothing unless Settings -> Markate -> Extra work is switched ON, and
// never reads job days before the start day (2027-01-01 at the earliest).
// Read-only against Markate.
import { NextRequest, NextResponse } from "next/server";
import { markateReady, markateStatus } from "@/lib/pg/markate";
import { extraWorkReady, extraWorkSettings, runExtraWork } from "@/lib/pg/markate-extra-work";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ success: false, error: "Unauthorized." }, { status: 401 });
  }
  try {
    if (!(await markateReady()) || !(await extraWorkReady())) return NextResponse.json({ success: true, skipped: "Markate extra work tables are not on this database." });
    if (!(await extraWorkSettings()).importOn) return NextResponse.json({ success: true, skipped: "Switched off." });
    if (!(await markateStatus()).connected) return NextResponse.json({ success: true, skipped: "Markate is not connected." });
    const result = await runExtraWork({ dryRun: false });
    if (result.busy) return NextResponse.json({ success: true, skipped: "A run is already going." });
    if (result.error) console.error("[cron markate-extra-work]", result.error);
    return NextResponse.json({ success: !result.error, counts: result.counts, finished: result.finished, notes: result.notes });
  } catch (error) {
    console.error("[cron markate-extra-work]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "The Markate extra work run failed." }, { status: 500 });
  }
}
