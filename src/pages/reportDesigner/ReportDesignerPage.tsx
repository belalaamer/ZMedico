import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, FileText, Gift, Pencil, Plus, Printer, Upload } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import {
  SECTION_LABEL_AR,
  STARTER_TEMPLATES,
  buildTemplatePayload,
  defaultSections,
  isMissingReportDesignerError,
  normalizeSections,
  resolveLetterhead,
  scopeReportRows,
  validateLetterheadInput,
  validateLoyaltyRulesInput,
  validateTemplateInput,
  type BranchLetterhead,
  type ClinicProfileLite,
  type LoyaltyRules,
  type PatientReportTemplate,
  type ReportKind,
  type ReportSectionConfig,
} from "@/lib/reportDesigner";

// Report designer for one branch: print letterhead with live preview,
// patient report templates (fixed text + visible sections only — a
// template never carries patient values), and loyalty earn rules.
// Starter templates are suggestions only; nothing is seeded and no
// clinic's data is planted for other branches. Degrades to a "not set
// up yet" note while the migration is not applied; existing prints keep
// falling back to clinic_profile / the branch row.

type LetterheadForm = {
  display_name_ar: string; display_name_en: string; logo_url: string;
  address_ar: string; address_en: string; phone: string; whatsapp: string;
  email: string; primary_color: string; footer_ar: string; footer_en: string;
  is_active: boolean;
};
const emptyLetterhead: LetterheadForm = {
  display_name_ar: "", display_name_en: "", logo_url: "", address_ar: "",
  address_en: "", phone: "", whatsapp: "", email: "", primary_color: "#0f766e",
  footer_ar: "", footer_en: "", is_active: true,
};

type TemplateForm = {
  id?: string; kind: ReportKind; name: string; title: string;
  intro_text: string; closing_text: string; sections: ReportSectionConfig[];
};

type RulesForm = {
  points_per_package: string; points_per_referral: string; points_per_session: string;
  redeem_threshold_points: string; redemption_value_text: string; expiry_days: string;
  is_active: boolean;
};
const emptyRules: RulesForm = {
  points_per_package: "0", points_per_referral: "0", points_per_session: "0",
  redeem_threshold_points: "0", redemption_value_text: "", expiry_days: "", is_active: true,
};

export default function ReportDesignerPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription, branches } = useBranch();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [letterhead, setLetterhead] = useState<BranchLetterhead | null>(null);
  const [clinicProfile, setClinicProfile] = useState<ClinicProfileLite>(null);
  const [branchRow, setBranchRow] = useState<any>(null);
  const [lhForm, setLhForm] = useState<LetterheadForm>(emptyLetterhead);
  const [templates, setTemplates] = useState<PatientReportTemplate[]>([]);
  const [tplForm, setTplForm] = useState<TemplateForm | null>(null);
  const [rules, setRules] = useState<LoyaltyRules | null>(null);
  const [rulesForm, setRulesForm] = useState<RulesForm>(emptyRules);

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const q = (table: string) => (supabase as any).from(table).select("*").eq("branch_id", currentBranchId);
    const [lh, tpl, rl, cp, br] = await Promise.all([
      q("branch_letterheads").maybeSingle(),
      q("patient_report_templates").order("created_at"),
      q("loyalty_rules").maybeSingle(),
      supabase.from("clinic_profile").select("clinic_name_ar,clinic_name_en,logo_url,address_ar,address_en,phone,social_whatsapp,email,tagline_ar,tagline_en").eq("branch_id", currentBranchId).maybeSingle(),
      supabase.from("branches").select("name_ar,name_en,address,phone,email").eq("id", currentBranchId).maybeSingle(),
    ]);
    const firstError = [lh, tpl, rl].find((r) => r.error)?.error;
    if (firstError) {
      if (isMissingReportDesignerError(firstError)) setNotSetUp(true);
      else toast.error(ar ? "تعذر تحميل مصمم التقارير" : "Could not load the report designer");
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    const scope = { tenantId, branchId: currentBranchId };
    const scopedLh = lh.data ? scopeReportRows([lh.data], scope)[0] ?? null : null;
    setLetterhead(scopedLh);
    setClinicProfile((cp.data as ClinicProfileLite) ?? null);
    setBranchRow(br.data ?? null);
    if (scopedLh) {
      setLhForm({
        display_name_ar: scopedLh.display_name_ar ?? "", display_name_en: scopedLh.display_name_en ?? "",
        logo_url: scopedLh.logo_url ?? "", address_ar: scopedLh.address_ar ?? "", address_en: scopedLh.address_en ?? "",
        phone: scopedLh.phone ?? "", whatsapp: scopedLh.whatsapp ?? "", email: scopedLh.email ?? "",
        primary_color: scopedLh.primary_color ?? "#0f766e", footer_ar: scopedLh.footer_ar ?? "",
        footer_en: scopedLh.footer_en ?? "", is_active: scopedLh.is_active !== false,
      });
    } else {
      // Defaults come from this branch's own current data only.
      const profile = cp.data as any;
      const branch = br.data as any;
      setLhForm({
        ...emptyLetterhead,
        display_name_ar: profile?.clinic_name_ar ?? branch?.name_ar ?? "",
        display_name_en: profile?.clinic_name_en ?? branch?.name_en ?? "",
        logo_url: profile?.logo_url ?? "",
        address_ar: profile?.address_ar ?? branch?.address ?? "",
        address_en: profile?.address_en ?? "",
        phone: profile?.phone ?? branch?.phone ?? "",
        whatsapp: profile?.social_whatsapp ?? "",
        email: profile?.email ?? branch?.email ?? "",
        footer_ar: profile?.tagline_ar ?? "",
        footer_en: profile?.tagline_en ?? "",
      });
    }
    setTemplates(scopeReportRows(tpl.data ?? [], scope));
    const scopedRules = rl.data ? scopeReportRows([rl.data], scope)[0] ?? null : null;
    setRules(scopedRules);
    if (scopedRules) {
      setRulesForm({
        points_per_package: String(scopedRules.points_per_package ?? 0),
        points_per_referral: String(scopedRules.points_per_referral ?? 0),
        points_per_session: String(scopedRules.points_per_session ?? 0),
        redeem_threshold_points: String(scopedRules.redeem_threshold_points ?? 0),
        redemption_value_text: scopedRules.redemption_value_text ?? "",
        expiry_days: scopedRules.expiry_days != null ? String(scopedRules.expiry_days) : "",
        is_active: scopedRules.is_active !== false,
      });
    }
    setLoading(false);
  }, [currentBranchId, tenantId, ar]);

  useEffect(() => { void load(); }, [load]);

  const preview = useMemo(
    () =>
      resolveLetterhead({
        letterhead: {
          id: letterhead?.id ?? "preview", tenant_id: tenantId ?? "", branch_id: currentBranchId ?? "",
          display_name_ar: lhForm.display_name_ar || null, display_name_en: lhForm.display_name_en || null,
          logo_url: lhForm.logo_url || null, address_ar: lhForm.address_ar || null, address_en: lhForm.address_en || null,
          phone: lhForm.phone || null, whatsapp: lhForm.whatsapp || null, email: lhForm.email || null,
          primary_color: lhForm.primary_color || null, footer_ar: lhForm.footer_ar || null,
          footer_en: lhForm.footer_en || null, is_active: lhForm.is_active,
        },
        clinicProfile,
        branch: branchRow,
        lang: ar ? "ar" : "en",
      }),
    [lhForm, letterhead, tenantId, currentBranchId, clinicProfile, branchRow, ar],
  );

  const saveLetterhead = async () => {
    const error = validateLetterheadInput({
      displayNameAr: lhForm.display_name_ar, displayNameEn: lhForm.display_name_en,
      primaryColor: lhForm.primary_color, logoUrl: lhForm.logo_url,
    });
    if (error) { toast.error(ar ? "راجع اسم الترويسة واللون والشعار" : "Check the letterhead name, colour and logo"); return; }
    setSaving(true);
    const payload = {
      tenant_id: tenantId, branch_id: currentBranchId,
      display_name_ar: lhForm.display_name_ar.trim() || null, display_name_en: lhForm.display_name_en.trim() || null,
      logo_url: lhForm.logo_url.trim() || null, address_ar: lhForm.address_ar.trim() || null,
      address_en: lhForm.address_en.trim() || null, phone: lhForm.phone.trim() || null,
      whatsapp: lhForm.whatsapp.trim() || null, email: lhForm.email.trim() || null,
      primary_color: lhForm.primary_color.trim() || null, footer_ar: lhForm.footer_ar.trim() || null,
      footer_en: lhForm.footer_en.trim() || null, is_active: lhForm.is_active,
      updated_at: new Date().toISOString(),
    };
    const res = letterhead
      ? await (supabase as any).from("branch_letterheads").update(payload).eq("id", letterhead.id)
      : await (supabase as any).from("branch_letterheads").insert(payload);
    setSaving(false);
    if (res.error) { toast.error(ar ? "تعذر حفظ الترويسة" : "Could not save the letterhead"); return; }
    toast.success(ar ? "اتحفظت الترويسة" : "Letterhead saved");
    void load();
  };

  const onLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 1024 * 1024) {
      toast.error(ar ? "الشعار لازم يكون صورة لحد 1 ميجابايت" : "Logo must be an image up to 1 MB");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    setLhForm((f) => ({ ...f, logo_url: dataUrl }));
  };

  const startTemplate = (kind: ReportKind, starter?: (typeof STARTER_TEMPLATES)[number]) => {
    setTplForm({
      kind,
      name: starter?.name ?? "",
      title: starter?.title ?? "",
      intro_text: starter?.intro_text ?? "",
      closing_text: starter?.closing_text ?? "",
      sections: defaultSections(kind),
    });
  };

  const editTemplate = (tpl: PatientReportTemplate) => {
    setTplForm({
      id: tpl.id, kind: tpl.kind, name: tpl.name, title: tpl.title,
      intro_text: tpl.intro_text ?? "", closing_text: tpl.closing_text ?? "",
      sections: normalizeSections(tpl.kind, tpl.sections),
    });
  };

  const saveTemplate = async () => {
    if (!tplForm) return;
    if (validateTemplateInput({ name: tplForm.name, title: tplForm.title })) {
      toast.error(ar ? "اسم القالب وعنوان التقرير مطلوبين" : "Template name and report title are required");
      return;
    }
    setSaving(true);
    const payload = {
      ...buildTemplatePayload({
        tenant_id: tenantId, branch_id: currentBranchId, kind: tplForm.kind,
        name: tplForm.name, title: tplForm.title, intro_text: tplForm.intro_text,
        closing_text: tplForm.closing_text, sections: tplForm.sections,
      }),
      updated_at: new Date().toISOString(),
    };
    const res = tplForm.id
      ? await (supabase as any).from("patient_report_templates").update(payload).eq("id", tplForm.id)
      : await (supabase as any).from("patient_report_templates").insert(payload);
    setSaving(false);
    if (res.error) { toast.error(ar ? "تعذر حفظ القالب" : "Could not save the template"); return; }
    setTplForm(null);
    toast.success(ar ? "اتحفظ القالب" : "Template saved");
    void load();
  };

  const toggleTemplate = async (tpl: PatientReportTemplate) => {
    const { error } = await (supabase as any).from("patient_report_templates")
      .update({ is_active: !tpl.is_active, updated_at: new Date().toISOString() }).eq("id", tpl.id);
    if (error) { toast.error(ar ? "تعذر التحديث" : "Could not update"); return; }
    void load();
  };

  const saveRules = async () => {
    const input = {
      pointsPerPackage: Number(rulesForm.points_per_package || 0),
      pointsPerReferral: Number(rulesForm.points_per_referral || 0),
      pointsPerSession: Number(rulesForm.points_per_session || 0),
      redeemThreshold: Number(rulesForm.redeem_threshold_points || 0),
      expiryDays: rulesForm.expiry_days.trim() === "" ? null : Number(rulesForm.expiry_days),
    };
    if (validateLoyaltyRulesInput(input)) {
      toast.error(ar ? "راجع أرقام النقاط ومدة الانتهاء" : "Check the points numbers and expiry window");
      return;
    }
    setSaving(true);
    const payload = {
      tenant_id: tenantId, branch_id: currentBranchId,
      points_per_package: input.pointsPerPackage, points_per_referral: input.pointsPerReferral,
      points_per_session: input.pointsPerSession, redeem_threshold_points: input.redeemThreshold,
      redemption_value_text: rulesForm.redemption_value_text.trim() || null,
      expiry_days: input.expiryDays, is_active: rulesForm.is_active,
      updated_at: new Date().toISOString(),
    };
    const res = rules
      ? await (supabase as any).from("loyalty_rules").update(payload).eq("id", rules.id)
      : await (supabase as any).from("loyalty_rules").insert(payload);
    setSaving(false);
    if (res.error) { toast.error(ar ? "تعذر حفظ قواعد النقاط" : "Could not save the loyalty rules"); return; }
    toast.success(ar ? "اتحفظت قواعد النقاط" : "Loyalty rules saved");
    void load();
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center space-y-2">
        <Printer className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="font-medium">{ar ? "مصمم التقارير والترويسة ونقاط الولاء لسه ما اتفعّلتش" : "Report designer, letterhead and loyalty are not set up yet"}</p>
        <p className="text-sm text-muted-foreground">
          {ar
            ? "هتشتغل بعد تنفيذ تحديث قاعدة البيانات الخاص بها. المطبوعات والفواتير الحالية شغالة عادي زي ما هي."
            : "It will work after its database update is applied. Current prints and invoices keep working as they are."}
        </p>
      </Card>
    );
  }
  if (loading) return <p className="text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</p>;

  const branchName = branches.find((b) => b.id === currentBranchId);
  const lhField = (label: string, key: keyof LetterheadForm, dir?: string) => (
    <div>
      <Label>{label}</Label>
      <Input dir={dir} value={String(lhForm[key] ?? "")} onChange={(e) => setLhForm({ ...lhForm, [key]: e.target.value })} />
    </div>
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <FileText className="h-6 w-6" />
          {ar ? "مصمم التقارير والترويسة ونقاط الولاء" : "Report Designer, Letterhead & Loyalty"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {ar
            ? `إعدادات فرع ${branchName?.name_ar ?? ""} — الترويسة تنعكس على تقارير المرضى ومطبوعات التغذية والفواتير، والقوالب نصوص ثابتة بلا أي قيم مريض.`
            : "Branch settings — the letterhead reflects on patient reports, nutrition prints and invoices; templates are fixed text with no patient values."}
        </p>
      </div>

      <Tabs defaultValue="letterhead">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="letterhead">{ar ? "الترويسة" : "Letterhead"}</TabsTrigger>
          <TabsTrigger value="templates">{ar ? "قوالب التقارير" : "Report Templates"}</TabsTrigger>
          <TabsTrigger value="loyalty">{ar ? "قواعد نقاط الولاء" : "Loyalty Rules"}</TabsTrigger>
        </TabsList>

        <TabsContent value="letterhead" className="mt-4 space-y-4">
          <Card className="p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {lhField(ar ? "اسم العيادة (عربي)" : "Clinic name (Arabic)", "display_name_ar", "rtl")}
              {lhField(ar ? "اسم العيادة (إنجليزي)" : "Clinic name (English)", "display_name_en")}
              {lhField(ar ? "العنوان (عربي)" : "Address (Arabic)", "address_ar", "rtl")}
              {lhField(ar ? "العنوان (إنجليزي)" : "Address (English)", "address_en")}
              {lhField(ar ? "التليفون" : "Phone", "phone")}
              {lhField(ar ? "واتساب" : "WhatsApp", "whatsapp")}
              {lhField(ar ? "البريد" : "Email", "email")}
              <div>
                <Label>{ar ? "اللون الأساسي" : "Primary colour"}</Label>
                <div className="flex items-center gap-2">
                  <Input type="color" className="w-16 p-1" value={/^#[0-9a-fA-F]{6}$/.test(lhForm.primary_color) ? lhForm.primary_color : "#0f766e"}
                    onChange={(e) => setLhForm({ ...lhForm, primary_color: e.target.value })} />
                  <Input value={lhForm.primary_color} onChange={(e) => setLhForm({ ...lhForm, primary_color: e.target.value })} />
                </div>
              </div>
              {lhField(ar ? "سطر ختامي / تذييل (عربي)" : "Footer line (Arabic)", "footer_ar", "rtl")}
              {lhField(ar ? "سطر ختامي / تذييل (إنجليزي)" : "Footer line (English)", "footer_en")}
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              {lhForm.logo_url ? (
                <img src={lhForm.logo_url} alt="" className="h-16 w-16 object-contain rounded border bg-background p-1" />
              ) : null}
              <Button asChild type="button" variant="outline" size="sm">
                <label className="cursor-pointer">
                  <Upload className="h-4 w-4 me-2" />
                  {ar ? "رفع شعار" : "Upload logo"}
                  <input type="file" accept="image/*" className="hidden" onChange={onLogoFile} />
                </label>
              </Button>
              {lhForm.logo_url && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setLhForm({ ...lhForm, logo_url: "" })}>
                  {ar ? "حذف الشعار" : "Remove logo"}
                </Button>
              )}
              <div className="flex items-center gap-2 ms-auto">
                <Label>{ar ? "الترويسة مفعّلة" : "Letterhead active"}</Label>
                <Switch checked={lhForm.is_active} onCheckedChange={(v) => setLhForm({ ...lhForm, is_active: v })} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {ar
                ? "لو الترويسة مش مفعّلة أو مش موجودة، المطبوعات ترجع لبيانات ملف العيادة ثم بيانات الفرع — من غير ما أي مطبوعة حالية تتكسر."
                : "If the letterhead is inactive or absent, prints fall back to the clinic profile then the branch row — nothing existing breaks."}
            </p>
            <Can permission="settings.edit" fallback={<p className="text-sm text-muted-foreground">{ar ? "حفظ الترويسة بصلاحية تعديل الإعدادات." : "Saving the letterhead needs the settings edit permission."}</p>}>
              <Button onClick={saveLetterhead} disabled={saving}>{ar ? "حفظ الترويسة" : "Save letterhead"}</Button>
            </Can>
          </Card>

          <Card className="p-4 space-y-2">
            <h3 className="font-bold">{ar ? "معاينة حية" : "Live preview"}</h3>
            <div dir="rtl" className="rounded border bg-white text-black p-5">
              <div className="flex items-center gap-4 pb-3" style={{ borderBottom: `3px solid ${preview.color}` }}>
                {preview.logoUrl ? <img src={preview.logoUrl} alt="" className="h-16 w-16 object-contain" /> : null}
                <div>
                  <div className="text-[22px] font-extrabold" style={{ color: preview.color }}>{preview.name}</div>
                  <div className="text-[13px] text-neutral-600">
                    {[preview.address, preview.phone ? `تليفون: ${preview.phone}` : null, preview.whatsapp ? `واتساب: ${preview.whatsapp}` : null, preview.email]
                      .filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>
              <p className="py-6 text-sm text-neutral-500">{ar ? "محتوى التقرير يظهر هنا وقت الطباعة من ملف المريض." : "Report content appears here when printing from the patient file."}</p>
              {preview.footer && (
                <div className="pt-2 text-center text-[13px] text-neutral-600" style={{ borderTop: `2px solid ${preview.color}` }}>
                  {preview.footer}
                </div>
              )}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="templates" className="mt-4 space-y-4">
          <Card className="p-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              {ar
                ? "القالب نصوص ثابتة وأقسام ظاهرة/مخفية فقط — مفيش فيه أي قيم مريض، والقيم تتولد وقت المعاينة والطباعة من ملف المريض نفسه. قوالب البداية اقتراحات تراجعها وتحفظ نسخة العيادة."
                : "A template is fixed text and visible/hidden sections only — it never holds patient values; values are generated at preview/print from the patient file. Starters are suggestions to review and save as the clinic copy."}
            </p>
            <Can permission="medical_records.edit">
              <div className="flex flex-wrap gap-2">
                {STARTER_TEMPLATES.map((s) => (
                  <Button key={s.kind} variant="outline" size="sm" onClick={() => startTemplate(s.kind, s)}>
                    <Plus className="h-4 w-4 me-1" />{ar ? `بداية: ${s.name}` : `Starter: ${s.name}`}
                  </Button>
                ))}
                <Button variant="ghost" size="sm" onClick={() => startTemplate("progress")}>{ar ? "قالب تقدم فاضي" : "Blank progress template"}</Button>
                <Button variant="ghost" size="sm" onClick={() => startTemplate("nutrition")}>{ar ? "قالب تغذية فاضي" : "Blank nutrition template"}</Button>
              </div>
            </Can>
            {templates.length === 0 && !tplForm && (
              <p className="text-sm text-muted-foreground">{ar ? "لسه مفيش قوالب محفوظة للفرع ده." : "No saved templates for this branch yet."}</p>
            )}
            <div className="divide-y">
              {templates.map((tpl) => (
                <div key={tpl.id} className="flex items-center gap-3 py-3 flex-wrap">
                  <div className="flex-1 min-w-[180px]">
                    <div className="font-medium">{tpl.name}</div>
                    <div className="text-xs text-muted-foreground">{tpl.title}</div>
                  </div>
                  <Badge variant="outline">{tpl.kind === "progress" ? (ar ? "تقدم علاج طبيعي" : "Progress") : (ar ? "ملخص تغذية" : "Nutrition")}</Badge>
                  {!tpl.is_active && <Badge variant="secondary">{ar ? "مؤرشف" : "Archived"}</Badge>}
                  <Can permission="medical_records.edit">
                    <Button variant="ghost" size="sm" onClick={() => editTemplate(tpl)}><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="sm" onClick={() => toggleTemplate(tpl)}>
                      {tpl.is_active ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                    </Button>
                  </Can>
                </div>
              ))}
            </div>
          </Card>

          {tplForm && (
            <Card className="p-4 space-y-4">
              <h3 className="font-bold">
                {tplForm.id ? (ar ? "تعديل قالب" : "Edit template") : (ar ? "قالب جديد" : "New template")}
                {" — "}{tplForm.kind === "progress" ? (ar ? "تقدم علاج طبيعي" : "Progress") : (ar ? "ملخص تغذية" : "Nutrition")}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div><Label>{ar ? "اسم القالب" : "Template name"}</Label>
                  <Input dir="rtl" value={tplForm.name} onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })} /></div>
                <div><Label>{ar ? "عنوان التقرير المطبوع" : "Printed report title"}</Label>
                  <Input dir="rtl" value={tplForm.title} onChange={(e) => setTplForm({ ...tplForm, title: e.target.value })} /></div>
              </div>
              <div><Label>{ar ? "نص مقدمة ثابت" : "Fixed intro text"}</Label>
                <Textarea dir="rtl" value={tplForm.intro_text} onChange={(e) => setTplForm({ ...tplForm, intro_text: e.target.value })} /></div>
              <div><Label>{ar ? "نص ختامي ثابت" : "Fixed closing text"}</Label>
                <Textarea dir="rtl" value={tplForm.closing_text} onChange={(e) => setTplForm({ ...tplForm, closing_text: e.target.value })} /></div>
              <div className="space-y-2">
                <Label>{ar ? "الأقسام الظاهرة وعناوينها" : "Visible sections and headings"}</Label>
                {tplForm.sections.map((section, i) => (
                  <div key={section.key} className="flex items-center gap-3 flex-wrap">
                    <Switch
                      checked={section.visible}
                      onCheckedChange={(v) => setTplForm({
                        ...tplForm,
                        sections: tplForm.sections.map((s, j) => (j === i ? { ...s, visible: v } : s)),
                      })}
                    />
                    <span className="text-sm w-44">{SECTION_LABEL_AR[section.key]}</span>
                    <Input
                      dir="rtl" className="flex-1 min-w-[180px]" value={section.heading_ar ?? ""}
                      onChange={(e) => setTplForm({
                        ...tplForm,
                        sections: tplForm.sections.map((s, j) => (j === i ? { ...s, heading_ar: e.target.value } : s)),
                      })}
                    />
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Button onClick={saveTemplate} disabled={saving}>{ar ? "حفظ القالب" : "Save template"}</Button>
                <Button variant="ghost" onClick={() => setTplForm(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="loyalty" className="mt-4 space-y-4">
          <Card className="p-4 space-y-4">
            <h3 className="font-bold flex items-center gap-2"><Gift className="h-5 w-5" />{ar ? "قواعد كسب واستبدال النقاط للفرع" : "Branch loyalty earn/redeem rules"}</h3>
            <p className="text-sm text-muted-foreground">
              {ar
                ? "القواعد بتقترح النقاط بس — المنح والاستبدال يدوي وموثق من ملف المريض، ومفيش خصم تلقائي ولا تعديل فواتير ولا انتهاء صامت للنقاط."
                : "Rules only suggest points — granting and redeeming are manual and documented from the patient file; no automatic discounts, invoice edits or silent expiry."}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
              <div><Label>{ar ? "نقاط شراء/تجديد باقة" : "Points per package purchase/renewal"}</Label>
                <Input type="number" min="0" value={rulesForm.points_per_package} onChange={(e) => setRulesForm({ ...rulesForm, points_per_package: e.target.value })} /></div>
              <div><Label>{ar ? "نقاط إحالة حجزت فعلاً" : "Points per referral that booked"}</Label>
                <Input type="number" min="0" value={rulesForm.points_per_referral} onChange={(e) => setRulesForm({ ...rulesForm, points_per_referral: e.target.value })} /></div>
              <div><Label>{ar ? "نقاط الجلسة المنفذة" : "Points per executed session"}</Label>
                <Input type="number" min="0" value={rulesForm.points_per_session} onChange={(e) => setRulesForm({ ...rulesForm, points_per_session: e.target.value })} /></div>
              <div><Label>{ar ? "حد الاستبدال (تنبيه عرض)" : "Redemption threshold (display alert)"}</Label>
                <Input type="number" min="0" value={rulesForm.redeem_threshold_points} onChange={(e) => setRulesForm({ ...rulesForm, redeem_threshold_points: e.target.value })} /></div>
              <div><Label>{ar ? "انتهاء اختياري (أيام، تنبيه فقط)" : "Optional expiry days (warning only)"}</Label>
                <Input type="number" min="0" value={rulesForm.expiry_days} onChange={(e) => setRulesForm({ ...rulesForm, expiry_days: e.target.value })} /></div>
              <div className="flex items-end gap-2 pb-2">
                <Label>{ar ? "القواعد مفعّلة" : "Rules active"}</Label>
                <Switch checked={rulesForm.is_active} onCheckedChange={(v) => setRulesForm({ ...rulesForm, is_active: v })} />
              </div>
            </div>
            <div>
              <Label>{ar ? "قيمة الاستبدال كنص يعرضه الفرع" : "Redemption value text shown by the branch"}</Label>
              <Input dir="rtl" placeholder={ar ? "مثال: 200 نقطة = جلسة علاج طبيعي" : "e.g. 200 points = one session"}
                value={rulesForm.redemption_value_text} onChange={(e) => setRulesForm({ ...rulesForm, redemption_value_text: e.target.value })} />
            </div>
            <Can
              permission="invoices.edit"
              fallback={
                <Can permission="settings.edit" fallback={<p className="text-sm text-muted-foreground">{ar ? "حفظ قواعد النقاط بصلاحية تعديل الفواتير أو الإعدادات." : "Saving loyalty rules needs invoices or settings edit permission."}</p>}>
                  <Button onClick={saveRules} disabled={saving}>{ar ? "حفظ القواعد" : "Save rules"}</Button>
                </Can>
              }
            >
              <Button onClick={saveRules} disabled={saving}>{ar ? "حفظ القواعد" : "Save rules"}</Button>
            </Can>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
