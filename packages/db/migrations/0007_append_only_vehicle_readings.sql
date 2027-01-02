-- vehicle_readings is append-only (spec §6: the history of readings is not overwritten): the
-- database refuses to change or remove a reading, whatever the server does. A wrong reading is
-- followed by a correct one, with a reason.
CREATE TRIGGER `vehicle_readings_no_update` BEFORE UPDATE ON `vehicle_readings`
BEGIN
	SELECT RAISE(ABORT, 'vehicle_readings is append-only: readings are never changed');
END;
--> statement-breakpoint
CREATE TRIGGER `vehicle_readings_no_delete` BEFORE DELETE ON `vehicle_readings`
BEGIN
	SELECT RAISE(ABORT, 'vehicle_readings is append-only: readings are never removed');
END;
