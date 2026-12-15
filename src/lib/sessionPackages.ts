// Session packages with automatic consumption and internal expiry alerts.
//
// Discovery (current schema, verified in code before building):
// - There is no standalone session-package table. `subscription_plans` is
//   the SaaS tenant plan catalogue, coupons are discounts, and the patient
//   wallet is a money balance. None of them is a session balance.
// - The closest existing balance is treatment_plans.total_sessions with
//   treatment_sessions rows (pending / completed / missed / cancelled,
//   optionally linked to an appointment). The grouped-booking phase only
//   warns against that balance; nothing consumes it automatically.
// - appointments is the booking table (scheduled / confirmed / in_progress
//   / completed / cancelled / no_show / departed). Completing a treatment
//   session in the UI syncs its linked appointment to completed, so the
//   appointment transition is the one reliable "session executed" signal.
//   `departed` is ambiguous (left the clinic, not necessarily treated), so
//   it never consumes.
// - invoices carry patient/branch/total/paid_amount and invoice_items of
//   type service/product/procedure. A treatment plan may display a linked
//   invoice (treatment_plans.invoice_id); creating one from the plan only
//   presets the patient. Package billing therefore stays display/link
//   only in this phase: selling a package never creates or edits an
//   invoice, it may optionally link an existing one for documentation.
//
// Rules implemented here and in the migration triggers:
// - Consumption happens only when a linked session is executed
//   (appointment -> completed, or a plan session -> completed when it has
//   no appointment). Exactly once per executed session: completing,
//   reopening and completing again never double-charges, because an
//   active ledger charge for that appointment/session blocks a second.
// - Cancelled / no-show never deduct by default. Reception may charge a
//   no-show explicitly with a documented reason (override RPC), and may
//   reverse any charge with a documented reason. If a charged visit is
//   later cancelled or marked no-show, the charge auto-reverses with a
//   system ledger entry; reopening to scheduled keeps the charge (the
//   session did happen) and re-completing does not charge again.
// - Zero balance or an expired package never goes negative and never
//   blocks the clinical completion: the completion is recorded in the
//   ledger as uncovered (delta 0) so it is visible and auditable.
// - Alerts are display-only inside the system (low balance, expiring
//   soon, expired, exhausted). Nothing is sent anywhere: no WhatsApp, no
//   external message of any kind in this phase.

import { localDateOnly } from "./localDate";

export const LOW_BALANCE_THRESHOLD = 2;
export const EXPIRING_SOON_DAYS = 7;

export type SessionPackageDefinition = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name_ar: string | null;
  name_en: string | null;
  total_sessions: number;
  price: number;
  validity_days: number;
  is_active: boolean;
};

export type PatientSessionPackage = {
  id: string;
  tenant_id: string;
  branch_id: string;
  patient_id: string;
  definition_id: string;
  treatment_plan_id: string | null;
  invoice_id: string | null;
  name_ar: string | null;
  name_en: string | null;
  total_sessions: number;
  price: number;
  starts_on: string; // YYYY-MM-DD
  expires_on: string; // YYYY-MM-DD, last usable day (inclusive)
  status: "active" | "cancelled";
};

export type SessionPackageConsumptionKind =
  | "consumption"
  | "no_show_charge"
  | "uncovered_completion"
  | "reversal";

export type SessionPackageConsumption = {
  id: string;
  patient_package_id: string;
  appointment_id: string | null;
  treatment_session_id: string | null;
  kind: SessionPackageConsumptionKind;
  delta: number; // -1 charge, +1 reversal of a charge, 0 uncovered/reversal-of-uncovered
  reason: string | null;
  reversed_at: string | null;
  reverse_reason?: string | null;
  created_at: string;
};

export type PackageAlertKind = "low_balance" | "expiring_soon" | "expired" | "exhausted";

export type PackageDerivedStatus =
  | "active"
  | "low_balance"
  | "expiring_soon"
  | "expired"
  | "exhausted"
  | "cancelled";

/** Remaining sessions = snapshot total + ledger deltas. Never negative. */
export function packageRemaining(
  pkg: Pick<PatientSessionPackage, "id" | "total_sessions">,
  consumptions: SessionPackageConsumption[],
): number {
  const delta = consumptions
    .filter((c) => c.patient_package_id === pkg.id)
    .reduce((sum, c) => sum + (Number(c.delta) || 0), 0);
  return Math.max(0, pkg.total_sessions + delta);
}

export function packageUsed(
  pkg: Pick<PatientSessionPackage, "id" | "total_sessions">,
  consumptions: SessionPackageConsumption[],
): number {
  return Math.max(0, pkg.total_sessions - packageRemaining(pkg, consumptions));
}

/** Whole days from `today` (YYYY-MM-DD) until expiry; negative = expired. */
export function daysUntilExpiry(expiresOn: string, today: string): number {
  const a = Date.parse(`${expiresOn}T12:00:00Z`);
  const b = Date.parse(`${today}T12:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((a - b) / 86_400_000);
}

export function isExpiredOn(pkg: Pick<PatientSessionPackage, "expires_on">, today: string): boolean {
  return daysUntilExpiry(pkg.expires_on, today) < 0;
}

/**
 * Last usable day for a sale: validity_days counts usable days including
 * the start day, so a 30-day package starting Jan 1 is usable through
 * Jan 30 inclusive.
 */
export function expiryDateFor(startsOn: string, validityDays: number): string {
  // Local-noon anchor: a date-only string parsed bare is UTC midnight and
  // a UTC day read would name the wrong calendar day at the desk.
  const start = new Date(`${startsOn}T12:00:00`);
  start.setDate(start.getDate() + Math.max(1, validityDays) - 1);
  return localDateOnly(start);
}

/** All alert kinds that apply right now (a package can carry several). */
export function packageAlerts(
  pkg: PatientSessionPackage,
  remaining: number,
  today: string,
): PackageAlertKind[] {
  if (pkg.status === "cancelled") return [];
  const alerts: PackageAlertKind[] = [];
  const days = daysUntilExpiry(pkg.expires_on, today);
  if (remaining <= 0) alerts.push("exhausted");
  else if (remaining <= LOW_BALANCE_THRESHOLD) alerts.push("low_balance");
  if (days < 0) {
    if (remaining > 0) alerts.push("expired");
  } else if (days <= EXPIRING_SOON_DAYS && remaining > 0) {
    alerts.push("expiring_soon");
  }
  return alerts;
}

export function packageDerivedStatus(
  pkg: PatientSessionPackage,
  remaining: number,
  today: string,
): PackageDerivedStatus {
  if (pkg.status === "cancelled") return "cancelled";
  const alerts = packageAlerts(pkg, remaining, today);
  if (alerts.includes("expired")) return "expired";
  if (alerts.includes("exhausted")) return "exhausted";
  if (alerts.includes("expiring_soon")) return "expiring_soon";
  if (alerts.includes("low_balance")) return "low_balance";
  return "active";
}

export type PackageAlertRow = {
  pkg: PatientSessionPackage;
  remaining: number;
  alerts: PackageAlertKind[];
};

export function filterPackageAlerts(
  rows: PackageAlertRow[],
  filter: PackageAlertKind | "all",
): PackageAlertRow[] {
  const withAlerts = rows.filter((r) => r.alerts.length > 0);
  if (filter === "all") return withAlerts;
  return withAlerts.filter((r) => r.alerts.includes(filter));
}

/**
 * What the database trigger must do for an appointment status change.
 * Mirrors consume_session_package_on_appointment() in the migration;
 * kept pure so the rule is unit-tested, not only described in SQL.
 */
export type ConsumptionDecision =
  | "charge" // deduct one session
  | "uncovered" // executed but zero balance / expired / cancelled package: ledger delta 0
  | "auto_reverse" // was charged, now cancelled/no-show: give the session back
  | "none";

export function consumptionDecision(input: {
  oldStatus: string;
  newStatus: string;
  hasActiveCharge: boolean;
  remaining: number;
  expired: boolean;
  packageCancelled: boolean;
}): ConsumptionDecision {
  if (input.newStatus === "completed" && input.oldStatus !== "completed") {
    if (input.hasActiveCharge) return "none"; // reopened then re-completed
    if (input.packageCancelled || input.expired || input.remaining <= 0) return "uncovered";
    return "charge";
  }
  if (
    (input.newStatus === "cancelled" || input.newStatus === "no_show") &&
    input.oldStatus !== input.newStatus &&
    input.hasActiveCharge
  ) {
    return "auto_reverse";
  }
  return "none";
}

/** Defensive tenant/branch/patient scoping for rows read in the UI. */
export function scopePatientPackages<T extends PatientSessionPackage>(
  rows: T[],
  scope: { tenantId?: string | null; branchId?: string | null; patientId?: string | null },
): T[] {
  return rows.filter(
    (r) =>
      (!scope.tenantId || r.tenant_id === scope.tenantId) &&
      (!scope.branchId || r.branch_id === scope.branchId) &&
      (!scope.patientId || r.patient_id === scope.patientId),
  );
}

export function validateDefinitionInput(input: {
  nameAr: string;
  nameEn: string;
  totalSessions: number;
  price: number;
  validityDays: number;
}): string | null {
  if (!input.nameAr.trim() && !input.nameEn.trim()) return "name_required";
  if (!Number.isInteger(input.totalSessions) || input.totalSessions < 1 || input.totalSessions > 200)
    return "total_sessions_invalid";
  if (!(input.price >= 0)) return "price_invalid";
  if (!Number.isInteger(input.validityDays) || input.validityDays < 1 || input.validityDays > 1095)
    return "validity_days_invalid";
  return null;
}

/** True when the session-packages migration has not been applied yet. */
export function isMissingSessionPackagesError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "42P01" || e.code === "42703" || e.code === "42883") return true;
  if (e.code === "PGRST202" || e.code === "PGRST205") return true;
  const message = String(e.message ?? "").toLowerCase();
  return (
    (message.includes("session_package") || message.includes("patient_session_packages")) &&
    (message.includes("does not exist") ||
      message.includes("schema cache") ||
      message.includes("could not find"))
  );
}

export function packageDisplayName(
  pkg: Pick<PatientSessionPackage, "name_ar" | "name_en">,
  lang: "ar" | "en",
): string {
  return lang === "ar" ? pkg.name_ar || pkg.name_en || "باقة جلسات" : pkg.name_en || pkg.name_ar || "Session package";
}

export function alertLabel(kind: PackageAlertKind, lang: "ar" | "en"): string {
  const labels: Record<PackageAlertKind, { ar: string; en: string }> = {
    low_balance: { ar: "رصيد قليل", en: "Low balance" },
    expiring_soon: { ar: "قرب الانتهاء", en: "Expiring soon" },
    expired: { ar: "منتهية الصلاحية", en: "Expired" },
    exhausted: { ar: "خلصت الجلسات", en: "No sessions left" },
  };
  return labels[kind][lang];
}
