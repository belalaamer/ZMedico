-- Rollback for the nightly conversation review (phase 1 slice 2).
-- Removes ONLY the objects created by
-- 20261213230000_nightly_conversation_review.sql. Does not touch any
-- pre-existing table or data. Apply statement by statement via the
-- Management API, verifying after each. Stopping the feature does not
-- need this file: deleting the settings row (or review_enabled = false)
-- halts the review immediately.

drop table if exists public.conversation_nightly_reviews;

drop table if exists public.conversation_review_tenant_settings;
