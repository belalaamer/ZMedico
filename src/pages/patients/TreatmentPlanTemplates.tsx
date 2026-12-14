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
import {
  Archive, ArchiveRestore, LayoutTemplate, Pencil, Plus, Search, Trash2,
} from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { localDateOnly } from "@/lib/localDate";
import { toast } from "sonner";
import { Can } from "@/components/Can";
import { deskFailure } from "@/lib/deskFailure";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { GOAL_SCALES, isGoalKind, isMissingGoalsTableError, type GoalKind } from "@/lib/treatmentGoals";
import { EXERCISE_LIBRARY, isMissingHomeExerciseTableError } from "@/lib/homeExercises";
import {
  applyDraftToRows,
  buildApplyDraft,
  canApplyTemplate,
  emptyExerciseDraft,
  emptyGoalDraft,
  emptyTemplateDraft,
  exerciseDraftFromLibrary,
  isMissingTemplatesTableError,
  scopeTemplateExercises,
  scopeTemplateGoals,
  scopeTemplates,
  searchTemplates,
  starterTemplateDraft,
  STARTER_TEMPLATES,
  templateDraftToRows,
  templateFromPlan,
  templateToDraft,
  validateApplyDraft,
  validateTemplateDraft,
  type ApplyDraft,
  type DraftError,
  type PlanTemplate,
  type PlanTemplateExercise,
  type PlanTemplateGoal,
  type TemplateDraft,
} from "@/lib/planTemplates";

// Treatment-plan templates inside one plan card: clinic-owned bundles of
// suggested goals + suggested home exercises. Applying opens a review
// screen where the doctor edits doses/targets and MUST enter every
// baseline and every pain limit for this patient — templates never carry
// them, and saving is impossible while any is missing. Nothing is
// prescribed automatically and nothing is sent anywhere. Degrades safely
// while the migration is not applied to Production yet.
export default function TreatmentPlanTemplates({
  plan,
  patientId,
  onApplied,
}: {
  plan: any;
  patientId: string;
  onApplied?: () => void;
}) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const { user } = useAuth();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const today = localDateOnly(new Date());

  const [templates, setTemplates] = useState<PlanTemplate[]>([]);
  const [goalsByTemplate, setGoalsByTemplate] = useState<Record<string, PlanTemplateGoal[]>>({});
  const [exercisesByTemplate, setExercisesByTemplate] = useState<Record<string, PlanTemplateExercise[]>>({});
  const [notSetUp, setNotSetUp] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<{ templateId: string | null; draft: TemplateDraft } | null>(null);
  const [apply, setApply] = useState<ApplyDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    let query = (supabase as any)
      .from("treatment_plan_templates")
      .select("*")
      .order("created_at", { ascending: true });
    if (tenantId) query = query.eq("tenant_id", tenantId);
    const { data, error } = await query;
    if (error) {
      if (isMissingTemplatesTableError(error)) {
        setNotSetUp(true);
        setTemplates([]);
        return;
      }
      toast.error(deskFailure(error, lang, ar ? "تعذر تحميل القوالب" : "Could not load templates").title);
      return;
    }
    setNotSetUp(false);
    const scoped = scopeTemplates((data ?? []) as PlanTemplate[], tenantId);
    setTemplates(scoped);
    if (!scoped.length) {
      setGoalsByTemplate({});
      setExercisesByTemplate({});
      return;
    }
    const ids = scoped.map((t) => t.id);
    const [goalRes, exerciseRes] = await Promise.all([
      (supabase as any).from("treatment_plan_template_goals").select("*").in("template_id", ids).order("sort_order", { ascending: true }),
      (supabase as any).from("treatment_plan_template_exercises").select("*").in("template_id", ids).order("sort_order", { ascending: true }),
    ]);
    if (goalRes.error || exerciseRes.error) {
      const itemError = goalRes.error ?? exerciseRes.error;
      if (isMissingTemplatesTableError(itemError)) setNotSetUp(true);
      else toast.error(deskFailure(itemError, lang, ar ? "تعذر تحميل بنود القوالب" : "Could not load template items").title);
      return;
    }
    const goalMap: Record<string, PlanTemplateGoal[]> = {};
    for (const t of scoped) {
      goalMap[t.id] = scopeTemplateGoals((goalRes.data ?? []) as PlanTemplateGoal[], tenantId, t.id);
    }
    const exerciseMap: Record<string, PlanTemplateExercise[]> = {};
    for (const t of scoped) {
      exerciseMap[t.id] = scopeTemplateExercises((exerciseRes.data ?? []) as PlanTemplateExercise[], tenantId, t.id);
    }
    setGoalsByTemplate(goalMap);
    setExercisesByTemplate(exerciseMap);
  }, [tenantId, lang, ar]);

  useEffect(() => { load(); }, [load]);

  const activeTemplates = useMemo(
    () => templates.filter((t) => canApplyTemplate(t, tenantId)),
    [templates, tenantId],
  );
  const visibleTemplates = useMemo(
    () => searchTemplates(showArchived ? templates : activeTemplates, search),
    [templates, activeTemplates, search, showArchived],
  );

  const errorText = (errors: DraftError[]): string => {
    const first = errors[0];
    if (!first) return "";
    const at = first.index != null ? ` (${first.index + 1})` : "";
    const map: Record<string, [string, string]> = {
      name_required: ["اسم القالب مطلوب", "Template name is required"],
      no_items: ["لازم بند واحد على الأقل (هدف أو تمرين)", "At least one item (goal or exercise) is required"],
      baseline_required: ["قيمة البداية مطلوبة لكل هدف — الطبيب يدخلها للمريض ده", "Baseline is required for every goal — entered by the doctor for this patient"],
      baseline_out_of_scale: ["قيمة بداية خارج المقياس", "Baseline out of scale"],
      target_required: ["القيمة المستهدفة مطلوبة لكل هدف", "Target is required for every goal"],
      target_out_of_scale: ["قيمة مستهدفة خارج المقياس", "Target out of scale"],
      goal_target_out_of_scale: ["قيمة مستهدفة مقترحة خارج المقياس", "Suggested target out of scale"],
      pain_limit_required: ["حد الألم مطلوب لكل تمرين — الطبيب يحدده للمريض ده", "Pain limit is required for every exercise — set by the doctor for this patient"],
      pain_limit_out_of_range: ["حد الألم لازم يكون بين 0 و10", "Pain limit must be between 0 and 10"],
      exercise_name_required: ["اسم التمرين مطلوب", "Exercise name is required"],
      exercise_dose_out_of_range: ["جرعة تمرين خارج الحدود المسموحة", "Exercise dose out of allowed range"],
      goal_weeks_out_of_range: ["مدة الهدف بالأسابيع لازم تكون بين 1 و52", "Goal duration in weeks must be 1-52"],
      exercise_weeks_out_of_range: ["مدة التمرين بالأسابيع لازم تكون بين 1 و52", "Exercise duration in weeks must be 1-52"],
    };
    const pair = map[first.code] ?? ["راجع البيانات المدخلة", "Review the entered data"];
    return (ar ? pair[0] : pair[1]) + at;
  };

  const kindLabel = (kind: GoalKind) =>
    kind === "pain" ? (ar ? "الألم" : "Pain")
      : kind === "rom" ? (ar ? "المدى الحركي" : "Range of motion")
        : (ar ? "قوة العضلات" : "Muscle strength");

  const openEditor = (templateId: string | null, draft: TemplateDraft) => {
    setManageOpen(false);
    setEditor({ templateId, draft });
  };

  const createFromPlan = async () => {
    const [goalRes, exerciseRes] = await Promise.all([
      (supabase as any).from("treatment_plan_goals").select("*").eq("treatment_plan_id", plan.id).order("created_at", { ascending: true }),
      (supabase as any).from("home_exercise_prescriptions").select("*").eq("treatment_plan_id", plan.id).order("created_at", { ascending: true }),
    ]);
    if (goalRes.error && !isMissingGoalsTableError(goalRes.error)) {
      toast.error(deskFailure(goalRes.error, lang, ar ? "تعذر تحميل أهداف الخطة" : "Could not load plan goals").title);
      return;
    }
    if (exerciseRes.error && !isMissingHomeExerciseTableError(exerciseRes.error)) {
      toast.error(deskFailure(exerciseRes.error, lang, ar ? "تعذر تحميل تمارين الخطة" : "Could not load plan exercises").title);
      return;
    }
    const goals = (goalRes.data ?? []).filter((g: any) => !tenantId || g.tenant_id === tenantId);
    const exercises = (exerciseRes.data ?? []).filter((rx: any) => !tenantId || rx.tenant_id === tenantId);
    if (!goals.length && !exercises.length) {
      toast.error(ar
        ? "الخطة دي لسه مفيهاش أهداف أو تمارين يتعمل منها قالب"
        : "This plan has no goals or exercises to build a template from yet");
      return;
    }
    const planName = (ar ? plan.name_ar || plan.name_en : plan.name_en || plan.name_ar) || "";
    openEditor(null, templateFromPlan({
      name_ar: planName ? `${planName} — قالب` : "",
      goals,
      exercises,
      today,
    }));
    toast.success(ar
      ? "اتنسخت بنية الخطة بس — قيم البداية وحدود الألم ما اتنسختش"
      : "Plan structure copied — baselines and pain limits were not copied");
  };

  const saveEditor = async () => {
    if (!editor) return;
    const errors = validateTemplateDraft(editor.draft);
    if (errors.length) { toast.error(errorText(errors)); return; }
    if (!tenantId) {
      toast.error(ar ? "تعذر تحديد العيادة الحالية" : "Could not resolve the current clinic");
      return;
    }
    setSaving(true);
    const rows = templateDraftToRows(editor.draft, tenantId, user?.id ?? null);
    let templateId = editor.templateId;
    if (templateId) {
      const { created_by: _createdBy, ...patch } = rows.template as any;
      const { data, error } = await (supabase as any)
        .from("treatment_plan_templates")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", templateId)
        .eq("tenant_id", tenantId)
        .select("id");
      if (error || rowsWritten(data) === 0) {
        setSaving(false);
        toast.error(error ? deskFailure(error, lang, ar ? "تعذر حفظ القالب" : "Could not save template").title : notConfirmedCopy(lang, "save"));
        return;
      }
    } else {
      const { data, error } = await (supabase as any)
        .from("treatment_plan_templates")
        .insert(rows.template)
        .select("id")
        .single();
      if (error || !data?.id) {
        setSaving(false);
        if (error && isMissingTemplatesTableError(error)) setNotSetUp(true);
        toast.error(error ? deskFailure(error, lang, ar ? "تعذر حفظ القالب" : "Could not save template").title : notConfirmedCopy(lang, "save"));
        return;
      }
      templateId = data.id;
    }
    // Insert the new items first, then remove the old ones, so a failed
    // insert never leaves an edited template empty.
    const oldGoalIds = editor.templateId ? (goalsByTemplate[editor.templateId] ?? []).map((g) => g.id) : [];
    const oldExerciseIds = editor.templateId ? (exercisesByTemplate[editor.templateId] ?? []).map((e) => e.id) : [];
    const goalInsert = rows.goals.length
      ? await (supabase as any).from("treatment_plan_template_goals")
          .insert(rows.goals.map((g) => ({ ...g, template_id: templateId }))).select("id")
      : { data: [], error: null };
    const exerciseInsert = rows.exercises.length
      ? await (supabase as any).from("treatment_plan_template_exercises")
          .insert(rows.exercises.map((e) => ({ ...e, template_id: templateId }))).select("id")
      : { data: [], error: null };
    if (goalInsert.error || exerciseInsert.error) {
      setSaving(false);
      const itemError = goalInsert.error ?? exerciseInsert.error;
      toast.error(deskFailure(itemError, lang, ar ? "تعذر حفظ بنود القالب — راجع القالب قبل استخدامه" : "Could not save template items — review the template before using it").title);
      load();
      return;
    }
    if (oldGoalIds.length) {
      await (supabase as any).from("treatment_plan_template_goals").delete().in("id", oldGoalIds).eq("tenant_id", tenantId);
    }
    if (oldExerciseIds.length) {
      await (supabase as any).from("treatment_plan_template_exercises").delete().in("id", oldExerciseIds).eq("tenant_id", tenantId);
    }
    setSaving(false);
    setEditor(null);
    toast.success(ar ? "تم حفظ القالب" : "Template saved");
    load();
  };

  const setArchived = async (template: PlanTemplate, archived: boolean) => {
    if (!tenantId) return;
    const { data, error } = await (supabase as any)
      .from("treatment_plan_templates")
      .update({ status: archived ? "archived" : "active", updated_at: new Date().toISOString() })
      .eq("id", template.id)
      .eq("tenant_id", tenantId)
      .select("id");
    if (error || rowsWritten(data) === 0) {
      toast.error(error ? deskFailure(error, lang, ar ? "تعذر تحديث القالب" : "Could not update template").title : notConfirmedCopy(lang, "save"));
      return;
    }
    toast.success(ar
      ? archived ? "اتأرشف القالب — الخطط اللي اتعملت منه قبل كده ما اتمسّتش" : "رجع القالب نشط"
      : archived ? "Template archived — plans already created from it are untouched" : "Template restored");
    load();
  };

  const openApply = (template: PlanTemplate) => {
    if (!canApplyTemplate(template, tenantId)) {
      toast.error(ar ? "القالب ده مش متاح للتطبيق" : "This template is not available to apply");
      return;
    }
    setManageOpen(false);
    setApply(buildApplyDraft(
      template,
      goalsByTemplate[template.id] ?? [],
      exercisesByTemplate[template.id] ?? [],
    ));
  };

  const applyErrors = useMemo(() => (apply ? validateApplyDraft(apply) : []), [apply]);

  const saveApply = async () => {
    if (!apply) return;
    if (applyErrors.length) { toast.error(errorText(applyErrors)); return; }
    if (!tenantId) {
      toast.error(ar ? "تعذر تحديد العيادة الحالية" : "Could not resolve the current clinic");
      return;
    }
    const rows = applyDraftToRows(apply, {
      tenantId,
      branchId: plan.branch_id ?? currentBranchId,
      treatmentPlanId: plan.id,
      patientId,
      today,
      createdBy: user?.id ?? null,
    });
    if (!rows) { toast.error(errorText(validateApplyDraft(apply))); return; }
    setSaving(true);
    let goalsSaved = 0;
    if (rows.goalRows.length) {
      const { data, error } = await (supabase as any)
        .from("treatment_plan_goals").insert(rows.goalRows).select("id");
      if (error || rowsWritten(data) !== rows.goalRows.length) {
        setSaving(false);
        if (error && isMissingGoalsTableError(error)) {
          toast.error(ar ? "الأهداف لسه ما اتفعّلتش على السيستم" : "Goals are not set up on the system yet");
        } else {
          toast.error(error ? deskFailure(error, lang, ar ? "تعذر حفظ الأهداف" : "Could not save goals").title : notConfirmedCopy(lang, "save"));
        }
        return;
      }
      goalsSaved = rows.goalRows.length;
    }
    if (rows.exerciseRows.length) {
      const { data, error } = await (supabase as any)
        .from("home_exercise_prescriptions").insert(rows.exerciseRows).select("id");
      if (error || rowsWritten(data) !== rows.exerciseRows.length) {
        setSaving(false);
        // Name the half that survived instead of claiming full success.
        toast.error(ar
          ? `اتحفظ ${goalsSaved} هدف، لكن التمارين ما اتحفظتش${error ? ` (${deskFailure(error, lang, "تعذر حفظ التمارين").title})` : ""} — راجع قسم التمارين`
          : `${goalsSaved} goal(s) saved, but the exercises were not — check the exercises section`);
        onApplied?.();
        return;
      }
    }
    setSaving(false);
    // Memory feeding is prepare-only (templateAppliedMemoryFact): nothing
    // is retained while the patient-memory tenant flag is off.
    setApply(null);
    toast.success(ar ? "اتطبق القالب على خطة المريض" : "Template applied to the patient's plan");
    onApplied?.();
  };

  const draft = editor?.draft;
  const setDraft = (next: TemplateDraft) => setEditor((current) => current && { ...current, draft: next });

  const numField = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    required = false,
  ) => (
    <div className="space-y-1">
      <Label>{label}{required ? " *" : ""}</Label>
      <Input
        type="number"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={required && value.trim() === "" ? "border-destructive/60" : undefined}
      />
    </div>
  );

  return (
    <div className="border-t pt-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <LayoutTemplate className="size-4" />
          {ar ? "قوالب خطط العلاج" : "Treatment-plan templates"}
        </div>
        {!notSetUp && (
          <Can permission="treatment_plans.edit">
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => setManageOpen(true)}>
              {ar ? "إدارة وتطبيق القوالب" : "Manage & apply templates"}
            </Button>
          </Can>
        )}
      </div>

      {notSetUp ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "قوالب خطط العلاج لسه ما اتفعّلتش على السيستم — هتظهر هنا بعد تطبيق تحديث قاعدة البيانات."
            : "Treatment-plan templates are not set up on the system yet — they will appear here after the database update is applied."}
        </p>
      ) : activeTemplates.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "لسه مفيش قوالب — اعمل قالب من خطة موجودة أو من الصفر أو من قالب بداية مقترح، وبعدين طبّقه على أي مريض بمراجعة الطبيب."
            : "No templates yet — create one from an existing plan, from scratch, or from a starter suggestion, then apply it with doctor review."}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {activeTemplates.map((template) => (
            <span key={template.id} className="inline-flex items-center gap-2 border rounded-md px-2 py-1 text-xs bg-muted/20">
              <span className="font-medium">{template.name_ar}</span>
              <span className="text-muted-foreground">
                {(goalsByTemplate[template.id] ?? []).length} {ar ? "هدف" : "goals"} · {(exercisesByTemplate[template.id] ?? []).length} {ar ? "تمرين" : "exercises"}
              </span>
              <Can permission="treatment_plans.edit">
                <Button size="sm" variant="outline" className="min-h-9" onClick={() => openApply(template)}>
                  {ar ? "تطبيق" : "Apply"}
                </Button>
              </Can>
            </span>
          ))}
        </div>
      )}

      {/* Manage dialog: search, apply, edit, archive, create, starters */}
      <Dialog open={manageOpen} onOpenChange={setManageOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{ar ? "قوالب خطط العلاج" : "Treatment-plan templates"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex gap-2 flex-wrap">
              <div className="relative flex-1 min-w-40">
                <Search className="size-4 absolute top-1/2 -translate-y-1/2 start-2 text-muted-foreground" />
                <Input
                  dir="auto"
                  className="ps-8"
                  placeholder={ar ? "ابحث بالاسم أو الحالة" : "Search by name or condition"}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <Button
                size="sm"
                variant={showArchived ? "default" : "outline"}
                className="min-h-11 sm:min-h-9"
                onClick={() => setShowArchived(!showArchived)}
              >
                {ar ? "المؤرشفة" : "Archived"}
              </Button>
            </div>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={createFromPlan}>
                <Plus className="size-4 me-1" />{ar ? "قالب من الخطة دي" : "Template from this plan"}
              </Button>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => openEditor(null, emptyTemplateDraft())}>
                <Plus className="size-4 me-1" />{ar ? "قالب من الصفر" : "Template from scratch"}
              </Button>
            </div>
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">
                {ar ? "قوالب بداية مقترحة — عدّلها واحفظ نسخة العيادة قبل أول استخدام" : "Starter suggestions — edit and save the clinic copy before first use"}
              </div>
              <div className="flex gap-2 flex-wrap">
                {STARTER_TEMPLATES.map((starter) => (
                  <Button
                    key={starter.key}
                    size="sm"
                    variant="secondary"
                    className="min-h-11 sm:min-h-9"
                    onClick={() => {
                      const starterDraft = starterTemplateDraft(starter.key);
                      if (starterDraft) openEditor(null, starterDraft);
                    }}
                  >
                    {starter.condition_label}
                  </Button>
                ))}
              </div>
            </div>
            {visibleTemplates.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {ar ? "مفيش قوالب مطابقة" : "No matching templates"}
              </p>
            ) : (
              <div className="space-y-2">
                {visibleTemplates.map((template) => (
                  <div key={template.id} className="border rounded-md p-3 space-y-1 bg-muted/20">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-sm font-medium">{template.name_ar}</span>
                        {template.condition_label && <Badge variant="outline">{template.condition_label}</Badge>}
                        {template.status === "archived" && (
                          <Badge variant="secondary">{ar ? "مؤرشف" : "Archived"}</Badge>
                        )}
                      </div>
                      <div className="flex gap-1 flex-wrap">
                        {template.status === "active" && (
                          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => openApply(template)}>
                            {ar ? "تطبيق على الخطة دي" : "Apply to this plan"}
                          </Button>
                        )}
                        <Button
                          size="sm" variant="ghost" className="min-h-11 sm:min-h-9"
                          onClick={() => openEditor(template.id, templateToDraft(
                            template,
                            goalsByTemplate[template.id] ?? [],
                            exercisesByTemplate[template.id] ?? [],
                          ))}
                        >
                          <Pencil className="size-4 me-1" />{ar ? "تعديل" : "Edit"}
                        </Button>
                        {template.status === "active" ? (
                          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setArchived(template, true)}>
                            <Archive className="size-4 me-1" />{ar ? "أرشفة" : "Archive"}
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setArchived(template, false)}>
                            <ArchiveRestore className="size-4 me-1" />{ar ? "استعادة" : "Restore"}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {(goalsByTemplate[template.id] ?? []).length} {ar ? "هدف مقترح" : "suggested goals"} · {(exercisesByTemplate[template.id] ?? []).length} {ar ? "تمرين مقترح" : "suggested exercises"}
                      {template.description_ar ? ` · ${template.description_ar}` : ""}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Editor dialog: create / edit a template (structure only) */}
      <Dialog open={!!editor} onOpenChange={(o) => { if (!o) setEditor(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editor?.templateId
                ? ar ? "تعديل قالب" : "Edit template"
                : ar ? "قالب خطة علاج جديد" : "New treatment-plan template"}
            </DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                {ar
                  ? "القالب يشيل بنية مقترحة بس: أهداف وجرعات. قيم البداية وحد الألم ما بيتحفظوش في القالب أبداً — الطبيب يدخلهم لكل مريض وقت التطبيق."
                  : "A template holds suggested structure only: goals and doses. Baselines and pain limits are never stored in a template — the doctor enters them per patient when applying."}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{ar ? "اسم القالب" : "Template name"} *</Label>
                  <Input dir="auto" value={draft.name_ar} onChange={(e) => setDraft({ ...draft, name_ar: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label>{ar ? "الحالة المستهدفة" : "Target condition"}</Label>
                  <Input dir="auto" value={draft.condition_label} onChange={(e) => setDraft({ ...draft, condition_label: e.target.value })} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label>{ar ? "وصف (اختياري)" : "Description (optional)"}</Label>
                  <Input dir="auto" value={draft.description_ar} onChange={(e) => setDraft({ ...draft, description_ar: e.target.value })} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label>{ar ? "ملاحظات عامة (اختياري)" : "General notes (optional)"}</Label>
                  <Textarea dir="auto" rows={2} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">{ar ? "أهداف مقترحة" : "Suggested goals"}</span>
                  <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9"
                    onClick={() => setDraft({ ...draft, goals: [...draft.goals, emptyGoalDraft()] })}>
                    <Plus className="size-4 me-1" />{ar ? "هدف" : "Goal"}
                  </Button>
                </div>
                {draft.goals.map((goal, index) => (
                  <div key={index} className="border rounded-md p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 bg-muted/20">
                    <div className="space-y-1">
                      <Label>{ar ? "النوع" : "Type"}</Label>
                      <Select
                        value={goal.kind}
                        onValueChange={(v) => {
                          if (!isGoalKind(v)) return;
                          const goals = [...draft.goals];
                          goals[index] = { ...goal, kind: v };
                          setDraft({ ...draft, goals });
                        }}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="pain">{ar ? "الألم (0–10)" : "Pain (0–10)"}</SelectItem>
                          <SelectItem value="rom">{ar ? "المدى الحركي (درجات)" : "ROM (degrees)"}</SelectItem>
                          <SelectItem value="strength">{ar ? "قوة العضلات (0–5)" : "Strength (0–5)"}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label>{ar ? "الحركة أو المنطقة" : "Movement or area"}</Label>
                      <Input dir="auto" value={goal.label_ar} onChange={(e) => {
                        const goals = [...draft.goals];
                        goals[index] = { ...goal, label_ar: e.target.value };
                        setDraft({ ...draft, goals });
                      }} />
                    </div>
                    {numField(
                      `${ar ? "مستهدف مقترح" : "Suggested target"} (${GOAL_SCALES[goal.kind].unit})`,
                      goal.suggested_target_value,
                      (value) => {
                        const goals = [...draft.goals];
                        goals[index] = { ...goal, suggested_target_value: value };
                        setDraft({ ...draft, goals });
                      },
                    )}
                    <div className="flex items-end gap-2">
                      <div className="flex-1">
                        {numField(ar ? "مدة مقترحة (أسابيع)" : "Suggested weeks", goal.suggested_duration_weeks, (value) => {
                          const goals = [...draft.goals];
                          goals[index] = { ...goal, suggested_duration_weeks: value };
                          setDraft({ ...draft, goals });
                        })}
                      </div>
                      <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9"
                        onClick={() => setDraft({ ...draft, goals: draft.goals.filter((_, i) => i !== index) })}>
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-sm font-medium">{ar ? "تمارين مقترحة" : "Suggested exercises"}</span>
                  <div className="flex gap-2">
                    <Select
                      value=""
                      onValueChange={(key) => {
                        const item = exerciseDraftFromLibrary(key);
                        if (item) setDraft({ ...draft, exercises: [...draft.exercises, item] });
                      }}
                    >
                      <SelectTrigger className="w-44 min-h-11 sm:min-h-9">
                        <SelectValue placeholder={ar ? "من المكتبة" : "From library"} />
                      </SelectTrigger>
                      <SelectContent>
                        {EXERCISE_LIBRARY.map((item) => (
                          <SelectItem key={item.key} value={item.key}>
                            {item.body_area_ar} — {item.name_ar}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9"
                      onClick={() => setDraft({ ...draft, exercises: [...draft.exercises, emptyExerciseDraft()] })}>
                      <Plus className="size-4 me-1" />{ar ? "حر" : "Free"}
                    </Button>
                  </div>
                </div>
                {draft.exercises.map((exercise, index) => {
                  const patch = (changes: Partial<typeof exercise>) => {
                    const exercises = [...draft.exercises];
                    exercises[index] = { ...exercise, ...changes };
                    setDraft({ ...draft, exercises });
                  };
                  return (
                    <div key={index} className="border rounded-md p-3 space-y-3 bg-muted/20">
                      <div className="flex items-end gap-2">
                        <div className="flex-1 space-y-1">
                          <Label>{ar ? "اسم التمرين" : "Exercise name"} *</Label>
                          <Input dir="auto" value={exercise.name_ar} onChange={(e) => patch({ name_ar: e.target.value })} />
                        </div>
                        <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9"
                          onClick={() => setDraft({ ...draft, exercises: draft.exercises.filter((_, i) => i !== index) })}>
                          <Trash2 className="size-4 text-destructive" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {numField(ar ? "مجموعات" : "Sets", exercise.sets, (v) => patch({ sets: v }), true)}
                        {numField(ar ? "تكرارات" : "Reps", exercise.reps, (v) => patch({ reps: v }))}
                        {numField(ar ? "ثواني ثبات" : "Hold seconds", exercise.hold_seconds, (v) => patch({ hold_seconds: v }))}
                        {numField(ar ? "مرات يومياً" : "Times/day", exercise.times_per_day, (v) => patch({ times_per_day: v }), true)}
                        {numField(ar ? "أيام أسبوعياً" : "Days/week", exercise.days_per_week, (v) => patch({ days_per_week: v }), true)}
                        {numField(ar ? "مدة مقترحة (أسابيع)" : "Suggested weeks", exercise.suggested_duration_weeks, (v) => patch({ suggested_duration_weeks: v }))}
                      </div>
                      <div className="space-y-1">
                        <Label>{ar ? "التعليمات بالعربي" : "Instructions (Arabic)"}</Label>
                        <Textarea dir="auto" rows={2} value={exercise.instructions_ar}
                          onChange={(e) => patch({ instructions_ar: e.target.value })} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditor(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={saveEditor} className="gradient-primary text-primary-foreground">
              {ar ? "حفظ القالب" : "Save template"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Apply review dialog: doctor enters baselines + pain limits */}
      <Dialog open={!!apply} onOpenChange={(o) => { if (!o) setApply(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {ar ? `تطبيق قالب «${apply?.template_name ?? ""}»` : `Apply template "${apply?.template_name ?? ""}"`}
            </DialogTitle>
          </DialogHeader>
          {apply && (
            <div className="space-y-4">
              <p className="text-xs border border-amber-500/40 bg-amber-500/10 rounded-md p-2">
                {ar
                  ? "راجع كل بند وعدّله للمريض ده. قيمة البداية لكل هدف وحد الألم لكل تمرين لازم الطبيب يدخلهم بنفسه — القالب ما بيجيبهمش، والحفظ مش هيتم لو أي واحد ناقص."
                  : "Review and adjust every item for this patient. The baseline for each goal and the pain limit for each exercise must be entered by the doctor — the template does not carry them, and saving is blocked while any is missing."}
              </p>

              {apply.goals.length > 0 && (
                <div className="space-y-2">
                  <span className="text-sm font-medium">{ar ? "الأهداف" : "Goals"}</span>
                  {apply.goals.map((goal, index) => {
                    const patch = (changes: Partial<typeof goal>) => {
                      const goals = [...apply.goals];
                      goals[index] = { ...goal, ...changes };
                      setApply({ ...apply, goals });
                    };
                    return (
                      <div key={index} className="border rounded-md p-3 space-y-3 bg-muted/20">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-sm font-medium">
                            {goal.label_ar || kindLabel(goal.kind)}
                            <Badge variant="outline" className="ms-2">{kindLabel(goal.kind)}</Badge>
                          </span>
                          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9"
                            onClick={() => setApply({ ...apply, goals: apply.goals.filter((_, i) => i !== index) })}>
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {numField(`${ar ? "قيمة البداية" : "Baseline"} (${goal.unit})`, goal.baseline, (v) => patch({ baseline: v }), true)}
                          {numField(`${ar ? "المستهدف" : "Target"} (${goal.unit})`, goal.target, (v) => patch({ target: v }), true)}
                          {numField(ar ? "المدة (أسابيع)" : "Duration (weeks)", goal.duration_weeks, (v) => patch({ duration_weeks: v }))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {apply.exercises.length > 0 && (
                <div className="space-y-2">
                  <span className="text-sm font-medium">{ar ? "التمارين المنزلية" : "Home exercises"}</span>
                  {apply.exercises.map((exercise, index) => {
                    const patch = (changes: Partial<typeof exercise>) => {
                      const exercises = [...apply.exercises];
                      exercises[index] = { ...exercise, ...changes };
                      setApply({ ...apply, exercises });
                    };
                    return (
                      <div key={index} className="border rounded-md p-3 space-y-3 bg-muted/20">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-sm font-medium">
                            {exercise.name_ar}
                            {exercise.body_area && <Badge variant="outline" className="ms-2">{exercise.body_area}</Badge>}
                          </span>
                          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9"
                            onClick={() => setApply({ ...apply, exercises: apply.exercises.filter((_, i) => i !== index) })}>
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        </div>
                        {exercise.instructions_ar && (
                          <p className="text-xs text-muted-foreground" dir="auto">{exercise.instructions_ar}</p>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {numField(ar ? "حد الألم (0–10)" : "Pain limit (0–10)", exercise.pain_limit, (v) => patch({ pain_limit: v }), true)}
                          {numField(ar ? "مجموعات" : "Sets", exercise.sets, (v) => patch({ sets: v }), true)}
                          {numField(ar ? "تكرارات" : "Reps", exercise.reps, (v) => patch({ reps: v }))}
                          {numField(ar ? "ثواني ثبات" : "Hold seconds", exercise.hold_seconds, (v) => patch({ hold_seconds: v }))}
                          {numField(ar ? "مرات يومياً" : "Times/day", exercise.times_per_day, (v) => patch({ times_per_day: v }), true)}
                          {numField(ar ? "أيام أسبوعياً" : "Days/week", exercise.days_per_week, (v) => patch({ days_per_week: v }), true)}
                          {numField(ar ? "المدة (أسابيع)" : "Duration (weeks)", exercise.duration_weeks, (v) => patch({ duration_weeks: v }))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {applyErrors.length > 0 && (
                <p className="text-xs text-destructive">{errorText(applyErrors)}</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setApply(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button
              disabled={saving || applyErrors.length > 0}
              onClick={saveApply}
              className="gradient-primary text-primary-foreground"
            >
              {ar ? "حفظ على خطة المريض" : "Save to patient plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
