# Grouped weekly booking

Book a whole run of weekly sessions from the ordinary new-appointment
dialog: pick the patient/doctor/service as usual, enable **weekly
repeat**, choose one or more weekdays and a number of weeks, preview
every occurrence, resolve conflicts, then save the series in one action.

## Decisions (approved assumptions)

- **Multi-day weeks from the first version** (e.g. Sat/Mon/Wed), because
  physiotherapy plans are usually two or three sessions a week.
- **Hard cap: 24 occurrences** per series, enforced in the UI, the RPC,
  and a table check constraint.
- **A conflict stops saving** until reception explicitly skips that
  occurrence or moves it to another date/time and re-checks. Nothing is
  skipped, moved, or partially saved silently.

## Safety contract

- **Preview before save, always.** Every generated occurrence is listed
  with its Africa/Cairo date/time, doctor, and service before any write.
- Conflict reasons come from `preview_grouped_weekly_booking`:
  past, duplicated inside the series, branch closed day, outside branch
  hours, outside the doctor's working hours (checked server-side from
  `work_schedules`; reception never reads another doctor's roster),
  patient overlap, doctor overlap, and room capacity (including the
  auto-assignment capacity rule when no room is chosen).
- `create_grouped_weekly_booking` re-checks every included occurrence
  inside one transaction under a branch advisory lock and writes the
  group plus all included appointments — or nothing. The saved set is
  exactly the included preview set.
- Occurrences are ordinary appointments (`booking_group_id` +
  `booking_group_sequence` link them), so calendar, queue, reports, and
  the existing per-appointment reminder triggers treat them normally.
  This phase creates no extra reminder and sends nothing itself.
- Editing one occurrence's time uses the ordinary edit dialog, with a
  conflict re-check before saving. Cancelling one occurrence never
  touches the rest. **Cancel the rest** only cancels future
  scheduled/confirmed occurrences; past, completed, in-progress,
  cancelled, and no-show rows are never rewritten.
- **Package balance is a warning only.** There is no standalone
  session-package table in the current schema; the closest balance is
  the patient's active treatment plans in this branch
  (`total_sessions` − completed − already scheduled). If the series is
  larger, reception must acknowledge the warning, then may still save.
  Nothing is consumed automatically.
- Tenant isolation via RLS (tenant + branch access +
  `appointments.view` for group reads, no direct client writes) and RPC
  checks (`appointments.create` to create, `appointments.edit` to cancel
  the rest). No `anon` access. A guard trigger keeps group identity
  immutable and scoped to the group's branch/patient.
- Memory feeding is prepare-only (`groupedBookingMemoryFact`); nothing
  is retained while the patient-memory tenant flag is off.

## Files

- Logic: `src/lib/groupedBooking.ts` (Cairo generation/conversion,
  preview folding, save gate, session balance, cancel scope, tenant
  scoping, missing-migration degradation, memory fact).
- UI: `src/pages/calendar/GroupedWeeklyBooking.tsx` (repeat section in
  the new-appointment dialog + series panel in the edit dialog), wired
  from `src/pages/calendar/CalendarPage.tsx`.
- Schema: `supabase/migrations/20261215090000_grouped_weekly_booking.sql`
  (additive only). **Not applied to Production.** Apply statement by
  statement via the Supabase Management API only with Belal's separate
  approval; never `db push`. Until then the repeat section shows a
  "not set up yet" note and ordinary single booking keeps working.
- Rollback: `rollback.sql` in this folder.
