-- Apply after 20261202000100_v6_governance_payroll_rls.sql.
CREATE TABLE IF NOT EXISTS slotsync.attendance_geofences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    radius_m INTEGER NOT NULL CHECK (radius_m BETWEEN 30 AND 2000),
    max_accuracy_m INTEGER NOT NULL DEFAULT 100 CHECK (max_accuracy_m BETWEEN 10 AND 500),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID REFERENCES slotsync.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_geofence_active ON slotsync.attendance_geofences (is_active) WHERE is_active;
ALTER TABLE slotsync.attendance_geofences ENABLE ROW LEVEL SECURITY;
CREATE POLICY p_attendance_geofence_hr ON slotsync.attendance_geofences FOR ALL
    USING (slotsync.current_app_role() = 'HR') WITH CHECK (slotsync.current_app_role() = 'HR');
CREATE POLICY p_attendance_geofence_employee ON slotsync.attendance_geofences FOR SELECT
    USING (slotsync.current_app_role() = 'EMPLOYEE' AND is_active);
CREATE POLICY p_attendance_event_employee_checkin ON slotsync.attendance_events FOR INSERT
    WITH CHECK (slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id()
        AND source = 'EMPLOYEE_GEOFENCE'
        AND created_by = slotsync.current_app_user_id());
ALTER TABLE slotsync.attendance_events DROP CONSTRAINT IF EXISTS attendance_events_source_check;
ALTER TABLE slotsync.attendance_events ADD CONSTRAINT attendance_events_source_check
    CHECK (source IN ('HR_MANUAL', 'IMPORT_CSV', 'DEVICE', 'ADJUSTMENT', 'EMPLOYEE_GEOFENCE'));
