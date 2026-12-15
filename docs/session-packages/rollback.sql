-- Rollback for 20261215110000_session_packages.sql.
-- Review only: never run against Production without a separate explicit
-- decision. Dropping these objects removes package definitions, sold
-- packages and the consumption ledger; appointments, treatment plans
-- and invoices themselves are untouched apart from the link column.

drop trigger if exists trg_guard_appointment_session_package on public.appointments;
drop trigger if exists trg_consume_session_package_appointment_insert on public.appointments;
drop trigger if exists trg_consume_session_package_appointment_update on public.appointments;
drop trigger if exists trg_consume_session_package_session_insert on public.treatment_sessions;
drop trigger if exists trg_consume_session_package_session_update on public.treatment_sessions;

drop function if exists public.link_appointments_to_session_package(uuid, uuid[]);
drop function if exists public.charge_no_show_session_package(uuid, text);
drop function if exists public.reverse_session_package_consumption(uuid, text);
drop function if exists public.cancel_patient_session_package(uuid, text);
drop function if exists public.sell_session_package(uuid, uuid, date, uuid, uuid);
drop function if exists public.update_session_package_definition(uuid, text, text, integer, numeric, integer, boolean);
drop function if exists public.create_session_package_definition(uuid, text, text, integer, numeric, integer);
drop function if exists public.guard_appointment_session_package();
drop function if exists public.consume_session_package_on_treatment_session();
drop function if exists public.consume_session_package_on_appointment();
drop function if exists public.session_package_for_appointment(uuid, uuid);
drop function if exists public.session_package_auto_reverse(uuid, uuid, text, uuid);
drop function if exists public.session_package_charge(uuid, uuid, uuid, text, text, uuid);
drop function if exists public.session_package_remaining(uuid);

alter table public.appointments drop column if exists session_package_id;

drop table if exists public.session_package_consumptions;
drop table if exists public.patient_session_packages;
drop table if exists public.session_package_definitions;
