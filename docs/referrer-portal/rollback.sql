-- Rollback for 20261225010000_referrer_portal.sql (phase 1).
-- Drops only the objects this phase created. No existing table is altered
-- by the phase, so nothing else needs restoring. Run manually, statement
-- by statement, only on Belal's explicit decision.

drop function if exists public.staff_referral_mark_notes_read(uuid);
drop function if exists public.staff_referral_add_note(uuid, text, uuid);
drop function if exists public.referrer_portal_add_note(uuid, text);
drop function if exists public.referrer_portal_case(uuid);
drop function if exists public.referrer_portal_cases();
drop function if exists public.referrer_portal_complete_password_change();
drop function if exists public.referrer_portal_state();
drop function if exists public.referrer_portal_current_doctor();
drop trigger if exists trg_patient_referral_scope on public.patient_referrals;
drop function if exists public.guard_patient_referral_scope();
drop table if exists public.referrer_portal_audit;
drop table if exists public.referral_notes;
drop table if exists public.patient_referrals;
drop table if exists public.referring_doctors;
