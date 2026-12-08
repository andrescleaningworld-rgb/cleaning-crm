// Ask Muse's data lookups. Server only. READ ONLY: every function here is a
// SELECT (or a read helper that is one). One exception: whos_free "near" a
// town or address not seen before looks it up with Google and saves it in
// geocode_cache, as /api/geocode does. Muse never writes SQL: it can only
// ask for one of these by name, with a few simple values, and the server runs
// it with the person's own login.
//
// Permissions: the same as the app. Managers and the owner both see every
// account (as on the Accounts pages). Owner only, as in the app: sales and
// commission totals, and an account's monthly price and sub pay (also a
// sub's monthly pay total in sub_info).
//
// Several lookups reuse the read helpers of the pages they mirror, so Muse
// gives the same answer as the page: who's free (Sub Center → Coverage), CW
// Now status (the CW Now page's own account list, read as is), new accounts
// (Accounts center → New accounts), At risk (the account badge).
//
// Each answer is short text (at most 25 rows) that goes back to Muse.

import { getSql } from "@/lib/db";
import { accountFacts } from "@/lib/museAccountSummary";
import { lastVisitByAccount } from "@/lib/pg/visits";
import { cwNowTasksReady, listStaffTasks } from "@/lib/pg/cw-now-tasks";
import { listBoardManagers, listPapers, subOrderGroups } from "@/lib/pg/board";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";
import { accountRiskFlags } from "@/lib/pg/account-risk";
import { flowsReady, listOpenFlows } from "@/lib/pg/account-flow";
import { getEveningEnds, loadAvailabilitySubs } from "@/lib/pg/availability";
import { listSubInsurance } from "@/lib/pg/sub-insurance";
import { checkAll, CLOSEST_FALLBACK, NEARBY_MILES, ROOM_WORDS, roomOf, WEEK_ORDER, type Point, type SubAvailability } from "@/lib/availability";
// The same cache + Google lookup as /api/geocode (the only writes here: a new place is cached).
import { appendGeocodeCacheEntry, getGeocodeCacheEntry } from "@/lib/data/catalogs";
import { geocodeAddress } from "@/lib/geocoding";
import { dayToDate, officeDay } from "@/lib/cleanings";
import { parseClock, toClock } from "@/lib/schedule-time";
import { clampMinutesOnSite } from "@/lib/time-on-site";
import { CREW_USAGE, type CrewUsage } from "@/lib/crewLinkPeople";
// Read only: the CW Now page's own account list (with its ⚪🟡🟢🔴 status), called as is.
import { GET as crewLinkAccounts } from "@/app/api/crew-link/accounts/route";

export type Role = "manager" | "owner";

export const LOOKUPS = [
  "find_accounts",
  "account_snapshot",
  "open_complaints",
  "not_visited",
  "extra_jobs",
  "cw_now_open",
  "pin_board",
  "sales_totals",
  "visits",
  "supply_orders",
  "sub_schedule",
  "whos_free",
  "sub_info",
  "cw_now_status",
  "new_accounts",
  "checkins",
  "portal_requests",
  "at_risk",
] as const;
export type LookupName = (typeof LOOKUPS)[number];

export type Lookup = {
  tool: LookupName;
  accountId?: string;
  name?: string;
  manager?: string;
  status?: string;
  city?: string;
  days?: number;
  from?: string;
  to?: string;
  /** A sub's company or contact name (part of it is fine). */
  sub?: string;
  /** Weekdays, e.g. "Monday, Wednesday" (whos_free). */
  weekdays?: string;
  /** A start time, e.g. "19:00" or "7 pm" (whos_free). */
  time?: string;
  /** Minutes on site (whos_free). */
  minutes?: number;
  /** An account name, a town or an address (whos_free). */
  near?: string;
  /** Radius around "near", in miles (whos_free; default 10). */
  miles?: number;
};

/** What Muse is told it can look up (owner-only ones only for the owner). */
export function lookupList(role: Role): string {
  return [
    "find_accounts {name?, manager?, status?: active|paused|cancelled|inactive, city?}: accounts with their manager, status, town and last manager visit.",
    "account_snapshot {accountId}: one account: manager, sub, schedule, status, last visits, complaints, open CW Now to-dos, At risk flag.",
    "open_complaints {accountId?, manager?}: complaints that are not Closed.",
    "not_visited {days, manager?}: active accounts with no manager visit in that many days.",
    "extra_jobs {status?: open|done, manager?, from?, to? (YYYY-MM-DD)}: extra jobs.",
    "cw_now_open {accountId?}: open CW Now to-dos for subs.",
    "pin_board {manager?}: papers on the Pin Board (in one manager's square when given; \"me\" = the person asking).",
    role === "owner" ? "sales_totals {from, to (YYYY-MM-DD)}: sales and commission totals by who sold, owner only." : "",
    "visits {accountId?, manager?, from?, to? (YYYY-MM-DD)}: manager visits, newest first. With {sub}: that sub's own visit log from the sub portal instead.",
    "supply_orders {accountId?, manager?, status?: open|all}: supply orders (sub orders and CW Now crew orders); open ones unless status all.",
    "sub_schedule {accountId? or sub?, status?: active|all}: sub schedules: which sub cleans where, days, times, how often.",
    "whos_free {weekdays (e.g. \"Monday, Thursday\"), time (e.g. \"19:00\"), minutes?, near?, miles?}: which subs are Free / Tight / Busy then (same as Sub Center → Coverage → Who's free?). Only knows accounts that have a sub schedule. When the question names a place or an account (\"near Paramus\", \"close to Acme\", \"for 12 Main St, Clifton\"), ALWAYS pass near: that account name, town or address as said; miles only if they give a distance (default 10). With near, only subs within the miles are listed, nearest first, with how far their closest active account is.",
    "sub_info {sub}: a sub: contact, status, crews, insurance (COI) date, their active accounts.",
    "cw_now_status {accountId?, manager?, status?: not-set-up|not-used|in-use|stopped}: CW Now status per account (⚪ not set up, 🟡 sent not used, 🟢 in use, 🔴 not used in 2+ service days).",
    "new_accounts {manager?}: new accounts still in the 8 setup steps: the step they are on, with whom, stuck or not.",
    "checkins {accountId?, status?: great|ok|attention|none, from?, to?}: customer check-in emails sent and the answers (default the last 60 days).",
    "portal_requests {accountId?, status?: open|done|all}: requests customers sent from the customer portal (open ones unless asked).",
    "at_risk {manager?, status?: red|yellow}: active accounts flagged At risk, with the reason.",
  ]
    .filter(Boolean)
    .join("\n");
}

const MAX_ROWS = 25;
const clip = (value: unknown, max = 120) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const isDay = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const todayNy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const MANAGER = `COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), '')`;
const LIVE = `NOT a.is_test AND a.id IS NOT NULL AND btrim(a.account_name) <> '' AND (to_jsonb(a)->>'deleted_at') IS NULL`;
const like = (value: string) => `%${value.replace(/[%_\\]/g, "\\$&")}%`;

type AccountRow = { id: string; account_name: string; status_key: string; manager: string; city: string; address: string };

/** One lookup, as text for Muse. Never throws: a failure is said in words. */
export async function runLookup(lookup: Lookup, who: { role: Role; name: string; staffId: string }): Promise<string> {
  try {
    return await lookupText(lookup, who);
  } catch (error) {
    console.error(`[ask-muse] lookup ${lookup.tool} failed:`, error instanceof Error ? error.message : error);
    return `${lookup.tool}: could not be read just now.`;
  }
}

async function lookupText(lookup: Lookup, who: { role: Role; name: string; staffId: string }): Promise<string> {
  const sql = getSql();
  const manager = clip(lookup.manager, 80).toLowerCase() === "me" ? who.name : clip(lookup.manager, 80);

  if (lookup.tool === "find_accounts") {
    const where = [LIVE];
    const params: unknown[] = [];
    const add = (clause: (slot: string) => string, value: unknown) => {
      params.push(value);
      where.push(clause(`$${params.length}`));
    };
    if (clip(lookup.name)) add((s) => `a.account_name ILIKE ${s}`, like(clip(lookup.name)));
    if (manager) add((s) => `${MANAGER} ILIKE ${s}`, like(manager));
    if (clip(lookup.status)) add((s) => `a.status_key = lower(${s})`, clip(lookup.status, 20));
    if (clip(lookup.city)) add((s) => `(a.city ILIKE ${s} OR a.address ILIKE ${s})`, like(clip(lookup.city, 60)));
    const rows = (await sql.query(
      `SELECT a.id, a.account_name, a.status_key, ${MANAGER} AS manager, a.city, a.address FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
       WHERE ${where.join(" AND ")} ORDER BY (a.status_key = 'active') DESC, lower(a.account_name) LIMIT ${MAX_ROWS + 1}`,
      params
    )) as AccountRow[];
    const visits = await lastVisitByAccount();
    const lines = rows.slice(0, MAX_ROWS).map((r) => `- ${clip(r.account_name)} (id ${r.id}) · ${r.status_key || "no status"} · manager ${r.manager || "none"} · ${clip(r.city || r.address, 60)} · last visit ${visits[r.id]?.slice(0, 10) || "none"}`);
    return `find_accounts: ${rows.length > MAX_ROWS ? `more than ${MAX_ROWS}, first ${MAX_ROWS}` : rows.length} found\n${lines.join("\n") || "(none)"}`;
  }

  if (lookup.tool === "account_snapshot") {
    const id = clip(lookup.accountId, 80);
    const rows = (await sql.query(
      `SELECT a.id, a.account_name, a.status_key, ${MANAGER} AS manager, a.city, a.address, a.frequency, a.cleaning_days, a.cleaning_time, a.service_type,
              COALESCE(NULLIF(btrim(a.subcontractor_raw), ''), a.subcontractor_id, '') AS sub, a.start_date::text AS start_date, a.monthly_revenue::text AS revenue, a.monthly_sub_pay::text AS sub_pay
       FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id WHERE ${LIVE} AND a.id = $1`,
      [id]
    )) as (AccountRow & { frequency: string; cleaning_days: string; cleaning_time: string; service_type: string; sub: string; start_date: string | null; revenue: string | null; sub_pay: string | null })[];
    const a = rows[0];
    if (!a) return `account_snapshot: no account with id ${id}.`;
    const facts = await accountFacts(id);
    return [
      `account_snapshot: ${clip(a.account_name)} (id ${a.id})`,
      `Status ${a.status_key || "none"} · manager ${a.manager || "none"} · sub ${clip(a.sub, 80) || "none"} · ${clip(a.address)} ${clip(a.city, 40)}`,
      `Service ${clip(a.service_type, 60) || "?"} · ${clip(a.frequency, 40) || "?"} · days ${clip(a.cleaning_days, 60) || "?"} ${clip(a.cleaning_time, 30)} · start ${a.start_date ?? "?"}`,
      who.role === "owner" ? `Monthly price ${a.revenue ?? "?"} · monthly sub pay ${a.sub_pay ?? "?"}` : "",
      facts ?? "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (lookup.tool === "open_complaints") {
    const params: unknown[] = [];
    const where = [`btrim(c.status) <> 'Closed'`];
    if (clip(lookup.accountId)) {
      params.push(clip(lookup.accountId, 80));
      where.push(`(c.account_ref = $${params.length} OR lower(btrim(c.account_id_raw)) = lower($${params.length}))`);
    }
    if (manager) {
      params.push(like(manager));
      where.push(`${MANAGER} ILIKE $${params.length}`);
    }
    const rows = (await sql.query(
      `SELECT c.complaint_date::text AS day, c.account_name, c.status, c.priority, c.issue, c.assigned_to FROM complaints c
       LEFT JOIN accounts a ON a.id = c.account_ref LEFT JOIN managers m ON m.id = a.manager_id
       WHERE ${where.join(" AND ")} ORDER BY c.complaint_date DESC NULLS LAST LIMIT ${MAX_ROWS}`,
      params
    )) as { day: string | null; account_name: string; status: string; priority: string; issue: string; assigned_to: string }[];
    return `open_complaints: ${rows.length}\n${rows.map((r) => `- ${r.day ?? "?"} ${clip(r.account_name, 80)} [${clip(r.status, 30)}${r.priority ? `, ${clip(r.priority, 20)}` : ""}] ${clip(r.issue, 160)}`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "not_visited") {
    const days = Math.min(365, Math.max(1, Math.round(Number(lookup.days) || 30)));
    const params: unknown[] = [];
    let filter = "";
    if (manager) {
      params.push(like(manager));
      filter = ` AND ${MANAGER} ILIKE $1`;
    }
    const rows = (await sql.query(`SELECT a.id, a.account_name, ${MANAGER} AS manager FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id WHERE ${LIVE} AND a.status_key = 'active'${filter}`, params)) as AccountRow[];
    const visits = await lastVisitByAccount();
    const cutoff = new Date(Date.parse(`${todayNy()}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    const late = rows
      .map((r) => ({ ...r, last: visits[r.id]?.slice(0, 10) ?? "" }))
      .filter((r) => !r.last || r.last < cutoff)
      .sort((x, y) => (x.last || "0").localeCompare(y.last || "0"));
    return `not_visited (no manager visit in ${days} days): ${late.length}${late.length > MAX_ROWS ? `, oldest ${MAX_ROWS} shown` : ""}\n${late.slice(0, MAX_ROWS).map((r) => `- ${clip(r.account_name)} (id ${r.id}) · manager ${r.manager || "none"} · last visit ${r.last || "never"}`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "extra_jobs") {
    const params: unknown[] = [];
    const where = ["true"];
    const status = clip(lookup.status, 10).toLowerCase();
    if (status === "open") where.push(`j.status = 'setup'`);
    if (status === "done") where.push(`j.status = 'done'`);
    if (manager) {
      params.push(like(manager));
      where.push(`j.manager ILIKE $${params.length}`);
    }
    if (isDay(lookup.from)) {
      params.push(lookup.from);
      where.push(`j.job_date >= $${params.length}::date`);
    }
    if (isDay(lookup.to)) {
      params.push(lookup.to);
      where.push(`j.job_date <= $${params.length}::date`);
    }
    const rows = (await sql.query(
      `SELECT j.job_number, j.account_name, j.job_date::text AS day, j.status, j.customer_price::text AS price, j.description, j.manager FROM extra_jobs j
       WHERE ${where.join(" AND ")} AND j.status <> 'cancelled' ORDER BY j.job_date DESC LIMIT ${MAX_ROWS}`,
      params
    )) as { job_number: string; account_name: string; day: string; status: string; price: string; description: string; manager: string }[];
    return `extra_jobs: ${rows.length}\n${rows.map((r) => `- ${r.job_number} ${r.day} ${clip(r.account_name, 80)} · ${r.status === "setup" ? "to do" : "done"} · $${r.price} · ${clip(r.manager, 40)} · ${clip(r.description, 120)}`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "cw_now_open") {
    if (!(await cwNowTasksReady())) return "cw_now_open: CW Now to-dos are not set up.";
    const tasks = await listStaffTasks({ status: "open", ...(clip(lookup.accountId) ? { accountId: clip(lookup.accountId, 80) } : {}) });
    return `cw_now_open: ${tasks.length}\n${tasks.slice(0, MAX_ROWS).map((t) => `- ${clip(t.accountName, 80)} · ${clip(t.subName, 60)} · due ${t.dueDate || "no date"}${t.urgent ? " URGENT" : ""} · ${t.status} · ${clip(t.task, 140)}`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "pin_board") {
    const [{ papers }, managers] = await Promise.all([listPapers(), listBoardManagers()]);
    const square = manager ? (manager === who.name && who.staffId ? who.staffId : managers.find((m) => m.name.toLowerCase().includes(manager.toLowerCase()))?.id ?? null) : null;
    if (manager && square === null) return `pin_board: no square for "${manager}".`;
    const nameOf = (id: string) => managers.find((m) => m.id === id)?.name ?? "shared";
    const shown = papers.filter((p) => square === null || p.square === square);
    return `pin_board: ${shown.length} papers${manager ? ` in ${manager}'s square` : ""}\n${shown.slice(0, MAX_ROWS).map((p) => `- ${clip(p.title, 120)}${p.accountName ? ` · ${clip(p.accountName, 60)}` : ""} · ${nameOf(p.square)} · pinned ${p.pinnedAt.slice(0, 10)}`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "sales_totals") {
    if (who.role !== "owner") return "sales_totals: only the owner can see sales totals.";
    const from = isDay(lookup.from) ? lookup.from : `${todayNy().slice(0, 7)}-01`;
    const to = isDay(lookup.to) ? lookup.to : todayNy();
    const rows = (await sql.query(
      `SELECT COALESCE(NULLIF(btrim(sold_by), ''), '(nobody)') AS sold_by, count(*)::int AS n, COALESCE(sum(amount_sold), 0)::text AS amount, COALESCE(sum(commission_amount), 0)::text AS commission
       FROM sales WHERE sale_date BETWEEN $1::date AND $2::date AND lower(btrim(status)) <> 'cancelled' GROUP BY 1 ORDER BY sum(amount_sold) DESC NULLS LAST LIMIT ${MAX_ROWS}`,
      [from, to]
    )) as { sold_by: string; n: number; amount: string; commission: string }[];
    return `sales_totals ${from} to ${to} (not cancelled)\n${rows.map((r) => `- ${clip(r.sold_by, 60)}: ${r.n} sales, $${Number(r.amount).toFixed(2)} sold, $${Number(r.commission).toFixed(2)} commission`).join("\n") || "(none)"}`;
  }

  if (lookup.tool === "visits") return visitsText(lookup, manager);
  if (lookup.tool === "supply_orders") return supplyOrdersText(lookup, manager);
  if (lookup.tool === "sub_schedule") return subScheduleText(lookup, manager);
  if (lookup.tool === "whos_free") return whosFreeText(lookup);
  if (lookup.tool === "sub_info") return subInfoText(lookup, who);
  if (lookup.tool === "cw_now_status") return cwNowStatusText(lookup, manager);
  if (lookup.tool === "new_accounts") return newAccountsText(manager, who);
  if (lookup.tool === "checkins") return checkinsText(lookup, manager);
  if (lookup.tool === "portal_requests") return portalRequestsText(lookup);
  if (lookup.tool === "at_risk") return atRiskText(lookup, manager);

  return `${String(lookup.tool)}: not a lookup Muse can use.`;
}

/* ---------- the lookups added Dec 2026 (all SELECT only) ---------- */

/** WHERE clauses with numbered parameters. */
function conditions(first: string[] = []) {
  const where = [...first];
  const params: unknown[] = [];
  return {
    where,
    params,
    add(clause: (slot: string) => string, value: unknown) {
      params.push(value);
      where.push(clause(`$${params.length}`));
    },
  };
}

const count = (n: number) => (n > MAX_ROWS ? `${n}, first ${MAX_ROWS} shown` : String(n));
const listed = (lines: string[]) => lines.slice(0, MAX_ROWS).join("\n") || "(none)";

async function visitsText(lookup: Lookup, manager: string): Promise<string> {
  const sql = getSql();
  const sub = clip(lookup.sub, 80);
  if (sub) {
    // The sub's own visit log (sub portal "Log a visit").
    const c = conditions([`(sv.sub_name ILIKE $1 OR sv.sub_email ILIKE $1 OR s.company_name ILIKE $1 OR s.contact_name ILIKE $1)`]);
    c.params.push(like(sub));
    if (clip(lookup.accountId)) c.add((s) => `(sv.account_ref = ${s} OR a.id = ${s})`, clip(lookup.accountId, 80));
    if (isDay(lookup.from)) c.add((s) => `sv.visit_date >= ${s}::date`, lookup.from);
    if (isDay(lookup.to)) c.add((s) => `sv.visit_date <= ${s}::date`, lookup.to);
    const rows = (await sql.query(
      `SELECT sv.visit_date::text AS day, sv.arrival_time, COALESCE(NULLIF(btrim(a.account_name), ''), sv.account_name) AS account_name,
              COALESCE(NULLIF(btrim(s.company_name), ''), NULLIF(btrim(sv.sub_name), ''), sv.sub_email) AS sub, sv.notes
       FROM subcontractor_visits sv
       LEFT JOIN accounts a ON a.id = sv.account_ref
       LEFT JOIN subcontractors s ON s.id = sv.subcontractor_id
       WHERE ${c.where.join(" AND ")} ORDER BY sv.visit_date DESC NULLS LAST LIMIT ${MAX_ROWS + 1}`,
      c.params
    )) as { day: string | null; arrival_time: string; account_name: string; sub: string; notes: string }[];
    return `visits (sub's own log, "${sub}"): ${count(rows.length)}\n${listed(rows.map((r) => `- ${r.day ?? "?"} ${clip(r.arrival_time, 20)} ${clip(r.account_name, 80)} · ${clip(r.sub, 60)}${r.notes ? ` · ${clip(r.notes, 120)}` : ""}`))}`;
  }
  const c = conditions([COUNTED_VISIT("v"), `(to_jsonb(a)->>'deleted_at') IS NULL`]);
  if (clip(lookup.accountId)) c.add((s) => `(v.account_ref = ${s} OR lower(btrim(v.account_id_raw)) = lower(${s}))`, clip(lookup.accountId, 80));
  if (manager) c.add((s) => `v.completed_by ILIKE ${s}`, like(manager));
  if (isDay(lookup.from)) c.add((s) => `v.visit_date >= ${s}::date`, lookup.from);
  if (isDay(lookup.to)) c.add((s) => `v.visit_date <= ${s}::date`, lookup.to);
  const rows = (await sql.query(
    `SELECT v.visit_date::text AS day, COALESCE(NULLIF(btrim(a.account_name), ''), v.account_name) AS account_name, v.visit_type, v.completed_by,
            v.condition_raw, v.follow_up_needed, v.follow_up_date::text AS follow_up_date, v.notes
     FROM visits v LEFT JOIN accounts a ON a.id = v.account_ref
     WHERE ${c.where.join(" AND ")} ORDER BY v.visit_date DESC NULLS LAST, v.id DESC LIMIT ${MAX_ROWS + 1}`,
    c.params
  )) as { day: string | null; account_name: string; visit_type: string; completed_by: string; condition_raw: string; follow_up_needed: string; follow_up_date: string | null; notes: string }[];
  return `visits (manager visits): ${count(rows.length)}\n${listed(
    rows.map(
      (r) =>
        `- ${r.day ?? "?"} ${clip(r.account_name, 80)} · ${clip(r.visit_type, 30) || "visit"} · by ${clip(r.completed_by, 40) || "?"}${r.condition_raw ? ` · condition ${clip(r.condition_raw, 20)}` : ""}${
          /^y/i.test(r.follow_up_needed) ? ` · follow-up${r.follow_up_date ? ` ${r.follow_up_date}` : ""}` : ""
        }${r.notes ? ` · ${clip(r.notes, 120)}` : ""}`
    )
  )}`;
}

async function supplyOrdersText(lookup: Lookup, manager: string): Promise<string> {
  const sql = getSql();
  const all = clip(lookup.status, 10).toLowerCase() === "all";
  const c = conditions(all ? [] : ["g.open"]);
  if (clip(lookup.accountId)) c.add((s) => `g.account_id = ${s}`, clip(lookup.accountId, 80));
  if (manager) c.add((s) => `g.manager ILIKE ${s}`, like(manager));
  const groups = `
    SELECT account_name, account_id, manager, items, subcontractor AS who, since, open, 'sub' AS source FROM (${await subOrderGroups()}) sub_groups
    UNION ALL
    SELECT COALESCE(btrim(a.account_name), ''), COALESCE(o.crew_link_account_id, ''), COALESCE(NULLIF(btrim(m.name), ''), btrim(a.manager_raw), ''),
           (SELECT string_agg(sl.qty::text || ' ' || si.name, ', ' ORDER BY si.name) FROM supply_order_lines sl JOIN supply_items si ON si.id = sl.item_id WHERE sl.order_id = o.id)
             || CASE WHEN COALESCE(btrim(o.other_items), '') <> '' THEN ' + ' || btrim(o.other_items) ELSE '' END,
           COALESCE(o.reporter_name, ''), o.created_at, o.status IN ('new', 'ordered'), 'crew'
    FROM supply_orders o
    LEFT JOIN accounts a ON a.id = o.crew_link_account_id
    LEFT JOIN managers m ON m.id = a.manager_id
    WHERE o.crew_link_account_id IS NOT NULL AND (to_jsonb(a)->>'deleted_at') IS NULL`;
  const rows = (await sql.query(
    `SELECT g.* FROM (${groups}) g WHERE ${c.where.join(" AND ") || "true"} ORDER BY g.since DESC NULLS LAST LIMIT ${MAX_ROWS + 1}`,
    c.params
  )) as { account_name: string; manager: string; items: string | null; who: string; since: string | Date | null; open: boolean; source: string }[];
  const day = (value: string | Date | null) => (value ? officeDay(value instanceof Date ? value : new Date(value)) : "?");
  return `supply_orders (${all ? "open and closed" : "open"}): ${count(rows.length)}\n${listed(
    rows.map((r) => `- ${day(r.since)} ${clip(r.account_name, 80) || "?"} · ${r.source === "crew" ? "CW Now crew" : "sub"} ${clip(r.who, 50)} · manager ${clip(r.manager, 40) || "none"}${all ? ` · ${r.open ? "open" : "closed"}` : ""} · ${clip(r.items, 160) || "(no items)"}`)
  )}`;
}

async function subScheduleText(lookup: Lookup, manager: string): Promise<string> {
  const accountId = clip(lookup.accountId, 80);
  const sub = clip(lookup.sub, 80);
  if (!accountId && !sub && !manager) return "sub_schedule: give an account (accountId) or a sub's name.";
  const all = clip(lookup.status, 10).toLowerCase() === "all";
  const c = conditions(["(to_jsonb(a)->>'deleted_at') IS NULL"]);
  if (!all) c.where.push(`lower(btrim(ss.status)) = 'active'`);
  if (accountId) c.add((s) => `(a.id = ${s} OR btrim(ss.account_id) = ${s})`, accountId);
  if (sub) c.add((s) => `(s.company_name ILIKE ${s} OR s.contact_name ILIKE ${s} OR ss.sub_id_raw ILIKE ${s})`, like(sub));
  if (manager) c.add((s) => `${MANAGER} ILIKE ${s}`, like(manager));
  const rows = (await getSql().query(
    `SELECT COALESCE(NULLIF(btrim(a.account_name), ''), ss.account_id) AS account_name, COALESCE(NULLIF(btrim(s.company_name), ''), NULLIF(btrim(s.contact_name), ''), ss.sub_id_raw) AS sub,
            ss.day_of_week, ss.frequency, ss.monthly_occurrence, ss.time_window, ss.schedule_type, to_char(ss.start_time, 'HH24:MI') AS start_time,
            to_char(ss.window_start, 'HH24:MI') AS window_start, to_char(ss.window_end, 'HH24:MI') AS window_end, ss.minutes_on_site,
            ss.effective_start::text AS effective_start, ss.effective_end::text AS effective_end, ss.status
     FROM sub_schedules ss
     LEFT JOIN accounts a ON a.id = COALESCE(ss.account_ref, NULLIF(btrim(ss.account_id), ''))
     LEFT JOIN managers m ON m.id = a.manager_id
     LEFT JOIN subcontractors s ON s.id = ss.subcontractor_id
     WHERE ${c.where.join(" AND ")} ORDER BY lower(a.account_name), ss.day_of_week LIMIT ${MAX_ROWS + 1}`,
    c.params
  )) as {
    account_name: string;
    sub: string;
    day_of_week: string;
    frequency: string;
    monthly_occurrence: string;
    time_window: string;
    schedule_type: string;
    start_time: string | null;
    window_start: string | null;
    window_end: string | null;
    minutes_on_site: number | null;
    effective_start: string | null;
    effective_end: string | null;
    status: string;
  }[];
  const when = (r: (typeof rows)[number]) =>
    r.schedule_type === "appointment" && r.start_time ? `at ${r.start_time}` : r.window_start && r.window_end ? `${r.window_start}-${r.window_end}` : clip(r.time_window, 30) || "no time";
  return `sub_schedule (${all ? "all" : "active"}): ${count(rows.length)}\n${listed(
    rows.map(
      (r) =>
        `- ${clip(r.account_name, 80)} · ${clip(r.sub, 60) || "no sub"} · ${clip(r.day_of_week, 40) || "?"} ${when(r)}${r.minutes_on_site ? ` (${r.minutes_on_site} min)` : ""} · ${clip(r.frequency, 30) || "?"}${
          r.monthly_occurrence ? ` ${clip(r.monthly_occurrence, 30)}` : ""
        } · from ${r.effective_start ?? "?"}${r.effective_end ? ` to ${r.effective_end}` : ""}${all ? ` · ${clip(r.status, 20)}` : ""}`
    )
  )}`;
}

/** "7 pm", "7:30pm", "19" → minutes after midnight (parseClock takes only "19:00"). */
function spokenClock(text: string): number | null {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?$/i.exec(text.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  const half = match[3]?.toLowerCase();
  if (half) {
    if (hours < 1 || hours > 12) return null;
    if (half === "p" && hours < 12) hours += 12;
    if (half === "a" && hours === 12) hours = 0;
  }
  return hours > 23 || minutes > 59 ? null : hours * 60 + minutes;
}

async function whosFreeText(lookup: Lookup): Promise<string> {
  const asked = clip(lookup.weekdays, 120).toLowerCase();
  const days = WEEK_ORDER.filter((day) => asked.includes(day.toLowerCase()) || asked.split(/[^a-z]+/).includes(day.toLowerCase().slice(0, 3)));
  const start = parseClock(clip(lookup.time, 20)) ?? spokenClock(clip(lookup.time, 20));
  if (days.length === 0) return "whos_free: which weekdays? (e.g. Monday, Thursday)";
  if (start === null) return "whos_free: what start time? (e.g. 19:00)";
  const minutes = clampMinutesOnSite(Number(lookup.minutes) > 0 ? Number(lookup.minutes) : 60);
  const nearText = clip(lookup.near, 120);
  const place = nearText ? await nearPoint(nearText) : null;
  if (place && "error" in place) return `whos_free: ${place.error}`;
  const [subs, eveningEnds] = await Promise.all([loadAvailabilitySubs(), getEveningEnds()]);
  const results = checkAll(subs, { days, start, minutes, point: place ? place.point : null }, dayToDate(officeDay()), eveningEnds);
  if (place) return nearbyText(results, place.label, Number(lookup.miles), `${days.join(", ")} at ${toClock(start)} for ${minutes} min`);
  const order = { free: 0, tight: 1, busy: 2 } as const;
  const sorted = results.sort((a, b) => (a.scheduled === 0 ? 1 : 0) - (b.scheduled === 0 ? 1 : 0) || order[a.status] - order[b.status] || a.name.localeCompare(b.name));
  const label = { free: "Free", tight: "Tight", busy: "Busy" } as const;
  return `whos_free ${days.join(", ")} at ${toClock(start)} for ${minutes} min (next weeks checked; no miles): ${count(sorted.length)} subs
${listed(
  sorted.map(
    (r) =>
      `- ${clip(r.name, 60)}${r.contactName && r.contactName !== r.name ? ` (${clip(r.contactName, 40)})` : ""} · ${r.scheduled === 0 ? "no schedule info" : label[r.status]} · crews ${r.crews}${
        r.days.length > 1 ? ` · ${r.days.map((d) => `${d.weekday.slice(0, 3)} ${label[d.status]}`).join(", ")}` : ""
      }${r.unscheduled ? ` · ${r.unscheduled} accounts with no schedule (not counted)` : ""}`
  )
)}`;
}

/**
 * whos_free with "near": the Add Account / Coverage rule (lib/availability.ts):
 * a sub's distance is from the place to the sub's closest active account with
 * a map spot (checkAll). Within the radius nearest first; nobody free there:
 * the nearest free subs beyond it.
 */
function nearbyText(results: SubAvailability[], label: string, milesAsked: number, when: string): string {
  const radius = Number.isFinite(milesAsked) && milesAsked > 0 ? Math.min(milesAsked, 100) : NEARBY_MILES;
  const miles = (r: SubAvailability) => r.distanceMiles ?? Infinity;
  const measured = results.filter((r) => r.distanceMiles !== null).sort((a, b) => miles(a) - miles(b) || a.name.localeCompare(b.name));
  const unplaced = results.length - measured.length;
  const within = measured.filter((r) => miles(r) <= radius);
  const isFree = (r: SubAvailability) => roomOf(r) === "room";
  const word = (r: SubAvailability) => (roomOf(r) === "room" ? "Free" : ROOM_WORDS[roomOf(r)]);
  const line = (r: SubAvailability) =>
    `- ${clip(r.name, 60)}${r.contactName && r.contactName !== r.name ? ` (${clip(r.contactName, 40)})` : ""} — ${word(r)} — ${(r.distanceMiles ?? 0).toFixed(1)} mi${
      r.nearestAccountName ? ` (from their account ${clip(r.nearestAccountName, 60)})` : ""
    }${r.days.length > 1 ? ` · ${r.days.map((d) => `${d.weekday.slice(0, 3)} ${d.status === "free" ? "Free" : d.status === "tight" ? "Tight" : "Busy"}`).join(", ")}` : ""}`;
  const head = `whos_free ${when}, near ${label}, within ${radius} mi (miles = to the sub's closest active account; next weeks checked): ${count(within.length)} subs`;
  const parts = [head, listed(within.map(line))];
  if (!within.some(isFree)) {
    const beyond = measured.filter((r) => miles(r) > radius && isFree(r)).slice(0, CLOSEST_FALLBACK);
    parts.push(
      beyond.length
        ? `Nobody is free within ${radius} mi. Nearest free subs beyond it:\n${beyond.map(line).join("\n")}`
        : `Nobody is free within ${radius} mi, and no free sub farther out either.`
    );
  }
  if (unplaced) parts.push(`(${unplaced} subs have no active account with a map spot, so no miles: not listed.)`);
  return parts.join("\n");
}

type NearAccount = { id: string; account_name: string; address: string | null; city: string | null; latitude: number | null; longitude: number | null };

/** "near": an account (by name), else a town or address (geocode cache, then Google, then cached). */
async function nearPoint(text: string): Promise<{ point: Point; label: string } | { error: string }> {
  const sql = getSql();
  const [accounts, towns] = (await Promise.all([
    sql.query(
      `SELECT a.id, a.account_name, a.address, a.city, a.latitude, a.longitude FROM accounts a
       WHERE ${LIVE} AND a.account_name ILIKE $1
       ORDER BY (lower(btrim(a.account_name)) = lower($2)) DESC, (a.status_key = 'active') DESC, length(a.account_name), a.account_name LIMIT 6`,
      [like(text), text]
    ),
    sql.query(
      `SELECT count(*)::int AS n, avg(a.latitude)::float8 AS lat, avg(a.longitude)::float8 AS lng FROM accounts a
       WHERE ${LIVE} AND lower(btrim(a.city)) = lower($1) AND a.latitude IS NOT NULL AND a.longitude IS NOT NULL`,
      [text]
    ),
  ])) as [NearAccount[], { n: number; lat: number | null; lng: number | null }[]];
  const isTown = (towns[0]?.n ?? 0) > 0;
  const exact = accounts.find((a) => a.account_name.trim().toLowerCase() === text.toLowerCase());
  const account = exact ?? (!isTown && accounts.length === 1 ? accounts[0] : null);

  if (account) {
    const label = `the account ${clip(account.account_name, 80)}`;
    if (account.latitude !== null && account.longitude !== null) return { point: { lat: Number(account.latitude), lng: Number(account.longitude) }, label };
    const address = [account.address, account.city].map((part) => clip(part, 120)).filter(Boolean).join(", ");
    const point = address ? await geocodeCached(address) : null;
    return point ? { point, label } : { error: `${clip(account.account_name, 80)} has no map spot or address to measure from.` };
  }

  // A plain town name ("Paramus"): the office works in New Jersey.
  const query = /[,\d]/.test(text) ? text : `${text}, NJ`;
  const point = await geocodeCached(query);
  if (point) return { point, label: query };
  // Google could not be asked or found nothing: the middle of our own accounts in that town.
  const town = towns[0];
  if (isTown && town.lat !== null && town.lng !== null) return { point: { lat: Number(town.lat), lng: Number(town.lng) }, label: `${clip(text, 60)} (middle of our ${town.n} accounts there)` };
  if (accounts.length > 1) return { error: `which account or place? Several accounts match "${text}": ${accounts.map((a) => clip(a.account_name, 60)).join("; ")}.` };
  return { error: `could not find the place "${text}". Try a town with its state, or a full address.` };
}

async function geocodeCached(address: string): Promise<Point | null> {
  const cached = await getGeocodeCacheEntry(address);
  if (cached) return { lat: cached.latitude, lng: cached.longitude };
  const found = await geocodeAddress(address);
  if (!found.ok) return null;
  await appendGeocodeCacheEntry(address, found.latitude, found.longitude);
  return { lat: found.latitude, lng: found.longitude };
}

async function subInfoText(lookup: Lookup, who: { role: Role }): Promise<string> {
  const sub = clip(lookup.sub ?? lookup.name, 80);
  if (!sub) return "sub_info: which sub? Give a company or contact name.";
  const sql = getSql();
  const rows = (await sql.query(
    `SELECT s.id, s.company_name, s.contact_name, s.phone, s.email, s.status, s.areas_serviced, s.crews, s.language,
            (SELECT count(*)::int FROM accounts a WHERE a.subcontractor_id = s.id AND a.status_key = 'active' AND ${LIVE}) AS active_accounts,
            (SELECT string_agg(btrim(a.account_name), ', ' ORDER BY a.account_name) FROM (SELECT a.account_name FROM accounts a WHERE a.subcontractor_id = s.id AND a.status_key = 'active' AND ${LIVE} ORDER BY a.account_name LIMIT 15) a) AS account_names,
            (SELECT COALESCE(sum(a.monthly_sub_pay), 0)::text FROM accounts a WHERE a.subcontractor_id = s.id AND a.status_key = 'active' AND ${LIVE}) AS sub_pay
     FROM subcontractors s
     WHERE s.company_name ILIKE $1 OR s.contact_name ILIKE $1
     ORDER BY (lower(btrim(s.status)) = 'active') DESC, lower(s.company_name) LIMIT 5`,
    [like(sub)]
  )) as { id: string; company_name: string; contact_name: string; phone: string; email: string; status: string; areas_serviced: string; crews: number | null; language: string | null; active_accounts: number; account_names: string | null; sub_pay: string }[];
  if (rows.length === 0) return `sub_info: no sub named like "${sub}".`;
  const insurance = await listSubInsurance().catch(() => []);
  return `sub_info: ${rows.length} found\n${rows
    .map((s) => {
      const coi = insurance.find((i) => i.subId === s.id || i.keys.includes(s.id.toLowerCase()));
      return [
        `- ${clip(s.company_name, 80) || clip(s.contact_name, 80)} (contact ${clip(s.contact_name, 60) || "?"}) · status ${clip(s.status, 20) || "none"} · crews ${s.crews ?? "?"} · language ${s.language ?? "en"}`,
        `  Phone ${clip(s.phone, 30) || "none"} · email ${clip(s.email, 80) || "none"} · areas ${clip(s.areas_serviced, 100) || "?"}`,
        `  Insurance (COI): ${coi ? (coi.expiresOn ? `expires ${coi.expiresOn}${coi.daysLeft !== null && coi.daysLeft < 0 ? " (EXPIRED)" : coi.daysLeft !== null && coi.daysLeft <= 30 ? ` (${coi.daysLeft} days left)` : ""}` : "no date on file") : "not found"}`,
        `  Active accounts: ${s.active_accounts}${s.account_names ? ` (${clip(s.account_names, 600)}${s.active_accounts > 15 ? ", …" : ""})` : ""}`,
        who.role === "owner" ? `  Monthly sub pay on active accounts: $${Number(s.sub_pay).toFixed(2)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n")}`;
}

const USAGE_ASKED: Record<string, CrewUsage> = { "not-set-up": "notSetUp", "not-used": "notUsedYet", "in-use": "inUse", stopped: "stopped" };

async function cwNowStatusText(lookup: Lookup, manager: string): Promise<string> {
  const response = await crewLinkAccounts();
  const data = (await response.json()) as { success?: boolean; accounts?: { accountId: string; accountName: string; status: string; manager: string; usage: CrewUsage; missedDays: number; lastSubmittedAt: string | null; crewCount: number }[] };
  if (!data.success || !data.accounts) return "cw_now_status: could not be read just now.";
  const id = clip(lookup.accountId, 80);
  const usage = USAGE_ASKED[clip(lookup.status, 20).toLowerCase()];
  const active = data.accounts.filter((a) => (id ? a.accountId === id : /^active$/i.test(a.status.trim())));
  const shown = active.filter((a) => (!manager || a.manager.toLowerCase().includes(manager.toLowerCase())) && (!usage || a.usage === usage));
  const totals = (Object.keys(CREW_USAGE) as CrewUsage[]).map((key) => `${CREW_USAGE[key].dot} ${CREW_USAGE[key].label} ${shown.filter((a) => a.usage === key).length}`).join(" · ");
  return `cw_now_status (${id ? "one account" : "active accounts"}${manager ? `, manager ${manager}` : ""}): ${shown.length} · ${totals}\n${listed(
    shown
      .sort((a, b) => b.missedDays - a.missedDays || a.accountName.localeCompare(b.accountName))
      .map(
        (a) =>
          `- ${clip(a.accountName, 80)} (id ${a.accountId}) · ${CREW_USAGE[a.usage].dot} ${CREW_USAGE[a.usage].label}${a.usage === "stopped" ? ` (${a.missedDays} service days missed)` : ""} · last checklist ${a.lastSubmittedAt ? officeDay(a.lastSubmittedAt) : "never"} · crew people ${a.crewCount} · manager ${clip(a.manager, 40) || "none"}`
      )
  )}`;
}

async function newAccountsText(manager: string, who: { name: string }): Promise<string> {
  if (!(await flowsReady())) return "new_accounts: the new-account steps are not set up here.";
  const flows = (await listOpenFlows(who.name)).filter((f) => !manager || f.manager.toLowerCase().includes(manager.toLowerCase()));
  return `new_accounts (still in the 8 steps, oldest first): ${count(flows.length)}\n${listed(
    flows.map(
      (f) =>
        `- ${clip(f.accountName, 80)} (id ${f.accountId}) · step ${f.view.index + 1} of 8: ${clip(f.view.now, 80)}${f.view.red ? " · STUCK (no progress 2+ business days)" : ""}${f.view.dueDate ? ` · due ${f.view.dueDate}` : ""} · manager ${clip(f.manager, 40) || "none"}${
          f.view.stuckNote ? ` · note: ${clip(f.view.stuckNote, 100)}` : ""
        }`
    )
  )}`;
}

const ANSWER_LABEL: Record<string, string> = { great: "Great", up: "Great", ok: "OK", attention: "Needs attention", down: "Needs attention", "": "no answer" };

async function checkinsText(lookup: Lookup, manager: string): Promise<string> {
  const from = isDay(lookup.from) ? lookup.from! : new Date(Date.parse(`${todayNy()}T12:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10);
  const to = isDay(lookup.to) ? lookup.to! : todayNy();
  const c = conditions([`ci.status = 'sent'`, `(ci.sent_at AT TIME ZONE 'America/New_York')::date BETWEEN $1::date AND $2::date`]);
  c.params.push(from, to);
  if (clip(lookup.accountId)) c.add((s) => `ci.account_id = ${s}`, clip(lookup.accountId, 80));
  if (manager) c.add((s) => `(ci.manager_name ILIKE ${s} OR ${MANAGER} ILIKE ${s})`, like(manager));
  const status = clip(lookup.status, 20).toLowerCase();
  if (status === "great") c.where.push(`ci.answer IN ('great', 'up')`);
  if (status === "ok") c.where.push(`ci.answer = 'ok'`);
  if (status === "attention") c.where.push(`ci.answer IN ('attention', 'down')`);
  if (status === "none") c.where.push(`ci.answer = ''`);
  const rows = (await getSql().query(
    `SELECT (ci.sent_at AT TIME ZONE 'America/New_York')::date::text AS sent_day, (ci.answered_at AT TIME ZONE 'America/New_York')::date::text AS answered_day,
            COALESCE(btrim(a.account_name), ci.account_id) AS account_name, ci.answer, ci.comment, ci.opened_at IS NOT NULL AS viewed,
            COALESCE(NULLIF(btrim(ci.manager_name), ''), ${MANAGER}) AS manager
     FROM customer_checkins ci
     LEFT JOIN accounts a ON a.id = ci.account_id
     LEFT JOIN managers m ON m.id = a.manager_id
     WHERE ${c.where.join(" AND ")} ORDER BY ci.sent_at DESC LIMIT 200`,
    c.params
  )) as { sent_day: string; answered_day: string | null; account_name: string; answer: string; comment: string; viewed: boolean; manager: string }[];
  const tally = ["Great", "OK", "Needs attention", "no answer"].map((label) => `${label} ${rows.filter((r) => (ANSWER_LABEL[r.answer] ?? r.answer) === label).length}`).join(" · ");
  return `checkins sent ${from} to ${to}: ${rows.length}${rows.length === 200 ? "+" : ""} · ${tally}\n${listed(
    rows.map(
      (r) =>
        `- sent ${r.sent_day} ${clip(r.account_name, 80)} · ${ANSWER_LABEL[r.answer] ?? r.answer}${r.answered_day ? ` (${r.answered_day})` : r.viewed ? " (viewed)" : ""} · manager ${clip(r.manager, 40) || "none"}${r.comment ? ` · "${clip(r.comment, 140)}"` : ""}`
    )
  )}`;
}

const PORTAL_KIND: Record<string, string> = {
  "portal-complaints": "Problem",
  "portal-service-requests": "Service request",
  "portal-date-changes": "Date change",
  "portal-billing-requests": "Billing",
};

async function portalRequestsText(lookup: Lookup): Promise<string> {
  const status = clip(lookup.status, 10).toLowerCase();
  const done = `lower(btrim(r.status)) IN ('resolved', 'closed', 'done', 'completed')`;
  const c = conditions(status === "all" ? [] : [status === "done" ? done : `NOT ${done}`]);
  if (clip(lookup.accountId)) c.add((s) => `(r.account_ref = ${s} OR btrim(r.account_id_raw) = ${s})`, clip(lookup.accountId, 80));
  const rows = (await getSql().query(
    `SELECT r.tab, COALESCE(NULLIF(btrim(a.account_name), ''), r.account_name) AS account_name, COALESCE(r.submitted_date::text, r.submitted_date_raw) AS day,
            r.field_1, r.field_2, r.field_3, r.status
     FROM portal_requests r LEFT JOIN accounts a ON a.id = r.account_ref
     WHERE ${c.where.join(" AND ") || "true"} ORDER BY r.created_at DESC, r.id DESC LIMIT ${MAX_ROWS + 1}`,
    c.params
  )) as { tab: string; account_name: string; day: string; field_1: string; field_2: string; field_3: string; status: string }[];
  const summary = (r: (typeof rows)[number]) =>
    r.tab === "portal-date-changes" ? `${clip(r.field_1, 30)} → ${clip(r.field_2, 30)}${r.field_3 ? ` (${clip(r.field_3, 80)})` : ""}` : [clip(r.field_1, 60), clip(r.field_2, 140)].filter(Boolean).join(": ");
  return `portal_requests (${status === "all" ? "all" : status === "done" ? "done" : "open"}): ${count(rows.length)}\n${listed(
    rows.map((r) => `- ${clip(r.day, 20) || "?"} ${clip(r.account_name, 80)} · ${PORTAL_KIND[r.tab] ?? r.tab} · ${clip(r.status, 20) || "New"} · ${summary(r)}`)
  )}`;
}

async function atRiskText(lookup: Lookup, manager: string): Promise<string> {
  const level = clip(lookup.status, 10).toLowerCase();
  const flags = [...(await accountRiskFlags()).values()]
    .filter((f) => f.level !== "green" && (level !== "red" || f.level === "red") && (level !== "yellow" || f.level === "yellow"))
    .filter((f) => !manager || f.manager.toLowerCase().includes(manager.toLowerCase()))
    .sort((a, b) => (a.level === b.level ? a.accountName.localeCompare(b.accountName) : a.level === "red" ? -1 : 1));
  const red = flags.filter((f) => f.level === "red").length;
  return `at_risk (active accounts${manager ? `, manager ${manager}` : ""}): ${flags.length} · red ${red} · yellow ${flags.length - red}\n${listed(
    flags.map((f) => `- ${clip(f.accountName, 80) || "(no name)"} (id ${f.accountId}) · ${f.level.toUpperCase()} · ${clip(f.reason, 160)} · manager ${clip(f.manager, 40) || "none"}`)
  )}`;
}

/** An account's id + name + manager square, for actions (null when it does not exist). */
export async function accountForAction(accountId: string): Promise<{ id: string; name: string; manager: string } | null> {
  const rows = (await getSql().query(`SELECT a.id, a.account_name, ${MANAGER} AS manager FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id WHERE ${LIVE} AND a.id = $1`, [accountId])) as {
    id: string;
    account_name: string;
    manager: string;
  }[];
  return rows[0] ? { id: rows[0].id, name: rows[0].account_name.trim(), manager: rows[0].manager } : null;
}
