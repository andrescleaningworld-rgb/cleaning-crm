// Bouncie sends the browser back here after the login (the redirect URL in
// the Bouncie developer app). Owner or manager (they started it from
// Settings -> Bouncie, so their login cookie comes along). Checks the state
// value against the cookie /api/bouncie/connect set, trades the code for
// tokens, saves them (and the code) encrypted, and reads the vehicle list.
// Never logs a code or a token.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { exchangeCode } from "@/lib/bouncie";
import { bouncieReady, saveConnection, syncVehicles } from "@/lib/pg/bouncie";
import { checkReminderPins } from "@/lib/pg/vehicle-maintenance";

const STATE_COOKIE = "cw_bouncie_state";

function back(request: NextRequest, query: string): NextResponse {
  const response = NextResponse.redirect(new URL(`/settings/bouncie?${query}`, request.url));
  response.cookies.set(STATE_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/api/bouncie", maxAge: 0 });
  return response;
}

const fail = (request: NextRequest, error: string) => back(request, `error=${encodeURIComponent(error)}`);

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return fail(request, params.get("error") === "access_denied" ? "Bouncie was not connected (Deny was tapped)." : "Bouncie did not connect. Try again.");

  const identity = await getAdminIdentity(request);
  if (identity?.role !== "owner" && identity?.role !== "manager") return fail(request, "Only the owner or a manager can connect Bouncie.");
  if (!(await bouncieReady())) return fail(request, "Bouncie is not turned on here yet (migration 101).");

  const state = params.get("state") ?? "";
  const expected = request.cookies.get(STATE_COOKIE)?.value ?? "";
  if (!state || !expected || state !== expected) return fail(request, "That Bouncie login did not start here, or took too long. Tap Connect Bouncie again.");

  const code = params.get("code") ?? "";
  if (!code) return fail(request, "Bouncie did not send a login code. Try again.");

  try {
    const tokens = await exchangeCode(code);
    await saveConnection(code, tokens, String(identity.name ?? "").trim() || (identity.role === "owner" ? "Owner" : "Manager"));
  } catch (error) {
    console.error("[bouncie callback]", error instanceof Error ? error.message : "failed");
    return fail(request, "Bouncie did not connect. Try again.");
  }
  try {
    // Also fills Equipment -> Vehicles from Bouncie, then the reminder papers.
    await syncVehicles();
    await checkReminderPins();
  } catch (error) {
    console.error("[bouncie callback] vehicles:", error instanceof Error ? error.message : "failed");
  }
  return back(request, "connected=1");
}
