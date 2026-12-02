-- 099: a "No charge to customer" extra job (migration 098) can be saved with
-- no sub pay yet. The Sub pay box is optional on those jobs; left blank it is
-- kept empty (NULL), not $0, so nobody pays the sub $0 by mistake. When the
-- job is done the office is told "No charge — no sub pay entered" and checks
-- with the account manager before paying.
--
-- extra_jobs.sub_pay  may now be empty (NULL). Still 0 by default and never
--                     below 0. "Customer pays" jobs still always have a sub
--                     pay (the form and the API require it).
--
-- No row is changed: every job there now keeps its sub pay. Safe to run
-- twice. Until this runs, a No charge job still needs a sub pay
-- (lib/pg/extra-jobs.ts subPayBlankReady()).

ALTER TABLE extra_jobs ALTER COLUMN sub_pay DROP NOT NULL;
