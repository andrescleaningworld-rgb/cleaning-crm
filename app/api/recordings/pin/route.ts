// Recorder: an action item onto the Pin Board, in the account manager's
// square (the Office square when the account has no manager with a square).
// One tap; the same item is never pinned twice (lib/pg/auto-pins.ts pinOnce).
// Staff only (behind the staff login in proxy.ts, NOT under /api/muse).
//
// POST { accountId, text, key }   { pinned: true } or { pinned: false } when it was already up

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getSql } from "@/lib/db";
import { managerSquareFinder, pinOnce } from "@/lib/pg/auto-pins";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function POST(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    const body = (await request.json().catch(() => ({}))) as { accountId?: unknown; text?: unknown; key?: unknown };
    const accountId = String(body.accountId ?? "").trim().slice(0, 120);
    const text = String(body.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    const key = String(body.key ?? "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 80);
    if (!accountId || !text || !key) return refuse("Which item?", 400);
    const rows = (await getSql()`SELECT btrim(COALESCE(account_name, '')) AS name, btrim(COALESCE(manager_raw, '')) AS manager FROM accounts WHERE id = ${accountId} LIMIT 1`) as { name: string; manager: string }[];
    const account = rows[0];
    if (!account) return refuse("That account is not here.", 404);
    const square = (await managerSquareFinder())(account.manager);
    const pinned = await pinOnce({
      itemId: `rec:${key}`,
      title: text,
      label: "From a recording",
      notes: "",
      href: `/accounts/${encodeURIComponent(accountId)}`,
      square,
      accountId,
      accountName: account.name,
    });
    return NextResponse.json({ success: true, pinned }, noStore);
  } catch (error) {
    console.error("[recordings/pin]", error instanceof Error ? error.message : error);
    return refuse("The pin did not go up. Try again.", 500);
  }
}
