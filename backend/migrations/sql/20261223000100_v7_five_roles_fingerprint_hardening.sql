-- =============================================================================
-- SlotSync v7 Hardening Migration:
--   1. Standardize 5 core roles (ADMIN, MANAGER, TEAM_LEAD, HR, EMPLOYEE);
--      migrate SHIFT_LEAD -> MANAGER and remove SHIFT_LEAD from RLS & data.
--   2. Remove GPS/Geofence/QR attendance tables, columns & functions;
--      standardize fingerprint device attendance (source = 'DEVICE', device_code).
--   3. Harden RLS, triggers & constraints (shift_swap_requests, attendance_entries,
--      guard_locked_timesheet APPROVED+LOCKED, UNIQUE NULLS NOT DISTINCT,
--      employee_team_history GiST EXCLUDE, pending_ot_minutes >= 0).
--   4. Sync v7 defaults (shift_templates 480/240, rule_versions 6/240/2400/12000,
--      payroll_policies regional_minimum_wage & bhtn_salary_cap).
--   5. Add 9 hot-path indexes & set_updated_at() triggers for post-v5 tables.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Standardize 5 Core Roles (remove SHIFT_LEAD from data & policies)
-- -----------------------------------------------------------------------------
UPDATE slotsync.users
SET role = 'MANAGER'
WHERE role::TEXT = 'SHIFT_LEAD';

ALTER TABLE slotsync.users
    DROP CONSTRAINT IF EXISTS ck_users_five_core_roles;
ALTER TABLE slotsync.users
    ADD CONSTRAINT ck_users_five_core_roles
    CHECK (role::TEXT IN ('ADMIN', 'MANAGER', 'TEAM_LEAD', 'HR', 'EMPLOYEE'));

-- Update legacy role_permissions table if present
DO $$
BEGIN
    IF to_regclass('slotsync.role_permissions') IS NOT NULL THEN
        DELETE FROM slotsync.role_permissions WHERE role::TEXT = 'SHIFT_LEAD';
    END IF;
END $$;

-- Normalize attendance_entries.confirmed_by_lead_role to TEAM_LEAD only
ALTER TABLE slotsync.attendance_entries DISABLE TRIGGER attendance_entries_locked_guard;
UPDATE slotsync.attendance_entries
SET confirmed_by_lead_role = 'TEAM_LEAD'
WHERE confirmed_by_lead_role = 'SHIFT_LEAD';
ALTER TABLE slotsync.attendance_entries ENABLE TRIGGER attendance_entries_locked_guard;

ALTER TABLE slotsync.attendance_entries
    DROP CONSTRAINT IF EXISTS attendance_entries_lead_role_value;
ALTER TABLE slotsync.attendance_entries
    ADD CONSTRAINT attendance_entries_lead_role_value
    CHECK (confirmed_by_lead_role IS NULL OR confirmed_by_lead_role = 'TEAM_LEAD');

-- Drop obsolete SHIFT_LEAD helper function
DROP FUNCTION IF EXISTS slotsync.is_active_shift_lead(UUID);

-- -----------------------------------------------------------------------------
-- 2. Remove GPS / Geofence / QR Attendance & Standardize Fingerprint DEVICE
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS slotsync.get_gate_verification_material(TEXT);
DROP FUNCTION IF EXISTS slotsync.count_other_employees_on_device(TEXT, UUID, TIMESTAMPTZ);

-- Normalize any historical EMPLOYEE_GEOFENCE rows before tightening CHECK constraint
UPDATE slotsync.attendance_events
SET source = 'DEVICE'
WHERE source = 'EMPLOYEE_GEOFENCE';

DROP INDEX IF EXISTS slotsync.ix_attendance_events_device_occurred;
DROP INDEX IF EXISTS slotsync.ix_attendance_events_emp_coord_hash;

ALTER TABLE slotsync.attendance_events
    ADD COLUMN IF NOT EXISTS device_code TEXT NULL;

ALTER TABLE slotsync.attendance_events
    DROP COLUMN IF EXISTS gate_id,
    DROP COLUMN IF EXISTS risk_score,
    DROP COLUMN IF EXISTS risk_level,
    DROP COLUMN IF EXISTS fraud_flags,
    DROP COLUMN IF EXISTS device_hash,
    DROP COLUMN IF EXISTS coord_hash;

ALTER TABLE slotsync.attendance_events
    DROP CONSTRAINT IF EXISTS attendance_events_source_check;
ALTER TABLE slotsync.attendance_events
    ADD CONSTRAINT attendance_events_source_check
    CHECK (source IN ('HR_MANUAL', 'IMPORT_CSV', 'DEVICE', 'ADJUSTMENT', 'DEMO_SEED'));

DROP TABLE IF EXISTS slotsync.attendance_gates CASCADE;
DROP TABLE IF EXISTS slotsync.attendance_geofences CASCADE;
DROP TABLE IF EXISTS slotsync.data_privacy_consents CASCADE;

-- -----------------------------------------------------------------------------
-- 3. Update Helper Functions (5 Roles Only) & Harden Triggers / Constraints
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION slotsync.can_read_employee(emp UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER', 'HR')
    OR (slotsync.current_app_role() = 'EMPLOYEE' AND EXISTS (
        SELECT 1 FROM slotsync.employees e
        WHERE e.id = emp AND e.user_id = slotsync.current_app_user_id()))
    OR (slotsync.current_app_role() = 'TEAM_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employees e
        JOIN slotsync.teams t ON t.id = e.team_id
        WHERE e.id = emp AND t.lead_user_id = slotsync.current_app_user_id() AND t.is_active));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_module(mod UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER', 'HR')
    OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'EMPLOYEE') AND EXISTS (
        SELECT 1 FROM slotsync.employee_modules em
        WHERE em.module_id = mod AND slotsync.can_read_employee(em.employee_id)));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_write_module(mod UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() = 'MANAGER';
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_annual(plan UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT EXISTS (
        SELECT 1 FROM slotsync.annual_operating_plans p
        WHERE p.id = plan
          AND slotsync.current_app_role() IN ('MANAGER', 'HR', 'TEAM_LEAD')
          AND (p.module_id IS NULL OR slotsync.can_read_module(p.module_id))
    );
$$;

CREATE OR REPLACE FUNCTION slotsync.can_write_week(week DATE) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() = 'MANAGER';
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_version(ver UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER', 'HR')
    OR (slotsync.current_app_role() = 'TEAM_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.assignments a
        JOIN slotsync.teams t ON t.id = a.home_team_id OR t.id = a.assigned_team_id
        WHERE a.version_id = ver AND t.lead_user_id = slotsync.current_app_user_id()))
    OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
        EXISTS (
            SELECT 1 FROM slotsync.assignments a
            JOIN slotsync.schedule_versions v ON v.id = a.version_id
            WHERE v.id = ver AND v.status = 'PUBLISHED' AND a.employee_id = slotsync.current_app_employee_id()
        )
        OR EXISTS (
            SELECT 1 FROM slotsync.overtime_requests o
            WHERE o.version_id = ver AND o.employee_id = slotsync.current_app_employee_id()
        )
    ));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_attendance(emp UUID, day DATE) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() IN ('HR', 'MANAGER')
    OR (slotsync.current_app_role() = 'EMPLOYEE' AND emp = slotsync.current_app_employee_id())
    OR (slotsync.current_app_role() = 'TEAM_LEAD' AND (
        EXISTS (
            SELECT 1 FROM slotsync.employee_team_history eth
            JOIN slotsync.teams t ON t.id = eth.team_id
            WHERE eth.employee_id = emp
              AND eth.valid_from <= day
              AND (eth.valid_to IS NULL OR eth.valid_to >= day)
              AND t.lead_user_id = slotsync.current_app_user_id()
              AND t.is_active
        )
        OR (
            NOT EXISTS (SELECT 1 FROM slotsync.employee_team_history eth2 WHERE eth2.employee_id = emp)
            AND EXISTS (
                SELECT 1 FROM slotsync.employees e
                JOIN slotsync.teams t ON t.id = e.team_id
                WHERE e.id = emp AND t.lead_user_id = slotsync.current_app_user_id() AND t.is_active
            )
        )
    ));
$$;

CREATE OR REPLACE FUNCTION slotsync.lock_open_timesheet_period(p_period_id UUID, p_work_date DATE)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_row RECORD;
BEGIN
    IF v_role NOT IN ('HR', 'MANAGER', 'TEAM_LEAD', 'EMPLOYEE') THEN
        RAISE EXCEPTION 'ERR_FORBIDDEN: unauthorized period lock' USING ERRCODE = '42501';
    END IF;
    IF p_period_id IS NOT NULL THEN
        SELECT id, status INTO v_row FROM slotsync.timesheet_periods WHERE id = p_period_id FOR UPDATE;
    ELSE
        SELECT id, status INTO v_row FROM slotsync.timesheet_periods
        WHERE period_month = date_trunc('month', p_work_date)::DATE FOR UPDATE;
    END IF;
    IF v_row.id IS NULL THEN
        RETURN NULL;
    END IF;
    IF v_row.status = 'LOCKED' THEN
        RAISE EXCEPTION 'ERR_TIMESHEET_LOCKED: original attendance is immutable' USING ERRCODE = '23514';
    END IF;
    IF v_row.status = 'APPROVED' THEN
        RAISE EXCEPTION 'ERR_TIMESHEET_APPROVED: return approved period to OPEN before editing' USING ERRCODE = '23514';
    END IF;
    RETURN v_row.id;
END;
$$;

CREATE OR REPLACE FUNCTION slotsync.refresh_employee_timesheet_line(p_period_id UUID, p_employee_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_line RECORD;
    v_extra_paid INTEGER := 0;
    v_extra_unpaid INTEGER := 0;
BEGIN
    IF v_role NOT IN ('HR', 'MANAGER', 'TEAM_LEAD') THEN
        RAISE EXCEPTION 'ERR_FORBIDDEN: unauthorized timesheet refresh' USING ERRCODE = '42501';
    END IF;
    SELECT id, snapshot_meta INTO v_line
    FROM slotsync.timesheet_lines
    WHERE period_id = p_period_id AND employee_id = p_employee_id
    FOR UPDATE;
    IF v_line.id IS NULL THEN
        RETURN;
    END IF;
    v_extra_paid := COALESCE((v_line.snapshot_meta->>'extra_paid_leave_minutes')::INTEGER, 0);
    v_extra_unpaid := COALESCE((v_line.snapshot_meta->>'extra_unpaid_leave_minutes')::INTEGER, 0);

    UPDATE slotsync.timesheet_lines tl
    SET
        actual_worked_minutes = agg.actual_worked,
        regular_minutes = agg.regular_mins,
        paid_leave_minutes = agg.paid_leave + v_extra_paid,
        unpaid_leave_minutes = agg.unpaid_leave + v_extra_unpaid,
        night_minutes = agg.night_mins,
        ot_weekday_minutes = agg.ot_wd,
        ot_weekend_minutes = agg.ot_we,
        ot_holiday_minutes = agg.ot_hol,
        ot_night_weekday_minutes = agg.ot_n_wd,
        ot_night_weekend_minutes = agg.ot_n_we,
        ot_night_holiday_minutes = agg.ot_n_hol,
        pending_ot_minutes = agg.pending_ot,
        late_minutes = agg.late_mins,
        early_leave_minutes = agg.early_mins,
        unresolved_anomalies = agg.unresolved_cnt
    FROM (
        SELECT
            COALESCE(SUM(actual_worked_minutes), 0) AS actual_worked,
            COALESCE(SUM(regular_minutes), 0) AS regular_mins,
            COALESCE(SUM(paid_leave_minutes), 0) AS paid_leave,
            COALESCE(SUM(unpaid_leave_minutes), 0) AS unpaid_leave,
            COALESCE(SUM(night_minutes), 0) AS night_mins,
            COALESCE(SUM(ot_weekday_minutes), 0) AS ot_wd,
            COALESCE(SUM(ot_weekend_minutes), 0) AS ot_we,
            COALESCE(SUM(ot_holiday_minutes), 0) AS ot_hol,
            COALESCE(SUM(ot_night_weekday_minutes), 0) AS ot_n_wd,
            COALESCE(SUM(ot_night_weekend_minutes), 0) AS ot_n_we,
            COALESCE(SUM(ot_night_holiday_minutes), 0) AS ot_n_hol,
            COALESCE(SUM(pending_ot_minutes), 0) AS pending_ot,
            COALESCE(SUM(late_minutes), 0) AS late_mins,
            COALESCE(SUM(early_leave_minutes), 0) AS early_mins,
            COALESCE(SUM(CASE WHEN anomaly_code IS NOT NULL AND NOT anomaly_resolved THEN 1 ELSE 0 END), 0) AS unresolved_cnt
        FROM slotsync.attendance_entries
        WHERE period_id = p_period_id AND employee_id = p_employee_id
    ) agg
    WHERE tl.id = v_line.id;
END;
$$;

-- Tighten guard_attendance_entry_ops_update():
--   TEAM_LEAD may ONLY confirm presence (confirmed_by_lead_*, resolution_note, updated_at);
--   cannot modify OT approval, OT minutes, manager confirmation, or worked hours.
--   MANAGER may confirm anomalies/OT/manager fields (or apply approved adjustment).
CREATE OR REPLACE FUNCTION slotsync.guard_attendance_entry_ops_update() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_adj_actor TEXT := NULLIF(current_setting('slotsync.adjustment_actor', TRUE), '');
BEGIN
    IF v_role = 'MANAGER' AND v_adj_actor IS NOT NULL AND v_adj_actor = slotsync.current_app_user_id()::TEXT THEN
        RETURN NEW;
    END IF;

    IF v_role = 'TEAM_LEAD' THEN
        IF (to_jsonb(NEW) - ARRAY['confirmed_by_lead_id', 'confirmed_by_lead_role', 'confirmed_by_lead_at', 'resolution_note', 'updated_at'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['confirmed_by_lead_id', 'confirmed_by_lead_role', 'confirmed_by_lead_at', 'resolution_note', 'updated_at'])
        THEN
            RAISE EXCEPTION 'ERR_FORBIDDEN: TEAM_LEAD may only confirm presence, not OT or manager fields' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    IF v_role = 'MANAGER' THEN
        IF NEW.period_id IS DISTINCT FROM OLD.period_id
           OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
           OR NEW.work_date IS DISTINCT FROM OLD.work_date
           OR NEW.shift_id IS DISTINCT FROM OLD.shift_id
           OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id
           OR NEW.check_in_event_id IS DISTINCT FROM OLD.check_in_event_id
           OR NEW.check_out_event_id IS DISTINCT FROM OLD.check_out_event_id
           OR NEW.check_in_at IS DISTINCT FROM OLD.check_in_at
           OR NEW.check_out_at IS DISTINCT FROM OLD.check_out_at
           OR NEW.scheduled_minutes IS DISTINCT FROM OLD.scheduled_minutes
           OR NEW.break_minutes IS DISTINCT FROM OLD.break_minutes
           OR NEW.actual_worked_minutes IS DISTINCT FROM OLD.actual_worked_minutes
           OR NEW.regular_minutes IS DISTINCT FROM OLD.regular_minutes
           OR NEW.night_minutes IS DISTINCT FROM OLD.night_minutes
           OR NEW.paid_leave_minutes IS DISTINCT FROM OLD.paid_leave_minutes
           OR NEW.unpaid_leave_minutes IS DISTINCT FROM OLD.unpaid_leave_minutes
           OR NEW.late_minutes IS DISTINCT FROM OLD.late_minutes
           OR NEW.early_leave_minutes IS DISTINCT FROM OLD.early_leave_minutes
           OR NEW.confirmed_by_lead_id IS DISTINCT FROM OLD.confirmed_by_lead_id
           OR NEW.confirmed_by_lead_role IS DISTINCT FROM OLD.confirmed_by_lead_role
           OR NEW.confirmed_by_lead_at IS DISTINCT FROM OLD.confirmed_by_lead_at
        THEN
            RAISE EXCEPTION 'ERR_FORBIDDEN: MANAGER may only update manager confirmation, anomaly resolution, or OT approval fields' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- Extend guard_locked_timesheet() to protect BOTH LOCKED and APPROVED periods
CREATE OR REPLACE FUNCTION slotsync.guard_locked_timesheet() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
DECLARE old_period UUID; new_period UUID; p RECORD;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_period := OLD.period_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_period := NEW.period_id; END IF;
    FOR p IN SELECT id, status FROM slotsync.timesheet_periods
        WHERE id IN (old_period, new_period) ORDER BY id FOR UPDATE
    LOOP
        IF p.status = 'LOCKED' THEN
            RAISE EXCEPTION 'ERR_TIMESHEET_LOCKED: original attendance is immutable' USING ERRCODE = '23514';
        END IF;
        IF p.status = 'APPROVED' THEN
            RAISE EXCEPTION 'ERR_TIMESHEET_APPROVED: approved timesheet period is immutable until returned to OPEN' USING ERRCODE = '23514';
        END IF;
    END LOOP;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

-- Only MANAGER may publish schedule_versions
CREATE OR REPLACE FUNCTION slotsync.guard_version_runtime_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
BEGIN
    IF current_user = 'slotsync_api' AND slotsync.current_app_role() IN ('HR', 'EMPLOYEE') THEN
        IF (to_jsonb(NEW) - ARRAY['readiness', 'updated_at']) IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['readiness', 'updated_at']) THEN
            RAISE EXCEPTION 'Only readiness invalidation is allowed' USING ERRCODE = '42501';
        END IF;
    END IF;
    IF current_user = 'slotsync_api' AND NEW.status = 'PUBLISHED' AND slotsync.current_app_role() <> 'MANAGER' THEN
        RAISE EXCEPTION 'Only MANAGER can publish' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

-- Fix uq_attendance_entry_period_emp_day_shift using UNIQUE NULLS NOT DISTINCT
ALTER TABLE slotsync.attendance_entries
    DROP CONSTRAINT IF EXISTS uq_attendance_entry_period_emp_day_shift;
ALTER TABLE slotsync.attendance_entries
    ADD CONSTRAINT uq_attendance_entry_period_emp_day_shift
    UNIQUE NULLS NOT DISTINCT (period_id, employee_id, work_date, shift_id);

-- CHECK pending_ot_minutes >= 0 on attendance_entries and timesheet_lines
ALTER TABLE slotsync.attendance_entries
    DROP CONSTRAINT IF EXISTS ck_attendance_entries_pending_ot_nonneg;
ALTER TABLE slotsync.attendance_entries
    ADD CONSTRAINT ck_attendance_entries_pending_ot_nonneg
    CHECK (pending_ot_minutes >= 0);

ALTER TABLE slotsync.timesheet_lines
    DROP CONSTRAINT IF EXISTS ck_timesheet_lines_pending_ot_nonneg;
ALTER TABLE slotsync.timesheet_lines
    ADD CONSTRAINT ck_timesheet_lines_pending_ot_nonneg
    CHECK (pending_ot_minutes >= 0);

-- GiST EXCLUDE constraint on employee_team_history to prevent overlapping intervals
ALTER TABLE slotsync.employee_team_history
    DROP CONSTRAINT IF EXISTS ex_employee_team_history_no_overlap;
ALTER TABLE slotsync.employee_team_history
    ADD CONSTRAINT ex_employee_team_history_no_overlap
    EXCLUDE USING gist (
        employee_id WITH =,
        daterange(valid_from, COALESCE(valid_to + 1, 'infinity'::DATE), '[)') WITH &&
    );

-- Harden shift_swap_requests: CHECK mode/status/target & lock OT/target_assignment_id on EMPLOYEE update
ALTER TABLE slotsync.shift_swap_requests
    DROP CONSTRAINT IF EXISTS ck_shift_swap_mode_status_target;
ALTER TABLE slotsync.shift_swap_requests
    ADD CONSTRAINT ck_shift_swap_mode_status_target CHECK (
        (mode = 'OPEN' AND status = 'OPEN' AND target_employee_id IS NULL AND target_assignment_id IS NULL)
        OR (mode = 'OPEN' AND status <> 'OPEN')
        OR (mode = 'DIRECT' AND status <> 'OPEN' AND (
            target_employee_id IS NOT NULL OR status IN ('CANCELLED', 'EXPIRED', 'REJECTED')
        ))
    );

ALTER TABLE slotsync.shift_swap_requests
    DROP CONSTRAINT IF EXISTS ck_shift_swap_approval_target;
ALTER TABLE slotsync.shift_swap_requests
    ADD CONSTRAINT ck_shift_swap_approval_target CHECK (
        status NOT IN ('PENDING_APPROVAL', 'APPROVED') OR target_employee_id IS NOT NULL
    );

CREATE OR REPLACE FUNCTION slotsync.guard_shift_swap_mutation() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_emp UUID := slotsync.current_app_employee_id();
BEGIN
    IF current_user <> 'slotsync_api' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM slotsync.assignments a
            JOIN slotsync.schedule_versions v ON v.id = a.version_id
            WHERE a.id = NEW.requester_assignment_id
              AND a.version_id = NEW.version_id
              AND a.employee_id = NEW.requester_employee_id
              AND a.shift_id = NEW.shift_id
              AND a.position_id = NEW.position_id
              AND v.week_start = NEW.week_start
              AND v.status = 'PUBLISHED'
        ) THEN
            RAISE EXCEPTION 'Invalid source assignment for shift swap' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- Immutable columns on UPDATE
    IF (NEW.version_id, NEW.week_start, NEW.requester_employee_id, NEW.requester_assignment_id,
        NEW.shift_id, NEW.position_id, NEW.segment_no, NEW.mode)
       IS DISTINCT FROM
       (OLD.version_id, OLD.week_start, OLD.requester_employee_id, OLD.requester_assignment_id,
        OLD.shift_id, OLD.position_id, OLD.segment_no, OLD.mode) THEN
        RAISE EXCEPTION 'Immutable shift swap fields cannot be modified' USING ERRCODE = '42501';
    END IF;

    IF v_role = 'EMPLOYEE' THEN
        IF NEW.status = 'APPROVED'
           OR NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id
           OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
           OR NEW.resulting_version_id IS DISTINCT FROM OLD.resulting_version_id
           OR NEW.requester_overtime_minutes IS DISTINCT FROM OLD.requester_overtime_minutes
           OR NEW.target_assignment_id IS DISTINCT FROM OLD.target_assignment_id THEN
            RAISE EXCEPTION 'Employees cannot modify review, OT, or target assignment fields' USING ERRCODE = '42501';
        END IF;

        IF OLD.requester_employee_id = v_emp THEN
            IF NOT (OLD.status IN ('OPEN', 'PENDING_PEER', 'PENDING_APPROVAL')
                    AND NEW.status = 'CANCELLED'
                    AND NEW.target_employee_id IS NOT DISTINCT FROM OLD.target_employee_id
                    AND NEW.target_overtime_minutes IS NOT DISTINCT FROM OLD.target_overtime_minutes) THEN
                RAISE EXCEPTION 'Requester may only cancel an active shift swap' USING ERRCODE = '42501';
            END IF;
        ELSIF OLD.status = 'PENDING_PEER' AND OLD.target_employee_id = v_emp THEN
            IF NOT (NEW.status IN ('PENDING_APPROVAL', 'REJECTED')
                    AND NEW.target_employee_id = OLD.target_employee_id
                    AND NEW.target_overtime_minutes IS NOT DISTINCT FROM OLD.target_overtime_minutes) THEN
                RAISE EXCEPTION 'Invalid peer response transition' USING ERRCODE = '42501';
            END IF;
        ELSIF OLD.status = 'OPEN' AND OLD.requester_employee_id <> v_emp THEN
            IF NOT (NEW.status = 'PENDING_APPROVAL'
                    AND NEW.target_employee_id = v_emp
                    AND NEW.target_overtime_minutes >= 0
                    AND NEW.target_overtime_minutes <= 720) THEN
                RAISE EXCEPTION 'Invalid open shift claim transition' USING ERRCODE = '42501';
            END IF;
        ELSE
            RAISE EXCEPTION 'Unauthorized employee shift swap mutation' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Update RLS Policies (5 Roles Only, worker_all -> worker_write, append-only)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slotsync_api') THEN
        -- teams
        ALTER POLICY api_read ON slotsync.teams USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR')
            OR (slotsync.current_app_role() = 'TEAM_LEAD' AND lead_user_id = slotsync.current_app_user_id())
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND EXISTS (
                SELECT 1 FROM slotsync.employees e
                WHERE e.team_id = teams.id AND e.user_id = slotsync.current_app_user_id()))
        );

        -- shift_instances & staffing_demands
        ALTER POLICY api_read ON slotsync.shift_instances USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR')
            OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'EMPLOYEE')
                AND (module_id IS NULL OR slotsync.can_read_module(module_id)))
        );
        ALTER POLICY api_read ON slotsync.staffing_demands USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR')
            OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'EMPLOYEE')
                AND (module_id IS NULL OR slotsync.can_read_module(module_id)))
        );

        -- preferences
        ALTER POLICY api_read ON slotsync.preferences USING (
            (slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
        );

        -- assignments & schedule_shortages
        ALTER POLICY api_read ON slotsync.assignments USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR')
            OR (slotsync.current_app_role() = 'TEAM_LEAD' AND EXISTS (
                SELECT 1 FROM slotsync.teams t
                WHERE t.lead_user_id = slotsync.current_app_user_id()
                  AND t.id IN (home_team_id, assigned_team_id)))
            OR (slotsync.current_app_role() = 'EMPLOYEE'
                AND employee_id = slotsync.current_app_employee_id()
                AND slotsync.version_is_published(version_id))
        );
        ALTER POLICY api_read ON slotsync.schedule_shortages USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR')
            OR (slotsync.current_app_role() = 'TEAM_LEAD' AND slotsync.can_read_version(version_id))
        );

        -- publication_batches (MANAGER only)
        DROP POLICY IF EXISTS api_insert ON slotsync.publication_batches;
        CREATE POLICY api_insert ON slotsync.publication_batches
            FOR INSERT TO slotsync_api
            WITH CHECK (slotsync.current_app_role() = 'MANAGER');

        -- overtime_requests, overtime_registrations, overtime_ledger
        ALTER POLICY api_insert ON slotsync.overtime_requests WITH CHECK (
            (slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
        );
        ALTER POLICY api_update ON slotsync.overtime_requests
            USING ((slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id()))
            WITH CHECK ((slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id()));
        ALTER POLICY api_delete ON slotsync.overtime_requests USING (
            (slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
        );

        ALTER POLICY api_insert ON slotsync.overtime_registrations WITH CHECK (
            (slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
        );
        ALTER POLICY api_update ON slotsync.overtime_registrations
            USING ((slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id()))
            WITH CHECK ((slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id()));
        ALTER POLICY api_delete ON slotsync.overtime_registrations USING (
            (slotsync.current_app_role() = 'MANAGER' AND slotsync.can_read_employee(employee_id))
            OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
        );

        ALTER POLICY api_insert ON slotsync.overtime_ledger WITH CHECK (slotsync.current_app_role() IN ('MANAGER', 'HR'));
        ALTER POLICY api_update ON slotsync.overtime_ledger
            USING (slotsync.current_app_role() IN ('MANAGER', 'HR'))
            WITH CHECK (slotsync.current_app_role() IN ('MANAGER', 'HR'));
        ALTER POLICY api_delete ON slotsync.overtime_ledger USING (slotsync.current_app_role() IN ('MANAGER', 'HR'));

        -- incidents
        ALTER POLICY api_insert ON slotsync.incidents WITH CHECK (
            slotsync.current_app_role() = 'MANAGER'
            OR (slotsync.current_app_role() = 'EMPLOYEE'
                AND employee_id = slotsync.current_app_employee_id()
                AND reported_by = slotsync.current_app_user_id()
                AND EXISTS (
                    SELECT 1 FROM slotsync.leave_requests l
                    JOIN slotsync.assignments a ON a.employee_id = l.employee_id
                    JOIN slotsync.shift_instances s ON s.id = a.shift_id
                    WHERE l.id = incidents.leave_request_id
                      AND l.employee_id = incidents.employee_id
                      AND l.leave_type = 'EMERGENCY'
                      AND l.status = 'APPROVED'
                      AND a.shift_id = incidents.shift_id
                      AND slotsync.version_is_published(a.version_id)
                      AND a.start_at < l.end_at
                      AND a.end_at > l.start_at
                      AND s.start_at <= now()
                ))
        );
        ALTER POLICY api_update ON slotsync.incidents
            USING (slotsync.current_app_role() = 'MANAGER')
            WITH CHECK (slotsync.current_app_role() = 'MANAGER');
        ALTER POLICY api_delete ON slotsync.incidents USING (slotsync.current_app_role() = 'MANAGER');

        -- attendance_events (remove EMPLOYEE_GEOFENCE write)
        ALTER POLICY api_insert ON slotsync.attendance_events WITH CHECK (
            slotsync.current_app_role() = 'HR'
            OR (slotsync.current_app_role() = 'MANAGER' AND source = 'ADJUSTMENT')
        );

        -- attendance_entries (5 roles)
        ALTER POLICY api_read ON slotsync.attendance_entries USING (
            slotsync.can_read_attendance(employee_id, work_date)
        );
        ALTER POLICY api_update ON slotsync.attendance_entries
            USING (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('MANAGER', 'TEAM_LEAD')
                    AND slotsync.can_read_attendance(employee_id, work_date))
            )
            WITH CHECK (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('MANAGER', 'TEAM_LEAD')
                    AND slotsync.can_read_attendance(employee_id, work_date))
            );

        -- timesheet_periods & timesheet_period_history (5 roles; block EMPLOYEE on history)
        ALTER POLICY api_read ON slotsync.timesheet_periods USING (
            slotsync.current_app_role() IN ('MANAGER', 'HR', 'TEAM_LEAD', 'EMPLOYEE')
        );
        DROP POLICY IF EXISTS api_update ON slotsync.timesheet_periods;
        CREATE POLICY api_update ON slotsync.timesheet_periods FOR UPDATE TO slotsync_api
            USING (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'MANAGER') AND status = 'OPEN')
            )
            WITH CHECK (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'MANAGER') AND status = 'REVIEW')
            );

        DROP POLICY IF EXISTS api_read ON slotsync.timesheet_period_history;
        CREATE POLICY api_read ON slotsync.timesheet_period_history FOR SELECT TO slotsync_api
            USING (slotsync.current_app_role() IN ('HR', 'MANAGER', 'TEAM_LEAD'));
        DROP POLICY IF EXISTS api_insert ON slotsync.timesheet_period_history;
        CREATE POLICY api_insert ON slotsync.timesheet_period_history FOR INSERT TO slotsync_api
            WITH CHECK (slotsync.current_app_role() IN ('HR', 'MANAGER', 'TEAM_LEAD'));

        -- shift_swap_requests (rename worker_all -> worker_write; remove SHIFT_LEAD)
        DROP POLICY IF EXISTS worker_all ON slotsync.shift_swap_requests;
        DROP POLICY IF EXISTS worker_write ON slotsync.shift_swap_requests;
        CREATE POLICY worker_write ON slotsync.shift_swap_requests
            FOR ALL TO slotsync_worker
            USING (true)
            WITH CHECK (true);

        DROP POLICY IF EXISTS shift_swap_select ON slotsync.shift_swap_requests;
        CREATE POLICY shift_swap_select ON slotsync.shift_swap_requests
            FOR SELECT TO slotsync_api
            USING (
                slotsync.current_app_role() IN ('MANAGER', 'HR')
                OR (slotsync.current_app_role() = 'TEAM_LEAD' AND (
                    slotsync.can_read_employee(requester_employee_id)
                    OR (target_employee_id IS NOT NULL AND slotsync.can_read_employee(target_employee_id))
                ))
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
                    requester_employee_id = slotsync.current_app_employee_id()
                    OR target_employee_id = slotsync.current_app_employee_id()
                    OR status = 'OPEN'
                ))
            );

        DROP POLICY IF EXISTS shift_swap_update ON slotsync.shift_swap_requests;
        CREATE POLICY shift_swap_update ON slotsync.shift_swap_requests
            FOR UPDATE TO slotsync_api
            USING (
                slotsync.current_app_role() = 'MANAGER'
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
                    requester_employee_id = slotsync.current_app_employee_id()
                    OR target_employee_id = slotsync.current_app_employee_id()
                    OR status = 'OPEN'
                ))
            )
            WITH CHECK (
                slotsync.current_app_role() = 'MANAGER'
                OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
                    requester_employee_id = slotsync.current_app_employee_id()
                    OR target_employee_id = slotsync.current_app_employee_id()
                ))
            );

        -- Enforce append-only privilege revocation on audit_logs & timesheet_period_history
        REVOKE UPDATE, DELETE ON slotsync.audit_logs FROM slotsync_api;
        REVOKE UPDATE, DELETE ON slotsync.timesheet_period_history FROM slotsync_api;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slotsync_worker') THEN
        GRANT DELETE ON slotsync.shift_swap_requests TO slotsync_worker;
        REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA slotsync FROM slotsync_worker;
        GRANT EXECUTE ON FUNCTION slotsync.version_is_draft(UUID) TO slotsync_worker;
        GRANT EXECUTE ON FUNCTION slotsync.active_manager_ids() TO slotsync_worker;
        GRANT EXECUTE ON FUNCTION slotsync.active_admin_ids() TO slotsync_worker;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Sync v7 Defaults (3x8h Shifts, Rule Versions, Employment & Payroll Policies)
-- -----------------------------------------------------------------------------
ALTER TABLE slotsync.shift_templates
    ALTER COLUMN duration_minutes SET DEFAULT 480,
    ALTER COLUMN split_minutes SET DEFAULT 240;

ALTER TABLE slotsync.rule_versions
    ALTER COLUMN max_shifts_week SET DEFAULT 6,
    ALTER COLUMN ot_daily_limit_minutes SET DEFAULT 240,
    ALTER COLUMN ot_monthly_limit_minutes SET DEFAULT 2400,
    ALTER COLUMN ot_yearly_limit_minutes SET DEFAULT 12000;

ALTER TABLE slotsync.employment_terms
    ALTER COLUMN shift_break_minutes SET DEFAULT 30,
    ALTER COLUMN max_regular_shift_minutes SET DEFAULT 480,
    ALTER COLUMN is_paid_break SET DEFAULT TRUE;

ALTER TABLE slotsync.payroll_policies
    ADD COLUMN IF NOT EXISTS regional_minimum_wage NUMERIC(14, 2) NOT NULL DEFAULT 5310000.00
        CHECK (regional_minimum_wage >= 0),
    ADD COLUMN IF NOT EXISTS bhtn_salary_cap NUMERIC(14, 2) NOT NULL DEFAULT 106200000.00
        CHECK (bhtn_salary_cap >= 0);

-- -----------------------------------------------------------------------------
-- 6. 9 Hot-Path Indexes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS ix_assignments_version_emp_time
    ON slotsync.assignments (version_id, employee_id, start_at);

CREATE INDEX IF NOT EXISTS ix_assignments_version_teams
    ON slotsync.assignments (version_id, home_team_id, assigned_team_id);

CREATE INDEX IF NOT EXISTS ix_shift_instances_module_week
    ON slotsync.shift_instances (module_id, week_start, start_at);

CREATE INDEX IF NOT EXISTS ix_attendance_events_device_time
    ON slotsync.attendance_events (device_code, occurred_at DESC)
    WHERE device_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_attendance_entries_period_anomaly
    ON slotsync.attendance_entries (period_id, anomaly_resolved, work_date)
    WHERE anomaly_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_attendance_adjustments_period_status
    ON slotsync.attendance_adjustments (period_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_notifications_user_unread_only
    ON slotsync.notifications (user_id, created_at DESC)
    WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_ot_registrations_emp_week_status
    ON slotsync.overtime_registrations (employee_id, week_start, status);

CREATE INDEX IF NOT EXISTS ix_payslips_period_status
    ON slotsync.payslips (payroll_period_id, status);

-- -----------------------------------------------------------------------------
-- 7. set_updated_at() Triggers for All Post-v5 Tables with updated_at
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'annual_operating_plans',
        'monthly_workforce_plans',
        'employment_terms',
        'compensation_terms',
        'timesheet_periods',
        'attendance_entries',
        'attendance_adjustments',
        'timesheet_lines',
        'payroll_policies',
        'payroll_periods',
        'payroll_runs',
        'payslips',
        'shift_swap_requests'
    ] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON slotsync.%I', tbl, tbl);
        EXECUTE format(
            'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON slotsync.%I FOR EACH ROW EXECUTE FUNCTION slotsync.set_updated_at()',
            tbl, tbl
        );
    END LOOP;
END $$;
