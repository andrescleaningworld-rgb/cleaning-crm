-- 102: Equipment -> Vehicles tied to Bouncie for maintenance (office only).
--
-- Each Equipment vehicle can be linked to one Bouncie vehicle. Its mileage is
-- then read from Bouncie's odometer once a day (and with Refresh), for every
-- linked vehicle, whether or not Track visits is on. Only the odometer number
-- is read: never a location. lib/pg/vehicle-maintenance.ts.
--
-- Only OIL CHANGES get a reminder, by mileage only (every N miles, 5,000 by
-- default). Everything else (tires, alignment, brakes, inspection...) is just
-- logged. When the oil change is due within 500 mi or overdue, one paper goes
-- on the Pin Board in Andrés's square (item_id 'oil:<vehicle>:<mileage of the
-- last oil change>', so it goes up once per oil change); logging an oil
-- change takes it down.
--
-- vehicles.bouncie_imei              the linked Bouncie vehicle (bouncie_vehicles.imei, migration 101).
--                                    One Equipment vehicle per Bouncie vehicle.
-- vehicle_mileage_readings.source    adds 'bouncie' (a reading from Bouncie's odometer).
-- vehicle_service_items              oil change reminders become mileage only
--                                    (interval_months emptied); every other
--                                    reminder is switched off (kept, not deleted).
--
-- Running it again changes nothing.

ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS bouncie_imei TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS vehicles_bouncie_imei_idx ON vehicles (bouncie_imei) WHERE bouncie_imei IS NOT NULL;

ALTER TABLE vehicle_mileage_readings DROP CONSTRAINT IF EXISTS vehicle_mileage_readings_source_check;
ALTER TABLE vehicle_mileage_readings ADD CONSTRAINT vehicle_mileage_readings_source_check
  CHECK (source IN ('tablet', 'office', 'service', 'bouncie'));

-- Oil change: by mileage only.
UPDATE vehicle_service_items SET interval_months = NULL
WHERE lower(btrim(name)) = 'oil change' AND interval_months IS NOT NULL;

-- Every other reminder: off (only oil changes remind now).
UPDATE vehicle_service_items SET active = FALSE
WHERE lower(btrim(name)) <> 'oil change' AND active;
