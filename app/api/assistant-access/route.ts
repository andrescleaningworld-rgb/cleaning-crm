// Settings -> Assistants (lib/pg/assistant-access.ts). Staff only (proxy.ts
// default gate; the session is checked here too).
//
//   GET                                         { ready, me, people? (owner), recent, limits }
//   POST { action: "makeKey" }                  your own new voice key, shown once (only while you are turned on)
//   POST { action: "removeKey", managerAccountId? }  your own key; the owner can remove anyone's
//   POST { action: "setEnabled", managerAccountId, enabled }  owner only: turn a person on or off

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { LIMITS, PENDING_MINUTES, ready, UNDO_HOURS } from "@/lib/assistant/core";
import { listAccess, makeKey, recentActivity, removeKey, setEnabled } from "@/lib/pg/assistant-access";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });
const clean = (value: unknown) => String(value ?? "").trim().slice(0, 80);

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return refuse("Log in first.", 401);
    if (!(await ready())) return NextResponse.json({ success: true, ready: false }, noStore);
    const isOwner = identity.role === "owner";
    const people = await listAccess();
    const me = people.find((p) => p.managerAccountId === identity.accountId) ?? null;
    return NextResponse.json(
      {
        success: true,
        ready: true,
        isOwner,
        me,
        people: isOwner ? people : undefined,
        recent: await recentActivity(isOwner ? null : identity.accountId),
        limits: { ...LIMITS, pendingMinutes: PENDING_MINUTES, undoHours: UNDO_HOURS },
      },
      noStore
    );
  } catch (error) {
    console.error("[assistant-access GET]", error instanceof Error ? error.message : error);
    return refuse("It did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return refuse("Log in first.", 401);
    if (!(await ready())) return refuse("Assistants are not set up on this database yet.", 409);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const by = clean(identity.name) || "Staff";
    const isOwner = identity.role === "owner";

    if (body.action === "makeKey") {
      const me = (await listAccess()).find((p) => p.managerAccountId === identity.accountId);
      if (!me?.enabled) return refuse("The owner has to turn voice actions on for you first.", 403);
      return NextResponse.json({ success: true, key: await makeKey(identity.accountId, by) }, noStore);
    }

    if (body.action === "removeKey") {
      const target = clean(body.managerAccountId) || identity.accountId;
      if (target !== identity.accountId && !isOwner) return refuse("Only the owner can remove someone else's key.", 403);
      await removeKey(target, by);
      return NextResponse.json({ success: true }, noStore);
    }

    if (body.action === "setEnabled") {
      if (!isOwner) return refuse("Only the owner can turn people on or off.", 403);
      const target = clean(body.managerAccountId);
      if (!target) return refuse("Who?");
      if (!(await setEnabled(target, body.enabled === true, by))) return refuse("This person has no CRM login yet. They set a password on the login page first.", 409);
      return NextResponse.json({ success: true }, noStore);
    }

    return refuse("Unknown action.");
  } catch (error) {
    console.error("[assistant-access POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
