-- 104: Bouncie auto visits wait for a person (Visits -> "Vehicle stops to review").
--
-- A visit Bouncie made on its own (visits.source = 'bouncie') no longer
-- counts until someone confirms it with "Fill in details" on the Visits page.
-- Until then it is left out of every count, list, report and Last visited
-- date, and shows only in the review list.
--
-- visits.review_status
--   ''           a normal visit (typed in by staff): counts as always
--   'pending'    a Bouncie auto visit waiting for review: counts nowhere
--   'confirmed'  a Bouncie auto visit a person filled in: counts
--   'dismissed'  "Not a visit" on an auto visit that had notes: kept, counts nowhere
--                ("Not a visit" on one with no notes deletes it instead)
-- visits.reviewed_by / reviewed_at / review_reason   who, when, and the optional "Not a visit" reason.
--
-- bouncie_stops: a new status 'dismissed' ("Not a visit"), with who, when and
-- why, so the stop keeps a record even after its empty auto visit is deleted.
--
-- Every auto visit already there (including today's) becomes 'pending': its
-- details are not touched and nothing is deleted. Visits typed in by staff are
-- not touched. Running it again changes nothing.
--
-- Needs migration 101 (visits.source, bouncie_stops).

ALTER TABLE visits ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN IF NOT EXISTS reviewed_by   TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN IF NOT EXISTS reviewed_at   TIMESTAMPTZ;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS review_reason TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_review_status_check') THEN
    ALTER TABLE visits ADD CONSTRAINT visits_review_status_check
      CHECK (review_status IN ('', 'pending', 'confirmed', 'dismissed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS visits_review_pending_idx ON visits (visit_date) WHERE review_status = 'pending';

-- Every Bouncie auto visit already made waits for review.
UPDATE visits SET review_status = 'pending' WHERE source = 'bouncie' AND review_status = '';

-- Stops: 'dismissed' ("Not a visit"), and who / when / why.
ALTER TABLE bouncie_stops DROP CONSTRAINT IF EXISTS bouncie_stops_status_check;
ALTER TABLE bouncie_stops ADD CONSTRAINT bouncie_stops_status_check
  CHECK (status IN ('waiting', 'visit', 'short', 'off', 'dismissed'));
ALTER TABLE bouncie_stops ADD COLUMN IF NOT EXISTS dismissed_by   TEXT NOT NULL DEFAULT '';
ALTER TABLE bouncie_stops ADD COLUMN IF NOT EXISTS dismissed_at   TIMESTAMPTZ;
ALTER TABLE bouncie_stops ADD COLUMN IF NOT EXISTS dismiss_reason TEXT NOT NULL DEFAULT '';
