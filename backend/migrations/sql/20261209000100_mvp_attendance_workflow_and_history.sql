-- MVP Attendance Workflow, Effective-Dated Team History, Post-Lock Adjustments,
-- OT Confirmation, Idempotent Punches, and Runtime RLS Guards.

-- 1. Effective-dated team membership history (#7)
CREATE TABLE IF NOT EXISTS slotsync.employee_team_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES slotsync.teams(id) ON DELETE RESTRICT,
    valid_from DATE NOT NULL,
    valid_to DATE NULL,
    created_by UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_eth_valid_range CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

CREATE INDEX IF NOT EXISTS ix_eth_emp_dates
    ON slotsync.employee_team_history (employee_id, valid_from, valid_to);

INSERT INTO slotsync.employee_team_history (employee_id, team_id, valid_from, valid_to)
SELECT e.id, e.team_id, (e.effective_from AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,
       CASE WHEN e.effective_to IS NOT NULL THEN (e.effective_to AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE ELSE NULL END
FROM slotsync.employees e
WHERE NOT EXISTS (
    SELECT 1 FROM slotsync.employee_team_history h WHERE h.employee_id = e.id
);

-- 2. Extend timesheet_periods to 4-state workflow: OPEN -> REVIEW -> APPROVED -> LOCKED (#15)
ALTER TABLE slotsync.timesheet_periods
    DROP CONSTRAINT IF EXISTS timesheet_periods_status_check;
ALTER TABLE slotsync.timesheet_periods
    ADD CONSTRAINT timesheet_periods_status_check
    CHECK (status IN ('OPEN', 'REVIEW', 'APPROVED', 'LOCKED'));

ALTER TABLE slotsync.timesheet_periods
    ADD COLUMN IF NOT EXISTS submitted_by UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS approved_by UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS return_reason TEXT NULL;

CREATE TABLE IF NOT EXISTS slotsync.timesheet_period_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_id UUID NOT NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    from_status TEXT NULL,
    to_status TEXT NOT NULL,
    actor_user_id UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    note TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_tph_period_created
    ON slotsync.timesheet_period_history (period_id, created_at DESC);

-- 3. Attendance events: module/shift context & per-employee idempotency key (#13, #18, #20)
ALTER TABLE slotsync.attendance_events
    ADD COLUMN IF NOT EXISTS shift_id UUID NULL REFERENCES slotsync.shift_instances(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS module_id UUID NULL REFERENCES slotsync.modules(id) ON DELETE SET NULL;

DROP INDEX IF EXISTS slotsync.uq_attendance_events_external;
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_events_emp_ext_id
    ON slotsync.attendance_events (employee_id, external_event_id)
    WHERE external_event_id IS NOT NULL;

-- 4. Attendance entries: scheduled bounds, pending/confirmed OT, resolution note (#11, #14, #24)
ALTER TABLE slotsync.attendance_entries
    ADD COLUMN IF NOT EXISTS scheduled_start_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS scheduled_end_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS pending_ot_minutes INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS ot_approved BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS ot_confirmed_by_id UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS ot_confirmed_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS resolution_note TEXT NULL;

ALTER TABLE slotsync.timesheet_lines
    ADD COLUMN IF NOT EXISTS pending_ot_minutes INTEGER NOT NULL DEFAULT 0;

-- 5. Attendance adjustments: post-lock reference & module scope (#16, #20)
ALTER TABLE slotsync.attendance_adjustments
    ADD COLUMN IF NOT EXISTS period_id UUID NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS shift_id UUID NULL REFERENCES slotsync.shift_instances(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS module_id UUID NULL REFERENCES slotsync.modules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS is_post_lock BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS delta_regular_minutes INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS delta_ot_minutes INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS delta_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS applied_period_id UUID NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE SET NULL;

-- 6. Update can_read_attendance() to use effective-dated team history (#7)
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
    ))
    OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employee_modules em
        JOIN slotsync.modules m ON m.id = em.module_id
        WHERE em.employee_id = emp
          AND m.shift_lead_user_id = slotsync.current_app_user_id()
          AND m.is_active
          AND em.valid_from <= day
          AND (em.valid_to IS NULL OR em.valid_to >= day)
    ));
$$;

-- 7. Narrowly authorized parent-period lock helper for runtime RLS (#1)
CREATE OR REPLACE FUNCTION slotsync.lock_open_timesheet_period(p_period_id UUID, p_work_date DATE)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_row RECORD;
BEGIN
    IF v_role NOT IN ('HR', 'MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD', 'EMPLOYEE') THEN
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

-- 7b. Narrowly authorized helper so Manager adjustment approval can update entry timestamps (#2)
CREATE OR REPLACE FUNCTION slotsync.begin_adjustment_apply(p_adjustment_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_uid UUID := slotsync.current_app_user_id();
    v_adj RECORD;
BEGIN
    IF v_role NOT IN ('HR', 'MANAGER') THEN
        RAISE EXCEPTION 'ERR_FORBIDDEN: unauthorized adjustment apply' USING ERRCODE = '42501';
    END IF;
    SELECT id, status, is_post_lock, reviewed_by INTO v_adj
    FROM slotsync.attendance_adjustments WHERE id = p_adjustment_id;
    IF v_adj.id IS NULL OR v_adj.status <> 'APPROVED' OR v_adj.is_post_lock OR v_adj.reviewed_by IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'ERR_FORBIDDEN: adjustment is not eligible for apply' USING ERRCODE = '42501';
    END IF;
    PERFORM set_config('slotsync.adjustment_actor', v_uid::TEXT, TRUE);
END;
$$;

-- 7c. Scoped aggregate refresh so Manager/Lead confirmations can update TimesheetLine under RLS (#3, #8)
CREATE OR REPLACE FUNCTION slotsync.refresh_employee_timesheet_line(p_period_id UUID, p_employee_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_line RECORD;
    v_extra_paid INTEGER := 0;
    v_extra_unpaid INTEGER := 0;
BEGIN
    IF v_role NOT IN ('HR', 'MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD') THEN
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

-- 8. Column-level guard for operational roles updating attendance_entries (#2, #21)
CREATE OR REPLACE FUNCTION slotsync.guard_attendance_entry_ops_update() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
DECLARE
    v_role TEXT := slotsync.current_app_role();
    v_adj_actor TEXT := NULLIF(current_setting('slotsync.adjustment_actor', TRUE), '');
BEGIN
    IF v_role = 'MANAGER' AND v_adj_actor IS NOT NULL AND v_adj_actor = slotsync.current_app_user_id()::TEXT THEN
        RETURN NEW;
    END IF;
    IF v_role IN ('TEAM_LEAD', 'SHIFT_LEAD', 'MANAGER') THEN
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
        THEN
            RAISE EXCEPTION 'ERR_FORBIDDEN: operational roles may only update confirmation fields' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS attendance_entries_ops_field_guard ON slotsync.attendance_entries;
CREATE TRIGGER attendance_entries_ops_field_guard
    BEFORE UPDATE ON slotsync.attendance_entries
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_attendance_entry_ops_update();

-- 9. Enable RLS on new tables & grant runtime role permissions
ALTER TABLE slotsync.employee_team_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.timesheet_period_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slotsync_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON slotsync.employee_team_history TO slotsync_api;
        GRANT SELECT, INSERT ON slotsync.timesheet_period_history TO slotsync_api;
        GRANT EXECUTE ON FUNCTION slotsync.lock_open_timesheet_period(UUID, DATE) TO slotsync_api;
        GRANT EXECUTE ON FUNCTION slotsync.begin_adjustment_apply(UUID) TO slotsync_api;
        GRANT EXECUTE ON FUNCTION slotsync.refresh_employee_timesheet_line(UUID, UUID) TO slotsync_api;

        DROP POLICY IF EXISTS api_read ON slotsync.employee_team_history;
        DROP POLICY IF EXISTS api_write ON slotsync.employee_team_history;
        CREATE POLICY api_read ON slotsync.employee_team_history FOR SELECT TO slotsync_api
            USING (
                slotsync.can_read_employee(employee_id)
                OR (
                    slotsync.current_app_role() = 'TEAM_LEAD'
                    AND EXISTS (
                        SELECT 1 FROM slotsync.teams t
                        WHERE t.id = team_id AND t.lead_user_id = slotsync.current_app_user_id() AND t.is_active
                    )
                )
            );
        CREATE POLICY api_write ON slotsync.employee_team_history FOR ALL TO slotsync_api
            USING (slotsync.current_app_role() = 'HR')
            WITH CHECK (slotsync.current_app_role() = 'HR');

        DROP POLICY IF EXISTS api_read ON slotsync.timesheet_period_history;
        DROP POLICY IF EXISTS api_insert ON slotsync.timesheet_period_history;
        CREATE POLICY api_read ON slotsync.timesheet_period_history FOR SELECT TO slotsync_api
            USING (slotsync.current_app_role() IN ('HR', 'MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD', 'EMPLOYEE'));
        CREATE POLICY api_insert ON slotsync.timesheet_period_history FOR INSERT TO slotsync_api
            WITH CHECK (slotsync.current_app_role() IN ('HR', 'MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD'));

        -- Allow operational roles to submit OPEN -> REVIEW on timesheet_periods
        DROP POLICY IF EXISTS api_update ON slotsync.timesheet_periods;
        CREATE POLICY api_update ON slotsync.timesheet_periods FOR UPDATE TO slotsync_api
            USING (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'SHIFT_LEAD', 'MANAGER') AND status = 'OPEN')
            )
            WITH CHECK (
                slotsync.current_app_role() = 'HR'
                OR (slotsync.current_app_role() IN ('TEAM_LEAD', 'SHIFT_LEAD', 'MANAGER') AND status = 'REVIEW')
            );
    END IF;
END $$;
