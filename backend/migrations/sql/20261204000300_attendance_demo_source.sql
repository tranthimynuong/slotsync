-- Historical simulation events remain distinguishable from real employee punches.
ALTER TABLE slotsync.attendance_events DROP CONSTRAINT IF EXISTS attendance_events_source_check;
ALTER TABLE slotsync.attendance_events ADD CONSTRAINT attendance_events_source_check
    CHECK (source IN ('HR_MANUAL', 'IMPORT_CSV', 'DEVICE', 'ADJUSTMENT', 'EMPLOYEE_GEOFENCE', 'DEMO_SEED'));
