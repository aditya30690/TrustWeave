-- TrustWeave migration 005: digital signatures for fingerprint records
-- REVIEW COPY ONLY. Do not run until reviewed and approved.
--
-- Additive: creates one new table. It does not modify, delete or move any existing row or column.
-- It does not touch public.verification_records itself.
--
-- Requires migration 002. It assumes public.verification_records.id is a uuid, as migration 002 states.
-- If that assumption is wrong, the foreign key below fails and the whole migration rolls back.
--
-- One row per signed record. The row holds the Ed25519 signature, the exact payload text that was signed and the
-- public half of the signing key. The PRIVATE key is never stored in the database; it lives only in the server's
-- SIGNING_PRIVATE_KEY environment variable.
--
-- The application only ever INSERTs into this table, and a record can be signed once (record_id is unique).

BEGIN;

CREATE TABLE IF NOT EXISTS public.record_signatures (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    record_id        uuid        NOT NULL UNIQUE
                     REFERENCES public.verification_records (id) ON DELETE CASCADE,
    algorithm        text        NOT NULL
                     CHECK (algorithm = 'Ed25519'),
    -- SHA-256 (lowercase hex) of the 32 raw public-key bytes: a stable name for the key.
    key_id           text        NOT NULL
                     CHECK (key_id ~ '^[0-9a-f]{64}$'),
    -- Base64 of the 32 raw public-key bytes (44 characters).
    public_key       text        NOT NULL
                     CHECK (char_length(public_key) = 44),
    -- Base64 of the 64-byte Ed25519 signature (88 characters).
    signature        text        NOT NULL
                     CHECK (char_length(signature) = 88),
    -- The exact canonical JSON text that was signed: record id, SHA-256, file name, size, content type, signing time.
    payload          text        NOT NULL
                     CHECK (char_length(payload) BETWEEN 1 AND 4096),
    payload_version  text        NOT NULL
                     CHECK (char_length(payload_version) BETWEEN 1 AND 64),
    -- The time the server recorded when it signed (also written inside the payload).
    signed_at        timestamptz NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now()
);

-- record_id is already indexed by its UNIQUE constraint.

-- The backend reads and writes this table through its own database connection and checks record ownership in every
-- query. Supabase's public API roles must not be able to read or write it.
ALTER TABLE public.record_signatures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_signatures FROM anon, authenticated;

COMMIT;

-- Post-migration checks (run separately after an approved migration):
-- SELECT column_name, data_type FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'record_signatures' ORDER BY ordinal_position;
-- SELECT COUNT(*) FROM public.record_signatures;   -- 0 right after the migration
-- SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'record_signatures';
