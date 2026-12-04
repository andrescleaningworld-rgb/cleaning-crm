-- 105: Bouncie ignored places (Settings -> Bouncie -> Ignored places).
--
-- Company vehicles parked at the office were logged as stops at Greenland
-- Landscape Company next door (5-hour stays, every day). Two rules now make a
-- stop "ignored": it never shows on Visits (banner, review list, Source
-- filter, counts) and no waiting auto visit is made for it.
--
--   bouncie_settings.office_*        the office: address, its map point (found
--                                    from the address when it is saved, or the
--                                    first time the app needs it) and a radius
--                                    in feet (default 500). A stop that ends
--                                    within it is ignored, whatever account it
--                                    matched.
--   bouncie_ignored_accounts         "Never detect stops at these accounts".
--   bouncie_stops.status 'ignored'   a new stop at an ignored place: kept, with
--                                    its times, never a visit.
--
-- Stops and auto visits already there are not changed or deleted: the review
-- list hides the ones at an ignored place, so they stay waiting (counted
-- nowhere) and come back if the rule is removed.
--
-- Fills in the office address (90 Burlews Ct, Hackensack) and puts Greenland
-- Landscape Company on the ignore list. Running it again changes nothing.
--
-- Needs migrations 101 and 104.

ALTER TABLE bouncie_settings ADD COLUMN IF NOT EXISTS office_address   TEXT NOT NULL DEFAULT '';
ALTER TABLE bouncie_settings ADD COLUMN IF NOT EXISTS office_lat       DOUBLE PRECISION;
ALTER TABLE bouncie_settings ADD COLUMN IF NOT EXISTS office_lon       DOUBLE PRECISION;
ALTER TABLE bouncie_settings ADD COLUMN IF NOT EXISTS office_radius_ft INT NOT NULL DEFAULT 500;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bouncie_settings_office_radius_check') THEN
    ALTER TABLE bouncie_settings ADD CONSTRAINT bouncie_settings_office_radius_check CHECK (office_radius_ft BETWEEN 50 AND 5000);
  END IF;
END $$;

UPDATE bouncie_settings SET office_address = '90 Burlews Ct, Hackensack, NJ 07601'
WHERE id = 1 AND office_address = '';

CREATE TABLE IF NOT EXISTS bouncie_ignored_accounts (
  account_id  TEXT PRIMARY KEY,
  added_by    TEXT NOT NULL DEFAULT '',
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Greenland Landscape Company (next door to the office).
INSERT INTO bouncie_ignored_accounts (account_id, added_by)
SELECT a.id, 'Migration 105' FROM accounts a
WHERE a.id IS NOT NULL AND (a.id = 'greenland-landscape-company' OR lower(btrim(a.account_name)) = 'greenland landscape company')
ON CONFLICT (account_id) DO NOTHING;

ALTER TABLE bouncie_stops DROP CONSTRAINT IF EXISTS bouncie_stops_status_check;
ALTER TABLE bouncie_stops ADD CONSTRAINT bouncie_stops_status_check
  CHECK (status IN ('waiting', 'visit', 'short', 'off', 'dismissed', 'ignored'));
