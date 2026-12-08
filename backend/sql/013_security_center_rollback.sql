-- Rolls back 013_security_center.sql. This DELETES the security activity log and all recovery codes
-- (users who rely on recovery codes must generate new ones after re-applying 013). Sessions are not affected.
BEGIN;
DROP TABLE IF EXISTS public.totp_recovery_codes;
DROP TABLE IF EXISTS public.security_events;
ALTER TABLE public.auth_sessions
    DROP COLUMN IF EXISTS last_used_at,
    DROP COLUMN IF EXISTS user_agent;
COMMIT;
