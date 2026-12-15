import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  consumptionDecision,
  daysUntilExpiry,
  expiryDateFor,
  filterPackageAlerts,
  isMissingSessionPackagesError,
  packageAlerts,
  packageDerivedStatus,
  packageRemaining,
  packageUsed,
  scopePatientPackages,
  validateDefinitionInput,
  type PatientSessionPackage,
  type SessionPackageConsumption,
} from "./sessionPackages";

// Session packages phase. All data synthetic.
// Core rules under test: consumption exactly once per executed session,
// cancellation/no-show never deduct by default, zero balance and expiry
// never go negative, alerts are display-only classifications, tenant /
// branch / patient scoping drops foreign rows, and the migration SQL
// carries the same contract (ledger, partial unique indexes, triggers,
// RLS, no anon, no external sending).

const pkg = (over: Partial<PatientSessionPackage> = {}): PatientSessionPackage => ({
  id: "pkg-1",
  tenant_id: "tenant-1",
  branch_id: "branch-1",
  patient_id: "patient-1",
  definition_id: "def-1",
  treatment_plan_id: null,
  invoice_id: null,
  name_ar: "باقة 6 جلسات",
  name_en: "6-session package",
  total_sessions: 6,
  price: 3600,
  starts_on: "2026-12-15",
  expires_on: "2027-01-13",
  status: "active",
  ...over,
});

const entry = (over: Partial<SessionPackageConsumption> = {}): SessionPackageConsumption => ({
  id: "c-1",
  patient_package_id: "pkg-1",
  appointment_id: "appt-1",
  treatment_session_id: null,
  kind: "consumption",
  delta: -1,
  reason: null,
  reversed_at: null,
  created_at: "2026-12-15T10:00:00Z",
  ...over,
});

describe("balance from the ledger", () => {
  it("deducts exactly one session per executed visit", () => {
    expect(packageRemaining(pkg(), [entry()])).toBe(5);
    expect(packageUsed(pkg(), [entry()])).toBe(1);
  });

  it("a documented reversal gives the session back", () => {
    const rows = [
      entry({ reversed_at: "2026-12-16T10:00:00Z" }),
      entry({ id: "c-2", kind: "reversal", delta: 1, reason: "اتسجلت بالغلط" }),
    ];
    expect(packageRemaining(pkg(), rows)).toBe(6);
  });

  it("uncovered completions never drive the balance negative", () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => entry({ id: `c-${i}`, appointment_id: `a-${i}` })),
      entry({ id: "c-x", appointment_id: "a-x", kind: "uncovered_completion", delta: 0, reason: "package_exhausted" }),
    ];
    expect(packageRemaining(pkg(), rows)).toBe(0);
    expect(packageUsed(pkg(), rows)).toBe(6);
  });

  it("ignores ledger rows of other packages", () => {
    expect(packageRemaining(pkg(), [entry({ patient_package_id: "pkg-2" })])).toBe(6);
  });
});

describe("consumption decision", () => {
  const base = { hasActiveCharge: false, remaining: 5, expired: false, packageCancelled: false };

  it("charges once when a linked session is completed", () => {
    expect(consumptionDecision({ ...base, oldStatus: "in_progress", newStatus: "completed" })).toBe("charge");
    expect(consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "completed" })).toBe("charge");
  });

  it("never double-charges when status changes and returns", () => {
    // completed -> scheduled keeps the active charge; completing again sees it.
    expect(
      consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "completed", hasActiveCharge: true }),
    ).toBe("none");
    expect(consumptionDecision({ ...base, oldStatus: "completed", newStatus: "completed" })).toBe("none");
    expect(consumptionDecision({ ...base, oldStatus: "completed", newStatus: "scheduled", hasActiveCharge: true })).toBe("none");
  });

  it("cancellation and no-show never deduct by default", () => {
    expect(consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "cancelled" })).toBe("none");
    expect(consumptionDecision({ ...base, oldStatus: "confirmed", newStatus: "no_show" })).toBe("none");
    expect(consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "departed" })).toBe("none");
  });

  it("cancelling or no-showing after a charge auto-reverses it", () => {
    expect(
      consumptionDecision({ ...base, oldStatus: "completed", newStatus: "cancelled", hasActiveCharge: true }),
    ).toBe("auto_reverse");
    expect(
      consumptionDecision({ ...base, oldStatus: "completed", newStatus: "no_show", hasActiveCharge: true }),
    ).toBe("auto_reverse");
  });

  it("zero balance, expiry and cancelled packages record uncovered, not negative", () => {
    expect(consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "completed", remaining: 0 })).toBe("uncovered");
    expect(consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "completed", expired: true })).toBe("uncovered");
    expect(
      consumptionDecision({ ...base, oldStatus: "scheduled", newStatus: "completed", packageCancelled: true }),
    ).toBe("uncovered");
  });
});

describe("expiry and alerts (display only)", () => {
  it("validity days count usable days including the start day", () => {
    expect(expiryDateFor("2026-12-15", 30)).toBe("2027-01-13");
    expect(expiryDateFor("2026-12-15", 1)).toBe("2026-12-15");
  });

  it("days until expiry is negative only after the last usable day", () => {
    expect(daysUntilExpiry("2027-01-13", "2027-01-13")).toBe(0);
    expect(daysUntilExpiry("2027-01-13", "2027-01-14")).toBe(-1);
  });

  it("classifies low balance, expiring soon, expired and exhausted", () => {
    expect(packageAlerts(pkg(), 2, "2026-12-20")).toEqual(["low_balance"]);
    expect(packageAlerts(pkg(), 5, "2027-01-10")).toEqual(["expiring_soon"]);
    expect(packageAlerts(pkg(), 5, "2027-01-14")).toEqual(["expired"]);
    expect(packageAlerts(pkg(), 0, "2026-12-20")).toEqual(["exhausted"]);
    expect(packageAlerts(pkg(), 5, "2026-12-20")).toEqual([]);
    expect(packageAlerts(pkg({ status: "cancelled" }), 1, "2027-01-14")).toEqual([]);
    // Low and expiring can apply together.
    expect(packageAlerts(pkg(), 1, "2027-01-12")).toEqual(["low_balance", "expiring_soon"]);
  });

  it("derived status prefers expired, then exhausted", () => {
    expect(packageDerivedStatus(pkg(), 3, "2027-01-14")).toBe("expired");
    expect(packageDerivedStatus(pkg(), 0, "2027-01-14")).toBe("exhausted");
    expect(packageDerivedStatus(pkg(), 5, "2026-12-20")).toBe("active");
    expect(packageDerivedStatus(pkg({ status: "cancelled" }), 5, "2026-12-20")).toBe("cancelled");
  });

  it("alert list filters by kind and drops healthy packages", () => {
    const rows = [
      { pkg: pkg({ id: "a" }), remaining: 1, alerts: packageAlerts(pkg(), 1, "2026-12-20") },
      { pkg: pkg({ id: "b" }), remaining: 5, alerts: packageAlerts(pkg(), 5, "2027-01-14") },
      { pkg: pkg({ id: "c" }), remaining: 5, alerts: packageAlerts(pkg(), 5, "2026-12-20") },
    ];
    expect(filterPackageAlerts(rows, "all").map((r) => r.pkg.id)).toEqual(["a", "b"]);
    expect(filterPackageAlerts(rows, "low_balance").map((r) => r.pkg.id)).toEqual(["a"]);
    expect(filterPackageAlerts(rows, "expired").map((r) => r.pkg.id)).toEqual(["b"]);
    expect(filterPackageAlerts(rows, "exhausted")).toEqual([]);
  });
});

describe("scoping and validation", () => {
  it("tenant/branch/patient scoping drops foreign rows", () => {
    const rows = [
      pkg(),
      pkg({ id: "x", tenant_id: "tenant-2" }),
      pkg({ id: "y", branch_id: "branch-2" }),
      pkg({ id: "z", patient_id: "patient-2" }),
    ];
    expect(
      scopePatientPackages(rows, { tenantId: "tenant-1", branchId: "branch-1", patientId: "patient-1" }).map((r) => r.id),
    ).toEqual(["pkg-1"]);
  });

  it("definition input validation mirrors the table checks", () => {
    const ok = { nameAr: "باقة", nameEn: "", totalSessions: 6, price: 3600, validityDays: 30 };
    expect(validateDefinitionInput(ok)).toBeNull();
    expect(validateDefinitionInput({ ...ok, nameAr: " ", nameEn: "" })).toBe("name_required");
    expect(validateDefinitionInput({ ...ok, totalSessions: 0 })).toBe("total_sessions_invalid");
    expect(validateDefinitionInput({ ...ok, totalSessions: 201 })).toBe("total_sessions_invalid");
    expect(validateDefinitionInput({ ...ok, price: -1 })).toBe("price_invalid");
    expect(validateDefinitionInput({ ...ok, validityDays: 0 })).toBe("validity_days_invalid");
  });

  it("missing-migration errors are recognised for the not-set-up state", () => {
    expect(isMissingSessionPackagesError({ code: "42P01", message: "relation does not exist" })).toBe(true);
    expect(isMissingSessionPackagesError({ code: "PGRST205", message: "schema cache" })).toBe(true);
    expect(
      isMissingSessionPackagesError({
        message: "Could not find the table 'public.patient_session_packages' in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingSessionPackagesError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingSessionPackagesError(null)).toBe(false);
  });
});

describe("migration SQL contract", () => {
  const sql = readFileSync("supabase/migrations/20261215110000_session_packages.sql", "utf8");

  it("is additive: new tables plus one nullable appointment column", () => {
    expect(sql).toContain("create table public.session_package_definitions");
    expect(sql).toContain("create table public.patient_session_packages");
    expect(sql).toContain("create table public.session_package_consumptions");
    expect(sql).toContain("add column session_package_id uuid");
    expect(sql).not.toMatch(/drop table|drop column|alter table public\.invoices|alter table public\.treatment_plans/i);
  });

  it("guarantees one active charge per appointment and per treatment session", () => {
    expect(sql).toContain("session_package_consumptions_active_appointment_uidx");
    expect(sql).toContain("session_package_consumptions_active_session_uidx");
    expect(sql).toContain("and reversed_at is null");
  });

  it("consumes only on completion and auto-reverses on cancel/no-show", () => {
    expect(sql).toContain("trg_consume_session_package_appointment_update");
    expect(sql).toContain("after update of status on public.appointments");
    expect(sql).toContain("trg_consume_session_package_session_update");
    expect(sql).toContain("auto_reverse_appointment_");
    expect(sql).toContain("'uncovered_completion'");
    // departed never appears as a consuming status.
    expect(sql).not.toContain("new.status::text = 'departed'");
  });

  it("documented overrides require a reason and a permission", () => {
    expect(sql).toContain("charge_no_show_session_package");
    expect(sql).toContain("reverse_session_package_consumption");
    expect(sql).toContain("session_package_reason_required");
    expect(sql).toContain("has_permission(auth.uid(), 'appointments.edit')");
    expect(sql).toContain("has_permission(auth.uid(), 'invoices.create')");
    expect(sql).toContain("has_permission(auth.uid(), 'invoices.edit')");
  });

  it("tenant isolation: RLS, no anon, no direct client writes", () => {
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("user_has_tenant_access(tenant_id)");
    expect(sql).toContain("user_has_branch_access(branch_id)");
    expect(sql).toContain("revoke all on public.patient_session_packages from anon");
    expect(sql).toContain("revoke insert, update, delete on public.session_package_consumptions from authenticated");
    expect(sql).not.toMatch(/grant .* to anon/i);
  });

  it("sends nothing externally", () => {
    expect(sql.toLowerCase()).not.toContain("pg_net");
    expect(sql.toLowerCase()).not.toContain("http_post");
  });
});
