-- TrustWeave migration 010: login challenges for TOTP login, and TOTP replay protection
-- REVIEW COPY ONLY. Do not run until reviewed and approved.
--
-- Additive. It creates one new table and adds one nullable column to an existing table. It does not delete, move or
-- rewrite any existing row, and it changes no other table.
--
-- Requires migration 002 (public.users.id is a uuid) and migration 009 (public.two_factor_auth).
-- Safe to run more than once.
--
-- 1. public.login_challenges
--    One row per pending two-step login. When a user whose two-factor authentication is enabled enters the right
--    password, the backend stores a challenge here instead of creating a session. The session is created only after
--    the authenticator code has been checked. Only a SHA-256 hash of the random challenge token is stored, exactly
--    like auth_sessions and auth_tokens; the token itself is sent to the browser once and cannot be recovered from the
--    database. A challenge is usable only while used_at IS NULL and expires_at is in the future. failed_attempts counts
--    wrong codes, so the backend can discard a challenge after a few of them.
--
-- 2. public.two_factor_auth.last_totp_step
--    The time step (unix time / 30 seconds) of the last authenticator code that was accepted for this user. The
--    backend accepts only a later step, so a code that was already used cannot be used again. NULL until the first
--    successful two-step login.
--
-- 3. Access
--    Both tables hold security-sensitive data (two_factor_auth holds the encrypted TOTP secret). Row level security is
--    enabled on both and every privilege is revoked from Supabase's public API roles. The backend reads and writes
--    them through its own database connection, like every other table.
--
-- The SQLAlchemy models (app/models/login_challenge.py and app/models/two_factor_auth.py) must be kept in sync with
-- this file.

BEGIN;

-- 1. Short-lived, single-use login challenges.
CREATE TABLE IF NOT EXISTS public.login_challenges (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          uuid        NOT NULL
                     REFERENCES public.users (id) ON DELETE CASCADE,
    -- SHA-256 (lowercase hex) of the random challenge token. Never the token itself.
    token_hash       text        NOT NULL UNIQUE
                     CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at       timestamptz NOT NULL DEFAULT now(),
    expires_at       timestamptz NOT NULL,
    -- NULL until the challenge is completed or discarded; set once, then it can never be used again.
    used_at          timestamptz,
    -- Wrong authenticator codes entered against this challenge.
    failed_attempts  integer     NOT NULL DEFAULT 0
                     CHECK (failed_attempts >= 0),
    CONSTRAINT login_challenges_expiry_after_creation
        CHECK (expires_at > created_at),
    CONSTRAINT login_challenges_used_after_creation
        CHECK (used_at IS NULL OR used_at >= created_at)
);

-- token_hash is already indexed by its UNIQUE constraint (that is how a challenge is looked up).
-- This index serves "the challenges of this user", for example to discard older unused ones when a new one is issued.
CREATE INDEX IF NOT EXISTS login_challenges_user_created_idx
    ON public.login_challenges (user_id, created_at DESC);

-- 2. Replay protection for authenticator codes.
ALTER TABLE public.two_factor_auth
    ADD COLUMN IF NOT EXISTS last_totp_step bigint
    CHECK (last_totp_step IS NULL OR last_totp_step >= 0);

-- 3. The backend uses its own database connection. Supabase's public API roles must not be able to read or write
-- these tables.
ALTER TABLE public.login_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.two_factor_auth ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.login_challenges,
    public.two_factor_auth
FROM anon, authenticated;

COMMIT;

-- Post-migration checks (run separately after an approved migration):
-- SELECT tablename, rowsecurity FROM pg_tables
--   WHERE schemaname = 'public' AND tablename IN ('login_challenges', 'two_factor_auth');   -- rowsecurity true for both
-- SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
--   WHERE table_schema = 'public' AND table_name IN ('login_challenges', 'two_factor_auth')
--     AND grantee IN ('anon', 'authenticated');   -- 0 rows
-- SELECT column_name, data_type, is_nullable FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'two_factor_auth' AND column_name = 'last_totp_step';   -- bigint, YES
-- SELECT COUNT(*) FROM public.login_challenges;   -- 0
-- SELECT COUNT(*) FROM public.two_factor_auth WHERE last_totp_step IS NOT NULL;   -- 0
