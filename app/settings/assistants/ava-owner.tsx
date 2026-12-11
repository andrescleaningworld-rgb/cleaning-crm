"use client";

// Settings → Assistants, the owner's Ava cards:
//   Ava: suggestions to approve   notes Ava suggests (from what a person said in a
//                                 chat) and corrections people gave her
//                                 (/api/ava/suggestions). Edit the words, then
//                                 approve as that person's note or as a company
//                                 note, or reject. Nothing is used before that.
//   Ava: nightly check            the last run, Preview (a dry run: what it would
//                                 pin tonight, changes nothing) and Run now
//                                 (/api/ava/nightly).
// Both need migration 117; before it they say so.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, EmptyState, ErrorBox, SkeletonList, TextAreaField, showToast } from "@/app/ui";
import { formatCrewDateTime } from "@/lib/crewDateTime";

type Suggestion = { id: string; kind: "note" | "correction"; source: string; personName: string; text: string; avaSaid: string; personSaid: string; why: string; createdAt: string };
type Paper = { itemId: string; squareName: string; title: string; notes: string; summary: boolean };
type RunResult = { dryRun: boolean; counts: Record<string, number>; papers: Paper[]; pinned: number; updated: number; reopened: number; takenDown: number; questions: { total: number; gaps: number } | null; errors: string[] };
type LastRun = { startedAt: string; finishedAt: string | null; ok: boolean | null; summary: Record<string, unknown>; error: string };

const line = { borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8 } as const;
const CHECK_NAMES: Record<string, string> = { complaints: "Complaints above normal", "no-visit": "No visit 30+ days", supplies: "Unusual supply orders", "sub-score": "Sub score drops", coi: "Insurance expiring", mood: "Mood getting worse" };

async function call<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const json = (await response.json().catch(() => ({}))) as T & { success?: boolean; error?: string };
  if (!response.ok || !json.success) throw new Error(json.error || "That did not work. Try again.");
  return json;
}

export default function AvaOwner() {
  const [ready, setReady] = useState<boolean | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const [s, n] = await Promise.all([
        call<{ ready: boolean; suggestions: Suggestion[] }>("/api/ava/suggestions"),
        call<{ ready: boolean; lastRun: LastRun | null }>("/api/ava/nightly"),
      ]);
      setReady(s.ready && n.ready);
      setSuggestions(s.suggestions);
      setLastRun(n.lastRun);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(item: Suggestion, decision: "personal" | "company" | "reject") {
    setBusy(`${decision}-${item.id}`);
    try {
      await call("/api/ava/suggestions", { id: item.id, decision, text: edits[item.id] ?? item.text });
      showToast(decision === "reject" ? "Rejected ✓" : decision === "company" ? "Added as a company note ✓" : `Added to ${item.personName}'s notes ✓`);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That did not save.", "bad");
    } finally {
      setBusy("");
    }
  }

  async function nightly(action: "preview" | "run") {
    setBusy(action);
    try {
      const json = await call<RunResult>("/api/ava/nightly", { action });
      setResult(json);
      if (action === "run") {
        showToast("Nightly check done ✓");
        await load();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "It did not run.", "bad");
    } finally {
      setBusy("");
    }
  }

  if (error) return <ErrorBox title="Ava's owner cards did not load" text={error} onRetry={() => void load()} />;
  if (suggestions === null) return <SkeletonList />;

  const notReady = <p className="ui-muted">Not set up on this database yet (migration 117 has not run).</p>;
  const last = lastRun?.summary ?? {};

  return (
    <>
      <Card title="Ava: suggestions to approve" right={<span className="ui-muted">{suggestions.length}</span>}>
        <div className="ui-stack">
          <p className="ui-muted">
            Notes Ava suggests from what people told her or habits she noticed in how they use her, and corrections people gave her. Change the words if you like, then add it to that person&apos;s notes or as a company note,
            or reject it. Nothing is used until you approve it. Never made from what customers or subs write.
          </p>
          {!ready ? notReady : null}
          {ready && suggestions.length === 0 ? <EmptyState title="Nothing waiting" text="New suggestions show up here after people talk to Ava." /> : null}
          {suggestions.map((item) => (
            <div key={item.id} className="ui-stack" style={line}>
              <p className="ui-muted">
                {item.kind === "correction" ? "Correction" : item.source === "habit" ? "Habit Ava noticed" : "Suggested note"} · {item.personName || "Someone"} · {formatCrewDateTime(item.createdAt)}
              </p>
              {item.kind === "correction" ? (
                <p>
                  Ava said: &quot;{item.avaSaid}&quot; · {item.personName || "They"} said: &quot;{item.personSaid}&quot;
                </p>
              ) : item.why ? (
                <p className="ui-muted">Why: {item.why}</p>
              ) : null}
              <TextAreaField label="The note" value={edits[item.id] ?? item.text} maxLength={300} rows={2} onChange={(event) => setEdits((now) => ({ ...now, [item.id]: event.target.value }))} />
              <div className="ui-actions-row">
                <BigButton kind="second" busy={busy === `personal-${item.id}`} disabled={Boolean(busy)} onClick={() => void decide(item, "personal")}>
                  {`Add to ${item.personName || "their"} notes`}
                </BigButton>
                <BigButton kind="second" busy={busy === `company-${item.id}`} disabled={Boolean(busy)} onClick={() => void decide(item, "company")}>
                  Add as company note
                </BigButton>
                <BigButton kind="quiet" busy={busy === `reject-${item.id}`} disabled={Boolean(busy)} onClick={() => void decide(item, "reject")}>
                  Reject
                </BigButton>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Ava: nightly check">
        <div className="ui-stack">
          <p className="ui-muted">
            Every night Ava checks active accounts for complaints above normal, no visit in 30+ days, unusual supply orders, sub score drops and insurance expiring, and pins
            what she finds in the manager&apos;s square and yours. No-visit is one list per manager; more than 5 of anything for one manager is one summary paper. Your square also
            gets one paper with the week&apos;s questions the guide couldn&apos;t answer.
          </p>
          {lastRun ? (
            <p>
              Last run {formatCrewDateTime(lastRun.startedAt)}
              {lastRun.finishedAt ? "" : " (still running)"}
              {lastRun.ok === false ? ` · had a problem: ${lastRun.error}` : ""}
              {typeof last.pinned === "number" ? ` · ${last.pinned} pinned, ${String(last.updated ?? 0)} updated, ${String(last.takenDown ?? 0)} taken down` : ""}
            </p>
          ) : ready ? (
            <p className="ui-muted">It has not run yet.</p>
          ) : (
            notReady
          )}
          <div className="ui-actions-row">
            <BigButton kind="second" busy={busy === "preview"} busyLabel="Checking…" disabled={Boolean(busy)} onClick={() => void nightly("preview")}>
              Preview tonight&apos;s check
            </BigButton>
            {ready ? (
              <BigButton kind="quiet" busy={busy === "run"} busyLabel="Running…" disabled={Boolean(busy)} onClick={() => void nightly("run")}>
                Run it now
              </BigButton>
            ) : null}
          </div>
          {result ? (
            <div className="ui-stack" style={line}>
              <p className="ui-strong">{result.dryRun ? "Preview: nothing was pinned." : `Done: ${result.pinned} pinned, ${result.updated} updated, ${result.reopened} back up, ${result.takenDown} taken down.`}</p>
              <p>
                {Object.entries(result.counts)
                  .map(([key, n]) => `${CHECK_NAMES[key] ?? key}: ${n}`)
                  .join(" · ")}
              </p>
              {result.errors.length ? <p className="ui-muted">Problems: {result.errors.join(" | ")}</p> : null}
              {result.papers.length === 0 ? <p className="ui-muted">No papers.</p> : null}
              {result.papers.map((paper) => (
                <div key={paper.itemId}>
                  <p>
                    <strong>{paper.squareName}</strong> · {paper.title}
                  </p>
                  <p className="ui-muted">{paper.notes}</p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </Card>
    </>
  );
}
