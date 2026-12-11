-- 118: Site photos for the team (Dec 2026).
--
-- The setup wizard's site survey photos (photo_index, kind 'Site survey') show
-- to the sub currently assigned to the account, in the sub portal. The office
-- can hide a photo from the team with "Hide from team".
--
--   hidden_from_team   NULL  = not chosen yet: hidden when the photo's label
--                              names an alarm, keys or a code (lib/sitePhotos.ts)
--                      true  = hidden from the sub
--                      false = shown to the sub
--
-- No backfill: NULL keeps the default rule. Only adds a column.

ALTER TABLE photo_index ADD COLUMN IF NOT EXISTS hidden_from_team BOOLEAN;
