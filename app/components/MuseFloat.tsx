"use client";

// The floating Muse button, bottom corner of every staff page (app/layout.tsx).
// Tap it for a slide-up panel with:
//   - Summary of <account> (./muse-summary.tsx): on an account page that
//     account, anywhere else the last account opened in this browser, with
//     its name shown (./last-account.tsx).
//   - Recorder (./recorder/Recorder.tsx) for this or the last account.
//   - Plan my route (./route-planner.tsx) and Plan my week (app/routes).
// Staff only (the same check as the header: cwRole in this browser, else
// /api/session-role). Never on the login page, the TV board or the customer
// and sub portals. The routes it calls check the staff login again.

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BigButton, Sheet } from "@/app/ui";
import MuseSummary from "./muse-summary";
import RoutePlannerSheet from "./route-planner";
import RecorderSheet from "./recorder/Recorder";
import { LAST_ACCOUNT_EVENT, readLastAccount, type LastAccount } from "./last-account";

// Portals, the TV and the no-login links (check-in, porter, crew, portal preview) never show it.
const HIDDEN = ["/login", "/board/tv", "/tv", "/portal", "/portal-preview", "/subcontractor-portal", "/subcontractor-page", "/checkin", "/porter", "/crew-link", "/unsubscribe"];
const hiddenOn = (pathname: string) => HIDDEN.some((path) => pathname === path || pathname.startsWith(`${path}/`)) || pathname.endsWith("/login");

export default function MuseFloat() {
  const pathname = usePathname() || "/";
  const [staff, setStaff] = useState(false);
  const [last, setLast] = useState<LastAccount | null>(null);
  const [panel, setPanel] = useState<"none" | "muse" | "route" | "recorder">("none");

  // Staff? Re-checked on every page change (a login or logout is a page change).
  useEffect(() => {
    if (hiddenOn(pathname)) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem("cwRole");
    } catch {
      stored = null;
    }
    if (stored === "admin") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStaff(true);
      return;
    }
    setStaff(false);
    let alive = true;
    fetch("/api/session-role")
      .then((response) => response.json())
      .then((data: { isAdmin?: boolean }) => alive && setStaff(data.isAdmin === true))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [pathname]);

  // A link in the panel (Plan my week) goes to another page: the panel closes. The Recorder stays (it may be recording).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPanel((now) => (now === "recorder" ? now : "none"));
  }, [pathname]);

  // The last account opened: read now, and again when an account page saves one.
  useEffect(() => {
    const read = () => setLast(readLastAccount());
    read();
    window.addEventListener(LAST_ACCOUNT_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(LAST_ACCOUNT_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);

  if (!staff || hiddenOn(pathname)) return null;
  const onThisAccount = Boolean(last && last.path === pathname);

  return (
    <>
      <div className="muse-fab-room" aria-hidden="true" />
      <button type="button" className="muse-fab" aria-label="Muse: account summary and route" aria-haspopup="dialog" onClick={() => setPanel("muse")}>
        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
          <path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
        </svg>
        <span>Muse</span>
      </button>

      <Sheet
        open={panel === "muse"}
        title="Muse"
        text={last ? (onThisAccount ? "This account:" : `Last account you opened: ${last.name}`) : "Open an account first to get its summary."}
        onClose={() => setPanel("none")}
      >
        <div className="muse-panel">
          {last ? <MuseSummary key={last.id} accountId={last.id} accountName={last.name} /> : null}
          <BigButton kind="second" onClick={() => setPanel("recorder")}>
            🎙 Recorder
          </BigButton>
          <BigButton kind="second" onClick={() => setPanel("route")}>
            Plan my route
          </BigButton>
          <BigButton kind="second" href="/routes?new=1">
            Plan my week
          </BigButton>
        </div>
      </Sheet>

      <RoutePlannerSheet open={panel === "route"} onClose={() => setPanel("none")} />
      <RecorderSheet open={panel === "recorder"} onClose={() => setPanel("none")} account={last ? { id: last.id, name: last.name } : null} />
    </>
  );
}
