-- 107: saved week route plans ("Plan my week", app/routes).
--
-- One row per plan: the week, the manager, where the drive starts, the
-- choices used to plan it, and the days with their stops (account IDs only:
-- names, addresses and last visit dates are read fresh when the plan opens).
--   days          JSON list: [{ "date": "YYYY-MM-DD", "accountIds": [...],
--                 "calendarEventId": "" }] in day order; each day's IDs in driving order
--   start_*       "Office" or "Your location" (the point taken when it was planned)
--   on_calendar   put each day on the To-Do Google Calendar (off unless switched on)
--   archived_at   hidden from the list; never deleted
--
-- Plans are read only toward the rest of the CRM: they create no visits
-- (Bouncie logs the real stops) and change no account.
--
-- Only adds a table. Running it again changes nothing.

CREATE TABLE IF NOT EXISTS route_plans (
  id                BIGSERIAL PRIMARY KEY,
  week_start        DATE NOT NULL,
  manager           TEXT NOT NULL DEFAULT '',
  start_label       TEXT NOT NULL DEFAULT 'Office',
  start_address     TEXT NOT NULL DEFAULT '',
  start_lat         DOUBLE PRECISION NOT NULL,
  start_lng         DOUBLE PRECISION NOT NULL,
  not_visited_days  INT NOT NULL DEFAULT 30,
  stops_per_day     INT NOT NULL DEFAULT 6,
  days              JSONB NOT NULL DEFAULT '[]'::jsonb,
  on_calendar       BOOLEAN NOT NULL DEFAULT false,
  created_by        TEXT NOT NULL DEFAULT '',
  updated_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS route_plans_week_idx ON route_plans (week_start) WHERE archived_at IS NULL;
