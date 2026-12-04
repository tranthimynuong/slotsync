-- Employee may read only their own compensation terms for the private accrual view.
CREATE POLICY p_compensation_terms_employee_own ON slotsync.compensation_terms FOR SELECT
    USING (slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id());
CREATE POLICY p_assignments_employee_own ON slotsync.assignments FOR SELECT
    USING (slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id());
CREATE POLICY p_schedule_versions_employee_published ON slotsync.schedule_versions FOR SELECT
    USING (slotsync.current_app_role() = 'EMPLOYEE' AND status = 'PUBLISHED'
        AND EXISTS (SELECT 1 FROM slotsync.assignments a
            WHERE a.version_id = schedule_versions.id
              AND a.employee_id = slotsync.current_app_employee_id()));
CREATE POLICY p_modules_employee_assigned ON slotsync.modules FOR SELECT
    USING (slotsync.current_app_role() = 'EMPLOYEE' AND EXISTS (
        SELECT 1 FROM slotsync.assignments a
        JOIN slotsync.schedule_versions v ON v.id = a.version_id
        WHERE a.module_id = modules.id AND a.employee_id = slotsync.current_app_employee_id()
          AND v.status = 'PUBLISHED'
    ));
