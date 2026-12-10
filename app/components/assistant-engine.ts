"use client";

// Which assistant the header's mic and the floating button open: Ask Claude
// (/claude, the default) or, after the owner switches back in Settings →
// Assistants, Muse (Drive mode and the Ask Muse chat). Asked once per page
// load (GET /api/claude); until it answers, Claude.

import { useEffect, useState } from "react";

export type Engine = "claude" | "muse";

let asked: Promise<Engine> | null = null;

function ask(): Promise<Engine> {
  asked ??= fetch("/api/claude", { cache: "no-store" })
    .then((response) => response.json())
    .then((data: { engine?: string }) => (data.engine === "muse" ? "muse" : "claude") as Engine)
    .catch(() => "claude" as Engine);
  return asked;
}

/** "claude" or "muse". `enabled` false (not staff, login page): never asks. */
export function useAssistantEngine(enabled = true): Engine {
  const [engine, setEngine] = useState<Engine>("claude");
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void ask().then((value) => alive && setEngine(value));
    return () => {
      alive = false;
    };
  }, [enabled]);
  return engine;
}
