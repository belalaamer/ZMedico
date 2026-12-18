-- Rollback: restore previous hold behaviour for every branch.
-- The flag-aware functions are harmless with the flag true, and pending
-- requests created in no-hold mode keep NULL expiry (reception confirms
-- or rejects them; they are never deleted here).
UPDATE public.appointment_settings
   SET pending_booking_holds_slot = true
 WHERE pending_booking_holds_slot = false;
