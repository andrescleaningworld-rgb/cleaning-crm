// Settings → Assistants, "Ava: nightly check" (owner only; lib/ava/nightly.ts).
//
//   GET                         { ready, lastRun, limits }
//   POST { action: "preview" }  a dry run: what tonight's check would pin. Changes nothing.
//   POST { action: "run" }      runs it now (needs migration 117).

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { avaTablesReady } from "@/lib/ava/ready";
import { lastNightlyRun, LIMITS, runNightly } from "@/lib/ava/nightly";

export const maxDuration = 300;

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return refuse("Log in first.", 401);
  if (identity.role !== "owner") return refuse("Only the owner can see this.", 403);
  try {
    return NextResponse.json({ success: true, ready: await avaTablesReady(), lastRun: await lastNightlyRun(), limits: LIMITS }, noStore);
  } catch (error) {
    console.error("[ava nightly GET]", error instanceof Error ? error.message : error);
    return refuse("It did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return refuse("Log in first.", 401);
  if (identity.role !== "owner") return refuse("Only the owner can run this.", 403);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.action !== "preview" && body.action !== "run") return refuse("Unknown action.");
  const result = await runNightly({ dryRun: body.action === "preview", by: String(identity.name ?? "Owner").slice(0, 80) });
  if (!result.ran) return refuse(result.why || result.errors.join(" | ") || "It did not run.", 409);
  return NextResponse.json({ success: true, ...result }, noStore);
}
