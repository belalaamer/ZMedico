import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Plus, Target, TrendingDown, TrendingUp, Minus, CheckCircle2 } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import { toast } from "sonner";
import { Can } from "@/components/Can";
import { deskFailure } from "@/lib/deskFailure";
import {
  GOAL_SCALES,
  goalProgressPercent,
  goalTrend,
  isGoalKind,
  isMissingGoalsTableError,
  latestMeasurementByGoal,
  scopeGoals,
  validateGoalValue,
  type GoalKind,
  type GoalMeasurement,
  type TreatmentGoal,
} from "@/lib/treatmentGoals";

// Measurable goals inside one treatment plan (phase 2): pain / ROM /
// strength with baseline, target, dated measurements, and a computed
// progress bar. Degrades safely while the goals migration is not applied
// to Production yet: the section explains itself instead of breaking.
export default function TreatmentPlanGoals({
  plan,
  patientId,
  sessions,
}: {
  plan: any;
  patientId: string;
  sessions: any[];
}) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const { user } = useAuth();
  const tenantId = (subscription as any)?.tenant_id ?? null;

  const [goals, setGoals] = useState<TreatmentGoal[]>([]);
  const [measurements, setMeasurements] = useState<GoalMeasurement[]>([]);
  const [notSetUp, setNotSetUp] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [measureGoal, setMeasureGoal] = useState<TreatmentGoal | null>(null);
  const [saving, setSaving] = useState(false);
  const [goalForm, setGoalForm] = useState({
    kind: "pain" as GoalKind,
    label: "",
    baseline: "",
    target: "",
    target_date: "",
  });
  const [measureForm, setMeasureForm] = useState({
    value: "",
    measured_at: localDateOnly(new Date()),
    session_id: "",
    note: "",
  });

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any)
      .from("treatment_plan_goals")
      .select("*")
      .eq("treatment_plan_id", plan.id)
      .order("created_at", { ascending: true });
    if (error) {
      if (isMissingGoalsTableError(error)) {
        setNotSetUp(true);
        setGoals([]);
        setMeasurements([]);
        return;
      }
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    setNotSetUp(false);
    const scoped = scopeGoals((data ?? []) as TreatmentGoal[], tenantId, plan.id);
    setGoals(scoped);
    if (scoped.length) {
      const { data: m, error: mError } = await (supabase as any)
        .from("treatment_goal_measurements")
        .select("*")
        .in("goal_id", scoped.map((g) => g.id))
        .order("measured_at", { ascending: true });
      if (mError && !isMissingGoalsTableError(mError)) toast.error(deskFailure(mError, lang, ar ? "تعذر تحميل القياسات" : "Could not load measurements").title);
      setMeasurements((m ?? []) as GoalMeasurement[]);
    } else {
      setMeasurements([]);
    }
  }, [plan.id, tenantId, lang, ar]);

  useEffect(() => { load(); }, [load]);

  const latestByGoal = useMemo(
    () => latestMeasurementByGoal(measurements, tenantId),
    [measurements, tenantId],
  );

  const kindLabel = (kind: GoalKind) =>
    kind === "pain"
      ? ar ? "الألم" : "Pain"
      : kind === "rom"
        ? ar ? "المدى الحركي" : "Range of motion"
        : ar ? "قوة العضلات" : "Muscle strength";

  const createGoal = async () => {
    const baseline = Number(goalForm.baseline);
    const target = Number(goalForm.target);
    if (!validateGoalValue(goalForm.kind, baseline) || !validateGoalValue(goalForm.kind, target)) {
      const scale = GOAL_SCALES[goalForm.kind];
      toast.error(ar
        ? `القيم لازم تكون بين ${scale.min} و${scale.max}`
        : `Values must be between ${scale.min} and ${scale.max}`);
      return;
    }
    if (!tenantId) {
      toast.error(ar ? "تعذر تحديد العيادة الحالية" : "Could not resolve the current clinic");
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).from("treatment_plan_goals").insert({
      tenant_id: tenantId,
      branch_id: plan.branch_id ?? currentBranchId,
      treatment_plan_id: plan.id,
      patient_id: patientId,
      kind: goalForm.kind,
      label_ar: ar ? goalForm.label || null : null,
      label_en: ar ? null : goalForm.label || null,
      unit: GOAL_SCALES[goalForm.kind].unit,
      baseline_value: baseline,
      target_value: target,
      target_date: goalForm.target_date || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) {
      if (isMissingGoalsTableError(error)) setNotSetUp(true);
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    setGoalOpen(false);
    setGoalForm({ kind: "pain", label: "", baseline: "", target: "", target_date: "" });
    toast.success(ar ? "تمت إضافة الهدف" : "Goal added");
    load();
  };

  const addMeasurement = async () => {
    if (!measureGoal) return;
    const value = Number(measureForm.value);
    if (!validateGoalValue(measureGoal.kind, value)) {
      const scale = GOAL_SCALES[measureGoal.kind];
      toast.error(ar
        ? `القياس لازم يكون بين ${scale.min} و${scale.max}`
        : `Measurement must be between ${scale.min} and ${scale.max}`);
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).from("treatment_goal_measurements").insert({
      tenant_id: measureGoal.tenant_id,
      goal_id: measureGoal.id,
      treatment_session_id: measureForm.session_id || null,
      measured_at: measureForm.measured_at,
      value,
      note: measureForm.note || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) { toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title); return; }
    // Memory feeding is prepare-only (measurementMemoryFact): nothing is
    // retained while the patient-memory tenant flag is off.
    setMeasureGoal(null);
    setMeasureForm({ value: "", measured_at: localDateOnly(new Date()), session_id: "", note: "" });
    toast.success(ar ? "تم تسجيل القياس" : "Measurement recorded");
    load();
  };

  const trendBadge = (goal: TreatmentGoal) => {
    const trend = goalTrend(goal, latestByGoal.get(goal.id) ?? null);
    const map = {
      improving: { icon: TrendingUp, text: ar ? "بيتحسن" : "Improving", cls: "text-success" },
      stable: { icon: Minus, text: ar ? "ثابت" : "Stable", cls: "text-muted-foreground" },
      regressing: { icon: TrendingDown, text: ar ? "بيتراجع" : "Regressing", cls: "text-destructive" },
      achieved: { icon: CheckCircle2, text: ar ? "اتحقق" : "Achieved", cls: "text-success" },
      no_data: { icon: Minus, text: ar ? "لسه مفيش قياس" : "No measurement yet", cls: "text-muted-foreground" },
    } as const;
    const item = map[trend];
    const Icon = item.icon;
    return (
      <span className={`inline-flex items-center gap-1 text-xs ${item.cls}`}>
        <Icon className="size-3.5" />{item.text}
      </span>
    );
  };

  return (
    <div className="border-t pt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Target className="size-4" />
          {ar ? "أهداف قابلة للقياس" : "Measurable goals"}
        </div>
        {!notSetUp && (
          <Can permission="treatment_plans.edit">
            <Dialog open={goalOpen} onOpenChange={setGoalOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9">
                  <Plus className="size-4 me-1" />{ar ? "هدف جديد" : "New goal"}
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{ar ? "إضافة هدف قابل للقياس" : "Add measurable goal"}</DialogTitle>
                </DialogHeader>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>{ar ? "نوع الهدف" : "Goal type"}</Label>
                    <Select
                      value={goalForm.kind}
                      onValueChange={(v) => isGoalKind(v) && setGoalForm({ ...goalForm, kind: v })}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pain">{ar ? "الألم (0–10)" : "Pain (0–10)"}</SelectItem>
                        <SelectItem value="rom">{ar ? "المدى الحركي (درجات)" : "Range of motion (degrees)"}</SelectItem>
                        <SelectItem value="strength">{ar ? "قوة العضلات (0–5)" : "Muscle strength (0–5)"}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "الوصف (الحركة أو المنطقة)" : "Description (movement or area)"}</Label>
                    <Input
                      dir="auto"
                      value={goalForm.label}
                      onChange={(e) => setGoalForm({ ...goalForm, label: e.target.value })}
                      placeholder={ar ? "مثال: ألم أسفل الظهر / ثني الكتف" : "e.g. Low back pain / Shoulder flexion"}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "قيمة البداية" : "Baseline"}</Label>
                    <Input type="number" inputMode="decimal" value={goalForm.baseline}
                      onChange={(e) => setGoalForm({ ...goalForm, baseline: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "القيمة المستهدفة" : "Target"}</Label>
                    <Input type="number" inputMode="decimal" value={goalForm.target}
                      onChange={(e) => setGoalForm({ ...goalForm, target: e.target.value })} />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{ar ? "التاريخ المستهدف (اختياري)" : "Target date (optional)"}</Label>
                    <Input type="date" value={goalForm.target_date}
                      onChange={(e) => setGoalForm({ ...goalForm, target_date: e.target.value })} />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => setGoalOpen(false)}>{ar ? "إلغاء" : "Cancel"}</Button>
                  <Button disabled={saving} onClick={createGoal} className="gradient-primary text-primary-foreground">
                    {ar ? "حفظ" : "Save"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </Can>
        )}
      </div>

      {notSetUp ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "الأهداف القابلة للقياس لسه ما اتفعّلتش على السيستم — هتظهر هنا بعد تطبيق تحديث قاعدة البيانات."
            : "Measurable goals are not set up on the system yet — they will appear here after the database update is applied."}
        </p>
      ) : goals.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "لسه مفيش أهداف — ضيف هدف ألم أو مدى حركي أو قوة عشان التقدم يبان للمريض بالأرقام."
            : "No goals yet — add a pain, ROM, or strength goal so progress shows in numbers."}
        </p>
      ) : (
        <div className="space-y-2">
          {goals.map((goal) => {
            const latest = latestByGoal.get(goal.id) ?? null;
            const current = latest ? Number(latest.value) : Number(goal.baseline_value);
            const pct = goalProgressPercent(
              Number(goal.baseline_value), Number(goal.target_value), current,
            );
            const label = (ar ? goal.label_ar || goal.label_en : goal.label_en || goal.label_ar)
              || kindLabel(goal.kind);
            return (
              <div key={goal.id} className="border rounded-md p-3 space-y-2 bg-muted/20">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="text-sm font-medium">{label}</span>
                    <Badge variant="outline">{kindLabel(goal.kind)}</Badge>
                    {trendBadge(goal)}
                  </div>
                  <Can permission="treatment_plans.edit">
                    <Button
                      size="sm" variant="outline" className="min-h-11 sm:min-h-9"
                      onClick={() => setMeasureGoal(goal)}
                    >
                      <Plus className="size-4 me-1" />{ar ? "قياس" : "Measure"}
                    </Button>
                  </Can>
                </div>
                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1 flex-wrap gap-1">
                    <span>
                      {ar ? "البداية" : "Baseline"} {goal.baseline_value}{goal.unit}
                      {" · "}{ar ? "الحالي" : "Current"} {current}{goal.unit}
                      {" · "}{ar ? "الهدف" : "Target"} {goal.target_value}{goal.unit}
                      {goal.target_date && ` · ${formatDate(goal.target_date, lang)}`}
                    </span>
                    <span className={pct < 0 ? "text-destructive font-medium" : "font-medium"}>
                      {pct}%
                    </span>
                  </div>
                  <Progress value={Math.max(0, Math.min(100, pct))} />
                </div>
                {latest && (
                  <div className="text-[11px] text-muted-foreground">
                    {ar ? "آخر قياس" : "Latest"}: {latest.value}{goal.unit} · {formatDate(latest.measured_at, lang)}
                    {latest.note ? ` · ${latest.note}` : ""}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={!!measureGoal} onOpenChange={(o) => { if (!o) setMeasureGoal(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ar ? "تسجيل قياس" : "Record measurement"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>{ar ? "القيمة" : "Value"}{measureGoal ? ` (${measureGoal.unit})` : ""}</Label>
              <Input type="number" inputMode="decimal" value={measureForm.value}
                onChange={(e) => setMeasureForm({ ...measureForm, value: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "التاريخ" : "Date"}</Label>
              <Input type="date" value={measureForm.measured_at}
                onChange={(e) => setMeasureForm({ ...measureForm, measured_at: e.target.value })} />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "الجلسة المرتبطة (اختياري)" : "Linked session (optional)"}</Label>
              <Select
                value={measureForm.session_id || "none"}
                onValueChange={(v) => setMeasureForm({ ...measureForm, session_id: v === "none" ? "" : v })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">— {ar ? "بدون جلسة" : "No session"} —</SelectItem>
                  {sessions.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      #{s.session_number}
                      {s.scheduled_date ? ` · ${formatDate(s.scheduled_date, lang)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "ملاحظة (اختياري)" : "Note (optional)"}</Label>
              <Input dir="auto" value={measureForm.note}
                onChange={(e) => setMeasureForm({ ...measureForm, note: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setMeasureGoal(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={addMeasurement} className="gradient-primary text-primary-foreground">
              {ar ? "حفظ" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
