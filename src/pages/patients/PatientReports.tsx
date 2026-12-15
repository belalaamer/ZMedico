import { useCallback, useEffect, useMemo, useState } from "react";
import { Eye, FileText, Printer } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { localDateOnly } from "@/lib/localDate";
import {
  buildNutritionReport,
  buildProgressReport,
  isMissingReportDesignerError,
  printReportHtml,
  resolveLetterhead,
  scopeReportRows,
  type BranchLetterhead,
  type GeneratedReport,
  type PatientReportTemplate,
  type ReportKind,
} from "@/lib/reportDesigner";

// Patient reports from the open file only: progress report (treatment
// goals/measurements, executed sessions, package balance, home-exercise
// adherence) and nutrition summary (doctor goal, weekly plan,
// measurements), previewed and reviewed before Arabic browser printing
// with the branch letterhead. Values are generated at preview/print time
// from this patient's rows; templates hold fixed text only. Nothing is
// sent anywhere — no WhatsApp, no email. Each preview/print is audited
// (who, for whom, when; never the report content). Degrades to a "not
// set up yet" note while the migration is not applied.

export default function PatientReports({ patientId, patientName }: { patientId: string; patientName?: string }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<ReportKind>("progress");
  const [letterhead, setLetterhead] = useState<BranchLetterhead | null>(null);
  const [clinicProfile, setClinicProfile] = useState<any>(null);
  const [branchRow, setBranchRow] = useState<any>(null);
  const [templates, setTemplates] = useState<PatientReportTemplate[]>([]);
  const [templateId, setTemplateId] = useState<string>("");
  const [plans, setPlans] = useState<any[]>([]);
  const [planId, setPlanId] = useState<string>("");
  const [goals, setGoals] = useState<any[]>([]);
  const [goalMeasurements, setGoalMeasurements] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [consumptions, setConsumptions] = useState<any[]>([]);
  const [homeExercises, setHomeExercises] = useState<any[]>([]);
  const [homeLogs, setHomeLogs] = useState<any[]>([]);
  const [nutritionPlans, setNutritionPlans] = useState<any[]>([]);
  const [nutritionPlanId, setNutritionPlanId] = useState<string>("");
  const [nutritionMeals, setNutritionMeals] = useState<any[]>([]);
  const [nutritionMeasurements, setNutritionMeasurements] = useState<any[]>([]);
  const [doctorNote, setDoctorNote] = useState("");
  const [preview, setPreview] = useState<GeneratedReport | null>(null);
  const [generations, setGenerations] = useState<any[]>([]);

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const branchQ = (table: string) => (supabase as any).from(table).select("*").eq("branch_id", currentBranchId);
    const patientQ = (table: string) => (supabase as any).from(table).select("*").eq("patient_id", patientId);
    const [lh, tpl, gen, cp, br, pl, gl, pkgs, nutPlans, nutMeas] = await Promise.all([
      branchQ("branch_letterheads").maybeSingle(),
      branchQ("patient_report_templates").eq("is_active", true).order("created_at"),
      patientQ("patient_report_generations").eq("branch_id", currentBranchId).order("created_at", { ascending: false }).limit(10),
      supabase.from("clinic_profile").select("clinic_name_ar,clinic_name_en,logo_url,address_ar,address_en,phone,social_whatsapp,email,tagline_ar,tagline_en").eq("branch_id", currentBranchId).maybeSingle(),
      supabase.from("branches").select("name_ar,name_en,address,phone,email").eq("id", currentBranchId).maybeSingle(),
      supabase.from("treatment_plans").select("id,patient_id,name_ar,name_en,total_sessions,status,start_date,branch_id").eq("patient_id", patientId).is("deleted_at", null).order("start_date", { ascending: false }),
      patientQ("treatment_plan_goals"),
      patientQ("patient_session_packages").eq("branch_id", currentBranchId),
      patientQ("nutrition_plans").eq("branch_id", currentBranchId).order("starts_on", { ascending: false }),
      patientQ("nutrition_measurements").eq("branch_id", currentBranchId).order("measured_on", { ascending: false }),
    ]);
    const firstError = [lh, tpl, gen].find((r) => r.error)?.error;
    if (firstError) {
      if (isMissingReportDesignerError(firstError)) setNotSetUp(true);
      else toast.error(ar ? "تعذر تحميل التقارير" : "Could not load reports");
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    const scope = { tenantId, branchId: currentBranchId };
    setLetterhead(lh.data ? scopeReportRows([lh.data], scope)[0] ?? null : null);
    setClinicProfile(cp.data ?? null);
    setBranchRow(br.data ?? null);
    const scopedTemplates = scopeReportRows(tpl.data ?? [], scope) as PatientReportTemplate[];
    setTemplates(scopedTemplates);
    setGenerations(scopeReportRows(gen.data ?? [], { ...scope, patientId }));
    const planRows = (pl.data ?? []).filter((p: any) => p.patient_id === patientId);
    setPlans(planRows);
    setPlanId((prev) => prev || planRows[0]?.id || "");
    setGoals((gl.data ?? []).filter((g: any) => g.patient_id === patientId));
    const pkgRows = scopeReportRows((pkgs.data ?? []) as any[], { ...scope, patientId });
    setPackages(pkgRows);
    const nutPlanRows = scopeReportRows((nutPlans.data ?? []) as any[], { ...scope, patientId });
    setNutritionPlans(nutPlanRows);
    setNutritionPlanId((prev) => prev || nutPlanRows[0]?.id || "");
    setNutritionMeasurements(scopeReportRows(nutMeas.data ?? [], { ...scope, patientId }));

    // Dependent rows: failures here (e.g. an older phase not applied yet)
    // degrade that section to "not recorded", never break the report tab.
    const goalIds = (gl.data ?? []).map((g: any) => g.id);
    const planIds = planRows.map((p: any) => p.id);
    const pkgIds = pkgRows.map((p: any) => p.id);
    const nutPlanIds = nutPlanRows.map((p: any) => p.id);
    const [gm, ss, cons, hx, nm] = await Promise.all([
      goalIds.length ? (supabase as any).from("treatment_goal_measurements").select("*").in("goal_id", goalIds) : Promise.resolve({ data: [] }),
      planIds.length ? supabase.from("treatment_sessions").select("id,treatment_plan_id,status,performed_at,scheduled_date").in("treatment_plan_id", planIds) : Promise.resolve({ data: [] }),
      pkgIds.length ? (supabase as any).from("session_package_consumptions").select("*").in("patient_package_id", pkgIds) : Promise.resolve({ data: [] }),
      patientQ("home_exercise_prescriptions"),
      nutPlanIds.length ? (supabase as any).from("nutrition_plan_meals").select("*").in("plan_id", nutPlanIds) : Promise.resolve({ data: [] }),
    ]);
    setGoalMeasurements(gm.data ?? []);
    setSessions(ss.data ?? []);
    setConsumptions(cons.data ?? []);
    const hxRows = (hx.data ?? []).filter((e: any) => e.patient_id === patientId);
    setHomeExercises(hxRows);
    if (hxRows.length) {
      const { data } = await (supabase as any).from("home_exercise_logs").select("*").in("prescription_id", hxRows.map((e: any) => e.id));
      setHomeLogs(data ?? []);
    } else setHomeLogs([]);
    setNutritionMeals(nm.data ?? []);
    setLoading(false);
  }, [currentBranchId, tenantId, patientId, ar]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPreview(null); }, [kind, templateId, planId, nutritionPlanId, doctorNote]);

  const kindTemplates = templates.filter((t) => t.kind === kind);
  const template = kindTemplates.find((t) => t.id === templateId) ?? null;
  const resolvedLetterhead = useMemo(
    () => resolveLetterhead({ letterhead, clinicProfile, branch: branchRow, lang: ar ? "ar" : "en" }),
    [letterhead, clinicProfile, branchRow, ar],
  );

  const generate = (): GeneratedReport => {
    const generatedOn = localDateOnly();
    if (kind === "progress") {
      return buildProgressReport({
        patientId, patientName: patientName ?? "", generatedOn, template,
        plan: plans.find((p) => p.id === planId) ?? null,
        goals, measurements: goalMeasurements, sessions, packages, consumptions,
        homeExercises, homeLogs, doctorNote,
      });
    }
    return buildNutritionReport({
      patientId, patientName: patientName ?? "", generatedOn, template,
      plan: nutritionPlans.find((p) => p.id === nutritionPlanId) ?? null,
      planMeals: nutritionMeals, measurements: nutritionMeasurements, doctorNote,
    });
  };

  const audit = async (action: "preview" | "print") => {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id;
    if (!userId || !tenantId || !currentBranchId) return;
    await (supabase as any).from("patient_report_generations").insert({
      tenant_id: tenantId, branch_id: currentBranchId, patient_id: patientId,
      template_id: template?.id ?? null, kind, action, generated_by: userId,
    });
  };

  const onPreview = async () => {
    setPreview(generate());
    await audit("preview");
    void load();
  };

  const onPrint = async () => {
    const report = preview ?? generate();
    const win = window.open("", "_blank");
    if (!win) { toast.error(ar ? "المتصفح منع نافذة الطباعة" : "Popup blocked"); return; }
    win.document.write(printReportHtml(report, resolvedLetterhead));
    win.document.close();
    win.focus();
    win.print();
    await audit("print");
    void load();
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center space-y-2">
        <FileText className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="font-medium">{ar ? "تقارير المريض لسه ما اتفعّلتش" : "Patient reports are not set up yet"}</p>
        <p className="text-sm text-muted-foreground">
          {ar ? "هتشتغل بعد تنفيذ تحديث قاعدة البيانات الخاص بها. باقي ملف المريض شغال عادي." : "It will work after its database update is applied. The rest of the patient file keeps working."}
        </p>
      </Card>
    );
  }
  if (loading) return <p className="text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</p>;

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-4">
        <h3 className="font-bold flex items-center gap-2">
          <FileText className="h-5 w-5" />
          {ar ? "تقرير للمريض — معاينة ومراجعة قبل الطباعة" : "Patient report — preview and review before printing"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {ar
            ? "التقرير بيتولد من بيانات المريض ده بس، وبيتطبع عربي من داخل النظام بالترويسة. مفيش إرسال تلقائي لأي جهة — أي إرسال بعد الطباعة قرار يدوي من الفريق."
            : "Generated from this patient's data only and printed in Arabic with the letterhead. Nothing is sent automatically; any sending after printing is a manual team decision."}
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <Label>{ar ? "نوع التقرير" : "Report type"}</Label>
            <Select value={kind} onValueChange={(v) => { setKind(v as ReportKind); setTemplateId(""); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="progress">{ar ? "تقرير تقدم علاج طبيعي" : "Progress report"}</SelectItem>
                <SelectItem value="nutrition">{ar ? "ملخص خطة تغذية" : "Nutrition summary"}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>{kind === "progress" ? (ar ? "خطة العلاج" : "Treatment plan") : (ar ? "خطة التغذية" : "Nutrition plan")}</Label>
            {kind === "progress" ? (
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger><SelectValue placeholder={ar ? "اختار خطة" : "Pick a plan"} /></SelectTrigger>
                <SelectContent>
                  {plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{(ar ? p.name_ar || p.name_en : p.name_en || p.name_ar) || p.start_date || p.id}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Select value={nutritionPlanId} onValueChange={setNutritionPlanId}>
                <SelectTrigger><SelectValue placeholder={ar ? "اختار خطة" : "Pick a plan"} /></SelectTrigger>
                <SelectContent>
                  {nutritionPlans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.title || p.starts_on}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div>
            <Label>{ar ? "قالب الفرع" : "Branch template"}</Label>
            <Select value={templateId || "default"} onValueChange={(v) => setTemplateId(v === "default" ? "" : v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{ar ? "النصوص الافتراضية" : "Default texts"}</SelectItem>
                {kindTemplates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label>{ar ? "ملحوظة الطبيب قبل الطباعة (اختيارية)" : "Doctor note before printing (optional)"}</Label>
          <Textarea dir="rtl" value={doctorNote} onChange={(e) => setDoctorNote(e.target.value)}
            placeholder={ar ? "اكتب ملحوظة تراجعها بنفسك — السيستم ما بيولّدش ادعاءات علاجية" : "Write a note you review yourself — the system generates no therapeutic claims"} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onPreview}><Eye className="h-4 w-4 me-2" />{ar ? "معاينة" : "Preview"}</Button>
          <Button onClick={onPrint} disabled={!preview}>
            <Printer className="h-4 w-4 me-2" />{ar ? "طباعة / حفظ PDF" : "Print / save PDF"}
          </Button>
          {!preview && <span className="text-xs text-muted-foreground self-center">{ar ? "راجع المعاينة الأول قبل الطباعة" : "Review the preview before printing"}</span>}
        </div>
      </Card>

      {preview && (
        <Card className="p-5 space-y-3" dir="rtl">
          <div className="flex items-center gap-4 pb-3" style={{ borderBottom: `3px solid ${resolvedLetterhead.color}` }}>
            {resolvedLetterhead.logoUrl ? <img src={resolvedLetterhead.logoUrl} alt="" className="h-14 w-14 object-contain" /> : null}
            <div>
              <div className="text-xl font-extrabold" style={{ color: resolvedLetterhead.color }}>{resolvedLetterhead.name}</div>
              <div className="text-xs text-muted-foreground">
                {[resolvedLetterhead.address, resolvedLetterhead.phone, resolvedLetterhead.whatsapp].filter(Boolean).join(" · ")}
              </div>
            </div>
          </div>
          <h4 className="text-lg font-bold">{preview.title}</h4>
          <p className="text-sm text-muted-foreground">المريض: {preview.patientName} · تاريخ التقرير: {preview.generatedOn}</p>
          {preview.intro && <p className="text-sm leading-7">{preview.intro}</p>}
          {preview.sections.map((section) => (
            <section key={section.key}>
              <h5 className="font-bold border-b pb-1 mb-2" style={{ color: resolvedLetterhead.color }}>{section.heading}</h5>
              <ul className="list-disc ps-5 space-y-1 text-sm leading-7">
                {section.lines.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
              {(section.bars ?? []).map((bar) => (
                <div key={bar.label} className="mt-2">
                  <div className="text-xs text-muted-foreground">{bar.label} — {bar.percent}%</div>
                  <div className="h-2.5 rounded-full bg-muted overflow-hidden">
                    <div className="h-full" style={{ width: `${bar.percent}%`, background: resolvedLetterhead.color }} />
                  </div>
                </div>
              ))}
            </section>
          ))}
          {preview.closing && <p className="text-sm leading-7">{preview.closing}</p>}
          {resolvedLetterhead.footer && (
            <div className="pt-2 text-center text-xs text-muted-foreground" style={{ borderTop: `2px solid ${resolvedLetterhead.color}` }}>
              {resolvedLetterhead.footer}
            </div>
          )}
        </Card>
      )}

      {generations.length > 0 && (
        <Card className="p-4 space-y-2">
          <h4 className="font-bold text-sm">{ar ? "سجل توليد التقارير" : "Report generation log"}</h4>
          <div className="divide-y text-sm">
            {generations.map((g) => (
              <div key={g.id} className="flex items-center gap-3 py-2 flex-wrap">
                <Badge variant="outline">{g.kind === "progress" ? (ar ? "تقدم" : "Progress") : (ar ? "تغذية" : "Nutrition")}</Badge>
                <span>{g.action === "print" ? (ar ? "طباعة" : "Print") : (ar ? "معاينة" : "Preview")}</span>
                <span className="text-muted-foreground">{String(g.created_at).slice(0, 16).replace("T", " ")}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
