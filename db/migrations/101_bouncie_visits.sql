-- 101: Bouncie vehicle tracking -> automatic visits.
--
-- When a tracked company vehicle parks at an account (its trip ends within
-- the radius and stays there at least the minimum stop), the CRM logs a
-- visit for the person the vehicle is assigned to. The next trip start sets
-- the departure. lib/pg/bouncie.ts reads and writes these tables.
--
-- (Number 101, not 100: 100 is the parked photo-share branch's migration.)
--
-- bouncie_connection   the one Bouncie login (Settings -> Bouncie). Only ever
--                      one row (id = 1). Tokens and the authorization code
--                      are stored encrypted (AES-256-GCM, lib/bouncie.ts),
--                      never in plain text. The code is kept because Bouncie
--                      gives a new refresh token for it when the old one
--                      runs out.
-- bouncie_settings     radius (feet) and minimum stop (minutes). One row.
-- bouncie_vehicles     the vehicles Bouncie sends: who drives it (staff, one
--                      vehicle per person) and whether it makes visits
--                      (track_visits). Every vehicle starts OFF: nothing is
--                      tracked until someone turns Track visits on for the
--                      person driving it. A vehicle that is not tracked is
--                      ignored completely: none of its trips are kept.
-- bouncie_trips        one row per Bouncie trip (transactionId), so the same
--                      trip is never handled twice (webhook retries, the
--                      15-minute check). Only times and the trip's END point
--                      are kept, never the GPS trail.
-- bouncie_stops        one row per stop at an account: arrival (trip end),
--                      departure (next trip start), and the visit it made or
--                      joined.
-- visits.source        '' = typed in by staff, 'bouncie' = made by Bouncie.
--
-- Only adds: new tables and one column with an empty default. Running it
-- again changes nothing.

CREATE TABLE IF NOT EXISTS bouncie_connection (
  id                 INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  access_token_enc   TEXT NOT NULL,
  refresh_token_enc  TEXT NOT NULL,
  auth_code_enc      TEXT NOT NULL DEFAULT '',
  expires_at         TIMESTAMPTZ NOT NULL,
  bouncie_user_name  TEXT NOT NULL DEFAULT '',
  connected_by       TEXT NOT NULL DEFAULT '',
  connected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  refreshed_at       TIMESTAMPTZ,
  -- A token refresh in progress (Bouncie's refresh tokens work once): the lock.
  refreshing_until   TIMESTAMPTZ,
  last_checked_at    TIMESTAMPTZ,
  last_check_error   TEXT NOT NULL DEFAULT '',
  last_webhook_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS bouncie_settings (
  id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  radius_ft     INT NOT NULL DEFAULT 500 CHECK (radius_ft BETWEEN 50 AND 5000),
  min_stop_min  INT NOT NULL DEFAULT 5 CHECK (min_stop_min BETWEEN 1 AND 120),
  updated_by    TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO bouncie_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS bouncie_vehicles (
  imei          TEXT PRIMARY KEY,
  vin           TEXT NOT NULL DEFAULT '',
  nickname      TEXT NOT NULL DEFAULT '',
  make_model    TEXT NOT NULL DEFAULT '',
  staff_id      TEXT REFERENCES staff (id) ON DELETE SET NULL,
  track_visits  BOOLEAN NOT NULL DEFAULT FALSE,
  -- Still in the Bouncie account at the last vehicle sync.
  in_bouncie    BOOLEAN NOT NULL DEFAULT TRUE,
  synced_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One vehicle per person (Settings -> Bouncie picks it per staff member).
CREATE UNIQUE INDEX IF NOT EXISTS bouncie_vehicles_staff_idx ON bouncie_vehicles (staff_id) WHERE staff_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bouncie_trips (
  transaction_id  TEXT PRIMARY KEY,
  imei            TEXT NOT NULL,
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  end_lat         DOUBLE PRECISION,
  end_lon         DOUBLE PRECISION,
  -- The trip end was looked at: '' = not yet (or try again), else what came of it:
  -- 'stop' (at an account), 'no account', 'not tracked', 'no location'.
  end_outcome     TEXT NOT NULL DEFAULT '',
  end_done_at     TIMESTAMPTZ,
  -- The trip start was used as a departure (or there was nothing to depart).
  start_done_at   TIMESTAMPTZ,
  first_seen      TEXT NOT NULL DEFAULT '' CHECK (first_seen IN ('', 'webhook', 'check')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bouncie_trips_imei_idx ON bouncie_trips (imei, started_at);

CREATE TABLE IF NOT EXISTS bouncie_stops (
  id             BIGSERIAL PRIMARY KEY,
  -- The trip that ended here: one stop per trip end, ever.
  arrive_trip    TEXT NOT NULL UNIQUE,
  imei           TEXT NOT NULL,
  staff_id       TEXT REFERENCES staff (id) ON DELETE SET NULL,
  account_id     TEXT NOT NULL,
  distance_ft    INT NOT NULL DEFAULT 0,
  arrived_at     TIMESTAMPTZ NOT NULL,
  depart_trip    TEXT,
  departed_at    TIMESTAMPTZ,
  -- 'waiting' (not long enough yet), 'visit' (made or joined visit_id), 'short' (left before the
  -- minimum), 'off' (tracking was turned off, or the vehicle changed hands, before it became a visit).
  status         TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'visit', 'short', 'off')),
  visit_id       TEXT,
  -- true = this stop made the visit; false = it joined one already there.
  made_visit     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bouncie_stops_open_idx ON bouncie_stops (imei, arrived_at) WHERE departed_at IS NULL;
CREATE INDEX IF NOT EXISTS bouncie_stops_visit_idx ON bouncie_stops (visit_id);

ALTER TABLE visits ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
