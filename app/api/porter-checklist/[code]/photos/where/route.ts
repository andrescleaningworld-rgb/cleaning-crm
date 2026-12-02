// Public, no-login (proxy.ts PUBLIC_PATHS covers "/api/porter-checklist"):
// CW Now "You seem to be at <Other Account>. Is this the right link?", and
// the street address for the Photo Checklist stamp.
// POST { lat, lng, address? } (in the body, so the location never sits in a
// web address or a log; it is not saved here) -> { otherAccount, address }:
//   otherAccount  the name of another active account within 500 ft, only
//                 when this link's account is more than 1,000 ft away
//                 (lib/photoLocation.ts). Nothing else about any account.
//   address       only when asked (address: true): this account's own
//                 address when the phone is on site, else the address Google
//                 gives for the point (lib/geocoding.ts); "" when none.
// Gated by a live link code, rate-limited per code. The photos still go
// either way.

import { filesJson } from "@/lib/files";
import { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/siteLinkRateLimit";
import { crewLinkIsLive, resolveCrewLink } from "@/lib/crewLink";
import { FAR_FROM_LINK_FEET, NEAR_ACCOUNT_FEET, feetBetween, isGeoPoint, siteCheckOf } from "@/lib/photoLocation";
import { accountPlace, nearbyAccounts } from "@/lib/pg/nearby-accounts";
import { reverseGeocode } from "@/lib/geocoding";

const nothing = () => filesJson({ success: true, otherAccount: null, address: "" });

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    // Camera first asks once per photo (the phone keeps the answer for the same spot): room for a busy shift.
    if (!(await checkRateLimit(`crewlink-where:${code}`, 40))) return nothing();
    const link = await resolveCrewLink(code);
    if (!link || !crewLinkIsLive(link.modules)) return filesJson({ success: false, error: "This link is not active." }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { lat?: unknown; lng?: unknown; accuracy?: unknown; address?: unknown };
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!isGeoPoint(lat, lng)) return nothing();
    const here = { lat, lng };
    const accuracy = Number(body.accuracy);
    const own = await accountPlace(link.template.accountId);

    let address = "";
    if (body.address === true) {
      const { check } = siteCheckOf({ ...here, accuracyM: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 9999 }, own?.point ?? null);
      address = check === "on_site" ? own?.address || "" : ((await reverseGeocode(lat, lng)) ?? "");
    }

    // This account is not on the map, or the phone is near it: no other account to name.
    if (!own?.point || feetBetween(here, own.point) <= FAR_FROM_LINK_FEET) return filesJson({ success: true, otherAccount: null, address });
    const other = (await nearbyAccounts(here, NEAR_ACCOUNT_FEET)).find((entry) => entry.accountId !== link.template.accountId);
    return filesJson({ success: true, otherAccount: other ? other.accountName : null, address });
  } catch (error) {
    console.error("[crew-link photos where]", error instanceof Error ? error.message : error);
    return nothing();
  }
}
