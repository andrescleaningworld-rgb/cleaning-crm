// Read-only check of migration 104 (Visits -> "Vehicle stops to review") on
// PRODUCTION: is it applied, and how many Bouncie auto visits are waiting for
// review. Changes nothing.
//
//   npx tsx scripts/migrate/check-104-production.mts
//
// The address comes from .env.production.local (lib/production.mjs); it is never printed.
import { neon } from "@neondatabase/serverless";
import { productionUrl } from "./lib/production.mjs";

const sql = neon(productionUrl());
console.log("PRODUCTION database. Read only.");

const applied = (await sql`SELECT applied_at FROM schema_migrations WHERE filename = '104_vehicle_stop_review.sql'`) as { applied_at: string }[];
console.log(
  applied[0]
    ? `104 applied: yes, ${new Date(applied[0].applied_at).toLocaleString("en-US", { timeZone: "America/New_York" })}`
    : "104 applied: NO (make a Neon backup branch before applying)"
);

const column = (await sql`
  SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'visits' AND column_name = 'review_status'
`) as unknown[];
if (column.length === 0) {
  const auto = (await sql`SELECT count(*)::int AS n FROM visits WHERE source = 'bouncie'`) as { n: number }[];
  console.log(`Auto visits (made by Bouncie) now: ${auto[0]?.n ?? 0}. 104 would mark all of them "waiting for review".`);
  process.exit(0);
}

const rows = (await sql`
  SELECT review_status, count(*)::int AS n,
         count(*) FILTER (WHERE visit_date = (now() AT TIME ZONE 'America/New_York')::date)::int AS today,
         count(*) FILTER (WHERE btrim(coalesce(notes, '')) <> '')::int AS with_notes
  FROM visits WHERE source = 'bouncie' GROUP BY review_status ORDER BY review_status
`) as { review_status: string; n: number; today: number; with_notes: number }[];
const label: Record<string, string> = { pending: "waiting for review", confirmed: "filled in", dismissed: "dismissed (kept, has notes)", "": "not marked" };
console.log("Auto visits (made by Bouncie):");
for (const r of rows) console.log(`  ${label[r.review_status] ?? r.review_status}: ${r.n} (today: ${r.today}, with notes: ${r.with_notes})`);
const typed = (await sql`SELECT count(*)::int AS n FROM visits WHERE source <> 'bouncie' AND review_status <> ''`) as { n: number }[];
console.log(`Visits typed in by staff that 104 touched: ${typed[0]?.n ?? 0} (should be 0)`);
