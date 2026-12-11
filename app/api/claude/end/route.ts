// Ava: a conversation ended (the page's Exit, "stop", "thanks Ava", 20 s of
// silence, or leaving the page). The page sends ONLY what the person said (and
// when the conversation started):
//   - a small model may suggest up to 2 notes for the owner's Approve/Reject
//     list (lib/ava/learning.ts); nothing is a note until the owner approves;
//   - one short summary line is kept for Ava's next conversations with this
//     person, last 10 only, clearable in Settings (lib/ava/chats.ts).
// Quiet before migration 117.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { suggestNotesAfterChat } from "@/lib/ava/learning";
import { saveChatSummary } from "@/lib/ava/chats";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return NextResponse.json({ success: false }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const said = (Array.isArray(body.said) ? body.said : []).map((text) => String(text ?? "").slice(0, 600)).filter(Boolean).slice(-20);
  const person = { managerAccountId: identity.accountId, name: String(identity.name ?? "").trim() || "Staff", role: identity.role === "owner" ? ("owner" as const) : ("manager" as const) };
  const startedAt = typeof body.startedAt === "number" ? new Date(body.startedAt) : null;
  const [added, summarized] = await Promise.all([
    suggestNotesAfterChat(person, said),
    saveChatSummary(person.managerAccountId, person.name, said, startedAt).catch((error) => {
      console.error("[claude end] summary:", error instanceof Error ? error.message : error);
      return false;
    }),
  ]);
  return NextResponse.json({ success: true, added, summarized });
}
