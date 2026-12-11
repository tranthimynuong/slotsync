-- API/worker are login roles provisioned separately; migration owner retains DDL.
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='slotsync_api') THEN
        CREATE ROLE slotsync_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='slotsync_worker') THEN
        CREATE ROLE slotsync_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('slotsync_api','slotsync_worker')
               AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit)) THEN
        RAISE EXCEPTION 'Runtime role collision: privileged role already exists';
    END IF;
END $$;

-- Never trust a caller-supplied role label. Resolve the role from the persisted
-- user and token version; each helper has a fixed search path to avoid hijacking.
CREATE OR REPLACE FUNCTION slotsync.is_current_write(tx XID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,slotsync AS $$
BEGIN
    IF pg_current_xact_id_if_assigned() IS NULL OR tx::TEXT::BIGINT<3 THEN RETURN FALSE; END IF;
    -- An uncommitted tuple visible to this SQL statement belongs to this
    -- transaction (including subtransactions), never another writer's tuple.
    RETURN pg_xact_status(tx::TEXT::XID8)='in progress';
EXCEPTION WHEN invalid_parameter_value OR numeric_value_out_of_range THEN
    RETURN FALSE;
END $$;

CREATE OR REPLACE FUNCTION slotsync.current_app_role() RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT role::TEXT FROM slotsync.users
    WHERE id=slotsync.current_app_user_id()
      AND ((is_active AND locked_at IS NULL
            AND token_version=NULLIF(current_setting('app.token_version',true),'')::INTEGER)
           OR slotsync.is_current_write(xmin));
$$;

CREATE OR REPLACE FUNCTION slotsync.auth_matches_user(uid UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.users u WHERE u.id=uid
        AND lower(u.email)=NULLIF(current_setting('app.auth_email',true),''))
    OR EXISTS (SELECT 1 FROM slotsync.user_sessions s WHERE s.user_id=uid
        AND s.refresh_token_hash=NULLIF(current_setting('app.auth_hash',true),'')
        AND s.revoked_at IS NULL AND s.expires_at>now());
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_employee(emp UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER','HR')
    OR (slotsync.current_app_role()='EMPLOYEE' AND EXISTS (
        SELECT 1 FROM slotsync.employees e WHERE e.id=emp AND e.user_id=slotsync.current_app_user_id()))
    OR (slotsync.current_app_role()='TEAM_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employees e JOIN slotsync.teams t ON t.id=e.team_id
        WHERE e.id=emp AND t.lead_user_id=slotsync.current_app_user_id() AND t.is_active))
    OR (slotsync.current_app_role()='SHIFT_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.employee_modules em JOIN slotsync.modules m ON m.id=em.module_id
        WHERE em.employee_id=emp AND m.shift_lead_user_id=slotsync.current_app_user_id() AND m.is_active));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_module(mod UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER','HR')
    OR (slotsync.current_app_role()='SHIFT_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.modules m WHERE m.id=mod AND m.is_active
            AND m.shift_lead_user_id=slotsync.current_app_user_id()))
    OR (slotsync.current_app_role() IN ('TEAM_LEAD','EMPLOYEE') AND EXISTS (
        SELECT 1 FROM slotsync.employee_modules em WHERE em.module_id=mod
            AND slotsync.can_read_employee(em.employee_id)));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_write_module(mod UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT slotsync.current_app_role()='MANAGER'
        OR (slotsync.current_app_role()='SHIFT_LEAD' AND slotsync.can_read_module(mod));
$$;

CREATE OR REPLACE FUNCTION slotsync.can_read_annual(plan UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.annual_operating_plans p WHERE p.id=plan
        AND slotsync.current_app_role() IN ('MANAGER','HR','SHIFT_LEAD','TEAM_LEAD')
        AND slotsync.can_read_module(p.module_id));
$$;
CREATE OR REPLACE FUNCTION slotsync.can_read_monthly(plan UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.monthly_workforce_plans p WHERE p.id=plan
        AND slotsync.can_read_annual(p.annual_plan_id));
$$;
CREATE OR REPLACE FUNCTION slotsync.can_write_monthly(plan UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.monthly_workforce_plans p
        JOIN slotsync.annual_operating_plans a ON a.id=p.annual_plan_id
        WHERE p.id=plan AND slotsync.can_write_module(a.module_id));
$$;
CREATE OR REPLACE FUNCTION slotsync.can_write_week(week DATE) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT slotsync.current_app_role()='MANAGER'
        OR (slotsync.current_app_role()='SHIFT_LEAD'
            AND EXISTS (SELECT 1 FROM slotsync.shift_instances s WHERE s.week_start=week)
            AND NOT EXISTS (SELECT 1 FROM slotsync.shift_instances s WHERE s.week_start=week
                AND (s.module_id IS NULL OR NOT slotsync.can_write_module(s.module_id))));
$$;
CREATE OR REPLACE FUNCTION slotsync.can_read_version(ver UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT slotsync.current_app_role() IN ('MANAGER','HR')
    OR (slotsync.current_app_role()='SHIFT_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.schedule_versions v JOIN slotsync.shift_instances s ON s.week_start=v.week_start
        WHERE v.id=ver AND slotsync.can_read_module(s.module_id)))
    OR (slotsync.current_app_role()='TEAM_LEAD' AND EXISTS (
        SELECT 1 FROM slotsync.assignments a JOIN slotsync.teams t
            ON t.id=a.home_team_id OR t.id=a.assigned_team_id
        WHERE a.version_id=ver AND t.lead_user_id=slotsync.current_app_user_id()))
    OR (slotsync.current_app_role()='EMPLOYEE' AND (
        EXISTS (SELECT 1 FROM slotsync.assignments a JOIN slotsync.schedule_versions v ON v.id=a.version_id
            WHERE v.id=ver AND v.status='PUBLISHED' AND a.employee_id=slotsync.current_app_employee_id())
        OR EXISTS (SELECT 1 FROM slotsync.overtime_requests o WHERE o.version_id=ver
            AND o.employee_id=slotsync.current_app_employee_id())));
$$;
CREATE OR REPLACE FUNCTION slotsync.can_write_version(ver UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.schedule_versions v WHERE v.id=ver
                   AND slotsync.can_write_week(v.week_start));
$$;
CREATE OR REPLACE FUNCTION slotsync.version_is_published(ver UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT EXISTS (SELECT 1 FROM slotsync.schedule_versions v WHERE v.id=ver AND v.status='PUBLISHED');
$$;
CREATE OR REPLACE FUNCTION slotsync.active_admin_ids() RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,slotsync AS $$
    SELECT id FROM slotsync.users WHERE role='ADMIN' AND is_active AND locked_at IS NULL;
$$;

-- Replace old permissive policies atomically, including all previously policy-less tables.
DO $$ DECLARE p RECORD; BEGIN
    FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname='slotsync' LOOP
        EXECUTE format('DROP POLICY %I ON slotsync.%I',p.policyname,p.tablename);
    END LOOP;
END $$;

GRANT USAGE ON SCHEMA slotsync,extensions TO slotsync_api,slotsync_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA slotsync TO slotsync_api;
REVOKE CREATE ON SCHEMA slotsync FROM slotsync_api,slotsync_worker;

-- Compact policy declarations keep read and mutation rights separate.
DO $$ DECLARE r RECORD; BEGIN
    FOR r IN SELECT * FROM (VALUES
      ('users', 'id=slotsync.current_app_user_id() OR slotsync.auth_matches_user(id) OR slotsync.current_app_role()=''ADMIN'' OR (slotsync.current_app_role()=''MANAGER'' AND role<>''ADMIN'')', 'slotsync.current_app_role()=''ADMIN'' OR (id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL) OR slotsync.auth_matches_user(id)'),
      ('user_sessions','slotsync.current_app_role()=''ADMIN'' OR (user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL) OR refresh_token_hash=NULLIF(current_setting(''app.auth_hash'',true),'''')','slotsync.current_app_role()=''ADMIN'' OR (user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL)'),
      ('teams','slotsync.current_app_role() IN (''MANAGER'',''HR'',''SHIFT_LEAD'') OR (slotsync.current_app_role()=''TEAM_LEAD'' AND lead_user_id=slotsync.current_app_user_id()) OR (slotsync.current_app_role()=''EMPLOYEE'' AND EXISTS (SELECT 1 FROM slotsync.employees e WHERE e.team_id=teams.id AND e.user_id=slotsync.current_app_user_id()))','slotsync.current_app_role()=''HR'''),
      ('employees','slotsync.can_read_employee(id)','slotsync.current_app_role()=''HR'''),
      ('employee_capabilities','slotsync.can_read_employee(employee_id)','slotsync.current_app_role()=''HR'''),
      ('employee_modules','slotsync.can_read_employee(employee_id) AND slotsync.can_read_module(module_id)','slotsync.current_app_role()=''MANAGER'''),
      ('modules','slotsync.can_read_module(id)','slotsync.current_app_role()=''MANAGER'''),
      ('annual_operating_plans','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR slotsync.can_read_annual(id)','slotsync.current_app_role()=''MANAGER'''),
      ('annual_plan_rules','slotsync.can_read_annual(plan_id)','slotsync.current_app_role()=''MANAGER'''),
      ('annual_staffing_rules','slotsync.can_read_annual(plan_id)','slotsync.current_app_role()=''MANAGER'''),
      ('monthly_workforce_plans','slotsync.can_read_annual(annual_plan_id)','EXISTS (SELECT 1 FROM slotsync.annual_operating_plans a WHERE a.id=annual_plan_id AND slotsync.can_write_module(a.module_id))'),
      ('monthly_plan_days','slotsync.can_read_monthly(plan_id)','slotsync.can_write_monthly(plan_id)'),
      ('monthly_staffing_requirements','slotsync.can_read_monthly(plan_id)','slotsync.can_write_monthly(plan_id)'),
      ('shift_instances','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role() IN (''SHIFT_LEAD'',''TEAM_LEAD'',''EMPLOYEE'') AND (module_id IS NULL OR slotsync.can_read_module(module_id)))','slotsync.can_write_module(module_id)'),
      ('staffing_demands','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role() IN (''SHIFT_LEAD'',''TEAM_LEAD'',''EMPLOYEE'') AND (module_id IS NULL OR slotsync.can_read_module(module_id)))','slotsync.can_write_module(module_id)'),
      ('work_plans','slotsync.can_read_employee(employee_id)','slotsync.current_app_role()=''HR'''),
      ('preferences','(slotsync.current_app_role() IN (''MANAGER'',''SHIFT_LEAD'') AND slotsync.can_read_employee(employee_id)) OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())','slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id()'),
      ('leave_requests','slotsync.can_read_employee(employee_id)','slotsync.current_app_role()=''MANAGER'' OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())'),
      ('schedule_versions','slotsync.can_read_version(id) OR slotsync.can_write_week(week_start)','slotsync.can_write_week(week_start) OR (slotsync.current_app_role()=''HR'' AND status IN (''DRAFT'',''REVIEW'')) OR (slotsync.current_app_role()=''EMPLOYEE'' AND slotsync.can_read_version(id) AND status=''DRAFT'')'),
      ('assignments','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role()=''SHIFT_LEAD'' AND slotsync.can_read_module(module_id)) OR (slotsync.current_app_role()=''TEAM_LEAD'' AND EXISTS (SELECT 1 FROM slotsync.teams t WHERE t.lead_user_id=slotsync.current_app_user_id() AND t.id IN (home_team_id,assigned_team_id))) OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id() AND slotsync.version_is_published(version_id))','slotsync.can_write_version(version_id)'),
      ('schedule_shortages','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role() IN (''SHIFT_LEAD'',''TEAM_LEAD'') AND slotsync.can_read_version(version_id))','slotsync.can_write_version(version_id)'),
      ('optimization_runs','slotsync.can_write_week(week_start)','slotsync.can_write_week(week_start)'),
      ('publication_batches','slotsync.current_app_role() IN (''MANAGER'',''HR'')','slotsync.current_app_role()=''MANAGER'''),
      ('overtime_requests','slotsync.can_read_employee(employee_id)','(slotsync.current_app_role() IN (''MANAGER'',''SHIFT_LEAD'') AND slotsync.can_read_employee(employee_id)) OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())'),
      ('overtime_registrations','slotsync.can_read_employee(employee_id)','(slotsync.current_app_role() IN (''MANAGER'',''SHIFT_LEAD'') AND slotsync.can_read_employee(employee_id)) OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())'),
      ('overtime_ledger','slotsync.can_read_employee(employee_id)','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role()=''SHIFT_LEAD'' AND slotsync.can_read_employee(employee_id))'),
      ('incidents','slotsync.can_read_employee(employee_id)','slotsync.current_app_role()=''MANAGER'' OR (slotsync.current_app_role()=''SHIFT_LEAD'' AND slotsync.can_read_employee(employee_id))'),
      ('transfer_proposals','slotsync.current_app_role()=''MANAGER'' OR (slotsync.current_app_role()=''TEAM_LEAD'' AND EXISTS (SELECT 1 FROM slotsync.teams t WHERE t.id=team_id AND t.lead_user_id=slotsync.current_app_user_id()))','slotsync.current_app_role()=''MANAGER'' OR (slotsync.current_app_role()=''TEAM_LEAD'' AND proposer_id=slotsync.current_app_user_id() AND EXISTS (SELECT 1 FROM slotsync.teams t WHERE t.id=team_id AND t.lead_user_id=slotsync.current_app_user_id()))'),
      ('attendance_geofences','slotsync.current_app_role() IN (''HR'',''EMPLOYEE'')','slotsync.current_app_role()=''HR'''),
      ('attendance_events','slotsync.can_read_attendance(employee_id,(occurred_at AT TIME ZONE ''Asia/Ho_Chi_Minh'')::DATE)','slotsync.current_app_role()=''HR'' OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id() AND source=''EMPLOYEE_GEOFENCE'') OR (slotsync.current_app_role()=''MANAGER'' AND source=''ADJUSTMENT'')'),
      ('attendance_entries','slotsync.can_read_attendance(employee_id,work_date) AND (slotsync.current_app_role()<>''SHIFT_LEAD'' OR shift_id IS NULL OR EXISTS (SELECT 1 FROM slotsync.shift_instances s WHERE s.id=shift_id AND slotsync.can_read_module(s.module_id)))','slotsync.current_app_role()=''HR'' OR (slotsync.current_app_role() IN (''MANAGER'',''SHIFT_LEAD'',''TEAM_LEAD'') AND slotsync.can_read_attendance(employee_id,work_date))'),
      ('attendance_adjustments','slotsync.can_read_attendance(employee_id,work_date)','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id() AND requested_by=slotsync.current_app_user_id())'),
      ('timesheet_periods','slotsync.current_app_role() IN (''MANAGER'',''HR'',''SHIFT_LEAD'',''TEAM_LEAD'',''EMPLOYEE'')','slotsync.current_app_role()=''HR'''),
      ('timesheet_lines','slotsync.current_app_role() IN (''MANAGER'',''HR'') OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())','slotsync.current_app_role()=''HR'''),
      ('employment_terms','slotsync.current_app_role()=''HR'' OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())','slotsync.current_app_role()=''HR'''),
      ('compensation_terms','slotsync.current_app_role()=''HR'' OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id())','slotsync.current_app_role()=''HR'''),
      ('payroll_policies','slotsync.current_app_role()=''HR''','slotsync.current_app_role()=''HR'''),
      ('payroll_periods','slotsync.current_app_role()=''HR''','slotsync.current_app_role()=''HR'''),
      ('payroll_runs','slotsync.current_app_role()=''HR''','slotsync.current_app_role()=''HR'''),
      ('payslips','slotsync.current_app_role()=''HR'' OR (slotsync.current_app_role()=''EMPLOYEE'' AND employee_id=slotsync.current_app_employee_id() AND status IN (''FINALIZED'',''PAID''))','slotsync.current_app_role()=''HR'''),
      ('payslip_lines','slotsync.current_app_role()=''HR'' OR EXISTS (SELECT 1 FROM slotsync.payslips p WHERE p.id=payslip_id AND slotsync.current_app_role()=''EMPLOYEE'' AND p.employee_id=slotsync.current_app_employee_id() AND p.status IN (''FINALIZED'',''PAID''))','slotsync.current_app_role()=''HR'''),
      ('idempotency_keys','user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL','user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL')
    ) AS x(tbl,rd,wr) LOOP
        EXECUTE format('CREATE POLICY api_read ON slotsync.%I FOR SELECT TO slotsync_api USING (%s)',r.tbl,r.rd);
        EXECUTE format('CREATE POLICY api_insert ON slotsync.%I FOR INSERT TO slotsync_api WITH CHECK (%s)',r.tbl,r.wr);
        EXECUTE format('CREATE POLICY api_update ON slotsync.%I FOR UPDATE TO slotsync_api USING (%s) WITH CHECK (%s)',r.tbl,r.wr,r.wr);
        EXECUTE format('CREATE POLICY api_delete ON slotsync.%I FOR DELETE TO slotsync_api USING (%s)',r.tbl,r.wr);
    END LOOP;
    FOR r IN SELECT unnest(ARRAY['capabilities','positions','position_capabilities','shift_templates','rotation_configs','rule_versions','role_permissions']) AS tbl LOOP
        -- role_permissions is a legacy table in some deployed databases only.
        -- RBAC remains fixed in FastAPI; fresh schemas do not create this table.
        IF to_regclass(format('slotsync.%I',r.tbl)) IS NULL THEN CONTINUE; END IF;
        EXECUTE format('CREATE POLICY api_read ON slotsync.%I FOR SELECT TO slotsync_api USING (slotsync.current_app_role() IS NOT NULL)',r.tbl);
        EXECUTE format('CREATE POLICY api_write ON slotsync.%I FOR ALL TO slotsync_api USING (slotsync.current_app_role()=%L) WITH CHECK (slotsync.current_app_role()=%L)',r.tbl,
            CASE WHEN r.tbl IN ('capabilities','positions','position_capabilities') THEN 'HR'
                 WHEN r.tbl='role_permissions' THEN '__NO_DYNAMIC_RBAC__' ELSE 'MANAGER' END,
            CASE WHEN r.tbl IN ('capabilities','positions','position_capabilities') THEN 'HR'
                 WHEN r.tbl='role_permissions' THEN '__NO_DYNAMIC_RBAC__' ELSE 'MANAGER' END);
    END LOOP;
END $$;

-- Users can be created only by ADMIN, not by the self/auth update rule above.
ALTER POLICY api_insert ON slotsync.users WITH CHECK (slotsync.current_app_role()='ADMIN');
ALTER POLICY api_delete ON slotsync.users USING (FALSE);
ALTER POLICY api_delete ON slotsync.user_sessions USING (FALSE);
ALTER POLICY api_insert ON slotsync.schedule_versions WITH CHECK (slotsync.can_write_week(week_start));
ALTER POLICY api_delete ON slotsync.schedule_versions USING (slotsync.can_write_week(week_start) AND status='DRAFT');
ALTER POLICY api_insert ON slotsync.attendance_entries WITH CHECK (slotsync.current_app_role()='HR');
ALTER POLICY api_delete ON slotsync.attendance_entries USING (slotsync.current_app_role()='HR');
ALTER POLICY api_delete ON slotsync.attendance_events USING (FALSE);
ALTER POLICY api_update ON slotsync.attendance_events USING (FALSE) WITH CHECK (FALSE);
ALTER POLICY api_insert ON slotsync.attendance_adjustments WITH CHECK (
    slotsync.current_app_role()='HR' OR (slotsync.current_app_role()='EMPLOYEE'
    AND employee_id=slotsync.current_app_employee_id() AND requested_by=slotsync.current_app_user_id() AND status='PENDING'));
ALTER POLICY api_update ON slotsync.attendance_adjustments USING (slotsync.current_app_role() IN ('HR','MANAGER'))
    WITH CHECK (slotsync.current_app_role() IN ('HR','MANAGER'));
ALTER POLICY api_delete ON slotsync.attendance_adjustments USING (FALSE);

CREATE POLICY api_read ON slotsync.notifications FOR SELECT TO slotsync_api
    USING (user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL);
CREATE POLICY api_insert ON slotsync.notifications FOR INSERT TO slotsync_api WITH CHECK (
    slotsync.current_app_role() IS NOT NULL OR NULLIF(current_setting('app.auth_email',true),'') IS NOT NULL);
CREATE POLICY api_update ON slotsync.notifications FOR UPDATE TO slotsync_api
    USING (user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL)
    WITH CHECK (user_id=slotsync.current_app_user_id());
CREATE POLICY api_read ON slotsync.audit_logs FOR SELECT TO slotsync_api USING (
    (slotsync.current_app_role()='ADMIN' AND audit_scope='AUTH_ADMIN')
    OR (slotsync.current_app_role()='MANAGER' AND audit_scope IN ('SCHEDULING','SYSTEM'))
    OR (slotsync.current_app_role()='HR' AND audit_scope IN ('HR_MASTER','ATTENDANCE','PAYROLL')));
CREATE POLICY api_insert ON slotsync.audit_logs FOR INSERT TO slotsync_api WITH CHECK (
    (actor_user_id=slotsync.current_app_user_id() AND slotsync.current_app_role() IS NOT NULL)
    OR slotsync.auth_matches_user(actor_user_id));

-- Worker gets operational reads and narrowly defined job/output writes. It has
-- no grant/policy on auth sessions, contracts, attendance, compensation or payroll.
DO $$ DECLARE r RECORD; BEGIN
    FOR r IN SELECT tablename AS tbl FROM pg_tables WHERE schemaname='slotsync'
        AND tablename NOT IN ('users','user_sessions','role_permissions','employment_terms','compensation_terms',
          'attendance_events','attendance_geofences','attendance_entries','attendance_adjustments','timesheet_periods',
          'timesheet_lines','payroll_policies','payroll_periods','payroll_runs','payslips','payslip_lines') LOOP
        EXECUTE format('GRANT SELECT ON slotsync.%I TO slotsync_worker',r.tbl);
        EXECUTE format('CREATE POLICY worker_read ON slotsync.%I FOR SELECT TO slotsync_worker USING (true)',r.tbl);
    END LOOP;
    FOR r IN SELECT unnest(ARRAY['optimization_runs','schedule_versions','assignments','schedule_shortages',
                                'overtime_requests','overtime_ledger','audit_logs','notifications']) AS tbl LOOP
        EXECUTE format('GRANT INSERT,UPDATE,DELETE ON slotsync.%I TO slotsync_worker',r.tbl);
        EXECUTE format('CREATE POLICY worker_write ON slotsync.%I FOR ALL TO slotsync_worker USING (true) WITH CHECK (true)',r.tbl);
    END LOOP;
END $$;

-- Prevent unverified email bootstrap/self-service from changing administrative
-- account fields; self password/token changes remain available after verification.
CREATE OR REPLACE FUNCTION slotsync.guard_identity_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog,slotsync AS $$
DECLARE allowed TEXT[];
BEGIN
    IF current_user<>'slotsync_api' OR slotsync.current_app_role()='ADMIN' THEN RETURN NEW; END IF;
    allowed := ARRAY['failed_attempts','locked_until','updated_at'];
    IF slotsync.current_app_role() IS NOT NULL AND OLD.id=slotsync.current_app_user_id() THEN
        allowed := allowed || ARRAY['password_hash','token_version','last_login_at'];
    END IF;
    IF (to_jsonb(NEW)-allowed) IS DISTINCT FROM (to_jsonb(OLD)-allowed) THEN
        RAISE EXCEPTION 'Administrative account fields require ADMIN' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER users_runtime_guard BEFORE UPDATE ON slotsync.users
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_identity_fields();

-- HR invalidation and employee OT rejection may only change readiness, never
-- publish or replace the assignments of a weekly version.
CREATE OR REPLACE FUNCTION slotsync.guard_version_runtime_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog,slotsync AS $$
BEGIN
    IF current_user='slotsync_api' AND slotsync.current_app_role() IN ('HR','EMPLOYEE') THEN
        IF (to_jsonb(NEW)-ARRAY['readiness','updated_at']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['readiness','updated_at']) THEN
            RAISE EXCEPTION 'Only readiness invalidation is allowed' USING ERRCODE='42501';
        END IF;
    END IF;
    IF current_user='slotsync_api' AND NEW.status='PUBLISHED' AND slotsync.current_app_role()<>'MANAGER' THEN
        RAISE EXCEPTION 'Only MANAGER can publish' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER schedule_versions_runtime_guard BEFORE UPDATE ON slotsync.schedule_versions
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_version_runtime_fields();

REVOKE ALL ON FUNCTION slotsync.is_current_write(XID), slotsync.auth_matches_user(UUID), slotsync.can_read_employee(UUID),
    slotsync.can_read_module(UUID), slotsync.can_write_module(UUID), slotsync.can_read_annual(UUID),
    slotsync.can_read_monthly(UUID), slotsync.can_write_monthly(UUID), slotsync.can_write_week(DATE),
    slotsync.can_read_version(UUID), slotsync.can_write_version(UUID), slotsync.version_is_published(UUID),
    slotsync.active_admin_ids() FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA slotsync TO slotsync_api,slotsync_worker;
