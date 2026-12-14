-- GPS accuracy tolerance, factory network allowlist, dynamic gate QR, and anti-fraud telemetry.

-- 1. Extend attendance_geofences with anti-fraud & edge tolerance controls
ALTER TABLE slotsync.attendance_geofences
    ADD COLUMN IF NOT EXISTS edge_tolerance_m INTEGER NOT NULL DEFAULT 20
        CHECK (edge_tolerance_m BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS allowed_cidrs TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
    ADD COLUMN IF NOT EXISTS network_mode TEXT NOT NULL DEFAULT 'SIGNAL'
        CHECK (network_mode IN ('OFF', 'SIGNAL', 'STRICT')),
    ADD COLUMN IF NOT EXISTS require_gate_qr BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS qr_window_seconds INTEGER NOT NULL DEFAULT 30
        CHECK (qr_window_seconds BETWEEN 15 AND 120);

-- 2. Dynamic QR kiosk gates at factory entrances
CREATE TABLE IF NOT EXISTS slotsync.attendance_gates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    geofence_id UUID NOT NULL REFERENCES slotsync.attendance_geofences(id) ON DELETE CASCADE,
    gate_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    secret_key TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_attendance_gates_geofence_active
    ON slotsync.attendance_gates (geofence_id, is_active);

-- 3. Extend attendance_events with anti-fraud scoring and privacy-preserving hashes
ALTER TABLE slotsync.attendance_events
    ADD COLUMN IF NOT EXISTS risk_score INTEGER NOT NULL DEFAULT 0
        CHECK (risk_score BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS risk_level TEXT NOT NULL DEFAULT 'LOW'
        CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
    ADD COLUMN IF NOT EXISTS fraud_flags TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
    ADD COLUMN IF NOT EXISTS device_hash TEXT NULL,
    ADD COLUMN IF NOT EXISTS coord_hash TEXT NULL,
    ADD COLUMN IF NOT EXISTS gate_id UUID NULL REFERENCES slotsync.attendance_gates(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_attendance_events_device_occurred
    ON slotsync.attendance_events (device_hash, occurred_at DESC)
    WHERE device_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_attendance_events_emp_coord_hash
    ON slotsync.attendance_events (employee_id, coord_hash)
    WHERE coord_hash IS NOT NULL;

-- 4. SECURITY DEFINER helpers for RLS-safe anti-fraud verification
CREATE OR REPLACE FUNCTION slotsync.get_gate_verification_material(p_gate_code TEXT)
RETURNS TABLE(gate_id UUID, geofence_id UUID, secret_key TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT g.id, g.geofence_id, g.secret_key
    FROM slotsync.attendance_gates g
    WHERE g.gate_code = p_gate_code
      AND g.is_active = TRUE
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION slotsync.count_other_employees_on_device(
    p_device_hash TEXT,
    p_employee_id UUID,
    p_since TIMESTAMPTZ
) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT COUNT(DISTINCT e.employee_id)::INTEGER
    FROM slotsync.attendance_events e
    WHERE e.device_hash = p_device_hash
      AND e.employee_id <> p_employee_id
      AND e.occurred_at >= p_since;
$$;

-- 5. Enable RLS on attendance_gates and grant runtime permissions
ALTER TABLE slotsync.attendance_gates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_attendance_gates_hr ON slotsync.attendance_gates;
CREATE POLICY p_attendance_gates_hr ON slotsync.attendance_gates FOR ALL
    USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_attendance_gates_kiosk_read ON slotsync.attendance_gates;
CREATE POLICY p_attendance_gates_kiosk_read ON slotsync.attendance_gates FOR SELECT
    USING (slotsync.current_app_role() IN ('HR', 'MANAGER', 'SHIFT_LEAD') AND is_active);

REVOKE ALL ON FUNCTION slotsync.get_gate_verification_material(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION slotsync.count_other_employees_on_device(TEXT, UUID, TIMESTAMPTZ) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slotsync_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON slotsync.attendance_gates TO slotsync_api;
        GRANT EXECUTE ON FUNCTION slotsync.get_gate_verification_material(TEXT) TO slotsync_api;
        GRANT EXECUTE ON FUNCTION slotsync.count_other_employees_on_device(TEXT, UUID, TIMESTAMPTZ) TO slotsync_api;

        DROP POLICY IF EXISTS api_read ON slotsync.attendance_gates;
        DROP POLICY IF EXISTS api_write ON slotsync.attendance_gates;
        CREATE POLICY api_read ON slotsync.attendance_gates FOR SELECT TO slotsync_api
            USING (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD') AND is_active)
            );
        CREATE POLICY api_write ON slotsync.attendance_gates FOR ALL TO slotsync_api
            USING (slotsync.current_app_role() = 'HR')
            WITH CHECK (slotsync.current_app_role() = 'HR');
    END IF;
END $$;
