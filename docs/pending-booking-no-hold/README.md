# Pending booking requests that do not hold the slot

Flag: `appointment_settings.pending_booking_holds_slot` (default `true` =
previous behaviour: a pending public-booking request reserves capacity
until `booking_request_hold_minutes` expires, then it auto-cancels).

Set it to `false` for a branch (Settings → Appointment settings →
"الطلب المعلّق يحجز الميعاد" off) and:

- Pending requests consume no doctor, room, or branch capacity. The slot
  stays visible and bookable, so fake/spam requests cannot lock the
  schedule.
- Pending requests never auto-expire (`booking_request_expires_at` is
  NULL), so a request made at night survives until reception reviews it.
- Capacity is consumed only when reception confirms. Confirmation
  re-checks capacity against confirmed appointments: the first
  confirmation wins, a later overlapping one gets `slot_unavailable` and
  reception can reject it or offer another time.

Trade-off: two real patients can request the same slot; reception
confirms the first reachable one and contacts the other with an
alternative. Nothing is promised to the patient before confirmation —
the public booking copy already says the request awaits confirmation.

## Activation (separate approvals)
1. Merge PR (auto-deploys the settings toggle; it stays disabled until
   the column exists).
2. Apply `supabase/migrations/20261218170000_pending_booking_no_hold.sql`
   to production statement-by-statement.
3. Turn the toggle off for the Blitz branch.
