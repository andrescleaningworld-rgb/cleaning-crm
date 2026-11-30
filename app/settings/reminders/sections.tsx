"use client";

// The sections of Settings -> Reminders & check-ins (./page.tsx), top to
// bottom. Each reminder feature adds its own section to SECTIONS.

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { BigButton, Card, showToast } from "@/app/ui";
import { CHECKIN_TEST_EMAIL } from "@/lib/customerCheckin";
import { DEFAULT_FEATURE_SETTINGS, type AtRiskSetting, type ComplaintClockSetting, type FeatureSettingKey, type FeatureSettings } from "@/lib/featureSettings";

export type SectionProps = {
  settings: FeatureSettings;
  canEdit: boolean;
  save: <K extends FeatureSettingKey>(key: K, value: FeatureSettings[K]) => Promise<boolean>;
};

/** One big on/off line. Green when on. */
export function Switch({ label, text, on, canEdit, onChange }: { label: string; text: string; on: boolean; canEdit: boolean; onChange: (next: boolean) => void }) {
  return (
    <div className="ui-stack">
      <p className="ui-strong">{label}</p>
      <p className="ui-card-text">{text}</p>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={!canEdit}
        onClick={() => onChange(!on)}
        className="ui-btn"
        style={{ minHeight: 56, fontSize: 18, fontWeight: 700, color: "#ffffff", background: on ? "#15803d" : "#64748b" }}
      >
        {on ? "ON · tap to turn off" : "OFF · tap to turn on"}
      </button>
    </div>
  );
}

function InsuranceSection({ settings, canEdit, save }: SectionProps) {
  return (
    <Card title="🛡️ Sub insurance">
      <div className="ui-stack">
        <p className="ui-card-text">
          The office always gets a paper on the Pin Board and an email to info@ 30 days before a sub&apos;s insurance expires, and again when it expires.
        </p>
        <Switch
          label="Subs upload their insurance in the portal"
          text={'The "Upload my insurance" button and banner in the sub portal, and the reminder emails to subs (English, Spanish, Portuguese): missing or expired every 7 days, expiring at 30, 14 and 3 days before. Only active subs with an active account. Paused while a COI waits for approval. What a sub sends waits for the office to approve it.'}
          on={settings.subInsurancePortal.on}
          canEdit={canEdit}
          onChange={(on) => void save("subInsurancePortal", { on })}
        />
      </div>
    </Card>
  );
}

/** A pair of number boxes: when it turns yellow, when it turns red. */
function ThresholdRow({ label, yellow, red, onYellow, onRed, disabled, unit }: { label: string; yellow: number; red: number; onYellow: (n: number) => void; onRed: (n: number) => void; disabled: boolean; unit: string }) {
  const box = (value: number, onChange: (n: number) => void, color: string, word: string) => (
    <label className="ui-field" style={{ flex: 1 }}>
      <span className="ui-label">
        {color} {word}
      </span>
      <input className="ui-input" type="number" min={0} inputMode="decimal" disabled={disabled} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
  return (
    <div className="ui-stack">
      <p className="ui-strong">{label}</p>
      <div className="ui-actions-row" style={{ alignItems: "flex-end" }}>
        {box(yellow, onYellow, "🟡", `Yellow ${unit}`)}
        {box(red, onRed, "🔴", `Red ${unit}`)}
      </div>
    </div>
  );
}

function AtRiskSection({ settings, canEdit, save }: SectionProps) {
  const [t, setT] = useState<AtRiskSetting>(settings.atRisk);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- follow the saved values once they load
  useEffect(() => setT(settings.atRisk), [settings.atRisk]);
  const set = (field: keyof AtRiskSetting) => (n: number) => setT((current) => ({ ...current, [field]: Number.isFinite(n) ? n : 0 }));
  const d = DEFAULT_FEATURE_SETTINGS.atRisk;
  return (
    <Card title="🚦 At risk accounts">
      <div className="ui-stack">
        <p className="ui-card-text">
          Each active account gets 🟢 / 🟡 / 🔴. It takes the worst of these. A red account gets a paper in its manager&apos;s square. Staff only: subs and
          customers never see it.
        </p>
        <ThresholdRow label="Complaints in the last 30 days" unit="at" yellow={t.complaintsYellow} red={t.complaintsRed} onYellow={set("complaintsYellow")} onRed={set("complaintsRed")} disabled={!canEdit} />
        <ThresholdRow label="Days with no manager visit" unit="after" yellow={t.visitDaysYellow} red={t.visitDaysRed} onYellow={set("visitDaysYellow")} onRed={set("visitDaysRed")} disabled={!canEdit} />
        <ThresholdRow label="Sub score" unit="below" yellow={t.scoreYellowBelow} red={t.scoreRedBelow} onYellow={set("scoreYellowBelow")} onRed={set("scoreRedBelow")} disabled={!canEdit} />
        <ThresholdRow label="👎 from the customer check-in, last 60 days" unit="at" yellow={t.thumbsDownYellow} red={t.thumbsDownRed} onYellow={set("thumbsDownYellow")} onRed={set("thumbsDownRed")} disabled={!canEdit} />
        <p className="ui-muted">
          Start: complaints {d.complaintsYellow} / {d.complaintsRed}, no visit after {d.visitDaysYellow} / {d.visitDaysRed} days, sub score below {d.scoreYellowBelow} / {d.scoreRedBelow}, 👎{" "}
          {d.thumbsDownYellow} / {d.thumbsDownRed}.
        </p>
        <div className="ui-actions-row">
          <BigButton disabled={!canEdit} onClick={() => void save("atRisk", t)}>
            Save
          </BigButton>
          <BigButton kind="second" disabled={!canEdit} onClick={() => setT(d)}>
            Back to the start numbers
          </BigButton>
        </div>
      </div>
    </Card>
  );
}

// No switch any more: check-ins go out only when someone presses Send
// (account page, or the Check-ins page). Only the test is here.
function CheckinSection() {
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true);
    try {
      const response = await fetch("/api/customer-checkin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test" }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      showToast(data.success ? `Test sent to ${CHECKIN_TEST_EMAIL} ✓` : data.error || "The test was not sent.", data.success ? undefined : "bad");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="😀 Customer check-in">
      <div className="ui-stack">
        <p className="ui-card-text">
          Check-ins are never sent by themselves. Send one from an account&apos;s page, or many from the{" "}
          <Link className="ui-link" href="/check-ins">
            Check-ins
          </Link>{" "}
          page. The customer taps 😀 Great, 😐 OK or 😟 Needs attention, with no login. Needs attention (and OK with a comment) puts a paper in the manager&apos;s square.
        </p>
        <BigButton kind="second" busy={busy} busyLabel="Sending…" onClick={() => void test()}>
          Send me a test ({CHECKIN_TEST_EMAIL})
        </BigButton>
      </div>
    </Card>
  );
}

function CrewShiftsSection({ settings, canEdit, save }: SectionProps) {
  const [hours, setHours] = useState(settings.crewShifts.missedHours);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- follow the saved value once it loads
  useEffect(() => setHours(settings.crewShifts.missedHours), [settings.crewShifts.missedHours]);
  return (
    <Card title="📋 CW Now: missed checklist">
      <div className="ui-stack">
        <p className="ui-card-text">No checklist this many hours after the shift ends? The account manager gets a pin the next morning.</p>
        <label className="ui-field">
          <span className="ui-label">Hours after the shift ends</span>
          <input className="ui-input" type="number" min={0} max={12} step={0.5} value={hours} disabled={!canEdit} onChange={(event) => setHours(Number(event.target.value))} />
        </label>
        <div className="ui-actions-row">
          <BigButton disabled={!canEdit || !Number.isFinite(hours) || hours < 0 || hours > 12} onClick={() => void save("crewShifts", { missedHours: hours })}>Save</BigButton>
        </div>
      </div>
    </Card>
  );
}

function ComplaintClockSection({ settings, canEdit, save }: SectionProps) {
  const [t, setT] = useState<ComplaintClockSetting>(settings.complaintClock);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- follow the saved values once they load
  useEffect(() => setT(settings.complaintClock), [settings.complaintClock]);
  const set = (field: keyof ComplaintClockSetting) => (n: number) => setT((current) => ({ ...current, [field]: Number.isFinite(n) ? n : 0 }));
  const d = DEFAULT_FEATURE_SETTINGS.complaintClock;
  return (
    <Card title="⏱️ Complaint response clock">
      <div className="ui-stack">
        <p className="ui-card-text">
          How long an open complaint has waited for its first answer (a manager or the sub changes its status, adds a note, or taps &quot;Got it&quot;). Business hours
          only: Monday to Friday, 8 am to 5 pm. When it turns red, the assigned manager gets one text and one push.
        </p>
        <ThresholdRow label="Business hours with no answer" unit="after" yellow={t.yellowHours} red={t.redHours} onYellow={set("yellowHours")} onRed={set("redHours")} disabled={!canEdit} />
        <p className="ui-muted">
          Start: yellow after {d.yellowHours} h, red after {d.redHours} h.
        </p>
        <div className="ui-actions-row">
          <BigButton disabled={!canEdit} onClick={() => void save("complaintClock", t)}>
            Save
          </BigButton>
          <BigButton kind="second" disabled={!canEdit} onClick={() => setT(d)}>
            Back to the start numbers
          </BigButton>
        </div>
      </div>
    </Card>
  );
}

function CustomerComplaintLoopSection({ settings, canEdit, save }: SectionProps) {
  return (
    <Card title="📣 Customer complaint updates">
      <div className="ui-stack">
        <p className="ui-card-text">
          For problems a customer sends from the portal: a &quot;We got it, we&apos;re on it&quot; email with the complaint number right away, and an &quot;It&apos;s
          fixed&quot; email (with the after photo) when the office closes it some other way. English and Spanish. &quot;Close &amp; send to customer&quot; on
          a complaint always sends its email, even with this off: that button is the approval. The portal always shows every complaint on the account,
          sent from the portal or typed in by the office (Received → Team on it → Fixed, then how it was fixed), unless its &quot;Customer sees this&quot; switch is off. Customers never see validity, priority, staff
          notes, sub names or scores.
        </p>
        <Switch
          label="Send complaint updates to customers"
          text="Customers see this."
          on={settings.customerComplaintLoop.on}
          canEdit={canEdit}
          onChange={(on) => void save("customerComplaintLoop", { on })}
        />
      </div>
    </Card>
  );
}

// The Email Blast's daily limit (lib/pg/email-blast.ts). Resend's free plan
// sends 100 a day for the whole CRM; 90 leaves room for the rest.
function EmailBlastSection({ settings, canEdit, save }: SectionProps) {
  const [limit, setLimit] = useState(settings.emailBlast.dailyLimit);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- follow the saved value once it loads
  useEffect(() => setLimit(settings.emailBlast.dailyLimit), [settings.emailBlast.dailyLimit]);
  const on = settings.emailBlast.limitOn;
  return (
    <Card title="📣 Email Blast">
      <div className="ui-stack">
        <p className="ui-card-text">
          Blasts are sent from the{" "}
          <Link className="ui-link" href="/email-blast">
            Email Blast
          </Link>{" "}
          page. Our email service (Resend, free plan) sends at most 100 emails a day for the whole CRM. This limit is ONE total for blasts and check-ins
          together. Emails over it wait and go out by themselves over the next days.
        </p>
        <Switch
          label="Daily limit"
          text="Turn off only after upgrading Resend to a paid plan."
          on={on}
          canEdit={canEdit}
          onChange={(next) => void save("emailBlast", { limitOn: next, dailyLimit: limit })}
        />
        {on ? (
          <label className="ui-stack" style={{ gap: 4 }}>
            <span className="ui-strong">Emails a day</span>
            <input
              type="number"
              min={1}
              max={10000}
              inputMode="numeric"
              className="ui-input"
              disabled={!canEdit}
              value={limit}
              onChange={(e) => setLimit(Math.max(0, Math.round(Number(e.target.value) || 0)))}
              style={{ maxWidth: 160, fontSize: 20 }}
            />
          </label>
        ) : null}
        <p className="ui-muted">Start: on, {DEFAULT_FEATURE_SETTINGS.emailBlast.dailyLimit} a day.</p>
        {on ? (
          <div className="ui-actions-row">
            <BigButton disabled={!canEdit || limit < 1} onClick={() => void save("emailBlast", { limitOn: true, dailyLimit: limit })}>
              Save
            </BigButton>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export const SECTIONS: ((props: SectionProps) => ReactNode)[] = [
  InsuranceSection,
  AtRiskSection,
  CrewShiftsSection,
  ComplaintClockSection,
  CustomerComplaintLoopSection,
  CheckinSection,
  EmailBlastSection,
];
