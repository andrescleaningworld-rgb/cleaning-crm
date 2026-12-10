// Ask Claude's "look up anything" tool: one SELECT, run on a READ-ONLY
// Postgres login. Server only.
//
// Two logins, made once in Neon (docs/ask-claude-setup.md has the SQL):
//   DATABASE_READONLY_URL          crm_reader_owner: every table except the
//                                  secret ones, every column except secrets.
//   DATABASE_READONLY_MANAGER_URL  crm_reader_manager: the same, minus every
//                                  money column (prices, sub pay, sales,
//                                  commission, costs): money is owner only,
//                                  as on the pages. Postgres itself refuses
//                                  those columns, so no trick in the query
//                                  (SELECT *, row_to_json, …) gets round it.
// Not set = that person has no SQL tool (the named lookups still work).
//
// Every query: one statement, SELECT or WITH only; inside a READ ONLY
// transaction; statement_timeout 8 s; time zone America/New_York (so
// current_date / now() are New York's); at most MAX_ROWS rows back; long
// answers cut. Secret tables are refused here too (belt and braces: the
// logins have no rights on them anyway).
//
// A Vercel Preview never runs it against the production database (the same
// rule as lib/db.ts).

import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { isProductionDatabase } from "@/lib/db";
import type { Role } from "@/lib/pg/ask-muse";

export const MAX_ROWS = 200;
const MAX_CHARS = 24_000;
const TIMEOUT = "8s";

/** Tables that hold passwords, login links, tokens or keys: never read, whatever the login allows. */
export const BLOCKED_TABLES = [
  "manager_accounts",
  "portal_users",
  "portal_tokens",
  "portal_access",
  "board_tv_links",
  "markate_connection",
  "bouncie_connection",
  "assistant_access",
  "sub_setup_links",
  "sub_pins",
  "schema_migrations",
  "migration_runs",
  "migration_issues",
  "migration_overrides",
];

/** Column names that are secrets wherever they are (the setup SQL leaves them out of both logins). */
export const SECRET_COLUMN = /(password|token|secret|_enc$|_hash$|api_key)/i;

const clients = new Map<string, NeonQueryFunction<false, false>>();

function urlFor(role: Role): string {
  const owner = process.env.DATABASE_READONLY_URL?.trim() ?? "";
  const manager = process.env.DATABASE_READONLY_MANAGER_URL?.trim() ?? "";
  const url = role === "owner" ? owner : manager;
  if (!url) return "";
  if (process.env.VERCEL_ENV === "preview" && isProductionDatabase(url)) return "";
  return url;
}

/** This person can use the SQL tool (their read-only login is set up). */
export const canQuery = (role: Role) => urlFor(role) !== "";

function client(role: Role): NeonQueryFunction<false, false> | null {
  const url = urlFor(role);
  if (!url) return null;
  let sql = clients.get(url);
  if (!sql) {
    sql = neon(url);
    clients.set(url, sql);
  }
  return sql;
}

/** Why a query is refused before it is sent; "" = fine. */
export function queryProblem(text: string): string {
  const query = text.trim().replace(/;+\s*$/, "");
  if (!query) return "Empty query.";
  if (query.length > 8000) return "Query too long.";
  if (/--|\/\*/.test(query)) return "No comments in the query.";
  if (query.includes(";")) return "One statement only (no semicolons).";
  if (!/^(select|with)\b/i.test(query)) return "Only SELECT (or WITH … SELECT) queries.";
  const lower = query.toLowerCase();
  const blocked = BLOCKED_TABLES.find((table) => new RegExp(`\\b${table}\\b`).test(lower));
  if (blocked) return `The table ${blocked} holds logins or keys and can't be read.`;
  if (/\b(pg_authid|pg_shadow|pg_user_mapping|pg_read_file|pg_read_binary_file|pg_ls_dir|lo_import|lo_export|dblink|pg_sleep)\b/.test(lower)) return "That system function or table can't be used.";
  return "";
}

export type QueryResult = { ok: true; text: string; rows: number } | { ok: false; error: string };

/** Runs one read-only query as this person's role. Never throws. */
export async function runReadQuery(text: string, role: Role): Promise<QueryResult> {
  const problem = queryProblem(text);
  if (problem) return { ok: false, error: problem };
  const sql = client(role);
  if (!sql) return { ok: false, error: "The database search isn't set up for this login. Use the lookups instead." };
  const query = text.trim().replace(/;+\s*$/, "");
  try {
    const results = (await sql.transaction(
      [sql.query(`SET LOCAL statement_timeout = '${TIMEOUT}'`), sql.query(`SET LOCAL TIME ZONE 'America/New_York'`), sql.query(`SELECT * FROM (${query}) AS answer LIMIT ${MAX_ROWS + 1}`)],
      { readOnly: true }
    )) as unknown[][];
    const rows = (results[2] ?? []) as Record<string, unknown>[];
    const more = rows.length > MAX_ROWS;
    const shown = rows.slice(0, MAX_ROWS).map((row) => {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) if (!SECRET_COLUMN.test(key)) out[key] = value instanceof Date ? value.toISOString() : value;
      return out;
    });
    let body = JSON.stringify(shown);
    let cut = false;
    if (body.length > MAX_CHARS) {
      body = body.slice(0, MAX_CHARS);
      cut = true;
    }
    const note = `${shown.length} row${shown.length === 1 ? "" : "s"}${more ? ` (more exist: only the first ${MAX_ROWS}; use COUNT or a tighter WHERE)` : ""}${cut ? " (answer cut short: select fewer columns)" : ""}`;
    return { ok: true, text: `${note}\n${body}`, rows: shown.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.slice(0, 400) };
  }
}

/* ---------- the table guide ---------- */

const guides = new Map<string, { at: number; text: string }>();
const GUIDE_HOURS = 6;

/**
 * Every table and column this person's login can read (information_schema
 * shows only those), as compact lines: "table (≈rows): col type, col type…".
 * Made from the live database, so it follows every migration by itself.
 * Kept for a few hours per login (it is part of Claude's cached instructions).
 */
export async function tableGuide(role: Role): Promise<string> {
  const url = urlFor(role);
  const sql = client(role);
  if (!url || !sql) return "";
  const kept = guides.get(url);
  if (kept && Date.now() - kept.at < GUIDE_HOURS * 3_600_000) return kept.text;
  try {
    const columns = (await sql.query(
      `SELECT c.table_name, c.column_name, c.data_type
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type IN ('BASE TABLE', 'VIEW')
        ORDER BY c.table_name, c.ordinal_position`
    )) as { table_name: string; column_name: string; data_type: string }[];
    const sizes = (await sql.query(
      `SELECT relname AS table_name, GREATEST(reltuples, 0)::bigint AS rows FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`
    )) as { table_name: string; rows: number }[];
    const size = new Map(sizes.map((row) => [row.table_name, Number(row.rows)]));
    const short = (type: string) =>
      ({ "character varying": "text", "timestamp with time zone": "timestamptz", "timestamp without time zone": "timestamp", "double precision": "float", "boolean": "bool", "integer": "int" })[type] ?? type;
    // Rounded (≈1 figure), so the guide stays the same from day to day and Claude's cached instructions are reused.
    const approx = (n: number) => (n < 10 ? "<10" : `≈${Number(n.toPrecision(1)).toLocaleString("en-US")}`);
    const byTable = new Map<string, string[]>();
    for (const col of columns) {
      if (BLOCKED_TABLES.includes(col.table_name) || SECRET_COLUMN.test(col.column_name)) continue;
      const list = byTable.get(col.table_name) ?? [];
      list.push(`${col.column_name} ${short(col.data_type)}`);
      byTable.set(col.table_name, list);
    }
    const text = [...byTable.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([table, cols]) => `${table}${size.has(table) ? ` (${approx(size.get(table) ?? 0)} rows)` : ""}: ${cols.join(", ")}`)
      .join("\n");
    guides.set(url, { at: Date.now(), text });
    return text;
  } catch (error) {
    console.error("[claude] table guide:", error instanceof Error ? error.message : error);
    return "";
  }
}
