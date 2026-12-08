"use client";

// The route planner, the only one in the CRM: "Plan my route" (today) and
// "Plan my week" (Mon-Fri by default). Used by Routes (app/routes), the Visits
// page and the Map (./planner-sheet.tsx). The form plans; the editor shows
// one card per day: its stops in driving order with the last visit date,
// Open in Maps and Log visit on each stop, a Day dropdown to move a stop, ✕
// to remove it, + Add stop, and Open in Google Maps for the whole day (10
// stops per link). Due accounts with no map point are listed by name. Save
// stores the plan (app/api/route-plans); nothing else in the CRM changes and
// no visit is created (Bouncie logs the real stops; Log visit opens the form).
// No Muse.

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { BigButton, Card, ConfirmSheet, Field, SelectField } from "@/app/ui";
import AccountPickerField, { type PickedAccount } from "@/app/components/AccountPickerField";
import { easternTodayIso, lastVisitText } from "@/app/components/last-visited";
import { useManagerNames } from "@/app/components/manager-options";
import { pickManager } from "@/lib/managerNames";
import { googleMapsLinks, MAX_STOPS, orderStops, stopMapsLink, type RouteStart, type RouteStop } from "@/lib/routePlan";
import type { NoPointAccount } from "@/lib/pg/route-plan";

/** A stop as the editor holds it: lat/lng null + a problem when it can't be driven to any more. */
export type EditorStop = Omit<RouteStop, "lat" | "lng"> & { lat: number | null; lng: number | null; problem?: string };
export type EditorDay = { date: string; stops: EditorStop[] };

export type EditorPlan = {
  /** null = planned, not saved yet. */
  id: number | null;
  version: string;
  weekStart: string;
  manager: string;
  start: RouteStart;
  notVisitedDays: number;
  stopsPerDay: number;
  onCalendar: boolean;
  days: EditorDay[];
  updatedBy?: string;
  updatedAt?: string;
};

export type StartFrom = "office" | "me" | "account";
export type PlanSettings = { weekStart: string; dates: string[]; stopsPerDay: number; notVisitedDays: number; manager: string; startFrom: StartFrom; startAccountId?: string };

export type PlanResult = { start: RouteStart; startNote: string; days: { date: string; stops: RouteStop[] }[]; dueCount: number; noPoint: NoPointAccount[]; alreadyPlanned: number };

/** "the office (90 Burlews Ct…)", "your location when it was planned", "Hackensack's centre", or the account it starts at. */
export function startText(start: RouteStart): string {
  if (start.label === "Office") return `the office (${start.address})`;
  if (start.label === "Your location") return "your location when it was planned";
  if (start.label === "Hackensack") return "Hackensack's centre (the office isn't on the map yet)";
  return start.label;
}

const STOP_CHOICES = [3, 4, 5, 6, 7, 8, 10, 12];
const DAY_CHOICES = [14, 30, 45, 60, 90, 180];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** YYYY-MM-DD plus n days. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday of that date's week. */
export function mondayOf(date: string): string {
  const dow = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, -dow);
}

export const nextMonday = () => addDays(mondayOf(easternTodayIso()), 7);

/** "Mon, Dec 14". */
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

/** "Dec 14, 2:05 PM" from a saved time. */
export function savedAt(value: string | undefined): string {
  const t = Date.parse(String(value ?? ""));
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Your phone's location, or null (said no, no signal, or took over 10 s). */
export function myLocation(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 120_000 }
    );
  });
}

const drivable = (stop: EditorStop): stop is EditorStop & RouteStop => stop.lat !== null && stop.lng !== null;

/** "Log visit": the Add visit form with this account filled in, coming back here after Save. */
const logVisitHref = (account: { accountId: string; name: string }, back: string) =>
  `/visits/new?${new URLSearchParams({ accountId: account.accountId, account: account.name, returnTo: back || "/visits" }).toString()}`;

/** Driving order for the stops that have a map point; the others stay at the end. */
function reorder(start: RouteStart, stops: EditorStop[]): EditorStop[] {
  return [...orderStops(start, stops.filter(drivable)), ...stops.filter((stop) => !drivable(stop))];
}

/** Asks the server to plan the week (nothing saved). */
export async function requestPlan(settings: PlanSettings, extra: { exceptId?: number; start?: RouteStart } = {}): Promise<{ result?: PlanResult; error?: string; fellBack?: boolean }> {
  const body: Record<string, unknown> = { action: "plan", ...settings, exceptId: extra.exceptId };
  let fellBack = false;
  if (extra.start) {
    // Planning again: the same start as before (the office and Hackensack are looked up again: the office may be on the map by now).
    if (extra.start.label !== "Office" && extra.start.label !== "Hackensack") body.start = extra.start;
  } else if (settings.startFrom === "account") {
    if (!settings.startAccountId) return { error: "Pick the account the route starts at." };
  } else if (settings.startFrom === "me") {
    const here = await myLocation();
    if (here) Object.assign(body, here);
    else fellBack = true;
  }
  try {
    const response = await fetch("/api/route-plans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await response.json().catch(() => ({}))) as Partial<PlanResult> & { success?: boolean; error?: string };
    if (!data.success || !data.start || !data.days) return { error: data.error || "The week did not plan. Try again in a minute." };
    return { result: data as PlanResult, fellBack };
  } catch {
    return { error: "The week did not plan. Check the signal and try again." };
  }
}

export type PlannedRoute = { plan: EditorPlan; note: string; noPoint: NoPointAccount[] };

/**
 * The planner's form. mode "today" = Plan my route (today only); "week" =
 * Plan my week (Mon-Fri ticked; any days can be picked).
 */
export function PlanWeekForm({ mode = "week", onPlanned }: { mode?: "today" | "week"; onPlanned: (planned: PlannedRoute) => void }) {
  const managers = useManagerNames();
  const today = easternTodayIso();
  const [manager, setManager] = useState<string | null>(null);
  const [weekStart, setWeekStart] = useState(() => (mode === "today" ? mondayOf(today) : nextMonday()));
  const [picked, setPicked] = useState<boolean[]>([true, true, true, true, true, false, false]);
  const [stopsPerDay, setStopsPerDay] = useState(6);
  const [notVisitedDays, setNotVisitedDays] = useState(30);
  const [startFrom, setStartFrom] = useState<StartFrom>("office");
  const [startAccount, setStartAccount] = useState<PickedAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  // Manager: you, by your login name ("" = all managers when you're not on the list).
  useEffect(() => {
    if (manager !== null || managers.loading) return;
    let alive = true;
    fetch("/api/session-role", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { name?: string }) => alive && setManager(pickManager(data.name ?? "", managers.names)))
      .catch(() => alive && setManager(""));
    return () => {
      alive = false;
    };
  }, [manager, managers.loading, managers.names]);

  const dates = mode === "today" ? [today] : WEEKDAYS.map((_, index) => addDays(weekStart, index)).filter((_, index) => picked[index]);

  async function plan() {
    setBusy(true);
    setMessage("");
    const settings: PlanSettings = { weekStart, dates, stopsPerDay, notVisitedDays, manager: manager ?? "", startFrom, startAccountId: startAccount?.id };
    const { result, error, fellBack } = await requestPlan(settings);
    setBusy(false);
    if (!result) return setMessage(error ?? "");
    const notes = [
      fellBack ? "Couldn't get your location, so the route starts at the office" : "",
      result.startNote.replace(/\.$/, ""),
      `${result.dueCount} due account${result.dueCount === 1 ? "" : "s"} with a map point, most overdue first`,
      result.alreadyPlanned ? `${result.alreadyPlanned} already in another saved plan for this week (left out)` : "",
      result.noPoint.length ? `${result.noPoint.length} more have no map point (listed at the bottom)` : "",
    ].filter(Boolean);
    onPlanned({
      plan: {
        id: null,
        version: "",
        weekStart,
        manager: manager ?? "",
        start: result.start,
        notVisitedDays,
        stopsPerDay,
        onCalendar: false,
        days: result.days.map((day) => ({ date: day.date, stops: day.stops })),
      },
      note: notes.join(". ") + ".",
      noPoint: result.noPoint,
    });
  }

  return (
    <Card title={mode === "today" ? `Plan my route · today, ${dayLabel(today)}` : "Plan my week"}>
      <div className="route-plan">
        {mode === "week" ? (
          <>
        <Field label="Week of" type="date" value={weekStart} onChange={(event) => event.target.value && setWeekStart(mondayOf(event.target.value))} hint={`Monday ${dayLabel(weekStart)}`} />
        <div className="route-week-days" role="group" aria-label="Days">
          {WEEKDAYS.map((name, index) => (
            <button
              key={name}
              type="button"
              className="route-week-daybtn"
              aria-pressed={picked[index]}
              onClick={() => setPicked((current) => current.map((on, i) => (i === index ? !on : on)))}
            >
              {name}
            </button>
          ))}
        </div>
          </>
        ) : null}
        <SelectField label="Manager" value={manager ?? ""} onChange={(event) => setManager(event.target.value)} hint={managers.failed ? "Couldn't load the managers." : undefined}>
          <option value="">All managers</option>
          {managers.names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </SelectField>
        <div className="route-plan-row">
          <SelectField label="Stops per day" value={String(stopsPerDay)} onChange={(event) => setStopsPerDay(Number(event.target.value))}>
            {STOP_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </SelectField>
          <SelectField label="Not visited in" value={String(notVisitedDays)} onChange={(event) => setNotVisitedDays(Number(event.target.value))}>
            {DAY_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
          </SelectField>
        </div>
        <SelectField
          label="Start from"
          value={startFrom}
          onChange={(event) => setStartFrom(event.target.value as StartFrom)}
          hint={startFrom === "me" ? "Where you are now. It's saved with the plan, so every day starts there." : startFrom === "account" ? "The route starts at this account." : undefined}
        >
          <option value="office">The office</option>
          <option value="me">My location</option>
          <option value="account">An account I pick</option>
        </SelectField>
        {startFrom === "account" ? <AccountPickerField label="Start at" value={startAccount} onChange={setStartAccount} /> : null}
        <BigButton onClick={plan} busy={busy} busyLabel={mode === "today" ? "Planning today…" : "Planning the week…"} disabled={manager === null || dates.length === 0 || (startFrom === "account" && !startAccount?.id)}>
          {mode === "today" ? "Plan my route" : "Plan my week"}
        </BigButton>
        {dates.length === 0 ? <p role="status">Pick at least one day.</p> : null}
        {message ? <p role="status">{message}</p> : null}
      </div>
    </Card>
  );
}

/**
 * One planned or saved week (or day): move, remove, add, Save, Google Maps per day.
 * `noPoint`: due accounts with no map point, listed by name (planned only).
 * `onSaved`: a new plan was saved (the Visits page stays put); left out = open it on Routes.
 */
export function WeekEditor({ initial, note = "", noPoint = [], onSaved }: { initial: EditorPlan; note?: string; noPoint?: NoPointAccount[]; onSaved?: (id: number) => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const [plan, setPlan] = useState<EditorPlan>(initial);
  const [dirty, setDirty] = useState(initial.id === null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(note);
  const [adding, setAdding] = useState<Record<string, PickedAccount | null>>({});
  const [addMessage, setAddMessage] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<"none" | "replan" | "archive">("none");
  const [busyConfirm, setBusyConfirm] = useState(false);
  const today = easternTodayIso();

  // Leaving with unsaved changes: the browser asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const stopCount = plan.days.reduce((sum, day) => sum + day.stops.length, 0);
  const links = useMemo(() => Object.fromEntries(plan.days.map((day) => [day.date, googleMapsLinks(plan.start, day.stops.filter(drivable))])), [plan]);

  function change(days: EditorDay[], extra: Partial<EditorPlan> = {}) {
    setPlan((current) => ({ ...current, ...extra, days }));
    setDirty(true);
  }

  function move(stop: EditorStop, from: string, to: string) {
    change(
      plan.days.map((day) => {
        if (day.date === from) return { ...day, stops: reorder(plan.start, day.stops.filter((s) => s.accountId !== stop.accountId)) };
        if (day.date === to) return { ...day, stops: reorder(plan.start, [...day.stops, stop]) };
        return day;
      })
    );
  }

  function remove(stop: EditorStop, from: string) {
    change(plan.days.map((day) => (day.date === from ? { ...day, stops: day.stops.filter((s) => s.accountId !== stop.accountId) } : day)));
  }

  async function add(date: string, picked: PickedAccount | null) {
    setAdding((current) => ({ ...current, [date]: picked }));
    setAddMessage((current) => ({ ...current, [date]: "" }));
    if (!picked?.id) return;
    const say = (text: string) => {
      setAddMessage((current) => ({ ...current, [date]: text }));
      setAdding((current) => ({ ...current, [date]: null }));
    };
    const where = plan.days.find((day) => day.stops.some((stop) => stop.accountId === picked.id));
    if (where) return say(`${picked.name} is already on ${dayLabel(where.date)}.`);
    if ((plan.days.find((day) => day.date === date)?.stops.length ?? 0) >= MAX_STOPS) return say(`Up to ${MAX_STOPS} stops a day.`);
    try {
      const response = await fetch(`/api/route-plan?account=${encodeURIComponent(picked.id)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; stop?: RouteStop };
      if (!data.success || !data.stop) return say(data.error || "Couldn't add that account.");
      const stop = data.stop;
      change(plan.days.map((day) => (day.date === date ? { ...day, stops: reorder(plan.start, [...day.stops, stop]) } : day)));
      say("");
    } catch {
      say("Couldn't add that account. Check the signal and try again.");
    }
  }

  async function replan() {
    setBusyConfirm(true);
    const { result, error } = await requestPlan(
      { weekStart: plan.weekStart, dates: plan.days.map((day) => day.date), stopsPerDay: plan.stopsPerDay, notVisitedDays: plan.notVisitedDays, manager: plan.manager, startFrom: "office" },
      { exceptId: plan.id ?? undefined, start: plan.start }
    );
    setBusyConfirm(false);
    setConfirm("none");
    if (!result) return setMessage(error ?? "");
    change(result.days.map((day) => ({ date: day.date, stops: day.stops })));
    setMessage(`Planned again from ${result.dueCount} due account${result.dueCount === 1 ? "" : "s"}. Save to keep it.`);
  }

  async function save() {
    setSaving(true);
    setMessage("");
    const days = plan.days.map((day) => ({ date: day.date, accountIds: day.stops.map((stop) => stop.accountId) }));
    try {
      const response =
        plan.id === null
          ? await fetch("/api/route-plans", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "create", weekStart: plan.weekStart, manager: plan.manager, start: plan.start, notVisitedDays: plan.notVisitedDays, stopsPerDay: plan.stopsPerDay, onCalendar: plan.onCalendar, days }),
            })
          : await fetch(`/api/route-plans/${plan.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ days, onCalendar: plan.onCalendar, baseVersion: plan.version }),
            });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; updatedBy?: string; updatedAt?: string; calendarFailed?: number; plan?: { id: number; version: string; updatedBy: string; updatedAt: string } };
      if (response.status === 409) {
        setMessage(`${data.updatedBy || "Someone"} saved this plan at ${savedAt(data.updatedAt)}, after you opened it. Reload the page to see their changes (yours are not saved).`);
        return;
      }
      if (!data.success || !data.plan) {
        setMessage(data.error || "The plan did not save. Try again in a minute.");
        return;
      }
      setDirty(false);
      const calendarNote = data.calendarFailed ? ` Saved, but the calendar did not update for ${data.calendarFailed} day${data.calendarFailed === 1 ? "" : "s"}. Save again to retry.` : "";
      if (plan.id === null) {
        if (onSaved) {
          setPlan((current) => ({ ...current, id: data.plan!.id, version: data.plan!.version, updatedBy: data.plan!.updatedBy, updatedAt: data.plan!.updatedAt }));
          setMessage(calendarNote ? calendarNote.trim() : "Saved ✓ It's on Routes too.");
          onSaved(data.plan.id);
          return;
        }
        router.replace(`/routes/${data.plan.id}?${calendarNote ? "calendar=failed" : "saved=1"}`);
        return;
      }
      setPlan((current) => ({ ...current, version: data.plan!.version, updatedBy: data.plan!.updatedBy, updatedAt: data.plan!.updatedAt }));
      setMessage(calendarNote ? calendarNote.trim() : "Saved ✓");
    } catch {
      setMessage("The plan did not save. Check the signal and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function archive() {
    if (plan.id === null) return;
    setBusyConfirm(true);
    try {
      const response = await fetch(`/api/route-plans/${plan.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "archive" }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (data.success) {
        setDirty(false);
        router.replace("/routes");
        return;
      }
      setMessage(data.error || "The plan was not archived.");
    } catch {
      setMessage("The plan was not archived. Check the signal and try again.");
    } finally {
      setBusyConfirm(false);
      setConfirm("none");
    }
  }

  return (
    <div className="route-week">
      <p className="ui-muted">
        {plan.days.length === 1 ? dayLabel(plan.days[0].date) : `Week of ${dayLabel(plan.weekStart)}`} · {plan.manager || "All managers"} · from {startText(plan.start)} · {stopCount} stop
        {stopCount === 1 ? "" : "s"}
        {plan.id !== null && plan.updatedAt ? ` · saved by ${plan.updatedBy || "someone"} ${savedAt(plan.updatedAt)}` : ""}
      </p>

      <label className="route-week-switch">
        <input type="checkbox" checked={plan.onCalendar} onChange={(event) => change(plan.days, { onCalendar: event.target.checked })} />
        <span>Put each day on Google Calendar (the To-Do calendar)</span>
      </label>

      <div className="route-week-save">
        <BigButton onClick={save} busy={saving} busyLabel="Saving…" disabled={!dirty && plan.id !== null}>
          {plan.id === null ? "Save plan" : dirty ? "Save changes" : "Saved ✓"}
        </BigButton>
        {dirty && plan.id !== null ? <p className="ui-muted">Unsaved changes.</p> : null}
        {message ? <p role="status">{message}</p> : null}
      </div>

      {plan.days.map((day) => (
        <Card key={day.date} title={`${dayLabel(day.date)} · ${day.stops.length} stop${day.stops.length === 1 ? "" : "s"}`}>
          {day.stops.length === 0 ? <p className="ui-muted">No stops. Add one below or move one here.</p> : null}
          <ol className="route-plan-stops">
            {day.stops.map((stop) => (
              <li key={stop.accountId} className="route-plan-stop">
                <div className="route-plan-stop-row">
                  <div className="route-plan-stop-text">
                    <Link href={`/accounts/${encodeURIComponent(stop.accountId)}`} className="route-plan-stop-name">
                      {stop.name}
                    </Link>
                    <span className="ui-muted">{stop.address}</span>
                    <span>Last visit: {lastVisitText(stop.lastVisit, today)}</span>
                    {stop.problem ? <span className="route-week-problem">⚠ {stop.problem} Not in the map link.</span> : null}
                    <span className="route-stop-actions">
                      {stop.address || drivable(stop) ? (
                        <a href={stopMapsLink(stop)} target="_blank" rel="noopener noreferrer">
                          Open in Maps
                        </a>
                      ) : null}
                      <Link href={logVisitHref(stop, pathname)}>Log visit</Link>
                    </span>
                    <label className="route-week-move">
                      <span>Day</span>
                      <select value={day.date} onChange={(event) => move(stop, day.date, event.target.value)} aria-label={`Move ${stop.name} to another day`}>
                        {plan.days.map((other) => (
                          <option key={other.date} value={other.date}>
                            {dayLabel(other.date)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <button type="button" className="route-plan-remove" aria-label={`Remove ${stop.name}`} onClick={() => remove(stop, day.date)}>
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <AccountPickerField label="+ Add stop" value={adding[day.date] ?? null} onChange={(picked) => add(day.date, picked)} hint={addMessage[day.date] || undefined} />
          <div className="route-plan-links">
            {links[day.date]?.map((href, index, all) => (
              <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="ui-btn ui-btn-main">
                <span>{all.length === 1 ? "Open in Google Maps" : `Open part ${index + 1} of ${all.length} in Google Maps`}</span>
              </a>
            ))}
          </div>
        </Card>
      ))}

      {noPoint.length ? (
        <Card title={`No map point · ${noPoint.length} due account${noPoint.length === 1 ? "" : "s"} not planned`}>
          <p className="ui-muted">These are due too, but have no map point, so no route can include them. Fix the address on the account, or visit them anyway.</p>
          <ul className="route-plan-stops">
            {noPoint.map((account) => (
              <li key={account.accountId} className="route-plan-stop">
                <div className="route-plan-stop-text">
                  <Link href={`/accounts/${encodeURIComponent(account.accountId)}`} className="route-plan-stop-name">
                    {account.name}
                  </Link>
                  <span className="ui-muted">{account.address || "No address"}</span>
                  <span>Last visit: {lastVisitText(account.lastVisit, today)}</span>
                  <span className="route-stop-actions">
                    <Link href={logVisitHref(account, pathname)}>Log visit</Link>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <div className="ui-actions-row">
        <BigButton kind="second" onClick={() => setConfirm("replan")}>
          Plan again
        </BigButton>
        {plan.id !== null ? (
          <BigButton kind="quiet" onClick={() => setConfirm("archive")}>
            Archive plan
          </BigButton>
        ) : null}
      </div>

      <ConfirmSheet
        open={confirm === "replan"}
        title={plan.days.length === 1 ? "Plan the route again?" : "Plan the week again?"}
        text="This replaces every day's stops with a new plan, with the same days, manager and start. Your changes are lost unless you save first. Nothing is saved until you tap Save."
        confirmLabel="Plan again"
        busy={busyConfirm}
        busyLabel="Planning…"
        onConfirm={replan}
        onCancel={() => setConfirm("none")}
      />
      <ConfirmSheet
        open={confirm === "archive"}
        title="Archive this plan?"
        text={`It is hidden from Routes (not deleted).${plan.onCalendar ? " Its days come off Google Calendar." : ""}`}
        confirmLabel="Archive plan"
        busy={busyConfirm}
        busyLabel="Archiving…"
        onConfirm={archive}
        onCancel={() => setConfirm("none")}
      />
    </div>
  );
}
