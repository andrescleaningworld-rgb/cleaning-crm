-- 109: Markate extra work -> Extra Jobs + Sales (lib/pg/markate-extra-work.ts).
--
-- Read-only against Markate. Ships switched OFF; the start date can never be
-- before 2027-01-01 (the CHECK below), so nothing older can come in.
--
--   extra_jobs.source        may now be 'markate' (made by the import)
--   extra_jobs.markate_ref   "WO 1234" / "EST-050378": the Markate work this
--                            job came from or was linked to ('' = none)
--   sales.markate_ref        the same, on the job's Sale
--   markate_extra_settings   the on/off switch, start date, last run, run lock
--   markate_extra_sales      the log: one row per sale found (created, linked,
--                            skipped with why, needs a match, dismissed)
--   markate_customer_accounts  a match picked by staff in "Needs a match",
--                            remembered by Markate customer + street

ALTER TABLE extra_jobs DROP CONSTRAINT IF EXISTS extra_jobs_source_check;
ALTER TABLE extra_jobs ADD CONSTRAINT extra_jobs_source_check CHECK (source IN ('call', 'text', 'email', 'portal', 'markate'));

ALTER TABLE extra_jobs ADD COLUMN IF NOT EXISTS markate_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS markate_ref TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS markate_extra_settings (
  id              INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  import_on       BOOLEAN NOT NULL DEFAULT false,
  start_date      DATE NOT NULL DEFAULT '2027-01-01' CHECK (start_date >= DATE '2027-01-01'),
  updated_by      TEXT NOT NULL DEFAULT '',
  updated_at      TIMESTAMPTZ,
  running_since   TIMESTAMPTZ,
  last_run_at     TIMESTAMPTZ,
  last_run_error  TEXT NOT NULL DEFAULT '',
  last_run_counts JSONB NOT NULL DEFAULT '{}'::jsonb
);
INSERT INTO markate_extra_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS markate_extra_sales (
  id              BIGSERIAL PRIMARY KEY,
  sale_key        TEXT NOT NULL UNIQUE,
  wo_ids          TEXT[] NOT NULL DEFAULT '{}',
  wo_numbers      TEXT NOT NULL DEFAULT '',
  estimate_id     TEXT NOT NULL DEFAULT '',
  estimate_number TEXT NOT NULL DEFAULT '',
  customer_id     TEXT NOT NULL DEFAULT '',
  customer_name   TEXT NOT NULL DEFAULT '',
  address         TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  job_date        DATE,
  markate_status  TEXT NOT NULL DEFAULT '',
  done_date       DATE,
  done_how        TEXT NOT NULL DEFAULT '',
  outcome         TEXT NOT NULL CHECK (outcome IN ('created', 'linked', 'skipped', 'needs_match', 'dismissed')),
  reason          TEXT NOT NULL DEFAULT '',
  account_id      TEXT NOT NULL DEFAULT '',
  account_name    TEXT NOT NULL DEFAULT '',
  extra_job_id    TEXT NOT NULL DEFAULT '',
  sale_id         TEXT NOT NULL DEFAULT '',
  decided_by      TEXT NOT NULL DEFAULT '',
  found_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS markate_extra_sales_outcome_idx ON markate_extra_sales (outcome, found_at DESC);
CREATE INDEX IF NOT EXISTS markate_extra_sales_customer_idx ON markate_extra_sales (customer_id, job_date);
CREATE INDEX IF NOT EXISTS markate_extra_sales_wo_idx ON markate_extra_sales USING gin (wo_ids);

CREATE TABLE IF NOT EXISTS markate_customer_accounts (
  customer_id  TEXT NOT NULL,
  street_key   TEXT NOT NULL DEFAULT '',
  account_id   TEXT NOT NULL,
  picked_by    TEXT NOT NULL DEFAULT '',
  picked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, street_key)
);
