"use client";

// The "Fill in sub pay" paper of a Markate extra job (item_id "mksub-<job id>",
// lib/pg/markate-extra-work.ts), in the Pin Board popup:
//   - pick the sub + type the sub pay -> Save sub pay
//   - or "In-house, no sub pay" (our own crew: no sub, $0)
// Either one takes the paper down. Works also when the job is already Done
// (the Extra Job form locks done jobs). Server: app/api/markate/extra-work.

import { useEffect, useState } from "react";
import { BigButton, Field, SelectField } from "@/app/ui";

type Choices = {
  job: { id: string; jobNumber: string; accountName: string; description: string; amount: number; subId: string; subPay: number | null; inHouse: boolean; status: string };
  subs: { id: string; name: string }[];
};

export const isMarkateSubPayPaper = (itemId: string) => /^mksub-\d+$/.test(itemId);

async function post(body: Record<string, unknown>): Promise<void> {
  const response = await fetch("/api/markate/extra-work", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
  if (!response.ok || data.success !== true) throw new Error(data.error || "That did not save. Try again.");
}

export default function MarkateSubPayBox({ itemId, onDone }: { itemId: string; onDone: () => void }) {
  const jobId = itemId.slice("mksub-".length);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [loadError, setLoadError] = useState("");
  const [subId, setSubId] = useState("");
  const [pay, setPay] = useState("");
  const [busy, setBusy] = useState<"" | "pay" | "inHouse">("");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    fetch(`/api/markate/extra-work?subPay=${encodeURIComponent(jobId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: Partial<Choices> & { success?: boolean; ready?: boolean; error?: string }) => {
        if (!alive) return;
        if (!data.success || !data.job || !data.subs) return setLoadError(data.ready === false ? "Markate extra work is not set up in this database yet." : data.error || "The job did not load.");
        setChoices({ job: data.job, subs: data.subs });
        setSubId(data.job.subId);
        setPay(data.job.subPay === null ? "" : String(data.job.subPay));
      })
      .catch(() => alive && setLoadError("The job did not load. Check the signal."));
    return () => {
      alive = false;
    };
  }, [jobId]);

  async function save(kind: "pay" | "inHouse") {
    setError("");
    if (kind === "pay" && !subId) return setError("Pick the sub.");
    if (kind === "pay" && (pay.trim() === "" || !(Number(pay) >= 0))) return setError("Enter the sub pay.");
    setBusy(kind);
    try {
      await post(kind === "pay" ? { action: "subPay", jobId, subId, subPay: Number(pay) } : { action: "inHouse", jobId });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save. Try again.");
    } finally {
      setBusy("");
    }
  }

  if (loadError) return <p role="alert">{loadError}</p>;
  if (!choices) return <p role="status">Loading the job…</p>;
  const { job } = choices;
  return (
    <div className="recorder" data-markate-sub-pay>
      <p>
        <strong>{job.jobNumber}</strong> · ${job.amount.toFixed(2)} before tax{job.status === "done" ? " · Done" : ""}
        <br />
        {job.description}
      </p>
      <SelectField label="Sub" value={subId} disabled={busy !== ""} onChange={(event) => setSubId(event.target.value)}>
        <option value="">Pick the sub</option>
        {choices.subs.map((sub) => (
          <option key={sub.id} value={sub.id}>
            {sub.name}
          </option>
        ))}
      </SelectField>
      <Field label="Sub pay ($)" type="number" inputMode="decimal" min={0} step="0.01" value={pay} disabled={busy !== ""} onChange={(event) => setPay(event.target.value)} />
      {error ? <p role="alert">{error}</p> : null}
      <BigButton busy={busy === "pay"} busyLabel="Saving…" disabled={busy !== ""} onClick={() => void save("pay")}>
        Save sub pay
      </BigButton>
      <BigButton kind="second" busy={busy === "inHouse"} busyLabel="Saving…" disabled={busy !== ""} onClick={() => void save("inHouse")}>
        In-house, no sub pay
      </BigButton>
    </div>
  );
}
