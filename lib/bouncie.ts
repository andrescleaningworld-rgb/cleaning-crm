// Bouncie API (https://docs.bouncie.dev): the login (OAuth), token encryption,
// the vehicles and trips calls, and the distance math. Server only. The
// database side is lib/pg/bouncie.ts.
//
// From Bouncie's docs (openapi.json):
//   authorize   https://auth.bouncie.com/dialog/authorize ?client_id &response_type=code &redirect_uri &state
//   token       POST https://auth.bouncie.com/oauth/token, JSON body
//               { client_id, client_secret, grant_type: "authorization_code", code, redirect_uri }
//               or { client_id, client_secret, grant_type: "refresh_token", refresh_token }
//               -> { access_token, refresh_token, expires_in, token_type: "Bearer" }
//               A refresh token works once (the answer has a new one). When it has run
//               out, the same authorization_code body gives new tokens (the code does
//               not expire until the user connects again).
//   revoke      POST https://auth.bouncie.com/oauth/revoke { client_id, client_secret, token, token_type_hint }
//   API         https://api.bouncie.dev/v1/..., header Authorization: <access token>
//   vehicles    GET /v1/vehicles ?limit &skip -> [{ imei, vin, nickName, model: { make, name, year }, stats }]
//   trips       GET /v1/trips ?imei &transaction-id &gps-format=geojson|polyline &starts-after &ends-before
//               (window at most a week) -> [{ transactionId, startTime, endTime, gps, imei, ... }]
//   webhooks    POST to our URL with header Authorization (and X-Bouncie-Authorization) = the
//               webhook key set in the Bouncie Developer Portal. tripStart { imei, transactionId,
//               start: { timestamp } }, tripEnd { imei, transactionId, end: { timestamp } }: no location.
//
// Never log a token, the code, the client secret or the webhook key: errors
// here carry Bouncie's own error text only.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const BOUNCIE_AUTH = "https://auth.bouncie.com";
export const BOUNCIE_API = "https://api.bouncie.dev/v1";
/** The one redirect address in the Bouncie developer app. Connect only works from this app address. */
export const BOUNCIE_REDIRECT_URI = "https://cleaning-crm-xi.vercel.app/api/bouncie/oauth/callback";

export function bouncieConfigured(): boolean {
  return Boolean(process.env.BOUNCIE_CLIENT_ID && process.env.BOUNCIE_CLIENT_SECRET);
}

function credentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.BOUNCIE_CLIENT_ID ?? "";
  const clientSecret = process.env.BOUNCIE_CLIENT_SECRET ?? "";
  if (!clientId || !clientSecret) throw new Error("Bouncie is not set up here (the app keys are missing).");
  return { clientId, clientSecret };
}

/**
 * The webhook key: what Bouncie sends in the Authorization header. Set in the
 * Bouncie Developer Portal (Webhooks) and here as BOUNCIE_WEBHOOK_KEY, or, if
 * that is not set, BOUNCIE_API_KEY.
 */
function webhookKey(): string {
  return (process.env.BOUNCIE_WEBHOOK_KEY || process.env.BOUNCIE_API_KEY || "").trim();
}

export const webhookKeySet = () => webhookKey() !== "";

/** The webhook request carries our key (Authorization or X-Bouncie-Authorization). Constant-time compare. */
export function webhookAllowed(headers: Headers): boolean {
  const key = webhookKey();
  if (!key) return false;
  const expected = Buffer.from(key);
  for (const name of ["authorization", "x-bouncie-authorization"]) {
    const raw = (headers.get(name) ?? "").trim();
    const given = Buffer.from(raw.replace(/^Bearer\s+/i, ""));
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

/** Why a webhook request was refused, for Settings -> Bouncie (never the key itself). */
export function webhookRefusal(headers: Headers): string {
  if (!webhookKey()) return "The webhook key is not set in the app.";
  const sent = ["authorization", "x-bouncie-authorization"].some((name) => (headers.get(name) ?? "").trim() !== "");
  return sent ? "The key it sent does not match." : "It sent no key.";
}

/* ---------- token encryption ---------- */

// The key comes from the client secret, so no extra setting is needed. If the
// secret is ever changed, the saved tokens cannot be read: connect again.
function tokenKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", credentials().clientSecret, "cleaning-crm", "bouncie-token-v1", 32));
}

export function encryptSecret(value: string): string {
  if (!value) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", tokenKey(), iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function decryptSecret(stored: string): string {
  if (!stored) return "";
  const [version, iv, tag, body] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("The saved Bouncie login cannot be read. Connect Bouncie again.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("The saved Bouncie login cannot be read. Connect Bouncie again.");
  }
}

/* ---------- OAuth ---------- */

export function authorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: credentials().clientId,
    response_type: "code",
    redirect_uri: BOUNCIE_REDIRECT_URI,
    state,
  });
  return `${BOUNCIE_AUTH}/dialog/authorize?${params.toString()}`;
}

export type BouncieTokens = { accessToken: string; refreshToken: string; expiresAt: Date };

export class BouncieAuthError extends Error {}

async function tokenCall(body: Record<string, string>): Promise<BouncieTokens> {
  const { clientId, clientSecret } = credentials();
  const response = await fetch(`${BOUNCIE_AUTH}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...body }),
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const accessToken = String(data.access_token ?? "");
  if (!response.ok || !accessToken) {
    const why = String(data.error_description ?? data.error ?? response.status);
    throw new BouncieAuthError(`Bouncie said no: ${why}`);
  }
  const seconds = Number(data.expires_in);
  // Not stated how long a token lasts: use what Bouncie says, else an hour.
  const expiresAt = new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000);
  return { accessToken, refreshToken: String(data.refresh_token ?? ""), expiresAt };
}

export function exchangeCode(code: string): Promise<BouncieTokens> {
  return tokenCall({ grant_type: "authorization_code", code, redirect_uri: BOUNCIE_REDIRECT_URI });
}

export function refreshTokens(refreshToken: string): Promise<BouncieTokens> {
  return tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken });
}

/** Disconnect: Bouncie forgets this login (and stops its webhooks). A failure here does not stop the disconnect on our side. */
export async function revokeToken(token: string, hint: "refresh_token" | "access_token"): Promise<void> {
  const { clientId, clientSecret } = credentials();
  await fetch(`${BOUNCIE_AUTH}/oauth/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, token, token_type_hint: hint }),
    cache: "no-store",
  });
}

/* ---------- API ---------- */

export class BouncieApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export async function bouncieGet<T>(accessToken: string, path: string, query: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${BOUNCIE_API}/${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: { Authorization: accessToken, "Content-Type": "application/json" },
    cache: "no-store",
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const why = response.status === 429 ? "Too many requests" : String(data.error_description ?? data.error ?? data.message ?? "");
    throw new BouncieApiError(`Bouncie ${path}: ${response.status}${why ? ` ${why}` : ""}`, response.status);
  }
  return (await response.json()) as T;
}

export type BouncieVehicle = {
  imei?: unknown;
  vin?: unknown;
  nickName?: unknown;
  model?: { make?: unknown; name?: unknown; year?: unknown } | null;
  stats?: {
    odometer?: unknown;
    lastUpdated?: unknown;
    isRunning?: unknown;
    location?: { lat?: unknown; lon?: unknown; heading?: unknown; address?: unknown } | null;
  } | null;
};

export type BouncieTrip = {
  transactionId?: unknown;
  imei?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  gps?: unknown;
};

export const text = (value: unknown) => (value === null || value === undefined ? "" : String(value)).trim();

/** A Bouncie time ("2026-01-01T10:32:00.000Z") as a Date, or null. */
export function when(value: unknown): Date | null {
  const t = Date.parse(text(value));
  return Number.isFinite(t) ? new Date(t) : null;
}

export type Point = { lat: number; lon: number };

const validPoint = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

/** The last [lon, lat] pair in a GeoJSON value (LineString, MultiLineString, Feature, FeatureCollection). */
function lastGeoJsonPoint(value: unknown): Point | null {
  if (Array.isArray(value)) {
    if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
      return validPoint(value[1], value[0]) ? { lat: value[1], lon: value[0] } : null;
    }
    for (let i = value.length - 1; i >= 0; i -= 1) {
      const found = lastGeoJsonPoint(value[i]);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    for (const key of ["coordinates", "geometry", "features", "geometries"]) {
      if (key in object) {
        const found = lastGeoJsonPoint(object[key]);
        if (found) return found;
      }
    }
  }
  return null;
}

/** The last point of a Google encoded polyline (precision 5). */
function lastPolylinePoint(encoded: string): Point | null {
  let index = 0;
  let lat = 0;
  let lon = 0;
  let any = false;
  const next = (): number | null => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (index >= encoded.length) return null;
      const byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (byte < 0x20) break;
    }
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) return null;
    lat += dLat;
    lon += dLon;
    any = true;
  }
  return any && validPoint(lat / 1e5, lon / 1e5) ? { lat: lat / 1e5, lon: lon / 1e5 } : null;
}

/** Where a trip ended: the last point of its gps (GeoJSON asked for; a polyline is read too). Only this point is kept. */
export function tripEndPoint(trip: BouncieTrip): Point | null {
  const gps = trip.gps;
  if (gps && typeof gps === "object") return lastGeoJsonPoint(gps);
  const raw = text(gps);
  if (!raw) return null;
  if (raw.startsWith("{") || raw.startsWith("[")) {
    try {
      return lastGeoJsonPoint(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return lastPolylinePoint(raw);
}

/** The first [lon, lat] pair in a GeoJSON value. */
function firstGeoJsonPoint(value: unknown): Point | null {
  if (Array.isArray(value)) {
    if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
      return validPoint(value[1], value[0]) ? { lat: value[1], lon: value[0] } : null;
    }
    for (const item of value) {
      const found = firstGeoJsonPoint(item);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    for (const key of ["coordinates", "geometry", "features", "geometries"]) {
      if (key in object) {
        const found = firstGeoJsonPoint(object[key]);
        if (found) return found;
      }
    }
  }
  return null;
}

/** The first point of a Google encoded polyline (precision 5). */
function firstPolylinePoint(encoded: string): Point | null {
  let index = 0;
  const next = (): number | null => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (index >= encoded.length) return null;
      const byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (byte < 0x20) break;
    }
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  const lat = next();
  const lon = next();
  return lat !== null && lon !== null && validPoint(lat / 1e5, lon / 1e5) ? { lat: lat / 1e5, lon: lon / 1e5 } : null;
}

/**
 * Where a trip started: the first point of its gps. The start of the NEXT trip
 * is where the vehicle was parked, which is more reliable than the end of the
 * trip before: Bouncie can still be sending that trip's last stretch.
 */
export function tripStartPoint(trip: BouncieTrip): Point | null {
  const gps = trip.gps;
  if (gps && typeof gps === "object") return firstGeoJsonPoint(gps);
  const raw = text(gps);
  if (!raw) return null;
  if (raw.startsWith("{") || raw.startsWith("[")) {
    try {
      return firstGeoJsonPoint(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return firstPolylinePoint(raw);
}

/** Feet between two points (haversine). */
export function feetBetween(a: Point, b: Point): number {
  const R = 20_902_231; // Earth's radius in feet
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
