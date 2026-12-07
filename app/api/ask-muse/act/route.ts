// Ask Muse: what happens after the person taps Yes on Muse's suggestion.
// Staff login. Only one thing:
//   { type: "note", accountId, text }   a note in the account's Updates; NO email (notifyEmail empty)
// Never a delete, a money change, a status change, a text or an email.
// (A pin goes through the normal Pin Board pin, app/api/board, after Yes;
// "open a page" and the CW Now form happen in the browser.)
import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { addAccountUpdate } from "@/lib/pg/account-updates";
import { accountForAction } from "@/lib/pg/ask-muse";

const clean = (value: unknown, max = 1000) => String(value ?? "").trim().slice(0, max);
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity?.role) return refuse("Log in first.", 401);
    const by = clean(identity.name, 80) || "Staff";
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (clean(body.type, 10) !== "note") return refuse("Muse can only add a note here.");
    const text = clean(body.text);
    if (!text) return refuse("There are no words to save.");
    const account = await accountForAction(clean(body.accountId, 80));
    if (!account) return refuse("Pick the account first.", 404);
    const saved = await addAccountUpdate({
      date: new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }),
      accountName: account.name,
      accountId: account.id,
      updateType: "Note",
      manager: by,
      notes: text,
      // Empty: no notice email (lib/pg/account-updates.ts emails only real addresses typed here).
      notifyEmail: "",
    });
    return NextResponse.json({ success: true, id: saved.id });
  } catch (error) {
    console.error("[ask-muse act]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
