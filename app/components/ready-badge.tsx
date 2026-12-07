"use client";

// The gold "Ready to start" badge (the rule: isReadyToStart in
// lib/setupWizard.ts). It shows only while a new account is still in setup.
// Once the account is Active (its steps are live, or it never had any), the
// green "Active" badge shows in its place (ActiveBadge, AccountBadge).
// The same words everywhere; only the size changes:
//   inline  after the account's name on every staff page (AccountLink)
//   pin     on a pin on the board
//   tv      on a pin in TV mode: readable from across the room
//   panel   in the pin's open panel and the setup card
//   banner  at the top of the account page and the wizard's last screen

import { useEffect, useState } from "react";

const SIZES = {
  inline: { fontSize: 12, padding: "1px 8px", border: 1 },
  pin: { fontSize: 14, padding: "3px 10px", border: 2 },
  tv: { fontSize: 26, padding: "6px 16px", border: 3 },
  panel: { fontSize: 18, padding: "6px 14px", border: 2 },
  banner: { fontSize: 22, padding: "8px 18px", border: 3 },
} as const;

/* ---------- which accounts are ready (one list for the whole screen) ---------- */

const READY_TTL_MS = 60_000;
type BadgeIds = { ready: Set<string>; active: Set<string> };
let readyCache: (BadgeIds & { expiresAt: number }) | null = null;
let readyPromise: Promise<BadgeIds> | null = null;

/** Forget the lists (an account just went live): the next look asks again. */
export function forgetAccountBadges(): void {
  readyCache = null;
}

/** Ready to start (gold) and Active (green) accounts (GET /api/setup-wizard?ready=1), fetched once a minute at most. */
function loadBadgeIds(): Promise<BadgeIds> {
  if (readyCache && Date.now() <= readyCache.expiresAt) return Promise.resolve(readyCache);
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    try {
      const response = await fetch("/api/setup-wizard?ready=1", { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; ids?: string[]; activeIds?: string[] };
      const ok = response.ok && data.success;
      const ids = {
        ready: new Set((ok ? (data.ids ?? []) : []).map((id) => id.trim().toLowerCase())),
        active: new Set((ok ? (data.activeIds ?? []) : []).map((id) => id.trim().toLowerCase())),
      };
      readyCache = { ...ids, expiresAt: Date.now() + READY_TTL_MS };
      return ids;
    } catch {
      return { ready: new Set<string>(), active: new Set<string>() };
    } finally {
      readyPromise = null;
    }
  })();
  return readyPromise;
}

/** Which badge this account gets: "ready" (gold, in setup), "active" (green), or none. "" = none. */
/** `version`: change it to look again (the account just changed). */
export function useAccountBadge(accountId: string, version = 0): "ready" | "active" | null {
  const key = accountId.trim().toLowerCase();
  const [badge, setBadge] = useState<{ key: string; on: "ready" | "active" | null }>({ key: "", on: null });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    void loadBadgeIds().then((ids) => {
      if (alive) setBadge({ key, on: ids.ready.has(key) ? "ready" : ids.active.has(key) ? "active" : null });
    });
    return () => {
      alive = false;
    };
  }, [key, version]);
  return badge.key === key && key !== "" ? badge.on : null;
}

/** True while this account is Ready to start (and not live yet). "" = never. */
export function useReadyToStart(accountId: string): boolean {
  return useAccountBadge(accountId) === "ready";
}

/**
 * The account's badge by itself: gold while in setup and ready, green once Active.
 * `known`: the screen already knows (a pin's setup summary, also on the TV); otherwise the shared list decides.
 */
export function AccountBadge({ accountId, size = "inline", known }: { accountId: string; size?: keyof typeof SIZES; known?: { ready: boolean; active?: boolean } }) {
  const listed = useAccountBadge(known ? "" : accountId);
  const badge = known ? (known.ready ? "ready" : known.active ? "active" : null) : listed;
  if (badge === "ready") return <ReadyBadge size={size} />;
  if (badge === "active") return <ActiveBadge size={size} />;
  return null;
}

/** The green "Active": the account is live (status Active, not in setup). */
export function ActiveBadge({ size = "panel" }: { size?: keyof typeof SIZES }) {
  const s = SIZES[size];
  return (
    <span
      role={size === "inline" ? undefined : "status"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.35em",
        alignSelf: "flex-start",
        verticalAlign: size === "inline" ? "middle" : undefined,
        background: "linear-gradient(180deg, #7EE2A0 0%, #22A653 100%)",
        color: "#04310F",
        border: `${s.border}px solid #157A3A`,
        borderRadius: 999,
        fontSize: s.fontSize,
        fontWeight: 900,
        lineHeight: 1.15,
        padding: s.padding,
        whiteSpace: "nowrap",
        boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
      }}
    >
      <span aria-hidden="true">●</span>
      Active
    </span>
  );
}

export default function ReadyBadge({ size = "panel" }: { size?: keyof typeof SIZES }) {
  const s = SIZES[size];
  return (
    <span
      // Next to a name in a list: plain text for screen readers, not an announcement each time.
      role={size === "inline" ? undefined : "status"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.35em",
        alignSelf: "flex-start",
        verticalAlign: size === "inline" ? "middle" : undefined,
        background: "linear-gradient(180deg, #FFE27A 0%, #F2B705 100%)",
        color: "#3D2B00",
        border: `${s.border}px solid #B07F00`,
        borderRadius: 999,
        fontSize: s.fontSize,
        fontWeight: 900,
        lineHeight: 1.15,
        padding: s.padding,
        whiteSpace: "nowrap",
        boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
      }}
    >
      <span aria-hidden="true">★</span>
      Ready to start
    </span>
  );
}
