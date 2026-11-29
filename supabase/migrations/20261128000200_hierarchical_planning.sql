-- Additive planning layer. Historical schedules and OT confirmations remain intact.
CREATE TABLE slotsync.modules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_module_name CHECK (length(trim(name)) > 0)
);

CREATE TABLE slotsync.employee_modules (
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    module_id UUID NOT NULL REFERENCES slotsync.modules(id) ON DELETE RESTRICT,
    valid_from DATE NOT NULL,
    valid_to DATE,
    PRIMARY KEY (employee_id, module_id, valid_from),
    CONSTRAINT ck_employee_module_range CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

CREATE TABLE slotsync.annual_operating_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_year INTEGER NOT NULL,
    module_id UUID REFERENCES slotsync.modules(id) ON DELETE RESTRICT,
    team_id UUID REFERENCES slotsync.teams(id) ON DELETE RESTRICT,
    working_weekdays SMALLINT[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::SMALLINT[],
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','ARCHIVED')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_annual_year CHECK (plan_year BETWEEN 1900 AND 2100),
    CONSTRAINT ck_annual_weekdays CHECK (working_weekdays <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[])
);
CREATE UNIQUE INDEX uq_annual_plan_scope ON slotsync.annual_operating_plans
    (plan_year, COALESCE(module_id::TEXT, ''), COALESCE(team_id::TEXT, ''))
    WHERE status = 'ACTIVE';

CREATE TABLE slotsync.annual_plan_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES slotsync.annual_operating_plans(id) ON DELETE RESTRICT,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('HOLIDAY','FACTORY_OFF','WORKDAY','PATTERN')),
    is_working BOOLEAN,
    rotation_config_id UUID REFERENCES slotsync.rotation_configs(id) ON DELETE RESTRICT,
    shift_template_id UUID REFERENCES slotsync.shift_templates(id) ON DELETE RESTRICT,
    note TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_annual_rule_range CHECK (end_date >= start_date),
    CONSTRAINT ck_annual_rule_value CHECK (
        (kind = 'PATTERN' AND rotation_config_id IS NOT NULL)
        OR (kind <> 'PATTERN' AND is_working IS NOT NULL)
    )
);
CREATE INDEX ix_annual_rules_plan_dates ON slotsync.annual_plan_rules(plan_id, start_date, end_date);

CREATE TABLE slotsync.annual_staffing_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES slotsync.annual_operating_plans(id) ON DELETE RESTRICT,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    shift_template_id UUID NOT NULL REFERENCES slotsync.shift_templates(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES slotsync.positions(id) ON DELETE RESTRICT,
    required_count INTEGER NOT NULL CHECK (required_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_annual_staffing_range CHECK (end_date >= start_date),
    CONSTRAINT uq_annual_staffing_rule UNIQUE (plan_id, start_date, end_date, shift_template_id, position_id)
);

CREATE TABLE slotsync.monthly_workforce_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    annual_plan_id UUID NOT NULL REFERENCES slotsync.annual_operating_plans(id) ON DELETE RESTRICT,
    month_start DATE NOT NULL,
    source_annual_revision INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','REVIEW','ACTIVE','ARCHIVED')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_month_start CHECK (EXTRACT(DAY FROM month_start) = 1),
    CONSTRAINT uq_monthly_plan_source UNIQUE (annual_plan_id, month_start)
);

CREATE TABLE slotsync.monthly_plan_days (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES slotsync.monthly_workforce_plans(id) ON DELETE RESTRICT,
    work_date DATE NOT NULL,
    is_working BOOLEAN NOT NULL,
    source_rule_id UUID REFERENCES slotsync.annual_plan_rules(id) ON DELETE SET NULL,
    note TEXT,
    CONSTRAINT uq_monthly_plan_day UNIQUE (plan_id, work_date)
);

CREATE TABLE slotsync.monthly_staffing_requirements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES slotsync.monthly_workforce_plans(id) ON DELETE RESTRICT,
    work_date DATE NOT NULL,
    shift_template_id UUID NOT NULL REFERENCES slotsync.shift_templates(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES slotsync.positions(id) ON DELETE RESTRICT,
    required_count INTEGER NOT NULL CHECK (required_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_monthly_requirement UNIQUE (plan_id, work_date, shift_template_id, position_id)
);

CREATE TABLE slotsync.overtime_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    shift_id UUID NOT NULL REFERENCES slotsync.shift_instances(id) ON DELETE RESTRICT,
    position_id UUID NOT NULL REFERENCES slotsync.positions(id) ON DELETE RESTRICT,
    segment_no SMALLINT NOT NULL CHECK (segment_no IN (1,2)),
    week_start DATE NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXCEPTION')),
    review_note TEXT,
    reviewed_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_ot_registration_time CHECK (end_at > start_at),
    CONSTRAINT ck_ot_registration_week CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    CONSTRAINT uq_ot_registration_slot UNIQUE (employee_id, start_at, end_at)
);
CREATE INDEX ix_ot_registration_week_status ON slotsync.overtime_registrations(week_start, status);

ALTER TABLE slotsync.schedule_versions
    ADD COLUMN monthly_plan_id UUID REFERENCES slotsync.monthly_workforce_plans(id) ON DELETE RESTRICT;
ALTER TABLE slotsync.optimization_runs
    ADD COLUMN monthly_plan_id UUID REFERENCES slotsync.monthly_workforce_plans(id) ON DELETE RESTRICT;
ALTER TABLE slotsync.staffing_demands
    ADD COLUMN module_id UUID REFERENCES slotsync.modules(id) ON DELETE RESTRICT;
ALTER TABLE slotsync.shift_instances
    ADD COLUMN module_id UUID REFERENCES slotsync.modules(id) ON DELETE RESTRICT;
ALTER TABLE slotsync.shift_instances
    ADD COLUMN monthly_plan_id UUID REFERENCES slotsync.monthly_workforce_plans(id) ON DELETE RESTRICT;
ALTER TABLE slotsync.shift_instances DROP CONSTRAINT uq_shift_template_start;
CREATE UNIQUE INDEX uq_shift_template_start_module ON slotsync.shift_instances
    (template_id, start_at, module_id) NULLS NOT DISTINCT;
ALTER TABLE slotsync.assignments
    ADD COLUMN module_id UUID REFERENCES slotsync.modules(id) ON DELETE RESTRICT;

ALTER TYPE slotsync.schedule_status ADD VALUE IF NOT EXISTS 'OPTIMIZING';
ALTER TYPE slotsync.schedule_status ADD VALUE IF NOT EXISTS 'REVIEW';

ALTER TABLE slotsync.modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.employee_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.annual_operating_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.annual_plan_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.annual_staffing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.monthly_workforce_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.monthly_plan_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.monthly_staffing_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.overtime_registrations ENABLE ROW LEVEL SECURITY;
