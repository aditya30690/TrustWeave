-- 004_image_analysis_reports.sql
--
-- One row per image analysis or two-image comparison saved by a LOGGED-IN
-- user. It stores no image contents and no EXIF values: only file names,
-- type, size, SHA-256 hashes and a small JSON summary (dimensions, whether
-- EXIF/XMP/GPS were present, the visual-comparison distances).
--
-- Requires migration 002 (users.id is uuid). Safe to run more than once.
-- It does not modify, delete or reassign any existing row.

BEGIN;

CREATE TABLE IF NOT EXISTS public.image_analysis_reports (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          uuid        NOT NULL
                     REFERENCES public.users (id) ON DELETE CASCADE,
    report_type      text        NOT NULL
                     CHECK (report_type IN ('metadata', 'visual_comparison')),
    filename         text        NOT NULL
                     CHECK (char_length(filename) BETWEEN 1 AND 255),
    content_type     text
                     CHECK (content_type IS NULL OR char_length(content_type) <= 100),
    file_size_bytes  bigint
                     CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
    sha256           text        NOT NULL
                     CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    other_filename   text
                     CHECK (other_filename IS NULL OR char_length(other_filename) BETWEEN 1 AND 255),
    other_sha256     text
                     CHECK (other_sha256 IS NULL OR other_sha256 ~ '^[0-9a-f]{64}$'),
    details          jsonb       NOT NULL DEFAULT '{}'::jsonb
                     CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 4096),
    created_at       timestamptz NOT NULL DEFAULT now(),
    -- A comparison names two images; a single-image report names one.
    CONSTRAINT image_analysis_reports_shape CHECK (
        (report_type = 'metadata'
            AND other_filename IS NULL AND other_sha256 IS NULL)
        OR
        (report_type = 'visual_comparison'
            AND other_filename IS NOT NULL AND other_sha256 IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS image_analysis_reports_user_created_idx
    ON public.image_analysis_reports (user_id, created_at DESC, id DESC);

-- The backend filters every query by the user from the validated session.
-- Supabase's public API roles must not be able to read or write this table.
ALTER TABLE public.image_analysis_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.image_analysis_reports FROM anon, authenticated;

COMMIT;