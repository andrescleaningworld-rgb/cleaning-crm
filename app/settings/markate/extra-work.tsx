"use client";

// Settings -> Markate -> Extra work (owner): Markate work orders and accepted
// estimates -> Extra Jobs + Sales (lib/pg/markate-extra-work.ts).
//   - the on/off switch (OFF to start) and the start day (2027-01-01 at the earliest)
//   - Needs a match: pick the CRM account, or skip
//   - Dry run: pick days; reads Markate and writes nothing; what it WOULD do,
//     totals, work order status counts, CSV download
//   - the log of what the import did
// Server: app/api/markate/extra-work. Read-only against Markate.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, ErrorBox, Field, StatusPill, friendlyDate, showToast } from "@/app/ui";
import AccountPickerField, { type PickedAccount } from "@/app/components/AccountPickerField";
import { EARLIEST_DAY } from "@/lib/markateExtraWork";

type Settings = { importOn: boolean; startDate: string; updatedBy: string; updatedAt: string; running: boolean; lastRunAt: string; lastRunError: string; lastRunCounts: Record<string, number> };
type LogEntry = { id: string; refs: string; customer: string; address: string; description: string; amount: number; jobDate: string; status: string; done: string; outcome: string; reason: string; accountName: string; extraJobId: string; decidedBy: string; foundAt: string };
type Outcome = "created" | "linked" | "skipped" | "needs_match" | "already";
type ResultRow = { key: string; refs: string; customer: string; address: string; jobDate: string; amount: number; description: string; status: string; done: string; outcome: Outcome; reason: string; account: string };
type RunResult = { from: string; to: string; rows: ResultRow[]; counts: Record<Outcome, number>; totals: Record<Outcome, number>; statusCounts: Record<string, number>; workOrdersRead: number; estimatesRead: number; finished: boolean; notes: string[] };

const PAGE = 50;
const OUTCOME_LABEL: Record<string, string> = {
  created: "Created",
  linked: "Linked",
  skipped: "Skipped",
  needs_match: "Needs a match",
  already: "Already in the CRM",
  dismissed: "Skipped by staff",
};
const DRY_LABEL: Record<Outcome, string> = { created: "Would create", linked: "Would link", skipped: "Skipped", needs_match: "Needs a match", already: "Already in the CRM" };
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pillKind = (outcome: string) => (outcome === "created" || outcome === "linked" ? "done" : outcome === "needs_match" ? "waiting" : "off");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch("/api/markate/extra-work", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || data.success !== true) throw new Error(String(data.error ?? "That did not work. Try again."));
  return data;
}

/** The dry run as a CSV file (opens in Excel / Google Sheets). */
function downloadCsv(result: RunResult) {
  const cell = (value: string | number) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
  const lines = [
    ["Outcome", "WO / EST", "Markate customer", "Address", "Job day", "Amount (before tax)", "Job", "Markate status", "Done", "CRM account", "Why"].join(","),
    ...result.rows.map((row) => [DRY_LABEL[row.outcome], row.refs, row.customer, row.address, row.jobDate, row.amount.toFixed(2), row.description, row.status, row.done, row.account, row.reason].map(cell).join(",")),
  ];
  const url = URL.createObjectURL(new Blob([`${lines.join("\r\n")}\r\n`], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `markate-extra-work-dry-run-${result.from}-to-${result.to}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (pages <= 1) return null;
  return (
    <div className="ui-actions-row" style={{ marginTop: 12 }}>
      <BigButton kind="quiet" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </BigButton>
      <span className="ui-muted">
        Page {page} of {pages}
      </span>
      <BigButton kind="quiet" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </BigButton>
    </div>
  );
}

function NeedsMatchRow({ entry, onDone }: { entry: LogEntry; onDone: () => void }) {
  const [account, setAccount] = useState<PickedAccount | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function act(action: "pick" | "dismiss") {
    setError("");
    setBusy(action);
    try {
      const data = await post(action === "pick" ? { action, logId: entry.id, accountId: account?.id } : { action, logId: entry.id });
      showToast(action === "pick" ? `Done: ${Number(data.done) || 1} brought in for ${account?.name}.` : "Skipped.");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setBusy("");
    }
  }
  return (
    <li className="ui-acct">
      <span className="ui-acct-name">
        {entry.customer} · {money(entry.amount)} · {entry.jobDate ? friendlyDate(entry.jobDate) : ""}
      </span>
      <span className="ui-acct-line">
        {entry.refs} · {entry.address || "No address in Markate"}
      </span>
      <span className="ui-acct-line">{entry.description}</span>
      <span className="ui-acct-line ui-strong">{entry.reason}</span>
      <AccountPickerField label="CRM account" value={account} onChange={setAccount} />
      {error ? <span role="alert">{error}</span> : null}
      <span className="ui-actions-row">
        <BigButton busy={busy === "pick"} busyLabel="Saving…" disabled={!account || busy !== ""} onClick={() => void act("pick")}>
          Use this account
        </BigButton>
        <BigButton kind="quiet" busy={busy === "dismiss"} busyLabel="Skipping…" disabled={busy !== ""} onClick={() => void act("dismiss")}>
          Skip
        </BigButton>
      </span>
    </li>
  );
}

export default function MarkateExtraWork() {
  const [state, setState] = useState<"loading" | "ready" | "off" | "failed">("loading");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connected, setConnected] = useState(false);
  const [needsMatch, setNeedsMatch] = useState<LogEntry[]>([]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [logPage, setLogPage] = useState(1);
  const [on, setOn] = useState(false);
  const [startDate, setStartDate] = useState(EARLIEST_DAY);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dry, setDry] = useState<RunResult | null>(null);
  const [dryPage, setDryPage] = useState(1);
  const [dryFilter, setDryFilter] = useState<Outcome | "">("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/markate/extra-work?view=settings", { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; ready?: boolean; connected?: boolean; settings?: Settings; needsMatch?: LogEntry[]; log?: LogEntry[] };
      if (!response.ok || !data.success) throw new Error("failed");
      if (!data.ready || !data.settings) return setState("off");
      setSettings(data.settings);
      setOn(data.settings.importOn);
      setStartDate(data.settings.startDate);
      setConnected(data.connected === true);
      setNeedsMatch(data.needsMatch ?? []);
      setLog(data.log ?? []);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, []);

  useEffect(() => {
    void load();
    const now = today();
    setTo(now);
    setFrom(`${now.slice(0, 7)}-01`);
  }, [load]);

  async function save() {
    setError("");
    if (startDate < EARLIEST_DAY) return setError("The start day cannot be before Jan 1, 2027.");
    setBusy("save");
    try {
      const data = await post({ action: "save", importOn: on, startDate });
      setSettings(data.settings as Settings);
      showToast(on ? "Extra work import is ON." : "Extra work import is OFF.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save.");
    } finally {
      setBusy("");
    }
  }

  async function dryRun() {
    setError("");
    setBusy("dry");
    setDry(null);
    try {
      const data = await post({ action: "dryRun", from, to });
      setDry(data.result as RunResult);
      setDryPage(1);
      setDryFilter("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The dry run did not finish.");
    } finally {
      setBusy("");
    }
  }

  if (state === "loading") return null;
  if (state === "off")
    return (
      <Card title="Extra work → Extra Jobs + Sales">
        <p className="ui-muted">Not set up in this database yet (database update 109).</p>
      </Card>
    );
  if (state === "failed") return <ErrorBox title="Extra work settings did not load." onRetry={() => void load()} />;

  const dryRows = dry ? dry.rows.filter((row) => !dryFilter || row.outcome === dryFilter) : [];
  const last = settings?.lastRunAt ? `Last run ${friendlyDate(settings.lastRunAt)}: ${Object.entries(settings.lastRunCounts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${OUTCOME_LABEL[k]?.toLowerCase() ?? k}`).join(", ") || "nothing new"}.` : "Has not run yet.";

  return (
    <>
      <Card title="Extra work → Extra Jobs + Sales">
        <p className="ui-muted">
          Markate work orders (and accepted estimates with no work order) become an Extra Job &ldquo;From Markate&rdquo; and its Sale (One-time 10%), for the account&apos;s manager, with a &ldquo;Fill in sub pay&rdquo; paper in their Pin Board square. Skipped: $0, Withdrawn, Cleaning World&apos;s own, and the monthly cleaning lines. Amounts before tax. Read-only: nothing is ever changed in Markate.
        </p>
        <label className="ui-check" style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, marginTop: 12 }}>
          <input type="checkbox" checked={on} disabled={busy !== ""} onChange={(event) => setOn(event.target.checked)} style={{ width: 22, height: 22 }} />
          <span className="ui-strong">Bring Markate extra work in (every 30 minutes)</span>
        </label>
        <Field label="Start day" hint="Nothing before this day comes in. Jan 1, 2027 at the earliest." type="date" min={EARLIEST_DAY} value={startDate} disabled={busy !== ""} onChange={(event) => setStartDate(event.target.value)} />
        <div style={{ marginTop: 12 }}>
          <BigButton busy={busy === "save"} busyLabel="Saving…" disabled={busy !== ""} onClick={() => void save()}>
            Save
          </BigButton>
        </div>
        <p className="ui-muted" style={{ marginTop: 12 }}>
          {settings?.importOn ? "ON." : "OFF."} {settings?.running ? "Running now." : last}
          {settings?.lastRunError && settings.lastRunError !== "Switched off." ? ` Problem: ${settings.lastRunError}` : ""}
          {!connected ? " Markate is not connected." : ""}
        </p>
      </Card>

      <Card title={`Needs a match (${needsMatch.length})`}>
        {needsMatch.length === 0 ? (
          <p className="ui-muted">Nothing waiting. When the import can&apos;t tell which account a Markate customer is, it waits here.</p>
        ) : (
          <ul className="ui-acct-list">
            {needsMatch.map((entry) => (
              <NeedsMatchRow key={entry.id} entry={entry} onDone={() => void load()} />
            ))}
          </ul>
        )}
      </Card>

      <Card title="Dry run">
        <p className="ui-muted">Pick days. It reads Markate and shows what the import would do. It writes nothing: no extra jobs, sales, papers or log.</p>
        <div className="ui-actions-row">
          <Field label="From" type="date" value={from} disabled={busy !== ""} onChange={(event) => setFrom(event.target.value)} />
          <Field label="To" type="date" value={to} disabled={busy !== ""} onChange={(event) => setTo(event.target.value)} />
        </div>
        <div style={{ marginTop: 12 }}>
          <BigButton kind="second" busy={busy === "dry"} busyLabel="Reading Markate… (up to 4 minutes)" disabled={busy !== "" || !connected || !from || !to} onClick={() => void dryRun()}>
            Dry run
          </BigButton>
        </div>
        {error ? (
          <p role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        ) : null}
        {dry ? (
          <div style={{ marginTop: 16 }}>
            <p className="ui-strong">
              {friendlyDate(dry.from)} – {friendlyDate(dry.to)}: read {dry.workOrdersRead} work orders and {dry.estimatesRead} accepted estimates{dry.finished ? "." : " (stopped early, see below)."}
            </p>
            <ul className="ui-acct-list">
              {(["created", "linked", "needs_match", "skipped", "already"] as Outcome[]).map((outcome) => (
                <li key={outcome} className="ui-acct">
                  <span className="ui-acct-name">
                    {DRY_LABEL[outcome]}: {dry.counts[outcome]}
                  </span>
                  <span className="ui-acct-line">{money(dry.totals[outcome])} before tax</span>
                </li>
              ))}
            </ul>
            <p className="ui-muted">
              Work orders by Markate status:{" "}
              {Object.entries(dry.statusCounts)
                .map(([status, n]) => `${status} ${n}`)
                .join(" · ") || "none"}
            </p>
            {dry.notes.map((note) => (
              <p key={note} className="ui-muted">
                {note}
              </p>
            ))}
            <div className="ui-actions-row">
              <BigButton kind="second" disabled={dry.rows.length === 0} onClick={() => downloadCsv(dry)}>
                Download CSV
              </BigButton>
              <label className="ui-field">
                <span className="ui-label">Show</span>
                <select
                  className="ui-input"
                  value={dryFilter}
                  onChange={(event) => {
                    setDryFilter(event.target.value as Outcome | "");
                    setDryPage(1);
                  }}
                >
                  <option value="">All ({dry.rows.length})</option>
                  {(["created", "linked", "needs_match", "skipped", "already"] as Outcome[]).map((outcome) => (
                    <option key={outcome} value={outcome}>
                      {DRY_LABEL[outcome]} ({dry.counts[outcome]})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ul className="ui-acct-list" style={{ marginTop: 12 }}>
              {dryRows.slice((dryPage - 1) * PAGE, dryPage * PAGE).map((row) => (
                <li key={row.key} className="ui-acct">
                  <span className="ui-acct-name">
                    {row.refs} · {row.customer} · {money(row.amount)}
                  </span>
                  <span className="ui-actions-row">
                    <StatusPill kind={pillKind(row.outcome)}>{DRY_LABEL[row.outcome]}</StatusPill>
                  </span>
                  <span className="ui-acct-line">
                    {row.jobDate ? friendlyDate(row.jobDate) : "No day"} · {row.status}
                    {row.done ? ` · ${row.done}` : ""}
                  </span>
                  <span className="ui-acct-line">{row.description}</span>
                  <span className="ui-acct-line ui-strong">
                    {row.account ? `${row.account}: ` : ""}
                    {row.reason}
                  </span>
                </li>
              ))}
            </ul>
            <Pager page={dryPage} total={dryRows.length} onPage={setDryPage} />
          </div>
        ) : null}
      </Card>

      <Card title="Log">
        {log.length === 0 ? (
          <p className="ui-muted">Nothing yet. Every work order the import looks at is listed here, with what it did and why.</p>
        ) : (
          <>
            <ul className="ui-acct-list">
              {log.slice((logPage - 1) * PAGE, logPage * PAGE).map((entry) => (
                <li key={entry.id} className="ui-acct">
                  <span className="ui-acct-name">
                    {entry.refs} · {entry.customer} · {money(entry.amount)}
                  </span>
                  <span className="ui-actions-row">
                    <StatusPill kind={pillKind(entry.outcome)}>{OUTCOME_LABEL[entry.outcome] ?? entry.outcome}</StatusPill>
                  </span>
                  <span className="ui-acct-line">
                    {entry.jobDate ? friendlyDate(entry.jobDate) : ""} · {entry.status}
                    {entry.done ? ` · ${entry.done}` : ""}
                  </span>
                  <span className="ui-acct-line">
                    {entry.accountName ? `${entry.accountName}: ` : ""}
                    {entry.reason}
                    {entry.extraJobId ? (
                      <>
                        {" "}
                        · <a href={`/extra-jobs/${entry.extraJobId}`}>Open the extra job</a>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <Pager page={logPage} total={log.length} onPage={setLogPage} />
          </>
        )}
      </Card>
    </>
  );
}
