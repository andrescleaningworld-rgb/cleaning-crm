// Runs db/readonly-grants.sql (the Personal Assistant's read-only logins:
// what they may read) on the database a migration run just changed. Called at
// the end of scripts/migrate/apply.mjs and apply-production.mts when at least
// one migration was applied, so new tables and columns become readable with
// nothing to remember. Importing this file does nothing by itself.
//
// The SQL skips a login that does not exist (practice database, or before the
// setup in docs/ask-claude-setup.md). A failure here never undoes a migration:
// it is reported, and the run ends with exit code 1.

import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./env.mjs";

export const READONLY_GRANTS_FILE = path.join(REPO_ROOT, "db", "readonly-grants.sql");

/** `sql`: a neon() query function. Returns true when the grants ran. */
export async function applyReadonlyGrants(sql) {
  try {
    const text = fs.readFileSync(READONLY_GRANTS_FILE, "utf8").replace(/\r\n/g, "\n");
    const logins = await sql.query(`SELECT rolname FROM pg_roles WHERE rolname IN ('crm_reader_owner', 'crm_reader_manager') ORDER BY rolname`);
    await sql.query(text);
    const names = logins.map((row) => row.rolname);
    console.log(names.length ? `GRANTS   read-only logins brought up to date: ${names.join(", ")}` : "grants   no read-only logins on this database yet: nothing to do");
    return true;
  } catch (error) {
    console.error(`GRANTS FAILED  db/readonly-grants.sql: ${error instanceof Error ? error.message : error}. The migrations above are applied; run that file in the Neon SQL Editor.`);
    return false;
  }
}
