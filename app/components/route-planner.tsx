"use client";

// "Plan my route": opens from the floating Muse button (./MuseFloat.tsx) and
// from the Map page. Pick a manager (you by default), how many stops, where
// you start (your location or the office) and "not visited in X days"; it
// picks due accounts near each other in driving order (app/api/route-plan,
// lib/routePlan.ts). Remove or add stops, then open the route in Google Maps
// (one link per 10 stops: Google's limit is 9 stops between start and end).
//
// Muse is asked only when "What to check" is tapped (about $0.011 for 6
// stops, lib/museRouteNotes.ts); planning itself costs nothing.
// Read only: no visit is created (Bouncie logs the real stops).
// From the Muse panel, the account picked there (includeAccount) is always
// one of the stops, so "What to check" covers it too.

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { BigButton, Sheet, SelectField } from "@/app/ui";
import AccountPickerField, { type PickedAccount } from "./AccountPickerField";
import { easternTodayIso, lastVisitText } from "./last-visited";
import { useManagerNames } from "./manager-options";
import { pickManager } from "@/lib/managerNames";
import { googleMapsLinks, MAX_STOPS, orderStops, STOPS_PER_LINK, type RouteStart, type RouteStop } from "@/lib/routePlan";

const STOP_CHOICES = [3, 4, 5, 6, 8, 10, 12, 15, 20];
const DAY_CHOICES = [14, 30, 45, 60, 90, 180];
const MAX_NOTE_STOPS = 10;

type Plan = { start: RouteStart; stops: RouteStop[]; dueCount: number; noPoint: number };
type NotesState = { kind: "idle" } | { kind: "loading" } | { kind: "done"; notes: Record<string, string> } | { kind: "error"; message: string };

/** Your phone's location, or null (said no, no signal, or took over 10 s). */
function myLocation(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 120_000 }
    );
  });
}

export default function RoutePlannerSheet({ open, onClose, includeAccount = null }: { open: boolean; onClose: () => void; includeAccount?: PickedAccount | null }) {
  const managers = useManagerNames();
  const [manager, setManager] = useState<string | null>(null);
  const [stopCount, setStopCount] = useState(6);
  const [startFrom, setStartFrom] = useState<"me" | "office">("me");
  const [days, setDays] = useState(30);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState<PickedAccount | null>(null);
  const [addMessage, setAddMessage] = useState("");
  const [notes, setNotes] = useState<NotesState>({ kind: "idle" });

  // Manager: you, by your login name, once the names load ("" = all managers when you're not on the list).
  useEffect(() => {
    if (!open || manager !== null || managers.loading) return;
    let alive = true;
    fetch("/api/session-role", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { name?: string }) => alive && setManager(pickManager(data.name ?? "", managers.names)))
      .catch(() => alive && setManager(""));
    return () => {
      alive = false;
    };
  }, [open, manager, managers.loading, managers.names]);

  const today = easternTodayIso();
  const links = useMemo(() => (plan && plan.stops.length ? googleMapsLinks(plan.start, plan.stops) : []), [plan]);

  async function makePlan() {
    setBusy(true);
    setMessage("");
    setNotes({ kind: "idle" });
    try {
      const query = new URLSearchParams({ manager: manager ?? "", stops: String(stopCount), days: String(days) });
      let fellBack = false;
      if (startFrom === "me") {
        const here = await myLocation();
        if (here) {
          query.set("lat", String(here.lat));
          query.set("lng", String(here.lng));
        } else fellBack = true;
      }
      const response = await fetch(`/api/route-plan?${query.toString()}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as Partial<Plan> & { success?: boolean; error?: string };
      if (!data.success || !data.start || !data.stops) {
        setPlan(null);
        setMessage(data.error || "The route did not load. Try again in a minute.");
        return;
      }
      let stops = data.stops;
      let note = fellBack ? "Couldn't get your location, so the route starts at the office." : "";
      // The Muse panel's account: added when it is not already a stop (and there is room).
      if (includeAccount?.id && !stops.some((stop) => stop.accountId === includeAccount.id)) {
        const extra = await fetch(`/api/route-plan?account=${encodeURIComponent(includeAccount.id)}`, { cache: "no-store" })
          .then((r) => r.json() as Promise<{ success?: boolean; error?: string; stop?: RouteStop }>)
          .catch(() => ({ success: false, error: "" }) as { success?: boolean; error?: string; stop?: RouteStop });
        if (extra.success && extra.stop && stops.length < MAX_STOPS) stops = orderStops(data.start, [...stops, extra.stop]);
        else note = [note, `${includeAccount.name} could not be added${extra.error ? `: ${extra.error}` : "."}`].filter(Boolean).join(" ");
      }
      setPlan({ start: data.start, stops, dueCount: data.dueCount ?? 0, noPoint: data.noPoint ?? 0 });
      if (note) setMessage(note);
    } catch {
      setMessage("The route did not load. Check the signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  function setStops(stops: RouteStop[]) {
    setPlan((current) => (current ? { ...current, stops: orderStops(current.start, stops) } : current));
  }

  async function addStop(picked: PickedAccount | null) {
    setAdding(picked);
    setAddMessage("");
    if (!picked?.id || !plan) return;
    if (plan.stops.some((stop) => stop.accountId === picked.id)) {
      setAddMessage(`${picked.name} is already on the route.`);
      setAdding(null);
      return;
    }
    if (plan.stops.length >= MAX_STOPS) {
      setAddMessage(`Up to ${MAX_STOPS} stops.`);
      setAdding(null);
      return;
    }
    try {
      const response = await fetch(`/api/route-plan?account=${encodeURIComponent(picked.id)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; stop?: RouteStop };
      if (data.success && data.stop) setStops([...plan.stops, data.stop]);
      else setAddMessage(data.error || "Couldn't add that account.");
    } catch {
      setAddMessage("Couldn't add that account. Check the signal and try again.");
    }
    setAdding(null);
  }

  async function askNotes() {
    if (!plan) return;
    setNotes({ kind: "loading" });
    try {
      const response = await fetch("/api/route-plan/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountIds: plan.stops.slice(0, MAX_NOTE_STOPS).map((stop) => stop.accountId) }),
      });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; notes?: Record<string, string> };
      setNotes(data.success && data.notes ? { kind: "done", notes: data.notes } : { kind: "error", message: data.error || "Muse did not answer. Try again in a minute." });
    } catch {
      setNotes({ kind: "error", message: "Muse did not answer. Try again in a minute." });
    }
  }

  return (
    <Sheet open={open} title="Plan my route" text={includeAccount ? `Accounts due for a visit near each other, plus ${includeAccount.name}, in driving order. Nothing is saved.` : "Accounts due for a visit, near each other, in driving order. Nothing is saved."} onClose={onClose}>
      <div className="route-plan">
        <SelectField label="Manager" value={manager ?? ""} onChange={(event) => setManager(event.target.value)} hint={managers.failed ? "Couldn't load the managers." : undefined}>
          <option value="">All managers</option>
          {managers.names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </SelectField>
        <div className="route-plan-row">
          <SelectField label="Stops" value={String(stopCount)} onChange={(event) => setStopCount(Number(event.target.value))}>
            {STOP_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </SelectField>
          <SelectField label="Not visited in" value={String(days)} onChange={(event) => setDays(Number(event.target.value))}>
            {DAY_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
          </SelectField>
        </div>
        <SelectField label="Start from" value={startFrom} onChange={(event) => setStartFrom(event.target.value as "me" | "office")}>
          <option value="me">My location</option>
          <option value="office">The office</option>
        </SelectField>
        <BigButton onClick={makePlan} busy={busy} busyLabel="Finding stops…" disabled={manager === null}>
          {plan ? "Plan again" : "Plan my route"}
        </BigButton>
        {message ? <p role="status">{message}</p> : null}

        {plan ? (
          <>
            <p className="ui-muted">
              From {plan.start.label === "Office" ? `the office (${plan.start.address})` : "your location"}. {plan.dueCount} due account{plan.dueCount === 1 ? "" : "s"} with a map point
              {plan.noPoint ? `; ${plan.noPoint} more have no map point and are left out` : ""}.
            </p>
            {plan.stops.length === 0 ? (
              <p>No accounts are due. Try fewer days or All managers.</p>
            ) : (
              <ol className="route-plan-stops">
                {plan.stops.map((stop) => (
                  <li key={stop.accountId} className="route-plan-stop">
                    <div className="route-plan-stop-row">
                      <div className="route-plan-stop-text">
                        <Link href={`/accounts/${encodeURIComponent(stop.accountId)}`} className="route-plan-stop-name" onClick={onClose}>
                          {stop.name}
                        </Link>
                        <span className="ui-muted">{stop.address}</span>
                        <span>Last visit: {lastVisitText(stop.lastVisit, today)}</span>
                        {notes.kind === "done" && notes.notes[stop.accountId] ? <span className="route-plan-note">Check: {notes.notes[stop.accountId]}</span> : null}
                      </div>
                      <button type="button" className="route-plan-remove" aria-label={`Remove ${stop.name}`} onClick={() => setStops(plan.stops.filter((s) => s.accountId !== stop.accountId))}>
                        ✕
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}

            <AccountPickerField label="+ Add stop" value={adding} onChange={addStop} hint={addMessage || "Any active account with a map point. The order is redone."} />

            {plan.stops.length ? (
              <>
                <BigButton kind="second" onClick={askNotes} busy={notes.kind === "loading"} busyLabel="Muse is reading the stops…">
                  {notes.kind === "done" ? "What to check again (Muse)" : "What to check (Muse)"}
                </BigButton>
                {notes.kind === "error" ? <p role="status">{notes.message}</p> : null}
                {notes.kind === "done" ? (
                  <p className="ui-muted">
                    Made by Muse (AI) from each account&apos;s records. Check before acting.
                    {plan.stops.length > MAX_NOTE_STOPS ? ` Only the first ${MAX_NOTE_STOPS} stops.` : ""}
                  </p>
                ) : null}
                <div className="route-plan-links">
                  {links.map((href, index) => (
                    <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="ui-btn ui-btn-main">
                      <span>{links.length === 1 ? "Open in Google Maps" : `Open part ${index + 1} of ${links.length} in Google Maps`}</span>
                    </a>
                  ))}
                  {links.length > 1 ? <p className="ui-muted">Google Maps takes {STOPS_PER_LINK} stops at a time; each part starts where the last one ended.</p> : null}
                </div>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
