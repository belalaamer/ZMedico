import { describe, expect, it } from "vitest";
import { hexToHslParts } from "./tenantBrandingColors";

describe("hexToHslParts", () => {
  it("converts the Blitz Physio website palette to design-token HSL", () => {
    expect(hexToHslParts("#0D1520")?.components).toBe("215 42% 9%");
    expect(hexToHslParts("#155A87")?.components).toBe("204 73% 31%");
    expect(hexToHslParts("#D6A24A")?.components).toBe("38 63% 56%");
  });

  it("rejects anything that is not a six-digit hex colour", () => {
    expect(hexToHslParts("red")).toBeNull();
    expect(hexToHslParts("#fff")).toBeNull();
    expect(hexToHslParts("#12345g")).toBeNull();
  });
});
