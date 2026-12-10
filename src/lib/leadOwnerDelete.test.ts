import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261209220823_lead_owner_only_delete.sql", "utf8");
const page = readFileSync("src/pages/leads/LeadDetail.tsx", "utf8");

describe("lead deletion is system-owner only", () => {
  it("guards the RPC, the deleted_at transition, and the hard-delete policy", () => {
    expect(sql).toContain("soft_delete_lead");
    expect(sql).toContain("only the system owner may delete leads");
    expect(sql).toContain("_tg_leads_owner_only_delete");
    expect(sql).toContain("leads_delete_system_owner");
    expect(sql).toContain("status = 'cancelled'");
  });

  it("shows the delete action only to the strict system-owner role", () => {
    expect(page).toContain('holdsAnyRole("system_owner")');
    expect(page).toContain('rpc("soft_delete_lead"');
    expect(page).toContain('"حذف العميل المحتمل"');
  });
});
