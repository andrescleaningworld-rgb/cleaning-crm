// Settings -> Reminders & check-ins: the switches and numbers the reminder
// features read (feature_settings, migration 056; lib/pg/feature-settings.ts).
// Plain TS, safe in the browser. A setting nobody saved is its default here.

import { DEFAULT_SURVEY_SHOTS } from "@/lib/setupWizard";

/** Sub portal insurance upload, the banner and the reminder emails to subs (sub-facing; on from the start since Oct 24, 2026). */
export type SubInsurancePortalSetting = { on: boolean };

/** "At risk" accounts (lib/accountRisk.ts). Yellow at the first number, red at the second. */
export type AtRiskSetting = {
  /** Complaints in the last 30 days. */
  complaintsYellow: number;
  complaintsRed: number;
  /** Days since the last manager visit (or since the start, with no visit yet). */
  visitDaysYellow: number;
  visitDaysRed: number;
  /** The sub's score: yellow below the first, red below the second. */
  scoreYellowBelow: number;
  scoreRedBelow: number;
  /** 👎 answers to the monthly check-in in the last 60 days. */
  thumbsDownYellow: number;
  thumbsDownRed: number;
};

/** The customer monthly check-in (customer-facing: off until turned on). */
export type CheckinSetting = { on: boolean };

/**
 * Not on the Settings page: the day each reminder started, so what was
 * already due that day gets no paper (no flood on day one). "" = not started.
 */
export type BaselinesSetting = { priceReviewStartedOn: string };

/** The setup wizard's "Take pictures" shot list, in order. "Anything else" is always added at the end. */
export type SurveyShotsSetting = { labels: string[] };

/** Settings -> Visit Types: what the visit forms offer (active), and the ones turned off (inactive). */
export type VisitTypesSetting = { active: string[]; inactive: string[] };

/** The visit types the forms offered before they could be changed in Settings (Nov 9, 2026). */
export const DEFAULT_VISIT_TYPES = [
  "Routine Visit",
  "Complaint Follow-Up",
  "Follow-up",
  "Quality Check",
  "Onboarding New Account",
  "Customer Request",
  "Subcontractor Review",
  "Other",
];

/** The complaint response clock (lib/responseClock.ts): yellow, then red, after this many business hours with no answer. */
export type ComplaintClockSetting = { yellowHours: number; redHours: number };

/** Customer-facing (off until turned on): "We got it" / "It's fixed" emails and Received → Working on it → Fixed in the portal. */
export type CustomerComplaintLoopSetting = { on: boolean };

/** CW Now: how long after a shift ends a checklist may still come in before the "no checklist" pin. */
export type CrewShiftsSetting = { missedHours: number };

/**
 * One daily total for Email Blast and check-in emails together
 * (lib/pg/email-daily-limit.ts); the rest wait for the next days.
 * limitOn false = no limit for blasts (a paid Resend plan); check-ins then
 * keep their own 90 a day.
 */
export type EmailBlastSetting = { limitOn: boolean; dailyLimit: number };

/**
 * Muse's speaking voice (browser speech, app/components/muse-voice.ts). Owner
 * only. A voice name ("" = the best female voice on that device); names are
 * kept to their first 40 letters and matched by their start. speed: percent.
 */
export type MuseVoiceSetting = { enVoice: string; esVoice: string; speed: number };

/** Who has "Read replies aloud" on (manager_accounts ids). Each person sets only their own. */
export type MuseReadAloudSetting = { on: string[] };

/**
 * Which AI the CRM's assistant buttons use (Settings -> Assistants, owner only).
 * "claude" (the default since Dec 10 2026): Ask Claude, /claude. "muse": the
 * old Muse chat and Drive mode, kept for rollback.
 */
export type AssistantEngineSetting = { engine: string };

export type FeatureSettings = {
  subInsurancePortal: SubInsurancePortalSetting;
  atRisk: AtRiskSetting;
  checkin: CheckinSetting;
  baselines: BaselinesSetting;
  surveyShots: SurveyShotsSetting;
  visitTypes: VisitTypesSetting;
  complaintClock: ComplaintClockSetting;
  customerComplaintLoop: CustomerComplaintLoopSetting;
  crewShifts: CrewShiftsSetting;
  emailBlast: EmailBlastSetting;
  museVoice: MuseVoiceSetting;
  museReadAloud: MuseReadAloudSetting;
  assistantEngine: AssistantEngineSetting;
};

export type FeatureSettingKey = keyof FeatureSettings;

export const DEFAULT_FEATURE_SETTINGS: FeatureSettings = {
  subInsurancePortal: { on: true },
  atRisk: {
    complaintsYellow: 1,
    complaintsRed: 2,
    // Manager visits are logged rarely (Oct 2026: 126 active accounts had none), so a long gap only: 180 / 365.
    visitDaysYellow: 180,
    visitDaysRed: 365,
    // 8 is where a sub stops being "Good" (the "Below target score" pill); under 6 is the sub score alert.
    scoreYellowBelow: 8,
    scoreRedBelow: 6,
    thumbsDownYellow: 1,
    thumbsDownRed: 2,
  },
  checkin: { on: false },
  baselines: { priceReviewStartedOn: "" },
  surveyShots: { labels: [...DEFAULT_SURVEY_SHOTS] },
  visitTypes: { active: [...DEFAULT_VISIT_TYPES], inactive: [] },
  // Business hours (Mon–Fri 8–5 New York) with no first answer.
  complaintClock: { yellowHours: 2, redHours: 4 },
  // Customers see this: off until the owner turns it on in Settings.
  customerComplaintLoop: { on: false },
  crewShifts: { missedHours: 2 },
  // Resend free plan: 100 a day for every email the CRM sends; 90 leaves room for the rest.
  emailBlast: { limitOn: true, dailyLimit: 90 },
  museVoice: { enVoice: "", esVoice: "", speed: 100 },
  // Off by default for everyone.
  museReadAloud: { on: [] },
  assistantEngine: { engine: "claude" },
};

export const FEATURE_SETTING_KEYS = Object.keys(DEFAULT_FEATURE_SETTINGS) as FeatureSettingKey[];

export const isFeatureSettingKey = (value: unknown): value is FeatureSettingKey => typeof value === "string" && value in DEFAULT_FEATURE_SETTINGS;

/** The ones the Settings page may change (the baselines are set by the reminders themselves). */
export const isEditableSettingKey = (value: unknown): value is Exclude<FeatureSettingKey, "baselines"> => isFeatureSettingKey(value) && value !== "baselines";

/** A saved value laid over the default: only known fields, of the right kind, are kept. */
export function readFeatureSetting<K extends FeatureSettingKey>(key: K, saved: unknown): FeatureSettings[K] {
  const base = DEFAULT_FEATURE_SETTINGS[key] as Record<string, unknown>;
  const source = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...base };
  for (const [field, fallback] of Object.entries(base)) {
    const value = source[field];
    if (typeof fallback === "boolean" && typeof value === "boolean") out[field] = value;
    if (typeof fallback === "number" && typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000) out[field] = value;
    if (typeof fallback === "string" && typeof value === "string") out[field] = value.slice(0, 40);
    // A list of short words (the shot list): trimmed, no blanks or repeats, at most 30.
    if (Array.isArray(fallback) && Array.isArray(value)) {
      const seen = new Set<string>();
      const list = value
        .map((entry) => String(entry ?? "").trim().slice(0, 40))
        .filter((entry) => entry && !seen.has(entry.toLowerCase()) && seen.add(entry.toLowerCase()))
        .slice(0, 30);
      out[field] = list;
    }
  }
  return out as FeatureSettings[K];
}
