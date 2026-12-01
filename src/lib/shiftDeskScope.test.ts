import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync(
  "supabase/migrations/20261201120000_treasury_shift_state_mine_only.sql",
  "utf8",
);

describe("the till shift desk is scoped to the caller", () => {
  it("defaults to the branch-wide read used by Treasury and DailyClose", () => {
    expect(sql).toContain("_only_mine boolean default false");
    expect(sql).toContain("where not _only_mine");
  });

  it("keeps only the caller's own custody treasury", () => {
    expect(sql).toContain("t.custodian_user_id = auth.uid()");
    expect(sql).toContain("t.deleted_at is null");
  });

  it("keeps a settler's closed, unsettled custody reachable", () => {
    expect(sql).toContain("st.last_status = 'closed_pending_settlement'");
    expect(sql).toContain("public.has_permission(auth.uid(), 'treasury.shift.settle')");
  });

  it("lets the system owner see every till", () => {
    expect(sql).toContain("public.has_role(auth.uid(), 'system_owner'::public.app_role)");
  });

  it("lets the system owner open a drawer without taking its custody", () => {
    expect(sql).toContain("and not public.has_role(v_actor, 'system_owner'::public.app_role)");
    expect(sql).toContain("branch_id, treasury_id, custodian_user_id, opened_by");
  });

  it("lets the system owner close a drawer while the trigger still guards everyone else", () => {
    expect(sql).toContain("_tg_treasury_shift_close_custodian");
    expect(sql).toContain("and not public.has_role(auth.uid(), 'system_owner'::public.app_role)");
  });
});
