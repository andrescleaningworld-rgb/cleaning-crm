// Each person's own Ava settings (Settings -> Assistants, every staff login):
// the morning brief time, quiet hours, pushes on/off, the last pushes, and the
// recent chat summaries Ava keeps (with Clear).
//
// GET   { ready, settings, pushes, chats, maxPerDay }
// POST { action: "settings", briefTime, quietStart, quietEnd, pushesOn }
//      { action: "clearChats", id? }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { avaTablesReady } from "@/lib/ava/ready";
import { getPersonSettings, MAX_PUSHES_PER_DAY, recentPushes, savePersonSettings } from "@/lib/ava/pushes";
import { clearChatSummaries, listChatSummaries } from "@/lib/ava/chats";
import { logActivity } from "@/lib/activityLog";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, ...noStore });
  try {
    const [ready, settings, pushes, chats] = await Promise.all([
      avaTablesReady(),
      getPersonSettings(identity.accountId),
      recentPushes(identity.accountId),
      listChatSummaries(identity.accountId),
    ]);
    return NextResponse.json({ success: true, ready, settings, pushes, chats, maxPerDay: MAX_PUSHES_PER_DAY }, noStore);
  } catch (error) {
    console.error("[ava/me GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "It did not load. Try again." }, { status: 500, ...noStore });
  }
}

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, ...noStore });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(identity.name ?? "").trim() || "Staff";
    const log = (detail: string) =>
      logActivity({ actorAccountId: identity.accountId ?? null, actorRole: identity.role === "owner" ? "owner" : "manager", actorName: name, action: "update", entityType: "ava-settings", entityId: identity.accountId, detail, source: "admin" }).catch(() => undefined);

    if (body.action === "settings") {
      const saved = await savePersonSettings(identity.accountId, {
        briefTime: String(body.briefTime ?? ""),
        quietStart: String(body.quietStart ?? ""),
        quietEnd: String(body.quietEnd ?? ""),
        pushesOn: body.pushesOn === true,
      });
      if (!saved.ok) return NextResponse.json({ success: false, error: saved.error }, { status: 400, ...noStore });
      const s = saved.settings;
      await log(`Ava pushes ${s.pushesOn ? "on" : "off"}; morning brief ${s.briefTime || "off"}; quiet ${s.quietStart}–${s.quietEnd}`);
      return NextResponse.json({ success: true, settings: s }, noStore);
    }

    if (body.action === "clearChats") {
      const id = Number(body.id);
      const cleared = await clearChatSummaries(identity.accountId, Number.isSafeInteger(id) && id > 0 ? id : undefined);
      await log(`Cleared ${cleared} of Ava's chat summaries`);
      return NextResponse.json({ success: true, cleared }, noStore);
    }

    return NextResponse.json({ success: false, error: "Unknown action." }, { status: 400, ...noStore });
  } catch (error) {
    console.error("[ava/me POST]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "That did not save. Try again." }, { status: 500, ...noStore });
  }
}
