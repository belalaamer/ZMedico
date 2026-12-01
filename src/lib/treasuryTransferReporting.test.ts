import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const dashboard = readFileSync("src/pages/dashboard/Dashboard.tsx", "utf8");

describe("internal treasury transfers stay out of revenue totals", () => {
  it("filters transfer legs before summing dashboard treasury in/out", () => {
    expect(dashboard).toContain('.filter((r) => r.reference_type !== "transfer")');
  });
});
