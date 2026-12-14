# Measurable treatment-plan goals (phase 2)

Pain (0–10), range of motion (degrees of a named movement), and muscle
strength (0–5) goals on the existing treatment plan, with dated
measurements and a computed progress percent shown in the patient profile.

- Logic: `src/lib/treatmentGoals.ts` (progress, trend, scale validation,
  tenant scoping, missing-table degradation, memory-fact builder).
- UI: `src/pages/patients/TreatmentPlanGoals.tsx`, rendered inside each
  plan card in `PatientTreatmentPlans.tsx`.
- Schema: `supabase/migrations/20261214150000_treatment_plan_goals.sql`
  (additive only, RLS tenant-scoped, no anon). **Not applied to
  Production.** Apply statement by statement via the Supabase Management
  API only with Belal's separate approval; never `db push`. Until then the
  UI shows a "not set up yet" note and nothing breaks.
- Memory: each measurement can become a `progress` fact via
  `measurementMemoryFact` (prepare-only). Nothing is retained while the
  patient-memory tenant flag is off.
- Rollback: `rollback.sql` in this folder.
