-- 096: Add account from a Markate estimate keeps what the estimate and the
-- Markate customer record say, and the account's CompanyCam project.
--
-- accounts.billing_address        the Markate customer's billing address, one
--                                 line ("" = the same as the job address, or
--                                 not known).
-- accounts.estimate_number        the accepted estimate's number (EST-050606).
-- accounts.estimate_date          the estimate's date, YYYY-MM-DD ("" = not known).
-- accounts.companycam_project_id  the CompanyCam project of this job, so more
--                                 photos can be brought in later ("" = none).
--
-- Only adds columns, empty for every account there now. Nothing else changes.
-- Before this runs, Add account still saves; these four are just not kept.

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS billing_address TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS estimate_number TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS estimate_date TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS companycam_project_id TEXT NOT NULL DEFAULT '';
