-- 103: editable maintenance reminders per vehicle (Equipment -> Vehicles ->
-- Reminders). Office only.
--
-- Reminders live in the existing vehicle_service_items table (one row per
-- reminder: name = the service type, every interval_miles and/or
-- interval_months, whichever comes first, counted from last_done_mileage /
-- last_done_date; active = the on/off switch). Logging a service of that
-- type resets it. No new tables or columns are needed.
--
-- This migration only makes sure every vehicle has its default: Oil change
-- every 5,000 mi, on. A vehicle that already has an oil change reminder (on
-- or off) is left as it is. Other services start off until someone adds them.
--
-- Only adds rows. Running it again changes nothing.

INSERT INTO vehicle_service_items (vehicle_id, name, interval_miles, interval_months, sort_order, active)
SELECT v.id, 'Oil change', 5000, NULL, 0, TRUE
FROM vehicles v
WHERE NOT EXISTS (
  SELECT 1 FROM vehicle_service_items i WHERE i.vehicle_id = v.id AND lower(btrim(i.name)) = 'oil change'
);
