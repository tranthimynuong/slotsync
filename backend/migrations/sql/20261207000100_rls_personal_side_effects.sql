-- Personal mutations invalidate global weekly snapshots without granting an
-- employee permission to read/edit other people's assignments or draft content.
CREATE OR REPLACE FUNCTION slotsync.active_manager_ids() RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT id FROM slotsync.users WHERE role='MANAGER' AND is_active AND locked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION slotsync.active_manager_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION slotsync.active_manager_ids() TO slotsync_api,slotsync_worker;

CREATE OR REPLACE FUNCTION slotsync.is_active_shift_lead(uid UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.users WHERE id=uid AND role='SHIFT_LEAD' AND is_active AND locked_at IS NULL);
$$;
REVOKE ALL ON FUNCTION slotsync.is_active_shift_lead(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION slotsync.is_active_shift_lead(UUID) TO slotsync_api;
ALTER POLICY api_read ON slotsync.users USING (
    id=slotsync.current_app_user_id() OR slotsync.auth_matches_user(id) OR slotsync.current_app_role()='ADMIN');

CREATE OR REPLACE FUNCTION slotsync.invalidate_personal_schedule_change() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
DECLARE old_shift UUID; new_shift UUID; old_start TIMESTAMPTZ; old_end TIMESTAMPTZ;
        new_start TIMESTAMPTZ; new_end TIMESTAMPTZ;
BEGIN
    IF TG_TABLE_NAME='leave_requests' THEN
        IF TG_OP<>'INSERT' THEN old_start:=OLD.start_at; old_end:=OLD.end_at; END IF;
        IF TG_OP<>'DELETE' THEN new_start:=NEW.start_at; new_end:=NEW.end_at; END IF;
        UPDATE slotsync.schedule_versions v SET readiness='STALE'
        WHERE v.status IN ('DRAFT','REVIEW') AND v.readiness<>'STALE' AND (
          ((v.week_start::TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')<old_end
           AND ((v.week_start+7)::TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')>old_start)
          OR ((v.week_start::TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')<new_end
           AND ((v.week_start+7)::TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')>new_start));
    ELSE
        IF TG_OP<>'INSERT' THEN old_shift:=OLD.shift_id; END IF;
        IF TG_OP<>'DELETE' THEN new_shift:=NEW.shift_id; END IF;
        UPDATE slotsync.schedule_versions v SET readiness='STALE'
        WHERE v.status IN ('DRAFT','REVIEW') AND v.readiness<>'STALE'
          AND EXISTS (SELECT 1 FROM slotsync.shift_instances s
                      WHERE s.week_start=v.week_start AND s.id IN (old_shift,new_shift));
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER leave_requests_invalidate_drafts AFTER INSERT OR UPDATE OR DELETE ON slotsync.leave_requests
    FOR EACH ROW EXECUTE FUNCTION slotsync.invalidate_personal_schedule_change();
CREATE TRIGGER preferences_invalidate_drafts AFTER INSERT OR UPDATE OR DELETE ON slotsync.preferences
    FOR EACH ROW EXECUTE FUNCTION slotsync.invalidate_personal_schedule_change();
CREATE TRIGGER overtime_registrations_invalidate_drafts AFTER INSERT OR UPDATE OR DELETE ON slotsync.overtime_registrations
    FOR EACH ROW EXECUTE FUNCTION slotsync.invalidate_personal_schedule_change();
REVOKE ALL ON FUNCTION slotsync.invalidate_personal_schedule_change() FROM PUBLIC;

ALTER POLICY api_insert ON slotsync.incidents WITH CHECK (
    slotsync.current_app_role()='MANAGER'
    OR (slotsync.current_app_role()='SHIFT_LEAD' AND slotsync.can_read_employee(employee_id))
    OR (slotsync.current_app_role()='EMPLOYEE'
        AND employee_id=slotsync.current_app_employee_id() AND reported_by=slotsync.current_app_user_id()
        AND EXISTS (SELECT 1 FROM slotsync.leave_requests l JOIN slotsync.assignments a ON a.employee_id=l.employee_id
                    JOIN slotsync.shift_instances s ON s.id=a.shift_id
                    WHERE l.id=incidents.leave_request_id AND l.employee_id=incidents.employee_id
                      AND l.leave_type='EMERGENCY' AND l.status='APPROVED'
                      AND a.shift_id=incidents.shift_id AND slotsync.version_is_published(a.version_id)
                      AND a.start_at<l.end_at AND a.end_at>l.start_at AND s.start_at<=now())));

-- Worker output is limited to drafts; notifications are write-only and audit
-- reads exclude HR/payroll payloads as well as the financial tables themselves.
CREATE OR REPLACE FUNCTION slotsync.version_is_draft(ver UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.schedule_versions WHERE id=ver AND status='DRAFT');
$$;
REVOKE ALL ON FUNCTION slotsync.version_is_draft(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION slotsync.version_is_draft(UUID) TO slotsync_worker;
ALTER POLICY worker_write ON slotsync.schedule_versions USING (status='DRAFT') WITH CHECK (status='DRAFT');
ALTER POLICY worker_write ON slotsync.assignments USING (slotsync.version_is_draft(version_id))
    WITH CHECK (slotsync.version_is_draft(version_id));
ALTER POLICY worker_write ON slotsync.schedule_shortages USING (slotsync.version_is_draft(version_id))
    WITH CHECK (slotsync.version_is_draft(version_id));
ALTER POLICY worker_write ON slotsync.overtime_requests USING (slotsync.version_is_draft(version_id))
    WITH CHECK (slotsync.version_is_draft(version_id));
ALTER POLICY worker_write ON slotsync.overtime_ledger USING (slotsync.version_is_draft(version_id))
    WITH CHECK (slotsync.version_is_draft(version_id));
ALTER POLICY worker_read ON slotsync.audit_logs USING (audit_scope IN ('SCHEDULING','SYSTEM'));
DROP POLICY worker_write ON slotsync.audit_logs;
CREATE POLICY worker_insert ON slotsync.audit_logs FOR INSERT TO slotsync_worker
    WITH CHECK (audit_scope IN ('SCHEDULING','SYSTEM'));
REVOKE UPDATE,DELETE ON slotsync.audit_logs FROM slotsync_worker;
DROP POLICY worker_read ON slotsync.notifications;
DROP POLICY worker_write ON slotsync.notifications;
CREATE POLICY worker_insert ON slotsync.notifications FOR INSERT TO slotsync_worker WITH CHECK (TRUE);
REVOKE SELECT,UPDATE,DELETE ON slotsync.notifications FROM slotsync_worker;
