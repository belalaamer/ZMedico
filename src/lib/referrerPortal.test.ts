import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  doctorDisplayName,
  filterReferrerCases,
  goalProgressPercent,
  isMissingReferrerPortalError,
  isReferrerAccessDenied,
  packageBalanceState,
  scopeReferrerCases,
  totalUnreadNotes,
  validateNoteBody,
  validatePasswordChange,
  validateReferringDoctorInput,
  type ReferrerCaseSummary,
  type ReferrerGoal,
  type ReferrerPackage,
} from "./referrerPortal";

// Referrer portal phase 1. All data synthetic.
// Core rules under test: the doctor only ever sees their own referred
// cases (defensive scoping + SQL access-denied contract), package
// balance carries no price, invoices never appear, notes are validated
// and append-only, and the migration keeps the external identity off
// direct table access entirely.

const summary = (over: Partial<ReferrerCaseSummary> = {}): ReferrerCaseSummary => ({
  referral_id: "ref-1",
  referral_status: "active",
  referred_on: "2026-12-20",
  referral_reason: "ألم أسفل الظهر",
  patient: {
    id: "patient-1",
    patient_code: 101,
    first_name_ar: "مريض",
    last_name_ar: "تجريبي",
    first_name_en: "Demo",
    last_name_en: "Patient",
  },
  active_case_status: "active",
  diagnosis: "شد عضلي",
  sessions_done: 3,
  last_pain_level: 2,
  next_appointment_at: "2026-12-28T16:00:00Z",
  unread_notes: 1,
  ...over,
});

describe("referrer case scoping and filtering", () => {
  it("drops malformed rows that cannot be attributed to a referral", () => {
    const rows = [summary(), { patient: { id: "x" } }, null, "junk", summary({ referral_id: "ref-2" })];
    expect(scopeReferrerCases(rows).map((c) => c.referral_id)).toEqual(["ref-1", "ref-2"]);
    expect(scopeReferrerCases(null)).toEqual([]);
    expect(scopeReferrerCases({})).toEqual([]);
  });

  it("filters by referral status and searches name, code and diagnosis", () => {
    const cases = [
      summary(),
      summary({ referral_id: "ref-2", referral_status: "ended", diagnosis: "غضروف" }),
    ];
    expect(filterReferrerCases(cases, "active", "", "ar")).toHaveLength(1);
    expect(filterReferrerCases(cases, "ended", "", "ar")).toHaveLength(1);
    expect(filterReferrerCases(cases, "all", "101", "ar")).toHaveLength(2);
    expect(filterReferrerCases(cases, "all", "غضروف", "ar")).toHaveLength(1);
    expect(filterReferrerCases(cases, "all", "demo", "ar")).toHaveLength(2);
    expect(filterReferrerCases(cases, "all", "مش موجود", "ar")).toHaveLength(0);
  });

  it("counts unread team notes across cases, never negative", () => {
    expect(totalUnreadNotes([summary(), summary({ unread_notes: 2 }), summary({ unread_notes: -5 })])).toBe(3);
  });
});

describe("goal progress", () => {
  const goal = (over: Partial<ReferrerGoal> = {}): ReferrerGoal => ({
    id: "g-1", kind: "pain", label_ar: "الألم", label_en: "Pain", unit: "/10",
    baseline_value: 6, target_value: 2, target_date: null, status: "active",
    measurements: [
      { measured_at: "2026-12-20", value: 6, note: null },
      { measured_at: "2026-12-24", value: 4, note: null },
    ],
    ...over,
  });

  it("computes progress from the latest measurement", () => {
    expect(goalProgressPercent(goal())).toBe(50);
    expect(goalProgressPercent(goal({
      measurements: [{ measured_at: "2026-12-24", value: 2, note: null }],
    }))).toBe(100);
  });

  it("caps overshoot at 100 and shows regression honestly negative", () => {
    expect(goalProgressPercent(goal({
      measurements: [{ measured_at: "2026-12-24", value: 0, note: null }],
    }))).toBe(100);
    expect(goalProgressPercent(goal({
      measurements: [{ measured_at: "2026-12-24", value: 8, note: null }],
    }))).toBe(-50);
  });

  it("returns null without measurements", () => {
    expect(goalProgressPercent(goal({ measurements: [] }))).toBeNull();
  });
});

describe("notes and doctor input validation", () => {
  it("rejects empty and over-long notes", () => {
    expect(validateNoteBody("  ")).toBe("empty");
    expect(validateNoteBody("x".repeat(4001))).toBe("too_long");
    expect(validateNoteBody("ركز على تمارين الثبات")).toBeNull();
  });

  it("requires a doctor name and a sane email when present", () => {
    expect(validateReferringDoctorInput({ name_ar: "", name_en: "", email: "" })).toBe("name_required");
    expect(validateReferringDoctorInput({ name_ar: "دكتور تجريبي", name_en: "", email: "bad" })).toBe("email_invalid");
    expect(validateReferringDoctorInput({ name_ar: "دكتور تجريبي", name_en: "", email: "demo@example.com" })).toBeNull();
    expect(validateReferringDoctorInput({ name_ar: "", name_en: "Demo Doctor", email: "" })).toBeNull();
  });
});

describe("self-service password change", () => {
  it("requires the current password and a strong, confirmed, different new one", () => {
    expect(validatePasswordChange({ current: "", next: "Newpass123", confirm: "Newpass123" })).toBe("current_required");
    expect(validatePasswordChange({ current: "Old12345", next: "Ab1", confirm: "Ab1" })).toBe("too_short");
    expect(validatePasswordChange({ current: "Old12345", next: "onlyletters", confirm: "onlyletters" })).toBe("needs_letter_and_number");
    expect(validatePasswordChange({ current: "Old12345", next: "12345678", confirm: "12345678" })).toBe("needs_letter_and_number");
    expect(validatePasswordChange({ current: "Old12345", next: "Newpass123", confirm: "Newpass124" })).toBe("confirm_mismatch");
    expect(validatePasswordChange({ current: "Same1234", next: "Same1234", confirm: "Same1234" })).toBe("same_as_current");
    expect(validatePasswordChange({ current: "Old12345", next: "Newpass123", confirm: "Newpass123" })).toBeNull();
  });
});

describe("package balance display", () => {
  const pkg = (over: Partial<ReferrerPackage> = {}): ReferrerPackage => ({
    id: "pkg-1", name_ar: "باقة 6 جلسات", name_en: "6-session package",
    total_sessions: 6, remaining_sessions: 3,
    starts_on: "2026-12-15", expires_on: "2027-02-13", status: "active",
    ...over,
  });

  it("classifies active, exhausted, expired and cancelled", () => {
    expect(packageBalanceState(pkg(), "2026-12-25")).toBe("active");
    expect(packageBalanceState(pkg({ remaining_sessions: 0 }), "2026-12-25")).toBe("exhausted");
    expect(packageBalanceState(pkg({ expires_on: "2026-12-01" }), "2026-12-25")).toBe("expired");
    expect(packageBalanceState(pkg({ status: "cancelled" }), "2026-12-25")).toBe("cancelled");
  });

  it("carries no price field at all", () => {
    expect(Object.keys(pkg())).not.toContain("price");
  });
});

describe("error classification", () => {
  it("detects the not-set-up-yet state", () => {
    expect(isMissingReferrerPortalError({ code: "42P01", message: "relation does not exist" })).toBe(true);
    expect(isMissingReferrerPortalError({ code: "42883" })).toBe(true);
    expect(isMissingReferrerPortalError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingReferrerPortalError(null)).toBe(false);
  });

  it("detects access denied for another doctor's case", () => {
    expect(isReferrerAccessDenied({ message: "referrer_portal_access_denied" })).toBe(true);
    expect(isReferrerAccessDenied({ message: "network" })).toBe(false);
  });
});

describe("migration contract", () => {
  const sql = readFileSync("supabase/migrations/20261225010000_referrer_portal.sql", "utf8");

  it("creates the four phase tables with RLS and zero anon", () => {
    for (const table of ["referring_doctors", "patient_referrals", "referral_notes", "referrer_portal_audit"]) {
      expect(sql).toContain(`create table public.${table}`);
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`revoke all on public.${table} from anon`);
    }
  });

  it("gives the external doctor no direct table policies; RPCs resolve auth.uid()", () => {
    expect(sql).not.toMatch(/create policy \w+ on public\.(referring_doctors|patient_referrals|referral_notes)[\s\S]{0,200}auth_user_id = auth\.uid\(\)/);
    expect(sql).toContain("where auth_user_id = auth.uid() and status = 'active'");
  });

  it("refuses any case without an active referral link to the caller (negative access)", () => {
    expect(sql).toContain("referrer_portal_access_denied");
    expect(sql).toMatch(/referrer_portal_case[\s\S]*status = 'active'[\s\S]*raise exception 'referrer_portal_access_denied'/);
    expect(sql).toMatch(/referrer_portal_add_note[\s\S]*status = 'active'[\s\S]*raise exception 'referrer_portal_access_denied'/);
  });

  it("never exposes prices or invoices to the referrer", () => {
    const caseFn = sql.slice(sql.indexOf("referrer_portal_case"), sql.indexOf("referrer_portal_add_note"));
    expect(caseFn).not.toContain("invoices");
    expect(caseFn).not.toMatch(/'price'|pkg\.price|tp\.price/);
    expect(caseFn).toContain("remaining_sessions");
  });

  it("keeps notes append-only for authenticated users", () => {
    expect(sql).toContain("grant select on public.referral_notes to authenticated");
    expect(sql).not.toMatch(/grant [^;]*\b(update|delete)\b[^;]*on public\.referral_notes to authenticated/);
  });

  it("guards referral scope across branch and tenant", () => {
    expect(sql).toContain("guard_patient_referral_scope");
    expect(sql).toContain("referral_scope_mismatch");
    expect(sql).toContain("patient_referrals_active_uidx");
  });

  it("compares attendance only with real physio_attendance enum values", () => {
    // Production enum physio_attendance: scheduled, done, missed, cancelled.
    // 'completed'/'attended' do not exist and broke referrer_portal_cases
    // on first open (fixed in production 2026-12-25; repo must not drift).
    expect(sql).toContain("ps.attendance = 'done'");
    expect(sql).not.toMatch(/attendance[^;\n]*'(completed|attended)'/);
  });

  it("sends nothing externally", () => {
    const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").toLowerCase();
    expect(code).not.toContain("whatsapp");
    expect(code).not.toContain("http");
  });
});

describe("doctorDisplayName follows the current language", () => {
  const doctor = { name_ar: "هشام سامي", name_en: "Hesham Samy" };
  it("switches instantly in both directions from the same stored names", () => {
    expect(doctorDisplayName(doctor, "ar")).toBe("هشام سامي");
    expect(doctorDisplayName(doctor, "en")).toBe("Hesham Samy");
    expect(doctorDisplayName(doctor, "ar")).toBe("هشام سامي");
  });
  it("falls back to the other language when one name is missing", () => {
    expect(doctorDisplayName({ name_ar: "هشام سامي", name_en: null }, "en")).toBe("هشام سامي");
    expect(doctorDisplayName({ name_ar: null, name_en: "Hesham Samy" }, "ar")).toBe("Hesham Samy");
  });
});
