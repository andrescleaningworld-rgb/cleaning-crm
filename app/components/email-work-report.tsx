"use client";

// "✉️ Email to customer" for a Photo Checklist Work Report (the account's CW
// Now card and the Pin Board paper). Opens on the address the customer
// check-in would use (never a billing inbox), which can be changed or picked
// from the account's other addresses, and says exactly what will be sent
// before anything goes. Nothing is ever sent by itself.
// API: app/api/crew-link/work-reports (GET ?id&recipient=1, POST action "email").

import { useEffect, useState } from "react";
import { BigButton, Field, Sheet, showToast } from "@/app/ui";

type Recipient = { success?: boolean; error?: string; email?: string; billingOnly?: boolean; others?: string[]; placeName?: string; visitAt?: string };

const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });

export default function EmailWorkReportSheet({ reportId, onClose, onSent }: { reportId: number | null; onClose: () => void; onSent?: (to: string) => void }) {
  const [info, setInfo] = useState<Recipient | null>(null);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!reportId) return;
    let cancelled = false;
    setInfo(null);
    setTo("");
    setError("");
    void fetch(`/api/crew-link/work-reports?id=${reportId}&recipient=1`, { cache: "no-store" })
      .then((response) => response.json())
      .then((reply: Recipient) => {
        if (cancelled) return;
        if (!reply.success) {
          setError(reply.error || "The customer's email did not load.");
          setInfo({});
          return;
        }
        setInfo(reply);
        setTo(reply.email ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setError("The customer's email did not load.");
          setInfo({});
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reportId]);

  async function send() {
    if (!reportId || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/crew-link/work-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "email", id: reportId, to: to.trim() }) });
      const reply = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; to?: string };
      if (!response.ok || !reply.success) throw new Error(reply.error || "It was not sent. Try again.");
      showToast(`Work Report emailed to ${reply.to ?? to.trim()} ✓`);
      onSent?.(reply.to ?? to.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "It was not sent. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const address = to.trim();
  const place = info?.placeName ?? "";
  const day = info?.visitAt ? dayText(info.visitAt) : "";

  return (
    <Sheet
      open={reportId !== null}
      title="Email to customer"
      text={place ? `The Work Report of ${place}${day ? `, ${day}` : ""}, as a PDF.` : ""}
      onClose={onClose}
      busy={busy}
      actions={
        <BigButton disabled={busy || !info || !address} onClick={() => void send()}>
          {busy ? "Sending…" : address ? `Send to ${address}` : "Send"}
        </BigButton>
      }
    >
      <div className="ui-stack">
        {!info ? <p className="ui-muted">Loading the customer&apos;s email…</p> : null}
        {info && !info.email ? (
          <p className="ui-field-error">{info.billingOnly ? "This account only has a billing inbox on file. Type the customer's email." : "This account has no email on file. Type the customer's email."}</p>
        ) : null}
        {info ? <Field label="Send to" type="email" inputMode="email" autoComplete="off" value={to} onChange={(event) => setTo(event.target.value)} disabled={busy} /> : null}
        {info?.others?.length ? (
          <div className="flex flex-wrap gap-2">
            {info.others.map((email) => (
              <button key={email} type="button" disabled={busy} onClick={() => setTo(email)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
                {email}
              </button>
            ))}
          </div>
        ) : null}
        {info ? (
          <p className="ui-hint" style={{ margin: 0 }}>
            The email says the report is from our team&apos;s visit and that they can reply with any questions. Replies go to crm@cleaningworldinc.com.
          </p>
        ) : null}
        {error ? <p className="ui-field-error">{error}</p> : null}
      </div>
    </Sheet>
  );
}
