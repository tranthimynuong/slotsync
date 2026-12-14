ALTER TABLE slotsync.attendance_entries
    ADD COLUMN confirmed_by_lead_role TEXT,
    ADD CONSTRAINT attendance_entries_lead_role_value
        CHECK (confirmed_by_lead_role IN ('TEAM_LEAD', 'SHIFT_LEAD'));

-- Recover historical roles from the recorded confirmation, including locked periods.
-- The table's transactional DDL lock excludes concurrent writes during this backfill.
ALTER TABLE slotsync.attendance_entries DISABLE TRIGGER attendance_entries_locked_guard;
WITH recorded_roles AS (
    SELECT DISTINCT ON (e.id) e.id, a.after_state ->> 'role' AS role
    FROM slotsync.attendance_entries AS e
    JOIN slotsync.audit_logs AS a ON a.entity_id = e.id
        AND a.actor_user_id = e.confirmed_by_lead_id
    WHERE a.entity_type = 'attendance_entry'
        AND a.action = 'ATTENDANCE_ENTRY_CONFIRMED'
        AND a.after_state ->> 'role' IN ('TEAM_LEAD', 'SHIFT_LEAD')
    ORDER BY e.id, a.created_at DESC, a.id DESC
)
UPDATE slotsync.attendance_entries AS e
SET confirmed_by_lead_role = recorded_roles.role
FROM recorded_roles
WHERE e.id = recorded_roles.id;
ALTER TABLE slotsync.attendance_entries ENABLE TRIGGER attendance_entries_locked_guard;
