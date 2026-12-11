// Settings → Assistants, "Ava: suggestions to approve" (owner only;
// lib/ava/learning.ts). Notes Ava suggests and corrections people gave her.
// Nothing is used until the owner approves it.
//
//   GET                                                      { ready, suggestions }
//   POST { id, decision: "personal" | "company" | "reject", text? }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { avaTablesReady } from "@/lib/ava/ready";
import { decideSuggestion, listSuggestions, type Decision } from "@/lib/ava/learning";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId) return refuse("Log in first.", 401);
  if (identity.role !== "owner") return refuse("Only the owner can see this.", 403);
  try {
    return NextResponse.json({ success: true, ready: await avaTablesReady(), suggestions: await listSuggestions() }, noStore);
  } catch (error) {
    console.error("[ava suggestions GET]", error instanceof Error ? error.message : error);
    return refuse("It did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.accountId) return refuse("Log in first.", 401);
    if (identity.role !== "owner") return refuse("Only the owner can approve or reject.", 403);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const decision = String(body.decision ?? "") as Decision;
    if (!["personal", "company", "reject"].includes(decision)) return refuse("Unknown decision.");
    const result = await decideSuggestion(
      { managerAccountId: identity.accountId, name: String(identity.name ?? "").trim() || "Owner", role: "owner" },
      String(body.id ?? ""),
      decision,
      String(body.text ?? "")
    );
    return result.ok ? NextResponse.json({ success: true }, noStore) : refuse(result.error);
  } catch (error) {
    console.error("[ava suggestions POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
