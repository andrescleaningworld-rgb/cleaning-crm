// Ava: a conversation ended (the page's Exit, "stop", or leaving the page).
// The page sends ONLY what the person said; a small model may suggest up to 2
// notes for the owner's Approve/Reject list (lib/ava/learning.ts). Nothing is
// kept as a note until the owner approves it. Quiet before migration 117.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { suggestNotesAfterChat } from "@/lib/ava/learning";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return NextResponse.json({ success: false }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const said = (Array.isArray(body.said) ? body.said : []).map((text) => String(text ?? "").slice(0, 600)).filter(Boolean).slice(-20);
  const added = await suggestNotesAfterChat(
    { managerAccountId: identity.accountId, name: String(identity.name ?? "").trim() || "Staff", role: identity.role === "owner" ? "owner" : "manager" },
    said
  );
  return NextResponse.json({ success: true, added });
}
