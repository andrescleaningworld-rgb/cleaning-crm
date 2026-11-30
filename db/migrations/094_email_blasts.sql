-- 094: Email Blast (lib/pg/email-blast.ts, page /email-blast).
--
-- One email (subject, message, one optional PDF / picture) to many accounts
-- at once, built on the customer check-in's sending: same picker and saved
-- lists (checkin_lists, unchanged), same Resend sender (crm@), the same kind
-- of queue. Nothing is sent by itself: only "Send" after the confirm screen.
-- A daily limit (Settings -> Reminders & check-ins -> Email Blast, 90 to
-- start) leaves room on Resend's free plan (100 a day, every email counts);
-- the rest wait as 'queued' and the daily job (/api/cron/email-blast) sends
-- them over the next days.
--
-- email_blasts            one row per press of Send: who, when, the subject,
--                         the message (with {{customer_name}} /
--                         {{account_name}} still in it), the attachment,
--                         who it was for ('all' / 'manager' / 'list' /
--                         'picked', and the manager's or list's name), the
--                         accounts left out and why (jsonb), and when the
--                         Activity Log got its "finished" line.
-- email_blast_recipients  one row per email: the account, the address,
--                         'queued' / 'sent' / 'failed' / 'skipped', when it
--                         went, Resend's id, why it failed or was skipped.
-- email_blast_optouts     accounts that tapped Unsubscribe in a blast email.
--                         They get no more blasts. Welcome packets,
--                         check-ins and complaint emails are NOT affected.
-- email_blast_templates   saved emails to start a blast from: name, type,
--                         subject, message, attachment. "First Call
--                         announcement" is added as the first one (edit its
--                         words and add the flyer on the page).
--
-- Every blast (and template) has a type:
--   'promotion'  (the default) has the Unsubscribe link, and skips accounts
--                that unsubscribed.
--   'service'    a service notice (holiday schedule, closures, policy
--                changes): goes to every account picked, unsubscribed or
--                not, with no Unsubscribe link.
--
-- Nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS email_blast_templates (
  id              BIGSERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'promotion' CHECK (kind IN ('promotion', 'service')),
  subject         TEXT NOT NULL DEFAULT '',
  body            TEXT NOT NULL DEFAULT '',
  attachment_url  TEXT NOT NULL DEFAULT '',
  attachment_name TEXT NOT NULL DEFAULT '',
  attachment_type TEXT NOT NULL DEFAULT '',
  attachment_size INTEGER NOT NULL DEFAULT 0,
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_blast_templates_name_idx ON email_blast_templates (lower(btrim(name)));

INSERT INTO email_blast_templates (name, kind, subject, body, created_by)
VALUES (
  'First Call announcement',
  'promotion',
  'Introducing First Call from Cleaning World',
  E'Hi {{customer_name}},\n\nWe''re excited to introduce First Call, a new service from Cleaning World for {{account_name}}.\n\nThe flyer is attached with all the details. Just reply to this email or call us at 201-487-1313 with any questions.\n\nThank you for being a Cleaning World customer!',
  'migration 094'
)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS email_blasts (
  id              BIGSERIAL PRIMARY KEY,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL DEFAULT 'promotion' CHECK (kind IN ('promotion', 'service')),
  template_id     BIGINT,
  template_name   TEXT NOT NULL DEFAULT '',
  subject         TEXT NOT NULL DEFAULT '',
  body            TEXT NOT NULL DEFAULT '',
  attachment_url  TEXT NOT NULL DEFAULT '',
  attachment_name TEXT NOT NULL DEFAULT '',
  attachment_type TEXT NOT NULL DEFAULT '',
  attachment_size INTEGER NOT NULL DEFAULT 0,
  audience        TEXT NOT NULL DEFAULT 'picked' CHECK (audience IN ('all', 'manager', 'list', 'picked')),
  audience_label  TEXT NOT NULL DEFAULT '',
  skipped         JSONB NOT NULL DEFAULT '[]'::jsonb,
  logged_done_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS email_blast_recipients (
  id            BIGSERIAL PRIMARY KEY,
  blast_id      BIGINT NOT NULL REFERENCES email_blasts (id) ON DELETE CASCADE,
  account_id    TEXT NOT NULL,
  account_name  TEXT NOT NULL DEFAULT '',
  contact_name  TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  provider_id   TEXT NOT NULL DEFAULT '',
  error         TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS email_blast_recipients_blast_idx ON email_blast_recipients (blast_id);
CREATE INDEX IF NOT EXISTS email_blast_recipients_queued_idx ON email_blast_recipients (created_at, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS email_blast_recipients_sent_idx ON email_blast_recipients (sent_at) WHERE sent_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS email_blast_optouts (
  account_id  TEXT PRIMARY KEY,
  email       TEXT NOT NULL DEFAULT '',
  blast_id    BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
