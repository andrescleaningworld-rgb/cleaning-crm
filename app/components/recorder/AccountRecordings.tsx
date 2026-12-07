"use client";

// "Recordings" on the account page: the Recorder button and this account's
// saved recordings (summary, action items, customer asks, transcript, and the
// audio when it was kept). Staff only (app/api/recordings). The audio link is
// the private "/api/files/..." route: it opens only with the staff login.

import { useEffect, useState } from "react";
import { BigButton, Card } from "@/app/ui";
import RecorderSheet from "./Recorder";

type Recording = {
  id: number;
  source: "recorded" | "uploaded";
  durationSeconds: number;
  transcript: string;
  summary: string;
  actionItems: string[];
  customerAsks: string[];
  audioUrl: string;
  createdBy: string;
  createdAt: string;
};

const when = (value: string) => {
  const t = Date.parse(value);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const minutes = (seconds: number) => (seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);

export default function AccountRecordings({ accountId, accountName }: { accountId: string; accountName: string }) {
  const [open, setOpen] = useState(false);
  const [recordings, setRecordings] = useState<Recording[] | null>(null);
  const [ready, setReady] = useState(true);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    fetch(`/api/recordings?accountId=${encodeURIComponent(accountId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; ready?: boolean; recordings?: Recording[] }) => {
        if (!alive) return;
        setReady(data.ready !== false);
        setRecordings(data.success ? (data.recordings ?? []) : []);
      })
      .catch(() => alive && setRecordings([]));
    return () => {
      alive = false;
    };
  }, [accountId, reload]);

  if (!ready) return null;
  return (
    <Card title="Recordings">
      <div className="recorder">
        <BigButton kind="second" onClick={() => setOpen(true)}>
          🎙 Recorder
        </BigButton>
        {recordings && recordings.length === 0 ? <p className="ui-muted">No recordings yet. Record a walk-through or a talk with the customer, or upload a Voice Memo.</p> : null}
        {recordings?.map((recording) => (
          <details key={recording.id} className="recorder-saved">
            <summary>
              {when(recording.createdAt)} · {minutes(recording.durationSeconds)} · {recording.createdBy || "staff"}
            </summary>
            {recording.summary ? <p>{recording.summary}</p> : null}
            {recording.actionItems.length ? (
              <>
                <h3 className="recorder-h">Action items</h3>
                <ul className="recorder-items">
                  {recording.actionItems.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {recording.customerAsks.length ? (
              <>
                <h3 className="recorder-h">The customer asked for</h3>
                <ul className="recorder-items">
                  {recording.customerAsks.map((ask, index) => (
                    <li key={index}>{ask}</li>
                  ))}
                </ul>
              </>
            ) : null}
            <details className="recorder-transcript">
              <summary>Transcript</summary>
              <p>{recording.transcript}</p>
            </details>
            {recording.audioUrl ? (
              <p>
                <a href={recording.audioUrl} target="_blank" rel="noopener noreferrer">
                  ▶ Play the audio (staff only)
                </a>
              </p>
            ) : (
              <p className="ui-muted">Audio not kept.</p>
            )}
          </details>
        ))}
      </div>
      <RecorderSheet open={open} onClose={() => setOpen(false)} account={{ id: accountId, name: accountName }} onSaved={() => setReload((n) => n + 1)} />
    </Card>
  );
}
