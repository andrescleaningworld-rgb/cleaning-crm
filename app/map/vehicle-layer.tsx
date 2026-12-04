"use client";

// Company vehicles on the Map page (staff only): a car tag with the driver's
// first name for each vehicle whose person has Track visits on (Settings ->
// Bouncie). Positions come from /api/bouncie/live every 60 seconds while the
// page is open and the tab is showing; nothing is stored, no trail is drawn.
//
// On site: a vehicle parked within the visit radius of an account (not an
// ignored place, Settings -> Bouncie) gets a green tag "Ryan · at <account>"
// and that account's pin a green ring (useOnSitePinIcon). Its card says how
// long it has been there, from stored trip times; driving or parked anywhere
// else, the tag stays dark.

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
  /** Parked at nearAccount (not an ignored place): the green "on site" tag. */
  onSite: boolean;
  /** When it got there (stored trip times); "" = not known. */
  onSiteSince: string;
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

/** "on site for 25 min" / "on site for 1 h 5 min", counted to when positions were last read; "" = not known. */
export function onSiteText(vehicle: LiveVehicle, checkedAt: string): string {
  if (!vehicle.onSite || !vehicle.onSiteSince) return "";
  const minutes = Math.floor((new Date(checkedAt || vehicle.updatedAt).getTime() - new Date(vehicle.onSiteSince).getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) return "";
  const hours = Math.floor(minutes / 60);
  return `on site for ${hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`}`;
}

/** The vehicles parked at an account right now. */
export const onSiteVehicles = (vehicles: LiveVehicle[]) => vehicles.filter((vehicle) => vehicle.onSite && vehicle.nearAccount);

const ON_SITE_GREEN = "#15803d";
const ON_SITE_STYLE_ID = "cw-on-site-ring";

/** The green ring for an account pin with a vehicle on site: it pulses (still, for people who turned motion off). */
export function useOnSitePinIcon(): DivIcon | null {
  const [icon, setIcon] = useState<DivIcon | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!document.getElementById(ON_SITE_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = ON_SITE_STYLE_ID;
      style.textContent =
        "@keyframes cwOnSitePulse{0%{transform:scale(.7);opacity:.85}100%{transform:scale(1.9);opacity:0}}" +
        ".cw-on-site-ring{animation:cwOnSitePulse 1.8s ease-out infinite}" +
        "@media (prefers-reduced-motion: reduce){.cw-on-site-ring{animation:none;transform:scale(1.35);opacity:.5}}";
      document.head.appendChild(style);
    }
    void import("leaflet").then((leaflet) => {
      if (cancelled) return;
      setIcon(
        leaflet.divIcon({
          className: "",
          html: `<div style="position:relative;width:26px;height:26px;"><span class="cw-on-site-ring" style="position:absolute;inset:0;border-radius:9999px;background:${ON_SITE_GREEN};"></span><span style="position:absolute;inset:0;border-radius:9999px;background:${ON_SITE_GREEN};border:3px solid #fff;box-shadow:0 0 0 3px ${ON_SITE_GREEN},0 3px 10px rgba(15,23,42,.4);"></span></div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
          popupAnchor: [0, -14],
        })
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return icon;
}

const CAR_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 17h14v-5l-2-5H7l-2 5v5zm0 0v2h2v-2m10 0v2h2v-2M5 12h14"/></svg>';

/** The car tags: a dark rounded tag (not a round pin) with a car and the first name; green edge = driving; all green = on site. */
export function VehicleMarkers({ vehicles, checkedAt }: { vehicles: LiveVehicle[]; checkedAt: string }) {
  const [makeIcon, setMakeIcon] = useState<((label: string, driving: boolean, onSite: boolean) => DivIcon) | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((leaflet) => {
      if (cancelled) return;
      setMakeIcon(() => (label: string, driving: boolean, onSite: boolean) =>
        leaflet.divIcon({
          className: "",
          html: `<div style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;padding:4px 8px;border-radius:10px;background:${onSite ? ON_SITE_GREEN : "#111827"};color:#fff;font:800 13px/1.1 system-ui,sans-serif;border:3px solid ${onSite ? "#bbf7d0" : driving ? "#22c55e" : "#9ca3af"};box-shadow:0 3px 10px rgba(15,23,42,.4);transform:translate(-50%,-50%);">${CAR_SVG}<span style="max-width:230px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(label)}</span></div>`,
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
      {vehicles.map((vehicle) => {
        const onSite = vehicle.onSite && vehicle.nearAccount !== null;
        const label = onSite ? `${vehicle.driverFirst} · at ${vehicle.nearAccount?.name}` : vehicle.driverFirst;
        const howLong = onSiteText(vehicle, checkedAt);
        return (
        <Marker key={vehicle.imei} position={[vehicle.lat, vehicle.lon]} icon={makeIcon(label, vehicle.driving, onSite)} zIndexOffset={onSite ? 1100 : 1000}>
          <Popup>
            <div className="max-w-[240px] text-sm">
              <p className="font-black">{vehicle.driver}</p>
              <p className="text-gray-700">{vehicle.vehicle}</p>
              {vehicle.address ? <p className="mt-1 text-gray-700">{vehicle.address}</p> : null}
              {onSite ? <p className="mt-1 font-black text-green-800">{howLong ? `O${howLong.slice(1)}` : "On site now"}</p> : null}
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
        );
      })}
    </>
  );
}
