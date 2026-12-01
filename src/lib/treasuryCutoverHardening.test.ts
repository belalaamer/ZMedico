import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const hardeningSql = readFileSync("supabase/migrations/20261125120000_treasury_cutover_hardening.sql", "utf8");
const permissionFixSql = readFileSync("supabase/migrations/20261130120000_fix_has_permission_null_tx_write.sql", "utf8");
const preflightSql = readFileSync("scripts/treasury/blitz_pilot_preflight.sql", "utf8");
const activateSql = readFileSync("scripts/treasury/blitz_pilot_activate_template.sql", "utf8");
const verifySql = readFileSync("scripts/treasury/blitz_pilot_verify_readonly.sql", "utf8");
const rollbackSql = readFileSync("scripts/treasury/blitz_pilot_rollback_template.sql", "utf8");

describe("treasury cutover hardening migration & ops scripts contract", () => {
  it("resets inherited cash after settlement and refuses inactive or malformed drawers", () => {
    expect(hardeningSql).toContain("when v_prev.settled_at is not null then 0::numeric");
    expect(hardeningSql).toContain("Only an active child cash drawer may open a shift");
    expect(hardeningSql).toContain("v_account_kind <> 'cash'");
    expect(hardeningSql).toContain("v_parent_id is null");
    expect(hardeningSql).toContain("not v_is_active");
  });

  it("enforces custodian ownership on standalone and combined close paths", () => {
    expect(hardeningSql).toContain("v_shift.custodian_user_id is distinct from v_actor");
    expect(hardeningSql).toContain("create trigger trg_treasury_shift_close_custodian");
    expect(hardeningSql).toContain("before update of closed_at on public.treasury_shifts");
    expect(hardeningSql).toContain("NEW.custodian_user_id is distinct from auth.uid()");
  });

  it("aligns transfer_treasury_funds period check with Africa/Cairo business date", () => {
    expect(hardeningSql).toContain("(statement_timestamp() at time zone 'Africa/Cairo')::date");
    expect(hardeningSql).not.toContain("(now() at time zone 'UTC')::date");
  });

  it("blocks generic transfers through a custody drawer and only admits a closed shift settlement", () => {
    expect(hardeningSql).toContain("Custody drawer funds may move only through shift settlement");
    expect(hardeningSql).toContain("s.id = p_reference_id");
    expect(hardeningSql).toContain("s.treasury_id in (p_from_treasury_id, p_to_treasury_id)");
    expect(hardeningSql).toContain("s.closed_at is not null");
  });

  it("fails closed when an active drawer loses its cash route", () => {
    expect(hardeningSql).toContain("Active drawer custodian has no active cash shift route");
    expect(hardeningSql).toContain("public.fn_treasury_custodian_has_active_drawer(payments.branch_id)");
    expect(hardeningSql).toContain("public.fn_treasury_collection_mode(payments.branch_id) = 'legacy'");
  });

  it("quotes and commits a coupon on the post-manual-discount base", () => {
    expect(hardeningSql).toContain("v_coupon_base := greatest(v_subtotal - v_manual_discount, 0)");
    expect(hardeningSql).toContain("round(v_coupon_base * v_coupon.discount_value / 100, 2)");
    expect(hardeningSql).toContain("v_coupon_discount := least(v_coupon_discount, v_coupon_base)");
  });

  it("serializes collection route resolution with activation", () => {
    expect(hardeningSql).toContain("hashtextextended('treasury-cutover:' || _branch_id::text, 0)");
    expect(hardeningSql).toContain("Collection cutover lock anchor drift");
  });

  it("never lets an unset settlement token turn the tx.write probe into NULL", () => {
    expect(permissionFixSql).toContain("create or replace function public.has_permission");
    expect(permissionFixSql).toContain("coalesce(current_setting('app.allow_treasury_shift_settle', true), '') = 'on'");
    expect(permissionFixSql).not.toContain("current_setting('app.allow_treasury_shift_settle', true) = 'on'");
  });

  it("blocks every direct custody claim with a restrictive policy instead of a bypassable trigger", () => {
    expect(hardeningSql).toContain("create policy payments_no_direct_drawer_links");
    expect(hardeningSql).toContain("as restrictive");
    expect(hardeningSql).toContain("for insert");
    expect(hardeningSql).toContain("payments.payment_batch_id is null");
    expect(hardeningSql).toContain("payments.shift_id is null");
    expect(hardeningSql).toContain("payments.treasury_id is null");
    expect(hardeningSql).toContain("public.fn_treasury_custodian_has_active_drawer(payments.branch_id)");
    expect(hardeningSql).toContain("public.fn_treasury_collection_mode(payments.branch_id) = 'legacy'");
    expect(hardeningSql).toContain("payments.payment_method <> 'cash'::public.payment_method");
    const policyStart = hardeningSql.indexOf("create policy payments_no_direct_drawer_links");
    const policyEnd = hardeningSql.indexOf("comment on policy payments_no_direct_drawer_links", policyStart);
    expect(hardeningSql.slice(policyStart, policyEnd)).not.toMatch(/\bNEW\./);
    expect(hardeningSql.slice(policyStart, policyEnd)).not.toContain("from public.treasury");
    expect(hardeningSql).not.toContain("create trigger aaa_trg_payment_drawer_cash_guard");
    expect(hardeningSql).not.toContain("create or replace function public._tg_payment_drawer_cash_guard");
  });

  it("contains zero Gate 2 / metadata privilege artifacts in hardening migration or templates", () => {
    expect(hardeningSql).not.toContain("20261117125700");
    for (const content of [hardeningSql, activateSql, verifySql, rollbackSql]) {
      expect(content).not.toContain("treasury_metadata_privileges");
    }
    expect(preflightSql).toContain("has_forbidden_gate2");
    expect(activateSql).toContain("forbidden Gate 2 migration is present");
  });

  it("keeps preflight/verify strictly read-only and activation/rollback dry-run-safe", () => {
    expect(preflightSql).toContain("BEGIN READ ONLY;");
    expect(preflightSql).toContain("ROLLBACK;");
    expect(verifySql).toContain("BEGIN READ ONLY;");
    expect(verifySql).toContain("ROLLBACK;");

    expect(activateSql).toContain("ROLLBACK;");
    expect(activateSql).not.toMatch(/^\s*COMMIT;/m);
    expect(rollbackSql).toContain("ROLLBACK;");
    expect(rollbackSql).not.toMatch(/^\s*COMMIT;/m);
  });

  it("makes missing objects, onboarding, isolation, drawer shape, and rollover blocking in preflight", () => {
    expect(preflightSql).toContain("One or more required treasury functions, triggers, policies, or uniqueness guards are missing");
    expect(preflightSql).toContain("treasury_one_active_drawer_per_custodian");
    expect(preflightSql).toContain("treasury_shifts_one_open_per_treasury");
    expect(preflightSql).toContain("treasury_shifts_one_unsettled_per_custodian");
    expect(preflightSql).toContain("Multiple Mariam drawers exist in the covering cycle; pilot scope is ambiguous");
    expect(preflightSql).toContain("Mariam (EMP-0062) auth, first sign-in");
    expect(preflightSql).toContain("non-admin role invalid");
    expect(preflightSql).toContain("Financial cycle ends in fewer than two Cairo days");
    expect(preflightSql).toContain("Another active custodian drawer exists in Blitz");
    expect(preflightSql).toContain("Active cash shift routes are duplicated or outside the covering financial cycle");
    expect(preflightSql).toContain("Existing Mariam drawer is malformed");
    for (const flag of ["indisvalid", "indisready", "indislive", "indisunique", "pg_get_expr"]) {
      expect(preflightSql).toContain(flag);
    }
    expect(preflightSql).toContain("collection_mode_fails_closed");
    expect(preflightSql).toContain("collection_rpc_serializes_activation");
    expect(preflightSql).toContain("transfer_blocks_custody_drawers");
  });

  it("revalidates deployed guards, staff, locks, drawer shape, and route isolation before activation", () => {
    expect(activateSql).toContain("required treasury uniqueness guards are missing");
    expect(activateSql).toContain("multiple Mariam drawers exist in the covering cycle; pilot scope is ambiguous");
    expect(activateSql).toContain("payments_no_direct_drawer_links");
    expect(activateSql).toContain("trg_treasury_shift_close_custodian");
    expect(activateSql).toContain("p.with_check ILIKE '%shift_id IS NULL%'");
    expect(activateSql).toContain("p.with_check ILIKE '%treasury_id IS NULL%'");
    expect(activateSql).toContain("p.with_check ILIKE '%fn_treasury_collection_mode%'");
    expect(activateSql).toContain("v_mariam.last_sign_in_at IS NULL");
    expect(activateSql).toContain("public.has_role(v_mohamed.linked_user_id, 'admin'::public.app_role)");
    expect(activateSql).toContain("pg_advisory_xact_lock");
    expect(activateSql).toContain("FOR UPDATE");
    expect(activateSql).toContain("(v_cycle.end_date - v_today) < 2");
    expect(activateSql).toContain("v_drawer.current_balance <> 0");
    expect(activateSql).toContain("v_drawer.non_cash_balance <> 0");
    expect(activateSql).toContain("an unexpected active shift-required route exists");
    expect(activateSql).toContain("v_approval_ref");
    expect(activateSql).toContain("treasury_cutover_activation");
    expect(activateSql).toContain("INSERT INTO public.audit_logs");
    expect(activateSql).toContain("LOCK TABLE public.payments IN SHARE ROW EXCLUSIVE MODE");
    for (const flag of ["indisvalid", "indisready", "indislive", "indisunique", "pg_get_expr"]) {
      expect(activateSql).toContain(flag);
    }
  });

  it("locks rollback against shift opening and deactivates only the exact recorded pilot", () => {
    expect(rollbackSql).toContain("pg_advisory_xact_lock");
    expect(rollbackSql).toContain("FOR UPDATE");
    expect(rollbackSql).toContain("v_cycle_id uuid := NULL");
    expect(rollbackSql).toContain("v_drawer_id uuid := NULL");
    expect(rollbackSql).toContain("v_route_id uuid := NULL");
    expect(rollbackSql).toContain("paste the exact cycle, drawer, and route IDs from the activation summary");
    expect(rollbackSql).toContain("another active cash shift route exists; recorded pilot scope is ambiguous");
    expect(rollbackSql).toContain("another active custodian drawer exists");
    expect(rollbackSql).toContain("Daily Close already exists for % or later");
    expect(rollbackSql).toContain("v_approval_ref");
    expect(rollbackSql).toContain("treasury_cutover_rollback");
    expect(rollbackSql).toContain("INSERT INTO public.audit_logs");
    expect(rollbackSql).toContain("WHERE r.id = v_route_id");
    expect(rollbackSql).toContain("WHERE t.id = v_drawer_id");
    const drawerUpdateStart = rollbackSql.indexOf("UPDATE public.treasury t");
    const drawerUpdateEnd = rollbackSql.indexOf("GET DIAGNOSTICS v_drawers_deactivated", drawerUpdateStart);
    expect(rollbackSql.slice(drawerUpdateStart, drawerUpdateEnd)).not.toContain("t.custodian_user_id = v_mariam_user");
    expect(rollbackSql).toContain("exact pilot drawer or cash shift route remains active");
  });
});
