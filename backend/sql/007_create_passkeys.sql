
-- TrustWeave migration 007: WebAuthn passkey foundation
-- REVIEW COPY ONLY. Do not execute until reviewed and approved.
-- Additive migration. Does not modify or delete existing records.

BEGIN;

-- 1. Registered passkey credentials.
CREATE TABLE IF NOT EXISTS public.passkey_credentials (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL
        REFERENCES public.users(id) ON DELETE CASCADE,

    -- Raw WebAuthn credential ID and public key.
    credential_id bytea NOT NULL UNIQUE,
    public_key bytea NOT NULL,

    sign_count bigint NOT NULL DEFAULT 0
        CHECK (sign_count >= 0),

    transports text[] NOT NULL DEFAULT '{}',

    device_type text NOT NULL
        CHECK (device_type IN ('single_device', 'multi_device')),

    backed_up boolean NOT NULL DEFAULT false,
    name varchar(80),

    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,

    CONSTRAINT passkey_credentials_last_used_check
        CHECK (last_used_at IS NULL OR last_used_at >= created_at)
);

CREATE INDEX IF NOT EXISTS passkey_credentials_user_id_idx
    ON public.passkey_credentials(user_id);

ALTER TABLE public.passkey_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.passkey_credentials FROM anon, authenticated;

-- 2. Short-lived, single-use WebAuthn challenges.
CREATE TABLE IF NOT EXISTS public.webauthn_challenges (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    -- NULL is allowed for username-less authentication.
    user_id uuid NULL
        REFERENCES public.users(id) ON DELETE CASCADE,

    challenge text NOT NULL UNIQUE,

    purpose text NOT NULL
        CHECK (purpose IN ('registration', 'authentication')),

    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at timestamptz NULL,

    CONSTRAINT webauthn_challenges_expiry_check
        CHECK (expires_at > created_at),

    CONSTRAINT webauthn_challenges_used_check
        CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE INDEX IF NOT EXISTS webauthn_challenges_user_purpose_idx
    ON public.webauthn_challenges(user_id, purpose);

CREATE INDEX IF NOT EXISTS webauthn_challenges_expires_at_idx
    ON public.webauthn_challenges(expires_at);

ALTER TABLE public.webauthn_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.webauthn_challenges FROM anon, authenticated;

COMMIT;

-- Post-migration checks (run separately after approval):
-- SELECT tablename, rowsecurity
-- FROM pg_tables
-- WHERE schemaname = 'public'
-- AND tablename IN ('passkey_credentials', 'webauthn_challenges');
--
-- SELECT COUNT(*) FROM public.passkey_credentials;
-- SELECT COUNT(*) FROM public.webauthn_challenges;
