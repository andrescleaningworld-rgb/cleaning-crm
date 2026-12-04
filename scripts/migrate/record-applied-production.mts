// Records migrations 101 and 102 as applied on PRODUCTION WITHOUT running
// them: they were run there on Dec 3 2026 outside apply-production.mts, so
// schema_migrations has no row for them, and the runner would run them again
// (102 again would switch off every non-oil vehicle reminder).
//
// Each file is recorded only when production already has what it adds;
// otherwise it stops and records nothing for that file. Same checksum rule as
// apply-production.mts. Runs no migration SQL.
//
//   npx tsx scripts/migrate/record-applied-production.mts           check only
//   npx tsx scripts/migrate/record-applied-production.mts --record  check, then record
//
// The address comes from .env.production.local (lib/production.mjs); it is never printed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { neon } from "@neondatabase/serverless";
import { REPO_ROOT } from "./lib/env.mjs";
import { productionUrl } from "./lib/production.mjs";

const record = process.argv.includes("--record");
const sql = neon(productionUrl());
console.log(`PRODUCTION database. ${record ? "Recording 101 and 102 (no migration SQL is run)." : "Check only: nothing is changed."}`);

const proof: Record<string, () => Promise<string[]>> = {
  "101_bouncie_visits.sql": async () => {
    const rows = (await sql`
      SELECT (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public'
                AND table_name IN ('bouncie_connection', 'bouncie_settings', 'bouncie_vehicles', 'bouncie_trips', 'bouncie_stops')) AS tables,
             EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'visits' AND column_name = 'source') AS source
    `) as { tables: number; source: boolean }[];
    const missing: string[] = [];
    if (rows[0].tables !== 5) missing.push(`${5 - rows[0].tables} of the 5 bouncie tables`);
    if (!rows[0].source) missing.push("visits.source");
    return missing;
  },
  "102_vehicle_bouncie_mileage.sql": async () => {
    const rows = (await sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles' AND column_name = 'bouncie_imei') AS imei,
             EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'vehicles_bouncie_imei_idx') AS idx,
             COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%bouncie%' FROM pg_constraint WHERE conname = 'vehicle_mileage_readings_source_check'), false) AS source_ok
    `) as { imei: boolean; idx: boolean; source_ok: boolean }[];
    const missing: string[] = [];
    if (!rows[0].imei) missing.push("vehicles.bouncie_imei");
    if (!rows[0].idx) missing.push("vehicles_bouncie_imei_idx");
    if (!rows[0].source_ok) missing.push("mileage source 'bouncie'");
    return missing;
  },
};

let failed = false;
for (const [filename, check] of Object.entries(proof)) {
  const text = fs.readFileSync(path.join(REPO_ROOT, "db", "migrations", filename), "utf8").replace(/\r\n/g, "\n");
  const checksum = crypto.createHash("sha256").update(text).digest("hex");
  const done = (await sql`SELECT checksum FROM schema_migrations WHERE filename = ${filename}`) as { checksum: string }[];
  if (done[0]) {
    console.log(`already recorded  ${filename}${done[0].checksum === checksum ? "" : " (checksum differs!)"}`);
    continue;
  }
  const missing = await check();
  if (missing.length) {
    console.error(`NOT THERE  ${filename}: missing ${missing.join(", ")}. Not recorded.`);
    failed = true;
    continue;
  }
  if (!record) {
    console.log(`is there, not recorded yet  ${filename}`);
    continue;
  }
  await sql`INSERT INTO schema_migrations (filename, checksum) VALUES (${filename}, ${checksum}) ON CONFLICT (filename) DO NOTHING`;
  console.log(`RECORDED  ${filename} (its SQL was not run)`);
}
process.exitCode = failed ? 1 : 0;
