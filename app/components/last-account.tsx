"use client";

// The last account opened in this browser, for the floating Muse button
// (./MuseFloat.tsx): on an account page it summarizes that account,
// anywhere else the last one opened, with its name shown. Kept in this
// browser only (each phone and computer has its own). Nothing is sent.

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const KEY = "cwMuseLastAccount";
export const LAST_ACCOUNT_EVENT = "cw-muse-last-account";

/** `path`: the account page it was saved on, so the button knows "this account" from "the last one". */
export type LastAccount = { id: string; name: string; path: string };

export function readLastAccount(): LastAccount | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) || "null") as Partial<LastAccount> | null;
    return saved && typeof saved.id === "string" && saved.id && typeof saved.name === "string" ? { id: saved.id, name: saved.name, path: String(saved.path ?? "") } : null;
  } catch {
    return null;
  }
}

/** Put on the account page: remembers it. Shows nothing. */
export function RememberAccount({ id, name }: { id: string; name: string }) {
  const pathname = usePathname();
  useEffect(() => {
    if (!id) return;
    try {
      window.localStorage.setItem(KEY, JSON.stringify({ id, name: name || "this account", path: pathname }));
    } catch {
      // Private mode: the button falls back to "open an account first".
    }
    window.dispatchEvent(new Event(LAST_ACCOUNT_EVENT));
  }, [id, name, pathname]);
  return null;
}
