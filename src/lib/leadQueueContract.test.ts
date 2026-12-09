import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leadsPage = readFileSync("src/pages/leads/Leads.tsx", "utf8");
const leadDetail = readFileSync("src/pages/leads/LeadDetail.tsx", "utf8");

describe("lead follow-up desk wiring", () => {
  it("builds the daily queue from the shared cadence helper", () => {
    expect(leadsPage).toContain("queueLeads(");
    expect(leadsPage).toContain("queueTabFor(");
    expect(leadsPage).toContain("outcomePlan(");
    expect(leadsPage).toContain("hasNoNextStep");
  });

  it("no longer marks a task done without a next step", () => {
    expect(leadsPage).not.toContain("markFollowupDone");
    expect(leadsPage).toContain("تسجيل النتيجة وجدولة الخطوة القادمة");
  });

  it("lets the database trigger own manual follow-up scheduling", () => {
    expect(leadDetail).toContain("next_followup_at: due");
    expect(leadDetail).not.toContain('from("lead_followups").insert');
  });
});
