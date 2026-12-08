-- 116: Delete visit (soft delete) on the visit page.
--
--   visits.deleted_at              when the visit was deleted; NULL = not deleted.
--                                  A deleted visit counts nowhere (lib/pg/visit-counted.ts
--                                  COUNTED_VISIT): no list, Last visited, report, At risk,
--                                  score or customer portal. The row is kept.
--   visits.deleted_by              who deleted it (their name).
--   visits.deleted_by_staff_id     their Staff ID, when known.
--   visits.delete_reason           why: "Duplicate", "Wrong account", "Entered by mistake"
--                                  or "Other", and the note after " — ".
--
-- The owner can restore a deleted visit (the columns are cleared). Every delete
-- and restore is also written to the visit's edit history and the Activity Log.
--
-- Only adds columns and an index; nothing is deleted. Running it again changes nothing.

ALTER TABLE visits ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS deleted_by TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN IF NOT EXISTS deleted_by_staff_id TEXT;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS delete_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS visits_deleted_at_idx ON visits (deleted_at) WHERE deleted_at IS NOT NULL;
