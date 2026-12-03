// "Connect Bouncie" (Settings -> Bouncie): owner or manager. Makes a one-time
// state value, keeps it in a short-lived cookie, and sends the browser to
// Bouncie's login. Bouncie sends it back to /api/bouncie/oauth/callback,
// which checks it.

import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { BOUNCIE_REDIRECT_URI, authorizeUrl, bouncieConfigured } from "@/lib/bouncie";
import { bouncieReady } from "@/lib/pg/bouncie";

// Same name in oauth/callback/route.ts.
const STATE_COOKIE = "cw_bouncie_state";

const back = (request: NextRequest, error: string) => NextResponse.redirect(new URL(`/settings/bouncie?error=${encodeURIComponent(error)}`, request.url));

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (identity?.role !== "owner" && identity?.role !== "manager") return back(request, "Only the owner or a manager can connect Bouncie.");
  if (!(await bouncieReady())) return back(request, "Bouncie is not turned on here yet (migration 101).");
  if (!bouncieConfigured()) return back(request, "Bouncie is not set up here (the app keys are missing).");
  // Bouncie only sends people back to the main app address, where the state cookie must be.
  if (new URL(request.url).origin !== new URL(BOUNCIE_REDIRECT_URI).origin) {
    return back(request, `Connect Bouncie from ${new URL(BOUNCIE_REDIRECT_URI).origin}/settings/bouncie. Bouncie only sends people back there.`);
  }
  const state = randomBytes(24).toString("base64url");
  const response = NextResponse.redirect(authorizeUrl(state));
  response.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/bouncie", maxAge: 600 });
  return response;
}
