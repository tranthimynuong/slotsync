ALTER TABLE slotsync.monthly_plan_days
    ADD COLUMN is_manual BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE slotsync.monthly_staffing_requirements
    ADD COLUMN is_manual BOOLEAN NOT NULL DEFAULT FALSE;
