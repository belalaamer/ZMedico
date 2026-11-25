import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const hardeningSql = readFileSync("supabase/migrations/20261125120000_treasury_cutover_hardening.sql", "utf8");
const preflightSql = readFileSync("scripts/treasury/blitz_pilot_preflight.sql", "utf8");
const activateSql = readFileSync("scripts/treasury/blitz_pilot_activate_template.sql", "utf8");
const verifySql = readFileSync("scripts/treasury/blitz_pilot_verify_readonly.sql", "utf8");
const rollbackSql = readFileSync("scripts/treasury/blitz_pilot_rollback_template.sql", "utf8");

describe("treasury cutover hardening migration & ops scripts contract", () => {
  it("keeps fn_treasury_shift_open resetting inherited_counted to zero after a settled shift", () => {
    expect(hardeningSql).toContain("when v_prev.settled_at is not null then 0::numeric");
    expect(hardeningSql).toContain("Only the assigned drawer custodian may open this till");
  });

  it("enforces custodian ownership inside fn_treasury_shift_close", () => {
    expect(hardeningSql).toContain("v_shift.custodian_user_id is distinct from v_actor");
    expect(hardeningSql).toContain("Only the assigned drawer custodian may close this till");
  });

  it("aligns transfer_treasury_funds period check with Africa/Cairo business date", () => {
    expect(hardeningSql).toContain("(statement_timestamp() at time zone 'Africa/Cairo')::date");
    expect(hardeningSql).not.toContain("(now() at time zone 'UTC')::date");
  });

  it("enforces server-side cash guard trigger on direct payments inserts without blocking legacy colleagues", () => {
    expect(hardeningSql).toContain("create trigger aaa_trg_payment_drawer_cash_guard");
    expect(hardeningSql).toContain("NEW.payment_batch_id is not null");
    expect(hardeningSql).toContain("t.custodian_user_id = v_actor");
    expect(hardeningSql).toContain("Direct cash collection is blocked for active drawer custodians");
    expect(hardeningSql).toContain("Cash wallet top-ups are not supported on a drawer custody route");
  });

  it("contains zero Gate 2 / metadata privilege artifacts in hardening migration or templates", () => {
    for (const content of [hardeningSql, activateSql, verifySql, rollbackSql]) {
      expect(content).not.toContain("20261117125700");
      expect(content).not.toContain("treasury_metadata_privileges");
    }
    expect(preflightSql).toContain("has_forbidden_gate2");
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
});
