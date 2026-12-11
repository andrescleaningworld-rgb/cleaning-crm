// Ava's trust levels (lib/ava/trust.ts), owner only: Settings -> Assistants ->
// "Ava: trust levels". One level per kind of change, company-wide.
//
// GET                    { actions: [{ name, label, capped, why }], levels, records, readyRule }
// POST { name, level }   level: "suggest" | "ask" | "do" (capped kinds never "do")

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getTrustLevels, READY_RULE, setTrustLevel, TRUST_ACTIONS, trustRecords } from "@/lib/ava/trust";

const noStore = { headers: { "Cache-Control": "no-store" } };

async function owner(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId || identity.role !== "owner") return null;
  return { managerAccountId: identity.accountId, name: String(identity.name ?? "").trim() || "Owner", role: "owner" as const };
}

export async function GET(request: NextRequest) {
  if (!(await owner(request))) return NextResponse.json({ success: false, error: "Only the owner can see this." }, { status: 403, ...noStore });
  try {
    const [levels, records] = await Promise.all([getTrustLevels(), trustRecords()]);
    return NextResponse.json({ success: true, actions: TRUST_ACTIONS, levels, records, readyRule: READY_RULE }, noStore);
  } catch (error) {
    console.error("[ava/trust GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "It did not load. Try again." }, { status: 500, ...noStore });
  }
}

export async function POST(request: NextRequest) {
  const who = await owner(request);
  if (!who) return NextResponse.json({ success: false, error: "Only the owner can change Ava's trust levels." }, { status: 403, ...noStore });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await setTrustLevel(who, String(body.name ?? ""), body.level);
    if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: 400, ...noStore });
    return NextResponse.json({ success: true, levels: await getTrustLevels() }, noStore);
  } catch (error) {
    console.error("[ava/trust POST]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "That did not save. Try again." }, { status: 500, ...noStore });
  }
}
