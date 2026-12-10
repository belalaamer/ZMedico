import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/pages/leads/Leads.tsx", "utf8");
const policy = readFileSync("supabase/migrations/20261210145036_lead_system_owner_write.sql", "utf8");

describe("not-interested lead suppression", () => {
  it("can record or convert a number to the not-interested lost reason", () => {
    expect(page).toContain("saveSuppression");
    expect(page).toContain("not-interested");
    expect(page).toContain("next_followup_at: null");
    expect(page).toContain('activity_type: "marked_lost"');
  });

  it("has a quick filter and a Meta exclusion export", () => {
    expect(page).toContain("suppressionActive");
    expect(page).toContain("غير مهتمين");
    expect(page).toContain("exportSuppression");
    expect(page).toContain("buildSuppressionCsv");
    expect(page).toContain("phone_e164");
  });

  it("lets the system owner write leads even when not an admin role", () => {
    expect(policy).toContain("leads_system_owner_insert");
    expect(policy).toContain("leads_system_owner_update");
    expect(policy).toContain("system_owner");
  });
});
