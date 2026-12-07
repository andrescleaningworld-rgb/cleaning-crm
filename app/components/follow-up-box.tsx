"use client";

// Step 8 of a new account ("First-clean follow-up"): the three quick ways to
// finish it. The same box on the account page's setup list (./account-flow.tsx),
// the New accounts card (app/accounts-center/new-accounts.tsx) and the Pin
// Board pin popup (app/board/board-client.tsx). Server: app/api/account-flow
// (lib/pg/flow-todo-links.ts). Finishing step 8 makes the account Live: status
// Active, off New accounts, its pin to the Done tray, its onboarding to-dos Done.
//
//   - "Visited on <date> — mark follow-up done?"  a visit (or vehicle stop) since the start date; one tap
//   - Log follow-up visit   the normal Add visit form, filled in (type Follow-up, today, you); Save finishes the step
//   - Done by phone         a short note: the step's note + the account's Updates (no email). No visit.

import { useCallback, useEffect, useState } from "react";
import { BigButton, TextAreaField, friendlyDate, showToast } from "@/app/ui";
import { forgetAccountBadges } from "./ready-badge";

type Visit = { visitId: string; date: string; type: string; who: string; vehicleStop: boolean };

const todayNy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** The logged-in staff name (for "visited by" on the follow-up visit). */
function useMyName(): string {
  const [name, setName] = useState("");
  useEffect(() => {
    let live = true;
    fetch("/api/session-role", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { name?: string }) => live && setName(String(data.name ?? "").trim()))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return name;
}

export default function FollowUpBox({
  accountId,
  accountName,
  dueDate,
  returnTo,
  onDone,
}: {
  accountId: string;
  accountName: string;
  dueDate?: string;
  /** Where the visit form goes back to after Save (default: this page). */
  returnTo?: string;
  onDone: () => void;
}) {
  const me = useMyName();
  const [visits, setVisits] = useState<Visit[]>([]);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [back, setBack] = useState(returnTo ?? "");

  const load = useCallback(async () => {
    const response = await fetch(`/api/account-flow?followUpVisits=${encodeURIComponent(accountId)}`, { cache: "no-store" }).catch(() => null);
    const data = response ? ((await response.json().catch(() => ({}))) as { visits?: Visit[] }) : {};
    setVisits(data.visits ?? []);
  }, [accountId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!returnTo) setBack(`${window.location.pathname}${window.location.search}`);
  }, [returnTo]);

  async function send(body: Record<string, unknown>, key: string) {
    setBusy(key);
    setError("");
    try {
      const response = await fetch("/api/account-flow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, accountId }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!data.success) throw new Error(data.error || "That did not save. Try again.");
      showToast("Follow-up done: the account is live ✓");
      forgetAccountBadges();
      setNote("");
      setPhoneOpen(false);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save. Try again.");
    } finally {
      setBusy("");
    }
  }

  const visitHref =
    `/visits/new?followUp=1&accountId=${encodeURIComponent(accountId)}&account=${encodeURIComponent(accountName)}&date=${todayNy()}` +
    (me ? `&manager=${encodeURIComponent(me)}` : "") +
    (back ? `&returnTo=${encodeURIComponent(back)}` : "");
  const last = visits[0];

  return (
    <div className="follow-up-box">
      <p className="ui-card-text">
        Follow up after the first cleaning{dueDate ? ` (due ${friendlyDate(dueDate)})` : ""}. Finishing it makes the account live.
      </p>

      {last ? (
        <div className="follow-up-visited">
          <p className="ui-strong">
            {last.vehicleStop ? "🚗 Vehicle stop" : "Visited"} on {friendlyDate(last.date)}
            {last.vehicleStop ? "" : last.type ? ` (${last.type}${last.who ? `, ${last.who}` : ""})` : last.who ? ` (${last.who})` : ""} — mark follow-up done?
          </p>
          {last.vehicleStop ? <p className="ui-muted">The stop itself stays in Visits → review.</p> : null}
          <BigButton busy={busy === "visit"} busyLabel="Saving…" disabled={Boolean(busy)} onClick={() => void send({ action: "followUpFromVisit", visitId: last.visitId }, "visit")}>
            Yes, follow-up done
          </BigButton>
        </div>
      ) : null}

      <BigButton kind={last ? "second" : "main"} href={visitHref} disabled={Boolean(busy)}>
        Log follow-up visit
      </BigButton>

      {phoneOpen ? (
        <>
          <TextAreaField label="How did the call go?" rows={3} value={note} onChange={(event) => setNote(event.target.value)} disabled={Boolean(busy)} />
          <p className="ui-muted">The note goes to the account&apos;s Updates. No email is sent.</p>
          <div className="ui-actions-row">
            <BigButton busy={busy === "phone"} busyLabel="Saving…" disabled={!note.trim() || Boolean(busy)} onClick={() => void send({ action: "followUpPhone", note }, "phone")}>
              Save: account is live
            </BigButton>
            <BigButton kind="quiet" disabled={Boolean(busy)} onClick={() => setPhoneOpen(false)}>
              Cancel
            </BigButton>
          </div>
        </>
      ) : (
        <BigButton kind="second" disabled={Boolean(busy)} onClick={() => setPhoneOpen(true)}>
          Done by phone
        </BigButton>
      )}

      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
