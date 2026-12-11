"use client";

// Settings → Assistants, each person's own Ava settings (app/api/ava/me):
//   My brief and pushes   the morning brief time (or off), quiet hours (default
//                         8 pm to 7 am) and pushes on/off; the last pushes.
//                         At most 3 a day; urgent ones skip the limit but still
//                         wait for quiet hours to end (lib/ava/pushes.ts).
//   My recent chats       the short summaries Ava keeps of the last 10
//                         conversations (lib/ava/chats.ts), with Clear.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, ErrorBox, SelectField, SkeletonList, StatusPill, showToast } from "@/app/ui";
import { formatCrewDateTime } from "@/lib/crewDateTime";

type Settings = { briefTime: string; quietStart: string; quietEnd: string; pushesOn: boolean };
type Push = { title: string; body: string; status: string; reason: string; at: string; urgent: boolean };
type Chat = { id: number; summary: string; at: string };
type Data = { ready: boolean; settings: Settings; pushes: Push[]; chats: Chat[]; maxPerDay: number };

/** Every half hour, as "HH:MM" with a friendly label. */
const TIMES = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2);
  const m = i % 2 ? "30" : "00";
  const value = `${String(h).padStart(2, "0")}:${m}`;
  const label = `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "am" : "pm"}`;
  return { value, label };
});
const BRIEF_TIMES = TIMES.filter((t) => t.value >= "05:00" && t.value <= "11:00");
const STATUS: Record<string, string> = { sent: "Sent", queued: "Waiting", sending: "Sending", failed: "Not delivered", dropped: "Not sent" };

export default function AvaMe() {
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch("/api/ava/me", { cache: "no-store" });
      const json = (await response.json().catch(() => ({}))) as Data & { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "Could not load.");
      setData(json);
      setDraft(json.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: Record<string, unknown>, done: string, busyId: string) {
    setBusy(busyId);
    try {
      const response = await fetch("/api/ava/me", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "That did not save. Try again.");
      showToast(done);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That did not save. Try again.", "bad");
    } finally {
      setBusy("");
    }
  }

  if (error) return <ErrorBox title="Your Ava settings did not load" text={error} onRetry={() => void load()} />;
  if (!data || !draft) return <SkeletonList rows={2} />;
  if (!data.ready) {
    return (
      <Card title="Ava: my brief and pushes">
        <p className="ui-muted">This turns on once Ava&apos;s database update (migration 117) is in.</p>
      </Card>
    );
  }

  const changed = JSON.stringify(draft) !== JSON.stringify(data.settings);
  const set = (change: Partial<Settings>) => setDraft({ ...draft, ...change });

  return (
    <>
      <Card title="Ava: my brief and pushes" right={<StatusPill kind={draft.pushesOn ? "done" : "off"}>{draft.pushesOn ? "On" : "Off"}</StatusPill>}>
        <div className="ui-stack">
          <p className="ui-muted">
            Ava can send a push to your phone: a morning brief at the time you pick, and a message when she finds something new on {""}
            your accounts. At most {data.maxPerDay} a day; urgent ones can go over that. Nothing goes out during your quiet hours: it waits until they end.
            Tap a push to talk it over with Ava. Pushes never show money.
          </p>
          <label className="ui-actions-row" style={{ gap: 8 }}>
            <input type="checkbox" checked={draft.pushesOn} onChange={(event) => set({ pushesOn: event.target.checked })} style={{ width: 22, height: 22 }} />
            <span>Send me pushes from Ava</span>
          </label>
          <SelectField label="Morning brief" value={draft.briefTime} onChange={(event) => set({ briefTime: event.target.value })} disabled={!draft.pushesOn}>
            <option value="">No morning brief</option>
            {BRIEF_TIMES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </SelectField>
          <div className="ui-actions-row" style={{ gap: 12 }}>
            <SelectField label="Quiet from" value={draft.quietStart} onChange={(event) => set({ quietStart: event.target.value })}>
              {TIMES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </SelectField>
            <SelectField label="Until" value={draft.quietEnd} onChange={(event) => set({ quietEnd: event.target.value })}>
              {TIMES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </SelectField>
          </div>
          <BigButton busy={busy === "save"} busyLabel="Saving…" disabled={!changed || Boolean(busy)} onClick={() => void post({ action: "settings", ...draft }, "Saved ✓", "save")}>
            Save
          </BigButton>
          {data.pushes.length ? (
            <div className="ui-stack">
              <p className="ui-strong">Last pushes</p>
              {data.pushes.map((push, index) => (
                <div key={index} style={{ borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8 }}>
                  <strong>{push.title}</strong> {push.urgent ? <StatusPill kind="needs-you">Urgent</StatusPill> : null}
                  <p className="ui-muted">{push.body}</p>
                  <p className="ui-muted" style={{ fontSize: "0.85em" }}>
                    {STATUS[push.status] ?? push.status}
                    {push.reason ? ` (${push.reason})` : ""} · {formatCrewDateTime(push.at)}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </Card>

      <Card title="Ava: my recent chats">
        <div className="ui-stack">
          <p className="ui-muted">
            Ava keeps one short line about each of your last 10 conversations, so you can say &quot;like last time&quot;. Only you and your Ava use them.
          </p>
          {data.chats.length === 0 ? <p className="ui-muted">Nothing kept yet.</p> : null}
          {data.chats.map((chat) => (
            <div key={chat.id} className="ui-actions-row" style={{ borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8, justifyContent: "space-between" }}>
              <span>
                {chat.summary} <span className="ui-muted">· {formatCrewDateTime(chat.at)}</span>
              </span>
              <BigButton kind="second" busy={busy === `chat-${chat.id}`} busyLabel="…" disabled={Boolean(busy)} onClick={() => void post({ action: "clearChats", id: chat.id }, "Removed ✓", `chat-${chat.id}`)}>
                Remove
              </BigButton>
            </div>
          ))}
          {data.chats.length ? (
            <BigButton kind="second" busy={busy === "clear"} busyLabel="Clearing…" disabled={Boolean(busy)} onClick={() => void post({ action: "clearChats" }, "Cleared ✓", "clear")}>
              Clear all
            </BigButton>
          ) : null}
        </div>
      </Card>
    </>
  );
}
