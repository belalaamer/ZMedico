import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { PersonStanding, Plus } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatMoney } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import { toast } from "sonner";
import { Can } from "@/components/Can";
import { deskFailure } from "@/lib/deskFailure";
import {
  BODY_REGIONS,
  PROCEDURE_SERVICES,
  isMissingBodyMapTableError,
  procedureHistory,
  regionByKey,
  scopeProcedures,
  serviceLabel,
  treatedRegionKeys,
  validateProcedureInput,
  type BodyMapProcedure,
  type BodyRegion,
  type BodyView,
} from "@/lib/bodyMap";

// Interactive body map in the patient file: tap a front/back region to
// record a procedure (cupping / physio / recovery / manual / dry
// needling / other) with quantity, comment, display-only price, and an
// optional treatment-plan/session link. Treated regions stay marked;
// history is chronological per region and per patient. Invoices are
// never touched in this phase and nothing is sent anywhere. Degrades
// safely while the migration is not applied to Production yet.
export default function PatientBodyMap({ patientId }: { patientId: string }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const { user } = useAuth();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const today = localDateOnly(new Date());

  const [view, setView] = useState<BodyView>("back");
  const [procedures, setProcedures] = useState<BodyMapProcedure[]>([]);
  const [plans, setPlans] = useState<{ id: string; name_ar: string | null; name_en: string | null }[]>([]);
  const [sessions, setSessions] = useState<{ id: string; treatment_plan_id: string; session_number: number; scheduled_date: string | null }[]>([]);
  const [notSetUp, setNotSetUp] = useState(false);
  const [selected, setSelected] = useState<BodyRegion | null>(null);
  const [historyRegion, setHistoryRegion] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    service: "cupping",
    quantity: "",
    comment: "",
    display_price: "",
    procedure_date: today,
    treatment_plan_id: "",
    treatment_session_id: "",
  });

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any)
      .from("body_map_procedures")
      .select("*")
      .eq("patient_id", patientId)
      .order("procedure_date", { ascending: false });
    if (error) {
      if (isMissingBodyMapTableError(error)) {
        setNotSetUp(true);
        setProcedures([]);
        return;
      }
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    setNotSetUp(false);
    setProcedures(scopeProcedures((data ?? []) as BodyMapProcedure[], tenantId, patientId));
    // Optional plan/session links; absence must not break the map.
    const { data: planRows } = await (supabase as any)
      .from("treatment_plans")
      .select("id,name_ar,name_en")
      .eq("patient_id", patientId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });
    const planList = (planRows ?? []) as typeof plans;
    setPlans(planList);
    if (planList.length) {
      const { data: sessionRows } = await (supabase as any)
        .from("treatment_sessions")
        .select("id,treatment_plan_id,session_number,scheduled_date")
        .in("treatment_plan_id", planList.map((p) => p.id))
        .order("session_number", { ascending: true });
      setSessions((sessionRows ?? []) as typeof sessions);
    } else {
      setSessions([]);
    }
  }, [patientId, tenantId, lang, ar]);

  useEffect(() => { load(); }, [load]);

  const treated = useMemo(() => treatedRegionKeys(procedures), [procedures]);
  const history = useMemo(
    () => procedureHistory(procedures, historyRegion),
    [procedures, historyRegion],
  );
  const planSessions = useMemo(
    () => sessions.filter((s) => s.treatment_plan_id === form.treatment_plan_id),
    [sessions, form.treatment_plan_id],
  );

  const openRegion = (region: BodyRegion) => {
    setHistoryRegion(region.key);
    setSelected(region);
    setForm({
      service: "cupping",
      quantity: "",
      comment: "",
      display_price: "",
      procedure_date: today,
      treatment_plan_id: "",
      treatment_session_id: "",
    });
  };

  const saveProcedure = async () => {
    if (!selected) return;
    const quantity = form.quantity === "" ? null : Number(form.quantity);
    const displayPrice = form.display_price === "" ? null : Number(form.display_price);
    if (!validateProcedureInput({
      region_key: selected.key,
      service: form.service,
      quantity,
      display_price: displayPrice,
    })) {
      toast.error(ar ? "راجع العدد والسعر — العدد من 1 ل100 والسعر مش سالب" : "Check quantity (1-100) and price (not negative)");
      return;
    }
    if (!tenantId) {
      toast.error(ar ? "تعذر تحديد العيادة الحالية" : "Could not resolve the current clinic");
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).from("body_map_procedures").insert({
      tenant_id: tenantId,
      branch_id: currentBranchId,
      patient_id: patientId,
      treatment_plan_id: form.treatment_plan_id || null,
      treatment_session_id: form.treatment_session_id || null,
      region_key: selected.key,
      view: selected.view,
      service: form.service,
      quantity,
      comment: form.comment || null,
      display_price: displayPrice,
      procedure_date: form.procedure_date || today,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) {
      if (isMissingBodyMapTableError(error)) setNotSetUp(true);
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    // Memory feeding is prepare-only (bodyMapMemoryFact): nothing is
    // retained while the patient-memory tenant flag is off.
    setSelected(null);
    toast.success(ar ? "تم تسجيل الإجراء على المنطقة" : "Procedure recorded on the region");
    load();
  };

  const regions = BODY_REGIONS.filter((r) => r.view === view);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <PersonStanding className="size-4" />
          {ar ? "مخطط الجسم" : "Body map"}
        </div>
        <div className="inline-flex rounded-md border border-border bg-muted/30 p-1">
          {(["front", "back"] as BodyView[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`min-h-11 sm:min-h-9 px-4 py-1 text-sm rounded ${view === v ? "bg-background shadow-sm" : "text-muted-foreground"}`}
            >
              {v === "front" ? (ar ? "أمامي" : "Front") : (ar ? "خلفي" : "Back")}
            </button>
          ))}
        </div>
      </div>

      {notSetUp ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "مخطط الجسم لسه ما اتفعّلش على السيستم — هيظهر هنا بعد تطبيق تحديث قاعدة البيانات."
            : "The body map is not set up on the system yet — it will appear here after the database update is applied."}
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border rounded-md p-3 bg-muted/20">
            <svg
              viewBox="0 0 200 440"
              className="w-full max-w-[260px] mx-auto h-auto"
              role="group"
              aria-label={ar ? "مخطط جسم تفاعلي" : "Interactive body map"}
            >
              {regions.map((region) => {
                const isTreated = treated.has(region.key);
                const isSelected = historyRegion === region.key;
                const fill = isSelected
                  ? "hsl(var(--primary))"
                  : isTreated
                    ? "hsl(var(--primary) / 0.45)"
                    : "hsl(var(--muted-foreground) / 0.18)";
                const common = {
                  fill,
                  stroke: "hsl(var(--border))",
                  strokeWidth: 1.5,
                  className: "cursor-pointer transition-opacity hover:opacity-80",
                  onClick: () => openRegion(region),
                  role: "button" as const,
                  "aria-label": ar ? region.name_ar : region.name_en,
                };
                return region.shape.type === "ellipse" ? (
                  <ellipse key={region.key} cx={region.shape.cx} cy={region.shape.cy} rx={region.shape.rx} ry={region.shape.ry} {...common}>
                    <title>{ar ? region.name_ar : region.name_en}</title>
                  </ellipse>
                ) : (
                  <rect key={region.key} x={region.shape.x} y={region.shape.y} width={region.shape.w} height={region.shape.h} rx={region.shape.rx} {...common}>
                    <title>{ar ? region.name_ar : region.name_en}</title>
                  </rect>
                );
              })}
            </svg>
            <p className="text-[11px] text-muted-foreground text-center mt-2">
              {ar
                ? "دوس على أي منطقة لتسجيل إجراء عليها — المناطق المعالجة بتفضل معلّمة."
                : "Tap any region to record a procedure — treated regions stay marked."}
            </p>
            <div className="flex flex-wrap gap-1.5 justify-center mt-2">
              {regions.map((region) => (
                <button
                  key={region.key}
                  type="button"
                  onClick={() => openRegion(region)}
                  className={`min-h-11 sm:min-h-9 px-2.5 py-1 text-xs rounded-full border ${treated.has(region.key) ? "bg-primary/15 border-primary/40 font-medium" : "border-border text-muted-foreground"}`}
                >
                  {ar ? region.name_ar : region.name_en}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-sm font-medium">
                {historyRegion
                  ? (ar ? `سجل: ${regionByKey(historyRegion)?.name_ar ?? ""}` : `History: ${regionByKey(historyRegion)?.name_en ?? ""}`)
                  : (ar ? "سجل الإجراءات" : "Procedure history")}
              </div>
              {historyRegion && (
                <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setHistoryRegion(null)}>
                  {ar ? "كل المناطق" : "All regions"}
                </Button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {ar
                  ? "لسه مفيش إجراءات مسجلة على المخطط — دوس على منطقة وسجّل أول إجراء."
                  : "No procedures recorded on the map yet — tap a region to record the first one."}
              </p>
            ) : (
              <div className="space-y-2 max-h-[560px] overflow-y-auto pe-1">
                {history.map((proc) => (
                  <div key={proc.id} className="border rounded-md p-3 bg-muted/20 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge>{serviceLabel(proc.service, ar)}</Badge>
                      <span className="text-sm font-medium">
                        {ar ? regionByKey(proc.region_key)?.name_ar : regionByKey(proc.region_key)?.name_en}
                      </span>
                      <span className="text-xs text-muted-foreground ms-auto">
                        {formatDate(proc.procedure_date, lang)}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                      {proc.quantity != null && <span>{ar ? "العدد" : "Qty"}: {proc.quantity}</span>}
                      {proc.display_price != null && (
                        <span>{ar ? "السعر (عرض فقط)" : "Price (display only)"}: {formatMoney(proc.display_price, lang)}</span>
                      )}
                      {proc.treatment_plan_id && <span>{ar ? "مرتبط بخطة علاج" : "Linked to a treatment plan"}</span>}
                      {proc.treatment_session_id && <span>{ar ? "مرتبط بجلسة" : "Linked to a session"}</span>}
                    </div>
                    {proc.comment && <p className="text-xs" dir="auto">{proc.comment}</p>}
                  </div>
                ))}
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              {ar
                ? "السعر هنا للعرض والسجل فقط ومش بيأثر على الفواتير أو الباقات."
                : "Price here is for display and record only; it does not affect invoices or packages."}
            </p>
          </div>
        </div>
      )}

      <Dialog open={!!selected} onOpenChange={(o) => { if (!o) setSelected(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {ar ? "تسجيل إجراء" : "Record procedure"}
              {selected ? ` — ${ar ? selected.name_ar : selected.name_en}` : ""}
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>{ar ? "الخدمة" : "Service"}</Label>
              <Select value={form.service} onValueChange={(v) => setForm({ ...form, service: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PROCEDURE_SERVICES.map((s) => (
                    <SelectItem key={s.key} value={s.key}>{ar ? s.ar : s.en}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>{ar ? "التاريخ" : "Date"}</Label>
              <Input type="date" value={form.procedure_date}
                onChange={(e) => setForm({ ...form, procedure_date: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "العدد / الكمية (اختياري)" : "Quantity (optional)"}</Label>
              <Input type="number" inputMode="numeric" value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "السعر للعرض فقط (اختياري)" : "Display-only price (optional)"}</Label>
              <Input type="number" inputMode="decimal" value={form.display_price}
                onChange={(e) => setForm({ ...form, display_price: e.target.value })} />
            </div>
            {plans.length > 0 && (
              <div className="space-y-1">
                <Label>{ar ? "خطة علاج مرتبطة (اختياري)" : "Linked treatment plan (optional)"}</Label>
                <Select
                  value={form.treatment_plan_id || "none"}
                  onValueChange={(v) => setForm({ ...form, treatment_plan_id: v === "none" ? "" : v, treatment_session_id: "" })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— {ar ? "بدون خطة" : "No plan"} —</SelectItem>
                    {plans.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id}>
                        {(ar ? plan.name_ar || plan.name_en : plan.name_en || plan.name_ar) || (ar ? "خطة علاج" : "Treatment plan")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {planSessions.length > 0 && (
              <div className="space-y-1">
                <Label>{ar ? "جلسة مرتبطة (اختياري)" : "Linked session (optional)"}</Label>
                <Select
                  value={form.treatment_session_id || "none"}
                  onValueChange={(v) => setForm({ ...form, treatment_session_id: v === "none" ? "" : v })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— {ar ? "بدون جلسة" : "No session"} —</SelectItem>
                    {planSessions.map((session) => (
                      <SelectItem key={session.id} value={session.id}>
                        {ar ? `جلسة ${session.session_number}` : `Session ${session.session_number}`}
                        {session.scheduled_date ? ` · ${formatDate(session.scheduled_date, lang)}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "تعليق (اختياري)" : "Comment (optional)"}</Label>
              <Textarea dir="auto" rows={2} value={form.comment}
                onChange={(e) => setForm({ ...form, comment: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSelected(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Can permission="treatment_plans.edit">
              <Button disabled={saving} onClick={saveProcedure} className="gradient-primary text-primary-foreground">
                <Plus className="size-4 me-1" />{ar ? "حفظ الإجراء" : "Save procedure"}
              </Button>
            </Can>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
