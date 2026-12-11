-- 117: Ava learns and watches (lib/ava/*, lib/claude/agent.ts). Dec 11 2026.
--
-- One migration for every new Ava table, so it is run (and backed up for) once.
-- Steps 4 and 6 (chat summaries, pushes) use the last three tables; until that
-- code ships they stay empty.
--
--   ava_suggestions      The owner's Approve/Reject list (Settings -> Assistants).
--                        kind 'note': a note Ava suggests keeping (from what the
--                        PERSON said in a chat, or a habit she noticed in their
--                        own actions). kind 'correction': the person told Ava she
--                        was wrong (what she said, what they said is right).
--                        Never made from what customers or subs wrote.
--                        Approve as that person's own note or as a company note;
--                        or Reject. Nothing is used until it is approved.
--   ava_questions        Every question asked of Ava (the person's own words) and
--                        whether the guide had an answer: for the nightly paper of
--                        guide gaps and question patterns (owner's square).
--   ava_findings         What the nightly check found (complaints above normal,
--                        no visit in 30+ days, unusual supply orders, a sub score
--                        drop, COI expiring): one open row per check and account
--                        (or sub). Found again: last_found_at moves on. Not found
--                        any more: resolved_at is set and Ava's paper comes down.
--   ava_sub_scores       Each sub's score once a day, to see a drop over 7 days
--                        (cw_score_snapshots keeps only the company's score).
--   ava_nightly_runs     Each nightly run: when, what it did, any error. A run
--                        that started under 20 minutes ago and has not finished
--                        keeps a second one from starting.
--   ava_chat_summaries   (step 4) A short summary of each conversation, per person.
--   ava_pushes           (step 6) Pushes Ava sends: the morning brief and the
--                        ones she starts; for the 3-a-day limit and quiet hours.
--   ava_person_settings  (step 6) Each person's brief time, quiet hours, pushes on/off.
--
-- Only creates tables and indexes; nothing existing is changed. Running it again
-- changes nothing.

CREATE TABLE IF NOT EXISTS ava_suggestions (
  id                 BIGSERIAL PRIMARY KEY,
  kind               TEXT NOT NULL CHECK (kind IN ('note', 'correction')),
  source             TEXT NOT NULL DEFAULT '' CHECK (source IN ('', 'after-chat', 'correction', 'habit')),
  -- Whose conversation it came from (manager_accounts.id) and their name then.
  person_account_id  TEXT NOT NULL DEFAULT '',
  person_name        TEXT NOT NULL DEFAULT '',
  -- The suggested note (kind 'note'), or the corrected fact in a sentence (kind 'correction').
  text               TEXT NOT NULL DEFAULT '',
  -- Corrections: what Ava said, and what the person said is right.
  ava_said           TEXT NOT NULL DEFAULT '',
  person_said        TEXT NOT NULL DEFAULT '',
  why                TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  -- Approved as: 'personal' (that person's note) or 'company' (a company note).
  approved_as        TEXT NOT NULL DEFAULT '' CHECK (approved_as IN ('', 'personal', 'company')),
  decided_by         TEXT NOT NULL DEFAULT '',
  decided_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ava_suggestions_pending_idx ON ava_suggestions (created_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS ava_questions (
  id                 BIGSERIAL PRIMARY KEY,
  person_account_id  TEXT NOT NULL DEFAULT '',
  person_name        TEXT NOT NULL DEFAULT '',
  asked              TEXT NOT NULL DEFAULT '',
  -- Ava searched the guide for it, and the guide had nothing that matched.
  guide_searched     BOOLEAN NOT NULL DEFAULT false,
  guide_missed       BOOLEAN NOT NULL DEFAULT false,
  asked_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ava_questions_asked_at_idx ON ava_questions (asked_at);

CREATE TABLE IF NOT EXISTS ava_findings (
  id                 BIGSERIAL PRIMARY KEY,
  -- 'complaints', 'no-visit', 'supplies', 'sub-score', 'coi'
  check_key          TEXT NOT NULL,
  -- 'account' or 'sub', and its id and name
  subject_type       TEXT NOT NULL CHECK (subject_type IN ('account', 'sub')),
  subject_id         TEXT NOT NULL,
  subject_name       TEXT NOT NULL DEFAULT '',
  -- What is off and why, in one plain sentence (the paper's words).
  detail             TEXT NOT NULL DEFAULT '',
  -- Staff IDs of the managers it concerns (the account's manager; for a sub,
  -- the managers of its active accounts).
  manager_staff_ids  TEXT[] NOT NULL DEFAULT '{}',
  urgent             BOOLEAN NOT NULL DEFAULT false,
  first_found_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_found_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at        TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ava_findings_open_idx ON ava_findings (check_key, subject_type, subject_id) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS ava_sub_scores (
  day                DATE NOT NULL,
  sub_id             TEXT NOT NULL,
  score              NUMERIC(4,1) NOT NULL,
  -- The score rules then (lib/pg/sub-score-alerts.ts SCORE_FORMULA_VERSION):
  -- days with different rules are never compared.
  formula_version    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, sub_id)
);

CREATE TABLE IF NOT EXISTS ava_nightly_runs (
  id                 BIGSERIAL PRIMARY KEY,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ,
  ok                 BOOLEAN,
  summary            JSONB NOT NULL DEFAULT '{}'::jsonb,
  error              TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ava_nightly_runs_started_idx ON ava_nightly_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS ava_chat_summaries (
  id                 BIGSERIAL PRIMARY KEY,
  person_account_id  TEXT NOT NULL,
  summary            TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ava_chat_summaries_person_idx ON ava_chat_summaries (person_account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ava_pushes (
  id                 BIGSERIAL PRIMARY KEY,
  person_account_id  TEXT NOT NULL,
  staff_id           TEXT NOT NULL DEFAULT '',
  -- 'brief' (the morning brief) or 'start' (Ava starts a conversation)
  kind               TEXT NOT NULL CHECK (kind IN ('brief', 'start')),
  topic              TEXT NOT NULL DEFAULT '',
  title              TEXT NOT NULL DEFAULT '',
  body               TEXT NOT NULL DEFAULT '',
  url                TEXT NOT NULL DEFAULT '',
  finding_id         BIGINT,
  urgent             BOOLEAN NOT NULL DEFAULT false,
  -- 'queued' (waiting for quiet hours to end), 'sent', 'failed', 'dropped'
  status             TEXT NOT NULL DEFAULT 'queued',
  reason             TEXT NOT NULL DEFAULT '',
  send_after         TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at            TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ava_pushes_person_idx ON ava_pushes (person_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ava_pushes_queued_idx ON ava_pushes (send_after) WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS ava_person_settings (
  person_account_id  TEXT PRIMARY KEY,
  -- 'HH:MM' New York time; '' = no morning brief
  brief_time         TEXT NOT NULL DEFAULT '',
  quiet_start        TEXT NOT NULL DEFAULT '20:00',
  quiet_end          TEXT NOT NULL DEFAULT '07:00',
  pushes_on          BOOLEAN NOT NULL DEFAULT true,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
