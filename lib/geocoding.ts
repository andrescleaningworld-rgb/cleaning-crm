// Server-side Google Geocoding API client. GOOGLE_GEOCODING_API_KEY is
// deliberately separate from NEXT_PUBLIC_GOOGLE_MAPS_API_KEY — that key is
// HTTP-referrer-restricted for browser use, and the Geocoding API rejects
// referrer-restricted keys for server-side calls (see scripts/backfill-city-zip.js).

const GEOCODING_TIMEOUT_MS = 10_000;

// The request URL below embeds GOOGLE_GEOCODING_API_KEY as a query param —
// same shape as the Textbelt key that leaked into logs via an echoed-back
// URL in an error message (see lib/sms.ts's redactUrls). No confirmed case
// of Google's Geocoding API echoing the caller's own key back in
// error_message, but the structural precondition (key-in-URL) is identical,
// and this text flows into the client-facing API response
// (app/api/geocode/route.ts, app/api/geocode/batch/route.ts), which is a
// more exposed surface than a server log. Exported so those routes can
// apply it again defensively right before responding, rather than trusting
// this module alone to have already sanitized everything.
export function redactSensitiveText(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, "[URL removed]").replace(/\bkey=\S+/gi, "key=[REDACTED]");
}

export type GeocodeSuccess = {
  ok: true;
  latitude: number;
  longitude: number;
};

export type GeocodeFailure = {
  ok: false;
  // "no_results": the API call itself succeeded but found nothing for this
  // address — never worth caching or retrying with the same input.
  // "api_error": the call itself failed (bad key, wrong project, quota,
  // network, timeout) — worth surfacing distinctly since it usually needs a
  // config fix rather than a different address.
  kind: "no_results" | "api_error";
  reason: string;
};

export type GeocodeOutcome = GeocodeSuccess | GeocodeFailure;

type GoogleGeocodeResponse = {
  status: string;
  error_message?: string;
  results?: Array<{
    geometry?: { location?: { lat: number; lng: number } };
  }>;
};

export async function geocodeAddress(address: string): Promise<GeocodeOutcome> {
  const apiKey = process.env.GOOGLE_GEOCODING_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      kind: "api_error",
      reason: "Missing GOOGLE_GEOCODING_API_KEY in environment.",
    };
  }

  const url =
    `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}` +
    `&key=${apiKey}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GEOCODING_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      kind: "api_error",
      reason: timedOut
        ? `Geocoding API request timed out after ${GEOCODING_TIMEOUT_MS}ms`
        : `Geocoding API request failed: ${redactSensitiveText(err instanceof Error ? err.message : String(err))}`,
    };
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    return {
      ok: false,
      kind: "api_error",
      reason: `Geocoding API returned HTTP ${response.status}`,
    };
  }

  let data: GoogleGeocodeResponse;
  try {
    data = await response.json();
  } catch {
    return {
      ok: false,
      kind: "api_error",
      reason: "Geocoding API returned an invalid JSON response.",
    };
  }

  if (data.status === "ZERO_RESULTS") {
    return { ok: false, kind: "no_results", reason: "No results found for this address." };
  }

  if (data.status !== "OK") {
    // REQUEST_DENIED (bad key / wrong project / API not enabled),
    // OVER_QUERY_LIMIT (quota), INVALID_REQUEST, UNKNOWN_ERROR, etc. — all
    // indicate the call itself failed, not just "no match for this address".
    return {
      ok: false,
      kind: "api_error",
      reason: `Geocoding API call failed (status: ${data.status}${data.error_message ? ` — ${redactSensitiveText(data.error_message)}` : ""})`,
    };
  }

  const results = data.results ?? [];
  if (results.length === 0) {
    return { ok: false, kind: "no_results", reason: "No results found for this address." };
  }

  const location = results[0].geometry?.location;
  if (!location || typeof location.lat !== "number" || typeof location.lng !== "number") {
    return { ok: false, kind: "no_results", reason: "Geocoding result did not include coordinates." };
  }

  return { ok: true, latitude: location.lat, longitude: location.lng };
}

/**
 * The street address Google gives for a point (reverse geocoding), for the
 * CW Now Photo Checklist stamp: "123 Main St, Brooklyn, NY 11201". null when
 * the key is missing, nothing is found or Google is slow (4 seconds by
 * default). Never throws; the key never leaves this function.
 */
export async function reverseGeocode(lat: number, lng: number, timeoutMs = 4000): Promise<string | null> {
  const apiKey = process.env.GOOGLE_GEOCODING_API_KEY;
  if (!apiKey || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat.toFixed(6)},${lng.toFixed(6)}&result_type=street_address|premise&key=${apiKey}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    const data = (await response.json()) as { status?: string; results?: Array<{ formatted_address?: string }> };
    if (data.status !== "OK") return null;
    const address = String(data.results?.[0]?.formatted_address ?? "")
      .replace(/,\s*USA$/i, "")
      .trim();
    return address ? address.slice(0, 200) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}
