-- Scope policies protect direct database clients; FastAPI must also enforce scope
-- because the configured maintenance/owner connection can bypass RLS.
CREATE OR REPLACE FUNCTION slotsync.can_read_attendance(emp UUID, day DATE) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, slotsync AS $$
    SELECT slotsync.current_app_role() IN ('HR', 'MANAGER')
    OR (slotsync.current_app_role() = 'EMPLOYEE' AND emp = slotsync.current_app_employee_id())
    OR (slotsync.current_app_role() = 'TEAM_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employees e JOIN slotsync.teams t ON t.id=e.team_id
        WHERE e.id=emp AND t.lead_user_id=slotsync.current_app_user_id() AND t.is_active))
    OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employee_modules em JOIN slotsync.modules m ON m.id=em.module_id
        WHERE em.employee_id=emp AND m.shift_lead_user_id=slotsync.current_app_user_id()
          AND m.is_active AND em.valid_from<=day AND (em.valid_to IS NULL OR em.valid_to>=day)));
$$;

ALTER POLICY p_attendance_events_ops_read ON slotsync.attendance_events
    USING (slotsync.can_read_attendance(employee_id, (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE));
ALTER POLICY p_attendance_entries_ops_and_self ON slotsync.attendance_entries
    USING (slotsync.can_read_attendance(employee_id, work_date) AND (
        slotsync.current_app_role() <> 'SHIFT_LEAD' OR shift_id IS NULL OR EXISTS (
            SELECT 1 FROM slotsync.shift_instances s JOIN slotsync.modules m ON m.id=s.module_id
            WHERE s.id=shift_id AND m.shift_lead_user_id=slotsync.current_app_user_id() AND m.is_active)));
ALTER POLICY p_attendance_entries_ops_confirm ON slotsync.attendance_entries
    USING (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD')
           AND slotsync.can_read_attendance(employee_id, work_date) AND (
        slotsync.current_app_role() <> 'SHIFT_LEAD' OR shift_id IS NULL OR EXISTS (
            SELECT 1 FROM slotsync.shift_instances s JOIN slotsync.modules m ON m.id=s.module_id
            WHERE s.id=shift_id AND m.shift_lead_user_id=slotsync.current_app_user_id() AND m.is_active)))
    WITH CHECK (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD')
                AND slotsync.can_read_attendance(employee_id, work_date));
ALTER POLICY p_timesheet_lines_ops_and_self ON slotsync.timesheet_lines
    USING (slotsync.current_app_role()='MANAGER' OR
           (slotsync.current_app_role()='EMPLOYEE' AND employee_id=slotsync.current_app_employee_id()));
CREATE POLICY p_attendance_adjustments_lead_read ON slotsync.attendance_adjustments FOR SELECT
    USING (slotsync.current_app_role() IN ('TEAM_LEAD', 'SHIFT_LEAD')
           AND slotsync.can_read_attendance(employee_id, work_date));

-- Lock the parent period before any child write, using the same lock order as API
-- reconciliation and confirmation. Triggers apply even to connections bypassing RLS.
CREATE OR REPLACE FUNCTION slotsync.guard_locked_timesheet() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
DECLARE old_period UUID; new_period UUID; p RECORD;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_period := OLD.period_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_period := NEW.period_id; END IF;
    FOR p IN SELECT id, status FROM slotsync.timesheet_periods
        WHERE id IN (old_period, new_period) ORDER BY id FOR UPDATE
    LOOP
        IF p.status='LOCKED' THEN
            RAISE EXCEPTION 'ERR_TIMESHEET_LOCKED: original attendance is immutable' USING ERRCODE='23514';
        END IF;
    END LOOP;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER attendance_entries_locked_guard BEFORE INSERT OR UPDATE OR DELETE ON slotsync.attendance_entries
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_locked_timesheet();
CREATE TRIGGER timesheet_lines_locked_guard BEFORE INSERT OR UPDATE OR DELETE ON slotsync.timesheet_lines
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_locked_timesheet();

CREATE OR REPLACE FUNCTION slotsync.guard_locked_period() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
BEGIN
    IF OLD.status='LOCKED' THEN
        RAISE EXCEPTION 'ERR_TIMESHEET_LOCKED: a locked period cannot be changed or deleted' USING ERRCODE='23514';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER timesheet_period_locked_guard BEFORE UPDATE OR DELETE ON slotsync.timesheet_periods
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_locked_period();
