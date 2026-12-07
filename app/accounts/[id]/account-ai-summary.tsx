"use client";

// The "Summary" button in the account page's blue banner: Muse's summary of
// this account (app/api/account-ai-summary): why it needs attention, what
// happened last, the next 2 or 3 things to do. Asked for only when tapped.
// A failure or a slow answer shows a short message here and nothing else on
// the page changes. Read only: nothing is saved or sent.

import { useRef, useState } from "react";
import { BigButton, Card } from "@/app/ui";
import type { AccountAttention } from "@/lib/museAccountSummary";

/** Longer than the server's own 30 s Muse limit, so its message usually arrives first. */
const WAIT_MS = 45_000;
const TRY_AGAIN = "The summary did not come back. Try again in a minute.";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "done"; summary: AccountAttention } | { kind: "error"; message: string };

export default function AccountAiSummary({ accountId }: { accountId: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const asking = useRef<AbortController | null>(null);

  async function ask() {
    asking.current?.abort();
    const controller = new AbortController();
    asking.current = controller;
    const timer = setTimeout(() => controller.abort(), WAIT_MS);
    setState({ kind: "loading" });
    try {
      const response = await fetch(`/api/account-ai-summary?accountId=${encodeURIComponent(accountId)}`, { cache: "no-store", signal: controller.signal });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; summary?: AccountAttention };
      if (asking.current !== controller) return;
      setState(data.success && data.summary ? { kind: "done", summary: data.summary } : { kind: "error", message: data.error || TRY_AGAIN });
    } catch {
      if (asking.current !== controller) return;
      setState({ kind: "error", message: controller.signal.aborted ? "The summary took too long. Try again in a minute." : TRY_AGAIN });
    } finally {
      clearTimeout(timer);
    }
  }

  const loading = state.kind === "loading";
  return (
    <div className="ai-summary account-detail-print-hide">
      <BigButton kind="second" onClick={ask} busy={loading} busyLabel="Making the summary…" aria-expanded={state.kind === "done"}>
        {state.kind === "done" ? "Summary again" : "Summary"}
      </BigButton>
      {state.kind !== "idle" ? (
        <div className="ai-summary-card" role="status" aria-live="polite">
          <Card title="Summary">
            {loading ? <p className="ui-muted">Reading this account… this takes about 5 seconds.</p> : null}
            {state.kind === "error" ? <p>{state.message}</p> : null}
            {state.kind === "done" ? (
              <>
                <p className="ai-summary-label">Why</p>
                <p>{state.summary.whyAttention}</p>
                <p className="ai-summary-label">What happened last</p>
                <p>{state.summary.whatHappenedLast}</p>
                <p className="ai-summary-label">Next actions</p>
                <ol className="ai-summary-actions">
                  {state.summary.nextActions.map((action, index) => (
                    <li key={index}>{action}</li>
                  ))}
                </ol>
                <p className="ui-muted ai-summary-note">Made by Muse (AI) from this account&apos;s records. Check before acting.</p>
              </>
            ) : null}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
