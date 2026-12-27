import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// One account may hold several roles (clinic manager who is also a doctor).
// The edit dialog must save the full role set; the old single-role RPC
// deleted every row and inserted one, silently dropping extra roles.
const migration = readFileSync(
  "supabase/migrations/20261227180000_multi_role_assignment.sql",
  "utf8",
);
const page = readFileSync("src/pages/settings/UserManagement.tsx", "utf8");

describe("multi-role assignment", () => {
  it("adds a role-set RPC with the same guards as the single-role RPC", () => {
    expect(migration).toContain("settings_assign_user_roles");
    expect(migration).toContain("_new_roles public.app_role[]");
    expect(migration).toContain("session_is_active()");
    expect(migration).toContain("has_role(v_actor, 'admin')");
    expect(migration).toContain("only the System Owner may grant the system_owner role");
    expect(migration).toContain("only the System Owner may modify another System Owner");
    expect(migration).toContain("the last System Owner cannot be demoted or cleared");
    expect(migration).toContain("target branch is outside the caller scope");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.settings_assign_user_roles");
    expect(migration).toContain("FROM PUBLIC, anon");
  });

  it("inserts every selected role, not just one", () => {
    expect(migration).toContain("INSERT INTO public.user_roles (user_id, role)");
    expect(migration).toContain("SELECT _target_user_id, r FROM unnest(v_new_roles) AS r");
  });

  it("edit dialog saves the full checked role set", () => {
    expect(page).toContain('rpc("settings_assign_user_roles"');
    expect(page).toContain("_new_roles: newRoles");
    expect(page).not.toContain('rpc("settings_assign_user_role"');
    expect(page).toContain("checked={eRoles.includes(r)}");
  });
});
