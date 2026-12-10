-- ==============================================================================
-- OPENsketch Schema Hardening (Idempotent Migration 004)
-- 1. Amplia clients.document_tax_id para comportar ciphertexts AES-256-GCM (enc:v1:...)
-- 2. Garante unicidade de perfil PERSONAL quando organization_id IS NULL
-- ==============================================================================

ALTER TABLE IF EXISTS clients
    ALTER COLUMN document_tax_id TYPE TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_profiles_personal
    ON user_profiles(user_id)
    WHERE context_scope = 'PERSONAL' AND organization_id IS NULL;
