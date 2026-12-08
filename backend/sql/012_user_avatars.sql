-- TrustWeave migration 012: persistent profile pictures
-- REVIEW COPY ONLY. Do not run until reviewed and approved.
--
-- Additive. It creates one new table. It does not add, change or delete any existing row or column, and it changes
-- no other table.
--
-- Requires migration 001/002 (public.users.id is a uuid). Safe to run more than once.
--
-- Before this migration the profile picture lived only in the browser (IndexedDB, one shared key for every account),
-- so it could be lost when browser storage was cleared or evicted and it was not tied to an account.
--
-- public.user_avatars
--   At most one picture per user (user_id is the primary key). The image bytes are stored here; the backend checks
--   that they really are a JPEG, PNG or WebP image of at most 5 MB (the same limit the Profile page shows) before
--   saving them, and serves them only to the logged-in owner. Deleting a user deletes their picture.

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_avatars (
    user_id       uuid        PRIMARY KEY
                  REFERENCES public.users (id) ON DELETE CASCADE,
    content_type  text        NOT NULL
                  CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    image         bytea       NOT NULL
                  CHECK (octet_length(image) BETWEEN 1 AND 5242880),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The backend reads and writes this table through its own database connection and filters every query by the user
-- from the validated session. Supabase's public API roles must not be able to read or write it.
ALTER TABLE public.user_avatars ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_avatars FROM anon, authenticated;

COMMIT;

-- Post-migration checks (run separately after an approved migration):
-- SELECT column_name, data_type FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'user_avatars' ORDER BY ordinal_position;
-- SELECT COUNT(*) FROM public.user_avatars;   -- 0 right after the migration
-- SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user_avatars';
