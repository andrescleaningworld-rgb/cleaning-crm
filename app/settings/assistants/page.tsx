"use client";

// Settings -> Assistants (voice actions, docs/voice-actions-plan.md).
//   Everyone: whether voice actions are on for them, and their OWN voice key
//   for Muse voice (made here, shown once, never a shared key).
//   The owner: each person on or off, remove anyone's key, and everyone's
//   recent assistant actions. Someone with no CRM login yet can't be turned on.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, EmptyState, ErrorBox, Screen, SkeletonList, StatusPill, showToast } from "@/app/ui";
import { formatCrewDateTime } from "@/lib/crewDateTime";

type Person = {
  managerAccountId: string;
  name: string;
  role: "manager" | "owner" | "";
  hasLogin: boolean;
  enabled: boolean;
  hasKey: boolean;
  keyHint: string;
  keyMadeAt: string | null;
  keyUsedAt: string | null;
};
type Activity = { id: string; when: string; person: string; assistant: string; action: string; say: string; status: string };
type Limits = { reads: number; prepares: number; writes: number; sends: number; pendingMinutes: number; undoHours: number };
type Data = { ready: boolean; isOwner?: boolean; me?: Person | null; people?: Person[]; recent?: Activity[]; limits?: Limits };

const STATUS_WORDS: Record<string, string> = {
  read: "Looked up",
  pending: "Waiting for yes",
  running: "Doing",
  done: "Done",
  failed: "Failed",
  expired: "No yes, dropped",
  undoing: "Undoing",
  undone: "Undone",
};

export default function AssistantsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [newKey, setNewKey] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch("/api/assistant-access", { cache: "no-store" });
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

  async function post(body: Record<string, unknown>, done: string, busyId: string): Promise<{ key?: string } | null> {
    setBusy(busyId);
    try {
      const response = await fetch("/api/assistant-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; key?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "That did not save. Try again.");
      if (done) showToast(done);
      await load();
      return json;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That did not save. Try again.", "bad");
      return null;
    } finally {
      setBusy("");
    }
  }

  async function makeKey() {
    const result = await post({ action: "makeKey" }, "", "me-key");
    if (result?.key) setNewKey(result.key);
  }

  const me = data?.me ?? null;

  return (
    <Screen title="Assistants" subtitle="Muse voice and Claude can look things up and, after you say yes, do work in the CRM as you." backHref="/settings">
      {error ? <ErrorBox title="Could not load" text={error} onRetry={() => void load()} /> : null}
      {!error && data === null ? <SkeletonList /> : null}
      {data && !data.ready ? <p className="ui-muted">Assistants are not set up on this database yet.</p> : null}

      {data?.ready ? (
        <div className="ui-stack">
          <Card title="You" right={<StatusPill kind={me?.enabled ? "done" : "off"}>{me?.enabled ? "On" : "Off"}</StatusPill>}>
            <div className="ui-stack">
              {!me ? <p>You are not on the managers list, so assistants can&apos;t act for you.</p> : null}
              {me && !me.enabled ? <p>Voice actions are off for you. The owner turns them on here.</p> : null}
              {me?.enabled ? (
                <>
                  <p>
                    Your voice key lets Muse voice act <strong>as you</strong>. Everything it does is in the Activity Log as &quot;Muse (voice) for {me.name}&quot;. Keep it private: anyone
                    with it can ask as you.
                  </p>
                  <p className="ui-muted">
                    {me.hasKey
                      ? `Your key ends in …${me.keyHint}. Made ${me.keyMadeAt ? formatCrewDateTime(me.keyMadeAt) : "?"}${me.keyUsedAt ? `, last used ${formatCrewDateTime(me.keyUsedAt)}` : ", not used yet"}.`
                      : "You have no voice key yet."}
                  </p>
                  {newKey ? (
                    <div className="ui-stack">
                      <p className="ui-strong">Your new key. Copy it into Muse now: it is shown only once.</p>
                      <code style={{ wordBreak: "break-all", userSelect: "all" }}>{newKey}</code>
                      <div className="ui-actions-row">
                        <BigButton
                          kind="second"
                          onClick={() => {
                            void navigator.clipboard?.writeText(newKey).then(() => showToast("Copied ✓"));
                          }}
                        >
                          Copy
                        </BigButton>
                        <BigButton kind="quiet" onClick={() => setNewKey("")}>
                          I copied it
                        </BigButton>
                      </div>
                    </div>
                  ) : null}
                  <div className="ui-actions-row">
                    <BigButton kind="second" busy={busy === "me-key"} busyLabel="Making…" disabled={Boolean(busy)} onClick={() => void makeKey()}>
                      {me.hasKey ? "Make a new key (the old one stops)" : "Make my voice key"}
                    </BigButton>
                    {me.hasKey ? (
                      <BigButton kind="danger" busy={busy === "me-remove"} disabled={Boolean(busy)} onClick={() => void post({ action: "removeKey" }, "Key removed ✓", "me-remove")}>
                        Remove my key
                      </BigButton>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          </Card>

          {data.isOwner && data.people ? (
            <Card title="Who can use assistants">
              <div className="ui-stack">
                <p className="ui-muted">
                  Off by default. Off stops everything for that person at once, whatever key they have. Everyone hears the same read-back and must say yes before anything is done;
                  undo works for {data.limits?.undoHours ?? 24} hours. Limits per person per hour: {data.limits?.reads} look-ups, {data.limits?.writes} actions, {data.limits?.sends} texts.
                </p>
                {data.people.map((person) => (
                  <div key={person.managerAccountId || person.name} className="ui-stack" style={{ borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8 }}>
                    <p>
                      <strong>{person.name}</strong>
                      {person.role === "owner" ? " (owner)" : ""} ·{" "}
                      {!person.hasLogin ? "No CRM login yet: they set a password on the login page first." : person.enabled ? "On" : "Off"}
                      {person.hasKey ? ` · voice key …${person.keyHint}${person.keyUsedAt ? `, used ${formatCrewDateTime(person.keyUsedAt)}` : ""}` : ""}
                    </p>
                    {person.role === "owner" && person.hasLogin ? (
                      <p className="ui-muted">The owner is always on in Ask Muse and Drive mode. This switch pauses only the owner&apos;s voice key.</p>
                    ) : null}
                    {person.hasLogin ? (
                      <div className="ui-actions-row">
                        <BigButton
                          kind={person.enabled ? "second" : "main"}
                          busy={busy === `on-${person.managerAccountId}`}
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void post(
                              { action: "setEnabled", managerAccountId: person.managerAccountId, enabled: !person.enabled },
                              `${person.name}: ${person.enabled ? "off" : "on"} ✓`,
                              `on-${person.managerAccountId}`
                            )
                          }
                        >
                          {person.enabled ? "Turn off" : "Turn on"}
                        </BigButton>
                        {person.hasKey && person.managerAccountId !== me?.managerAccountId ? (
                          <BigButton
                            kind="quiet"
                            busy={busy === `key-${person.managerAccountId}`}
                            disabled={Boolean(busy)}
                            onClick={() => void post({ action: "removeKey", managerAccountId: person.managerAccountId }, `${person.name}'s key removed ✓`, `key-${person.managerAccountId}`)}
                          >
                            Remove their key
                          </BigButton>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          <Card title={data.isOwner ? "Recent assistant activity (everyone)" : "Your recent assistant activity"}>
            {data.recent && data.recent.length ? (
              <div className="ui-stack">
                {data.recent.map((row) => (
                  <p key={row.id}>
                    <span className="ui-muted">{formatCrewDateTime(row.when)}</span> · {row.person} · <strong>{STATUS_WORDS[row.status] ?? row.status}</strong>: {row.say || row.action}
                  </p>
                ))}
              </div>
            ) : (
              <EmptyState title="Nothing yet" text="Look-ups and actions done by voice show up here and in the Activity Log." />
            )}
          </Card>
        </div>
      ) : null}
    </Screen>
  );
}
