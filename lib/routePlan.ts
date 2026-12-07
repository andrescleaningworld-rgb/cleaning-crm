// "Plan my route": which due accounts to visit and in what order, and the
// Google Maps links. Pure math, no database: the server (app/api/route-plan)
// uses it to pick the stops, and the planner (app/components/route-planner.tsx)
// uses it again to re-order after a stop is removed or added.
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

/**
 * `count` due accounts near each other: each due account in turn is the
 * middle of a group (it plus its nearest due neighbours), and the group with
 * the shortest drive from the start wins. Comes back in driving order.
 */
export function pickStops<T extends RoutePoint>(start: RoutePoint, due: T[], count: number): T[] {
  const wanted = Math.max(1, Math.min(count, MAX_STOPS));
  if (due.length <= wanted) return orderStops(start, due);
  let best: { stops: T[]; miles: number } | null = null;
  for (const anchor of due) {
    const group = [...due].sort((a, b) => miles(anchor, a) - miles(anchor, b)).slice(0, wanted);
    const ordered = orderStops(start, group);
    const total = routeMiles(start, ordered);
    if (!best || total < best.miles) best = { stops: ordered, miles: total };
  }
  return best ? best.stops : [];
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
