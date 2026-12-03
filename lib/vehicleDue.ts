// Green / amber / red for each vehicle maintenance item — one pure function
// shared by the Vehicles pages and the Monday email so they always agree.
// Dates are plain "YYYY-MM-DD" in America/New_York.
//   red   — overdue (by miles or by date)
//   amber — due within 500 mi or 30 days
//   green — later than that
//   gray  — never logged yet, or no schedule set
import { TEAM_HUB_TIMEZONE, getDateStringInTimeZone } from "@/lib/teamHubTimezone";

export const DUE_SOON_MILES = 500;
export const DUE_SOON_DAYS = 30;

export type DueLevel = "red" | "amber" | "green" | "gray";

export type ServiceItemSchedule = {
  name: string;
  intervalMiles: number | null;
  intervalMonths: number | null;
  dueDate: string | null; // date-only items
  lastDoneDate: string | null;
  lastDoneMileage: number | null;
};

export type DueInfo = { level: DueLevel; text: string };

export const DUE_RANK: Record<DueLevel, number> = { red: 3, amber: 2, green: 1, gray: 0 };

export function todayInCompanyTz(now: Date = new Date()): string {
  return getDateStringInTimeZone(now, TEAM_HUB_TIMEZONE);
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export function formatShortDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

const miles = (n: number) => `${n.toLocaleString("en-US")} mi`;
const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);

function levelFor(milesLeft: number | null, daysLeft: number | null): DueLevel {
  if ((milesLeft !== null && milesLeft < 0) || (daysLeft !== null && daysLeft < 0)) return "red";
  if ((milesLeft !== null && milesLeft <= DUE_SOON_MILES) || (daysLeft !== null && daysLeft <= DUE_SOON_DAYS)) return "amber";
  return "green";
}

export function computeDue(item: ServiceItemSchedule, currentMileage: number | null, today: string = todayInCompanyTz()): DueInfo {
  const hasInterval = Boolean(item.intervalMiles || item.intervalMonths);

  // Date-only item (inspection, registration, insurance…).
  if (!hasInterval) {
    if (!item.dueDate) return { level: "gray", text: `${item.name}: no due date set` };
    const left = dayNumber(item.dueDate) - dayNumber(today);
    const level = levelFor(null, left);
    if (left < 0) return { level, text: `${item.name} overdue by ${days(-left)} (was due ${formatShortDate(item.dueDate)})` };
    if (left === 0) return { level, text: `${item.name} due today` };
    return { level, text: `${item.name} due in ${days(left)} (${formatShortDate(item.dueDate)})` };
  }

  // Interval item: by miles and/or months since it was last done.
  let milesLeft: number | null = null;
  if (item.intervalMiles && item.lastDoneMileage !== null && currentMileage !== null) {
    milesLeft = item.lastDoneMileage + item.intervalMiles - currentMileage;
  }
  let daysLeft: number | null = null;
  if (item.intervalMonths && item.lastDoneDate) {
    daysLeft = dayNumber(addMonths(item.lastDoneDate, item.intervalMonths)) - dayNumber(today);
  }
  if (milesLeft === null && daysLeft === null) {
    return { level: "gray", text: `${item.name}: not logged yet` };
  }

  const level = levelFor(milesLeft, daysLeft);
  // Say whichever is closer (as a share of its own "soon" window).
  const milesUrgency = milesLeft === null ? Infinity : milesLeft / DUE_SOON_MILES;
  const daysUrgency = daysLeft === null ? Infinity : daysLeft / DUE_SOON_DAYS;
  if (milesUrgency <= daysUrgency) {
    const left = milesLeft as number;
    return { level, text: left < 0 ? `${item.name} overdue by ${miles(-left)}` : `${item.name} due in ${miles(left)}` };
  }
  const left = daysLeft as number;
  if (left < 0) return { level, text: `${item.name} overdue by ${days(-left)}` };
  if (left === 0) return { level, text: `${item.name} due today` };
  return { level, text: `${item.name} due in ${days(left)}` };
}

export const OIL_CHANGE = "Oil change";

export const DEFAULT_OIL_MILES = 5000;

// The one reminder every vehicle has: oil change every 5,000 mi (by mileage
// only; the interval is editable per vehicle). Every other service is just
// logged, with no reminder (migration 102).
export const DEFAULT_SERVICE_ITEMS: { name: string; intervalMiles: number | null; intervalMonths: number | null }[] = [
  { name: OIL_CHANGE, intervalMiles: DEFAULT_OIL_MILES, intervalMonths: null },
];

// "Log service" quick-pick types.
export const SERVICE_TYPES = [OIL_CHANGE, "Tires", "Alignment", "Balancing", "Brakes", "Repair", "Inspection", "Other"] as const;

export function isOilChangeItem(item: { name: string }): boolean {
  return item.name.trim().toLowerCase() === OIL_CHANGE.toLowerCase();
}

/** A Log service type that is also a reminder name ("oil change" -> "Oil change"); null when it is not one. */
export function serviceTypeFor(name: string): (typeof SERVICE_TYPES)[number] | null {
  const key = name.trim().toLowerCase();
  return SERVICE_TYPES.find((type) => type.toLowerCase() === key) ?? null;
}

export type ReminderStatus = {
  level: DueLevel;
  /** "Next at 139,000 mi — 400 mi left · Due Mar 2027 — 3 weeks left" (the parts that are set). */
  text: string;
  /** Miles left (below 0 = overdue); null when not counted by miles or not known. */
  milesLeft: number | null;
  /** Days left (below 0 = overdue); null when not counted by months or not known. */
  daysLeft: number | null;
};

/** "3 days", "3 weeks", "4 months". */
function spanText(days: number): string {
  if (days < 14) return days === 1 ? "1 day" : `${days} days`;
  if (days < 60) return `${Math.round(days / 7)} weeks`;
  const monthsCount = Math.round(days / 30.4);
  return monthsCount === 1 ? "1 month" : `${monthsCount} months`;
}

/** "Mar 2027". */
function monthYear(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", year: "numeric" });
}

/**
 * One reminder's countdown: every N miles and/or every N months from when it
 * was last done, whichever comes first. green OK, amber within 500 mi or 30
 * days, red overdue, gray when there is nothing to count from yet. Shared by
 * the Vehicles pages, the Pin Board papers and the Monday email.
 */
export function reminderStatus(
  item: { intervalMiles: number | null; intervalMonths: number | null; lastDoneMileage: number | null; lastDoneDate: string | null },
  currentMileage: number | null,
  today: string = todayInCompanyTz()
): ReminderStatus {
  const parts: string[] = [];
  let milesLeft: number | null = null;
  let daysLeft: number | null = null;
  if (item.intervalMiles) {
    if (item.lastDoneMileage === null) parts.push("Mileage: enter when it was last done");
    else {
      const nextAt = item.lastDoneMileage + item.intervalMiles;
      if (currentMileage === null) parts.push(`Next at ${miles(nextAt)} — mileage not known yet`);
      else {
        milesLeft = nextAt - currentMileage;
        parts.push(`Next at ${miles(nextAt)} — ${milesLeft < 0 ? `${miles(-milesLeft)} overdue` : `${miles(milesLeft)} left`}`);
      }
    }
  }
  if (item.intervalMonths) {
    if (!item.lastDoneDate) parts.push("Date: enter when it was last done");
    else {
      const dueOn = addMonths(item.lastDoneDate, item.intervalMonths);
      daysLeft = dayNumber(dueOn) - dayNumber(today);
      parts.push(`Due ${monthYear(dueOn)} — ${daysLeft < 0 ? `${spanText(-daysLeft)} overdue` : daysLeft === 0 ? "due today" : `${spanText(daysLeft)} left`}`);
    }
  }
  if (!item.intervalMiles && !item.intervalMonths) parts.push("No schedule set");
  const level: DueLevel = milesLeft === null && daysLeft === null ? "gray" : levelFor(milesLeft, daysLeft);
  return { level, text: parts.join(" · "), milesLeft, daysLeft };
}
