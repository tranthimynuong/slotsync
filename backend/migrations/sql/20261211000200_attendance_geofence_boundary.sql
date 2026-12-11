ALTER TABLE slotsync.attendance_geofences
    ADD COLUMN boundary JSONB,
    ADD CONSTRAINT attendance_geofence_boundary_array
        CHECK (boundary IS NULL OR jsonb_typeof(boundary) = 'array');
