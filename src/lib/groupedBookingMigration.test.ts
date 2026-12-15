import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Contract over the grouped-weekly-booking migration: additive schema,
// tenant isolation, no anon, 24 cap, atomic create with conflict re-check,
// and cancel-rest that only touches future scheduled/confirmed rows.

const migration = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261215090000_grouped_weekly_booking.sql",
  ),
  "utf8",
);
const rollback = readFileSync(
  resolve(process.cwd(), "docs/grouped-weekly-booking/rollback.sql"),
  "utf8",
);

describe("grouped weekly booking migration contract", () => {
  it("is additive: new group table plus two nullable appointment columns", () => {
    expect(migration).toContain("create table public.appointment_booking_groups");
    expect(migration).toContain("add column booking_group_id uuid");
    expect(migration).toContain("add column booking_group_sequence integer");
    expect(migration).not.toMatch(/drop table|drop column|delete from/i);
  });

  it("enforces the 24-occurrence cap in schema and RPC", () => {
    expect(migration).toContain("cardinality(weekdays) * weeks <= 24");
    expect(migration).toContain("booking_group_sequence between 1 and 24");
    expect(migration).toContain("cardinality(p_occurrences) > 24");
  });

  it("isolates tenants and grants no anon or direct client writes", () => {
    expect(migration).toContain("enable row level security");
    expect(migration).toContain("user_has_tenant_access(tenant_id)");
    expect(migration).toContain("user_has_branch_access(branch_id)");
    expect(migration).toContain("revoke all on public.appointment_booking_groups from anon");
    expect(migration).toContain(
      "revoke insert, update, delete on public.appointment_booking_groups from authenticated",
    );
    expect(migration).toContain("from public, anon");
    expect(migration).not.toMatch(/grant[^;]*to anon/i);
  });

  it("preview reports every conflict class without exposing rosters", () => {
    for (const reason of [
      "past",
      "duplicate_occurrence",
      "branch_closed_day",
      "outside_branch_hours",
      "outside_doctor_hours",
      "patient_overlap",
      "doctor_overlap",
      "resource_capacity",
    ]) {
      expect(migration).toContain(`'${reason}'`);
    }
    expect(migration).toContain("work_schedules");
    expect(migration).toContain("booking_resource_is_eligible");
  });

  it("create re-checks conflicts atomically and refuses the whole series", () => {
    expect(migration).toContain("pg_advisory_xact_lock");
    expect(migration).toContain("preview_grouped_weekly_booking(");
    expect(migration).toContain("raise exception 'grouped_booking_conflict'");
    expect(migration).toContain("'appointments.create'");
    expect(migration).toContain("booking_source, booking_group_id, booking_group_sequence");
  });

  it("cancel-rest only touches future scheduled/confirmed occurrences", () => {
    expect(migration).toContain("cancel_grouped_booking_remaining");
    expect(migration).toContain("scheduled_at > now()");
    expect(migration).toContain("status::text in ('scheduled', 'confirmed')");
    expect(migration).toContain("'appointments.edit'");
  });

  it("keeps group identity immutable and branch/patient scoped", () => {
    expect(migration).toContain("booking_group_immutable");
    expect(migration).toContain("booking_group_scope_mismatch");
    expect(migration).toContain("trg_guard_appointment_booking_group");
  });

  it("rollback drops only what the migration adds", () => {
    expect(rollback).toContain("drop table if exists public.appointment_booking_groups");
    expect(rollback).toContain("drop column if exists booking_group_id");
    expect(rollback).not.toMatch(/drop table if exists public\.appointments\b/);
  });
});
