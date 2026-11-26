-- Extend slotsync.user_role enum with ADMIN, TEAM_LEAD, and HR roles
ALTER TYPE slotsync.user_role ADD VALUE IF NOT EXISTS 'ADMIN';
ALTER TYPE slotsync.user_role ADD VALUE IF NOT EXISTS 'TEAM_LEAD';
ALTER TYPE slotsync.user_role ADD VALUE IF NOT EXISTS 'HR';
