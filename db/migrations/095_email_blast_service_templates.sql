-- 095: Email Blast — three ready-made Service notice templates
-- (email_blast_templates, migration 094), next to "First Call announcement":
--
--   Holiday plans            ask customers for their holiday closures
--   Weather / snow update    cleanings delayed or moved by the weather
--   General service update   any other news about their service
--
-- Customers answer by replying to the email (no buttons). Text in
-- [BRACKETS] is filled in before sending; the confirm screen warns while
-- any is left. Customer-facing: never says "sub".
--
-- Only adds them: a template with the same name already there is left as it
-- is. Nothing existing changes. Safe to run twice.

INSERT INTO email_blast_templates (name, kind, subject, body, created_by)
VALUES (
  'Holiday plans',
  'service',
  'Holiday cleaning schedule: let us know your plans',
  E'Hi {{customer_name}},\n\nThe holidays are coming up, and we want to make sure your cleaning schedule fits your plans at {{account_name}}.\n\nPlease reply to this email and let us know:\n- Days you''ll be closed, so we can skip or move those cleanings\n- Any extra cleaning you''d like before or after the holidays\n- Any changes to access, alarms or keys during the holidays\n\nIf nothing changes, no reply is needed. We''ll keep your regular schedule.\n\nHappy holidays from all of us,\nCleaning World Inc.',
  'migration 095'
)
ON CONFLICT DO NOTHING;

INSERT INTO email_blast_templates (name, kind, subject, body, created_by)
VALUES (
  'Weather / snow update',
  'service',
  'Weather update for your cleaning at {{account_name}}',
  E'Hi {{customer_name}},\n\nBecause of [WEATHER], cleanings on [DATE] may be delayed or moved. We''ll make up any missed cleaning as soon as it''s safe. If your building will be closed, just reply to let us know.\n\nThank you for understanding,\nCleaning World Inc.',
  'migration 095'
)
ON CONFLICT DO NOTHING;

INSERT INTO email_blast_templates (name, kind, subject, body, created_by)
VALUES (
  'General service update',
  'service',
  'An update from Cleaning World',
  E'Hi {{customer_name}},\n\n[YOUR MESSAGE]\n\nIf you have any questions, just reply to this email.\n\nThank you,\nCleaning World Inc.',
  'migration 095'
)
ON CONFLICT DO NOTHING;
