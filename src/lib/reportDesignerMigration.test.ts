import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SQL contract for the report-designer/loyalty migration: additive only,
// old report_templates / loyalty_settings untouched, template table with
// no patient values structurally, append-only documented loyalty ledger
// with a never-negative balance trigger, RLS + zero anon everywhere.
describe("report designer migration SQL contract", () => {
  const sql = readFileSync("supabase/migrations/20261215150000_report_designer_loyalty.sql", "utf8");
  const tables = [
    "branch_letterheads",
    "patient_report_templates",
    "patient_report_generations",
    "loyalty_rules",
    "loyalty_ledger",
  ];

  it("creates only new tables and alters nothing existing", () => {
    for (const t of tables) expect(sql).toContain(`create table public.${t} (`);
    expect(sql).not.toMatch(/alter table public\.(?!branch_letterheads|patient_report_|loyalty_rules|loyalty_ledger)/);
    expect(sql).not.toMatch(/drop table|drop column/i);
    // The legacy global catalogue and singleton are left completely alone.
    expect(sql).not.toMatch(/alter table public\.report_templates/);
    expect(sql).not.toMatch(/alter table public\.loyalty_settings/);
    expect(sql).not.toMatch(/insert into public\.(branch_letterheads|patient_report_|loyalty_)/i);
  });

  it("template table structurally carries no patient values", () => {
    const start = sql.indexOf("create table public.patient_report_templates");
    const block = sql.slice(start, sql.indexOf("create index patient_report_templates_branch_idx"));
    for (const forbidden of [
      "patient_id", "baseline", "target_value", "measurement", "balance",
      "pain", "weight", "goal_kcal", "points",
    ]) {
      expect(block).not.toContain(forbidden);
    }
    expect(block).toContain("kind text not null check (kind in ('progress', 'nutrition'))");
    expect(block).toContain("sections jsonb not null");
  });

  it("generation audit stores who/for whom/when, never report content", () => {
    const start = sql.indexOf("create table public.patient_report_generations");
    const block = sql.slice(start, sql.indexOf("comment on table public.patient_report_templates"));
    expect(block).toContain("generated_by uuid not null");
    expect(block).not.toContain("content");
    expect(block).not.toContain("html");
    expect(sql).toContain("grant select, insert on public.patient_report_generations to authenticated;");
    expect(sql).toContain("revoke update, delete on public.patient_report_generations from authenticated;");
  });

  it("loyalty ledger is documented, append-only and never negative", () => {
    expect(sql).toContain("reason text not null check (char_length(trim(reason)) >= 3");
    expect(sql).toContain("created_by uuid not null");
    expect(sql).toContain("loyalty_ledger_delta_matches_kind");
    expect(sql).toContain("guard_loyalty_ledger_balance");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("loyalty_insufficient_balance");
    expect(sql).toContain("loyalty_reversal_mismatch");
    expect(sql).toContain("create unique index loyalty_ledger_reverses_uidx");
    expect(sql).toContain("grant select, insert on public.loyalty_ledger to authenticated;");
    expect(sql).toContain("revoke update, delete on public.loyalty_ledger from authenticated;");
    // No invoice is ever touched by redemption.
    expect(sql).not.toMatch(/update public\.invoices|insert into public\.invoices/i);
  });

  it("letterhead and rules are one row per branch with sane bounds", () => {
    expect(sql).toContain("create unique index branch_letterheads_branch_uidx");
    expect(sql).toContain("create unique index loyalty_rules_branch_uidx");
    expect(sql).toContain("primary_color ~ '^#[0-9a-fA-F]{6}$'");
    expect(sql).toContain("points_per_package integer not null default 0 check (points_per_package between 0 and 100000)");
    expect(sql).toContain("expiry_days between 30 and 3650");
  });

  it("RLS on, scoped policies, zero anon on every table", () => {
    for (const t of tables) {
      expect(sql).toContain(`alter table public.${t} enable row level security;`);
      expect(sql).toContain(`create policy ${t}_select_scoped`);
      expect(sql).toContain(`revoke all on public.${t} from anon;`);
      expect(sql).not.toMatch(new RegExp(`grant[^;]*on public\\.${t} to anon`));
    }
    expect(sql).toContain("create policy branch_letterheads_write_scoped");
    expect(sql).toContain("create policy patient_report_templates_write_scoped");
    expect(sql).toContain("create policy loyalty_rules_write_scoped");
    expect(sql).toContain("create policy patient_report_generations_insert_scoped");
    expect(sql).toContain("create policy loyalty_ledger_insert_scoped");
    expect(sql).toContain("user_has_tenant_access(tenant_id)");
    expect(sql).toContain("user_has_branch_access(branch_id)");
    expect(sql).toContain("generated_by = (select auth.uid())");
    expect(sql).toContain("created_by = (select auth.uid())");
    expect(sql).toContain("guard_report_designer_branch_tenant");
    expect(sql).toContain("guard_report_generation_template_scope");
  });
});
