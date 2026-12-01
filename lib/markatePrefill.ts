// What Add account is filled with from a Markate estimate, worked out from
// the saved estimate (markate_estimates.raw) and the Markate CUSTOMER record.
// Pure: no database, no network. Used by estimatePrefill (lib/pg/markate.ts).
//
// Markate's docs only load in a browser, so the exact key names of a few
// fields (job location, billing address, mobile, comments, PDF link) are not
// confirmed. Each one is read from a short list of likely names and nothing
// is ever guessed from the wrong place: a field that is not found stays
// empty. GET /api/markate?estimate=<id>&keys=1 lists the keys Markate really
// sent (names only, never values), so the lists can be made exact.

import { linePreTax, text, type MarkateItem } from "@/lib/markate";
import type { ScheduleFrequency } from "@/lib/scheduleRecurrence";

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const EMAIL_RE = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;

/** The first non-empty text among these keys. */
function first(source: Obj | null | undefined, keys: string[]): string {
  if (!source) return "";
  for (const key of keys) {
    const value = text(source[key]);
    if (value && !isObj(source[key])) return value;
  }
  return "";
}

/* ---------- addresses ---------- */

export type PlainAddress = { street: string; city: string; state: string; zip: string; latitude: string; longitude: string };
const emptyAddress = (): PlainAddress => ({ street: "", city: "", state: "", zip: "", latitude: "", longitude: "" });

/** An address read from one object's own keys (address / address_secondary / city / state / zip / latlng). */
function addressIn(source: Obj, prefix = ""): PlainAddress {
  const p = (key: string) => `${prefix}${key}`;
  const street = [first(source, [p("address"), p("address1"), p("address_1"), p("street"), p("street_address"), p("line1")]), first(source, [p("address_secondary"), p("address2"), p("address_2"), p("line2")])]
    .filter(Boolean)
    .join(", ");
  const [latitude = "", longitude = ""] = first(source, [p("latlng")]).split(",").map((part) => part.trim());
  return {
    street,
    city: first(source, [p("city")]),
    state: first(source, [p("state"), p("province")]),
    zip: first(source, [p("zip"), p("zipcode"), p("zip_code"), p("postal_code")]),
    latitude: latitude || first(source, [p("lat"), p("latitude")]),
    longitude: longitude || first(source, [p("lng"), p("lon"), p("longitude")]),
  };
}

const hasAddress = (address: PlainAddress) => Boolean(address.street);

/** The job location on the estimate itself (a nested location object, or job_ / location_ / service_ keys). null = none. */
export function estimateJobAddress(estimate: Obj): PlainAddress | null {
  for (const key of ["job_location", "location", "service_location", "service_address", "job_address", "property", "site"]) {
    const value = estimate[key];
    if (isObj(value)) {
      const found = addressIn(value);
      if (hasAddress(found)) return found;
    } else if (typeof value === "string" && value.trim() && key !== "location") {
      return { ...emptyAddress(), street: value.trim() };
    }
  }
  for (const prefix of ["job_", "location_", "service_"]) {
    const found = addressIn(estimate, prefix);
    if (hasAddress(found)) return found;
  }
  return null;
}

/** The customer's billing address: billing_* keys or a nested billing object. null = none given. */
export function customerBillingAddress(customer: Obj): PlainAddress | null {
  for (const key of ["billing_address", "billing", "bill_to"]) {
    const value = customer[key];
    if (isObj(value)) {
      const found = addressIn(value);
      if (hasAddress(found)) return found;
    } else if (typeof value === "string" && value.trim()) {
      return { ...emptyAddress(), street: value.trim() };
    }
  }
  const found = addressIn(customer, "billing_");
  return hasAddress(found) ? found : null;
}

export const addressLine = (address: PlainAddress | null) =>
  !address ? "" : [address.street, address.city, [address.state, address.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

const addressKey = (address: PlainAddress | null) => addressLine(address).toLowerCase().replace(/[^a-z0-9]/g, "");

/* ---------- contacts ---------- */

/** Every email in the record's email keys (not notification settings), first one first. */
export function emailsIn(source: Obj | null | undefined): string[] {
  if (!source) return [];
  const out: string[] = [];
  const keys = Object.keys(source).sort((a, b) => (a === "email" ? -1 : b === "email" ? 1 : 0));
  for (const key of keys) {
    if (!/email/i.test(key) || /notify|notification|verified|opt/i.test(key)) continue;
    for (const part of text(source[key]).split(/[,;\s]+/)) {
      const email = part.trim().toLowerCase();
      if (EMAIL_RE.test(email) && !out.includes(email)) out.push(email);
    }
  }
  return out;
}

const personName = (source: Obj | null | undefined) =>
  !source ? "" : [first(source, ["first_name", "firstname"]), first(source, ["last_name", "lastname"])].filter(Boolean).join(" ") || first(source, ["contact_name", "primary_contact_name", "contact"]);

const mobileOf = (source: Obj | null | undefined) => first(source, ["mobile", "phone_mobile", "mobile_phone", "cell", "cell_phone", "phone", "phone_secondary"]);

/** The lead form notes on the customer record. */
const commentsOf = (customer: Obj) => first(customer, ["comments", "comment", "lead_notes", "lead_comments", "notes", "note"]);

/* ---------- frequency ---------- */

export type FrequencyRead = {
  /** "" = left empty (nothing said, or unclear / disagreeing): never a guess. */
  frequency: ScheduleFrequency | "";
  /** Weekly only: the number of days the estimate says ("3x per week"); 0 = not said. */
  daysPerWeek: number;
  /** Shown under the schedule when the frequency was left empty for a reason. */
  unclear: string;
  /** The words found, for the note ("1x per Week"). */
  found: string[];
};

type Mention = { frequency: ScheduleFrequency | "?"; days: number; words: string };

const WORD_NUMBERS: Record<string, number> = { once: 1, one: 1, twice: 2, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const countOf = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : (WORD_NUMBERS[raw.toLowerCase()] ?? 0));

/**
 * The frequency words in one text. Only clear wording counts: "1x per Week",
 * "2 times a month", "once a month", "every other week", "weekly",
 * "Frequency: Monthly", "as needed". A price that says "per month" is not a
 * frequency, so a bare "per month" / "monthly" never counts. "Bi-weekly"
 * (every 2 weeks, or twice a week?) is unclear.
 */
export function frequencyMentions(input: string): Mention[] {
  const out: Mention[] = [];
  const said = input.replace(/\s+/g, " ");
  const count = /\b(\d+|once|twice|one|two|three|four|five|six|seven)\s*(?:x|times?)?\s*(?:per|a|an|each|every|\/)\s*(week|wk|month|mo)\b/gi;
  for (const match of said.matchAll(count)) {
    const n = countOf(match[1]);
    const perWeek = /^w/i.test(match[2]);
    // "450 per month": a number with no x / times / once in front is a price, not a frequency.
    if (/^\d+$/.test(match[1]) && !/\d+\s*(x|times?)\s*/i.test(match[0])) continue;
    if (!n) continue;
    if (perWeek) out.push({ frequency: n <= 7 ? "WEEKLY" : "?", days: n <= 7 ? n : 0, words: match[0] });
    else out.push({ frequency: n === 1 ? "MONTHLY_1X" : n === 2 ? "MONTHLY_2X" : "?", days: 0, words: match[0] });
  }
  for (const match of said.matchAll(/\bevery\s+(?:other|2|two|second)\s+weeks?\b/gi)) out.push({ frequency: "BIWEEKLY", days: 0, words: match[0] });
  for (const match of said.matchAll(/\bbi[-\s]?weekly\b|\bsemi[-\s]?monthly\b|\bbi[-\s]?monthly\b/gi)) out.push({ frequency: "?", days: 0, words: match[0] });
  for (const match of said.matchAll(/\b(?<!bi-?)(?<!bi )weekly\b/gi)) out.push({ frequency: "WEEKLY", days: 0, words: match[0] });
  for (const match of said.matchAll(/\bas[\s-]needed\b|\bon[\s-]call\b|\bon[\s-]demand\b/gi)) out.push({ frequency: "AS_NEEDED", days: 0, words: match[0] });
  for (const match of said.matchAll(/\bfrequency\s*[:-]\s*monthly\b/gi)) out.push({ frequency: "MONTHLY_1X", days: 0, words: match[0] });
  return out;
}

export const FREQUENCY_UNCLEAR = "Frequency unclear on estimate, check with customer.";

/** Every text on the estimate read together: all must agree, or the frequency stays empty. */
export function readFrequency(texts: string[]): FrequencyRead {
  const mentions = texts.flatMap((value) => frequencyMentions(value));
  const found = [...new Set(mentions.map((mention) => mention.words.trim()))];
  // Nothing said is unclear too: never a guess.
  if (mentions.length === 0) return { frequency: "", daysPerWeek: 0, unclear: FREQUENCY_UNCLEAR, found };
  const kinds = new Set(mentions.map((mention) => mention.frequency));
  const days = new Set(mentions.filter((mention) => mention.days > 0).map((mention) => mention.days));
  if (kinds.size !== 1 || kinds.has("?") || days.size > 1) return { frequency: "", daysPerWeek: 0, unclear: FREQUENCY_UNCLEAR, found };
  const frequency = [...kinds][0] as ScheduleFrequency;
  return { frequency, daysPerWeek: frequency === "WEEKLY" ? ([...days][0] ?? 0) : 0, unclear: "", found };
}

/* ---------- the whole prefill ---------- */

export type MarkateFill = {
  accountName: string;
  address: PlainAddress;
  /** Where the address came from, for the note. */
  addressFrom: "job location" | "customer" | "";
  billingAddress: string;
  contactName: string;
  phone: string;
  email: string;
  /** The line items' price before tax. */
  price: string;
  frequency: FrequencyRead;
  scopeOfWork: string;
  notes: string;
  estimateNumber: string;
  /** YYYY-MM-DD, "" = not known. */
  estimateDate: string;
  /** A PDF link Markate gave on the estimate (an http address), "" = none. */
  pdfUrl: string;
};

/** The estimate's own title-like texts (not terms, not the customer's notes). */
function estimateTitles(estimate: Obj): string[] {
  return Object.entries(estimate)
    .filter(([key, value]) => typeof value === "string" && /title|subject|summary|^name$|frequency|description|scope/i.test(key) && !/customer|terms|url/i.test(key))
    .map(([, value]) => String(value));
}

const itemText = (line: MarkateItem) => {
  const name = text(line.name);
  const detail = text(line.description);
  return name && detail && name !== detail ? `${name}\n${detail}` : name || detail;
};

/** Markate dates are often date-only; a full time is read as the New York day. */
function dayOf(value: unknown): string {
  const raw = text(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return "";
  if (/^\d{4}-\d{2}-\d{2}[ T]00:00(:00)?(\.0+)?(Z|[+-]00:?00)?$/.test(raw)) return raw.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(parsed));
}

/** A PDF link on the estimate: a key with "pdf" in it holding an https address. */
function pdfLink(estimate: Obj): string {
  for (const [key, value] of Object.entries(estimate)) {
    if (!/pdf/i.test(key)) continue;
    const url = text(value);
    if (/^https:\/\//i.test(url)) return url;
  }
  return "";
}

/**
 * Add account's fill. `customer` is the Markate customer record (fresh from
 * Markate when it answered, else the copy saved at import); where the estimate
 * and the customer record disagree on a contact, the customer record wins.
 */
export function buildMarkateFill(input: { estimate: Obj; customer: Obj; customerName: string; estimateNumber: string; recurringItems: MarkateItem[]; recurringTotal: number; savedDate: string }): MarkateFill {
  const { estimate, customer } = input;
  const job = estimateJobAddress(estimate);
  const customerAddress = addressIn(customer);
  const address = job ?? (hasAddress(customerAddress) ? customerAddress : emptyAddress());
  // The billing address: the customer's own billing keys, else the customer's address when the job is somewhere else.
  const billing = customerBillingAddress(customer) ?? (job && hasAddress(customerAddress) && addressKey(customerAddress) !== addressKey(job) ? customerAddress : null);
  const estimateCustomer = isObj(estimate.customer) ? estimate.customer : null;
  const email = emailsIn(customer)[0] ?? emailsIn(estimateCustomer)[0] ?? emailsIn(estimate)[0] ?? "";
  const items = input.recurringItems;
  const price = input.recurringTotal > 0 ? input.recurringTotal : Math.round(items.reduce((sum, line) => sum + linePreTax(line), 0) * 100) / 100;
  const scope = items
    .map((line) => text(line.description) || text(line.name))
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 4000);
  const titles = estimateTitles(estimate);
  return {
    accountName: input.customerName || first(customer, ["company", "display_name"]),
    address,
    addressFrom: job ? "job location" : hasAddress(customerAddress) ? "customer" : "",
    billingAddress: billing && (!job || addressKey(billing) !== addressKey(job)) ? addressLine(billing) : "",
    contactName: personName(customer) || personName(estimateCustomer),
    phone: mobileOf(customer) || mobileOf(estimateCustomer),
    email,
    price: price > 0 ? price.toFixed(2) : "",
    frequency: readFrequency([...titles, ...items.map(itemText)]),
    scopeOfWork: scope,
    notes: commentsOf(customer).slice(0, 4000),
    estimateNumber: input.estimateNumber || text(estimate.custom_number),
    estimateDate: dayOf(estimate.date_issued) || dayOf(estimate.datetime_added) || input.savedDate,
    pdfUrl: pdfLink(estimate),
  };
}

/** The key names (never values) of an object and its nested objects, for ?keys=1. */
export function keyNames(source: unknown, depth = 0): unknown {
  if (Array.isArray(source)) return source.length > 0 ? [keyNames(source[0], depth + 1)] : [];
  if (!isObj(source) || depth > 2) return typeof source;
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, keyNames(value, depth + 1)]));
}
