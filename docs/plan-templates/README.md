# Treatment-plan templates

A clinic-owned, reusable bundle of **suggested** measurable goals and
**suggested** home exercises, applied to a patient's treatment plan from
one review screen instead of re-entering everything each time. Templates
are created from an existing plan or from scratch, can be searched,
edited, and archived, and live inside the plan card in the patient file.

## Safety contract

- **Baselines and pain limits are never copied.** The template tables
  have no `baseline_value` and no `pain_limit` columns at all, and
  `templateFromPlan` strips them when a template is created from a plan.
  On the apply review screen every baseline and every pain limit starts
  empty; the doctor enters them for that patient, and saving is
  impossible while any is missing or out of scale
  (`validateApplyDraft` in `src/lib/planTemplates.ts`). Blank input is
  treated as missing, never as zero.
- Applying copies plain rows into `treatment_plan_goals` and
  `home_exercise_prescriptions` with **no link back to the template**, so
  editing a patient's plan never changes the template, and editing or
  archiving a template never touches plans already created from it.
- Nothing is prescribed automatically and nothing is sent anywhere.
- Tenant isolation via RLS (`user_has_tenant_access` + the
  `treatment_plans.edit` permission for writes, same as goals and home
  exercises); no `anon` access. Defensive scoping helpers in the lib drop
  foreign-tenant rows before render.
- Memory feeding is prepare-only (`templateAppliedMemoryFact`); nothing
  is retained while the patient-memory tenant flag is off.

## Starter templates

Four built-in starters (lumbar disc / low back, neck & posture,
shoulder stiffness, knee osteoarthritis) live in code as **suggestions
only** — they are never auto-seeded into a clinic. The doctor opens one
in the editor, adjusts goals and doses, and explicitly saves the
clinic's own copy before first use. Doses resolve from
`EXERCISE_LIBRARY` at build time, and directional doctor-only exercises
(e.g. prone press-up) are deliberately excluded from starters.

## Files

- Logic: `src/lib/planTemplates.ts` (drafts, apply gate, tenant scoping,
  search, missing-table degradation, starters, memory-fact builder).
- UI: `src/pages/patients/TreatmentPlanTemplates.tsx`, rendered inside
  each plan card in `PatientTreatmentPlans.tsx` above goals/exercises.
- Schema: `supabase/migrations/20261214210000_treatment_plan_templates.sql`
  (additive only, RLS tenant-scoped, no anon). **Not applied to
  Production.** Apply statement by statement via the Supabase Management
  API only with Belal's separate approval; never `db push`. Until then
  the UI shows a "not set up yet" note and nothing breaks.
- Rollback: `rollback.sql` in this folder.
