// Ask Muse's data lookups. Server only. READ ONLY: every function here is a
// SELECT (or a read helper that is one). Muse never writes SQL: it can only
// ask for one of these by name, with a few simple values, and the server runs
// it with the person's own login.
//
// Permissions: the same as the app. Managers and the owner both see every
// account (as on the Accounts pages). Owner only, as in the app: sales and
// commission totals, and an account's monthly price and sub pay.
//
// Each answer is short text (at most 25 rows) that goes back to Muse.

import { getSql } from "@/lib/db";
import { accountFacts } from "@/lib/museAccountSummary";
import { lastVisitByAccount } from "@/lib/pg/visits";
import { cwNowTasksReady, listStaffTasks } from "@/lib/pg/cw-now-tasks";
import { listBoardManagers, listPapers } from "@/lib/pg/board";

export type Role = "manager" | "owner";

export const LOOKUPS = ["find_accounts", "account_snapshot", "open_complaints", "not_visited", "extra_jobs", "cw_now_open", "pin_board", "sales_totals"] as const;
export type LookupName = (typeof LOOKUPS)[number];

export type Lookup = { tool: LookupName; accountId?: string; name?: string; manager?: string; status?: string; city?: string; days?: number; from?: string; to?: string };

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

  return `${String(lookup.tool)}: not a lookup Muse can use.`;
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
