"use client";

// Company vehicles on the Map page (staff only): a car tag with the driver's
// first name for each vehicle whose person has Track visits on (Settings ->
// Bouncie). Positions come from /api/bouncie/live every 60 seconds while the
// page is open and the tab is showing; nothing is stored, no trail is drawn.

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { DivIcon } from "leaflet";

const Marker = dynamic(() => import("react-leaflet").then((module) => module.Marker), { ssr: false });
const Popup = dynamic(() => import("react-leaflet").then((module) => module.Popup), { ssr: false });

export type LiveVehicle = {
  imei: string;
  driver: string;
  driverFirst: string;
  vehicle: string;
  lat: number;
  lon: number;
  heading: number | null;
  address: string;
  driving: boolean;
  parkedSince: string;
  updatedAt: string;
  nearAccount: { id: string; name: string; feet: number } | null;
};

export type LiveState = { vehicles: LiveVehicle[]; connected: boolean; checkedAt: string; error: string; loaded: boolean };

const REFRESH_MS = 60_000;

/** The tracked vehicles, refreshed every 60 s while `enabled` and the tab is visible. */
export function useLiveVehicles(enabled: boolean): LiveState {
  const [state, setState] = useState<LiveState>({ vehicles: [], connected: false, checkedAt: "", error: "", loaded: false });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: number | null = null;

    async function load() {
      try {
        const response = await fetch("/api/bouncie/live", { cache: "no-store" });
        const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string } & Partial<LiveState>;
        if (cancelled) return;
        if (!response.ok || data.success !== true) {
          setState((current) => ({ ...current, error: data.error || "Vehicle positions did not load.", loaded: true }));
          return;
        }
        setState({ vehicles: data.vehicles ?? [], connected: data.connected === true, checkedAt: data.checkedAt ?? "", error: data.error ?? "", loaded: true });
      } catch {
        if (!cancelled) setState((current) => ({ ...current, error: "No connection: vehicle positions did not load.", loaded: true }));
      }
    }

    function start() {
      if (timer !== null || document.hidden) return;
      void load();
      timer = window.setInterval(() => void load(), REFRESH_MS);
    }
    function stop() {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    }
    // Paused while the tab is hidden; back on (with a fresh read) when it shows.
    const onVisibility = () => (document.hidden ? stop() : start());

    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled]);

  return state;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** "3:10 PM", or "Dec 2, 3:10 PM" when not today. */
export function clockText(iso: string): string {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  const today = new Date().toDateString() === date.toDateString();
  return date.toLocaleString("en-US", today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const CAR_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 17h14v-5l-2-5H7l-2 5v5zm0 0v2h2v-2m10 0v2h2v-2M5 12h14"/></svg>';

/** The car tags: a dark rounded tag (not a round pin) with a car and the first name; green edge = driving. */
export function VehicleMarkers({ vehicles }: { vehicles: LiveVehicle[] }) {
  const [makeIcon, setMakeIcon] = useState<((label: string, driving: boolean) => DivIcon) | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((leaflet) => {
      if (cancelled) return;
      setMakeIcon(() => (label: string, driving: boolean) =>
        leaflet.divIcon({
          className: "",
          html: `<div style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;padding:4px 8px;border-radius:10px;background:#111827;color:#fff;font:800 13px/1.1 system-ui,sans-serif;border:3px solid ${driving ? "#22c55e" : "#9ca3af"};box-shadow:0 3px 10px rgba(15,23,42,.4);transform:translate(-50%,-50%);">${CAR_SVG}<span>${escapeHtml(label)}</span></div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
          popupAnchor: [0, -16],
        })
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!makeIcon) return null;
  return (
    <>
      {vehicles.map((vehicle) => (
        <Marker key={vehicle.imei} position={[vehicle.lat, vehicle.lon]} icon={makeIcon(vehicle.driverFirst, vehicle.driving)} zIndexOffset={1000}>
          <Popup>
            <div className="max-w-[240px] text-sm">
              <p className="font-black">{vehicle.driver}</p>
              <p className="text-gray-700">{vehicle.vehicle}</p>
              {vehicle.address ? <p className="mt-1 text-gray-700">{vehicle.address}</p> : null}
              <p className="mt-1 font-bold">
                {vehicle.driving ? "Driving" : vehicle.parkedSince ? `Parked since ${clockText(vehicle.parkedSince)}` : "Parked"}
              </p>
              {vehicle.nearAccount ? (
                <p className="mt-1">
                  At{" "}
                  <Link href={`/accounts/${encodeURIComponent(vehicle.nearAccount.id)}`} className="font-bold text-blue-800 hover:underline">
                    {vehicle.nearAccount.name}
                  </Link>{" "}
                  ({vehicle.nearAccount.feet.toLocaleString("en-US")} ft)
                </p>
              ) : null}
              {vehicle.updatedAt ? <p className="mt-1 text-gray-500">Updated {clockText(vehicle.updatedAt)}</p> : null}
            </div>
          </Popup>
        </Marker>
      ))}
    </>
  );
}
