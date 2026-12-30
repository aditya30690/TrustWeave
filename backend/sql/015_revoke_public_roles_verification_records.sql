-- TrustWeave migration 015: remove the Supabase public-API roles' privileges on public.verification_records
-- STATUS: reviewed, approved and APPLIED to the TrustWeave Supabase database on 2026-12-31 (security audit T.2,
--   finding 4). Verified afterwards with a read-only grant check: only postgres and service_role keep privileges,
--   row-level security is still on, the row count is unchanged, and no table in public grants anything to anon or
--   authenticated any more.
--
-- Why: this table, created before the other migrations started revoking these roles, still granted every privilege
-- (including TRUNCATE, which row-level security does not cover) to anon and authenticated. Row-level security with
-- no policies already blocked reads and writes through Supabase's public API, so this was defence in depth, not an
-- open hole. TrustWeave's backend uses its own database role and is not affected.
-- It does not add, change or delete any row or column.

BEGIN;

REVOKE ALL ON public.verification_records FROM anon, authenticated;

COMMIT;

-- Check (read-only):
--   SELECT grantee, string_agg(privilege_type, ',' ORDER BY privilege_type)
--   FROM information_schema.role_table_grants
--   WHERE table_schema = 'public' AND table_name = 'verification_records' GROUP BY grantee;
--
-- Rollback (not recommended; restores the previous, broader grants):
--   GRANT ALL ON public.verification_records TO anon, authenticated;
