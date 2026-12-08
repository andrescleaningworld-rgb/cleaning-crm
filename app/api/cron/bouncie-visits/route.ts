// Public path (proxy.ts PUBLIC_PATHS "/api/cron"): self-gated on CRON_SECRET
// like the other cron routes. Scheduled in vercel.json every 15 minutes.
// The Bouncie polling fallback (lib/pg/bouncie.ts runCheck): trips the webhook
// missed, and stops that have now lasted long enough to be a visit. Does
// nothing when Bouncie is not connected or migration 101 is not on this database.
// Every call leaves one line on Settings -> Bouncie ("Last automatic run",
// migration 111), a refused one too, so a silent stop shows there.
import { NextRequest, NextResponse } from "next/server";
import { autoRunText, bouncieReady, bouncieStatus, recordAutoRun, runCheck } from "@/lib/pg/bouncie";
import { checkReminderPins } from "@/lib/pg/vehicle-maintenance";

// The check stops itself after 4 minutes.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    // Only which case it was is saved, never the secret or what was sent.
    await recordAutoRun(
      process.env.CRON_SECRET ? "Turned away: the cron secret didn't match." : "Turned away: CRON_SECRET is not set on this site."
    ).catch(() => undefined);
    return NextResponse.json({ success: false, error: "Unauthorized." }, { status: 401 });
  }
  try {
    if (!(await bouncieReady())) return NextResponse.json({ success: true, skipped: "Bouncie tables are not on this database." });
    if (!(await bouncieStatus()).connected) return NextResponse.json({ success: true, skipped: "Bouncie is not connected." });
    // Its vehicle sync also fills Equipment -> Vehicles (mileage too): then the reminder papers.
    const result = await runCheck();
    await recordAutoRun(autoRunText(result));
    await checkReminderPins().catch((error) => console.error("[cron bouncie-visits] reminder pins:", error instanceof Error ? error.message : "failed"));
    if (result.busy) return NextResponse.json({ success: true, skipped: "A check is already running." });
    if (result.error) console.error("[cron bouncie-visits]", result.error);
    return NextResponse.json({ success: !result.error, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed";
    console.error("[cron bouncie-visits]", message);
    await recordAutoRun(`Error: ${message}`);
    return NextResponse.json({ success: false, error: "The Bouncie check failed." }, { status: 500 });
  }
}
