-- 097: CW Now "camera first" on the Photo Checklist screen
-- (app/porter/[code]/CrewPhotoChecklist.tsx, built on 085).
--
-- photo_index.device       the phone a Photo Checklist photo was taken on
--                          ("iPhone", "Android · SM-S918U"), burned on the
--                          stamp and kept here. '' = not known.
-- photo_index.gps_address  the street address where it was taken: the
--                          account's own address when the phone was on site,
--                          else the address Google gives for the phone's
--                          location; '' = no location or no address found.
--                          (The coordinates are already saved, migration 082.)
-- checklist_templates.checklist_rule
--                          'optional' (the default for every account: photos
--                          alone are enough, "Finish anyway?" as before) or
--                          'required' (Finish stays off until every item is
--                          checked, has a photo, or is "Can't do" with a
--                          reason). Set in the account's CW Now card.
--
-- Only adds columns; every existing row gets the default. No row is changed.
-- The app works before this runs: no device or address is kept and every
-- account is Optional. Safe to run twice. Take a Neon backup branch first.

ALTER TABLE photo_index ADD COLUMN IF NOT EXISTS device      TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_index ADD COLUMN IF NOT EXISTS gps_address TEXT NOT NULL DEFAULT '';

ALTER TABLE checklist_templates ADD COLUMN IF NOT EXISTS checklist_rule TEXT NOT NULL DEFAULT 'optional';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checklist_templates_checklist_rule_check') THEN
    ALTER TABLE checklist_templates ADD CONSTRAINT checklist_templates_checklist_rule_check CHECK (checklist_rule IN ('optional', 'required'));
  END IF;
END $$;
