BEGIN;
-- SlotSync PostgreSQL DDL
-- PostgreSQL 16+ recommended
-- Run as a migration against an empty database.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
CREATE SCHEMA slotsync;
SET LOCAL search_path = slotsync, extensions, pg_catalog;
REVOKE ALL ON SCHEMA slotsync FROM PUBLIC;

-- =========================
-- 1. ENUMS
-- =========================
CREATE TYPE user_role AS ENUM ('MANAGER', 'EMPLOYEE');
CREATE TYPE employee_status AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE leave_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE shift_status AS ENUM ('ACTIVE', 'CANCELLED');
CREATE TYPE draft_status AS ENUM ('OPEN', 'OPTIMIZING', 'READY', 'INVALID', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE draft_scope_mode AS ENUM ('WEEKLY', 'RESCHEDULING');
CREATE TYPE assignment_type AS ENUM ('REGULAR', 'TRANSFER', 'OVERTIME', 'TRANSFER_OVERTIME');
CREATE TYPE solver_status AS ENUM ('OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN', 'MODEL_INVALID', 'ERROR');
CREATE TYPE publication_status AS ENUM ('PUBLISHED', 'FAILED');
CREATE TYPE consent_status AS ENUM ('NOT_REQUIRED', 'NOT_REQUESTED', 'PENDING', 'APPROVED', 'REJECTED', 'INVALIDATED');
CREATE TYPE change_type AS ENUM ('ADDED', 'REMOVED', 'MODIFIED');
CREATE TYPE qualification_type AS ENUM ('SKILL', 'CERTIFICATE');
CREATE TYPE leave_event_type AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'UPDATED');
CREATE TYPE consent_event_type AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'INVALIDATED');

-- =========================
-- 2. IDENTITY & HR
-- =========================
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role user_role NOT NULL DEFAULT 'EMPLOYEE',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_users_email_nonempty CHECK (length(trim(email)) > 0)
);
CREATE UNIQUE INDEX uq_users_email_lower ON users (lower(email));

CREATE TABLE employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    employee_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    phone TEXT,
    status employee_status NOT NULL DEFAULT 'ACTIVE',
    hire_date DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_employee_name_nonempty CHECK (length(trim(full_name)) > 0)
);
CREATE INDEX ix_employees_status_code ON employees(status, employee_code);

CREATE TABLE teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_team_name_nonempty CHECK (length(trim(name)) > 0)
);

CREATE TABLE team_memberships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
    valid_from DATE NOT NULL,
    valid_to DATE,
    is_home_team BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_membership_dates CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX ix_memberships_employee_dates ON team_memberships(employee_id, valid_from, valid_to);
CREATE INDEX ix_memberships_team_dates ON team_memberships(team_id, valid_from, valid_to);
-- Prevent overlapping effective-date membership records for the same employee.
ALTER TABLE team_memberships ADD CONSTRAINT ex_membership_employee_period
    EXCLUDE USING gist (
        employee_id WITH =,
        daterange(valid_from, valid_to, '[)') WITH &&
    );

CREATE TABLE positions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE qualifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    qualification_type qualification_type NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE employee_qualifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    qualification_id UUID NOT NULL REFERENCES qualifications(id) ON DELETE RESTRICT,
    valid_from DATE NOT NULL,
    valid_until DATE,
    verified_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_emp_qualification_dates CHECK (valid_until IS NULL OR valid_until >= valid_from),
    CONSTRAINT uq_employee_qualification_period UNIQUE(employee_id, qualification_id, valid_from)
);
CREATE INDEX ix_emp_qualifications_lookup ON employee_qualifications(employee_id, qualification_id, valid_until);

CREATE TABLE position_qualifications (
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    qualification_id UUID NOT NULL REFERENCES qualifications(id) ON DELETE RESTRICT,
    is_required BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY(position_id, qualification_id)
);

-- =========================
-- 3. SHIFT, ROTATION & WORK PLAN
-- =========================
CREATE TABLE shift_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    shift_type TEXT NOT NULL CHECK (shift_type IN ('DAY', 'NIGHT')),
    start_local_time TIME NOT NULL,
    duration_minutes INTEGER NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_template_duration CHECK (duration_minutes BETWEEN 1 AND 1439)
);

CREATE TABLE shifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID REFERENCES shift_templates(id) ON DELETE SET NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    week_start DATE NOT NULL,
    shift_label TEXT NOT NULL,
    shift_type TEXT NOT NULL CHECK (shift_type IN ('DAY', 'NIGHT')),
    status shift_status NOT NULL DEFAULT 'ACTIVE',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_shift_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_shift_week_monday CHECK (week_start = date_trunc('week', starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
    UNIQUE (shift_type, starts_at, ends_at)
);
CREATE INDEX ix_shifts_week_start_time ON shifts(week_start, starts_at);
CREATE INDEX ix_shifts_interval ON shifts(starts_at, ends_at);

CREATE TABLE rotation_patterns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    cycle_weeks SMALLINT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_rotation_cycle CHECK (cycle_weeks > 0)
);

CREATE TABLE rotation_pattern_weeks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pattern_id UUID NOT NULL REFERENCES rotation_patterns(id) ON DELETE CASCADE,
    week_index SMALLINT NOT NULL,
    shift_type TEXT NOT NULL CHECK (shift_type IN ('DAY', 'NIGHT', 'OFF')),
    days_mask SMALLINT NOT NULL DEFAULT 127,
    CONSTRAINT ck_rotation_week_index CHECK (week_index >= 0),
    CONSTRAINT ck_days_mask CHECK (days_mask BETWEEN 0 AND 127),
    CONSTRAINT uq_pattern_week UNIQUE(pattern_id, week_index)
);

CREATE TABLE team_rotations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    pattern_id UUID NOT NULL REFERENCES rotation_patterns(id) ON DELETE RESTRICT,
    cycle_start_date DATE NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (extract(isodow FROM cycle_start_date) = 1),
    CONSTRAINT uq_team_rotation_start UNIQUE(team_id, cycle_start_date)
);
CREATE INDEX ix_team_rotation_active ON team_rotations(team_id, is_active);

CREATE TABLE work_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    week_start DATE NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_work_plan_monday CHECK (extract(isodow FROM week_start) = 1),
    CONSTRAINT ck_work_plan_revision CHECK (revision > 0),
    CONSTRAINT uq_work_plan_employee_week_revision UNIQUE(employee_id, week_start, revision)
);

CREATE TABLE work_plan_intervals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    work_plan_id UUID NOT NULL REFERENCES work_plans(id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    position_id UUID REFERENCES positions(id) ON DELETE RESTRICT,
    team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    CONSTRAINT ck_work_plan_interval CHECK (ends_at > starts_at)
);
CREATE INDEX ix_work_plan_intervals_time ON work_plan_intervals(work_plan_id, starts_at, ends_at);

-- =========================
-- 4. DEMAND, PREFERENCES & LEAVE
-- =========================
CREATE TABLE staffing_requirements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    required_count INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_staffing_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_staffing_count CHECK (required_count > 0)
);
CREATE INDEX ix_staffing_shift_position ON staffing_requirements(shift_id, position_id, team_id);

CREATE TABLE shift_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_employee_shift_preference UNIQUE(employee_id, shift_id)
);
CREATE INDEX ix_preferences_shift ON shift_preferences(shift_id, employee_id);

CREATE TABLE leave_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    reason TEXT,
    status leave_status NOT NULL DEFAULT 'PENDING',
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_leave_interval CHECK (ends_at > starts_at)
);
CREATE INDEX ix_leave_employee_status_time ON leave_requests(employee_id, status, starts_at, ends_at);
CREATE INDEX ix_leave_queue ON leave_requests(status, submitted_at);

CREATE TABLE leave_request_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    leave_request_id UUID NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    event_type leave_event_type NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_leave_events_request ON leave_request_events(leave_request_id, created_at);

-- =========================
-- 5. DRAFTS & SOLVER
-- =========================
CREATE TABLE schedule_weeks (
    week_start DATE PRIMARY KEY CHECK (extract(isodow FROM week_start) = 1)
);

CREATE TABLE schedule_drafts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status draft_status NOT NULL DEFAULT 'OPEN',
    scope_mode draft_scope_mode NOT NULL DEFAULT 'WEEKLY',
    revision INTEGER NOT NULL DEFAULT 1,
    leave_request_id UUID REFERENCES leave_requests(id) ON DELETE SET NULL,
    input_snapshot_hash TEXT,
    title TEXT,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_draft_revision CHECK (revision > 0)
);

CREATE TABLE draft_week_scopes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    week_start DATE NOT NULL REFERENCES schedule_weeks(week_start) ON DELETE RESTRICT,
    base_schedule_version_id UUID, -- FK added later
    CONSTRAINT ck_draft_scope_monday CHECK (extract(isodow FROM week_start) = 1),
    UNIQUE (draft_id),
    CONSTRAINT uq_draft_scope_week UNIQUE(draft_id, week_start)
);
CREATE INDEX ix_draft_week_scope_week ON draft_week_scopes(week_start, draft_id);

CREATE TABLE draft_requirements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    week_start DATE NOT NULL,
    source_requirement_id UUID REFERENCES staffing_requirements(id) ON DELETE SET NULL,
    shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    required_count INTEGER NOT NULL,
    FOREIGN KEY (draft_id, week_start) REFERENCES draft_week_scopes(draft_id, week_start) ON DELETE CASCADE,
    UNIQUE (id, draft_id),
    UNIQUE NULLS NOT DISTINCT (draft_id, shift_id, position_id, team_id),
    CONSTRAINT ck_draft_requirement_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_draft_requirement_count CHECK (required_count > 0),
    CONSTRAINT ck_draft_requirement_week CHECK (extract(isodow FROM week_start) = 1)
);
CREATE INDEX ix_draft_requirements_draft_week ON draft_requirements(draft_id, week_start);

CREATE TABLE draft_requirement_slots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_requirement_id UUID NOT NULL,
    draft_id UUID NOT NULL,
    FOREIGN KEY (draft_requirement_id, draft_id) REFERENCES draft_requirements(id, draft_id) ON DELETE CASCADE,
    UNIQUE (id, draft_id),
    slot_number INTEGER NOT NULL,
    CONSTRAINT ck_requirement_slot_number CHECK (slot_number > 0),
    CONSTRAINT uq_requirement_slot_number UNIQUE(draft_requirement_id, slot_number)
);

CREATE TABLE draft_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    requirement_slot_id UUID NOT NULL,
    FOREIGN KEY (requirement_slot_id, draft_id) REFERENCES draft_requirement_slots(id, draft_id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    assigned_team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    home_team_id_snapshot UUID REFERENCES teams(id) ON DELETE RESTRICT,
    assignment_type assignment_type NOT NULL DEFAULT 'REGULAR',
    is_locked BOOLEAN NOT NULL DEFAULT FALSE,
    source_assignment_id UUID, -- optional lineage to a published assignment
    overtime_minutes INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_draft_assignment_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_draft_assignment_overtime CHECK (overtime_minutes BETWEEN 0 AND extract(epoch FROM ends_at - starts_at) / 60)
);
CREATE INDEX ix_draft_assignment_employee_time ON draft_assignments(draft_id, employee_id, starts_at, ends_at);
CREATE INDEX ix_draft_assignment_slot_time ON draft_assignments(requirement_slot_id, starts_at, ends_at);

CREATE TABLE draft_assignment_overtime_segments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_assignment_id UUID NOT NULL REFERENCES draft_assignments(id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    minutes INTEGER NOT NULL,
    CONSTRAINT ck_draft_ot_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_draft_ot_minutes CHECK (minutes > 0)
);
CREATE INDEX ix_draft_ot_assignment ON draft_assignment_overtime_segments(draft_assignment_id, starts_at);

CREATE TABLE draft_shortages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    requirement_slot_id UUID NOT NULL,
    FOREIGN KEY (requirement_slot_id, draft_id) REFERENCES draft_requirement_slots(id, draft_id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    missing_count INTEGER NOT NULL DEFAULT 1,
    reason_code TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_shortage_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_shortage_count CHECK (missing_count > 0)
);
CREATE INDEX ix_shortage_draft_time ON draft_shortages(draft_id, starts_at);

CREATE TABLE draft_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    change_type change_type NOT NULL,
    before_assignment_json JSONB,
    after_assignment_json JSONB,
    source_assignment_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_draft_changes_draft ON draft_changes(draft_id, created_at);

CREATE TABLE solver_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    algorithm TEXT NOT NULL,
    solver_status solver_status NOT NULL,
    elapsed_ms INTEGER NOT NULL DEFAULT 0,
    objective_value NUMERIC,
    metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    input_snapshot_hash TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    error_message TEXT,
    CONSTRAINT ck_solver_elapsed CHECK (elapsed_ms >= 0),
    CONSTRAINT ck_solver_time CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX ix_solver_run_draft_time ON solver_runs(draft_id, started_at);

CREATE TABLE solver_run_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    solver_run_id UUID NOT NULL REFERENCES solver_runs(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    requirement_snapshot JSONB NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT ck_solver_run_assignment_interval CHECK (ends_at > starts_at)
);

-- =========================
-- 6. PUBLICATION & IMMUTABLE VERSIONS
-- =========================
CREATE TABLE schedule_publications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    published_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    leave_request_id UUID REFERENCES leave_requests(id) ON DELETE RESTRICT,
    status publication_status NOT NULL DEFAULT 'PUBLISHED',
    validation_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE schedule_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    week_start DATE NOT NULL,
    version_number INTEGER NOT NULL,
    publication_id UUID NOT NULL REFERENCES schedule_publications(id) ON DELETE RESTRICT,
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE RESTRICT,
    published_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_current BOOLEAN NOT NULL DEFAULT TRUE,
    snapshot_hash TEXT,
    FOREIGN KEY (draft_id, week_start) REFERENCES draft_week_scopes(draft_id, week_start) ON DELETE RESTRICT,
    UNIQUE (id, week_start),
    UNIQUE (id, publication_id, draft_id, week_start),
    CONSTRAINT ck_schedule_version_monday CHECK (extract(isodow FROM week_start) = 1),
    CONSTRAINT ck_schedule_version_number CHECK (version_number > 0),
    CONSTRAINT uq_schedule_version_week_number UNIQUE(week_start, version_number)
);
CREATE UNIQUE INDEX uq_schedule_version_current_week ON schedule_versions(week_start) WHERE is_current;
CREATE INDEX ix_schedule_versions_week_current ON schedule_versions(week_start, is_current);

ALTER TABLE draft_week_scopes ADD CONSTRAINT fk_draft_scope_base_version
    FOREIGN KEY (base_schedule_version_id, week_start) REFERENCES schedule_versions(id, week_start) ON DELETE RESTRICT;

CREATE TABLE schedule_publication_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    publication_id UUID NOT NULL REFERENCES schedule_publications(id) ON DELETE CASCADE,
    schedule_version_id UUID NOT NULL UNIQUE,
    draft_id UUID NOT NULL UNIQUE,
    week_start DATE NOT NULL,
    FOREIGN KEY (schedule_version_id, publication_id, draft_id, week_start)
        REFERENCES schedule_versions(id, publication_id, draft_id, week_start) ON DELETE RESTRICT,
    CONSTRAINT uq_publication_week UNIQUE(publication_id, week_start)
);

CREATE TABLE published_requirements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_version_id UUID NOT NULL REFERENCES schedule_versions(id) ON DELETE RESTRICT,
    shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    required_count INTEGER NOT NULL CHECK (required_count > 0),
    CHECK (ends_at > starts_at),
    UNIQUE (id, schedule_version_id, shift_id, position_id),
    UNIQUE NULLS NOT DISTINCT (schedule_version_id, shift_id, position_id, team_id)
);

CREATE TABLE published_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_version_id UUID NOT NULL REFERENCES schedule_versions(id) ON DELETE RESTRICT,
    published_requirement_id UUID NOT NULL,
    slot_number INTEGER NOT NULL CHECK (slot_number > 0),
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
    shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
    FOREIGN KEY (published_requirement_id, schedule_version_id, shift_id, position_id)
        REFERENCES published_requirements(id, schedule_version_id, shift_id, position_id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    assigned_team_id UUID REFERENCES teams(id) ON DELETE RESTRICT,
    home_team_id_snapshot UUID REFERENCES teams(id) ON DELETE RESTRICT,
    assignment_type assignment_type NOT NULL,
    overtime_minutes INTEGER NOT NULL DEFAULT 0,
    source_draft_assignment_id UUID REFERENCES draft_assignments(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_published_assignment_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_published_assignment_ot CHECK (overtime_minutes BETWEEN 0 AND extract(epoch FROM ends_at - starts_at) / 60)
);
CREATE INDEX ix_published_assignment_employee_time ON published_assignments(employee_id, starts_at, ends_at);
CREATE INDEX ix_published_assignment_version_employee ON published_assignments(schedule_version_id, employee_id);

CREATE TABLE published_assignment_overtime_segments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    published_assignment_id UUID NOT NULL REFERENCES published_assignments(id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    minutes INTEGER NOT NULL,
    CONSTRAINT ck_published_ot_interval CHECK (ends_at > starts_at),
    CONSTRAINT ck_published_ot_minutes CHECK (minutes > 0)
);

CREATE TABLE publication_validations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    publication_id UUID REFERENCES schedule_publications(id) ON DELETE CASCADE,
    draft_id UUID NOT NULL REFERENCES schedule_drafts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    passed BOOLEAN NOT NULL,
    result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    validated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    validated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_validation_revision CHECK (revision > 0)
);

-- =========================
-- 7. OVERTIME CONSENT, CONFIG, NOTIFICATIONS, AUDIT
-- =========================
CREATE TABLE overtime_consent_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_assignment_id UUID NOT NULL REFERENCES draft_assignments(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    status consent_status NOT NULL DEFAULT 'PENDING',
    requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    responded_at TIMESTAMPTZ,
    assignment_signature_hash TEXT NOT NULL CHECK (length(trim(assignment_signature_hash)) > 0),
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'INVALIDATED'))
);
CREATE UNIQUE INDEX uq_active_assignment_consent
    ON overtime_consent_requests(draft_assignment_id)
    WHERE status IN ('PENDING', 'APPROVED');

CREATE TABLE overtime_history (
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    local_date DATE NOT NULL,
    overtime_minutes INTEGER NOT NULL CHECK (overtime_minutes BETWEEN 0 AND 1440),
    PRIMARY KEY (employee_id, local_date)
);

CREATE TABLE idempotency_records (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    route TEXT NOT NULL,
    request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 1 AND 255),
    request_hash TEXT NOT NULL,
    response_status SMALLINT NOT NULL CHECK (response_status BETWEEN 200 AND 299),
    response_body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, route, request_key)
);

CREATE INDEX ix_overtime_consent_employee_status ON overtime_consent_requests(employee_id, status);

CREATE TABLE overtime_consent_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    consent_request_id UUID NOT NULL REFERENCES overtime_consent_requests(id) ON DELETE CASCADE,
    event_type consent_event_type NOT NULL,
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE constraint_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL,
    value_json JSONB NOT NULL,
    effective_from DATE NOT NULL,
    effective_to DATE,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_constraint_config_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT uq_constraint_config_code_from UNIQUE(code, effective_from)
);

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    related_entity_type TEXT,
    related_entity_id UUID,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_notifications_user_read_time ON notifications(user_id, read_at, created_at DESC);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id UUID,
    before_json JSONB,
    after_json JSONB,
    request_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_audit_entity_time ON audit_logs(entity_type, entity_id, created_at);
CREATE INDEX ix_audit_actor_time ON audit_logs(actor_user_id, created_at);

-- =========================
-- 8. updated_at TRIGGER
-- =========================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_employees_updated_at BEFORE UPDATE ON employees
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_leave_requests_updated_at BEFORE UPDATE ON leave_requests
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_schedule_drafts_updated_at BEFORE UPDATE ON schedule_drafts
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_draft_assignments_updated_at BEFORE UPDATE ON draft_assignments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =========================
-- 9. SEED DATA (starter catalog)
-- Employees and users should be generated through a separate seed script
-- so demo passwords can be hashed by the application.
-- =========================
INSERT INTO positions(code, name, description) VALUES
 ('OPERATOR', 'Vận hành máy', 'Vận hành thiết bị sản xuất'),
 ('MAINTENANCE', 'Kỹ thuật bảo trì', 'Bảo trì và sửa chữa thiết bị');

INSERT INTO shift_templates(code, name, shift_type, start_local_time, duration_minutes) VALUES
 ('DAY_12H', 'Ca ngày 12 giờ', 'DAY', '07:00', 720),
 ('NIGHT_12H', 'Ca đêm 12 giờ', 'NIGHT', '19:00', 720);

INSERT INTO qualifications(code, name, qualification_type, description) VALUES
 ('MACHINE_OPERATION', 'Vận hành máy', 'SKILL', 'Năng lực vận hành máy'),
 ('MAINTENANCE_BASIC', 'Bảo trì cơ bản', 'SKILL', 'Năng lực bảo trì cơ bản'),
 ('SAFETY_CERT', 'Chứng nhận an toàn', 'CERTIFICATE', 'Chứng nhận an toàn lao động');

-- Example: map required skills after positions are inserted.
INSERT INTO position_qualifications(position_id, qualification_id, is_required)
SELECT p.id, q.id, TRUE
FROM positions p JOIN qualifications q ON
    (p.code = 'OPERATOR' AND q.code = 'MACHINE_OPERATION')
 OR (p.code = 'MAINTENANCE' AND q.code = 'MAINTENANCE_BASIC');

-- Optional safety qualification for both example positions can be made mandatory
-- by uncommenting this insert and adjusting demo qualification records:
-- INSERT INTO position_qualifications(position_id, qualification_id, is_required)
-- SELECT p.id, q.id, TRUE FROM positions p CROSS JOIN qualifications q WHERE q.code='SAFETY_CERT';

-- =========================
-- 10. NOTES / LIMITATIONS
-- =========================
-- Application/service-level validations still required:
-- * requirement slots count must equal draft requirement.required_count
-- * split segment coverage (no gaps, no overlaps) within each slot
-- * cross-team source requirement remains covered
-- * 12-hour rest, weekly 4-shift cap, overtime daily/monthly/yearly limits
-- * employee qualification validity at assignment time
-- * leave overlap checks, including leave pending in rescheduling scenario
-- * prevent overlapping assignment across simultaneous draft scopes/context
-- * publication validation, consent validity, stale snapshot/revision checks
-- * all-week publication + leave approval in one transaction
-- * schedule versions/assignments treated as immutable after publication
-- * enforce current-version transition in transaction (set old current=false then new=true)


COMMIT;
