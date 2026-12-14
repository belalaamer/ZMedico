// Interactive body map inside the patient file: front/back regions the
// doctor taps to record a procedure (cupping / physio / recovery / other)
// per region, with quantity, comment, display-only price, and optional
// link to a treatment plan or session. Treated regions stay marked and a
// chronological history is kept per region and per patient.
//
// Safety contract (same as goals and home exercises):
// - Price is display-only in this phase; invoices and packages are never
//   touched. Nothing is sent anywhere.
// - Tenant isolation is enforced by RLS; scoping helpers are a second,
//   defensive line that drops foreign-tenant rows before render.
// - The table may not exist yet (migration not applied to Production).
//   A missing-table error degrades to "not set up yet", never breaks the
//   patient file.
// - Memory feeding is prepare-only: a procedure yields a ready-to-retain
//   fact, but nothing writes memory while the tenant memory flag is OFF.
// - Region artwork is our own simple SVG shapes, drawn for this system.

export type BodyView = "front" | "back";
export type ProcedureService = "cupping" | "physio" | "recovery" | "manual" | "dry_needling" | "other";

export type BodyRegion = {
  key: string;
  view: BodyView;
  name_ar: string;
  name_en: string;
  /** Clickable shape in a 200x440 viewBox. */
  shape:
    | { type: "ellipse"; cx: number; cy: number; rx: number; ry: number }
    | { type: "rect"; x: number; y: number; w: number; h: number; rx: number };
};

const E = (cx: number, cy: number, rx: number, ry: number) =>
  ({ type: "ellipse" as const, cx, cy, rx, ry });
const R = (x: number, y: number, w: number, h: number, rx = 8) =>
  ({ type: "rect" as const, x, y, w, h, rx });

// Screen-left on the front view is the patient's right side; on the back
// view screen-left is the patient's left. Names always say the patient's
// own side so the record is unambiguous.
export const BODY_REGIONS: BodyRegion[] = [
  // ---- Front ----
  { key: "front_head", view: "front", name_ar: "الرأس والوجه", name_en: "Head & face", shape: E(100, 28, 20, 26) },
  { key: "front_neck", view: "front", name_ar: "الرقبة من الأمام", name_en: "Front neck", shape: R(88, 54, 24, 16, 6) },
  { key: "front_shoulder_r", view: "front", name_ar: "الكتف الأيمن", name_en: "Right shoulder", shape: E(58, 82, 20, 16) },
  { key: "front_shoulder_l", view: "front", name_ar: "الكتف الأيسر", name_en: "Left shoulder", shape: E(142, 82, 20, 16) },
  { key: "front_chest_r", view: "front", name_ar: "الصدر الأيمن", name_en: "Right chest", shape: R(66, 76, 32, 40, 10) },
  { key: "front_chest_l", view: "front", name_ar: "الصدر الأيسر", name_en: "Left chest", shape: R(102, 76, 32, 40, 10) },
  { key: "front_abdomen", view: "front", name_ar: "البطن", name_en: "Abdomen", shape: R(70, 120, 60, 48, 12) },
  { key: "front_pelvis", view: "front", name_ar: "الحوض من الأمام", name_en: "Front pelvis", shape: R(68, 172, 64, 30, 12) },
  { key: "front_upper_arm_r", view: "front", name_ar: "العضد الأيمن", name_en: "Right upper arm", shape: R(30, 96, 24, 52, 11) },
  { key: "front_upper_arm_l", view: "front", name_ar: "العضد الأيسر", name_en: "Left upper arm", shape: R(146, 96, 24, 52, 11) },
  { key: "front_forearm_r", view: "front", name_ar: "الساعد الأيمن", name_en: "Right forearm", shape: R(26, 152, 22, 50, 10) },
  { key: "front_forearm_l", view: "front", name_ar: "الساعد الأيسر", name_en: "Left forearm", shape: R(152, 152, 22, 50, 10) },
  { key: "front_hand_r", view: "front", name_ar: "اليد اليمنى", name_en: "Right hand", shape: E(36, 216, 13, 16) },
  { key: "front_hand_l", view: "front", name_ar: "اليد اليسرى", name_en: "Left hand", shape: E(164, 216, 13, 16) },
  { key: "front_thigh_r", view: "front", name_ar: "الفخذ الأيمن من الأمام", name_en: "Right front thigh", shape: R(64, 206, 32, 66, 14) },
  { key: "front_thigh_l", view: "front", name_ar: "الفخذ الأيسر من الأمام", name_en: "Left front thigh", shape: R(104, 206, 32, 66, 14) },
  { key: "front_knee_r", view: "front", name_ar: "الركبة اليمنى", name_en: "Right knee", shape: E(80, 286, 17, 15) },
  { key: "front_knee_l", view: "front", name_ar: "الركبة اليسرى", name_en: "Left knee", shape: E(120, 286, 17, 15) },
  { key: "front_shin_r", view: "front", name_ar: "الساق اليمنى من الأمام", name_en: "Right shin", shape: R(66, 304, 28, 66, 12) },
  { key: "front_shin_l", view: "front", name_ar: "الساق اليسرى من الأمام", name_en: "Left shin", shape: R(106, 304, 28, 66, 12) },
  { key: "front_foot_r", view: "front", name_ar: "القدم اليمنى", name_en: "Right foot", shape: R(62, 376, 32, 18, 8) },
  { key: "front_foot_l", view: "front", name_ar: "القدم اليسرى", name_en: "Left foot", shape: R(106, 376, 32, 18, 8) },
  // ---- Back ----
  { key: "back_head", view: "back", name_ar: "مؤخرة الرأس", name_en: "Back of head", shape: E(100, 28, 20, 26) },
  { key: "back_neck", view: "back", name_ar: "الرقبة من الخلف", name_en: "Back neck", shape: R(86, 54, 28, 18, 6) },
  { key: "back_shoulder_l", view: "back", name_ar: "الكتف الأيسر من الخلف", name_en: "Left shoulder (back)", shape: E(58, 82, 20, 16) },
  { key: "back_shoulder_r", view: "back", name_ar: "الكتف الأيمن من الخلف", name_en: "Right shoulder (back)", shape: E(142, 82, 20, 16) },
  { key: "back_upper_l", view: "back", name_ar: "أعلى الضهر الأيسر", name_en: "Left upper back", shape: R(64, 76, 34, 46, 10) },
  { key: "back_upper_r", view: "back", name_ar: "أعلى الضهر الأيمن", name_en: "Right upper back", shape: R(102, 76, 34, 46, 10) },
  { key: "back_mid", view: "back", name_ar: "منتصف الضهر", name_en: "Mid back", shape: R(70, 126, 60, 34, 10) },
  { key: "back_lower", view: "back", name_ar: "أسفل الضهر", name_en: "Lower back", shape: R(68, 164, 64, 32, 12) },
  { key: "back_glute_l", view: "back", name_ar: "الأرداف اليسرى", name_en: "Left glute", shape: E(80, 214, 22, 20) },
  { key: "back_glute_r", view: "back", name_ar: "الأرداف اليمنى", name_en: "Right glute", shape: E(120, 214, 22, 20) },
  { key: "back_upper_arm_l", view: "back", name_ar: "العضد الأيسر من الخلف", name_en: "Left upper arm (back)", shape: R(30, 96, 24, 52, 11) },
  { key: "back_upper_arm_r", view: "back", name_ar: "العضد الأيمن من الخلف", name_en: "Right upper arm (back)", shape: R(146, 96, 24, 52, 11) },
  { key: "back_forearm_l", view: "back", name_ar: "الساعد الأيسر من الخلف", name_en: "Left forearm (back)", shape: R(26, 152, 22, 50, 10) },
  { key: "back_forearm_r", view: "back", name_ar: "الساعد الأيمن من الخلف", name_en: "Right forearm (back)", shape: R(152, 152, 22, 50, 10) },
  { key: "back_hand_l", view: "back", name_ar: "اليد اليسرى من الخلف", name_en: "Left hand (back)", shape: E(36, 216, 13, 16) },
  { key: "back_hand_r", view: "back", name_ar: "اليد اليمنى من الخلف", name_en: "Right hand (back)", shape: E(164, 216, 13, 16) },
  { key: "back_hamstring_l", view: "back", name_ar: "الفخذ الأيسر من الخلف", name_en: "Left hamstring", shape: R(64, 238, 32, 58, 14) },
  { key: "back_hamstring_r", view: "back", name_ar: "الفخذ الأيمن من الخلف", name_en: "Right hamstring", shape: R(104, 238, 32, 58, 14) },
  { key: "back_calf_l", view: "back", name_ar: "سمانة الساق اليسرى", name_en: "Left calf", shape: R(66, 304, 28, 66, 12) },
  { key: "back_calf_r", view: "back", name_ar: "سمانة الساق اليمنى", name_en: "Right calf", shape: R(106, 304, 28, 66, 12) },
  { key: "back_heel_l", view: "back", name_ar: "الكعب الأيسر", name_en: "Left heel", shape: R(64, 376, 28, 18, 8) },
  { key: "back_heel_r", view: "back", name_ar: "الكعب الأيمن", name_en: "Right heel", shape: R(108, 376, 28, 18, 8) },
];

export const REGION_KEYS = BODY_REGIONS.map((r) => r.key);

export function regionByKey(key: string): BodyRegion | null {
  return BODY_REGIONS.find((r) => r.key === key) ?? null;
}

export const PROCEDURE_SERVICES: { key: ProcedureService; ar: string; en: string }[] = [
  { key: "cupping", ar: "حجامة", en: "Cupping" },
  { key: "physio", ar: "علاج طبيعي", en: "Physiotherapy" },
  { key: "recovery", ar: "ريكفري", en: "Recovery" },
  { key: "manual", ar: "علاج يدوي", en: "Manual therapy" },
  { key: "dry_needling", ar: "إبر جافة", en: "Dry needling" },
  { key: "other", ar: "أخرى", en: "Other" },
];

export function serviceLabel(service: string, ar: boolean): string {
  const found = PROCEDURE_SERVICES.find((s) => s.key === service);
  if (!found) return ar ? "خدمة غير معروفة" : "Unknown service";
  return ar ? found.ar : found.en;
}

export type BodyMapProcedure = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  patient_id: string;
  treatment_plan_id: string | null;
  treatment_session_id: string | null;
  region_key: string;
  view: BodyView | string;
  service: ProcedureService | string;
  quantity: number | null;
  comment: string | null;
  /** Display-only price; never touches invoices in this phase. */
  display_price: number | null;
  procedure_date: string;
  created_at: string;
};

/** Defensive tenant/patient scoping, same pattern as goals and exercises. */
export function scopeProcedures(
  rows: BodyMapProcedure[],
  tenantId: string | null,
  patientId: string,
): BodyMapProcedure[] {
  return rows.filter(
    (row) => row.patient_id === patientId && (!tenantId || row.tenant_id === tenantId),
  );
}

/** Region keys with at least one recorded procedure (stay marked). */
export function treatedRegionKeys(rows: BodyMapProcedure[]): Set<string> {
  return new Set(rows.map((r) => r.region_key));
}

/** Chronological history, newest first, optionally for one region. */
export function procedureHistory(
  rows: BodyMapProcedure[],
  regionKey?: string | null,
): BodyMapProcedure[] {
  return rows
    .filter((r) => !regionKey || r.region_key === regionKey)
    .slice()
    .sort((a, b) =>
      a.procedure_date === b.procedure_date
        ? b.created_at.localeCompare(a.created_at)
        : b.procedure_date.localeCompare(a.procedure_date),
    );
}

export function validateProcedureInput(input: {
  region_key: string;
  service: string;
  quantity?: number | null;
  display_price?: number | null;
}): boolean {
  if (!regionByKey(input.region_key)) return false;
  if (!PROCEDURE_SERVICES.some((s) => s.key === input.service)) return false;
  if (input.quantity != null && (!Number.isFinite(input.quantity) || input.quantity < 1 || input.quantity > 100)) return false;
  if (input.display_price != null && (!Number.isFinite(input.display_price) || input.display_price < 0 || input.display_price > 1000000)) return false;
  return true;
}

/** True when the body-map table is not applied yet. */
export function isMissingBodyMapTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("body_map_procedures") &&
    (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"))
  );
}

/**
 * Ready-to-retain memory fact for one procedure, prepare-only exactly like
 * goals and exercises: nothing is retained while the memory flag is off.
 */
export function bodyMapMemoryFact(
  proc: Pick<BodyMapProcedure, "region_key" | "service" | "quantity" | "procedure_date">,
): { fact: string; category: "progress"; source: "session" } {
  const region = regionByKey(proc.region_key);
  const regionName = region ? region.name_ar : "منطقة غير معروفة";
  const qty = proc.quantity != null ? `، العدد ${proc.quantity}` : "";
  return {
    fact: `${serviceLabel(proc.service, true)} على ${regionName} بتاريخ ${proc.procedure_date.slice(0, 10)}${qty}`,
    category: "progress",
    source: "session",
  };
}
