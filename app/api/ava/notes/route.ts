// Settings → Assistants, the Ava card: the person's own notes and the
// company notes (lib/claude/personal.ts, lib/claude/company-notes.ts).
// Staff only (proxy.ts default gate; the session is checked here too).
//
//   GET                                         { mine, company, isOwner, maxMine, maxCompany }
//   POST { action: "addMine", text }            keep one of my notes
//   POST { action: "removeMine", text }         drop one of my notes
//   POST { action: "addCompany", text }         owner only
//   POST { action: "editCompany", id, text }    owner only
//   POST { action: "removeCompany", id }        owner only

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getNotes, MAX_NOTES, rememberNote, removeNote, type NoteOwner } from "@/lib/claude/personal";
import { addCompanyNote, editCompanyNote, getCompanyNotes, MAX_COMPANY_NOTES, removeCompanyNote } from "@/lib/claude/company-notes";

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });

async function ownerOf(request: NextRequest): Promise<NoteOwner | null> {
  const identity = await getAdminIdentity(request);
  if (!identity?.accountId || !identity.role) return null;
  return { managerAccountId: identity.accountId, name: String(identity.name ?? "").trim() || "Staff", role: identity.role === "owner" ? "owner" : "manager" };
}

export async function GET(request: NextRequest) {
  try {
    const owner = await ownerOf(request);
    if (!owner) return refuse("Log in first.", 401);
    const [mine, company] = await Promise.all([getNotes(owner), getCompanyNotes()]);
    return NextResponse.json({ success: true, mine, company, isOwner: owner.role === "owner", maxMine: MAX_NOTES, maxCompany: MAX_COMPANY_NOTES }, noStore);
  } catch (error) {
    console.error("[ava notes GET]", error instanceof Error ? error.message : error);
    return refuse("It did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const owner = await ownerOf(request);
    if (!owner) return refuse("Log in first.", 401);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const text = String(body.text ?? "");
    const id = String(body.id ?? "").slice(0, 60);

    if (body.action === "addMine") {
      const said = await rememberNote(owner, text, true);
      if (!said.startsWith("Kept")) return refuse(said.replace(/ They are: .*$/, ""));
      return NextResponse.json({ success: true }, noStore);
    }
    if (body.action === "removeMine") {
      return (await removeNote(owner, text)) ? NextResponse.json({ success: true }, noStore) : refuse("That note is gone. Reload the page.");
    }
    if (body.action === "addCompany" || body.action === "editCompany" || body.action === "removeCompany") {
      if (owner.role !== "owner") return refuse("Only the owner can change company notes.", 403);
      const result =
        body.action === "addCompany" ? await addCompanyNote(owner, text) : body.action === "editCompany" ? await editCompanyNote(owner, id, text) : await removeCompanyNote(owner, id);
      return result.ok ? NextResponse.json({ success: true }, noStore) : refuse(result.error);
    }
    return refuse("Unknown action.");
  } catch (error) {
    console.error("[ava notes POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
