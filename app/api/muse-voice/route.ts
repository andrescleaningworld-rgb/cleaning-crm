// Muse's speaking voice (app/components/muse-voice.ts). Staff only (proxy.ts
// default gate; the session is checked here too). Kept in feature_settings
// (lib/featureSettings.ts museVoice / museReadAloud); no new table.
//
//   GET                                               { voice, readAloud (yours), isOwner }
//   POST { action: "readAloud", on }                  your own "Read replies aloud"
//   POST { action: "voice", enVoice, esVoice, speed } the owner picks the voice

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { DEFAULT_FEATURE_SETTINGS } from "@/lib/featureSettings";
import { featureSettingsReady, getFeatureSettings, saveFeatureSetting } from "@/lib/pg/feature-settings";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return refuse("Log in first.", 401);
    const settings = await getFeatureSettings();
    return NextResponse.json(
      { success: true, voice: settings.museVoice, readAloud: settings.museReadAloud.on.includes(identity.accountId), isOwner: identity.role === "owner" },
      noStore
    );
  } catch (error) {
    console.error("[muse-voice GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: true, voice: DEFAULT_FEATURE_SETTINGS.museVoice, readAloud: false, isOwner: false }, noStore);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return refuse("Log in first.", 401);
    if (!(await featureSettingsReady())) return refuse("Settings are not set up on this database yet.", 409);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const by = String(identity.name ?? "").trim() || "Staff";

    if (body.action === "readAloud") {
      const current = (await getFeatureSettings()).museReadAloud.on.filter((id) => id !== identity.accountId);
      const on = body.on === true ? [...current, identity.accountId] : current;
      await saveFeatureSetting("museReadAloud", { on }, by);
      return NextResponse.json({ success: true, readAloud: body.on === true }, noStore);
    }

    if (body.action === "voice") {
      if (identity.role !== "owner") return refuse("Only the owner can change Muse's voice.", 403);
      const speed = Math.min(130, Math.max(70, Number(body.speed) || 100));
      const voice = await saveFeatureSetting("museVoice", { enVoice: String(body.enVoice ?? ""), esVoice: String(body.esVoice ?? ""), speed }, by);
      return NextResponse.json({ success: true, voice }, noStore);
    }

    return refuse("Unknown action.");
  } catch (error) {
    console.error("[muse-voice POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
