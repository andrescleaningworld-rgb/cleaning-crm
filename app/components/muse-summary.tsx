"use client";

// Muse's summary of one account (app/api/account-ai-summary): why it needs
// attention, what happened last, the next 2 or 3 things to do. Lives in the
// floating Muse panel (./MuseFloat.tsx); it used to be a button in the
// account page's blue banner. Asked for only when tapped. A failure or a slow
// answer shows a short message here and nothing else changes. Read only:
// nothing is saved or sent.
//
// Cost per tap (Muse price: $1.25 per million input tokens, $4.25 per million
// output tokens; thinking counts as output): about 665 in + 860 out (Safety
// Kleen, Dec 7 2026) ≈ $0.0008 + $0.0037 ≈ $0.0045.

import { useEffect, useRef, useState } from "react";
import { BigButton, Card } from "@/app/ui";
import type { AccountAttention } from "@/lib/museAccountSummary";
import SpeakButton from "./speak-button";
import { looksSpanish, readAloudOn, speak, stopSpeaking, unlockSpeech } from "./muse-voice";

/** Longer than the server's own 30 s Muse limit, so its message usually arrives first. */
const WAIT_MS = 45_000;
const TRY_AGAIN = "The summary did not come back. Try again in a minute.";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "done"; summary: AccountAttention } | { kind: "error"; message: string };

/** What the 🔊 reads: the same words the card shows, with its headings. */
function summaryWords(accountName: string, summary: AccountAttention): string {
  return [
    `${accountName}.`,
    `Why: ${summary.whyAttention}`,
    `What happened last: ${summary.whatHappenedLast}`,
    `Next actions: ${summary.nextActions.map((action, index) => `${index + 1}. ${action}`).join(" ")}`,
  ].join("\n");
}

export default function MuseSummary({ accountId, accountName }: { accountId: string; accountName: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const asking = useRef<AbortController | null>(null);
  // Leaving the panel stops Muse's voice.
  useEffect(() => () => stopSpeaking(), []);

  async function ask() {
    asking.current?.abort();
    const controller = new AbortController();
    asking.current = controller;
    const timer = setTimeout(() => controller.abort(), WAIT_MS);
    // iPhone: speech starts only from a tap, so "Read replies aloud" can speak the summary when it comes.
    unlockSpeech();
    setState({ kind: "loading" });
    try {
      const response = await fetch(`/api/account-ai-summary?accountId=${encodeURIComponent(accountId)}`, { cache: "no-store", signal: controller.signal });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; summary?: AccountAttention };
      if (asking.current !== controller) return;
      setState(data.success && data.summary ? { kind: "done", summary: data.summary } : { kind: "error", message: data.error || TRY_AGAIN });
      if (data.success && data.summary && (await readAloudOn())) {
        const words = summaryWords(accountName, data.summary);
        void speak(words, looksSpanish(words) ? "es" : "en", `summary-${accountId}`);
      }
    } catch {
      if (asking.current !== controller) return;
      setState({ kind: "error", message: controller.signal.aborted ? "The summary took too long. Try again in a minute." : TRY_AGAIN });
    } finally {
      clearTimeout(timer);
    }
  }

  const loading = state.kind === "loading";
  return (
    <div className="ai-summary">
      <BigButton onClick={ask} busy={loading} busyLabel="Making the summary…" aria-expanded={state.kind === "done"}>
        {state.kind === "done" ? "Summary again" : `Summary of ${accountName}`}
      </BigButton>
      {state.kind !== "idle" ? (
        <div className="ai-summary-card" role="status" aria-live="polite">
          <Card title={accountName}>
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
                <SpeakButton
                  id={`summary-${accountId}`}
                  text={summaryWords(accountName, state.summary)}
                  language={looksSpanish(summaryWords(accountName, state.summary)) ? "es" : "en"}
                />
                <p className="ui-muted ai-summary-note">Made by Muse (AI) from this account&apos;s records. Check before acting.</p>
              </>
            ) : null}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
