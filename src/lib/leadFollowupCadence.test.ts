import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261209193929_lead_followup_cadence.sql", "utf8");

describe("lead follow-up cadence migration", () => {
  it("closes the answered task before writing the next one", () => {
    expect(sql).toContain("set status = 'completed'");
    expect(sql).toContain("and status = 'pending'");
  });

  it("uses the 1/3/7/14 day ladder and a 12-hour booking confirmation", () => {
    expect(sql).toContain("interval '1 day'");
    expect(sql).toContain("interval '3 days'");
    expect(sql).toContain("interval '7 days'");
    expect(sql).toContain("interval '14 days'");
    expect(sql).toContain("interval '12 hours'");
  });

  it("replaces the old LEAST() behaviour so a completed call stops being overdue", () => {
    expect(sql).toContain("set next_followup_at = v_due");
  });

  it("adds a distinct tentative-booking stage and clears the date on a lost lead", () => {
    expect(sql).toContain("'tentative-booking'");
    expect(sql).toContain("set next_followup_at = null");
  });
});
