-- 114: a hidden mark on account updates, so a voice "undo that" can take back
-- a note added by voice (docs/voice-actions-plan.md, section 3c).
--
--   account_updates.hidden_at   when it was hidden (NULL = shown, as now)
--   account_updates.hidden_by   who hid it ("Muse (drive) for Greg")
--
-- A hidden update is not deleted: it stays in the table and simply no longer
-- shows on the Updates list, the account page or the account Summary
-- (lib/pg/account-updates.ts, lib/pg/account-summary.ts). Until this runs,
-- those read every update as before, and a voice note says it can't be
-- undone yet.
--
-- Only adds two columns; nothing is deleted. Running it again changes nothing.

ALTER TABLE account_updates ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
ALTER TABLE account_updates ADD COLUMN IF NOT EXISTS hidden_by TEXT NOT NULL DEFAULT '';
