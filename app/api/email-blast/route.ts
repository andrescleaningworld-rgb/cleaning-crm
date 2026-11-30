// Email Blast, staff side (lib/pg/email-blast.ts). Owner and managers only
// (the staff login: proxy.ts default gate, plus a logged-in check here).
// Nothing here sends by itself: a blast goes out only from "send", which the
// page calls from its confirm screen.
//
// GET ?view=history          one line per blast
// GET ?blast=<id>            one blast: every email, who was left out and why, the message
// GET ?view=templates        the saved templates
// GET ?view=unsubscribed     accounts that unsubscribed from promotions
// GET ?view=me               the email "Send test to me" goes to
// POST { action: "preview", accountIds, draft }                      who gets it, who is left out, the email, today's limit
// POST { action: "test", accountIds, draft }                         the email to the person logged in, only
// POST { action: "send", accountIds, draft, audience, audienceLabel } sends (daily limit; the rest wait)
// POST { action: "saveTemplate", id?, name, draft }
// POST { action: "duplicateTemplate", id }
// POST { action: "deleteTemplate", id }
//
// draft = { kind: "promotion" | "service", subject, body, attachment?: { url, name, type, size }, templateId?, templateName? }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { BLAST_ATTACHMENT_EXTENSIONS, BLAST_ATTACHMENT_MAX_BYTES, BLAST_FOLDER, BODY_MAX, SUBJECT_MAX, asBlastKind, type BlastAudience } from "@/lib/emailBlast";
import { storedPathname, toStoredUrl } from "@/lib/files";
import {
  BLAST_NOT_READY,
  blastDetail,
  blastReady,
  deleteTemplate,
  duplicateTemplate,
  listBlasts,
  listTemplates,
  listUnsubscribed,
  previewBlast,
  saveTemplate,
  sendBlast,
  sendTestBlast,
  staffEmail,
  type BlastDraft,
} from "@/lib/pg/email-blast";

// A send of up to 90 emails (more with the limit off), one at a time when there is an attachment.
export const maxDuration = 300;

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });
const ok = (data: object) => NextResponse.json({ success: true, ...data }, noStore);
const MAX_ACCOUNTS = 2000;

function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map((id) => String(id ?? "").trim()).filter(Boolean))].slice(0, MAX_ACCOUNTS) : [];
}

/** Only a file this app stored in the Email Blast folder can be attached (never any address from outside). */
function attachmentOk(url: string): boolean {
  if (!url) return false;
  const path = storedPathname(url) ?? (() => {
    try {
      const parsed = new URL(url);
      return parsed.hostname.endsWith(".blob.vercel-storage.com") ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : null;
    } catch {
      return null;
    }
  })();
  return Boolean(path && path.startsWith(`${BLAST_FOLDER}/`) && BLAST_ATTACHMENT_EXTENSIONS.test(path));
}

/** The draft from the page, checked. Throws a plain-words error. */
function draftOf(value: unknown, needWords = true): BlastDraft {
  const d = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const subject = String(d.subject ?? "").replace(/\s+/g, " ").trim().slice(0, SUBJECT_MAX);
  const body = String(d.body ?? "").replace(/\r\n/g, "\n").trim().slice(0, BODY_MAX);
  if (needWords && !subject) throw new Error("Write a subject.");
  if (needWords && !body) throw new Error("Write a message.");
  const a = (d.attachment && typeof d.attachment === "object" ? d.attachment : null) as Record<string, unknown> | null;
  let attachment: BlastDraft["attachment"] = null;
  if (a && String(a.url ?? "")) {
    const url = toStoredUrl(String(a.url));
    const size = Number(a.size) || 0;
    if (!attachmentOk(url)) throw new Error("That attachment can't be used. Attach the file again.");
    if (size > BLAST_ATTACHMENT_MAX_BYTES) throw new Error("The attachment is too big (10 MB at most).");
    attachment = { url, name: String(a.name ?? "attachment").slice(0, 150), type: String(a.type ?? "").slice(0, 100), size };
  }
  return {
    kind: asBlastKind(d.kind),
    subject,
    body,
    attachment,
    templateId: Number(d.templateId) > 0 ? Number(d.templateId) : null,
    templateName: String(d.templateName ?? "").trim().slice(0, 80),
  };
}

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    const params = request.nextUrl.searchParams;
    if (params.get("view") === "me") return ok({ email: await staffEmail(identity) });
    if (!(await blastReady())) return ok({ ready: false });
    const blast = Number(params.get("blast"));
    if (blast > 0) {
      const found = await blastDetail(blast, request.nextUrl.origin);
      return found ? ok({ ready: true, ...found }) : refuse("That blast is not there.", 404);
    }
    const view = params.get("view");
    if (view === "history") return ok({ ready: true, blasts: await listBlasts() });
    if (view === "templates") return ok({ ready: true, templates: await listTemplates() });
    if (view === "unsubscribed") return ok({ ready: true, accounts: await listUnsubscribed() });
    return refuse("Say what to show.");
  } catch (error) {
    console.error("[email-blast GET]", error instanceof Error ? error.message : error);
    return refuse("Email Blast did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    const by = identity.name || "Office";
    const origin = request.nextUrl.origin;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    if (!(await blastReady())) return refuse(BLAST_NOT_READY, 409);

    let draft: BlastDraft;
    try {
      draft = draftOf(body.draft, action !== "saveTemplate");
    } catch (error) {
      if (["preview", "test", "send", "saveTemplate"].includes(action)) return refuse(error instanceof Error ? error.message : "Check the email.");
      draft = draftOf({}, false);
    }

    if (action === "preview") {
      const ids = idsOf(body.accountIds);
      if (ids.length === 0) return refuse("Pick who gets it.");
      return ok(await previewBlast(ids, draft, origin));
    }
    if (action === "test") {
      const to = await staffEmail(identity);
      if (!to) return refuse("There is no email for you on the Managers list, so the test can't go. Add yours there first.");
      await sendTestBlast({ to, draft, accountIds: idsOf(body.accountIds), by, origin });
      return ok({ sentTo: to });
    }
    if (action === "send") {
      const ids = idsOf(body.accountIds);
      if (ids.length === 0) return refuse("Pick who gets it.");
      const audience: BlastAudience = body.audience === "all" || body.audience === "manager" || body.audience === "list" ? body.audience : "picked";
      try {
        return ok(await sendBlast({ accountIds: ids, draft, audience, audienceLabel: String(body.audienceLabel ?? "").slice(0, 120), by, origin }));
      } catch (error) {
        return refuse(error instanceof Error ? error.message : "Nothing was sent.");
      }
    }
    if (action === "saveTemplate") {
      const id = Number(body.id) > 0 ? Number(body.id) : null;
      try {
        return ok({ id: await saveTemplate({ id, name: String(body.name ?? ""), draft, by }) });
      } catch (error) {
        return refuse(error instanceof Error ? error.message : "The template was not saved.");
      }
    }
    if (action === "duplicateTemplate") {
      const id = Number(body.id);
      if (!(id > 0)) return refuse("Which template?");
      try {
        return ok({ id: await duplicateTemplate(id, by) });
      } catch (error) {
        return refuse(error instanceof Error ? error.message : "The copy was not made.");
      }
    }
    if (action === "deleteTemplate") {
      const id = Number(body.id);
      if (!(id > 0)) return refuse("Which template?");
      await deleteTemplate(id);
      return ok({});
    }
    return refuse("Unknown action.");
  } catch (error) {
    console.error("[email-blast POST]", error instanceof Error ? error.message : error);
    return refuse(error instanceof Error ? error.message : "That did not work.", 500);
  }
}
