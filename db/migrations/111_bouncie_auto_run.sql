-- 111: the automatic Bouncie check's own last run (Settings -> Bouncie).
--
--   bouncie_connection.last_auto_run_at   when Vercel's 15-minute check last
--                                         called /api/cron/bouncie-visits
--                                         (also when it was turned away).
--   bouncie_connection.last_auto_result   what that call did, in one line:
--                                         "OK: ...", "Skipped: ...",
--                                         "Error: ..." or "Turned away: ...".
--
-- Kept apart from last_checked_at / last_check_error, which any check
-- ("Check now" too) writes, so a silent stop of the automatic check shows.
-- The cron secret itself is never stored.
--
-- Only adds two columns; nothing is deleted. Running it again changes nothing.

ALTER TABLE bouncie_connection ADD COLUMN IF NOT EXISTS last_auto_run_at TIMESTAMPTZ;
ALTER TABLE bouncie_connection ADD COLUMN IF NOT EXISTS last_auto_result TEXT NOT NULL DEFAULT '';
