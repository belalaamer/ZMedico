import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Plus, Dumbbell, AlertTriangle, OctagonAlert, TrendingDown, TrendingUp, Minus } from "lucide-react";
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
  EXERCISE_LIBRARY,
  exerciseAlerts,
  exerciseStatusLabel,
  isMissingHomeExerciseTableError,
  painTrend,
  scopeLogs,
  scopePrescriptions,
  validatePainValue,
  weeklyAdherence,
  type HomeExercise,
  type HomeExerciseLog,
} from "@/lib/homeExercises";

// Home exercises inside one treatment plan: the doctor prescribes from the
// built-in library or free entry and sets the pain limit per patient;
// execution logs drive weekly adherence and display-only safety alerts.
// Nothing is prescribed automatically and nothing is sent anywhere.
// Degrades safely while the migration is not applied to Production yet.
export default function TreatmentPlanHomeExercises({
  plan,
  patientId,
}: {
  plan: any;
  patientId: string;
}) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const { user } = useAuth();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const today = localDateOnly(new Date());

  const [prescriptions, setPrescriptions] = useState<HomeExercise[]>([]);
  const [logs, setLogs] = useState<HomeExerciseLog[]>([]);
  const [goals, setGoals] = useState<{ id: string; label_ar: string | null; label_en: string | null; kind: string }[]>([]);
  const [notSetUp, setNotSetUp] = useState(false);
  const [rxOpen, setRxOpen] = useState(false);
  const [logRx, setLogRx] = useState<HomeExercise | null>(null);
  const [saving, setSaving] = useState(false);
  const [rxForm, setRxForm] = useState({
    library_key: "free",
    name_ar: "",
    body_area: "",
    instructions_ar: "",
    sets: "2",
    reps: "",
    hold_seconds: "",
    times_per_day: "1",
    days_per_week: "7",
    start_date: today,
    end_date: "",
    pain_limit: "",
    goal_id: "",
    doctor_note: "",
  });
  const [logForm, setLogForm] = useState({
    status: "done",
    logged_date: today,
    pain_during: "",
    difficulty: "",
    next_day_pain: "",
    new_symptoms: false,
    note: "",
  });

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any)
      .from("home_exercise_prescriptions")
      .select("*")
      .eq("treatment_plan_id", plan.id)
      .order("created_at", { ascending: true });
    if (error) {
      if (isMissingHomeExerciseTableError(error)) {
        setNotSetUp(true);
        setPrescriptions([]);
        setLogs([]);
        return;
      }
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    setNotSetUp(false);
    const scoped = scopePrescriptions((data ?? []) as HomeExercise[], tenantId, plan.id);
    setPrescriptions(scoped);
    if (scoped.length) {
      const { data: rows, error: logError } = await (supabase as any)
        .from("home_exercise_logs")
        .select("*")
        .in("prescription_id", scoped.map((rx) => rx.id))
        .order("logged_date", { ascending: true });
      if (logError && !isMissingHomeExerciseTableError(logError)) {
        toast.error(deskFailure(logError, lang, ar ? "تعذر تحميل التسجيلات" : "Could not load logs").title);
      }
      setLogs(scopeLogs((rows ?? []) as HomeExerciseLog[], tenantId, scoped.map((rx) => rx.id)));
    } else {
      setLogs([]);
    }
    // Optional goal link; goals table may be absent, that must not break us.
    const { data: goalRows } = await (supabase as any)
      .from("treatment_plan_goals")
      .select("id,label_ar,label_en,kind")
      .eq("treatment_plan_id", plan.id);
    setGoals((goalRows ?? []) as typeof goals);
  }, [plan.id, tenantId, lang, ar]);

  useEffect(() => { load(); }, [load]);

  const logsByRx = useMemo(() => {
    const map = new Map<string, HomeExerciseLog[]>();
    for (const log of logs) {
      const rows = map.get(log.prescription_id) ?? [];
      rows.push(log);
      map.set(log.prescription_id, rows);
    }
    return map;
  }, [logs]);

  const pickLibrary = (key: string) => {
    if (key === "free") {
      setRxForm({ ...rxForm, library_key: "free" });
      return;
    }
    const item = EXERCISE_LIBRARY.find((entry) => entry.key === key);
    if (!item) return;
    // Copy the template into the form; editing here never changes it.
    setRxForm({
      ...rxForm,
      library_key: key,
      name_ar: item.name_ar,
      body_area: item.body_area_ar,
      instructions_ar: item.instructions_ar,
      sets: String(item.sets),
      reps: item.reps != null ? String(item.reps) : "",
      hold_seconds: item.hold_seconds != null ? String(item.hold_seconds) : "",
      times_per_day: String(item.times_per_day),
      days_per_week: String(item.days_per_week),
    });
  };

  const createPrescription = async () => {
    if (!rxForm.name_ar.trim()) {
      toast.error(ar ? "اسم التمرين مطلوب" : "Exercise name is required");
      return;
    }
    const painLimit = rxForm.pain_limit === "" ? null : Number(rxForm.pain_limit);
    if (painLimit != null && !validatePainValue(painLimit)) {
      toast.error(ar ? "حد الألم لازم يكون بين 0 و10" : "Pain limit must be between 0 and 10");
      return;
    }
    if (!tenantId) {
      toast.error(ar ? "تعذر تحديد العيادة الحالية" : "Could not resolve the current clinic");
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).from("home_exercise_prescriptions").insert({
      tenant_id: tenantId,
      branch_id: plan.branch_id ?? currentBranchId,
      treatment_plan_id: plan.id,
      patient_id: patientId,
      goal_id: rxForm.goal_id || null,
      library_key: rxForm.library_key === "free" ? null : rxForm.library_key,
      name_ar: rxForm.name_ar.trim(),
      body_area: rxForm.body_area || null,
      instructions_ar: rxForm.instructions_ar || null,
      sets: Number(rxForm.sets) || 1,
      reps: rxForm.reps === "" ? null : Number(rxForm.reps),
      hold_seconds: rxForm.hold_seconds === "" ? null : Number(rxForm.hold_seconds),
      times_per_day: Number(rxForm.times_per_day) || 1,
      days_per_week: Number(rxForm.days_per_week) || 7,
      start_date: rxForm.start_date || today,
      end_date: rxForm.end_date || null,
      pain_limit: painLimit,
      doctor_note: rxForm.doctor_note || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) {
      if (isMissingHomeExerciseTableError(error)) setNotSetUp(true);
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    setRxOpen(false);
    toast.success(ar ? "تم وصف التمرين" : "Exercise prescribed");
    load();
  };

  const addLog = async () => {
    if (!logRx) return;
    const pain = logForm.pain_during === "" ? null : Number(logForm.pain_during);
    const difficulty = logForm.difficulty === "" ? null : Number(logForm.difficulty);
    if ((pain != null && !validatePainValue(pain)) || (difficulty != null && !validatePainValue(difficulty))) {
      toast.error(ar ? "الألم والصعوبة لازم يكونوا بين 0 و10" : "Pain and difficulty must be between 0 and 10");
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).from("home_exercise_logs").insert({
      tenant_id: logRx.tenant_id,
      prescription_id: logRx.id,
      logged_date: logForm.logged_date || today,
      status: logForm.status,
      pain_during: pain,
      difficulty,
      next_day_pain: logForm.next_day_pain || null,
      new_symptoms: logForm.new_symptoms,
      note: logForm.note || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) {
      toast.error(deskFailure(error, lang, ar ? "تعذر إتمام العملية" : "The action could not be completed").title);
      return;
    }
    // Memory feeding is prepare-only (exerciseMemoryFact): nothing is
    // retained while the patient-memory tenant flag is off.
    setLogRx(null);
    setLogForm({ status: "done", logged_date: today, pain_during: "", difficulty: "", next_day_pain: "", new_symptoms: false, note: "" });
    toast.success(ar ? "تم تسجيل التنفيذ" : "Execution recorded");
    load();
  };

  const doseText = (rx: HomeExercise) => {
    const parts: string[] = [`${rx.sets} ${ar ? "مجموعات" : "sets"}`];
    if (rx.reps != null) parts.push(`${rx.reps} ${ar ? "تكرار" : "reps"}`);
    if (rx.hold_seconds != null) parts.push(`${ar ? "ثبات" : "hold"} ${rx.hold_seconds}${ar ? "ث" : "s"}`);
    parts.push(`${rx.times_per_day}${ar ? " مرة يومياً" : "x/day"}`);
    parts.push(`${rx.days_per_week} ${ar ? "أيام أسبوعياً" : "days/week"}`);
    return parts.join(" · ");
  };

  return (
    <div className="border-t pt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Dumbbell className="size-4" />
          {ar ? "التمارين المنزلية" : "Home exercises"}
        </div>
        {!notSetUp && (
          <Can permission="treatment_plans.edit">
            <Dialog open={rxOpen} onOpenChange={setRxOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9">
                  <Plus className="size-4 me-1" />{ar ? "وصف تمرين" : "Prescribe"}
                </Button>
              </DialogTrigger>
              <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>{ar ? "وصف تمرين منزلي" : "Prescribe home exercise"}</DialogTitle>
                </DialogHeader>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{ar ? "من المكتبة الجاهزة أو إدخال حر" : "From library or free entry"}</Label>
                    <Select value={rxForm.library_key} onValueChange={pickLibrary}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="free">{ar ? "إدخال حر" : "Free entry"}</SelectItem>
                        {EXERCISE_LIBRARY.map((item) => (
                          <SelectItem key={item.key} value={item.key}>
                            {item.body_area_ar} — {item.name_ar}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "اسم التمرين" : "Exercise name"}</Label>
                    <Input dir="auto" value={rxForm.name_ar}
                      onChange={(e) => setRxForm({ ...rxForm, name_ar: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "المنطقة" : "Body area"}</Label>
                    <Input dir="auto" value={rxForm.body_area}
                      onChange={(e) => setRxForm({ ...rxForm, body_area: e.target.value })} />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{ar ? "التعليمات بالعربي" : "Instructions (Arabic)"}</Label>
                    <Textarea dir="auto" rows={2} value={rxForm.instructions_ar}
                      onChange={(e) => setRxForm({ ...rxForm, instructions_ar: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "مجموعات" : "Sets"}</Label>
                    <Input type="number" inputMode="numeric" value={rxForm.sets}
                      onChange={(e) => setRxForm({ ...rxForm, sets: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "تكرارات (اختياري)" : "Reps (optional)"}</Label>
                    <Input type="number" inputMode="numeric" value={rxForm.reps}
                      onChange={(e) => setRxForm({ ...rxForm, reps: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "ثواني ثبات (اختياري)" : "Hold seconds (optional)"}</Label>
                    <Input type="number" inputMode="numeric" value={rxForm.hold_seconds}
                      onChange={(e) => setRxForm({ ...rxForm, hold_seconds: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "مرات يومياً" : "Times per day"}</Label>
                    <Input type="number" inputMode="numeric" value={rxForm.times_per_day}
                      onChange={(e) => setRxForm({ ...rxForm, times_per_day: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "أيام أسبوعياً" : "Days per week"}</Label>
                    <Input type="number" inputMode="numeric" value={rxForm.days_per_week}
                      onChange={(e) => setRxForm({ ...rxForm, days_per_week: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "حد الألم اللي الدكتور حدده (0–10)" : "Doctor-set pain limit (0–10)"}</Label>
                    <Input type="number" inputMode="decimal" value={rxForm.pain_limit}
                      onChange={(e) => setRxForm({ ...rxForm, pain_limit: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "تاريخ البداية" : "Start date"}</Label>
                    <Input type="date" value={rxForm.start_date}
                      onChange={(e) => setRxForm({ ...rxForm, start_date: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>{ar ? "تاريخ النهاية (اختياري)" : "End date (optional)"}</Label>
                    <Input type="date" value={rxForm.end_date}
                      onChange={(e) => setRxForm({ ...rxForm, end_date: e.target.value })} />
                  </div>
                  {goals.length > 0 && (
                    <div className="space-y-1 sm:col-span-2">
                      <Label>{ar ? "هدف مرتبط (اختياري)" : "Linked goal (optional)"}</Label>
                      <Select
                        value={rxForm.goal_id || "none"}
                        onValueChange={(v) => setRxForm({ ...rxForm, goal_id: v === "none" ? "" : v })}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">— {ar ? "بدون هدف" : "No goal"} —</SelectItem>
                          {goals.map((goal) => (
                            <SelectItem key={goal.id} value={goal.id}>
                              {(ar ? goal.label_ar || goal.label_en : goal.label_en || goal.label_ar) || goal.kind}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{ar ? "ملاحظة الطبيب (اختياري)" : "Doctor note (optional)"}</Label>
                    <Input dir="auto" value={rxForm.doctor_note}
                      onChange={(e) => setRxForm({ ...rxForm, doctor_note: e.target.value })} />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => setRxOpen(false)}>{ar ? "إلغاء" : "Cancel"}</Button>
                  <Button disabled={saving} onClick={createPrescription} className="gradient-primary text-primary-foreground">
                    {ar ? "حفظ الوصفة" : "Save prescription"}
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
            ? "التمارين المنزلية لسه ما اتفعّلتش على السيستم — هتظهر هنا بعد تطبيق تحديث قاعدة البيانات."
            : "Home exercises are not set up on the system yet — they will appear here after the database update is applied."}
        </p>
      ) : prescriptions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "لسه مفيش تمارين منزلية موصوفة — الدكتور يختار من المكتبة أو يدخل تمرين حر ويحدد الجرعة وحد الألم."
            : "No home exercises prescribed yet — the doctor picks from the library or free entry and sets dose and pain limit."}
        </p>
      ) : (
        <div className="space-y-2">
          {prescriptions.map((rx) => {
            const rxLogs = logsByRx.get(rx.id) ?? [];
            const adherence = weeklyAdherence(rx, rxLogs, today);
            const alerts = exerciseAlerts(rx, rxLogs, adherence);
            const trend = painTrend(rxLogs);
            const latest = rxLogs[rxLogs.length - 1];
            return (
              <div key={rx.id} className="border rounded-md p-3 space-y-2 bg-muted/20">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="text-sm font-medium">{rx.name_ar}</span>
                    {rx.body_area && <Badge variant="outline">{rx.body_area}</Badge>}
                    {rx.status !== "active" && <Badge variant="secondary">{exerciseStatusLabel(rx.status, ar)}</Badge>}
                    {alerts.map((alert, index) => (
                      <span
                        key={index}
                        className={`inline-flex items-center gap-1 text-xs ${alert.level === "red" ? "text-destructive font-medium" : "text-amber-600"}`}
                      >
                        {alert.level === "red" ? <OctagonAlert className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
                        {ar ? alert.reason_ar : alert.reason_en}
                      </span>
                    ))}
                  </div>
                  <Can permission="treatment_plans.edit">
                    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9"
                      onClick={() => setLogRx(rx)}>
                      <Plus className="size-4 me-1" />{ar ? "تسجيل تنفيذ" : "Log"}
                    </Button>
                  </Can>
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <div>{doseText(rx)}
                    {rx.pain_limit != null && ` · ${ar ? "حد الألم" : "Pain limit"} ${rx.pain_limit}/10`}
                    {` · ${formatDate(rx.start_date, lang)}`}
                    {rx.end_date && ` ← ${formatDate(rx.end_date, lang)}`}
                  </div>
                  {rx.instructions_ar && <div dir="auto">{rx.instructions_ar}</div>}
                  {rx.doctor_note && <div dir="auto">{rx.doctor_note}</div>}
                </div>
                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1 flex-wrap gap-1">
                    <span className="inline-flex items-center gap-1">
                      {ar ? "الالتزام الأسبوعي" : "Weekly adherence"}
                      {trend === "improving" && <span className="inline-flex items-center gap-0.5 text-success"><TrendingDown className="size-3.5" />{ar ? "الألم بيقل" : "Pain easing"}</span>}
                      {trend === "worsening" && <span className="inline-flex items-center gap-0.5 text-destructive"><TrendingUp className="size-3.5" />{ar ? "الألم بيزيد" : "Pain rising"}</span>}
                      {trend === "stable" && <span className="inline-flex items-center gap-0.5"><Minus className="size-3.5" />{ar ? "الألم ثابت" : "Pain stable"}</span>}
                    </span>
                    <span className="font-medium">
                      {adherence.percent == null ? "—" : `${adherence.percent}%`}
                    </span>
                  </div>
                  <Progress value={adherence.percent ?? 0} />
                </div>
                {latest && (
                  <div className="text-[11px] text-muted-foreground">
                    {ar ? "آخر تسجيل" : "Latest log"}: {formatDate(latest.logged_date, lang)}
                    {latest.pain_during != null && ` · ${ar ? "ألم" : "Pain"} ${latest.pain_during}/10`}
                    {latest.new_symptoms && ` · ${ar ? "تنميل/ضعف جديد" : "New numbness/weakness"}`}
                    {latest.note ? ` · ${latest.note}` : ""}
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-[11px] text-muted-foreground">
            {ar
              ? "لو الألم زاد عن الحد اللي الدكتور حدده، أو ظهر تنميل أو ضعف جديد، وقّف التمرين وكلّم العيادة."
              : "If pain exceeds the doctor's limit, or new numbness or weakness appears, stop the exercise and contact the clinic."}
          </p>
        </div>
      )}

      <Dialog open={!!logRx} onOpenChange={(o) => { if (!o) setLogRx(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{ar ? "تسجيل تنفيذ تمرين" : "Log exercise execution"}{logRx ? ` — ${logRx.name_ar}` : ""}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>{ar ? "التنفيذ" : "Execution"}</Label>
              <Select value={logForm.status} onValueChange={(v) => setLogForm({ ...logForm, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="done">{ar ? "تم" : "Done"}</SelectItem>
                  <SelectItem value="partial">{ar ? "جزئي" : "Partial"}</SelectItem>
                  <SelectItem value="missed">{ar ? "ما اتعملش" : "Missed"}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>{ar ? "التاريخ" : "Date"}</Label>
              <Input type="date" value={logForm.logged_date}
                onChange={(e) => setLogForm({ ...logForm, logged_date: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "الألم أثناء التمرين (0–10)" : "Pain during (0–10)"}</Label>
              <Input type="number" inputMode="decimal" value={logForm.pain_during}
                onChange={(e) => setLogForm({ ...logForm, pain_during: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "الصعوبة (0–10)" : "Difficulty (0–10)"}</Label>
              <Input type="number" inputMode="decimal" value={logForm.difficulty}
                onChange={(e) => setLogForm({ ...logForm, difficulty: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "ألم تاني يوم مقارنة بالمعتاد" : "Next-day pain vs usual"}</Label>
              <Select
                value={logForm.next_day_pain || "none"}
                onValueChange={(v) => setLogForm({ ...logForm, next_day_pain: v === "none" ? "" : v })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  <SelectItem value="less">{ar ? "أقل" : "Less"}</SelectItem>
                  <SelectItem value="same">{ar ? "زي ما هو" : "Same"}</SelectItem>
                  <SelectItem value="higher">{ar ? "أعلى" : "Higher"}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm pt-5">
              <Checkbox
                checked={logForm.new_symptoms}
                onCheckedChange={(checked) => setLogForm({ ...logForm, new_symptoms: checked === true })}
              />
              {ar ? "تنميل أو ضعف جديد" : "New numbness or weakness"}
            </label>
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "ملاحظة (اختياري)" : "Note (optional)"}</Label>
              <Input dir="auto" value={logForm.note}
                onChange={(e) => setLogForm({ ...logForm, note: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setLogRx(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={addLog} className="gradient-primary text-primary-foreground">
              {ar ? "حفظ" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
