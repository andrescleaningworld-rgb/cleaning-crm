-- 098: an extra job can be "No charge to customer" (Extra Jobs form, the
-- "Customer pays / No charge to customer" switch at the top).
--
-- extra_jobs.no_charge  true = the customer is not billed (for example the
--                       crew staying an extra hour for a few nights). The
--                       customer price is 0, there is no Who sold it, and no
--                       Sale or commission is made for it. The sub is still
--                       paid (sub_pay, "Extra jobs to pay" as before). When
--                       it is marked done, the office email says "No charge
--                       — sub pay only" so nobody invoices it.
--
-- Only adds the column: every job there now stays "Customer pays" (false).
-- No row is changed. Safe to run twice. Until this runs the switch is hidden
-- and every job is "Customer pays" (lib/pg/extra-jobs.ts noChargeReady()).

ALTER TABLE extra_jobs ADD COLUMN IF NOT EXISTS no_charge BOOLEAN NOT NULL DEFAULT false;
