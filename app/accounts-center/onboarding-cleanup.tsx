"use client";

// Owner only, on Accounts Center -> New accounts: two one-time cleanups.
// Each shows its list first; nothing changes until the owner ticks rows and taps.
//   1. Stuck at step 8: accounts waiting on the first-clean follow-up, with any
//      visit (or vehicle stop) since their start date -> "Mark selected live".
//   2. Onboarding to-dos to close: open ones whose step is already done or whose
//      account is already Live -> "Close selected" (Done, calendar event marked Done).
// Server: app/api/account-flow (?cleanup=1, actions markLive / closeToDos).

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, friendlyDate, showToast } from "@/app/ui";

type Visit = { visitId: string; date: string; type: string; who: string; vehicleStop: boolean };
type Stuck = { accountId: string; accountName: string; manager: string; startDate: string; stepSince: string; visits: Visit[] };
type ToDo = { toDoId: string; accountId: string; accountName: string; why: string; dueDate: string; assignedTo: string; step: string; reason: string };

export default function OnboardingCleanup({ onChanged }: { onChanged: () => void }) {
  const [owner, setOwner] = useState(false);
  const [open, setOpen] = useState(false);
  const [stuck, setStuck] = useState<Stuck[] | null>(null);
  const [toDos, setToDos] = useState<ToDo[] | null>(null);
  const [pickedLive, setPickedLive] = useState<Set<string>>(new Set());
  const [pickedToDos, setPickedToDos] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/session-role", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { role?: string }) => setOwner(data.role === "owner"))
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setError("");
    const response = await fetch("/api/account-flow?cleanup=1", { cache: "no-store" }).catch(() => null);
    const data = response ? ((await response.json().catch(() => ({}))) as { success?: boolean; error?: string; stuck?: Stuck[]; toDos?: ToDo[] }) : {};
    if (!data.success) {
      setError(data.error || "The lists did not load.");
      return;
    }
    setStuck(data.stuck ?? []);
    setToDos(data.toDos ?? []);
    setPickedLive(new Set());
    setPickedToDos(new Set());
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  async function run(action: "markLive" | "closeToDos", ids: string[]) {
    setBusy(action);
    setError("");
    try {
      const response = await fetch("/api/account-flow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; done?: string[]; failed?: { accountId: string; error: string }[]; closed?: number };
      if (!data.success) throw new Error(data.error || "That did not save.");
      if (action === "markLive") {
        showToast(`${data.done?.length ?? 0} account${data.done?.length === 1 ? "" : "s"} marked live ✓`);
        if (data.failed?.length) setError(`${data.failed.length} did not: ${data.failed.map((f) => f.error).join("; ")}`);
      } else {
        showToast(`${data.closed ?? 0} to-do${data.closed === 1 ? "" : "s"} closed ✓`);
      }
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save.");
    } finally {
      setBusy("");
    }
  }

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  if (!owner) return null;
  if (!open) {
    return (
      <div className="ui-more-actions">
        <BigButton kind="second" onClick={() => setOpen(true)}>
          Owner cleanup: stuck at step 8 and old onboarding to-dos
        </BigButton>
      </div>
    );
  }

  return (
    <>
      <Card title="Stuck at step 8 (owner)">
        <p className="ui-muted">Accounts waiting on the first-clean follow-up. Nothing changes until you tick and tap Mark selected live.</p>
        {stuck === null ? <p className="ui-muted">Loading…</p> : null}
        {stuck?.length === 0 ? <p className="ui-muted">None ✓</p> : null}
        {stuck?.length ? (
          <ul className="cleanup-list">
            {stuck.map((row) => {
              const visit = row.visits[0];
              return (
                <li key={row.accountId}>
                  <label className="cleanup-row">
                    <input type="checkbox" checked={pickedLive.has(row.accountId)} onChange={() => setPickedLive((s) => toggle(s, row.accountId))} />
                    <span>
                      <span className="ui-strong">{row.accountName}</span>
                      <span className="ui-muted">
                        {" "}
                        · {row.manager || "no manager"} · started {row.startDate ? friendlyDate(row.startDate) : "no start date"}
                      </span>
                      <br />
                      {visit ? (
                        <span>
                          {visit.vehicleStop ? "🚗 Vehicle stop" : "Visited"} {friendlyDate(visit.date)}
                          {visit.vehicleStop ? "" : ` (${visit.type || "visit"}${visit.who ? `, ${visit.who}` : ""})`}
                          {row.visits.length > 1 ? ` + ${row.visits.length - 1} more` : ""}
                        </span>
                      ) : (
                        <span className="ui-muted">No visit since the start date</span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        ) : null}
        {stuck?.length ? (
          <div className="ui-actions-row">
            <BigButton kind="quiet" onClick={() => setPickedLive(new Set(stuck.filter((r) => r.visits.length).map((r) => r.accountId)))}>
              Tick the ones with a visit
            </BigButton>
            <BigButton busy={busy === "markLive"} busyLabel="Saving…" disabled={!pickedLive.size || Boolean(busy)} onClick={() => void run("markLive", [...pickedLive])}>
              Mark selected live ({pickedLive.size})
            </BigButton>
          </div>
        ) : null}
      </Card>

      <Card title="Onboarding to-dos to close (owner)">
        <p className="ui-muted">Open to-dos whose step is already done, or whose account is already live. Nothing changes until you tick and tap Close selected.</p>
        {toDos === null ? <p className="ui-muted">Loading…</p> : null}
        {toDos?.length === 0 ? <p className="ui-muted">None ✓</p> : null}
        {toDos?.length ? (
          <ul className="cleanup-list">
            {toDos.map((row) => (
              <li key={row.toDoId}>
                <label className="cleanup-row">
                  <input type="checkbox" checked={pickedToDos.has(row.toDoId)} onChange={() => setPickedToDos((s) => toggle(s, row.toDoId))} />
                  <span>
                    <span className="ui-strong">{row.accountName}</span>: {row.why || "(no words)"}
                    <br />
                    <span className="ui-muted">
                      {row.assignedTo || "nobody"}
                      {row.dueDate ? ` · due ${friendlyDate(row.dueDate)}` : ""} · {row.reason}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : null}
        {toDos?.length ? (
          <div className="ui-actions-row">
            <BigButton kind="quiet" onClick={() => setPickedToDos(new Set(toDos.map((r) => r.toDoId)))}>
              Tick all
            </BigButton>
            <BigButton busy={busy === "closeToDos"} busyLabel="Closing…" disabled={!pickedToDos.size || Boolean(busy)} onClick={() => void run("closeToDos", [...pickedToDos])}>
              Close selected ({pickedToDos.size})
            </BigButton>
          </div>
        ) : null}
      </Card>

      {error ? <p role="alert">{error}</p> : null}
      <div className="ui-more-actions">
        <BigButton kind="quiet" onClick={() => setOpen(false)}>
          Hide the cleanup
        </BigButton>
      </div>
    </>
  );
}
