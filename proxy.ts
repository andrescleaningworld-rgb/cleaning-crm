import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { subSessionOptions, type SubSessionData } from "@/lib/subSession";
import { adminSessionOptions, type AdminIdentitySession } from "@/lib/adminSession";
import { PORTAL_PREVIEW_COOKIE, PORTAL_SHARE_COOKIE } from "@/lib/portalPreviewCookie";

// No cookie of any kind required. /api/subcontractor-portal stays here even
// though most of its actions require a logged-in sub — it's a single POST
// dispatcher that also handles the sub login action itself, so per-action
// auth is enforced inside that route handler, not here (proxy can't inspect
// the POST body to tell "login" apart from "everything else").
const PUBLIC_PATHS = [
  "/login",
  // Uploaded files (lib/files.ts): the route lets in staff or a signed link itself.
  "/api/files",
  "/portal",
  "/api/portal",
  // A shared, read-only preview of one account's customer portal (lib/portalPreviewLink.ts):
  // the route checks its signed link itself.
  "/portal-preview",
  "/subcontractor-portal",
  "/subcontractor-page",
  // Covers /api/login, /api/login/identities, and /api/login/setup-password
  // (prefix match) — all must be reachable while logged out, since they're
  // how a login session gets created in the
  // first place.
  "/api/login",
  "/api/logout",
  "/api/subcontractor-portal",
  "/favicon.ico",
  "/cw-logo.jpg",
  // The header/branding logo (CWHeader, customer portal login, and the
  // Porter Checklist module) — served as a static /public asset and must be
  // fetchable on every logged-out page (customer portal, subcontractor
  // portal, the no-login porter link), not just admin-authenticated ones.
  "/logo-CW-single-phone-optimized.png",
  "/cw-emblem.png",
  // Browser-tab and home-screen icons: the browser and the phone fetch these
  // without the login cookie, so behind the login they came back as a
  // redirect and the icon was missing.
  "/icon-192.png",
  "/icon-512.png",
  "/maskable-icon-512.png",
  "/apple-touch-icon.png",
  "/sw.js",
  "/manifest.json",
  "/manifest.webmanifest",
  // OneSignal's service worker file must be fetchable pre-login (it's
  // requested directly by the browser during OneSignal.init(), not via an
  // authenticated page navigation) — same reasoning as manifest.json above.
  "/push/onesignal",
  // /help must be reachable by subcontractors and customers too, not just
  // admins — it now reads the session itself (via /api/session-role) to
  // decide which content to show, rather than gating access to the page.
  "/help",
  "/api/session-role",
  // Polled by VersionCheckBanner (rendered in the root layout) from every
  // portal, including subcontractor and customer sessions with no admin
  // cookie — must not redirect to /login like a gated API route would.
  "/api/version",
  // Porter Checklist submission form — no-login link handed to porters
  // directly (text/email/WhatsApp). Deliberately isolated under its own
  // "/porter" prefix (not "/porter-checklist") so it can never collide with
  // "/porter-checklist/submissions", the password-gated admin view, which
  // must stay behind the normal admin cookie gate.
  "/porter",
  "/api/porter-checklist",
  // Team Hub crew-facing link (Phase 1) — no-login, token+PIN gated inside
  // the route/page itself (self-checking, same pattern as
  // /api/subcontractor-portal above). Exact-or-subpath via matchesPath, so
  // this can never also make "/settings", "/site-links", etc. public (the
  // "/s" startsWith bug flagged in docs/team-hub-spec.md §6 doesn't apply
  // here since matchesPath already requires an exact match or a "/" boundary).
  "/team-hub",
  "/api/team-hub",
  // Static PWA assets for the above — sibling paths, not sub-paths of
  // "/team-hub" (no "/team-hub/" prefix match), so they need their own
  // entries. Same reasoning as the existing individual /sw.js,
  // /manifest.json, and logo entries above: this app lists each public
  // static asset explicitly rather than allowlisting all of /public.
  "/team-hub-icons",
  "/team-hub-sw.js",
  // Equipment Check tablet app (docs/equipment-check-spec.md) — no-login,
  // gated by the secret link key + personal PIN inside each route/page.
  // Same exact-or-subpath match, so "/equipment" (admin) stays gated.
  // Reuses /team-hub-icons above for its home-screen icon.
  "/equipment-check",
  "/api/equipment-check",
  // Vercel Cron invokes these with no cookies at all — self-gated on
  // CRON_SECRET inside each route (same self-checking pattern
  // /api/subcontractor-portal already uses), not the admin session cookie.
  // Phase 6: app/api/cron/team-hub-checklist-alerts/route.ts.
  "/api/cron",
  // Muse, Andres's voice agent: CW Now to-dos (list, add, cancel). Self-gated
  // on MUSE_API_TOKEN inside app/api/muse (Bearer token), same pattern as
  // /api/cron with CRON_SECRET. /api/cw-now-tasks stays behind the staff login.
  "/api/muse",
  // Office TV mode of the Pin Board: opened with its own secret TV link (made
  // and turned off in Settings -> Pin Board), not a login. The page and its
  // API check the link themselves. Exact-or-subpath match, so "/board" and
  // "/api/board" stay behind the staff login.
  "/board/tv",
  "/api/board/tv",
  // The Accept / Decline buttons in a transfer proposal email (they used to
  // open the Apps Script web app). A subcontractor taps them from their
  // email, with no login. See app/api/sub-transfer-response/route.ts.
  "/api/sub-transfer-response",
  // The Sub Packet link (Send Sub Packet -> Text / Copy link / QR): opened by
  // the sub with no login, like the packet email. The page checks its signed
  // link itself (lib/subPacketLink.ts). Exact-or-subpath match, so the staff
  // API /api/accounts/<id>/sub-packet stays behind the login.
  "/sub-packet",
  // The customer monthly check-in (👍 / 👎 from the email): opened by the
  // customer with no login. The page checks its signed link itself
  // (lib/checkinLink.ts).
  "/checkin",
  // The Email Blast's Unsubscribe link: opened by the customer with no
  // login. The page checks its signed link itself (lib/blastLink.ts).
  "/unsubscribe",
  // Bouncie's webhook (trip start / trip end): sent by Bouncie with no login
  // cookie. The route checks Bouncie's webhook key header itself
  // (lib/bouncie.ts webhookAllowed). Exact-or-subpath match, so the staff
  // API /api/bouncie (Settings -> Bouncie) stays behind the login.
  "/api/bouncie/webhook",
];

// Dedicated, single-purpose subcontractor endpoints (no mixed login action
// like /api/subcontractor-portal has) — these can be gated outright on a
// valid sub_session rather than self-checking per action.
const SUB_PATHS = [
  "/api/subcontractor-visits",
  "/api/subcontractor-schedules",
  "/api/subcontractor-schedule-exceptions",
];

// Shared between staff pages and the subcontractor portal — accept either a
// valid admin session or a valid sub session.
const SUB_OR_ADMIN_PATHS = ["/api/photos", "/api/supplies"];

// Owner-only — requires the admin identity session's role to be "owner",
// not just any logged-in manager. Checked after the general admin gate.
const OWNER_ONLY_PATHS = [
  "/settings/activity-log",
  "/api/admin/audit-log",
  "/api/admin/manager-accounts",
];

function matchesPath(pathname: string, list: string[]) {
  return list.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

// Decrypts the individual manager/owner login session (see
// lib/adminSession.ts). Replaces the old static-shared-secret cookie check —
// any manager or owner who has completed login satisfies this, matching
// today's "all managers get full existing access" requirement; only
// OWNER_ONLY_PATHS further narrows by role.
async function getAdminIdentity(request: NextRequest): Promise<AdminIdentitySession | null> {
  try {
    const response = NextResponse.next();
    const session = await getIronSession<AdminIdentitySession>(request, response, adminSessionOptions());
    if (!session.accountId || !session.role) return null;
    return session;
  } catch {
    return null;
  }
}

async function hasValidSubSession(request: NextRequest) {
  try {
    const response = NextResponse.next();
    const session = await getIronSession<SubSessionData>(request, response, subSessionOptions());
    return Boolean(session.subcontractorEmail);
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/_next")) {
    return NextResponse.next();
  }

  // Staff "View as customer" and a shared preview link (lib/portalPreview.ts)
  // are read only: while either cookie is on this browser, nothing is sent to
  // the customer portal's API (no problem report, request, password, login,
  // location pick or log out).
  if ((request.cookies.get(PORTAL_PREVIEW_COOKIE)?.value || request.cookies.get(PORTAL_SHARE_COOKIE)?.value) && matchesPath(pathname, ["/api/portal"]) && request.method !== "GET" && request.method !== "HEAD") {
    return NextResponse.json({ success: false, error: "Preview only, nothing is sent." }, { status: 403 });
  }

  if (matchesPath(pathname, PUBLIC_PATHS)) {
    return NextResponse.next();
  }

  // API-only routes: return JSON on failure instead of redirecting to a page.
  // A fetch() caller that gets redirected to an HTML login page instead of
  // JSON breaks JSON.parse() client-side — this exact bug is why
  // subcontractor photo uploads and supply-item loading were silently
  // failing before this change (see /api/photos, /api/supplies below).
  if (matchesPath(pathname, SUB_PATHS)) {
    if (await hasValidSubSession(request)) {
      return NextResponse.next();
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (matchesPath(pathname, SUB_OR_ADMIN_PATHS)) {
    if ((await getAdminIdentity(request)) || (await hasValidSubSession(request))) {
      return NextResponse.next();
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (matchesPath(pathname, OWNER_ONLY_PATHS)) {
    const identity = await getAdminIdentity(request);
    if (identity?.role === "owner") {
      return NextResponse.next();
    }
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: identity ? 403 : 401 });
    }
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = identity ? "/" : "/login";
    return NextResponse.redirect(homeUrl);
  }

  if (await getAdminIdentity(request)) {
    return NextResponse.next();
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.searchParams.set("from", pathname);

  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|cw-logo.jpg|logo-CW-single-phone-optimized.png|cw-emblem.png|icon-192.png|icon-512.png|maskable-icon-512.png|apple-touch-icon.png).*)"],
};
