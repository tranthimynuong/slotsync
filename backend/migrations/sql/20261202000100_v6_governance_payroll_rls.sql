-- =============================================================================
-- SlotSync v6.0 Migration:
--   1. SHIFT_LEAD role & Module ownership
--   2. Annual / Monthly plan publish lifecycle (DRAFT -> REVIEW -> ACTIVE -> SUPERSEDED/ARCHIVED)
--   3. Unified weekly cutoff late-exception marker on leave_requests
--   4. Employment terms, Compensation terms, Attendance & Timesheets, Payroll & Payslips
--   5. Role-based PostgreSQL Row Level Security (RLS) policies
-- =============================================================================

-- 1. Extend enums
ALTER TYPE slotsync.user_role ADD VALUE IF NOT EXISTS 'SHIFT_LEAD';
ALTER TYPE slotsync.audit_scope ADD VALUE IF NOT EXISTS 'ATTENDANCE';
ALTER TYPE slotsync.audit_scope ADD VALUE IF NOT EXISTS 'PAYROLL';

-- 2. Module ownership for SHIFT_LEAD
ALTER TABLE slotsync.modules
    ADD COLUMN IF NOT EXISTS shift_lead_user_id UUID REFERENCES slotsync.users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ix_modules_shift_lead ON slotsync.modules(shift_lead_user_id);

-- 3. Annual & Monthly plan publishing lifecycle metadata
ALTER TABLE slotsync.annual_operating_plans
    DROP CONSTRAINT IF EXISTS annual_operating_plans_status_check;
ALTER TABLE slotsync.annual_operating_plans
    ADD CONSTRAINT annual_operating_plans_status_check
    CHECK (status IN ('DRAFT', 'REVIEW', 'ACTIVE', 'SUPERSEDED', 'ARCHIVED'));

ALTER TABLE slotsync.annual_operating_plans
    ADD COLUMN IF NOT EXISTS effective_from DATE,
    ADD COLUMN IF NOT EXISTS effective_to DATE,
    ADD COLUMN IF NOT EXISTS published_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS review_note TEXT;

ALTER TABLE slotsync.monthly_workforce_plans
    DROP CONSTRAINT IF EXISTS monthly_workforce_plans_status_check;
ALTER TABLE slotsync.monthly_workforce_plans
    ADD CONSTRAINT monthly_workforce_plans_status_check
    CHECK (status IN ('DRAFT', 'REVIEW', 'ACTIVE', 'SUPERSEDED', 'ARCHIVED'));

ALTER TABLE slotsync.monthly_workforce_plans
    ADD COLUMN IF NOT EXISTS effective_from DATE,
    ADD COLUMN IF NOT EXISTS effective_to DATE,
    ADD COLUMN IF NOT EXISTS published_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS review_note TEXT;

-- 4. Late exception flag for leave requests submitted after Thursday 23:59 VN cutoff
ALTER TABLE slotsync.leave_requests
    ADD COLUMN IF NOT EXISTS is_late_exception BOOLEAN NOT NULL DEFAULT FALSE;

-- =============================================================================
-- 5. HR Employment Terms, Compensation Terms, Attendance & Payroll Schema
-- =============================================================================

CREATE TABLE IF NOT EXISTS slotsync.employment_terms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    contract_type TEXT NOT NULL DEFAULT 'INDEFINITE'
        CHECK (contract_type IN ('PROBATION', 'FIXED_TERM', 'INDEFINITE', 'PART_TIME')),
    effective_from DATE NOT NULL,
    effective_to DATE,
    standard_daily_minutes INTEGER NOT NULL DEFAULT 480 CHECK (standard_daily_minutes BETWEEN 240 AND 720),
    shift_break_minutes INTEGER NOT NULL DEFAULT 60 CHECK (shift_break_minutes BETWEEN 0 AND 180),
    max_regular_shift_minutes INTEGER NOT NULL DEFAULT 660 CHECK (max_regular_shift_minutes BETWEEN 240 AND 720),
    weekly_rest_weekday SMALLINT NOT NULL DEFAULT 7 CHECK (weekly_rest_weekday BETWEEN 1 AND 7),
    is_paid_break BOOLEAN NOT NULL DEFAULT FALSE,
    dependents_count SMALLINT NOT NULL DEFAULT 0 CHECK (dependents_count >= 0),
    tax_residency TEXT NOT NULL DEFAULT 'RESIDENT' CHECK (tax_residency IN ('RESIDENT', 'NON_RESIDENT')),
    social_insurance_eligible BOOLEAN NOT NULL DEFAULT TRUE,
    health_insurance_eligible BOOLEAN NOT NULL DEFAULT TRUE,
    unemployment_insurance_eligible BOOLEAN NOT NULL DEFAULT TRUE,
    note TEXT,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_employment_terms_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT ex_employment_terms_no_overlap EXCLUDE USING gist (
        employee_id WITH =,
        daterange(effective_from, COALESCE(effective_to + 1, 'infinity'::DATE), '[)') WITH &&
    )
);

CREATE TABLE IF NOT EXISTS slotsync.compensation_terms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    effective_from DATE NOT NULL,
    effective_to DATE,
    base_monthly_salary NUMERIC(14, 2) NOT NULL CHECK (base_monthly_salary >= 0),
    insurance_salary_base NUMERIC(14, 2) NOT NULL CHECK (insurance_salary_base >= 0),
    shift_allowance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (shift_allowance >= 0),
    meal_allowance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (meal_allowance >= 0),
    transport_allowance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (transport_allowance >= 0),
    other_taxable_allowance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (other_taxable_allowance >= 0),
    other_nontaxable_allowance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (other_nontaxable_allowance >= 0),
    currency TEXT NOT NULL DEFAULT 'VND',
    bank_account_masked TEXT,
    tax_code_masked TEXT,
    note TEXT,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_compensation_terms_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT ex_compensation_terms_no_overlap EXCLUDE USING gist (
        employee_id WITH =,
        daterange(effective_from, COALESCE(effective_to + 1, 'infinity'::DATE), '[)') WITH &&
    )
);

CREATE TABLE IF NOT EXISTS slotsync.attendance_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    event_type TEXT NOT NULL CHECK (event_type IN ('CHECK_IN', 'CHECK_OUT')),
    occurred_at TIMESTAMPTZ NOT NULL,
    source TEXT NOT NULL DEFAULT 'HR_MANUAL' CHECK (source IN ('HR_MANUAL', 'IMPORT_CSV', 'DEVICE', 'ADJUSTMENT')),
    external_event_id TEXT,
    device_code TEXT,
    note TEXT,
    raw_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_events_external
    ON slotsync.attendance_events(source, external_event_id)
    WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_attendance_events_emp_time
    ON slotsync.attendance_events(employee_id, occurred_at);

CREATE TABLE IF NOT EXISTS slotsync.timesheet_periods (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_month DATE NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'REVIEW', 'LOCKED')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    locked_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    locked_at TIMESTAMPTZ,
    note TEXT,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_timesheet_period_month CHECK (EXTRACT(DAY FROM period_month) = 1)
);

CREATE TABLE IF NOT EXISTS slotsync.attendance_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_id UUID NOT NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE RESTRICT,
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    work_date DATE NOT NULL,
    shift_id UUID REFERENCES slotsync.shift_instances(id) ON DELETE SET NULL,
    assignment_id UUID REFERENCES slotsync.assignments(id) ON DELETE SET NULL,
    check_in_event_id UUID REFERENCES slotsync.attendance_events(id) ON DELETE SET NULL,
    check_out_event_id UUID REFERENCES slotsync.attendance_events(id) ON DELETE SET NULL,
    check_in_at TIMESTAMPTZ,
    check_out_at TIMESTAMPTZ,
    scheduled_minutes INTEGER NOT NULL DEFAULT 0 CHECK (scheduled_minutes >= 0),
    break_minutes INTEGER NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
    actual_worked_minutes INTEGER NOT NULL DEFAULT 0 CHECK (actual_worked_minutes >= 0),
    regular_minutes INTEGER NOT NULL DEFAULT 0 CHECK (regular_minutes >= 0),
    night_minutes INTEGER NOT NULL DEFAULT 0 CHECK (night_minutes >= 0),
    ot_weekday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_weekday_minutes >= 0),
    ot_weekend_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_weekend_minutes >= 0),
    ot_holiday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_holiday_minutes >= 0),
    ot_night_weekday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_weekday_minutes >= 0),
    ot_night_weekend_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_weekend_minutes >= 0),
    ot_night_holiday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_holiday_minutes >= 0),
    paid_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (paid_leave_minutes >= 0),
    unpaid_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (unpaid_leave_minutes >= 0),
    late_minutes INTEGER NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
    early_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (early_leave_minutes >= 0),
    anomaly_code TEXT,
    anomaly_resolved BOOLEAN NOT NULL DEFAULT FALSE,
    confirmed_by_lead_id UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    confirmed_by_lead_at TIMESTAMPTZ,
    confirmed_by_manager_id UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    confirmed_by_manager_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_attendance_entry_period_emp_day_shift UNIQUE (period_id, employee_id, work_date, shift_id)
);
CREATE INDEX IF NOT EXISTS ix_attendance_entries_period_emp
    ON slotsync.attendance_entries(period_id, employee_id, work_date);

CREATE TABLE IF NOT EXISTS slotsync.attendance_adjustments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entry_id UUID REFERENCES slotsync.attendance_entries(id) ON DELETE SET NULL,
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    work_date DATE NOT NULL,
    requested_check_in TIMESTAMPTZ,
    requested_check_out TIMESTAMPTZ,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
    requested_by UUID NOT NULL REFERENCES slotsync.users(id) ON DELETE RESTRICT,
    reviewed_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_adjustment_reason CHECK (length(trim(reason)) > 0)
);
CREATE INDEX IF NOT EXISTS ix_attendance_adjustments_emp_status
    ON slotsync.attendance_adjustments(employee_id, status);

CREATE TABLE IF NOT EXISTS slotsync.timesheet_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_id UUID NOT NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE RESTRICT,
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    standard_minutes INTEGER NOT NULL DEFAULT 0 CHECK (standard_minutes >= 0),
    actual_worked_minutes INTEGER NOT NULL DEFAULT 0 CHECK (actual_worked_minutes >= 0),
    regular_minutes INTEGER NOT NULL DEFAULT 0 CHECK (regular_minutes >= 0),
    paid_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (paid_leave_minutes >= 0),
    unpaid_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (unpaid_leave_minutes >= 0),
    night_minutes INTEGER NOT NULL DEFAULT 0 CHECK (night_minutes >= 0),
    ot_weekday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_weekday_minutes >= 0),
    ot_weekend_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_weekend_minutes >= 0),
    ot_holiday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_holiday_minutes >= 0),
    ot_night_weekday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_weekday_minutes >= 0),
    ot_night_weekend_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_weekend_minutes >= 0),
    ot_night_holiday_minutes INTEGER NOT NULL DEFAULT 0 CHECK (ot_night_holiday_minutes >= 0),
    late_minutes INTEGER NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
    early_leave_minutes INTEGER NOT NULL DEFAULT 0 CHECK (early_leave_minutes >= 0),
    unresolved_anomalies INTEGER NOT NULL DEFAULT 0 CHECK (unresolved_anomalies >= 0),
    snapshot_meta JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_timesheet_line_period_emp UNIQUE (period_id, employee_id)
);

CREATE TABLE IF NOT EXISTS slotsync.payroll_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    effective_from DATE NOT NULL,
    effective_to DATE,
    ot_weekday_rate NUMERIC(5, 3) NOT NULL DEFAULT 1.500,
    ot_weekend_rate NUMERIC(5, 3) NOT NULL DEFAULT 2.000,
    ot_holiday_rate NUMERIC(5, 3) NOT NULL DEFAULT 3.000,
    night_premium_rate NUMERIC(5, 3) NOT NULL DEFAULT 0.300,
    night_ot_extra_rate NUMERIC(5, 3) NOT NULL DEFAULT 0.200,
    bhxh_employee_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0800,
    bhyt_employee_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0150,
    bhtn_employee_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0100,
    bhxh_employer_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.1750,
    bhyt_employer_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0300,
    bhtn_employer_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0100,
    insurance_salary_cap NUMERIC(14, 2) NOT NULL DEFAULT 46800000.00,
    personal_tax_deduction NUMERIC(14, 2) NOT NULL DEFAULT 15500000.00,
    dependent_tax_deduction NUMERIC(14, 2) NOT NULL DEFAULT 6200000.00,
    rounding_unit NUMERIC(10, 2) NOT NULL DEFAULT 1.00,
    tax_brackets JSONB NOT NULL DEFAULT '[
        {"up_to": 10000000, "rate": 0.05},
        {"up_to": 30000000, "rate": 0.10},
        {"up_to": 60000000, "rate": 0.20},
        {"up_to": 100000000, "rate": 0.30},
        {"up_to": null, "rate": 0.35}
    ]'::JSONB,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_payroll_policy_dates CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE TABLE IF NOT EXISTS slotsync.payroll_periods (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_month DATE NOT NULL UNIQUE,
    timesheet_period_id UUID NOT NULL REFERENCES slotsync.timesheet_periods(id) ON DELETE RESTRICT,
    policy_id UUID NOT NULL REFERENCES slotsync.payroll_policies(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'REVIEW', 'FINALIZED', 'PAID')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    finalized_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    finalized_at TIMESTAMPTZ,
    paid_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    paid_at TIMESTAMPTZ,
    payment_reference TEXT,
    note TEXT,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_payroll_period_month CHECK (EXTRACT(DAY FROM period_month) = 1)
);

CREATE TABLE IF NOT EXISTS slotsync.payroll_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_period_id UUID NOT NULL REFERENCES slotsync.payroll_periods(id) ON DELETE RESTRICT,
    run_no INTEGER NOT NULL CHECK (run_no > 0),
    run_kind TEXT NOT NULL DEFAULT 'REGULAR' CHECK (run_kind IN ('REGULAR', 'ADJUSTMENT')),
    reference_run_id UUID REFERENCES slotsync.payroll_runs(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'REVIEW', 'FINALIZED', 'PAID', 'SUPERSEDED')),
    input_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,
    total_gross NUMERIC(16, 2) NOT NULL DEFAULT 0,
    total_net NUMERIC(16, 2) NOT NULL DEFAULT 0,
    total_employer_insurance NUMERIC(16, 2) NOT NULL DEFAULT 0,
    created_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    approved_by UUID REFERENCES slotsync.users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_payroll_run_period_no UNIQUE (payroll_period_id, run_no)
);

CREATE TABLE IF NOT EXISTS slotsync.payslips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_run_id UUID NOT NULL REFERENCES slotsync.payroll_runs(id) ON DELETE RESTRICT,
    payroll_period_id UUID NOT NULL REFERENCES slotsync.payroll_periods(id) ON DELETE RESTRICT,
    employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'REVIEW', 'FINALIZED', 'PAID', 'SUPERSEDED')),
    base_salary_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    ot_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    night_premium_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    allowance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    gross_income NUMERIC(14, 2) NOT NULL DEFAULT 0,
    employee_insurance_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
    employer_insurance_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
    taxable_income NUMERIC(14, 2) NOT NULL DEFAULT 0,
    pit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    other_deductions NUMERIC(14, 2) NOT NULL DEFAULT 0,
    net_pay NUMERIC(14, 2) NOT NULL DEFAULT 0,
    unrounded_net_pay NUMERIC(16, 4) NOT NULL DEFAULT 0,
    calculation_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_payslip_run_emp UNIQUE (payroll_run_id, employee_id)
);
CREATE INDEX IF NOT EXISTS ix_payslips_emp_period ON slotsync.payslips(employee_id, payroll_period_id);

CREATE TABLE IF NOT EXISTS slotsync.payslip_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payslip_id UUID NOT NULL REFERENCES slotsync.payslips(id) ON DELETE CASCADE,
    line_order SMALLINT NOT NULL DEFAULT 0,
    category TEXT NOT NULL CHECK (category IN ('EARNING', 'OT', 'NIGHT_PREMIUM', 'ALLOWANCE', 'INSURANCE_EMP', 'INSURANCE_EMPLOYER', 'TAX', 'DEDUCTION', 'ADJUSTMENT')),
    code TEXT NOT NULL,
    label TEXT NOT NULL,
    quantity NUMERIC(12, 4) NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT 'MONTH',
    rate NUMERIC(14, 4) NOT NULL DEFAULT 0,
    amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    unrounded_amount NUMERIC(16, 4) NOT NULL DEFAULT 0,
    is_taxable BOOLEAN NOT NULL DEFAULT TRUE,
    formula_note TEXT
);
CREATE INDEX IF NOT EXISTS ix_payslip_lines_payslip ON slotsync.payslip_lines(payslip_id, line_order);

-- Enable RLS on all new tables
ALTER TABLE slotsync.employment_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.compensation_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.attendance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.timesheet_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.attendance_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.attendance_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.timesheet_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.payroll_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.payroll_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.payslip_lines ENABLE ROW LEVEL SECURITY;

-- =============================================================================
-- 6. Role-based PostgreSQL Row Level Security (RLS) Policies (Defense-in-Depth)
--    FastAPI sets transaction-local settings via SET LOCAL:
--      app.current_user_id, app.current_role, app.current_employee_id
-- =============================================================================

CREATE OR REPLACE FUNCTION slotsync.current_app_role() RETURNS TEXT
LANGUAGE sql STABLE SECURITY INVOKER AS $$
    SELECT NULLIF(current_setting('app.current_role', true), '');
$$;

CREATE OR REPLACE FUNCTION slotsync.current_app_user_id() RETURNS UUID
LANGUAGE sql STABLE SECURITY INVOKER AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION slotsync.current_app_employee_id() RETURNS UUID
LANGUAGE sql STABLE SECURITY INVOKER AS $$
    SELECT NULLIF(current_setting('app.current_employee_id', true), '')::UUID;
$$;

-- Helper: Sensitive HR/Compensation/Payroll policies (HR full; EMPLOYEE own read-only; ADMIN/MANAGER/SHIFT_LEAD/TEAM_LEAD blocked)
DROP POLICY IF EXISTS p_employment_terms_hr_all ON slotsync.employment_terms;
CREATE POLICY p_employment_terms_hr_all ON slotsync.employment_terms
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_employment_terms_emp_read ON slotsync.employment_terms;
CREATE POLICY p_employment_terms_emp_read ON slotsync.employment_terms
    FOR SELECT USING (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id()
    );

DROP POLICY IF EXISTS p_compensation_terms_hr_all ON slotsync.compensation_terms;
CREATE POLICY p_compensation_terms_hr_all ON slotsync.compensation_terms
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payroll_policies_hr_all ON slotsync.payroll_policies;
CREATE POLICY p_payroll_policies_hr_all ON slotsync.payroll_policies
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payroll_periods_hr_all ON slotsync.payroll_periods;
CREATE POLICY p_payroll_periods_hr_all ON slotsync.payroll_periods
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payroll_runs_hr_all ON slotsync.payroll_runs;
CREATE POLICY p_payroll_runs_hr_all ON slotsync.payroll_runs
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payslips_hr_all ON slotsync.payslips;
CREATE POLICY p_payslips_hr_all ON slotsync.payslips
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payslips_emp_own_read ON slotsync.payslips;
CREATE POLICY p_payslips_emp_own_read ON slotsync.payslips
    FOR SELECT USING (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id()
        AND status IN ('FINALIZED', 'PAID')
    );

DROP POLICY IF EXISTS p_payslip_lines_hr_all ON slotsync.payslip_lines;
CREATE POLICY p_payslip_lines_hr_all ON slotsync.payslip_lines
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_payslip_lines_emp_own_read ON slotsync.payslip_lines;
CREATE POLICY p_payslip_lines_emp_own_read ON slotsync.payslip_lines
    FOR SELECT USING (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND EXISTS (
            SELECT 1 FROM slotsync.payslips p
            WHERE p.id = payslip_lines.payslip_id
              AND p.employee_id = slotsync.current_app_employee_id()
              AND p.status IN ('FINALIZED', 'PAID')
        )
    );

-- Attendance & Timesheet policies
DROP POLICY IF EXISTS p_attendance_events_hr_all ON slotsync.attendance_events;
CREATE POLICY p_attendance_events_hr_all ON slotsync.attendance_events
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_attendance_events_ops_read ON slotsync.attendance_events;
CREATE POLICY p_attendance_events_ops_read ON slotsync.attendance_events
    FOR SELECT USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

DROP POLICY IF EXISTS p_timesheet_periods_hr_all ON slotsync.timesheet_periods;
CREATE POLICY p_timesheet_periods_hr_all ON slotsync.timesheet_periods
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_timesheet_periods_read ON slotsync.timesheet_periods;
CREATE POLICY p_timesheet_periods_read ON slotsync.timesheet_periods
    FOR SELECT USING (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD', 'EMPLOYEE'));

DROP POLICY IF EXISTS p_attendance_entries_hr_all ON slotsync.attendance_entries;
CREATE POLICY p_attendance_entries_hr_all ON slotsync.attendance_entries
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_attendance_entries_ops_and_self ON slotsync.attendance_entries;
CREATE POLICY p_attendance_entries_ops_and_self ON slotsync.attendance_entries
    FOR SELECT USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

DROP POLICY IF EXISTS p_attendance_entries_ops_confirm ON slotsync.attendance_entries;
CREATE POLICY p_attendance_entries_ops_confirm ON slotsync.attendance_entries
    FOR UPDATE USING (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD'))
    WITH CHECK (slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD'));

DROP POLICY IF EXISTS p_attendance_adjustments_hr_mgr ON slotsync.attendance_adjustments;
CREATE POLICY p_attendance_adjustments_hr_mgr ON slotsync.attendance_adjustments
    FOR ALL USING (slotsync.current_app_role() IN ('HR', 'MANAGER'))
    WITH CHECK (slotsync.current_app_role() IN ('HR', 'MANAGER'));

DROP POLICY IF EXISTS p_attendance_adjustments_emp_self ON slotsync.attendance_adjustments;
CREATE POLICY p_attendance_adjustments_emp_self ON slotsync.attendance_adjustments
    FOR ALL USING (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id()
    )
    WITH CHECK (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND employee_id = slotsync.current_app_employee_id()
    );

DROP POLICY IF EXISTS p_timesheet_lines_hr_all ON slotsync.timesheet_lines;
CREATE POLICY p_timesheet_lines_hr_all ON slotsync.timesheet_lines
    FOR ALL USING (slotsync.current_app_role() = 'HR')
    WITH CHECK (slotsync.current_app_role() = 'HR');

DROP POLICY IF EXISTS p_timesheet_lines_ops_and_self ON slotsync.timesheet_lines;
CREATE POLICY p_timesheet_lines_ops_and_self ON slotsync.timesheet_lines
    FOR SELECT USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

-- Core operational table RLS policies for personal data isolation (leave, preferences, OT, notifications)
DROP POLICY IF EXISTS p_leave_requests_isolation ON slotsync.leave_requests;
CREATE POLICY p_leave_requests_isolation ON slotsync.leave_requests
    FOR ALL USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'TEAM_LEAD', 'HR')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    )
    WITH CHECK (
        slotsync.current_app_role() IN ('MANAGER', 'HR')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

DROP POLICY IF EXISTS p_preferences_isolation ON slotsync.preferences;
CREATE POLICY p_preferences_isolation ON slotsync.preferences
    FOR ALL USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    )
    WITH CHECK (
        slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id()
    );

DROP POLICY IF EXISTS p_overtime_requests_isolation ON slotsync.overtime_requests;
CREATE POLICY p_overtime_requests_isolation ON slotsync.overtime_requests
    FOR ALL USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'HR')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    )
    WITH CHECK (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

DROP POLICY IF EXISTS p_overtime_registrations_isolation ON slotsync.overtime_registrations;
CREATE POLICY p_overtime_registrations_isolation ON slotsync.overtime_registrations
    FOR ALL USING (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD', 'HR')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    )
    WITH CHECK (
        slotsync.current_app_role() IN ('MANAGER', 'SHIFT_LEAD')
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND employee_id = slotsync.current_app_employee_id())
    );

DROP POLICY IF EXISTS p_notifications_owner ON slotsync.notifications;
CREATE POLICY p_notifications_owner ON slotsync.notifications
    FOR ALL USING (user_id = slotsync.current_app_user_id() OR slotsync.current_app_role() = 'ADMIN')
    WITH CHECK (TRUE);

-- Default active Vietnam 2026 payroll policy seed (idempotent)
INSERT INTO slotsync.payroll_policies (
    code, name, effective_from,
    ot_weekday_rate, ot_weekend_rate, ot_holiday_rate,
    night_premium_rate, night_ot_extra_rate,
    bhxh_employee_rate, bhyt_employee_rate, bhtn_employee_rate,
    bhxh_employer_rate, bhyt_employer_rate, bhtn_employer_rate,
    insurance_salary_cap, personal_tax_deduction, dependent_tax_deduction,
    rounding_unit, is_active
) VALUES (
    'VN_2026_DEFAULT',
    'Chính sách lương Việt Nam 2026 (NĐ 145/2020 & Luật Thuế TNCN 2026)',
    DATE '2026-01-01',
    1.500, 2.000, 3.000,
    0.300, 0.200,
    0.0800, 0.0150, 0.0100,
    0.1750, 0.0300, 0.0100,
    46800000.00, 15500000.00, 6200000.00,
    1.00, TRUE
) ON CONFLICT (code) DO NOTHING;
