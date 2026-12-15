-- Verifiable consent log for sensitive personal data (Law 91/2025/QH15 Art. 9-10 & Decree 356/2025/ND-CP Art. 6).

CREATE TABLE IF NOT EXISTS slotsync.data_privacy_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES slotsync.users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    is_sensitive_data BOOLEAN NOT NULL DEFAULT TRUE,
    policy_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('GRANTED', 'WITHDRAWN')),
    consent_text_snapshot TEXT NOT NULL,
    ip_address TEXT NULL,
    user_agent TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_data_privacy_consents_user_purpose_created
    ON slotsync.data_privacy_consents (user_id, purpose, created_at DESC);

ALTER TABLE slotsync.data_privacy_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_privacy_consents_self ON slotsync.data_privacy_consents;
CREATE POLICY p_privacy_consents_self ON slotsync.data_privacy_consents FOR SELECT
    USING (
        user_id = slotsync.current_app_user_id()
        OR slotsync.current_app_role() IN ('HR', 'ADMIN')
    );

DROP POLICY IF EXISTS p_privacy_consents_self_insert ON slotsync.data_privacy_consents;
CREATE POLICY p_privacy_consents_self_insert ON slotsync.data_privacy_consents FOR INSERT
    WITH CHECK (user_id = slotsync.current_app_user_id());

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slotsync_api') THEN
        GRANT SELECT, INSERT ON slotsync.data_privacy_consents TO slotsync_api;

        DROP POLICY IF EXISTS api_read ON slotsync.data_privacy_consents;
        DROP POLICY IF EXISTS api_insert ON slotsync.data_privacy_consents;
        CREATE POLICY api_read ON slotsync.data_privacy_consents FOR SELECT TO slotsync_api
            USING (
                user_id = slotsync.current_app_user_id()
                OR slotsync.current_app_role() IN ('HR', 'ADMIN')
            );
        CREATE POLICY api_insert ON slotsync.data_privacy_consents FOR INSERT TO slotsync_api
            WITH CHECK (user_id = slotsync.current_app_user_id());
    END IF;
END $$;
