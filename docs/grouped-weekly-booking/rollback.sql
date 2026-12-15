-- Rollback for 20261215090000_grouped_weekly_booking.sql.
-- Drops only what that migration adds. Appointments already booked as a
-- series remain ordinary appointments; only their group link is removed.
-- Run statement by statement on Production only with Belal's separate
-- approval, never via db push.
drop function if exists public.cancel_grouped_booking_remaining(uuid);
drop function if exists public.create_grouped_weekly_booking(uuid, uuid, uuid, uuid, text, uuid, text, integer, text, integer[], integer, date, time, timestamptz[]);
drop function if exists public.preview_grouped_weekly_booking(uuid, uuid, uuid, uuid, uuid, text, integer, timestamptz[], uuid);
drop trigger if exists trg_guard_appointment_booking_group on public.appointments;
drop function if exists public.guard_appointment_booking_group();
drop index if exists public.appointments_booking_group_sequence_uidx;
drop index if exists public.appointments_booking_group_idx;
alter table public.appointments drop column if exists booking_group_sequence;
alter table public.appointments drop column if exists booking_group_id;
drop table if exists public.appointment_booking_groups;
