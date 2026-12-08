-- TrustWeave migration 006: database foundation for email verification and password reset
-- REVIEW COPY ONLY. Do not run until reviewed and approved.
--
-- Additive. It adds one column to public.users and creates one new table. It does not delete, move or rewrite any
-- existing row except to give the new column its value (see 1), and it changes no other table.
--
-- Requires migration 002 (public.users.id is a uuid). Safe to run more than once.
--
-- 1. public.users.is_email_verified
--    Every user that exists when this migration runs is marked verified, because those accounts were created before
--    email verification existed and must keep working. Users registered afterwards default to NOT verified.
--    This is done by adding the column with DEFAULT true (which fills the existing rows), then changing the default
--    to false. Both steps run in one transaction, and ALTER TABLE holds an exclusive lock on public.users until the
--    COMMIT, so no new user can be created in between with the wrong value.
--
-- 2. public.auth_tokens
--    One row per single-use token that is emailed to a user, for either of two purposes:
--      'email_verification'  confirms that the user controls the email address
--      'password_reset'      lets the user choose a new password
--    Only a SHA-256 hash of the random token is stored, exactly like auth_sessions. The token itself is shown to the
--    user once (in the email link) and cannot be recovered from the database. A token is usable only while
--    used_at IS NULL and expires_at is in the future; the application sets used_at when it is spent.

BEGIN;

-- 1. Existing users stay verified; new users start unverified.
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS is_email_verified boolean NOT NULL DEFAULT true;

ALTER TABLE public.users
    ALTER COLUMN is_email_verified SET DEFAULT false;

-- 2. Hashed, single-use, expiring tokens.
CREATE TABLE IF NOT EXISTS public.auth_tokens (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    purpose     text        NOT NULL
                CHECK (purpose IN ('email_verification', 'password_reset')),
    -- SHA-256 (lowercase hex) of the random token. Never the token itself.
    token_hash  text        NOT NULL UNIQUE
                CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    -- NULL until the token is used; set once, then the token can never be used again.
    used_at     timestamptz,
    CONSTRAINT auth_tokens_expiry_after_creation
        CHECK (expires_at > created_at),
    CONSTRAINT auth_tokens_used_after_creation
        CHECK (used_at IS NULL OR used_at >= created_at)
);

-- token_hash is already indexed by its UNIQUE constraint (that is how a token is looked up).
-- This index serves "the newest token of this kind for this user", for example to replace or limit resend requests.
CREATE INDEX IF NOT EXISTS auth_tokens_user_purpose_idx
    ON public.auth_tokens (user_id, purpose, created_at DESC);

-- The backend reads and writes this table through its own database connection. Supabase's public API roles must not
-- be able to read or write it.
ALTER TABLE public.auth_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_tokens FROM anon, authenticated;

COMMIT;

-- Post-migration checks (run separately after an approved migration):
-- SELECT COUNT(*) AS users, COUNT(*) FILTER (WHERE is_email_verified) AS verified FROM public.users;
--   -- both numbers must be equal right after the migration
-- SELECT column_default FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'is_email_verified';   -- false
-- SELECT COUNT(*) FROM public.auth_tokens;   -- 0
-- SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'auth_tokens';
