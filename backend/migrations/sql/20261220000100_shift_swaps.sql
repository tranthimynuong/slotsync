-- Shift Swap (Direct 1-1 & Open Shift Giveaway) with PostgreSQL RLS & Mutation Guards
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='slotsync' AND t.typname='swap_mode') THEN
        CREATE TYPE slotsync.swap_mode AS ENUM ('DIRECT', 'OPEN');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='slotsync' AND t.typname='swap_status') THEN
        CREATE TYPE slotsync.swap_status AS ENUM ('OPEN', 'PENDING_PEER', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED');
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS slotsync.shift_swap_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES slotsync.schedule_versions(id) ON DELETE CASCADE,
    week_start DATE NOT NULL,
    requester_employee_id UUID NOT NULL REFERENCES slotsync.employees(id) ON DELETE CASCADE,
    requester_assignment_id UUID NOT NULL REFERENCES slotsync.assignments(id) ON DELETE CASCADE,
    shift_id UUID NOT NULL REFERENCES slotsync.shift_instances(id) ON DELETE CASCADE,
    position_id UUID NOT NULL REFERENCES slotsync.positions(id) ON DELETE RESTRICT,
    segment_no SMALLINT NULL CHECK (segment_no IS NULL OR segment_no IN (1, 2)),
    mode slotsync.swap_mode NOT NULL,
    target_employee_id UUID NULL REFERENCES slotsync.employees(id) ON DELETE SET NULL,
    target_assignment_id UUID NULL REFERENCES slotsync.assignments(id) ON DELETE SET NULL,
    target_overtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (target_overtime_minutes >= 0),
    requester_overtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (requester_overtime_minutes >= 0),
    reason TEXT NULL,
    status slotsync.swap_status NOT NULL DEFAULT 'OPEN',
    peer_responded_at TIMESTAMPTZ NULL,
    reviewer_id UUID NULL REFERENCES slotsync.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ NULL,
    review_note TEXT NULL,
    resulting_version_id UUID NULL REFERENCES slotsync.schedule_versions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (target_employee_id IS NULL OR target_employee_id <> requester_employee_id)
);

CREATE INDEX IF NOT EXISTS ix_shift_swap_requests_week_status
    ON slotsync.shift_swap_requests (week_start, status, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_shift_swap_requests_requester
    ON slotsync.shift_swap_requests (requester_employee_id, status);

CREATE INDEX IF NOT EXISTS ix_shift_swap_requests_target
    ON slotsync.shift_swap_requests (target_employee_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_swap_active_assignment
    ON slotsync.shift_swap_requests (requester_assignment_id)
    WHERE status IN ('OPEN', 'PENDING_PEER', 'PENDING_APPROVAL');

ALTER TABLE slotsync.shift_swap_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE slotsync.shift_swap_requests FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON slotsync.shift_swap_requests TO slotsync_api, slotsync_worker;

DROP POLICY IF EXISTS worker_all ON slotsync.shift_swap_requests;
CREATE POLICY worker_all ON slotsync.shift_swap_requests
    FOR ALL TO slotsync_worker
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS shift_swap_select ON slotsync.shift_swap_requests;
CREATE POLICY shift_swap_select ON slotsync.shift_swap_requests
    FOR SELECT TO slotsync_api
    USING (
        slotsync.current_app_role() IN ('MANAGER', 'HR')
        OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND slotsync.can_read_version(version_id))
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

DROP POLICY IF EXISTS shift_swap_insert ON slotsync.shift_swap_requests;
CREATE POLICY shift_swap_insert ON slotsync.shift_swap_requests
    FOR INSERT TO slotsync_api
    WITH CHECK (
        slotsync.current_app_role() = 'EMPLOYEE'
        AND requester_employee_id = slotsync.current_app_employee_id()
        AND status IN ('OPEN', 'PENDING_PEER')
        AND reviewer_id IS NULL
        AND reviewed_at IS NULL
        AND resulting_version_id IS NULL
        AND peer_responded_at IS NULL
    );

DROP POLICY IF EXISTS shift_swap_update ON slotsync.shift_swap_requests;
CREATE POLICY shift_swap_update ON slotsync.shift_swap_requests
    FOR UPDATE TO slotsync_api
    USING (
        slotsync.current_app_role() = 'MANAGER'
        OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND slotsync.can_write_week(week_start))
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
            requester_employee_id = slotsync.current_app_employee_id()
            OR target_employee_id = slotsync.current_app_employee_id()
            OR status = 'OPEN'
        ))
    )
    WITH CHECK (
        slotsync.current_app_role() = 'MANAGER'
        OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND slotsync.can_write_week(week_start))
        OR (slotsync.current_app_role() = 'EMPLOYEE' AND (
            requester_employee_id = slotsync.current_app_employee_id()
            OR target_employee_id = slotsync.current_app_employee_id()
        ))
    );

-- Enforce immutable source fields, source assignment ownership, and role-safe state transitions at DB boundary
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
           OR NEW.resulting_version_id IS DISTINCT FROM OLD.resulting_version_id THEN
            RAISE EXCEPTION 'Employees cannot approve shift swaps or set review fields' USING ERRCODE = '42501';
        END IF;

        IF OLD.requester_employee_id = v_emp THEN
            IF NOT (OLD.status IN ('OPEN', 'PENDING_PEER', 'PENDING_APPROVAL')
                    AND NEW.status = 'CANCELLED'
                    AND NEW.target_employee_id IS NOT DISTINCT FROM OLD.target_employee_id) THEN
                RAISE EXCEPTION 'Requester may only cancel an active shift swap' USING ERRCODE = '42501';
            END IF;
        ELSIF OLD.status = 'PENDING_PEER' AND OLD.target_employee_id = v_emp THEN
            IF NOT (NEW.status IN ('PENDING_APPROVAL', 'REJECTED')
                    AND NEW.target_employee_id = OLD.target_employee_id) THEN
                RAISE EXCEPTION 'Invalid peer response transition' USING ERRCODE = '42501';
            END IF;
        ELSIF OLD.status = 'OPEN' AND OLD.requester_employee_id <> v_emp THEN
            IF NOT (NEW.status = 'PENDING_APPROVAL' AND NEW.target_employee_id = v_emp) THEN
                RAISE EXCEPTION 'Invalid open shift claim transition' USING ERRCODE = '42501';
            END IF;
        ELSE
            RAISE EXCEPTION 'Unauthorized employee shift swap mutation' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS shift_swap_mutation_guard ON slotsync.shift_swap_requests;
CREATE TRIGGER shift_swap_mutation_guard
    BEFORE INSERT OR UPDATE ON slotsync.shift_swap_requests
    FOR EACH ROW EXECUTE FUNCTION slotsync.guard_shift_swap_mutation();

-- Authorize scoped SHIFT_LEAD swap publication (only when can_write_week holds; preserves cross-module prohibition)
DROP POLICY IF EXISTS api_insert ON slotsync.publication_batches;
CREATE POLICY api_insert ON slotsync.publication_batches
    FOR INSERT TO slotsync_api
    WITH CHECK (
        slotsync.current_app_role() = 'MANAGER'
        OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND published_by = slotsync.current_app_user_id())
    );

CREATE OR REPLACE FUNCTION slotsync.guard_version_runtime_fields() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
BEGIN
    IF current_user = 'slotsync_api' AND slotsync.current_app_role() IN ('HR', 'EMPLOYEE') THEN
        IF (to_jsonb(NEW) - ARRAY['readiness', 'updated_at']) IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['readiness', 'updated_at']) THEN
            RAISE EXCEPTION 'Only readiness invalidation is allowed' USING ERRCODE = '42501';
        END IF;
    END IF;
    IF current_user = 'slotsync_api' AND NEW.status = 'PUBLISHED' THEN
        IF NOT (
            slotsync.current_app_role() = 'MANAGER'
            OR (slotsync.current_app_role() = 'SHIFT_LEAD' AND slotsync.can_write_week(NEW.week_start))
        ) THEN
            RAISE EXCEPTION 'Only MANAGER or scoped SHIFT_LEAD can publish' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END $$;
