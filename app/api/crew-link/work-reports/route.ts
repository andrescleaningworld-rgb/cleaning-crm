// CW Now Photo Checklist (lib/photoChecklist.ts) for the office. Staff only:
// the proxy.ts admin gate, and a staff login is checked here too.
//
// GET  ?accountId=…            { ready, crewScreen, rule, ruleReady, reports }  the account's Work reports list
// GET  ?id=<submission>&pdf=1  the Work Report PDF (Timemark-style; lib/pdf/photo-checklist-report.tsx)
// GET  ?id=<submission>&recipient=1  { email, billingOnly, others, placeName, visitAt }  who "Email to customer" goes to
// POST { action: "setCrewScreen", accountId, screen: "classic" | "photo" }
// POST { action: "setChecklistRule", accountId, rule: "optional" | "required" }   (migration 097)
// POST { action: "email", id, to }   the Work Report PDF to the customer (lib/pg/work-report.ts); only when staff tap Send

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { getSubmissionDetail, getTemplateByAccountId } from "@/lib/checklistDb";
import { isChecklistRule, isCrewScreen } from "@/lib/photoChecklist";
import { cameraFirstReady, getChecklistRule, getCrewScreen, listWorkReports, photoChecklistReady, setChecklistRule, setCrewScreen } from "@/lib/pg/photo-checklist";
import { WorkReportError, emailWorkReport, workReportPdf, workReportRecipient } from "@/lib/pg/work-report";
import { logActivity } from "@/lib/activityLog";

export const maxDuration = 60;

const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, ...noStore });

export async function GET(request: NextRequest) {
  try {
    if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
    const params = request.nextUrl.searchParams;

    const id = Number(params.get("id"));
    if (params.get("pdf") === "1") {
      if (!Number.isInteger(id) || id <= 0) return refuse("id is required.", 400);
      const report = await workReportPdf(id);
      if (!report) return refuse("That checklist was not found.", 404);
      return new NextResponse(new Uint8Array(report.pdf), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          // Opens in the browser (print from there); the name is used when saved.
          "Content-Disposition": `inline; filename="${report.fileName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (params.get("recipient") === "1") {
      if (!Number.isInteger(id) || id <= 0) return refuse("id is required.", 400);
      const detail = await getSubmissionDetail(id);
      if (!detail) return refuse("That work report was not found.", 404);
      const template = await getTemplateByAccountId(detail.accountId);
      const recipient = await workReportRecipient(detail.accountId);
      return NextResponse.json(
        { success: true, ...recipient, placeName: template?.locationName || detail.locationName || detail.accountName, visitAt: detail.startedAt ?? detail.submittedAt },
        noStore
      );
    }

    const accountId = params.get("accountId")?.trim() ?? "";
    if (!accountId) return refuse("accountId is required.", 400);
    const ready = await photoChecklistReady();
    const [crewScreen, rule, ruleReady, reports] = await Promise.all([getCrewScreen(accountId), getChecklistRule(accountId), cameraFirstReady(), listWorkReports(accountId)]);
    return NextResponse.json({ success: true, ready, crewScreen, rule, ruleReady, reports }, noStore);
  } catch (error) {
    console.error("[crew-link/work-reports GET]", error instanceof Error ? error.message : error);
    return refuse("The work reports did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    const body = (await request.json().catch(() => ({}))) as { action?: unknown; accountId?: unknown; screen?: unknown; rule?: unknown; id?: unknown; to?: unknown };
    const by = { accountId: identity.accountId ?? null, role: identity.role ?? "manager", name: identity.name ?? "Staff" } as const;

    if (body.action === "email") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) return refuse("id is required.", 400);
      const sent = await emailWorkReport(id, String(body.to ?? ""), by);
      return NextResponse.json({ success: true, to: sent.to }, noStore);
    }

    const accountId = String(body.accountId ?? "").trim();
    if (!accountId) return refuse("action and accountId are required.", 400);

    if (body.action === "setChecklistRule") {
      if (!isChecklistRule(body.rule)) return refuse("Pick Optional or Required.", 400);
      await setChecklistRule(accountId, body.rule);
      await logActivity({
        actorAccountId: by.accountId,
        actorRole: by.role,
        actorName: by.name,
        action: "update",
        entityType: "account",
        entityId: accountId,
        detail: `CW Now checklist set to ${body.rule === "required" ? "Required" : "Optional"}`,
        source: "admin",
        accountId,
      }).catch(() => undefined);
      return NextResponse.json({ success: true, rule: body.rule }, noStore);
    }

    if (body.action !== "setCrewScreen") return refuse("Unknown action.", 400);
    if (!isCrewScreen(body.screen)) return refuse("Pick Classic or Photo Checklist.", 400);
    await setCrewScreen(accountId, body.screen);
    await logActivity({
      actorAccountId: by.accountId,
      actorRole: by.role,
      actorName: by.name,
      action: "update",
      entityType: "account",
      entityId: accountId,
      detail: `CW Now crew screen set to ${body.screen === "photo" ? "Photo Checklist" : "Classic"}`,
      source: "admin",
      accountId,
    }).catch(() => undefined);
    return NextResponse.json({ success: true, crewScreen: body.screen }, noStore);
  } catch (error) {
    if (error instanceof WorkReportError) return refuse(error.message, 400);
    console.error("[crew-link/work-reports POST]", error instanceof Error ? error.message : error);
    return refuse(error instanceof Error ? error.message : "That did not save.", 400);
  }
}
