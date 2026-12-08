 
-- TrustWeave: persistent sessions and per-user verification history
-- REVIEW ONLY: Do not execute until explicitly approved.

BEGIN;

-- Persistent login sessions. Only token hashes are stored.
CREATE TABLE IF NOT EXISTS public.auth_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash varchar(64) NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz NULL,
    CONSTRAINT auth_sessions_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx
    ON public.auth_sessions(user_id);

CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx
    ON public.auth_sessions(expires_at);

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_sessions FROM anon, authenticated;

-- Existing records remain unowned (NULL); do not backfill them.
ALTER TABLE public.verification_records
    ADD COLUMN IF NOT EXISTS user_id uuid NULL
    REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS verification_records_user_id_idx
    ON public.verification_records(user_id);

-- User-specific saved verification history.
CREATE TABLE IF NOT EXISTS public.verification_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    verification_record_id uuid NOT NULL
        REFERENCES public.verification_records(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT verification_history_user_record_key
        UNIQUE (user_id, verification_record_id)
);

CREATE INDEX IF NOT EXISTS verification_history_user_created_idx
    ON public.verification_history(user_id, created_at DESC);

ALTER TABLE public.verification_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.verification_history FROM anon, authenticated;

COMMIT;
