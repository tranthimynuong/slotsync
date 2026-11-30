-- ============================================================================
-- SlotSync v5.1 — PostgreSQL 16+ Production Schema Migration
-- Schema: slotsync
-- Unified Baseline: SRS v5.1 (BR01–BR12, FR01–FR22) + RBAC 5-Role Spec
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS slotsync;
SET LOCAL search_path = slotsync, extensions, pg_catalog;
REVOKE ALL ON SCHEMA slotsync FROM PUBLIC;

-- ============================================================================
-- 1. ENUM TYPES
-- ============================================================================

CREATE TYPE user_role AS ENUM (
    'ADMIN',
    'MANAGER',
    'TEAM_LEAD',
    'HR',
    'EMPLOYEE'
);

CREATE TYPE employee_status AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE capability_type AS ENUM ('SKILL', 'CERT');
CREATE TYPE shift_type AS ENUM ('DAY', 'NIGHT');
CREATE TYPE work_plan_source AS ENUM ('CYCLE_42D', 'HR_MANUAL');
CREATE TYPE preference_type AS ENUM ('PREFER', 'AVOID');
CREATE TYPE leave_type AS ENUM ('PLANNED', 'EMERGENCY');
CREATE TYPE leave_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TYPE schedule_status AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED');
CREATE TYPE schedule_readiness AS ENUM ('INVALID', 'STALE', 'WAITING_OT', 'READY');

CREATE TYPE ot_request_status AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED');
CREATE TYPE ot_ledger_source AS ENUM ('INITIAL_BALANCE', 'SCHEDULE_ASSIGNMENT');
CREATE TYPE ot_ledger_status AS ENUM ('PROJECTED', 'COMMITTED');

CREATE TYPE incident_status AS ENUM ('OPEN', 'RESOLVED');
CREATE TYPE proposal_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TYPE solver_algorithm AS ENUM ('CP_SAT', 'GREEDY');
CREATE TYPE optimization_mode AS ENUM ('INITIAL', 'REPLAN');
CREATE TYPE optimization_status AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STALE');
CREATE TYPE solver_outcome AS ENUM ('OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'TIMEOUT', 'ERROR');

CREATE TYPE audit_scope AS ENUM ('AUTH_ADMIN', 'SCHEDULING', 'HR_MASTER', 'SYSTEM');

-- ============================================================================
-- 2. COMMON TRIGGER FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 3. IDENTITY, RBAC 5-ROLE & SESSIONS
-- ============================================================================

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    username TEXT,
    password_hash TEXT,
    role user_role NOT NULL DEFAULT 'EMPLOYEE',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    -- Administrative lock (by ADMIN)
    locked_at TIMESTAMPTZ,
    locked_by UUID REFERENCES users(id) ON DELETE SET NULL,
    lock_reason TEXT,
    -- Brute-force protection
    failed_attempts SMALLINT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    -- Instant session/JWT invalidation counter
    token_version INTEGER NOT NULL DEFAULT 1,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_users_email_nonempty CHECK (length(trim(email)) > 0),
    CONSTRAINT ck_users_username_nonempty CHECK (username IS NULL OR length(trim(username)) > 0),
    CONSTRAINT ck_users_failed_attempts CHECK (failed_attempts >= 0),
    CONSTRAINT ck_users_token_version CHECK (token_version >= 1),
    CONSTRAINT ck_users_lock_consistency CHECK (
        (locked_at IS NULL AND locked_by IS NULL)
        OR (locked_at IS NOT NULL AND locked_by IS NOT NULL)
    )
);

CREATE UNIQUE INDEX uq_users_email_lower ON users (lower(email));
CREATE UNIQUE INDEX uq_users_username_lower ON users (lower(username)) WHERE username IS NOT NULL;
CREATE INDEX ix_users_role_active ON users (role, is_active);

-- Protect the last active ADMIN from being locked, deactivated, demoted, or deleted.
CREATE OR REPLACE FUNCTION protect_last_active_admin()
RETURNS TRIGGER AS $$
DECLARE
    remaining_admins INTEGER;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.role = 'ADMIN' AND OLD.is_active AND OLD.locked_at IS NULL THEN
            PERFORM pg_advisory_xact_lock(hashtext('slotsync_last_admin_guard'));
            SELECT COUNT(*) INTO remaining_admins
            FROM slotsync.users
            WHERE role = 'ADMIN' AND is_active = TRUE AND locked_at IS NULL AND id <> OLD.id;
            IF remaining_admins = 0 THEN
                RAISE EXCEPTION 'Cannot delete the last active ADMIN account'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        IF (OLD.role = 'ADMIN' AND OLD.is_active AND OLD.locked_at IS NULL)
           AND NOT (NEW.role = 'ADMIN' AND NEW.is_active AND NEW.locked_at IS NULL) THEN
            PERFORM pg_advisory_xact_lock(hashtext('slotsync_last_admin_guard'));
            SELECT COUNT(*) INTO remaining_admins
            FROM slotsync.users
            WHERE role = 'ADMIN' AND is_active = TRUE AND locked_at IS NULL AND id <> OLD.id;
            IF remaining_admins = 0 THEN
                RAISE EXCEPTION 'Cannot lock, deactivate, or demote the last active ADMIN account'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_protect_last_admin
BEFORE UPDATE OR DELETE ON users
FOR EACH ROW EXECUTE FUNCTION protect_last_active_admin();

CREATE TABLE user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    token_version INTEGER NOT NULL,
    ip_address INET,
    user_agent TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_sessions_expiry CHECK (expires_at > created_at)
);

CREATE INDEX ix_user_sessions_user_active
    ON user_sessions (user_id, expires_at DESC)
    WHERE revoked_at IS NULL;

-- ============================================================================
-- 4. HR, TEAMS, POSITIONS & CAPABILITIES (3NF)
-- ============================================================================

CREATE TABLE teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    lead_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_teams_name_nonempty CHECK (length(trim(name)) > 0)
);

CREATE INDEX ix_teams_lead_user ON teams (lead_user_id) WHERE lead_user_id IS NOT NULL;

CREATE TABLE employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    emp_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
    status employee_status NOT NULL DEFAULT 'ACTIVE',
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_employees_name_nonempty CHECK (length(trim(full_name)) > 0),
    CONSTRAINT ck_employees_effective_range CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE INDEX ix_employees_team_status ON employees (team_id, status);
CREATE INDEX ix_employees_status_code ON employees (status, emp_code);

CREATE TABLE capabilities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    type capability_type NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_capabilities_name_nonempty CHECK (length(trim(name)) > 0)
);

CREATE TABLE employee_capabilities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    capability_id UUID NOT NULL REFERENCES capabilities(id) ON DELETE RESTRICT,
    valid_from TIMESTAMPTZ NOT NULL,
    valid_to TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_emp_cap_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from),
    CONSTRAINT ex_emp_cap_no_overlap EXCLUDE USING gist (
        employee_id WITH =,
        capability_id WITH =,
        tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
    )
);

CREATE INDEX ix_emp_cap_lookup ON employee_capabilities (employee_id, capability_id, valid_to);

CREATE TABLE positions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_positions_name_nonempty CHECK (length(trim(name)) > 0)
);

CREATE TABLE position_capabilities (
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    capability_id UUID NOT NULL REFERENCES capabilities(id) ON DELETE RESTRICT,
    is_required BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (position_id, capability_id)
);

-- ============================================================================
-- 5. SHIFTS, 42-DAY ROTATION CONFIG, DEMANDS & WORK PLANS
-- ============================================================================

CREATE TABLE shift_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    shift_type shift_type NOT NULL,
    start_time TIME NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 720,
    split_minutes INTEGER NOT NULL DEFAULT 360,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_shift_template_duration CHECK (duration_minutes BETWEEN 60 AND 1439),
    CONSTRAINT ck_shift_template_split CHECK (split_minutes > 0 AND split_minutes < duration_minutes)
);

CREATE TABLE rotation_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    cycle_days SMALLINT NOT NULL DEFAULT 42,
    anchor_date DATE NOT NULL,
    phase_rules JSONB NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_rotation_cycle_days CHECK (cycle_days > 0),
    CONSTRAINT ck_rotation_anchor_monday CHECK (EXTRACT(ISODOW FROM anchor_date) = 1)
);

CREATE TABLE shift_instances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES shift_templates(id) ON DELETE RESTRICT,
    week_start DATE NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_shift_interval CHECK (end_at > start_at),
    CONSTRAINT ck_shift_revision CHECK (revision > 0),
    CONSTRAINT ck_shift_week_monday CHECK (
        week_start = date_trunc('week', start_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    ),
    CONSTRAINT uq_shift_template_start UNIQUE (template_id, start_at)
);

CREATE INDEX ix_shift_instances_week_start ON shift_instances (week_start, start_at);
CREATE INDEX ix_shift_instances_time_range ON shift_instances (start_at, end_at);

CREATE TABLE staffing_demands (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE CASCADE,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    required_count INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_demand_count CHECK (required_count >= 0),
    CONSTRAINT ck_demand_revision CHECK (revision > 0),
    CONSTRAINT uq_demand_shift_position UNIQUE (shift_id, position_id)
);

CREATE TABLE work_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id UUID REFERENCES shift_instances(id) ON DELETE SET NULL,
    week_start DATE NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL,
    source work_plan_source NOT NULL DEFAULT 'CYCLE_42D',
    revision INTEGER NOT NULL DEFAULT 1,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_work_plan_interval CHECK (end_at > start_at),
    CONSTRAINT ck_work_plan_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    CONSTRAINT ck_work_plan_revision CHECK (revision > 0),
    CONSTRAINT ex_work_plan_no_overlap EXCLUDE USING gist (
        employee_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    )
);

CREATE INDEX ix_work_plans_employee_week ON work_plans (employee_id, week_start);
CREATE INDEX ix_work_plans_week_time ON work_plans (week_start, start_at, end_at);

-- ============================================================================
-- 6. PREFERENCES & LEAVE REQUESTS
-- ============================================================================

CREATE TABLE preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE CASCADE,
    preference_type preference_type NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_preferences_emp_shift UNIQUE (employee_id, shift_id)
);

CREATE INDEX ix_preferences_shift ON preferences (shift_id);

CREATE TABLE leave_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type leave_type NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL,
    reason TEXT,
    status leave_status NOT NULL DEFAULT 'PENDING',
    reviewer_id UUID REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_leave_interval CHECK (end_at > start_at),
    CONSTRAINT ex_leave_no_active_overlap EXCLUDE USING gist (
        employee_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status IN ('PENDING', 'APPROVED'))
);

CREATE INDEX ix_leave_employee_status_time ON leave_requests (employee_id, status, start_at, end_at);
CREATE INDEX ix_leave_status_created ON leave_requests (status, created_at);

-- ============================================================================
-- 7. RULES, SCHEDULES, ASSIGNMENTS, SHORTAGES & OPTIMIZATION QUEUE
-- ============================================================================

CREATE TABLE rule_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_no INTEGER NOT NULL UNIQUE,
    min_rest_hours SMALLINT NOT NULL DEFAULT 12,
    max_shifts_week SMALLINT NOT NULL DEFAULT 4,
    max_hours_week SMALLINT NOT NULL DEFAULT 48,
    ot_daily_limit_minutes INTEGER NOT NULL DEFAULT 360,
    ot_monthly_limit_minutes INTEGER NOT NULL DEFAULT 1440,
    ot_yearly_limit_minutes INTEGER NOT NULL DEFAULT 7200,
    ot_response_ttl_hours SMALLINT NOT NULL DEFAULT 24,
    ot_min_lead_hours SMALLINT NOT NULL DEFAULT 2,
    extra_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_rule_version_no CHECK (version_no > 0),
    CONSTRAINT ck_rule_positive_limits CHECK (
        min_rest_hours >= 0
        AND max_shifts_week > 0
        AND max_hours_week > 0
        AND ot_daily_limit_minutes >= 0
        AND ot_monthly_limit_minutes >= ot_daily_limit_minutes
        AND ot_yearly_limit_minutes >= ot_monthly_limit_minutes
        AND ot_response_ttl_hours > 0
        AND ot_min_lead_hours >= 0
    )
);

CREATE UNIQUE INDEX uq_rule_versions_single_active
    ON rule_versions (is_active)
    WHERE is_active = TRUE;

CREATE TABLE publication_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    leave_request_id UUID REFERENCES leave_requests(id) ON DELETE RESTRICT,
    published_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    validation_summary JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE schedule_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    week_start DATE NOT NULL,
    version_no INTEGER NOT NULL,
    parent_version_id UUID REFERENCES schedule_versions(id) ON DELETE SET NULL,
    rule_version_id UUID NOT NULL REFERENCES rule_versions(id) ON DELETE RESTRICT,
    publication_batch_id UUID REFERENCES publication_batches(id) ON DELETE SET NULL,
    leave_request_id UUID REFERENCES leave_requests(id) ON DELETE SET NULL,
    status schedule_status NOT NULL DEFAULT 'DRAFT',
    readiness schedule_readiness NOT NULL DEFAULT 'INVALID',
    data_fingerprint CHAR(64) NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    published_by UUID REFERENCES users(id) ON DELETE SET NULL,
    published_at TIMESTAMPTZ,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_sched_week_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    CONSTRAINT ck_sched_version_no CHECK (version_no > 0),
    CONSTRAINT ck_sched_revision CHECK (revision > 0),
    CONSTRAINT uq_sched_week_version UNIQUE (week_start, version_no)
);

CREATE UNIQUE INDEX uq_schedule_versions_one_published_per_week
    ON schedule_versions (week_start)
    WHERE status = 'PUBLISHED';
CREATE INDEX ix_schedule_versions_week_status ON schedule_versions (week_start, status);

CREATE TABLE assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    slot_no SMALLINT NOT NULL,
    segment_no SMALLINT NOT NULL,
    is_split BOOLEAN NOT NULL DEFAULT FALSE,
    home_team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
    assigned_team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL,
    overtime_minutes INTEGER NOT NULL DEFAULT 0,
    is_locked BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_assign_slot_no CHECK (slot_no > 0),
    CONSTRAINT ck_assign_segment_no CHECK (segment_no IN (1, 2)),
    CONSTRAINT ck_assign_interval CHECK (end_at > start_at),
    CONSTRAINT ck_assign_ot_bounds CHECK (
        overtime_minutes >= 0
        AND overtime_minutes <= EXTRACT(EPOCH FROM (end_at - start_at)) / 60
    ),
    CONSTRAINT uq_assign_version_emp_shift_seg UNIQUE (version_id, employee_id, shift_id, segment_no),
    CONSTRAINT uq_assign_version_slot_seg UNIQUE (version_id, shift_id, position_id, slot_no, segment_no),
    CONSTRAINT ex_assign_emp_no_overlap EXCLUDE USING gist (
        version_id WITH =,
        employee_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    )
);

CREATE INDEX ix_assignments_version_shift ON assignments (version_id, shift_id, position_id);
CREATE INDEX ix_assignments_employee_time ON assignments (employee_id, start_at, end_at);

CREATE TABLE schedule_shortages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
    shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    segment_no SMALLINT NOT NULL,
    missing_count INTEGER NOT NULL,
    missing_minutes INTEGER NOT NULL,
    reason_code TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_shortage_segment CHECK (segment_no IN (1, 2)),
    CONSTRAINT ck_shortage_count CHECK (missing_count > 0),
    CONSTRAINT ck_shortage_minutes CHECK (missing_minutes > 0),
    CONSTRAINT uq_shortage_version_seg UNIQUE (version_id, shift_id, position_id, segment_no)
);

CREATE TABLE optimization_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    week_start DATE NOT NULL,
    target_version_id UUID REFERENCES schedule_versions(id) ON DELETE SET NULL,
    base_version_id UUID REFERENCES schedule_versions(id) ON DELETE SET NULL,
    rule_version_id UUID NOT NULL REFERENCES rule_versions(id) ON DELETE RESTRICT,
    algorithm solver_algorithm NOT NULL,
    mode optimization_mode NOT NULL,
    status optimization_status NOT NULL DEFAULT 'QUEUED',
    solver_outcome solver_outcome,
    seed INTEGER NOT NULL DEFAULT 42,
    snapshot_hash CHAR(64) NOT NULL,
    input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    runtime_ms INTEGER,
    error_message TEXT,
    locked_at TIMESTAMPTZ,
    locked_by TEXT,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_opt_week_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    CONSTRAINT ck_opt_runtime CHECK (runtime_ms IS NULL OR runtime_ms >= 0),
    CONSTRAINT ck_opt_times CHECK (finished_at IS NULL OR started_at IS NULL OR finished_at >= started_at)
);

-- Queue worker index for SELECT ... FOR UPDATE SKIP LOCKED
CREATE INDEX ix_optimization_runs_queue
    ON optimization_runs (created_at ASC)
    WHERE status = 'QUEUED';
CREATE INDEX ix_optimization_runs_week_created ON optimization_runs (week_start, created_at DESC);

-- ============================================================================
-- 8. OVERTIME REQUESTS, DAILY OT LEDGER, INCIDENTS & TRANSFER PROPOSALS
-- ============================================================================

CREATE TABLE overtime_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
    assignment_id UUID NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    ot_minutes INTEGER NOT NULL,
    assignment_signature_hash CHAR(64) NOT NULL,
    status ot_request_status NOT NULL DEFAULT 'PENDING',
    expires_at TIMESTAMPTZ NOT NULL,
    responded_at TIMESTAMPTZ,
    response_note TEXT,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_ot_req_minutes CHECK (ot_minutes > 0)
);

CREATE UNIQUE INDEX uq_ot_requests_one_active_per_assignment
    ON overtime_requests (assignment_id)
    WHERE status IN ('PENDING', 'ACCEPTED');
CREATE INDEX ix_ot_requests_version_status ON overtime_requests (version_id, status);
CREATE INDEX ix_ot_requests_employee_status ON overtime_requests (employee_id, status, expires_at);

CREATE TABLE overtime_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    source ot_ledger_source NOT NULL,
    version_id UUID REFERENCES schedule_versions(id) ON DELETE CASCADE,
    assignment_id UUID REFERENCES assignments(id) ON DELETE CASCADE,
    calendar_date DATE NOT NULL,
    ot_minutes INTEGER NOT NULL,
    status ot_ledger_status NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_ot_ledger_minutes CHECK (ot_minutes > 0 AND ot_minutes <= 1440),
    CONSTRAINT ck_ot_ledger_source_consistency CHECK (
        (source = 'INITIAL_BALANCE' AND version_id IS NULL AND assignment_id IS NULL AND status = 'COMMITTED')
        OR (source = 'SCHEDULE_ASSIGNMENT' AND version_id IS NOT NULL AND assignment_id IS NOT NULL)
    )
);

CREATE INDEX ix_ot_ledger_emp_status_date ON overtime_ledger (employee_id, status, calendar_date);
CREATE INDEX ix_ot_ledger_version_emp ON overtime_ledger (version_id, employee_id) WHERE version_id IS NOT NULL;

CREATE TABLE incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE RESTRICT,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    leave_request_id UUID REFERENCES leave_requests(id) ON DELETE SET NULL,
    reported_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    unavailable_from TIMESTAMPTZ NOT NULL,
    status incident_status NOT NULL DEFAULT 'OPEN',
    resolution_note TEXT,
    resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_incidents_status_shift ON incidents (status, shift_id);

CREATE TABLE transfer_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
    proposer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    target_shift_id UUID NOT NULL REFERENCES shift_instances(id) ON DELETE RESTRICT,
    source_shift_id UUID REFERENCES shift_instances(id) ON DELETE SET NULL,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    segment_no SMALLINT,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    reason TEXT,
    status proposal_status NOT NULL DEFAULT 'PENDING',
    reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_proposal_segment CHECK (segment_no IS NULL OR segment_no IN (1, 2))
);

CREATE INDEX ix_transfer_proposals_team_status ON transfer_proposals (team_id, status, created_at DESC);

-- ============================================================================
-- 9. NOTIFICATIONS, APPEND-ONLY AUDIT LOGS & IDEMPOTENCY
-- ============================================================================

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_notifications_user_unread ON notifications (user_id, read_at, created_at DESC);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    audit_scope audit_scope NOT NULL,
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(100) NOT NULL,
    entity_id UUID,
    description TEXT,
    before_state JSONB,
    after_state JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    request_id TEXT,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_audit_logs_scope_created ON audit_logs (audit_scope, created_at DESC);
CREATE INDEX ix_audit_logs_actor_created ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX ix_audit_logs_action ON audit_logs (action);
CREATE INDEX ix_audit_logs_entity ON audit_logs (entity_type, entity_id);
CREATE INDEX ix_audit_logs_metadata_gin ON audit_logs USING GIN (metadata);

-- Enforce strict append-only immutability on audit_logs
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only; % is prohibited', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

CREATE TABLE idempotency_keys (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    route TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    response_status SMALLINT NOT NULL CHECK (response_status BETWEEN 200 AND 299),
    response_body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
    PRIMARY KEY (user_id, route, idempotency_key)
);

CREATE INDEX ix_idempotency_expires ON idempotency_keys (expires_at);

-- ============================================================================
-- 10. UPDATED_AT TRIGGERS
-- ============================================================================

CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_teams_updated_at BEFORE UPDATE ON teams FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_employees_updated_at BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_emp_cap_updated_at BEFORE UPDATE ON employee_capabilities FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_rotation_configs_updated_at BEFORE UPDATE ON rotation_configs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_shift_instances_updated_at BEFORE UPDATE ON shift_instances FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_staffing_demands_updated_at BEFORE UPDATE ON staffing_demands FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_work_plans_updated_at BEFORE UPDATE ON work_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_preferences_updated_at BEFORE UPDATE ON preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_leave_requests_updated_at BEFORE UPDATE ON leave_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_schedule_versions_updated_at BEFORE UPDATE ON schedule_versions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_assignments_updated_at BEFORE UPDATE ON assignments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_optimization_runs_updated_at BEFORE UPDATE ON optimization_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_overtime_requests_updated_at BEFORE UPDATE ON overtime_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_incidents_updated_at BEFORE UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_transfer_proposals_updated_at BEFORE UPDATE ON transfer_proposals FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================================
-- 11. BASELINE CATALOG SEED (Deterministic Master Data)
-- Note: Demo users & 30 employees are seeded via application seed script
-- so passwords are hashed with Argon2id (never stored plaintext in SQL/Git).
-- ============================================================================

INSERT INTO teams (code, name) VALUES
    ('TEAM_A', 'Tổ A'),
    ('TEAM_B', 'Tổ B'),
    ('TEAM_C', 'Tổ C'),
    ('TEAM_D', 'Tổ D');

INSERT INTO positions (code, name) VALUES
    ('OPERATOR', 'Vận hành máy'),
    ('MAINTENANCE', 'Kỹ thuật bảo trì');

INSERT INTO capabilities (code, name, type) VALUES
    ('OP_MACHINE', 'Kỹ năng vận hành máy', 'SKILL'),
    ('MAINT_TECH', 'Kỹ năng kỹ thuật bảo trì', 'SKILL'),
    ('CERT_OP', 'Chứng nhận an toàn vận hành', 'CERT');

INSERT INTO position_capabilities (position_id, capability_id, is_required)
SELECT p.id, c.id, TRUE
FROM positions p
JOIN capabilities c ON
    (p.code = 'OPERATOR' AND c.code IN ('OP_MACHINE', 'CERT_OP'))
 OR (p.code = 'MAINTENANCE' AND c.code IN ('MAINT_TECH', 'CERT_OP'));

INSERT INTO shift_templates (code, name, shift_type, start_time, duration_minutes, split_minutes) VALUES
    ('DAY_12H', 'Ca ngày 12 giờ (07:00–19:00)', 'DAY', '07:00:00', 720, 360),
    ('NIGHT_12H', 'Ca đêm 12 giờ (19:00–07:00+1)', 'NIGHT', '19:00:00', 720, 360);

INSERT INTO rotation_configs (code, name, cycle_days, anchor_date, phase_rules) VALUES (
    'CYCLE_42D_4TEAMS',
    'Chu kỳ 42 ngày (2 khối 21 ngày đảo pha Ngày/Đêm)',
    42,
    DATE '2027-01-04',
    '{
      "block_1_days": [0, 20],
      "block_1": {"DAY_EVEN": "TEAM_A", "DAY_ODD": "TEAM_B", "NIGHT_EVEN": "TEAM_C", "NIGHT_ODD": "TEAM_D"},
      "block_2_days": [21, 41],
      "block_2": {"DAY_EVEN": "TEAM_C", "DAY_ODD": "TEAM_D", "NIGHT_EVEN": "TEAM_A", "NIGHT_ODD": "TEAM_B"}
    }'::jsonb
);

INSERT INTO rule_versions (
    version_no,
    min_rest_hours,
    max_shifts_week,
    max_hours_week,
    ot_daily_limit_minutes,
    ot_monthly_limit_minutes,
    ot_yearly_limit_minutes,
    ot_response_ttl_hours,
    ot_min_lead_hours,
    is_active
) VALUES (1, 12, 4, 48, 360, 1440, 7200, 24, 2, TRUE);

-- ============================================================================
-- 12. ROW LEVEL SECURITY (Defense-in-Depth for Supabase)
-- FastAPI connects via privileged DB role; enabling RLS blocks direct anon/auth client access.
-- ============================================================================

ALTER TABLE slotsync.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.employee_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.position_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.shift_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.rotation_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.shift_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.staffing_demands ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.work_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.publication_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.schedule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.schedule_shortages ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.optimization_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.overtime_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.overtime_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.transfer_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.idempotency_keys ENABLE ROW LEVEL SECURITY;

COMMIT;
