// CompanyCam (our job photo app), read only. Server only: the token never
// reaches a browser. One small helper for every feature that needs it:
// Add account from a Markate estimate today, the Photos page and the TV
// slideshow later.
//
//   companyCamConfigured()          the token is set (COMPANYCAM_API_TOKEN)
//   searchProjects(query)           projects whose name or street match
//   findProjects(address, name)     the projects for one job: address first, then name
//   projectPhotos(projectId, max)   a project's photos, newest first
//
// API v2: https://api.companycam.com/v2, "Authorization: Bearer <token>".
// The docs show a photo's links both as uris[].uri and uris[].url, so both
// are read. Never log the token.

const BASE = "https://api.companycam.com/v2";
/** One call gives up after this long, so a slow CompanyCam never holds a form. */
const CALL_MS = 12_000;

export class CompanyCamError extends Error {
  constructor(
    message: string,
    readonly status = 0
  ) {
    super(message);
  }
}

export function companyCamConfigured(): boolean {
  return Boolean(process.env.COMPANYCAM_API_TOKEN?.trim());
}

type Obj = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value)).trim();
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

async function get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
  const token = process.env.COMPANYCAM_API_TOKEN?.trim();
  if (!token) throw new CompanyCamError("CompanyCam is not set up here (COMPANYCAM_API_TOKEN is missing).");
  const url = new URL(`${BASE}/${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(CALL_MS) });
  } catch {
    throw new CompanyCamError("CompanyCam did not answer.");
  }
  if (!response.ok) {
    const why = response.status === 401 || response.status === 403 ? "the token was refused" : response.status === 429 ? "too many requests" : `error ${response.status}`;
    throw new CompanyCamError(`CompanyCam said no (${why}).`, response.status);
  }
  return (await response.json()) as T;
}

/* ---------- projects ---------- */

export type CompanyCamProject = {
  id: string;
  name: string;
  /** One line: "808 P St, Lincoln, NE 68508". */
  address: string;
  street: string;
  city: string;
  zip: string;
  projectUrl: string;
};

function toProject(raw: Obj): CompanyCamProject {
  const a = isObj(raw.address) ? raw.address : {};
  const street = [text(a.street_address_1), text(a.street_address_2)].filter(Boolean).join(", ");
  return {
    id: text(raw.id),
    name: text(raw.name),
    address: [street, text(a.city), [text(a.state), text(a.postal_code)].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    street,
    city: text(a.city),
    zip: text(a.postal_code),
    projectUrl: text(raw.project_url),
  };
}

/** Active projects whose name or first address line match `query` (CompanyCam's own search). */
export async function searchProjects(query: string, perPage = 25): Promise<CompanyCamProject[]> {
  const q = query.trim();
  if (!q) return [];
  const reply = await get<unknown>("projects", { query: q, status: "active", per_page: String(perPage), page: "1" });
  const list = Array.isArray(reply) ? reply : isObj(reply) && Array.isArray(reply.projects) ? reply.projects : [];
  return list.filter(isObj).map(toProject).filter((project) => project.id);
}

/* ---------- matching ---------- */

const STREET_WORDS: Record<string, string> = {
  st: "street", str: "street", ave: "avenue", av: "avenue", rd: "road", dr: "drive", blvd: "boulevard", ln: "lane", ct: "court", pl: "place",
  pkwy: "parkway", hwy: "highway", tpke: "turnpike", cir: "circle", ter: "terrace", sq: "square", plz: "plaza", trl: "trail",
  n: "north", s: "south", e: "east", w: "west", ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest",
  ste: "suite", fl: "floor", apt: "apartment", rte: "route", mt: "mount", ft: "fort",
};

/** A street line compared loosely: any case, extra spaces and dots gone, "St" = "Street". */
export function streetKey(street: string): string {
  return street
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => STREET_WORDS[word] ?? word)
    .join(" ");
}

/** The house number and street name only (no suite / floor / unit after it). */
const streetCore = (street: string) => streetKey(street.split(",")[0] ?? "").replace(/\s(suite|floor|unit|apartment|room)\s.*$/, "");

export const nameKey = (name: string) => name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|corp|co|ltd|the)\b/g, " ").replace(/\s+/g, " ").trim();

export type ProjectMatch = { by: "address" | "name" | ""; projects: CompanyCamProject[] };

/**
 * The CompanyCam projects for one job: first by the job's street (number and
 * street name, normalized); when none match, by the customer name. Several
 * may come back: the person picks.
 */
export async function findProjects(street: string, zip: string, customerName: string): Promise<ProjectMatch> {
  const core = streetCore(street);
  if (core) {
    // CompanyCam's search matches the text as typed, so the number and the first word of the street are enough to find it.
    const words = (street.split(",")[0] ?? "").trim().split(/\s+/).slice(0, 2).join(" ");
    const found = await searchProjects(words);
    const zip5 = zip.trim().slice(0, 5);
    const byAddress = found.filter((project) => streetCore(project.street) === core && (!zip5 || !project.zip || project.zip.slice(0, 5) === zip5));
    if (byAddress.length > 0) return { by: "address", projects: byAddress.slice(0, 8) };
  }
  const key = nameKey(customerName);
  if (key) {
    const found = await searchProjects(customerName);
    const exact = found.filter((project) => nameKey(project.name) === key);
    const close = exact.length > 0 ? exact : found.filter((project) => nameKey(project.name).includes(key) || (nameKey(project.name).length >= 4 && key.includes(nameKey(project.name))));
    if (close.length > 0) return { by: "name", projects: close.slice(0, 8) };
  }
  return { by: "", projects: [] };
}

/* ---------- photos ---------- */

export type CompanyCamPhoto = {
  id: string;
  /** The small picture, for the form. */
  thumbUrl: string;
  /** The full-size picture, for the copy into our storage. */
  fullUrl: string;
  /** ISO time it was taken; "" = not known. */
  takenAt: string;
};

function photoUri(uris: unknown, type: string): string {
  if (!Array.isArray(uris)) return "";
  const hit = uris.find((uri) => isObj(uri) && text(uri.type) === type);
  return isObj(hit) ? text(hit.uri) || text(hit.url) : "";
}

function toPhoto(raw: Obj): CompanyCamPhoto | null {
  const id = text(raw.id);
  const fullUrl = photoUri(raw.uris, "original") || photoUri(raw.uris, "web");
  if (!id || !fullUrl || text(raw.status) === "deleted") return null;
  const seconds = Number(raw.captured_at);
  return {
    id,
    thumbUrl: photoUri(raw.uris, "thumbnail") || photoUri(raw.uris, "web") || fullUrl,
    fullUrl: photoUri(raw.uris, "web") || fullUrl,
    takenAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : "",
  };
}

/** Up to `max` photos of one project, newest first (pages of 100). */
export async function projectPhotos(projectId: string, max = 100): Promise<CompanyCamPhoto[]> {
  const id = projectId.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new CompanyCamError("That CompanyCam project id does not look right.");
  const out: CompanyCamPhoto[] = [];
  for (let page = 1; out.length < max && page <= 10; page += 1) {
    const reply = await get<unknown>(`projects/${encodeURIComponent(id)}/photos`, { per_page: "100", page: String(page) });
    const list = Array.isArray(reply) ? reply : [];
    for (const raw of list) {
      const photo = isObj(raw) ? toPhoto(raw) : null;
      if (photo) out.push(photo);
    }
    if (list.length < 100) break;
  }
  return out.slice(0, max);
}
