import { NextRequest, NextResponse } from "next/server";
import {
  getManagerVisitById,
  updateManagerVisit,
  fetchVisitEditLog,
  appendVisitEditLog,
  type ManagerVisit,
  type ManagerVisitUpdateInput,
} from "@/lib/data/visits";
import { visitTimesById } from "@/lib/pg/bouncie";
import { visitReviewStatus } from "@/lib/pg/visit-review";
import { getAdminIdentity } from "@/lib/adminSession";
import { logActivity } from "@/lib/activityLog";
import { deleteVisit, restoreVisit, visitDeletion, type DeletedVisitResult, type VisitActor } from "@/lib/pg/visit-delete";

type RouteContext = { params: Promise<{ id: string }> };

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function errorStatus(err: unknown): number {
  return err instanceof Error && err.message.includes("not found") ? 404 : 500;
}

const CHANGE_FIELDS: { key: keyof ManagerVisitUpdateInput; label: string }[] = [
  { key: "date", label: "Date" },
  { key: "visitType", label: "Visit Type" },
  { key: "completedBy", label: "Completed By" },
  { key: "condition", label: "Condition" },
  { key: "followUpNeeded", label: "Follow-Up" },
  { key: "followUpDate", label: "Follow-Up Date" },
];

// Brief, human-readable diff for the VisitEditLog row — not a full audit
// trail, just enough to be useful at a glance (e.g. "Condition: 8 -> 6,
// Notes updated").
function buildChangeSummary(before: ManagerVisit, after: ManagerVisit): string {
  const parts: string[] = [];
  for (const { key, label } of CHANGE_FIELDS) {
    const beforeValue = clean(before[key]);
    const afterValue = clean(after[key]);
    if (beforeValue !== afterValue) {
      parts.push(`${label}: ${beforeValue || "—"} -> ${afterValue || "—"}`);
    }
  }
  if (clean(before.notes) !== clean(after.notes)) parts.push("Notes updated");
  return parts.join(", ") || "No changes";
}

/** The logged-in manager or owner, for Delete visit / Restore. */
async function actorOf(request: NextRequest): Promise<VisitActor | null> {
  const identity = await getAdminIdentity(request);
  if (!identity?.role) return null;
  return { role: identity.role, name: clean(identity.name) || (identity.role === "owner" ? "Owner" : "Manager"), staffId: clean(identity.staffId) || undefined, accountId: clean(identity.accountId) || undefined };
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const { id } = await params;
    const visit = await getManagerVisitById(id);

    if (!visit) {
      return NextResponse.json({ success: false, error: "Visit not found." }, { status: 404 });
    }

    const [editHistory, times, reviewStatus, deletion] = await Promise.all([
      fetchVisitEditLog(id),
      visitTimesById(visit.id),
      visitReviewStatus(visit.id),
      actorOf(request).then((actor) => visitDeletion(visit.id, actor)),
    ]);
    // Bouncie (staff only, proxy.ts admin gate): arrival, departure, time on site, and whether Bouncie made it.
    const bouncie = times.get(visit.id) ?? null;

    // reviewStatus (migration 104): 'pending' = an auto visit waiting for review (Fill in details / Not a visit).
    // deletion (migration 116): deleted (who, when, why) and whether this person may Delete / Restore.
    return NextResponse.json({ success: true, visit, editHistory, bouncie, reviewStatus, deletion });
  } catch (err) {
    console.error("[visits/[id] GET]", err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Failed to load visit." },
      { status: 500 }
    );
  }
}

async function handleUpdate(request: NextRequest, { params }: RouteContext) {
  try {
    const { id } = await params;
    const body = (await request.json()) as {
      date?: string;
      visitType?: string;
      completedBy?: string;
      condition?: string;
      followUpNeeded?: string;
      followUpDate?: string;
      notes?: string;
      editedBy?: string;
    };

    const editedBy = clean(body.editedBy);
    if (!editedBy) {
      return NextResponse.json(
        { success: false, error: "Missing editor name." },
        { status: 400 }
      );
    }

    const before = await getManagerVisitById(id);
    if (!before) {
      return NextResponse.json({ success: false, error: "Visit not found." }, { status: 404 });
    }

    const fields: ManagerVisitUpdateInput = {};
    if (body.date !== undefined) fields.date = clean(body.date);
    if (body.visitType !== undefined) fields.visitType = clean(body.visitType);
    if (body.completedBy !== undefined) fields.completedBy = clean(body.completedBy);
    if (body.condition !== undefined) fields.condition = clean(body.condition);
    if (body.followUpNeeded !== undefined) fields.followUpNeeded = clean(body.followUpNeeded);
    if (body.followUpDate !== undefined) fields.followUpDate = clean(body.followUpDate);
    if (body.notes !== undefined) fields.notes = clean(body.notes);

    const after = await updateManagerVisit(id, fields);
    const changeSummary = buildChangeSummary(before, after);

    // Best-effort: the edit already succeeded, so a logging failure
    // shouldn't turn this into a reported failure.
    try {
      await appendVisitEditLog({ visitId: id, editedBy, changeSummary });
    } catch (err) {
      console.error("[visits/[id] update] logging edit failed", err);
    }

    return NextResponse.json({ success: true, visit: after });
  } catch (err) {
    console.error("[visits/[id] update]", err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Failed to update visit." },
      { status: errorStatus(err) }
    );
  }
}

export const PUT = handleUpdate;
export const PATCH = handleUpdate;

/** Edit history + Activity Log for a delete or restore. Best effort: the change already happened. */
async function logDeleteOrRestore(actor: VisitActor, result: DeletedVisitResult, action: "delete" | "update") {
  try {
    await appendVisitEditLog({ visitId: result.visitId, editedBy: actor.name, changeSummary: result.summary });
  } catch (err) {
    console.error("[visits/[id] delete] edit log failed", err);
  }
  await logActivity({
    actorAccountId: actor.accountId ?? null,
    actorRole: actor.role,
    actorName: actor.name,
    action,
    entityType: "visit",
    entityId: result.visitId,
    detail: `${result.summary} · ${result.accountName || "Unnamed account"} · ${result.date || "no date"} · by ${result.completedBy || "no one"}`,
    accountId: result.accountId || null,
  });
}

/** Delete visit (soft delete, migration 116). Body: { reason, note }. Owner: any visit; a manager: their own. */
export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const actor = await actorOf(request);
    if (!actor) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401 });
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { reason?: string; note?: string };
    const result = await deleteVisit(id, clean(body.reason), clean(body.note), actor);
    await logDeleteOrRestore(actor, result, "delete");
    return NextResponse.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "The visit was not deleted.";
    const status = message.includes("not found") ? 404 : message.includes("only") ? 403 : 400;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}

/** { action: "restore" }: the owner brings a deleted visit back. */
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const actor = await actorOf(request);
    if (!actor) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401 });
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { action?: string };
    if (body.action !== "restore") return NextResponse.json({ success: false, error: "Unknown action." }, { status: 400 });
    const result = await restoreVisit(id, actor);
    await logDeleteOrRestore(actor, result, "update");
    return NextResponse.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "The visit was not restored.";
    const status = message.includes("not found") ? 404 : message.includes("Only the owner") ? 403 : 400;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}
