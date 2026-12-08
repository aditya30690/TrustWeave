-- TrustWeave migration 011: allow AI image detection reports in public.image_analysis_reports
-- REVIEW COPY ONLY. Do not run until reviewed and approved.
--
-- Migration 004 only allows report_type 'metadata' and 'visual_comparison'. The AI image detection endpoint
-- (POST /api/ai-image/analyze) saves its result with report_type 'ai_image_detection', which the table would reject.
-- This migration widens two CHECK constraints. It does not add, change or delete any row or column.
--
-- 1. The report_type CHECK was written inline in migration 004, so PostgreSQL chose its name. Rather than guess it,
--    the block below finds the CHECK constraint that mentions report_type and replaces it.
-- 2. image_analysis_reports_shape says which reports have a second file. An AI image detection report is about one
--    image, like 'metadata', so other_filename and other_sha256 must be NULL.
--
-- Existing rows are 'metadata' or 'visual_comparison', so both new constraints are satisfied by them.

BEGIN;

DO $$
DECLARE
    old_name text;
BEGIN
    FOR old_name IN
        SELECT c.conname
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.image_analysis_reports'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%report_type%'
          AND c.conname <> 'image_analysis_reports_shape'
    LOOP
        EXECUTE format('ALTER TABLE public.image_analysis_reports DROP CONSTRAINT %I', old_name);
    END LOOP;
END
$$;

ALTER TABLE public.image_analysis_reports
    ADD CONSTRAINT image_analysis_reports_report_type_check
    CHECK (report_type IN ('metadata', 'visual_comparison', 'ai_image_detection'));

ALTER TABLE public.image_analysis_reports
    DROP CONSTRAINT IF EXISTS image_analysis_reports_shape;

ALTER TABLE public.image_analysis_reports
    ADD CONSTRAINT image_analysis_reports_shape
    CHECK (
        (report_type IN ('metadata', 'ai_image_detection')
            AND other_filename IS NULL AND other_sha256 IS NULL)
        OR
        (report_type = 'visual_comparison'
            AND other_filename IS NOT NULL AND other_sha256 IS NOT NULL)
    );

COMMIT;

-- Check after an approved migration (run separately):
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--   WHERE conrelid = 'public.image_analysis_reports'::regclass AND contype = 'c' ORDER BY conname;
