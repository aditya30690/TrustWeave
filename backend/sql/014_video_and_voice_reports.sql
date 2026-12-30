-- TrustWeave migration 014: allow video and voice detection reports in public.image_analysis_reports (roadmap W.5)
-- STATUS: reviewed, approved and APPLIED to the TrustWeave Supabase database on 2026-12-30.
--   Backup taken first: public.image_analysis_reports_backup_014 (35 rows; row-level security on, no anon/authenticated
--   access, like the original table). Verified with pg_get_constraintdef and a rolled-back save of both new types.
--
-- The AI video endpoint (POST /api/ai-video/analyze) and the voice endpoint (POST /api/voice/analyze) now save a
-- logged-in user's result summary with report_type 'ai_video_detection' or 'voice_detection'. Only the summary is
-- stored (verdict, scores, file name, size, SHA-256); the video or audio itself is never stored.
-- This migration widens two CHECK constraints. It does not add, change or delete any row or column.
-- Until it is applied, those endpoints answer "Not saved: history storage for video and voice reports is not set up
-- yet" and the analysis itself is unaffected.

BEGIN;

ALTER TABLE public.image_analysis_reports
    DROP CONSTRAINT IF EXISTS image_analysis_reports_report_type_check;

ALTER TABLE public.image_analysis_reports
    ADD CONSTRAINT image_analysis_reports_report_type_check
    CHECK (report_type IN ('metadata', 'visual_comparison', 'ai_image_detection',
                           'ai_video_detection', 'voice_detection'));

ALTER TABLE public.image_analysis_reports
    DROP CONSTRAINT IF EXISTS image_analysis_reports_shape;

ALTER TABLE public.image_analysis_reports
    ADD CONSTRAINT image_analysis_reports_shape
    CHECK (
        (report_type IN ('metadata', 'ai_image_detection', 'ai_video_detection', 'voice_detection')
            AND other_filename IS NULL AND other_sha256 IS NULL)
        OR
        (report_type = 'visual_comparison'
            AND other_filename IS NOT NULL AND other_sha256 IS NOT NULL)
    );

COMMIT;

-- Rollback (restores the migration 011 constraints; delete any video/voice rows first or it will fail):
-- BEGIN;
-- ALTER TABLE public.image_analysis_reports DROP CONSTRAINT image_analysis_reports_report_type_check;
-- ALTER TABLE public.image_analysis_reports ADD CONSTRAINT image_analysis_reports_report_type_check
--     CHECK (report_type IN ('metadata', 'visual_comparison', 'ai_image_detection'));
-- ALTER TABLE public.image_analysis_reports DROP CONSTRAINT image_analysis_reports_shape;
-- ALTER TABLE public.image_analysis_reports ADD CONSTRAINT image_analysis_reports_shape CHECK (
--     (report_type IN ('metadata', 'ai_image_detection') AND other_filename IS NULL AND other_sha256 IS NULL)
--     OR (report_type = 'visual_comparison' AND other_filename IS NOT NULL AND other_sha256 IS NOT NULL));
-- COMMIT;
