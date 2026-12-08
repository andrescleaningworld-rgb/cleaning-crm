-- 113: voice actions, step 1 (docs/voice-actions-plan.md).
--
-- DO NOT RUN on production until the owner says so, after a Neon backup branch.
--
--   assistant_access    one row per person (manager_accounts.id): the owner's
--                       on/off switch for that person (Settings -> Assistants),
--                       and that person's own voice key, stored only as a
--                       SHA-256 hash (the key itself is shown once, never kept).
--                       No row = off.
--   assistant_actions   every assistant read and action, by person:
--                         read      a lookup that was answered
--                         pending   read back, waiting for "yes" (5 minutes)
--                         running   "yes" came, being done
--                         done      done; can be undone until undo_until (24 h)
--                         failed    "yes" came but it did not work (error)
--                         expired   no "yes" within 5 minutes
--                         undoing / undone
--                       Hourly limits are counted here.
--
-- Only adds two new tables; nothing else changes. Running it again changes nothing.

CREATE TABLE IF NOT EXISTS assistant_access (
  manager_account_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT false,
  key_hash TEXT,
  key_hint TEXT NOT NULL DEFAULT '',
  key_made_at TIMESTAMPTZ,
  key_used_at TIMESTAMPTZ,
  changed_by TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS assistant_access_key_hash_idx ON assistant_access (key_hash) WHERE key_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS assistant_actions (
  id TEXT PRIMARY KEY,
  assistant TEXT NOT NULL CHECK (assistant IN ('muse-voice', 'claude', 'ask-muse')),
  manager_account_id TEXT NOT NULL,
  staff_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('manager', 'owner')),
  action TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('read', 'write', 'send')),
  input JSONB NOT NULL DEFAULT '{}'::jsonb,
  draft JSONB,
  say TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('read', 'pending', 'running', 'done', 'failed', 'expired', 'undoing', 'undone')),
  result_type TEXT NOT NULL DEFAULT '',
  result_id TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  sub_id TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  undo_until TIMESTAMPTZ,
  undone_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS assistant_actions_person_idx ON assistant_actions (manager_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assistant_actions_pending_idx ON assistant_actions (status, expires_at) WHERE status = 'pending';
