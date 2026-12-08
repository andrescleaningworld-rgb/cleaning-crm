"use client";

// Settings -> Bouncie (owner or manager): connect Bouncie, the visit rules
// (radius, minimum stop), and the team, employee first: each Staff member
// with their Bouncie vehicle and a Track visits switch. Everyone starts OFF;
// a vehicle that is not a tracked person's is ignored completely.
// When a tracked vehicle parks at an account long enough, a visit is logged
// for its driver (lib/pg/bouncie.ts). Server: app/api/bouncie.
//
// Staff only. No map and no vehicle locations here: only names and settings.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, EmptyState, ErrorBox, Field, Screen, SelectField, SkeletonList, StatusPill, friendlyDate, showToast } from "@/app/ui";
import AccountPickerField from "@/app/components/AccountPickerField";

type Status = { connected: boolean; connectedAt: string; connectedBy: string; bouncieUser: string; lastCheckedAt: string; lastError: string; lastWebhookAt: string; lastAutoRunAt: string; lastAutoResult: string; lastAutoOk: boolean; lastWebhookRefusedAt?: string; lastWebhookRefusedReason?: string };
type Rules = { radiusFt: number; minStopMin: number };
type Vehicle = { imei: string; vin: string; nickname: string; makeModel: string; staffId: string; staffName: string; trackVisits: boolean; inBouncie: boolean };
type Driver = { staffId: string; name: string; active: boolean; imei: string; trackVisits: boolean };
// Ignored places (migration 105): stops here are never picked up (lib/pg/bouncie-ignore.ts).
type IgnoredAccount = { accountId: string; name: string; addedBy: string; addedAt: string };
type Ignore = { ready: boolean; office: { address: string; radiusFt: number; found: boolean } | null; accounts: IgnoredAccount[] };
type Data = { configured: boolean; webhookKeySet: boolean; status: Status; settings: Rules; vehicles: Vehicle[]; drivers: Driver[]; ignore: Ignore };

/** "Van 2 (2021 Ford Transit)". */
const vehicleLabel = (vehicle: Vehicle) => {
  const name = vehicle.nickname || vehicle.makeModel || `IMEI ${vehicle.imei}`;
  return vehicle.nickname && vehicle.makeModel ? `${name} (${vehicle.makeModel})` : name;
};
type CheckResult = { vehicles: number; trips: number; stops: number; visits: number };

/** "Oct 22 at 3:30 PM". */
const whenText = (value: string) => `${friendlyDate(value)} at ${new Date(value).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch("/api/bouncie", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || data.success !== true) throw new Error(String(data.error ?? "That did not save. Try again."));
  return data;
}

export default function BouncieSettingsPage() {
  const [state, setState] = useState<"loading" | "ready" | "off" | "role" | "failed">("loading");
  const [data, setData] = useState<Data | null>(null);
  const [radius, setRadius] = useState("");
  const [minutes, setMinutes] = useState("");
  const [officeAddress, setOfficeAddress] = useState("");
  const [officeRadius, setOfficeRadius] = useState("500");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const take = useCallback((next: Partial<Data>) => {
    setData((current) => (current ? { ...current, ...next } : (next as Data)));
    if (next.settings) {
      setRadius(String(next.settings.radiusFt));
      setMinutes(String(next.settings.minStopMin));
    }
    if (next.ignore?.office) {
      setOfficeAddress(next.ignore.office.address);
      setOfficeRadius(String(next.ignore.office.radiusFt));
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/bouncie", { cache: "no-store" });
      if (response.status === 403) return setState("role");
      const body = (await response.json().catch(() => ({}))) as Partial<Data> & { success?: boolean; ready?: boolean };
      if (!response.ok || body.success !== true) throw new Error("failed");
      if (!body.ready) return setState("off");
      take(body as Data);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, [take]);

  useEffect(() => {
    // What Connect Bouncie came back with (?connected=1 or ?error=...), shown once.
    const params = new URLSearchParams(window.location.search);
    if (params.get("connected") === "1") setNotice("Bouncie is connected. Now pick who drives each vehicle and turn on Track visits.");
    if (params.get("error")) setError(params.get("error") ?? "");
    if (params.has("connected") || params.has("error")) window.history.replaceState(null, "", "/settings/bouncie");
    void load();
  }, [load]);

  async function run(key: string, body: Record<string, unknown>, done: string | ((result: Record<string, unknown>) => string)) {
    setError("");
    setBusy(key);
    try {
      const result = await post(body);
      take(result as Partial<Data>);
      showToast(typeof done === "function" ? done(result) : done);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save. Try again.");
    } finally {
      setBusy("");
    }
  }

  function saveDriver(driver: Driver, change: Partial<Pick<Driver, "imei" | "trackVisits">>) {
    const next = { ...driver, ...change };
    // No vehicle: tracking goes off with it.
    if (!next.imei) next.trackVisits = false;
    if (next.trackVisits && !next.imei) {
      setError(`Pick ${driver.name}'s vehicle first, then turn on Track visits.`);
      return;
    }
    void run(`driver-${driver.staffId}`, { action: "saveDriver", staffId: driver.staffId, imei: next.imei, trackVisits: next.trackVisits }, next.trackVisits ? `Tracking visits for ${driver.name}.` : "Saved.");
  }

  const status = data?.status;

  return (
    <Screen title="Bouncie" subtitle="Company vehicles log a visit when they park at an account." backHref="/settings">
      {state === "loading" ? (
        <SkeletonList rows={3} />
      ) : state === "role" ? (
        <EmptyState title="Only the owner or a manager can open this" text="Ask the owner to change the Bouncie settings." />
      ) : state === "off" ? (
        <EmptyState title="Not turned on here yet" text="Bouncie works once this database has the Bouncie tables (migration 101)." />
      ) : state === "failed" || !data || !status ? (
        <ErrorBox title="Bouncie did not load." onRetry={() => void load()} />
      ) : (
        <>
          {notice ? <p className="ui-cheer">{notice}</p> : null}
          {error ? <ErrorBox title="Not done" text={error} /> : null}

          <Card title="Connection">
            {status.connected ? (
              <div className="ui-stack">
                <p className="ui-card-text">
                  <StatusPill kind="done">Connected</StatusPill> since {friendlyDate(status.connectedAt)}
                  {status.connectedBy ? ` (by ${status.connectedBy})` : ""}
                  {status.bouncieUser ? ` · Bouncie account: ${status.bouncieUser}` : ""}
                </p>
                <p className="ui-card-text">
                  {status.lastCheckedAt ? `Last checked ${whenText(status.lastCheckedAt)}.` : "Not checked yet."}{" "}
                  {status.lastWebhookAt ? `Last trip message from Bouncie ${whenText(status.lastWebhookAt)}.` : "Nothing received from Bouncie yet."}
                </p>
                {/* Refused for its key (migration 115), and later than the last accepted message. */}
                {status.lastWebhookRefusedAt && (!status.lastWebhookAt || status.lastWebhookRefusedAt > status.lastWebhookAt) ? (
                  <p className="ui-field-error">
                    Bouncie is sending, but the key doesn&apos;t match. Last refused {whenText(status.lastWebhookRefusedAt)}
                    {status.lastWebhookRefusedReason ? `: ${status.lastWebhookRefusedReason}` : "."} Visits still come in from the 15-minute check.
                  </p>
                ) : null}
                {status.lastError ? <p className="ui-field-error">The last check did not finish: {status.lastError}</p> : null}
                <p className={status.lastAutoRunAt && !status.lastAutoOk ? "ui-field-error" : "ui-card-text"}>
                  {status.lastAutoRunAt
                    ? `Last automatic run: ${whenText(status.lastAutoRunAt)} — ${status.lastAutoResult || "no result saved"}`
                    : "Last automatic run: none recorded yet."}
                </p>
                {!data.webhookKeySet ? (
                  <p className="ui-field-error">The webhook key is not set here, so Bouncie&apos;s trip messages are refused. Visits still come in from the 15-minute check.</p>
                ) : null}
                <p className="ui-muted">Bouncie tells the app when a trip starts and ends. The app also checks every 15 minutes in case a message was missed.</p>
                <div className="ui-actions-row">
                  <BigButton
                    kind="second"
                    busy={busy === "check"}
                    busyLabel="Checking…"
                    disabled={busy !== ""}
                    onClick={() =>
                      void run("check", { action: "checkNow" }, (result) => {
                        const r = (result.result ?? {}) as Partial<CheckResult>;
                        return `Checked ${r.trips ?? 0} trip${r.trips === 1 ? "" : "s"}. ${r.visits ?? 0} new visit${r.visits === 1 ? "" : "s"}.`;
                      })
                    }
                  >
                    Check now
                  </BigButton>
                  <BigButton kind="danger" busy={busy === "disconnect"} busyLabel="Disconnecting…" disabled={busy !== ""} onClick={() => void run("disconnect", { action: "disconnect" }, "Bouncie is disconnected.")}>
                    Disconnect
                  </BigButton>
                </div>
              </div>
            ) : (
              <div className="ui-stack">
                <p className="ui-card-text">
                  <StatusPill kind="off">Not connected</StatusPill> Log in to Bouncie once and visits are logged by themselves.
                </p>
                {data.configured ? (
                  <div>
                    {/* A plain link, not next/link: it leaves the app for Bouncie's login. */}
                    <a className="ui-btn ui-btn-main" href="/api/bouncie/connect">
                      Connect Bouncie
                    </a>
                  </div>
                ) : (
                  <p className="ui-field-error">The Bouncie app keys are missing here.</p>
                )}
              </div>
            )}
          </Card>

          <Card title="Visit rules">
            <form
              className="ui-stack"
              onSubmit={(event) => {
                event.preventDefault();
                void run("rules", { action: "saveSettings", radiusFt: Number(radius), minStopMin: Number(minutes) }, "Saved.");
              }}
            >
              <Field label="Radius (feet)" hint="A vehicle that parks this close to an account counts as at that account. 500 ft is about a city block." inputMode="numeric" value={radius} disabled={busy !== ""} onChange={(event) => setRadius(event.target.value.replace(/\D/g, ""))} />
              <Field label="Minimum stop time (minutes)" hint="Default 5. A vehicle has to stay at least this long (or still be there this long after arriving). Shorter stops are drive-bys: hidden from Visits' vehicle stops to review, never deleted. Raising it hides shorter stops already found, too." inputMode="numeric" value={minutes} disabled={busy !== ""} onChange={(event) => setMinutes(event.target.value.replace(/\D/g, ""))} />
              <div>
                <BigButton type="submit" busy={busy === "rules"} busyLabel="Saving…" disabled={busy !== ""}>
                  Save rules
                </BigButton>
              </div>
            </form>
          </Card>

          <Card title="Ignored places">
            {!data.ignore?.ready ? (
              <p className="ui-card-text">Not set up on this database yet (migration 105).</p>
            ) : (
              <div className="ui-stack">
                <p className="ui-card-text">Stops here are never picked up: no vehicle stop to review, no visit, nothing counted. Stops already found here are hidden, not deleted.</p>
                <form
                  className="ui-stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run("office", { action: "saveOffice", address: officeAddress, radiusFt: Number(officeRadius) }, "Office saved.");
                  }}
                >
                  <Field
                    label="Office location"
                    optional
                    hint={
                      data.ignore.office?.address && !data.ignore.office.found
                        ? "Not found on the map yet. Tap Find on map (route plans start from Hackensack's centre until then)."
                        : "Any stop within the radius of this address is ignored, whichever account it matches. Leave empty for no office rule."
                    }
                    value={officeAddress}
                    disabled={busy !== ""}
                    onChange={(event) => setOfficeAddress(event.target.value)}
                    placeholder="Street, town, state, ZIP"
                  />
                  <Field
                    label="Office radius (feet)"
                    hint="Default 500."
                    inputMode="numeric"
                    value={officeRadius}
                    disabled={busy !== ""}
                    onChange={(event) => setOfficeRadius(event.target.value.replace(/\D/g, ""))}
                  />
                  <div>
                    <BigButton type="submit" busy={busy === "office"} busyLabel="Saving…" disabled={busy !== ""}>
                      Save office
                    </BigButton>
                  </div>
                  {/* The saved address has no map point yet (the route planner then starts from Hackensack's centre): one lookup, saved. */}
                  {data.ignore.office?.address && !data.ignore.office.found ? (
                    <div>
                      <BigButton
                        kind="second"
                        busy={busy === "findOffice"}
                        busyLabel="Finding it on the map…"
                        disabled={busy !== ""}
                        onClick={() => void run("findOffice", { action: "findOffice" }, "The office is on the map now.")}
                      >
                        Find on map
                      </BigButton>
                    </div>
                  ) : null}
                </form>

                <h3 className="ui-card-title">Never detect stops at these accounts</h3>
                <AccountPickerField
                  label="Add an account"
                  hint="Type a few letters, then pick the account. It is added right away."
                  value={null}
                  onChange={(next) => {
                    if (next?.id) void run(`ignore-${next.id}`, { action: "ignoreAccount", accountId: next.id }, `${next.name || "The account"} is on the ignore list.`);
                  }}
                />
                {data.ignore.accounts.length === 0 ? (
                  <p className="ui-muted">No accounts on the list.</p>
                ) : (
                  <ul className="ui-acct-list">
                    {data.ignore.accounts.map((account) => (
                      <li key={account.accountId} className="ui-acct">
                        <span className="ui-acct-name">{account.name}</span>
                        <span className="ui-muted">
                          Added {friendlyDate(account.addedAt)}
                          {account.addedBy ? ` by ${account.addedBy}` : ""}
                        </span>
                        <div style={{ marginTop: 8 }}>
                          <BigButton
                            kind="quiet"
                            busy={busy === `unignore-${account.accountId}`}
                            busyLabel="Removing…"
                            disabled={busy !== ""}
                            onClick={() => void run(`unignore-${account.accountId}`, { action: "unignoreAccount", accountId: account.accountId }, `${account.name} is off the ignore list.`)}
                          >
                            Remove
                          </BigButton>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Card>

          <Card title="Team">
            <p className="ui-card-text">Pick each person&apos;s vehicle, then turn on Track visits. Everyone starts off. A vehicle that is not a tracked person&apos;s is ignored: none of its trips are kept.</p>
            {status.connected ? (
              <div style={{ marginTop: 8 }}>
                <BigButton kind="second" busy={busy === "sync"} busyLabel="Getting vehicles…" disabled={busy !== ""} onClick={() => void run("sync", { action: "syncVehicles" }, (result) => `${Number(result.count ?? 0)} vehicles from Bouncie.`)}>
                  Get vehicles from Bouncie
                </BigButton>
              </div>
            ) : null}
            {data.vehicles.filter((vehicle) => vehicle.inBouncie).length === 0 ? (
              <p className="ui-muted" style={{ marginTop: 12 }}>
                No vehicles yet. {status.connected ? "Tap Get vehicles from Bouncie." : "Connect Bouncie first."}
              </p>
            ) : null}
            {data.drivers.length === 0 ? (
              <p className="ui-muted" style={{ marginTop: 12 }}>
                No one on the Staff list yet.
              </p>
            ) : (
              <ul className="ui-acct-list" style={{ marginTop: 12 }}>
                {data.drivers.map((driver) => {
                  const working = busy === `driver-${driver.staffId}`;
                  return (
                    <li key={driver.staffId} className="ui-acct">
                      <span className="ui-acct-name">
                        {driver.name}
                        {driver.active ? "" : " (inactive)"}
                      </span>
                      <span className="ui-actions-row">{driver.trackVisits ? <StatusPill kind="done">Tracking</StatusPill> : <StatusPill kind="off">Off</StatusPill>}</span>
                      <div className="ui-stack" style={{ marginTop: 8 }}>
                        <SelectField label="Bouncie vehicle" optional value={driver.imei} disabled={busy !== ""} onChange={(event) => saveDriver(driver, { imei: event.target.value })}>
                          <option value="">No vehicle</option>
                          {data.vehicles
                            .filter((vehicle) => vehicle.inBouncie || vehicle.imei === driver.imei)
                            .map((vehicle) => (
                              <option key={vehicle.imei} value={vehicle.imei}>
                                {vehicleLabel(vehicle)}
                                {vehicle.staffId && vehicle.staffId !== driver.staffId ? ` (now ${vehicle.staffName || "someone else"}'s)` : ""}
                              </option>
                            ))}
                        </SelectField>
                        <label className="ui-toggle ui-toggle-big">
                          <input
                            type="checkbox"
                            role="switch"
                            checked={driver.trackVisits}
                            disabled={busy !== "" || !driver.imei}
                            aria-busy={working || undefined}
                            onChange={(event) => saveDriver(driver, { trackVisits: event.target.checked })}
                          />
                          <span>Track visits{driver.imei ? "" : " (pick a vehicle first)"}</span>
                        </label>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </>
      )}
    </Screen>
  );
}
