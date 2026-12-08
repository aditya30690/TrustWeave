-- 013_security_center.sql
-- Security Center: session details, sign-in/security audit log, two-factor recovery codes.
--
-- Safe to run on the existing database:
--   * additive only (new nullable columns, new tables); no existing row is changed or deleted
--   * idempotent (IF NOT EXISTS everywhere), so running it twice does nothing the second time
--   * the application keeps working before this migration is applied: the new features report themselves as
--     unavailable until then
-- Roll back with 013_security_center_rollback.sql.

BEGIN;

-- 1. Session details shown in "Active sessions". No IP addresses are stored.
ALTER TABLE public.auth_sessions
    ADD COLUMN IF NOT EXISTS user_agent text NULL,
    ADD COLUMN IF NOT EXISTS last_used_at timestamptz NULL;

-- 2. Security activity log (sign-ins, password and 2FA changes, session revocations, ...).
--    Never contains passwords, tokens, secrets or recovery codes. Old entries are removed after 180 days by the app.
CREATE TABLE IF NOT EXISTS public.security_events (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    event_type  text        NOT NULL CHECK (char_length(event_type) <= 64),
    user_agent  text        NULL CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
    details     jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_events_user_created_idx
    ON public.security_events (user_id, created_at DESC);

ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_events FROM anon, authenticated;

-- 3. Two-factor recovery codes. Only SHA-256 hashes are stored; each code works once.
CREATE TABLE IF NOT EXISTS public.totp_recovery_codes (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    code_hash   text        NOT NULL CHECK (char_length(code_hash) = 64),
    used_at     timestamptz NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT totp_recovery_codes_user_hash_key UNIQUE (user_id, code_hash)
);

CREATE INDEX IF NOT EXISTS totp_recovery_codes_user_idx
    ON public.totp_recovery_codes (user_id);

ALTER TABLE public.totp_recovery_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.totp_recovery_codes FROM anon, authenticated;

COMMIT;
