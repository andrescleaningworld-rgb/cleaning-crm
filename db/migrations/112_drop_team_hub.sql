-- 112: drop the old Team Hub crew app's tables (the app was removed in
-- Dec 2026; CW Now replaced it).
--
-- DO NOT RUN YET. Run it about 30 days after the Team Hub removal is live
-- (around Jan 8, 2027), and only after making a Neon backup branch of
-- production (e.g. backup-before-112-<date>).
--
-- KEPT, because CW Now uses them:
--   hub_issues     CW Now crew problem reports (crew_link_account_id)
--   hub_photos     their photos
--   supply_orders  CW Now crew supply orders (crew_link_account_id)
-- Old Team Hub rows in those three stay as history. Their site_id /
-- crew_id / worker_id / run_id / run_item_id numbers stay too, but no longer
-- point anywhere; the app no longer reads them.
--
-- Step 1 removes the links (foreign keys) from the kept tables to the
-- tables being dropped. Names checked on the practice database Dec 8, 2026.
-- Step 2 drops the 13 Team Hub tables. No CASCADE: if production has any
-- other link to these tables, the DROP fails and nothing in this file is
-- applied (the file runs as one transaction).
--
-- Running it again changes nothing (IF EXISTS everywhere).

-- Step 1: links from the kept tables.
ALTER TABLE hub_issues DROP CONSTRAINT IF EXISTS hub_issues_site_id_fkey;
ALTER TABLE hub_issues DROP CONSTRAINT IF EXISTS hub_issues_crew_id_fkey;
ALTER TABLE hub_issues DROP CONSTRAINT IF EXISTS hub_issues_worker_id_fkey;
ALTER TABLE hub_issues DROP CONSTRAINT IF EXISTS hub_issues_run_id_fkey;
ALTER TABLE hub_issues DROP CONSTRAINT IF EXISTS hub_issues_run_item_id_fkey;
ALTER TABLE hub_photos DROP CONSTRAINT IF EXISTS hub_photos_worker_id_fkey;
ALTER TABLE supply_orders DROP CONSTRAINT IF EXISTS supply_orders_site_id_fkey;
ALTER TABLE supply_orders DROP CONSTRAINT IF EXISTS supply_orders_crew_id_fkey;
ALTER TABLE supply_orders DROP CONSTRAINT IF EXISTS supply_orders_worker_id_fkey;

-- Step 2: the Team Hub tables, children before parents.
DROP TABLE IF EXISTS hub_checklist_alerts_sent;
DROP TABLE IF EXISTS hub_round_checks;
DROP TABLE IF EXISTS hub_checklist_run_items;
DROP TABLE IF EXISTS hub_checklist_runs;
DROP TABLE IF EXISTS hub_handoffs;
DROP TABLE IF EXISTS hub_requests;
DROP TABLE IF EXISTS hub_crew_items;
DROP TABLE IF EXISTS hub_crew_modules;
DROP TABLE IF EXISTS hub_workers;
DROP TABLE IF EXISTS hub_crews;
DROP TABLE IF EXISTS hub_sites;
DROP TABLE IF EXISTS hub_checklist_library;
DROP TABLE IF EXISTS hub_round_library;
