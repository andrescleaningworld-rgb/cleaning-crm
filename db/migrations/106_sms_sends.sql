-- 106: one log line for every text the app sends through Textbelt.
--
-- Every text goes through lib/sms.ts sendSms, which writes one row here after
-- Textbelt answers (or the call fails). Before this, only to-do, Pin Board
-- and CW Now shift texts were logged (todo_sms_log, which stays as it is for
-- the To-Do page's delivery status); complaint texts were only in
-- complaint_events, and new-account, offer, "sub said no" and PIN-link texts
-- left no record at all.
--
-- Never the full phone number or the message: the last 4 digits only.
--   feature          the sender's routeContext (e.g. "board/problem",
--                    "complaints/notify-sub", "account-flow/offer")
--   success          Textbelt said success:true
--   text_id          Textbelt's id ('' when it failed)
--   quota_remaining  Textbelt's credit after this text (null when not given)
--   error            Textbelt's reason when it failed (web addresses removed)
--
-- Only adds a table. Running it again changes nothing.

CREATE TABLE IF NOT EXISTS sms_sends (
  id               BIGSERIAL PRIMARY KEY,
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  to_last4         TEXT NOT NULL DEFAULT '',
  feature          TEXT NOT NULL DEFAULT '',
  success          BOOLEAN NOT NULL,
  text_id          TEXT NOT NULL DEFAULT '',
  quota_remaining  INT,
  error            TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS sms_sends_sent_at_idx ON sms_sends (sent_at);
