// Referrer portal phase 1: external referring doctors follow only their
// own referred cases and exchange documented notes with the clinic team.
//
// Rules (Belal, 2026-12-25): package balance is shown with no prices;
// invoices/prices never appear; no mandatory patient-consent checkbox;
// nothing is sent externally. The database enforces scoping through
// SECURITY DEFINER RPCs (the doctor has no direct table access); this
// module adds the defensive UI-side filtering and display logic.

export type ReferrerDoctor = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name_ar: string | null;
  name_en: string | null;
  specialty_ar: string | null;
  specialty_en: string | null;
  clinic_name: string | null;
  phone: string | null;
  email: string | null;
  status: "active" | "suspended";
  auth_user_id: string | null;
  must_change_password: boolean;
  last_seen_at: string | null;
  created_at: string;
};

export type ReferrerCaseSummary = {
  referral_id: string;
  referral_status: "active" | "ended";
  referred_on: string;
  referral_reason: string | null;
  patient: {
    id: string;
    patient_code: number | null;
    first_name_ar: string | null;
    last_name_ar: string | null;
    first_name_en: string | null;
    last_name_en: string | null;
  };
  active_case_status: string | null;
  diagnosis: string | null;
  sessions_done: number;
  last_pain_level: number | null;
  next_appointment_at: string | null;
  unread_notes: number;
};

export type ReferralNote = {
  id: string;
  author_kind: "referrer" | "staff";
  author_name: string | null;
  body: string;
  created_at: string;
};

export type ReferrerGoal = {
  id: string;
  kind: "pain" | "rom" | "strength";
  label_ar: string | null;
  label_en: string | null;
  unit: string;
  baseline_value: number;
  target_value: number;
  target_date: string | null;
  status: string;
  measurements: Array<{ measured_at: string; value: number; note: string | null }>;
};

export type ReferrerPackage = {
  id: string;
  name_ar: string | null;
  name_en: string | null;
  total_sessions: number;
  remaining_sessions: number;
  starts_on: string;
  expires_on: string;
  status: string;
};

export function isMissingReferrerPortalError(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "42P01" || e.code === "42703" || e.code === "42883" || e.code === "PGRST202" || e.code === "PGRST205") return true;
  return /referring_doctors|patient_referrals|referral_notes|referrer_portal/.test(e.message ?? "")
    && /does not exist|not find|schema cache/.test(e.message ?? "");
}

export function isReferrerAccessDenied(error: unknown): boolean {
  const e = error as { message?: string } | null;
  return (e?.message ?? "").includes("referrer_portal_access_denied");
}

export function doctorDisplayName(
  doctor: Pick<ReferrerDoctor, "name_ar" | "name_en">,
  lang: "ar" | "en",
): string {
  return (lang === "ar" ? doctor.name_ar || doctor.name_en : doctor.name_en || doctor.name_ar) ?? "";
}

export function patientDisplayName(
  patient: ReferrerCaseSummary["patient"],
  lang: "ar" | "en",
): string {
  const parts = lang === "ar"
    ? [patient.first_name_ar || patient.first_name_en, patient.last_name_ar || patient.last_name_en]
    : [patient.first_name_en || patient.first_name_ar, patient.last_name_en || patient.last_name_ar];
  return parts.filter(Boolean).join(" ");
}

/**
 * Defensive scope: the RPC already returns only the calling doctor's
 * referrals, but the UI drops anything malformed rather than rendering
 * a row it cannot attribute to a referral.
 */
export function scopeReferrerCases(rows: unknown): ReferrerCaseSummary[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row): row is ReferrerCaseSummary => {
    const r = row as Partial<ReferrerCaseSummary> | null;
    return Boolean(r && typeof r.referral_id === "string" && r.patient && typeof r.patient.id === "string");
  });
}

export type ReferrerCaseFilter = "active" | "ended" | "all";

export function filterReferrerCases(
  cases: ReferrerCaseSummary[],
  filter: ReferrerCaseFilter,
  search: string,
  lang: "ar" | "en",
): ReferrerCaseSummary[] {
  const q = search.trim().toLowerCase();
  return cases.filter((c) => {
    if (filter !== "all" && c.referral_status !== filter) return false;
    if (!q) return true;
    const haystack = [
      patientDisplayName(c.patient, lang),
      patientDisplayName(c.patient, lang === "ar" ? "en" : "ar"),
      c.patient.patient_code != null ? String(c.patient.patient_code) : "",
      c.diagnosis ?? "",
    ].join(" ").toLowerCase();
    return haystack.includes(q);
  });
}

export function totalUnreadNotes(cases: ReferrerCaseSummary[]): number {
  return cases.reduce((sum, c) => sum + Math.max(0, c.unread_notes || 0), 0);
}

/** Progress toward target from the latest measurement; honest negatives. */
export function goalProgressPercent(goal: ReferrerGoal): number | null {
  const latest = goal.measurements.length
    ? goal.measurements[goal.measurements.length - 1].value
    : null;
  if (latest == null) return null;
  const span = goal.target_value - goal.baseline_value;
  if (span === 0) return latest === goal.target_value ? 100 : 0;
  const pct = ((latest - goal.baseline_value) / span) * 100;
  return Math.min(100, Math.round(pct));
}

export function validateNoteBody(body: string): "empty" | "too_long" | null {
  if (!body.trim()) return "empty";
  if (body.length > 4000) return "too_long";
  return null;
}

/** Display state for a package balance. Never carries a price. */
export function packageBalanceState(
  pkg: ReferrerPackage,
  todayIso: string,
): "active" | "exhausted" | "expired" | "cancelled" {
  if (pkg.status === "cancelled") return "cancelled";
  if (pkg.remaining_sessions <= 0) return "exhausted";
  if (pkg.expires_on < todayIso) return "expired";
  return "active";
}

export type PasswordChangeError =
  | "current_required"
  | "too_short"
  | "needs_letter_and_number"
  | "confirm_mismatch"
  | "same_as_current";

/** Self-service password change inside the partners portal. */
export function validatePasswordChange(input: {
  current: string;
  next: string;
  confirm: string;
}): PasswordChangeError | null {
  if (!input.current) return "current_required";
  if (input.next.length < 8) return "too_short";
  if (!/[A-Za-z]/.test(input.next) || !/[0-9]/.test(input.next)) return "needs_letter_and_number";
  if (input.next !== input.confirm) return "confirm_mismatch";
  if (input.next === input.current) return "same_as_current";
  return null;
}

export function validateReferringDoctorInput(input: {
  name_ar: string;
  name_en: string;
  email: string;
}): "name_required" | "email_invalid" | null {
  if (!input.name_ar.trim() && !input.name_en.trim()) return "name_required";
  const email = input.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "email_invalid";
  return null;
}
