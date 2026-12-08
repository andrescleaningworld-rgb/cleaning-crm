"use client";

// CW Now crew problem reports on the account's CW Now card, plus a link to
// that account's supply orders. Moved here from the old Team Hub account tab
// (removed Dec 2026) unchanged; the API it calls is still named
// /api/admin/team-hub/issues because CW Now's problems live in hub_issues.
import { useEffect, useState, useCallback } from "react";
import TranslatedText from "./TranslatedText";
import { formatCrewDateTime } from "@/lib/crewDateTime";

type Issue = {
  id: number;
  category: string;
  note: string;
  noteEnglish: string | null;
  noteLanguage: string | null;
  status: "open" | "resolved";
  runId: number | null;
  workerFirstName: string | null;
  complaintId: string | null;
  createdAt: string;
  photos: string[];
};

// On the account's CW Now card (app/components/ChecklistTemplateEditor.tsx):
// that account's CW Now problem reports (hub_issues rows with
// crew_link_account_id) — one-tap status, photos, English-first notes and
// "Promote to complaint" for the problems the crews sent. Their supply orders are in the one Supply Orders
// inbox (lib/pg/shelves.ts); this links there.
export function OrdersAndProblems({
  crewLinkAccountId,
  accountId,
  accountName,
}: {
  crewLinkAccountId: string;
  accountId: string;
  accountName: string;
}) {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [loading, setLoading] = useState(true);
  const query = `crewLinkAccountId=${encodeURIComponent(crewLinkAccountId)}`;
  const sourceLabel = "CW Now";

  const load = useCallback(async () => {
    const issuesRes = await fetch(`/api/admin/team-hub/issues?${query}`, { cache: "no-store" });
    const issuesData = await issuesRes.json();
    setIssues(issuesData.issues ?? []);
    setLoading(false);
  }, [query]);

  useEffect(() => {
    // Initial data load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function setIssueStatus(id: number, status: Issue["status"]) {
    await fetch("/api/admin/team-hub/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setStatus", id, status }),
    });
    await load();
  }

  if (loading) return null;

  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm space-y-5">
      <div>
        <h3 className="text-base font-bold text-slate-900">Supply orders</h3>
        <a href={`/supply-orders?accountId=${encodeURIComponent(accountId)}`} className="mt-2 inline-block rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          Open the orders for this account in Supply Orders
        </a>
      </div>

      <div>
        <h3 className="text-base font-bold text-slate-900">Problems reported</h3>
        {issues.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No problems reported.</p>
        ) : (
          <div className="mt-2 divide-y divide-gray-100">
            {issues.map((issue) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                accountId={accountId}
                accountName={accountName}
                sourceLabel={sourceLabel}
                onSetStatus={setIssueStatus}
                onChanged={load}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function IssueRow({
  issue,
  accountId,
  accountName,
  sourceLabel,
  onSetStatus,
  onChanged,
}: {
  issue: Issue;
  accountId: string;
  accountName: string;
  sourceLabel: string;
  onSetStatus: (id: number, status: Issue["status"]) => void;
  onChanged: () => void;
}) {
  const [complaintDraft, setComplaintDraft] = useState("");
  const [saving, setSaving] = useState(false);

  async function saveComplaintId() {
    if (!complaintDraft.trim()) return;
    setSaving(true);
    await fetch("/api/admin/team-hub/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setComplaintId", id: issue.id, complaintId: complaintDraft.trim() }),
    });
    setSaving(false);
    setComplaintDraft("");
    onChanged();
  }

  const promoteUrl = `/complaints/new?accountId=${encodeURIComponent(accountId)}&accountName=${encodeURIComponent(accountName)}&issue=${encodeURIComponent(
    `[${sourceLabel}] ${issue.category}: ${issue.noteEnglish || issue.note}`
  )}`;

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold capitalize text-slate-900">
            {issue.category}
            {issue.runId ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-500">during a checklist run</span> : null}
          </p>
          {issue.note && <p className="text-sm text-slate-700"><TranslatedText original={issue.note} english={issue.noteEnglish} language={issue.noteLanguage} /></p>}
          <p className="text-xs text-slate-500">
            {issue.workerFirstName ?? "Unknown"} · {formatCrewDateTime(issue.createdAt)}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${
            issue.status === "open" ? "bg-red-100 text-red-800" : "bg-green-100 text-green-800"
          }`}
        >
          {issue.status}
        </span>
      </div>

      {issue.photos.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {issue.photos.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element -- remote
                  Vercel Blob thumbnails, one-off admin view, not worth
                  next/image's loader config for this. */}
              <img src={url} alt="" className="h-16 w-16 rounded-lg object-cover" />
            </a>
          ))}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onSetStatus(issue.id, issue.status === "open" ? "resolved" : "open")}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          {issue.status === "open" ? "Resolve" : "Reopen"}
        </button>

        {issue.complaintId ? (
          <span className="text-xs text-slate-500">Complaint: {issue.complaintId}</span>
        ) : (
          <>
            <a href={promoteUrl} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              Promote to complaint
            </a>
            <input
              type="text"
              value={complaintDraft}
              onChange={(e) => setComplaintDraft(e.target.value)}
              placeholder="Paste complaint ID"
              className="min-h-[32px] w-40 rounded-lg border border-gray-300 px-2 text-xs"
            />
            <button
              type="button"
              onClick={saveComplaintId}
              disabled={saving || !complaintDraft.trim()}
              className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Save
            </button>
          </>
        )}
      </div>
    </div>
  );
}
