-- 110: onboarding to-dos linked to their new-account step (lib/pg/flow-todo-links.ts).
--
--   todos.flow_step   the new-account step a hand-made "New Account Onboarding"
--                     to-do belongs to ('packet', 'sub', 'call', 'survey',
--                     'walkthrough', 'startDate', 'followUp'), '' = none.
--                     The four to-dos the steps make by themselves keep their
--                     own link (todos.flow_key, migration 077).
--   "Follow-up" visit type: added to the saved Settings -> Visit types list
--                     when one was saved (otherwise the built-in list has it).
--
-- Nothing is deleted; every existing to-do starts with flow_step ''.

ALTER TABLE todos ADD COLUMN IF NOT EXISTS flow_step TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS todos_flow_step_idx ON todos (flow_step) WHERE flow_step <> '';

UPDATE feature_settings
SET value = jsonb_set(value, '{active}', COALESCE(value->'active', '[]'::jsonb) || '["Follow-up"]'::jsonb), updated_at = now()
WHERE key = 'visitTypes'
  AND jsonb_typeof(value->'active') = 'array'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(value->'active') t WHERE lower(t) = 'follow-up')
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(value->'inactive', '[]'::jsonb)) t WHERE lower(t) = 'follow-up');
