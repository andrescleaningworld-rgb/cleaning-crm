"use client";

// The floating Muse button, bottom corner of every staff page (app/layout.tsx).
// Tap it for a slide-up panel with:
//   - An account search box: starts on the account you are on (or the last
//     one opened in this browser, ./last-account.tsx); pick any account.
//   - Summary of that account (./muse-summary.tsx).
//   - Personal Assistant (/claude, the hands-free agent made with Claude), or after the owner switches
//     back to Muse in Settings → Assistants, Ask Muse (./ask-muse.tsx).
//   - Recorder (./recorder/Recorder.tsx) for that account.
// Route planning is not here: Plan my route / Plan my week are on the Visits
// page, Routes and the Map (app/routes/planner-sheet.tsx), with no Muse.
// Staff only (the same check as the header: cwRole in this browser, else
// /api/session-role). Never on the login page, the TV board or the customer
// and sub portals. The routes it calls check the staff login again.

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BigButton, Sheet } from "@/app/ui";
import MuseSummary from "./muse-summary";
import RecorderSheet from "./recorder/Recorder";
import AskMuseSheet from "./ask-muse";
import AccountPickerField, { type PickedAccount } from "./AccountPickerField";
import { LAST_ACCOUNT_EVENT, readLastAccount, type LastAccount } from "./last-account";
import { useAssistantEngine } from "./assistant-engine";

// Portals, the TV and the no-login links (check-in, porter, crew, portal preview) never show it.
const HIDDEN = ["/login", "/drive", "/claude", "/board/tv", "/tv", "/portal", "/portal-preview", "/subcontractor-portal", "/subcontractor-page", "/checkin", "/porter", "/crew-link", "/unsubscribe"];
const hiddenOn = (pathname: string) => HIDDEN.some((path) => pathname === path || pathname.startsWith(`${path}/`)) || pathname.endsWith("/login");

export default function MuseFloat() {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [staff, setStaff] = useState(false);
  const engine = useAssistantEngine(staff);
  const [last, setLast] = useState<LastAccount | null>(null);
  const [panel, setPanel] = useState<"none" | "muse" | "recorder" | "ask">("none");
  // The account the panel works on: this / the last one opened, until another is picked.
  const [chosen, setChosen] = useState<PickedAccount | null>(null);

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

  // A link in the panel (Plan my week) goes to another page: the panel closes. The Recorder (it may be recording) and Ask Muse (it may have opened the page) stay; Ask Muse closes itself when it opens a page.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPanel((now) => (now === "recorder" || now === "ask" ? now : "none"));
  }, [pathname]);

  // The last account opened: read now, and again when an account page saves one.
  useEffect(() => {
    const read = () => {
      const now = readLastAccount();
      setLast(now);
      // A new account page opened: the panel follows it.
      setChosen(now ? { id: now.id, name: now.name } : null);
    };
    read();
    window.addEventListener(LAST_ACCOUNT_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(LAST_ACCOUNT_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);

  if (!staff || hiddenOn(pathname)) return null;
  const onThisAccount = Boolean(last && chosen && last.id === chosen.id && last.path === pathname);

  return (
    <>
      <div className="muse-fab-room" aria-hidden="true" />
      <button type="button" className="muse-fab" aria-label={engine === "claude" ? "Assistant, account summary and recorder" : "Muse: ask, account summary and recorder"} aria-haspopup="dialog" onClick={() => setPanel("muse")}>
        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
          <path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
        </svg>
        <span>{engine === "claude" ? "Assistant" : "Muse"}</span>
      </button>

      <Sheet
        open={panel === "muse"}
        title={engine === "claude" ? "Assistant" : "Muse"}
        text={chosen ? (onThisAccount ? "This account:" : last && last.id === chosen.id ? "The last account you opened:" : "The account you picked:") : "Pick an account for its summary and the Recorder."}
        onClose={() => setPanel("none")}
      >
        <div className="muse-panel">
          <AccountPickerField label="Account" value={chosen} onChange={setChosen} />
          {chosen ? <MuseSummary key={chosen.id} accountId={chosen.id} accountName={chosen.name} /> : null}
          {engine === "claude" ? (
            <BigButton
              onClick={() => {
                setPanel("none");
                router.push("/claude");
              }}
            >
              🎙 Personal Assistant
            </BigButton>
          ) : (
            <BigButton onClick={() => setPanel("ask")}>💬 Ask Muse</BigButton>
          )}
          <BigButton kind="second" onClick={() => setPanel("recorder")}>
            🎙 Recorder
          </BigButton>
        </div>
      </Sheet>

      <RecorderSheet open={panel === "recorder"} onClose={() => setPanel("none")} account={chosen} />
      <AskMuseSheet open={panel === "ask"} onClose={() => setPanel("none")} account={chosen} />
    </>
  );
}
