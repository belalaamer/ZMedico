import { describe, expect, it } from "vitest";
import { buildSuppressionCsv, toE164 } from "./leadSuppression";

describe("lead suppression export", () => {
  it("normalizes Egyptian numbers for Meta", () => {
    expect(toE164("01012345678")).toBe("+201012345678");
    expect(toE164("+20 101 234 5678")).toBe("+201012345678");
    expect(toE164("00201012345678")).toBe("+201012345678");
    expect(toE164("201012345678")).toBe("+201012345678");
    expect(toE164("")).toBe("");
  });

  it("writes a phone column and an E.164 column", () => {
    const csv = buildSuppressionCsv([
      { phone: "01012345678", phone_normalized: "201012345678", full_name: "Mona", source: "manual", campaign_name: null, lost_notes: "price, later", created_at: "2026-12-10" },
    ], "غير مهتم");
    const [header, row] = csv.split("\n");
    expect(header).toBe("phone,phone_e164,name,source,campaign,reason,notes,added_at");
    expect(row).toContain("01012345678,+201012345678,Mona,manual,,");
    expect(row).toContain('"price, later"');
    expect(row).toContain("غير مهتم");
  });

  it("escapes quotes and newlines", () => {
    const csv = buildSuppressionCsv([{ phone: "0100", full_name: 'A "quote"\nname' }], "not interested");
    expect(csv).toContain('"A ""quote""\nname"');
  });
});
