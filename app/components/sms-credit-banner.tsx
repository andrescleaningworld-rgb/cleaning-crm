// The Textbelt credit warning on the Pin Board and its TV: red when credit is 0
// (no texts go out), amber when it is under 50. Nothing when it is fine or not
// known yet. The number is the one Textbelt gave after the last text
// (lib/pg/sms-credit.ts). Also red when the safety limit has texts paused
// (30 an hour / 150 a day, lib/pg/sms-sends.ts).

import type { SmsCredit } from "@/lib/pg/sms-credit";

/** "3:45 PM" (New York time). */
const restartAt = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

export default function SmsCreditBanner({ credit, tv = false }: { credit: SmsCredit | null | undefined; tv?: boolean }) {
  // The safety limit (lib/pg/sms-sends.ts): red, whatever the credit.
  if (credit?.paused) {
    const per = credit.paused.window === "hour" ? "in the last hour" : "in the last 24 hours";
    return (
      <div
        role="alert"
        data-sms-credit="paused"
        style={{ background: "#b91c1c", color: "#ffffff", borderRadius: 12, padding: tv ? "10px 18px" : "10px 14px", margin: "8px 0", fontWeight: 800, fontSize: tv ? 26 : 16, textAlign: "center" }}
      >
        {`Texts paused: safety limit reached (${credit.paused.limit} ${per})`}
        {!tv ? <span style={{ fontWeight: 400 }}>{` · Starts again by itself at about ${restartAt(credit.paused.until)}. Emails still go out.`}</span> : null}
      </div>
    );
  }
  if (!credit || credit.level === "ok") return null;
  const zero = credit.level === "zero";
  return (
    <div
      role="alert"
      data-sms-credit={credit.level}
      style={{
        background: zero ? "#b91c1c" : "#fef3c7",
        color: zero ? "#ffffff" : "#78350f",
        border: zero ? "none" : "1px solid #f59e0b",
        borderRadius: 12,
        padding: tv ? "10px 18px" : "10px 14px",
        margin: "8px 0",
        fontWeight: 800,
        fontSize: tv ? 26 : 16,
        textAlign: "center",
      }}
    >
      {zero ? "Texts are OFF — Textbelt credit is 0" : `Textbelt credit low: ${credit.quota} left`}
      {!tv ? <span style={{ fontWeight: 400 }}>{zero ? " · Buy more on textbelt.com. Emails still go out." : " · Buy more on textbelt.com."}</span> : null}
    </div>
  );
}
