-- 108: Recorder (app/components/recorder): a recorded or uploaded conversation
-- about an account, its transcript and Muse's notes, saved only when staff
-- tap Save.
--
--   source          'recorded' (in the browser) or 'uploaded' (an audio file)
--   transcript      Meta's speech-to-text (muse-voice-transcribe-1.0), always kept
--   summary         Muse's short summary
--   action_items    JSON list of strings
--   customer_asks   JSON list of strings: what the customer asked for (possible extra work)
--   audio_url       '' unless staff chose "Keep the audio": then the PRIVATE
--                   store's app address "/api/files/recordings/..." (staff
--                   login or a short signed link only, never public)
--   archived_at     hidden; never deleted
--
-- Only adds a table. Running it again changes nothing.

CREATE TABLE IF NOT EXISTS account_recordings (
  id                BIGSERIAL PRIMARY KEY,
  account_id        TEXT NOT NULL,
  account_name      TEXT NOT NULL DEFAULT '',
  source            TEXT NOT NULL DEFAULT 'recorded',
  duration_seconds  INT NOT NULL DEFAULT 0,
  transcript        TEXT NOT NULL DEFAULT '',
  summary           TEXT NOT NULL DEFAULT '',
  action_items      JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_asks     JSONB NOT NULL DEFAULT '[]'::jsonb,
  audio_url         TEXT NOT NULL DEFAULT '',
  audio_type        TEXT NOT NULL DEFAULT '',
  audio_bytes       BIGINT NOT NULL DEFAULT 0,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS account_recordings_account_idx ON account_recordings (account_id, created_at DESC) WHERE archived_at IS NULL;
