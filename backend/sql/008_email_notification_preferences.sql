-- TrustWeave migration 008: optional email notification preferences
-- Additive migration. Existing users are opted out by default.

BEGIN;

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS notify_verification_activity
        boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS notify_product_announcements
        boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS notify_weekly_summary
        boolean NOT NULL DEFAULT false;

COMMIT;