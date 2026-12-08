// "Plan my route" (today) and "Plan my week": which due accounts to visit and
// in what order, and the Google Maps links. Pure math, no database, no Muse:
// the server (app/api/route-plans) uses it to pick the stops, and the planner
// (app/routes/week-editor.tsx) uses it again to re-order after a stop is
// moved, removed or added.
//
// Distances are straight lines (Haversine, app/lib/distance.ts), not road
// miles: good for stops near each other, blind to rivers and highways.
// Read only: nothing here creates a visit (Bouncie logs the real stops).

import { distanceInMiles } from "@/app/lib/distance";

export type RoutePoint = { lat: number; lng: number };

export type RouteStop = RoutePoint & {
  accountId: string;
  name: string;
  address: string;
  /** "YYYY-MM-DD" of the last manager visit; null = never visited. */
  lastVisit: string | null;
};

export type RouteStart = RoutePoint & {
  /** "Your location" or "Office". */
  label: string;
  /** What Google Maps gets as the origin: the office address, or "" to send the map point. */
  address: string;
};

/** Google Maps takes 9 waypoints between origin and destination, so one link holds up to 10 stops. */
export const STOPS_PER_LINK = 10;
export const MAX_STOPS = 25;

const miles = (a: RoutePoint, b: RoutePoint) =>
  distanceInMiles({ latitude: a.lat, longitude: a.lng }, { latitude: b.lat, longitude: b.lng }) ?? 0;

/** Miles from the start through every stop in this order (the drive does not come back). */
export function routeMiles(start: RoutePoint, stops: RoutePoint[]): number {
  let total = 0;
  let at = start;
  for (const stop of stops) {
    total += miles(at, stop);
    at = stop;
  }
  return total;
}

/**
 * A sensible driving order from the start: nearest next stop each time, then
 * 2-opt (flip any stretch that makes the drive shorter, until none does).
 */
export function orderStops<T extends RoutePoint>(start: RoutePoint, stops: T[]): T[] {
  const left = [...stops];
  const ordered: T[] = [];
  let at: RoutePoint = start;
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (miles(at, left[i]) < miles(at, left[best])) best = i;
    const [next] = left.splice(best, 1);
    ordered.push(next);
    at = next;
  }
  // 2-opt for an open path with a fixed start. Small lists (25 at most), so a few passes are cheap.
  let improved = true;
  for (let pass = 0; improved && pass < 20; pass++) {
    improved = false;
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const before = i === 0 ? start : ordered[i - 1];
        const after = ordered[j + 1];
        const now = miles(before, ordered[i]) + (after ? miles(ordered[j], after) : 0);
        const flipped = miles(before, ordered[j]) + (after ? miles(ordered[i], after) : 0);
        if (flipped + 1e-9 < now) {
          ordered.splice(i, j - i + 1, ...ordered.slice(i, j + 1).reverse());
          improved = true;
        }
      }
    }
  }
  return ordered;
}

/** Most overdue first: never visited, then the oldest last visit. */
function overdueFirst<T extends { lastVisit: string | null }>(a: T, b: T): number {
  if (!a.lastVisit || !b.lastVisit) return Number(Boolean(a.lastVisit)) - Number(Boolean(b.lastVisit));
  return a.lastVisit.localeCompare(b.lastVisit);
}

/**
 * "Plan my route" (one day) and "Plan my week": `dayCount` days of up to
 * `perDay` due accounts each, every day one area. Day by day, the most
 * overdue account left (never visited first, then the oldest last visit;
 * equally overdue: the nearest to the start) starts the day, and the due accounts nearest to it fill it. Then stops are
 * swapped between days, or moved to a day with room, whenever that makes the
 * week's driving shorter (only accounts already picked; none are added).
 * Each day comes back in driving order from the start (nearest next stop,
 * then 2-opt); the days stay in order of how overdue they are. When there are
 * not enough due accounts, the last days are short or empty.
 */
export function planWeek<T extends RoutePoint & { lastVisit: string | null }>(start: RoutePoint, due: T[], dayCount: number, perDay: number): T[][] {
  const wanted = Math.max(1, Math.min(perDay, MAX_STOPS));
  // Equally overdue (never visited, or the same day): the one nearest the start first.
  let left = [...due].sort((a, b) => overdueFirst(a, b) || miles(start, a) - miles(start, b));
  let days: T[][] = [];
  for (let d = 0; d < dayCount; d++) {
    const seed = left[0];
    const group = seed ? [seed, ...left.slice(1).sort((a, b) => miles(seed, a) - miles(seed, b)).slice(0, wanted - 1)] : [];
    const taken = new Set(group);
    left = left.filter((stop) => !taken.has(stop));
    days.push(orderStops(start, group));
  }

  const cost = (day: T[]) => routeMiles(start, day);
  let improved = true;
  for (let pass = 0; improved && pass < 10; pass++) {
    improved = false;
    for (let a = 0; a < days.length; a++) {
      for (let b = 0; b < days.length; b++) {
        if (a === b) continue;
        const before = cost(days[a]) + cost(days[b]);
        // Move one stop to a day with room.
        if (days[b].length < wanted) {
          let moved = false;
          for (const stop of days[a]) {
            const nextA = orderStops(start, days[a].filter((s) => s !== stop));
            const nextB = orderStops(start, [...days[b], stop]);
            if (cost(nextA) + cost(nextB) + 1e-9 < before) {
              days[a] = nextA;
              days[b] = nextB;
              improved = moved = true;
              break;
            }
          }
          if (moved) continue;
        }
        // Swap two stops (only one way round per pair).
        if (b < a) continue;
        swap: for (const x of days[a]) {
          for (const y of days[b]) {
            const nextA = orderStops(start, days[a].map((s) => (s === x ? y : s)));
            const nextB = orderStops(start, days[b].map((s) => (s === y ? x : s)));
            if (cost(nextA) + cost(nextB) + 1e-9 < cost(days[a]) + cost(days[b])) {
              days[a] = nextA;
              days[b] = nextB;
              improved = true;
              break swap;
            }
          }
        }
      }
    }
  }

  days = days.map((day) => orderStops(start, day));
  return days;
}

const place = (point: RoutePoint & { address?: string }) => (point.address?.trim() ? point.address.trim() : `${point.lat.toFixed(6)},${point.lng.toFixed(6)}`);

/**
 * Google Maps driving links for the route: one per 10 stops. Each next part
 * starts where the last one ended. Uses the address when there is one (Google
 * shows it by name), else the map point.
 */
export function googleMapsLinks(start: RouteStart, stops: RouteStop[]): string[] {
  const links: string[] = [];
  let origin = place(start);
  for (let i = 0; i < stops.length; i += STOPS_PER_LINK) {
    const part = stops.slice(i, i + STOPS_PER_LINK);
    const destination = part[part.length - 1];
    const query = new URLSearchParams({ api: "1", origin, destination: place(destination), travelmode: "driving" });
    const waypoints = part.slice(0, -1).map(place);
    if (waypoints.length) query.set("waypoints", waypoints.join("|"));
    links.push(`https://www.google.com/maps/dir/?${query.toString()}`);
    origin = place(destination);
  }
  return links;
}

/** "Open in Maps" for one stop: Google Maps driving directions to it from wherever the phone is. */
export function stopMapsLink(stop: { address: string; lat: number | null; lng: number | null }): string {
  const destination = stop.address.trim() || (stop.lat !== null && stop.lng !== null ? `${stop.lat.toFixed(6)},${stop.lng.toFixed(6)}` : "");
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: "1", destination, travelmode: "driving" }).toString()}`;
}

/** Hackensack's centre: where a route starts while the office has no map point yet (Settings -> Bouncie -> Find on map). */
export const HACKENSACK_CENTRE = { lat: 40.8859, lng: -74.0435 } as const;
