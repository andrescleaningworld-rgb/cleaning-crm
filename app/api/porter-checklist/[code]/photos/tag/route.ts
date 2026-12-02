// Public, no-login (proxy.ts PUBLIC_PATHS covers "/api/porter-checklist"):
// CW Now Photo Checklist "camera first". A photo taken with the big Take
// Photo button is sent right away as an extra photo; when the crew then taps
// which checklist item it is for, the phone tells the server here.
// POST { visitId, itemKey, itemLabel, clientIds[] } -> { success, changed }
// Only this link's account's photos of that visit change. Photos still on the
// phone carry the item themselves when they go (photo-queue.ts), and the
// checklist's own list decides the Work Report, so a missed call loses
// nothing. Gated by a live link code, rate-limited per code.

import { filesJson } from "@/lib/files";
import { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/siteLinkRateLimit";
import { crewLinkIsLive, resolveCrewLink } from "@/lib/crewLink";
import { isItemKey, isVisitId } from "@/lib/photoChecklist";
import { retagVisitPhotos } from "@/lib/pg/photo-checklist";

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    if (!(await checkRateLimit(`crewlink-tag:${code}`, 60))) return filesJson({ success: false, error: "Too many at once." }, { status: 503 });
    const link = await resolveCrewLink(code);
    if (!link || !crewLinkIsLive(link.modules)) return filesJson({ success: false, error: "This link is not active." }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { visitId?: unknown; itemKey?: unknown; itemLabel?: unknown; clientIds?: unknown };
    if (!isVisitId(body.visitId) || !isItemKey(body.itemKey) || !Array.isArray(body.clientIds)) return filesJson({ success: false, error: "Nothing to tag." }, { status: 400 });
    const changed = await retagVisitPhotos({
      accountId: link.template.accountId,
      visitId: body.visitId,
      itemKey: body.itemKey,
      itemLabel: String(body.itemLabel ?? "").trim(),
      clientIds: body.clientIds.map((id) => String(id)),
    });
    return filesJson({ success: true, changed });
  } catch (error) {
    console.error("[crew-link photos tag]", error instanceof Error ? error.message : error);
    return filesJson({ success: false, error: "That did not save." }, { status: 500 });
  }
}
