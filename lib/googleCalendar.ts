import { google } from "googleapis";
import { getManagerCalendarColorId } from "@/lib/data/people";
import { isOutboundDryRun, logDryRun } from "./outbound";

// One-way sync only: this file WRITES to Calendar (create/patch) and never
// reads events back to reconcile state — the Sheet stays the single source
// of truth. Every exported function is best-effort: a Calendar failure logs
// and returns null/void rather than throwing, so a Calendar outage or a
// missing/misconfigured GOOGLE_CALENDAR_ID never blocks saving a to-do.

// Separate scope from lib/googleSheets.ts's spreadsheets scope — the shared
// service account (cw-customer-portal@...) was granted "Make changes to
// events" on the target calendar specifically, so this only requests the
// events scope rather than full calendar management.
function getCalendarAuthClient() {
  return new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
    },
    scopes: ["https://www.googleapis.com/auth/calendar.events"],
  });
}

function getCalendarClient() {
  return google.calendar({ version: "v3", auth: getCalendarAuthClient() });
}

// All-day events need an exclusive end date (the day AFTER start), even for
// a single-day event — Calendar API convention, not this app's choice.
function nextDay(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

// minutes:0 = "same day" and minutes:1440 = "1 day before", both at the
// calendar's own all-day-event notification time (defaults to 9:00 AM,
// changeable only in that calendar's own Settings — not per-event via the
// API). Applied to every synced to-do's event so reminders fire without
// per-event setup.
const DEFAULT_EVENT_REMINDERS = {
  useDefault: false,
  overrides: [
    { method: "popup", minutes: 0 },
    { method: "popup", minutes: 1440 },
  ],
};

// A to-do with a time (migration 077, e.g. a site survey at 10:30) is a
// timed event instead: the popups go 1 hour and 1 day before it starts.
const TIMED_EVENT_REMINDERS = {
  useDefault: false,
  overrides: [
    { method: "popup", minutes: 60 },
    { method: "popup", minutes: 1440 },
  ],
};

const NO_REMINDERS = { useDefault: false, overrides: [] };

const OFFICE_TIME_ZONE = "America/New_York";
/** How long a timed to-do's event lasts on the calendar. */
const TIMED_EVENT_MINUTES = 60;

/** "HH:MM" (24 hours) or "" — the same rule as lib/pg/todo-extras.ts. */
function cleanTime(value: string | undefined): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return "";
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

/** Start and end: all-day on the due date, or from the time for an hour (office time). */
function eventTiming(dueDate: string, dueTime?: string) {
  const time = cleanTime(dueTime);
  if (!time) return { start: { date: dueDate, dateTime: null, timeZone: null }, end: { date: nextDay(dueDate), dateTime: null, timeZone: null } };
  const [h, m] = time.split(":").map(Number);
  const endMinutes = h * 60 + m + TIMED_EVENT_MINUTES;
  // An event that would run past midnight just ends at 23:59.
  const end = endMinutes >= 24 * 60 ? "23:59" : `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`;
  return {
    start: { date: null, dateTime: `${dueDate}T${time}:00`, timeZone: OFFICE_TIME_ZONE },
    end: { date: null, dateTime: `${dueDate}T${end}:00`, timeZone: OFFICE_TIME_ZONE },
  };
}

/** Done and Cancelled to-dos: no reminders left to fire. */
const isFinished = (status: string) => ["done", "cancelled", "canceled"].includes(status.trim().toLowerCase());

// Deterministically recomputed from the to-do's own fields every time
// (create AND update) rather than read back from Calendar and patched
// incrementally — keeps this genuinely one-way and means un-completing a
// to-do correctly drops the "✅ Done —" prefix on the next status change
// instead of needing special-case removal logic.
export function buildEventTitle(accountName: string, why: string, status: string): string {
  const base = accountName ? `${accountName} — ${why}` : why;
  return status === "Done" ? `✅ Done — ${base}` : base;
}

export type ToDoCalendarInput = {
  taskType: string;
  dueDate: string;
  accountName: string;
  why: string;
  notes: string;
  assignedTo: string;
  status: string;
  // User-controlled per-to-do opt-out — replaces the old task-type-based
  // eligibility set. Every task type is calendar-eligible now; this is the
  // only gate.
  syncToCalendar: boolean;
  /** "HH:MM" (migration 077): a timed event instead of all-day. Missing / "" = all day. */
  dueTime?: string;
  /** The account's address (lib/pg/todo-extras.ts todoLocation). Missing / "" = no location. */
  location?: string;
};

// `failed` distinguishes an actual Calendar failure (misconfigured env var,
// API error) from this to-do simply not being calendar-eligible — a to-do
// with "Sync to Calendar" unchecked, or one with no due date, returns
// `failed: false` since there was never anything to sync.
export type CalendarSyncResult = {
  eventId: string | null;
  failed: boolean;
};

// Creates (or skips) the calendar event for a newly-created to-do. Returns
// the new event's id to be stored on the to-do's row, or null if this
// to-do isn't calendar-eligible ("Sync to Calendar" unchecked, no due date)
// or the Calendar call itself failed.
export async function createCalendarEventForToDo(input: ToDoCalendarInput): Promise<CalendarSyncResult> {
  if (!input.syncToCalendar) return { eventId: null, failed: false };
  // An all-day event needs a date to land on — a to-do saved without a due
  // date simply doesn't get a calendar event (dueDate isn't a required
  // field on the to-do form).
  if (!input.dueDate) return { eventId: null, failed: false };

  if (isOutboundDryRun()) {
    logDryRun("calendar event (create)", `${buildEventTitle(input.accountName, input.why, input.status)} on ${input.dueDate}`);
    return { eventId: `dry-run-${Date.now()}`, failed: false };
  }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) {
    console.error("[googleCalendar] GOOGLE_CALENDAR_ID is not configured — skipping event creation.");
    return { eventId: null, failed: true };
  }

  try {
    const colorId = await getManagerCalendarColorId(input.assignedTo);
    const calendar = getCalendarClient();

    const response = await calendar.events.insert({
      calendarId,
      requestBody: {
        summary: buildEventTitle(input.accountName, input.why, input.status),
        description: input.notes || input.why || undefined,
        location: input.location || undefined,
        ...eventTiming(input.dueDate, input.dueTime),
        colorId: colorId || undefined,
        reminders: isFinished(input.status) ? NO_REMINDERS : cleanTime(input.dueTime) ? TIMED_EVENT_REMINDERS : DEFAULT_EVENT_REMINDERS,
      },
    });

    return { eventId: response.data.id ?? null, failed: false };
  } catch (error) {
    console.error("[googleCalendar] createCalendarEventForToDo failed:", error);
    return { eventId: null, failed: true };
  }
}

export type ToDoCalendarUpdateInput = {
  eventId: string;
  accountName: string;
  why: string;
  status: string;
  // Both optional: a plain status-change (Done/In Progress) doesn't know or
  // need to touch the event's date/color, so callers that only have
  // accountName/why/status can omit them and this leaves start/end/colorId
  // alone. An actual to-do edit (see app/api/to-do/route.ts's updateToDo
  // action) passes both so a changed due date or reassignment is reflected.
  dueDate?: string;
  assignedTo?: string;
  /** With dueDate: "HH:MM" makes it a timed event, "" all-day (migration 077). */
  dueTime?: string;
  /** The account's address; "" clears it. Missing = left as it is. */
  location?: string;
  /** Back to open (a new-account step's Undo): the reminders come back. */
  restoreReminders?: boolean;
};

// Recomputes and pushes the event's title (and, when provided, date/color)
// from the to-do's current fields (see buildEventTitle) — never fetches the
// event first. Clears reminders when marking Done or Cancelled so a stale
// notification doesn't fire for an already-finished task.
export async function updateCalendarEventForToDo(
  input: ToDoCalendarUpdateInput
): Promise<{ failed: boolean }> {
  const { eventId, accountName, why, status, dueDate, assignedTo, dueTime, location, restoreReminders } = input;

  // No stored event id means there was never a synced event to update (e.g.
  // the original create wasn't calendar-eligible) — nothing to report as
  // failed here.
  if (!eventId) return { failed: false };

  if (isOutboundDryRun()) {
    logDryRun("calendar event (update)", `${eventId}: ${buildEventTitle(accountName, why, status)}`);
    return { failed: false };
  }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) {
    console.error("[googleCalendar] GOOGLE_CALENDAR_ID is not configured — skipping event update.");
    return { failed: true };
  }

  try {
    const colorId = assignedTo !== undefined ? await getManagerCalendarColorId(assignedTo) : undefined;
    const calendar = getCalendarClient();
    await calendar.events.patch({
      calendarId,
      eventId,
      requestBody: {
        summary: buildEventTitle(accountName, why, status),
        // Without a time this is the same all-day start / end as before (the date-time parts cleared).
        ...(dueDate ? eventTiming(dueDate, dueTime) : {}),
        ...(location !== undefined ? { location } : {}),
        ...(colorId ? { colorId } : {}),
        // Done or Cancelled: no reminders. Reopened by a new-account step's Undo: they come back.
        ...(isFinished(status)
          ? { reminders: NO_REMINDERS }
          : restoreReminders
            ? { reminders: cleanTime(dueTime) ? TIMED_EVENT_REMINDERS : DEFAULT_EVENT_REMINDERS }
            : {}),
      },
    });
    return { failed: false };
  } catch (error) {
    console.error("[googleCalendar] updateCalendarEventForToDo failed:", error);
    return { failed: true };
  }
}

// Cancels a to-do's synced event outright — used when an edit makes a
// previously-eligible to-do no longer calendar-eligible ("Sync to Calendar"
// unchecked, or the due date was cleared). A 404/410 from Calendar
// means the event is already gone (e.g. deleted by hand) — treated as
// success rather than a failure, since the end state we want is achieved.
export async function deleteCalendarEventForToDo(eventId: string): Promise<{ failed: boolean }> {
  if (!eventId) return { failed: false };

  if (isOutboundDryRun()) {
    logDryRun("calendar event (delete)", eventId);
    return { failed: false };
  }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) {
    console.error("[googleCalendar] GOOGLE_CALENDAR_ID is not configured — skipping event deletion.");
    return { failed: true };
  }

  try {
    const calendar = getCalendarClient();
    await calendar.events.delete({ calendarId, eventId });
    return { failed: false };
  } catch (error) {
    const status = (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status;
    if (status === 404 || status === 410) return { failed: false };
    console.error("[googleCalendar] deleteCalendarEventForToDo failed:", error);
    return { failed: true };
  }
}

// "Plan my week" (app/routes, lib/pg/route-plans.ts): one all-day event per
// planned day on the same calendar as the to-dos, in the manager's colour,
// with the stops listed. Only when the plan's "Put on Google Calendar" switch
// is on. Creates the event, or updates it when the day already has one (and
// creates it again when it was deleted by hand). Removing a day or archiving
// the plan uses deleteCalendarEventForToDo above (any event ID works there).
// Best-effort like the rest of this file: never throws.
export type RouteDayEventInput = {
  /** "" = no event yet. */
  eventId: string;
  date: string;
  title: string;
  description: string;
  location: string;
  manager: string;
};

export async function saveRouteDayEvent(input: RouteDayEventInput): Promise<CalendarSyncResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { eventId: input.eventId || null, failed: true };

  if (isOutboundDryRun()) {
    logDryRun(`calendar event (route day ${input.eventId ? "update" : "create"})`, `${input.title} on ${input.date}`);
    return { eventId: input.eventId || `dry-run-${Date.now()}`, failed: false };
  }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) {
    console.error("[googleCalendar] GOOGLE_CALENDAR_ID is not configured — skipping the route day event.");
    return { eventId: input.eventId || null, failed: true };
  }

  try {
    const colorId = input.manager ? await getManagerCalendarColorId(input.manager) : "";
    const calendar = getCalendarClient();
    const requestBody = {
      summary: input.title,
      description: input.description || undefined,
      location: input.location || undefined,
      start: { date: input.date, dateTime: null, timeZone: null },
      end: { date: nextDay(input.date), dateTime: null, timeZone: null },
      colorId: colorId || undefined,
      reminders: DEFAULT_EVENT_REMINDERS,
      // An event deleted by hand can still answer a patch (as "cancelled"): this brings it back.
      status: "confirmed",
    };
    if (input.eventId) {
      try {
        await calendar.events.patch({ calendarId, eventId: input.eventId, requestBody });
        return { eventId: input.eventId, failed: false };
      } catch (error) {
        const status = (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status;
        if (status !== 404 && status !== 410) throw error;
        // Deleted by hand: make it again below.
      }
    }
    const response = await calendar.events.insert({ calendarId, requestBody });
    return { eventId: response.data.id ?? null, failed: false };
  } catch (error) {
    console.error("[googleCalendar] saveRouteDayEvent failed:", error instanceof Error ? error.message : error);
    return { eventId: input.eventId || null, failed: true };
  }
}
