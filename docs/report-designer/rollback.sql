-- Rollback for 20261215150000_report_designer_loyalty.sql.
-- Review only: never run against Production without a separate decision.
-- Drops only the objects this phase added; no existing table is touched
-- (the legacy report_templates catalogue and loyalty_settings singleton
-- are not part of this phase and stay exactly as they are).
-- WARNING: dropping loyalty_ledger destroys the documented points
-- history and balances; dropping patient_report_generations destroys
-- the report-generation audit log.

drop trigger if exists loyalty_ledger_balance_guard on public.loyalty_ledger;
drop trigger if exists patient_report_generations_template_guard on public.patient_report_generations;
drop trigger if exists loyalty_ledger_scope_guard on public.loyalty_ledger;
drop trigger if exists loyalty_rules_scope_guard on public.loyalty_rules;
drop trigger if exists patient_report_generations_scope_guard on public.patient_report_generations;
drop trigger if exists patient_report_templates_scope_guard on public.patient_report_templates;
drop trigger if exists branch_letterheads_scope_guard on public.branch_letterheads;
drop function if exists public.guard_loyalty_ledger_balance();
drop function if exists public.guard_report_generation_template_scope();
drop function if exists public.guard_report_designer_branch_tenant();
drop table if exists public.loyalty_ledger;
drop table if exists public.loyalty_rules;
drop table if exists public.patient_report_generations;
drop table if exists public.patient_report_templates;
drop table if exists public.branch_letterheads;
