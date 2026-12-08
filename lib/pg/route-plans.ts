// Saved week route plans ("Plan my week", app/routes; migration 107,
// route_plans). Server only. A plan keeps account IDs per day; names,
// addresses and last visits are read fresh when it opens (./route-plan.ts
// planStops). Plans never create visits or change an account. Archived plans
// are hidden, never deleted.
//
// Google Calendar (only when the plan's switch is on): one all-day event per
// day with stops, on the To-Do calendar (lib/googleCalendar.ts
// saveRouteDayEvent). A calendar failure never stops a save; it is counted.

import { getSql } from "@/lib/db";
import { deleteCalendarEventForToDo, saveRouteDayEvent } from "@/lib/googleCalendar";
import { planStops, type PlanStop } from "@/lib/pg/route-plan";
import { googleMapsLinks, type RouteStart, type RouteStop } from "@/lib/routePlan";

export type PlanDay = { date: string; accountIds: string[]; calendarEventId: string };

export type RoutePlan = {
  id: number;
  weekStart: string;
  manager: string;
  start: RouteStart;
  notVisitedDays: number;
  stopsPerDay: number;
  days: PlanDay[];
  onCalendar: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  /** updated_at exactly as saved (to the microsecond): sent back on Save to catch someone else saving first. */
  version: string;
};

export type RoutePlanSummary = Pick<RoutePlan, "id" | "weekStart" | "manager" | "onCalendar" | "updatedBy" | "updatedAt"> & { dayCount: number; stopCount: number; /** The first day (a one-day "Plan my route" shows it instead of the week). */ firstDay: string };

type Row = {
  id: string;
  week_start: string;
  manager: string;
  start_label: string;
  start_address: string;
  start_lat: number;
  start_lng: number;
  not_visited_days: number;
  stops_per_day: number;
  days: unknown;
  on_calendar: boolean;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  version: string;
};

let readyCache = false;

/** True once migration 107 has run here. */
export async function routePlansReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const rows = (await getSql()`SELECT to_regclass('public.route_plans') IS NOT NULL AS ok`) as { ok: boolean }[];
    readyCache = rows[0]?.ok === true;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** Days as saved or as sent: real dates, no repeats, in date order, 7 at most; IDs as text, no repeats across days. */
export function cleanDays(value: unknown): PlanDay[] {
  if (!Array.isArray(value)) return [];
  const seenDates = new Set<string>();
  const seenIds = new Set<string>();
  const days: PlanDay[] = [];
  for (const raw of value) {
    const day = raw as { date?: unknown; accountIds?: unknown; calendarEventId?: unknown };
    if (!isDay(day?.date) || seenDates.has(day.date)) continue;
    seenDates.add(day.date);
    const accountIds = (Array.isArray(day.accountIds) ? day.accountIds : [])
      .map((id) => String(id ?? "").trim().slice(0, 120))
      .filter((id) => id && !seenIds.has(id) && seenIds.add(id))
      .slice(0, 25);
    days.push({ date: day.date, accountIds, calendarEventId: typeof day.calendarEventId === "string" ? day.calendarEventId.slice(0, 200) : "" });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 7);
}

const text = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? ""));

function toPlan(row: Row): RoutePlan {
  return {
    id: Number(row.id),
    weekStart: text(row.week_start).slice(0, 10),
    manager: row.manager,
    start: { label: row.start_label, address: row.start_address, lat: Number(row.start_lat), lng: Number(row.start_lng) },
    notVisitedDays: Number(row.not_visited_days),
    stopsPerDay: Number(row.stops_per_day),
    days: cleanDays(row.days),
    onCalendar: row.on_calendar,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
    version: row.version,
  };
}

const COLUMNS = `id, week_start::text AS week_start, manager, start_label, start_address, start_lat, start_lng, not_visited_days, stops_per_day,
  days, on_calendar, created_by, updated_by, created_at, updated_at, updated_at::text AS version`;

/** Plans not archived, newest week first. */
export async function listRoutePlans(): Promise<RoutePlanSummary[]> {
  const rows = (await getSql().query(`SELECT ${COLUMNS} FROM route_plans WHERE archived_at IS NULL ORDER BY week_start DESC, id DESC LIMIT 100`)) as Row[];
  return rows.map(toPlan).map((plan) => ({
    id: plan.id,
    weekStart: plan.weekStart,
    manager: plan.manager,
    onCalendar: plan.onCalendar,
    updatedBy: plan.updatedBy,
    updatedAt: plan.updatedAt,
    dayCount: plan.days.length,
    stopCount: plan.days.reduce((sum, day) => sum + day.accountIds.length, 0),
    firstDay: plan.days[0]?.date ?? "",
  }));
}

/** One plan (not archived), or null. */
export async function getRoutePlan(id: number): Promise<RoutePlan | null> {
  const rows = (await getSql().query(`SELECT ${COLUMNS} FROM route_plans WHERE id = $1 AND archived_at IS NULL`, [id])) as Row[];
  return rows[0] ? toPlan(rows[0]) : null;
}

/** Accounts already in another saved plan for this week (left out when planning). */
export async function accountsPlannedForWeek(weekStart: string, exceptId: number | null): Promise<Set<string>> {
  const rows = (await getSql().query(
    `SELECT days FROM route_plans WHERE archived_at IS NULL AND week_start = $1::date AND ($2::bigint IS NULL OR id <> $2)`,
    [weekStart, exceptId]
  )) as { days: unknown }[];
  return new Set(rows.flatMap((row) => cleanDays(row.days).flatMap((day) => day.accountIds)));
}

/** Stops of a plan, fresh from the accounts. */
export async function stopsOfPlan(plan: Pick<RoutePlan, "days">): Promise<Record<string, PlanStop>> {
  return planStops(plan.days.flatMap((day) => day.accountIds));
}

/** Puts the plan's days on the calendar (or takes them off), and returns the days with their event IDs. */
async function syncCalendar(plan: RoutePlan, previous: PlanDay[]): Promise<{ days: PlanDay[]; failed: number }> {
  let failed = 0;
  const stops = plan.onCalendar ? await stopsOfPlan(plan) : {};
  const days: PlanDay[] = [];
  for (const day of plan.days) {
    if (plan.onCalendar && day.accountIds.length) {
      const list = day.accountIds.map((id) => stops[id]).filter((stop): stop is PlanStop => Boolean(stop));
      const drivable = list.filter((stop): stop is PlanStop & RouteStop => stop.lat !== null && stop.lng !== null);
      const links = googleMapsLinks(plan.start, drivable);
      const description = [
        `Start: ${plan.start.label}${plan.start.address ? ` (${plan.start.address})` : ""}`,
        "",
        ...list.map((stop, index) => `${index + 1}. ${stop.name}${stop.address ? ` — ${stop.address}` : ""}${stop.problem ? ` (${stop.problem})` : ""}`),
        "",
        ...links.map((link, index) => `Google Maps${links.length > 1 ? ` part ${index + 1}` : ""}: ${link}`),
        "",
        "Planned in the CRM (Routes). Visits are logged by Bouncie.",
      ].join("\n");
      const result = await saveRouteDayEvent({
        eventId: day.calendarEventId,
        date: day.date,
        title: `Route: ${list.length} stop${list.length === 1 ? "" : "s"}${plan.manager ? ` (${plan.manager})` : ""}`,
        description,
        location: list[0]?.address ?? "",
        manager: plan.manager,
      });
      if (result.failed) failed++;
      days.push({ ...day, calendarEventId: result.eventId ?? "" });
    } else {
      if (day.calendarEventId && (await deleteCalendarEventForToDo(day.calendarEventId)).failed) {
        failed++;
        days.push(day);
      } else days.push({ ...day, calendarEventId: "" });
    }
  }
  // Days taken out of the plan: their events go too.
  const kept = new Set(plan.days.map((day) => day.date));
  for (const old of previous) {
    if (!kept.has(old.date) && old.calendarEventId && (await deleteCalendarEventForToDo(old.calendarEventId)).failed) failed++;
  }
  return { days, failed };
}

/** Saves the event IDs without counting as an edit (updated_at stays). */
async function storeEventIds(id: number, days: PlanDay[]): Promise<void> {
  await getSql().query(`UPDATE route_plans SET days = $2::jsonb WHERE id = $1`, [id, JSON.stringify(days)]);
}

export type NewRoutePlan = Pick<RoutePlan, "weekStart" | "manager" | "start" | "notVisitedDays" | "stopsPerDay" | "onCalendar"> & { days: PlanDay[] };

export async function createRoutePlan(input: NewRoutePlan, by: string): Promise<{ plan: RoutePlan; calendarFailed: number }> {
  const days = cleanDays(input.days).map((day) => ({ ...day, calendarEventId: "" }));
  const rows = (await getSql().query(
    `INSERT INTO route_plans (week_start, manager, start_label, start_address, start_lat, start_lng, not_visited_days, stops_per_day, days, on_calendar, created_by, updated_by)
     VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $11)
     RETURNING ${COLUMNS}`,
    [input.weekStart, input.manager, input.start.label, input.start.address, input.start.lat, input.start.lng, input.notVisitedDays, input.stopsPerDay, JSON.stringify(days), input.onCalendar, by]
  )) as Row[];
  const plan = toPlan(rows[0]);
  if (!plan.onCalendar) return { plan, calendarFailed: 0 };
  const synced = await syncCalendar(plan, []);
  await storeEventIds(plan.id, synced.days);
  return { plan: { ...plan, days: synced.days }, calendarFailed: synced.failed };
}

export type SaveResult =
  | { kind: "saved"; plan: RoutePlan; calendarFailed: number }
  | { kind: "conflict"; updatedBy: string; updatedAt: string }
  | { kind: "missing" };

/**
 * Saves the days (each day's stops in order) and the calendar switch.
 * `baseVersion` is the plan's updated_at when it was opened: when someone
 * saved after that, nothing is saved and the caller says so. Event IDs are
 * kept from the saved plan by date (the page never sends them).
 */
export async function saveRoutePlan(id: number, input: { days: PlanDay[]; onCalendar: boolean; baseVersion: string }, by: string): Promise<SaveResult> {
  const current = await getRoutePlan(id);
  if (!current) return { kind: "missing" };
  const eventByDate = new Map(current.days.map((day) => [day.date, day.calendarEventId]));
  const days = cleanDays(input.days).map((day) => ({ ...day, calendarEventId: eventByDate.get(day.date) ?? "" }));
  const rows = (await getSql().query(
    `UPDATE route_plans SET days = $2::jsonb, on_calendar = $3, updated_by = $4, updated_at = now()
     WHERE id = $1 AND archived_at IS NULL AND updated_at = $5::timestamptz
     RETURNING ${COLUMNS}`,
    [id, JSON.stringify(days), input.onCalendar, by, input.baseVersion]
  )) as Row[];
  if (!rows[0]) {
    const now = await getRoutePlan(id);
    return now ? { kind: "conflict", updatedBy: now.updatedBy, updatedAt: now.updatedAt } : { kind: "missing" };
  }
  const plan = toPlan(rows[0]);
  const hadEvents = current.days.some((day) => day.calendarEventId);
  if (!plan.onCalendar && !hadEvents) return { kind: "saved", plan, calendarFailed: 0 };
  const synced = await syncCalendar(plan, current.days);
  await storeEventIds(plan.id, synced.days);
  return { kind: "saved", plan: { ...plan, days: synced.days }, calendarFailed: synced.failed };
}

/** Hides the plan (never deletes it) and takes its days off the calendar. */
export async function archiveRoutePlan(id: number, by: string): Promise<{ archived: boolean; calendarFailed: number }> {
  const rows = (await getSql().query(
    `UPDATE route_plans SET archived_at = now(), updated_by = $2, updated_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING days`,
    [id, by]
  )) as { days: unknown }[];
  if (!rows[0]) return { archived: false, calendarFailed: 0 };
  let failed = 0;
  for (const day of cleanDays(rows[0].days)) {
    if (day.calendarEventId && (await deleteCalendarEventForToDo(day.calendarEventId)).failed) failed++;
  }
  return { archived: true, calendarFailed: failed };
}
