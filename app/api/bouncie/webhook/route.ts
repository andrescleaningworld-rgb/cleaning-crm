// Bouncie webhooks (set up in the Bouncie Developer Portal -> Webhooks, URL
// https://cleaning-crm-xi.vercel.app/api/bouncie/webhook, events Trip Start
// and Trip End). Public path (proxy.ts PUBLIC_PATHS): Bouncie sends no login
// cookie. It is checked here instead: the Authorization (or
// X-Bouncie-Authorization) header must be our webhook key (lib/bouncie.ts).
//
// Answers 200 for every event it accepts, even one it ignores or cannot use
// right now: Bouncie retries non-2xx answers and turns a failing webhook off.
// A trip that could not be handled is picked up by the 15-minute check
// (app/api/cron/bouncie-visits). Never answers with an Authorization header
// (Bouncie would take it as a new webhook key). Never logs the key.

import { NextRequest, NextResponse } from "next/server";
import { webhookAllowed, webhookRefusal } from "@/lib/bouncie";
import { handleWebhook, recordWebhookRefused, type WebhookEvent } from "@/lib/pg/bouncie";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  if (!webhookAllowed(request.headers)) {
    // Settings -> Bouncie: "Bouncie is sending, but the key doesn't match" (migration 115). Never the key.
    await recordWebhookRefused(webhookRefusal(request.headers));
    return NextResponse.json({ success: false }, { status: 401 });
  }
  let event: WebhookEvent;
  try {
    event = (await request.json()) as WebhookEvent;
  } catch {
    return NextResponse.json({ success: true, outcome: "not json" });
  }
  try {
    const outcome = await handleWebhook(event);
    return NextResponse.json({ success: true, outcome });
  } catch (error) {
    console.error("[bouncie webhook]", error instanceof Error ? error.message : "failed");
    return NextResponse.json({ success: true, outcome: "later" });
  }
}
