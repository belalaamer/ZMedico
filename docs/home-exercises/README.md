# Home exercises

Doctor-prescribed home exercises inside a treatment plan, from a small
built-in library (20 exercises: neck, shoulder, back, knee, ankle, hip)
or free entry, with per-session execution logs, weekly adherence, and
display-only safety alerts.

## Safety rules

- Nothing is prescribed automatically and nothing is sent anywhere. The
  doctor picks the exercise, edits the dose, and sets the pain limit per
  patient — the system never imposes a fixed pain number.
- Editing a prescription dose never changes the library template.
- Alerts render inside the system for human review only: red for new
  numbness/weakness, pain above the doctor's limit twice in a row, or
  next-day pain higher twice; yellow for one limit breach, difficulty
  8–10, or weekly adherence below 50%.
- Patient-facing text: if pain exceeds the doctor's limit or new
  numbness/weakness appears, stop the exercise and contact the clinic.
  The system never diagnoses and never changes a dose automatically.
- Directional exercises (prone press-up) are marked doctor-only.
- Memory feeding is prepare-only (`exerciseMemoryFact`); nothing is
  retained while the patient-memory tenant flag is off.

## Data

- `home_exercise_prescriptions` and `home_exercise_logs`, additive only,
  RLS tenant isolation, no anon access, clinical scales enforced in the
  database (pain/difficulty/limit 0–10).
- Weekly adherence is computed in the app
  (`src/lib/homeExercises.ts`): done = 1, partial = 0.5, over due slots
  in the trailing 7 days; future days and pause intervals never enter
  the denominator.

## Production application

The migration `20261214170000_home_exercises.sql` is NOT applied to
Production by merging. Apply statement by statement via the Supabase
Management API only with Belal's separate approval; never `db push`.
The UI shows "not set up yet" until then. Rollback: `rollback.sql`.
