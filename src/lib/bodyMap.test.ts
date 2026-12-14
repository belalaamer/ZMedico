import { describe, expect, it } from "vitest";
import {
  BODY_REGIONS,
  bodyMapMemoryFact,
  isMissingBodyMapTableError,
  procedureHistory,
  regionByKey,
  scopeProcedures,
  serviceLabel,
  treatedRegionKeys,
  validateProcedureInput,
  type BodyMapProcedure,
} from "./bodyMap";

// Body-map phase. All data synthetic.
const proc = (over: Partial<BodyMapProcedure> = {}): BodyMapProcedure => ({
  id: "proc-1",
  tenant_id: "tenant-a",
  branch_id: "branch-1",
  patient_id: "patient-1",
  treatment_plan_id: null,
  treatment_session_id: null,
  region_key: "back_lower",
  view: "back",
  service: "cupping",
  quantity: 5,
  comment: null,
  display_price: 1000,
  procedure_date: "2026-12-14",
  created_at: "2026-12-14T10:00:00Z",
  ...over,
});

describe("body regions", () => {
  it("has front and back regions with unique keys and Arabic names", () => {
    const keys = BODY_REGIONS.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(BODY_REGIONS.some((r) => r.view === "front")).toBe(true);
    expect(BODY_REGIONS.some((r) => r.view === "back")).toBe(true);
    for (const region of BODY_REGIONS) {
      expect(region.name_ar.length).toBeGreaterThan(0);
      expect(region.key.startsWith(region.view)).toBe(true);
    }
  });

  it("names the patient's own side on the front view", () => {
    // Screen-left on front is the patient's right.
    const rightShoulder = regionByKey("front_shoulder_r");
    expect(rightShoulder?.name_ar).toContain("الأيمن");
    if (rightShoulder?.shape.type === "ellipse") {
      expect(rightShoulder.shape.cx).toBeLessThan(100);
    }
    // Screen-left on back is the patient's left.
    const leftShoulderBack = regionByKey("back_shoulder_l");
    expect(leftShoulderBack?.name_ar).toContain("الأيسر");
    if (leftShoulderBack?.shape.type === "ellipse") {
      expect(leftShoulderBack.shape.cx).toBeLessThan(100);
    }
  });

  it("covers cupping staples: neck, shoulders, upper and lower back", () => {
    for (const key of ["back_neck", "back_shoulder_r", "back_shoulder_l", "back_upper_r", "back_upper_l", "back_lower"]) {
      expect(regionByKey(key)).not.toBeNull();
    }
    expect(regionByKey("nope")).toBeNull();
  });
});

describe("procedure recording rules", () => {
  it("accepts a valid cupping procedure with quantity and display price", () => {
    expect(validateProcedureInput({
      region_key: "back_lower", service: "cupping", quantity: 7, display_price: 1000,
    })).toBe(true);
    expect(validateProcedureInput({
      region_key: "front_knee_r", service: "physio", quantity: null, display_price: null,
    })).toBe(true);
  });

  it("rejects unknown region/service and out-of-range numbers", () => {
    expect(validateProcedureInput({ region_key: "x", service: "cupping" })).toBe(false);
    expect(validateProcedureInput({ region_key: "back_lower", service: "laser" })).toBe(false);
    expect(validateProcedureInput({ region_key: "back_lower", service: "cupping", quantity: 0 })).toBe(false);
    expect(validateProcedureInput({ region_key: "back_lower", service: "cupping", quantity: 101 })).toBe(false);
    expect(validateProcedureInput({ region_key: "back_lower", service: "cupping", display_price: -5 })).toBe(false);
  });

  it("labels services in Arabic and never renders a raw unknown enum", () => {
    expect(serviceLabel("cupping", true)).toBe("حجامة");
    expect(serviceLabel("recovery", true)).toBe("ريكفري");
    expect(serviceLabel("whatever", true)).toBe("خدمة غير معروفة");
  });
});

describe("history and marking", () => {
  const rows = [
    proc({ id: "a", region_key: "back_lower", procedure_date: "2026-12-01", created_at: "2026-12-01T09:00:00Z" }),
    proc({ id: "b", region_key: "back_neck", procedure_date: "2026-12-10", created_at: "2026-12-10T09:00:00Z" }),
    proc({ id: "c", region_key: "back_lower", procedure_date: "2026-12-14", created_at: "2026-12-14T09:00:00Z" }),
  ];

  it("marks every treated region", () => {
    expect([...treatedRegionKeys(rows)].sort()).toEqual(["back_lower", "back_neck"]);
    expect(treatedRegionKeys([]).size).toBe(0);
  });

  it("returns newest-first history for the patient and per region", () => {
    expect(procedureHistory(rows).map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(procedureHistory(rows, "back_lower").map((r) => r.id)).toEqual(["c", "a"]);
    expect(procedureHistory(rows, "front_knee_r")).toEqual([]);
  });
});

describe("tenant isolation and missing table", () => {
  it("drops foreign-tenant and foreign-patient rows before render", () => {
    const rows = [
      proc({ id: "mine" }),
      proc({ id: "other-tenant", tenant_id: "tenant-b" }),
      proc({ id: "other-patient", patient_id: "patient-2" }),
    ];
    expect(scopeProcedures(rows, "tenant-a", "patient-1").map((r) => r.id)).toEqual(["mine"]);
  });

  it("detects the not-applied-yet table error only for this table", () => {
    expect(isMissingBodyMapTableError({ code: "42P01", message: "relation does not exist" })).toBe(true);
    expect(isMissingBodyMapTableError({ code: "PGRST205", message: "body_map_procedures schema cache" })).toBe(true);
    expect(isMissingBodyMapTableError({
      message: "Could not find the table 'public.body_map_procedures' in the schema cache",
    })).toBe(true);
    expect(isMissingBodyMapTableError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingBodyMapTableError(null)).toBe(false);
  });
});

describe("memory fact (prepare-only)", () => {
  it("builds an Arabic fact with service, region, date and quantity", () => {
    const fact = bodyMapMemoryFact(proc());
    expect(fact.fact).toContain("حجامة");
    expect(fact.fact).toContain("أسفل الضهر");
    expect(fact.fact).toContain("2026-12-14");
    expect(fact.fact).toContain("5");
    expect(fact.category).toBe("progress");
  });
});
