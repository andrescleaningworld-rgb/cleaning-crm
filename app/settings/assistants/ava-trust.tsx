"use client";

// Settings → Assistants, "Ava: trust levels" (owner only; app/api/ava/trust,
// lib/ava/trust.ts). One row per kind of change Ava can make: its level
// (Suggest / Ask / Do and tell) and its record for the last 90 days (done,
// said no to the read-back, undone), with a "Ready to move up?" hint. Kinds
// with money, anything customers see, texts and CW Now to-dos stop at Ask.

import { useCallback, useEffect, useState } from "react";
import { Card, ErrorBox, SkeletonList, StatusPill, showToast } from "@/app/ui";

type Level = "suggest" | "ask" | "do";
type Action = { name: string; label: string; capped: boolean; why?: string };
type Record_ = { name: string; done: number; saidNo: number; undone: number; undoneLast30: number; ready: boolean };
type Data = { actions: Action[]; levels: Record<string, Level>; records: Record_[]; readyRule: { done: number; undone: number; saidNoShare: number } };

const LEVELS: { value: Level; label: string }[] = [
  { value: "suggest", label: "Suggest" },
  { value: "ask", label: "Ask" },
  { value: "do", label: "Do and tell" },
];

export default function AvaTrust() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch("/api/ava/trust", { cache: "no-store" });
      const json = (await response.json().catch(() => ({}))) as Data & { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "Could not load.");
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(name: string, level: Level) {
    setBusy(name);
    try {
      const response = await fetch("/api/ava/trust", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, level }) });
      const json = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "That did not save. Try again.");
      showToast("Saved ✓");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That did not save. Try again.", "bad");
    } finally {
      setBusy("");
    }
  }

  if (error) return <ErrorBox title="Ava's trust levels did not load" text={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList rows={3} />;
  const records = new Map(data.records.map((r) => [r.name, r]));
  const rule = data.readyRule;

  return (
    <Card title="Ava: trust levels">
      <div className="ui-stack">
        <p className="ui-muted">
          For each kind of change: <strong>Suggest</strong> = Ava only says what she would do. <strong>Ask</strong> = she reads it back and waits for a yes (the
          usual way). <strong>Do and tell</strong> = when the request is clear she does it and says so; &quot;undo&quot; still takes it back. These apply to everyone.
          Money, anything customers see, texts and CW Now to-dos never go past Ask. A kind undone twice in 7 days goes back to Ask by itself.
        </p>
        <p className="ui-muted" style={{ fontSize: "0.85em" }}>
          Record = the last 90 days. &quot;Ready to move up?&quot; shows at {rule.done}+ done, at most {rule.undone} undone (none in 30 days) and &quot;no&quot; under{" "}
          {Math.round(rule.saidNoShare * 100)}%.
        </p>
        {data.actions.map((action) => {
          const record = records.get(action.name);
          const level = data.levels[action.name] ?? "ask";
          return (
            <div key={action.name} style={{ borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8 }}>
              <div className="ui-actions-row" style={{ justifyContent: "space-between", gap: 8 }}>
                <strong>{action.label}</strong>
                <select
                  className="ui-input"
                  style={{ maxWidth: 170 }}
                  aria-label={`Trust level for ${action.label}`}
                  value={level}
                  disabled={Boolean(busy)}
                  onChange={(event) => void change(action.name, event.target.value as Level)}
                >
                  {LEVELS.filter((l) => !(action.capped && l.value === "do")).map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="ui-muted" style={{ fontSize: "0.9em" }}>
                Done {record?.done ?? 0} · said no {record?.saidNo ?? 0} · undone {record?.undone ?? 0}
                {action.capped ? ` · stops at Ask (${action.why})` : ""}
                {!action.capped && level !== "do" && record?.ready ? (
                  <>
                    {" "}
                    <StatusPill kind="done">Ready to move up?</StatusPill>
                  </>
                ) : null}
              </p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
