"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { withReturnTo } from "@/lib/returnTo";
import { PinButton, usePinInfo } from "../../components/pin-to-board";
import AccountLink from "../../components/AccountLink";
import { parseISO } from "@/lib/dateUtils";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { BigButton, Card, EmptyState, ErrorBox, Field, Screen, SelectField, Sheet, showToast, SkeletonList, StatusPill, TextAreaField } from "@/app/ui";
import { DraftNotice, useFormDraft } from "@/app/components/form-draft";
import { useVisitTypes } from "@/app/components/use-visit-types";

type Visit = {
  id: string;
  accountId: string;
  accountName: string;
  date: string;
  visitType: string;
  completedBy: string;
  condition: string;
  followUpNeeded: string;
  followUpDate: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

type EditLogEntry = {
  id: string;
  visitId: string;
  editedBy: string;
  editedAt: string;
  changeSummary: string;
};

// Bouncie (staff only): source 'bouncie' = the visit was logged when a company
// vehicle parked at the account. Arrival / departure / time on site come from
// the vehicle's stops there (lib/pg/bouncie.ts).
type BouncieTimes = {
  source: string;
  arrivedAt: string;
  departedAt: string;
  minutesOnSite: number | null;
  vehicle: string;
};

type VisitApiResponse = {
  success?: boolean;
  error?: string;
  visit?: Visit;
  editHistory?: EditLogEntry[];
  bouncie?: BouncieTimes | null;
  /** Migration 104: 'pending' = an auto visit waiting for review; it counts nowhere until Fill in details. */
  reviewStatus?: string;
  /** Migration 116: Delete visit (soft delete) and whether this person may delete / restore it. */
  deletion?: Deletion;
};

type Deletion = { deleted: boolean; deletedAt: string; deletedBy: string; reason: string; canDelete: boolean; canRestore: boolean; ready: boolean };

/** Delete visit -> Why? */
const DELETE_REASONS = ["Duplicate", "Wrong account", "Entered by mistake", "Other"];

// Raw shape returned by GET /api/accounts — only the fields this page reads.
type Account = {
  id?: string;
  accountId?: string;
  accountName?: string;
  subcontractor?: string;
};

type AccountsApiResponse = {
  success?: boolean;
  accounts?: Account[];
  data?: Account[];
};

type EditForm = {
  date: string;
  visitType: string;
  completedBy: string;
  condition: string;
  followUpNeeded: string;
  followUpDate: string;
  notes: string;
};


function clean(value: unknown): string {
  return String(value ?? "").trim();
}

// visit.date / visit.followUpDate always arrive as normalized "YYYY-MM-DD"
// strings from GET /api/visits/[id] (see normalizeSheetDate in
// lib/googleSheets.ts), so parseISO() — not new Date() — is the correct,
// timezone-safe way to turn them into a Date for display.
function formatDate(value: string): string {
  const text = clean(value);
  if (!text) return "No date";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = parseISO(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "9:05 AM". */
function formatTime(value: string): string {
  const date = new Date(clean(value));
  if (!clean(value) || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** "1 h 25 min". */
function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function formatDateTime(value: string): string {
  const text = clean(value);
  if (!text) return "a time not recorded";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// Same self-declared identity used by app/documents/page.tsx, app/to-do/page.tsx,
// and app/sub-schedules/page.tsx ("cwAdminName") — there's no per-manager login
// in this app, so edits are attributed to whatever name staff last typed in,
// shared via localStorage across pages.
function getStoredAdminName(): string {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem("cwAdminName") ?? "";
}

function setStoredAdminName(value: string) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("cwAdminName", value);
}

function visitToForm(visit: Visit): EditForm {
  return {
    date: visit.date,
    visitType: visit.visitType,
    completedBy: visit.completedBy,
    condition: visit.condition,
    followUpNeeded: visit.followUpNeeded,
    followUpDate: visit.followUpDate,
    notes: visit.notes,
  };
}

function getLoadedAccounts(data: AccountsApiResponse): Account[] {
  if (Array.isArray(data.accounts)) return data.accounts;
  if (Array.isArray(data.data)) return data.data;
  return [];
}

export default function VisitDetailPage() {
  const params = useParams();
  const visitId = clean(Array.isArray(params.id) ? params.id[0] : params.id);
  // "Pin to board" (Settings -> Pin Board).
  const { info: pinInfo } = usePinInfo();

  const [visit, setVisit] = useState<Visit | null>(null);
  const [editHistory, setEditHistory] = useState<EditLogEntry[]>([]);
  const [bouncie, setBouncie] = useState<BouncieTimes | null>(null);
  const [reviewStatus, setReviewStatus] = useState("");
  // "Not a visit" on an auto visit waiting for review (the same as on Visits -> Vehicle stops to review).
  const router = useRouter();
  const [dismissOpen, setDismissOpen] = useState(false);
  const [dismissReason, setDismissReason] = useState("");
  const [dismissIgnore, setDismissIgnore] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Delete visit (soft delete, migration 116): hidden everywhere, kept; the owner can restore it.
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteNote, setDeleteNote] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");

  // Visits store an Account ID that uses a different scheme than Accounts'
  // own accountId (e.g. visit "ACC-186A2" vs account "key-impact-sales--
  // systems") and never matches it — this is why clicking a visit used to
  // land on "Could not find this account." Looking the account up by name
  // instead (same key app/accounts/[id]/page.tsx already accepts) is what
  // actually resolves for ~90% of visits in production; the rest genuinely
  // have no matching account on file, so the link is shown disabled rather
  // than broken.
  const [linkedAccount, setLinkedAccount] = useState<Account | null>(null);
  const [accountLookupDone, setAccountLookupDone] = useState(false);

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<EditForm | null>(null);
  // Settings -> Visit Types (suggestions; any text can still be typed here).
  const visitTypeOptions = useVisitTypes();
  const [editedBy, setEditedBy] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [showFullHistory, setShowFullHistory] = useState(false);
  // Unsaved typing is kept on this computer until Save (app/components/form-draft.tsx).
  // Closing the sheet keeps it; Edit offers it again.
  const draft = useFormDraft(`edit-visit:${visitId}`, form, { ready: editing && form !== null, onRestore: setForm });

  const loadVisit = useCallback(async () => {
    if (!visitId) return;
    try {
      setLoading(true);
      setError("");
      const response = await fetchWithTimeout(`/api/visits/${encodeURIComponent(visitId)}`, {
        cache: "no-store",
      });
      const data = (await response.json()) as VisitApiResponse;
      if (!response.ok || data.success === false || !data.visit) {
        throw new Error(data.error || "Could not load this visit.");
      }
      setVisit(data.visit);
      setEditHistory(data.editHistory || []);
      setBouncie(data.bouncie ?? null);
      setReviewStatus(data.reviewStatus ?? "");
      setDeletion(data.deletion ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this visit.");
    } finally {
      setLoading(false);
    }
  }, [visitId]);

  useEffect(() => {
    loadVisit();
  }, [loadVisit]);

  useEffect(() => {
    setEditedBy(getStoredAdminName());
  }, []);

  useEffect(() => {
    if (!visit) return;
    let cancelled = false;

    async function loadAccount() {
      try {
        const response = await fetchWithTimeout("/api/accounts", { cache: "no-store" });
        const data = (await response.json()) as AccountsApiResponse;
        const accounts = getLoadedAccounts(data);
        const normalizedName = clean(visit?.accountName).toLowerCase();
        const match = accounts.find(
          (a) => clean(a.accountName).toLowerCase() === normalizedName
        );
        if (!cancelled) setLinkedAccount(match || null);
      } catch {
        if (!cancelled) setLinkedAccount(null);
      } finally {
        if (!cancelled) setAccountLookupDone(true);
      }
    }

    loadAccount();
    return () => {
      cancelled = true;
    };
  }, [visit]);

  function startEditing() {
    if (!visit) return;
    setForm(visitToForm(visit));
    setSaveError("");
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setForm(null);
    setSaveError("");
  }

  function handleEditedByChange(value: string) {
    setEditedBy(value);
    setStoredAdminName(value);
  }

  function updateForm<K extends keyof EditForm>(key: K, value: EditForm[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  async function handleSave() {
    if (!form) return;
    const name = editedBy.trim();
    if (!name) {
      setSaveError("Enter your name so this edit can be attributed to you.");
      return;
    }

    setSaving(true);
    setSaveError("");
    try {
      const response = await fetchWithTimeout(`/api/visits/${encodeURIComponent(visitId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ ...form, editedBy: name }),
      });
      const data = (await response.json()) as VisitApiResponse;
      if (!response.ok || data.success === false) {
        throw new Error(data.error || "Failed to save changes.");
      }
      draft.clear();
      setEditing(false);
      setForm(null);
      await loadVisit();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save changes.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDismiss() {
    setDismissing(true);
    setDismissError("");
    try {
      const response = await fetchWithTimeout("/api/visits/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "dismiss", visitIds: [visitId], reason: dismissReason, ignoreAccount: dismissIgnore }),
      });
      const data = (await response.json()) as { success?: boolean; error?: string; deleted?: number; kept?: number; ignored?: number };
      if (!response.ok || !data.success) throw new Error(data.error || "That did not work.");
      if (!data.deleted && !data.kept) throw new Error("This vehicle stop was already reviewed by someone else. Refresh to see it now.");
      setDismissOpen(false);
      if (data.deleted) {
        // No notes: the auto visit is gone. Back to the stops still waiting.
        showToast(data.ignored ? "Marked not a visit. Stops at this account will not be picked up again." : "Marked not a visit.");
        router.push("/visits?source=review");
        return;
      }
      showToast("Marked not a visit. The visit had notes, so it is kept but not counted.");
      await loadVisit();
    } catch (err) {
      setDismissError(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setDismissing(false);
    }
  }

  async function confirmDelete() {
    if (!deleteReason) {
      setDeleteError("Pick why.");
      return;
    }
    if (deleteReason === "Other" && !deleteNote.trim()) {
      setDeleteError("Add a note saying why.");
      return;
    }
    setDeleting(true);
    setDeleteError("");
    try {
      const response = await fetchWithTimeout(`/api/visits/${encodeURIComponent(visitId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ reason: deleteReason, note: deleteNote }),
      });
      const data = (await response.json()) as { success?: boolean; error?: string };
      if (!response.ok || !data.success) throw new Error(data.error || "The visit was not deleted.");
      setDeleteOpen(false);
      showToast("Visit deleted. It no longer counts anywhere.");
      router.push("/visits");
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "The visit was not deleted.");
    } finally {
      setDeleting(false);
    }
  }

  async function restore() {
    setRestoring(true);
    setRestoreError("");
    try {
      const response = await fetchWithTimeout(`/api/visits/${encodeURIComponent(visitId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "restore" }),
      });
      const data = (await response.json()) as { success?: boolean; error?: string };
      if (!response.ok || !data.success) throw new Error(data.error || "The visit was not restored.");
      showToast("Visit restored. It counts again.");
      await loadVisit();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "The visit was not restored.");
    } finally {
      setRestoring(false);
    }
  }

  if (loading) {
    return (
      <Screen title="Visit" backHref="/visits">
        <SkeletonList rows={2} />
      </Screen>
    );
  }

  if (error || !visit) {
    return (
      <Screen title="Visit" backHref="/visits">
        {error ? (
          <ErrorBox title="The visit did not load." text={error} onRetry={() => void loadVisit()} />
        ) : (
          <EmptyState
            title="Visit not found"
            text="It may have been removed."
            action={
              <BigButton kind="second" href="/visits">
                Back to Visits
              </BigButton>
            }
          />
        )}
      </Screen>
    );
  }

  const latestEdit = editHistory[0];
  const deleted = Boolean(deletion?.deleted);
  // Made by Bouncie: it needs info until a manager adds notes.
  const autoVisit = bouncie?.source === "bouncie" || reviewStatus === "pending" || reviewStatus === "dismissed";
  // Waiting for review (migration 104): counts nowhere until Fill in details; or Not a visit.
  const waiting = reviewStatus === "pending";
  const dismissed = reviewStatus === "dismissed";
  const needsInfo = autoVisit && !waiting && !dismissed && !clean(visit.notes);
  const fillInHref = withReturnTo(
    `/visits/new?${new URLSearchParams({
      review: visitId,
      accountId: clean(linkedAccount?.id) || clean(linkedAccount?.accountId),
      account: clean(visit.accountName),
      date: clean(visit.date),
      manager: clean(visit.completedBy),
    }).toString()}`,
    "/visits?source=review"
  );

  return (
    <Screen
      title={clean(visit.visitType) || "Visit"}
      subtitle={clean(visit.accountName) || "Unnamed Account"}
      backHref="/visits"
      onEdit={deleted ? undefined : startEditing}
      secondaryAction={
        <PinButton
          info={pinInfo}
          type="visit"
          record={{ recordId: visitId, title: [clean(visit.visitType) || "Visit", clean(visit.accountName)].filter(Boolean).join(" · "), accountName: clean(visit.accountName) }}
          managerName={clean(visit.completedBy)}
        />
      }
    >
      {deleted ? (
        <Card title="Deleted visit" right={<StatusPill kind="off">Not counted</StatusPill>}>
          <p className="ui-card-text">
            Deleted by <span className="ui-strong">{clean(deletion?.deletedBy) || "someone"}</span> on {formatDateTime(deletion?.deletedAt || "")}
            {deletion?.reason ? ` · ${deletion.reason}` : ""}. It is hidden everywhere but kept, so it can be restored.
          </p>
          {deletion?.canRestore ? (
            <div className="ui-actions-row" style={{ marginTop: 12 }}>
              <BigButton kind="second" busy={restoring} busyLabel="Restoring…" onClick={() => void restore()}>
                Restore visit
              </BigButton>
            </div>
          ) : (
            <p className="ui-muted" style={{ marginTop: 8 }}>Only the owner can restore it.</p>
          )}
          {restoreError ? <ErrorBox title="That did not work." text={restoreError} /> : null}
        </Card>
      ) : null}

      {waiting ? (
        <Card title="🚗 Vehicle stop to review" right={<StatusPill kind="needs-you">Not counted yet</StatusPill>}>
          <p className="ui-card-text">
            Logged by itself when {clean(visit.completedBy) || "the driver"}&apos;s vehicle stayed here. It does not count as a visit until someone fills in
            the details. If it was not a visit (gas, lunch, passing by), tap Not a visit.
          </p>
          <div className="ui-actions-row" style={{ marginTop: 12 }}>
            <Link href={fillInHref} className="ui-btn ui-nowrap" style={{ background: "#16a34a", color: "#ffffff", borderColor: "#16a34a" }}>
              Fill in details
            </Link>
            <BigButton
              kind="second"
              onClick={() => {
                setDismissReason("");
                setDismissIgnore(false);
                setDismissError("");
                setDismissOpen(true);
              }}
            >
              Not a visit
            </BigButton>
          </div>
        </Card>
      ) : dismissed ? (
        <Card title="🚗 Marked not a visit" right={<StatusPill kind="off">Not counted</StatusPill>}>
          <p className="ui-card-text">Someone marked this vehicle stop not a visit. It is kept because it has notes, but it does not count anywhere.</p>
        </Card>
      ) : autoVisit ? (
        <Card title="Auto (Bouncie)" right={needsInfo ? <StatusPill kind="needs-you">Needs info</StatusPill> : <StatusPill kind="done">Info added</StatusPill>}>
          <p className="ui-card-text">
            Logged by itself when {clean(visit.completedBy) || "the driver"}&apos;s vehicle parked here.
            {needsInfo ? " Add the notes, condition and any follow-up." : ""}
          </p>
          {needsInfo ? (
            <div style={{ marginTop: 12 }}>
              <BigButton icon="plus" onClick={startEditing}>
                Add visit info
              </BigButton>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card title="Visit Details">
        <dl className="ui-details">
          <div className="ui-detail">
            <dt>Date</dt>
            <dd>{formatDate(visit.date)}</dd>
          </div>
          <div className="ui-detail">
            <dt>Account</dt>
            <dd>
              <AccountLink accountId={visit.accountId} name={clean(visit.accountName)} className="ui-link">
                {clean(visit.accountName) || "Unnamed Account"}
              </AccountLink>
              {accountLookupDone && !linkedAccount ? <span className="ui-muted"> (no matching account on file, so no link)</span> : null}
            </dd>
          </div>
          {bouncie?.arrivedAt ? (
            <>
              <div className="ui-detail">
                <dt>Arrived</dt>
                <dd>{formatTime(bouncie.arrivedAt)}</dd>
              </div>
              <div className="ui-detail">
                <dt>Left</dt>
                <dd>{bouncie.departedAt ? formatTime(bouncie.departedAt) : "Still there"}</dd>
              </div>
              <div className="ui-detail">
                <dt>Time on site</dt>
                <dd>{bouncie.minutesOnSite === null ? "Not known yet" : formatMinutes(bouncie.minutesOnSite)}</dd>
              </div>
              {bouncie.vehicle ? (
                <div className="ui-detail">
                  <dt>Vehicle</dt>
                  <dd>{bouncie.vehicle}</dd>
                </div>
              ) : null}
            </>
          ) : null}
          <div className="ui-detail">
            <dt>Visit Type</dt>
            <dd>{clean(visit.visitType) || "None"}</dd>
          </div>
          <div className="ui-detail">
            <dt>Completed By</dt>
            <dd>{clean(visit.completedBy) || "None"}</dd>
          </div>
          <div className="ui-detail">
            <dt>Subcontractor</dt>
            <dd>
              {clean(linkedAccount?.subcontractor) || "None"}
              <span className="ui-muted"> (from the linked account; visits do not track their own subcontractor)</span>
            </dd>
          </div>
          <div className="ui-detail">
            <dt>Condition Score</dt>
            <dd>{clean(visit.condition) || "None"}</dd>
          </div>
          <div className="ui-detail">
            <dt>Follow-Up Needed</dt>
            <dd>{clean(visit.followUpNeeded) || "Not set"}</dd>
          </div>
          <div className="ui-detail">
            <dt>Follow-Up Date</dt>
            <dd>{clean(visit.followUpDate) ? formatDate(visit.followUpDate) : "None"}</dd>
          </div>
          <div className="ui-detail ui-detail-full">
            <dt>Notes</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{clean(visit.notes) || "None"}</dd>
          </div>
        </dl>
      </Card>

      <Card title="Edit History">
        {editHistory.length === 0 ? (
          <p className="ui-card-text">No edits recorded yet.</p>
        ) : (
          <>
            <p className="ui-card-text">
              Last edited by <span className="ui-strong">{clean(latestEdit?.editedBy) || "someone"}</span> on{" "}
              {formatDateTime(latestEdit?.editedAt || "")}
            </p>

            {editHistory.length > 1 ? (
              <div style={{ marginTop: 8 }}>
                <BigButton kind="quiet" onClick={() => setShowFullHistory((v) => !v)} aria-expanded={showFullHistory}>
                  {showFullHistory ? "Hide full history" : `Show full history (${editHistory.length})`}
                </BigButton>
              </div>
            ) : null}

            {showFullHistory ? (
              <ul className="ui-list-plain" style={{ gap: 8, marginTop: 8 }}>
                {editHistory.map((entry) => (
                  <li key={entry.id}>
                    <span className="ui-strong">{clean(entry.editedBy) || "someone"}</span>, {formatDateTime(entry.editedAt)}
                    {entry.changeSummary ? <span className="ui-muted"> · {entry.changeSummary}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Card>

      <Sheet
        open={editing && form !== null}
        title="Edit visit"
        text={clean(visit.accountName) || undefined}
        onClose={cancelEditing}
        busy={saving}
        actions={
          <BigButton busy={saving} busyLabel="Saving…" onClick={() => void handleSave()}>
            Save changes
          </BigButton>
        }
      >
        {form ? (
          <>
            <DraftNotice draft={draft} />
            <Field
              label="Your name"
              hint="Recorded in this visit's edit history."
              value={editedBy}
              onChange={(e) => handleEditedByChange(e.target.value)}
              placeholder="Enter your name"
            />
            <Field label="Visit date" type="date" value={form.date} onChange={(e) => updateForm("date", e.target.value)} />
            <Field label="Visit type" list="visit-type-options" value={form.visitType} onChange={(e) => updateForm("visitType", e.target.value)} />
            <datalist id="visit-type-options">
              {visitTypeOptions.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
            <Field label="Completed by" value={form.completedBy} onChange={(e) => updateForm("completedBy", e.target.value)} />
            <Field
              label="Condition score (0-10)"
              inputMode="decimal"
              value={form.condition}
              onChange={(e) => updateForm("condition", e.target.value)}
              placeholder="0-10"
            />
            <SelectField label="Follow-up needed" value={form.followUpNeeded} onChange={(e) => updateForm("followUpNeeded", e.target.value)}>
              <option value="">Not Set</option>
              <option value="Yes">Yes</option>
              <option value="No">No</option>
            </SelectField>
            <Field label="Follow-up date" optional type="date" value={form.followUpDate} onChange={(e) => updateForm("followUpDate", e.target.value)} />
            <TextAreaField label="Notes" rows={6} value={form.notes} onChange={(e) => updateForm("notes", e.target.value)} />
            {saveError ? <ErrorBox title="The changes were not saved." text={saveError} /> : null}
          </>
        ) : null}
      </Sheet>

      {deletion?.canDelete ? (
        <div className="ui-actions-row" style={{ marginTop: 16 }}>
          <BigButton
            kind="danger"
            onClick={() => {
              setDeleteReason("");
              setDeleteNote("");
              setDeleteError("");
              setDeleteOpen(true);
            }}
          >
            Delete visit
          </BigButton>
        </div>
      ) : null}

      <Sheet
        open={deleteOpen}
        title="Delete visit?"
        text="Why? The visit is hidden everywhere (lists, Last visited, reports, At risk) but kept. The owner can restore it."
        onClose={() => setDeleteOpen(false)}
        busy={deleting}
        actions={
          <BigButton kind="danger" busy={deleting} busyLabel="Deleting…" onClick={() => void confirmDelete()}>
            Delete visit
          </BigButton>
        }
      >
        <div className="ui-chips" role="group" aria-label="Why?" style={{ flexWrap: "wrap" }}>
          {DELETE_REASONS.map((reason) => (
            <button key={reason} type="button" className="ui-chip" aria-pressed={deleteReason === reason} onClick={() => setDeleteReason(reason)}>
              {reason}
            </button>
          ))}
        </div>
        <TextAreaField
          label="Note"
          optional={deleteReason !== "Other"}
          rows={3}
          value={deleteNote}
          onChange={(e) => setDeleteNote(e.target.value)}
          placeholder={deleteReason === "Other" ? "Say why" : "Anything to add"}
        />
        {deleteError ? <ErrorBox title="The visit was not deleted." text={deleteError} /> : null}
      </Sheet>

      <Sheet
        open={dismissOpen}
        title="Not a visit?"
        text="Gas, lunch, passing by. The stop never counts as a visit. If this auto visit has notes, it is kept (not counted); with no notes, it is removed."
        onClose={() => setDismissOpen(false)}
        busy={dismissing}
        actions={
          <BigButton busy={dismissing} busyLabel="Saving…" onClick={() => void confirmDismiss()}>
            Mark not a visit
          </BigButton>
        }
      >
        <div className="ui-chips" role="group" aria-label="Quick reason" style={{ flexWrap: "wrap" }}>
          {["Gas", "Lunch", "Passing by"].map((reason) => (
            <button key={reason} type="button" className="ui-chip" aria-pressed={dismissReason === reason} onClick={() => setDismissReason(dismissReason === reason ? "" : reason)}>
              {reason}
            </button>
          ))}
        </div>
        <Field label="Reason" optional value={dismissReason} onChange={(e) => setDismissReason(e.target.value)} placeholder="Gas, lunch, passing by…" />
        {/* Ignored places (Settings -> Bouncie): stops at this account are never picked up again. */}
        <label className="ui-toggle" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={dismissIgnore} onChange={(e) => setDismissIgnore(e.target.checked)} />
          <span>Never pick up stops at this account again.</span>
        </label>
        {dismissError ? <ErrorBox title="That did not work." text={dismissError} /> : null}
      </Sheet>
    </Screen>
  );
}
