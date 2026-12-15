import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarRange, Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { deskFailure } from "@/lib/deskFailure";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import {
  applyPreviewReasons,
  balanceWarningNeeded,
  cairoPartsOfInstant,
  canSaveGroupedBooking,
  cancelRemainingCandidates,
  conflictReasonLabel,
  generateGroupedOccurrences,
  includedOccurrences,
  isGroupedBookingConflictError,
  isMissingGroupedBookingError,
  MAX_GROUPED_OCCURRENCES,
  moveOccurrence,
  scopeBookingGroup,
  scopeGroupedAppointments,
  sessionBalance,
  unresolvedConflicts,
  validateGroupedConfig,
  weekdayOfDateOnly,
  type GroupedAppointment,
  type GroupedBookingGroup,
  type PreviewCheckRow,
  type PreviewOccurrence,
  type SessionBalance,
} from "@/lib/groupedBooking";

// Grouped weekly booking inside the ordinary booking dialog, plus the
// series panel inside the edit dialog. Preview before save always; a
// conflict blocks saving until reception skips or moves that occurrence
// and re-checks. The create RPC writes the whole included set atomically
// or nothing. Degrades to a "not set up yet" note while the migration is
// not applied, and ordinary single booking keeps working.

export type GroupedBookingContext = {
  branchId: string | null;
  tenantId: string | null;
  patientId: string;
  doctorId: string;
  doctorLabel: string | null;
  serviceId: string;
  serviceLabel: string | null;
  procedure: string;
  resourceId: string;
  room: string;
  durationMinutes: number;
  notes: string;
  /** datetime-local value from the booking form, read as Cairo wall clock. */
  scheduledAt: string;
  /** Sold session package to link every occurrence to, if chosen. */
  sessionPackageId?: string;
};

const WEEKDAYS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function weekdayName(day: number, ar: boolean): string {
  return ar ? WEEKDAYS_AR[day] : WEEKDAYS_EN[day];
}

export function GroupedWeeklyBookingSection({
  lang,
  context,
  enabled,
  onEnabledChange,
  onSaved,
}: {
  lang: "ar" | "en";
  context: GroupedBookingContext;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onSaved: () => void;
}) {
  const ar = lang === "ar";
  const startDate = context.scheduledAt.slice(0, 10);
  const startTime = context.scheduledAt.slice(11, 16);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [weeks, setWeeks] = useState(4);
  const [preview, setPreview] = useState<PreviewOccurrence[]>([]);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [lastCheckRows, setLastCheckRows] = useState<PreviewCheckRow[]>([]);
  const [balance, setBalance] = useState<SessionBalance | null>(null);
  const [balanceUnknown, setBalanceUnknown] = useState(false);
  const [balanceAcknowledged, setBalanceAcknowledged] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [moveDrafts, setMoveDrafts] = useState<Record<string, string>>({});

  const config = useMemo(
    () => ({ startDate, time: startTime, weekdays, weeks }),
    [startDate, startTime, weekdays, weeks],
  );
  const configErrors = useMemo(() => validateGroupedConfig(config), [config]);
  const plannedCount = weekdays.length * weeks;
  const included = includedOccurrences(preview);
  const conflicts = unresolvedConflicts(preview);
  const needsBalanceWarning = balanceWarningNeeded(balance, included.length);
  const canSave =
    !notSetUp &&
    !checking &&
    !saving &&
    canSaveGroupedBooking({
      occurrences: preview,
      previewChecked,
      balanceWarning: needsBalanceWarning,
      balanceAcknowledged,
    });

  // Any change to the series definition invalidates the checked preview:
  // what saves must be exactly what reception saw and checked.
  const contextKey = [
    context.branchId,
    context.patientId,
    context.doctorId,
    context.serviceId,
    context.resourceId,
    context.room,
    context.durationMinutes,
    context.procedure,
    context.notes,
    context.scheduledAt,
    weekdays.join(","),
    weeks,
  ].join("|");
  const firstContextKey = useRef(contextKey);
  useEffect(() => {
    if (firstContextKey.current === contextKey) return;
    firstContextKey.current = contextKey;
    setPreview([]);
    setPreviewChecked(false);
    setLastCheckRows([]);
    setBalanceAcknowledged(false);
    setMoveDrafts({});
  }, [contextKey]);

  useEffect(() => {
    if (enabled && weekdays.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      setWeekdays([weekdayOfDateOnly(startDate)]);
    }
  }, [enabled, startDate, weekdays.length]);

  const toggleEnabled = (next: boolean) => {
    if (next && weekdays.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      setWeekdays([weekdayOfDateOnly(startDate)]);
    }
    onEnabledChange(next);
  };

  const toggleWeekday = (day: number) => {
    setWeekdays((current) =>
      current.includes(day)
        ? current.filter((d) => d !== day)
        : [...current, day].sort((a, b) => a - b),
    );
  };

  const loadBalance = useCallback(async (): Promise<void> => {
    if (!context.branchId || !context.patientId) {
      setBalance(null);
      setBalanceUnknown(false);
      return;
    }
    const { data: plans, error: plansError } = await (supabase as any)
      .from("treatment_plans")
      .select("id,branch_id,status,total_sessions,deleted_at")
      .eq("patient_id", context.patientId)
      .eq("status", "active")
      .is("deleted_at", null);
    if (plansError) {
      setBalance(null);
      setBalanceUnknown(true);
      return;
    }
    const planRows = plans ?? [];
    const planIds = planRows.map((p: any) => p.id);
    let sessions: any[] = [];
    let appointments: any[] = [];
    if (planIds.length) {
      const { data: sessionRows, error: sessionsError } = await (supabase as any)
        .from("treatment_sessions")
        .select("treatment_plan_id,status,appointment_id")
        .in("treatment_plan_id", planIds);
      if (sessionsError) {
        setBalance(null);
        setBalanceUnknown(true);
        return;
      }
      sessions = sessionRows ?? [];
      const appointmentIds = sessions
        .map((s: any) => s.appointment_id)
        .filter(Boolean);
      if (appointmentIds.length) {
        const { data: appointmentRows } = await (supabase as any)
          .from("appointments")
          .select("id,scheduled_at,status,deleted_at")
          .in("id", appointmentIds);
        appointments = appointmentRows ?? [];
      }
    }
    setBalanceUnknown(false);
    setBalance(
      sessionBalance({
        branchId: context.branchId,
        plans: planRows,
        sessions,
        appointments,
        nowIso: new Date().toISOString(),
      }),
    );
  }, [context.branchId, context.patientId]);

  const runPreviewCheck = useCallback(
    async (occurrences: PreviewOccurrence[]): Promise<boolean> => {
      if (!context.branchId) {
        toast.error(ar ? "اختر الفرع أولاً" : "Select a branch first");
        return false;
      }
      if (!context.patientId) {
        toast.error(ar ? "اختر المريض أولاً" : "Select a patient first");
        return false;
      }
      const includedRows = includedOccurrences(occurrences);
      if (!includedRows.length) {
        setPreview(occurrences);
        setPreviewChecked(false);
        return false;
      }
      setChecking(true);
      try {
        const [{ data, error }] = await Promise.all([
          (supabase as any).rpc("preview_grouped_weekly_booking", {
            p_branch_id: context.branchId,
            p_patient_id: context.patientId,
            p_doctor_id: context.doctorId || null,
            p_service_id: context.serviceId || null,
            p_resource_id: context.resourceId || null,
            p_room: context.room || null,
            p_duration_minutes: Number(context.durationMinutes) || 30,
            p_occurrences: includedRows.map((o) => o.scheduledAt),
            p_exclude_appointment_id: null,
          }),
          loadBalance(),
        ]);
        if (error) {
          if (isMissingGroupedBookingError(error)) {
            setNotSetUp(true);
            setPreview(occurrences);
            setPreviewChecked(false);
            return false;
          }
          const failure = deskFailure(
            error,
            lang,
            ar ? "تعذر فحص تعارضات السلسلة" : "Could not check series conflicts",
          );
          toast.error(failure.title, { description: failure.description });
          setPreview(occurrences);
          setPreviewChecked(false);
          return false;
        }
        const rows = (data ?? []) as PreviewCheckRow[];
        const checkedInstants = new Set(
          rows.map((row) => new Date(row.occurrence).toISOString()),
        );
        if (
          rows.length !== includedRows.length ||
          includedRows.some((row) => !checkedInstants.has(row.scheduledAt))
        ) {
          toast.error(
            ar
              ? "فحص التعارضات رجع ناقص، فالمعاينة مش معتمدة للحفظ."
              : "The conflict check returned incomplete, so this preview cannot be saved.",
          );
          setPreview(occurrences);
          setPreviewChecked(false);
          return false;
        }
        setNotSetUp(false);
        setLastCheckRows(rows);
        setPreview(applyPreviewReasons(occurrences, rows));
        setPreviewChecked(true);
        setBalanceAcknowledged(false);
        return true;
      } finally {
        setChecking(false);
      }
    },
    [ar, context, lang, loadBalance],
  );

  const buildPreview = async () => {
    if (configErrors.length) {
      toast.error(
        configErrors.includes("too_many_occurrences")
          ? ar
            ? `الحد الأقصى ${MAX_GROUPED_OCCURRENCES} موعداً في السلسلة الواحدة`
            : `A series is capped at ${MAX_GROUPED_OCCURRENCES} appointments`
          : ar
            ? "راجع أيام الأسبوع وعدد الأسابيع وتاريخ ووقت البدء"
            : "Check the weekdays, weeks, and start date/time",
      );
      return;
    }
    const generated = generateGroupedOccurrences(config);
    setMoveDrafts(
      Object.fromEntries(generated.map((o) => [o.key, `${o.date}T${o.time}`])),
    );
    await runPreviewCheck(generated);
  };

  const toggleSkip = (key: string) => {
    setPreview((current) => {
      const next = current.map((o) =>
        o.key === key ? { ...o, skipped: !o.skipped } : o,
      );
      return applyPreviewReasons(next, lastCheckRows);
    });
    setBalanceAcknowledged(false);
  };

  const applyMove = async (occurrence: PreviewOccurrence) => {
    const draft = moveDrafts[occurrence.key] ?? `${occurrence.date}T${occurrence.time}`;
    const moved = moveOccurrence(occurrence, draft.slice(0, 10), draft.slice(11, 16));
    if (!moved) {
      toast.error(ar ? "اكتب تاريخاً ووقتاً صحيحين" : "Enter a valid date and time");
      return;
    }
    const next = preview.map((o) => (o.key === occurrence.key ? moved : o));
    setPreview(next);
    setPreviewChecked(false);
    await runPreviewCheck(next);
  };

  const saveSeries = async () => {
    if (!canSave || savingRef.current || !context.branchId) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const { data, error } = await (supabase as any).rpc(
        "create_grouped_weekly_booking",
        {
          p_branch_id: context.branchId,
          p_patient_id: context.patientId,
          p_doctor_id: context.doctorId || null,
          p_service_id: context.serviceId || null,
          p_procedure: context.procedure || null,
          p_resource_id: context.resourceId || null,
          p_room: context.room || null,
          p_duration_minutes: Number(context.durationMinutes) || 30,
          p_notes: context.notes || null,
          p_weekdays: [...weekdays].sort((a, b) => a - b),
          p_weeks: weeks,
          p_starts_on: startDate,
          p_local_time: startTime,
          p_occurrences: included.map((o) => o.scheduledAt),
        },
      );
      if (error) {
        if (isMissingGroupedBookingError(error)) {
          setNotSetUp(true);
          setPreviewChecked(false);
          return;
        }
        if (String((error as any)?.message ?? "").includes("grouped_booking_invalid_series")) {
          toast.error(
            ar
              ? "في موعد منقول بره نافذة السلسلة أو إعداد السلسلة غير صالح، فلم يُحفظ أي موعد."
              : "An occurrence was moved outside the series window or the series setup is invalid, so nothing was saved.",
          );
          return;
        }
        if (isGroupedBookingConflictError(error)) {
          toast.error(
            ar
              ? "ظهر تعارض جديد قبل الحفظ، فلم يُحفظ أي موعد. راجع المعاينة المحدّثة."
              : "A new conflict appeared before saving, so nothing was saved. Review the refreshed preview.",
          );
          await runPreviewCheck(preview);
          return;
        }
        const failure = deskFailure(
          error,
          lang,
          ar ? "تعذر حفظ سلسلة الحجز" : "Could not save the booking series",
        );
        toast.error(failure.title, { description: failure.description });
        return;
      }
      const count = Number((data as any)?.count ?? included.length);
      // Link the whole series to the chosen session package so each
      // completed occurrence consumes automatically. The appointments are
      // already saved at this point, so a link failure is said out loud
      // instead of hiding behind the success toast.
      if (context.sessionPackageId) {
        const appointmentIds = ((data as any)?.appointment_ids ?? []) as string[];
        const { error: linkError } = appointmentIds.length
          ? await (supabase as any).rpc("link_appointments_to_session_package", {
              p_patient_package_id: context.sessionPackageId,
              p_appointment_ids: appointmentIds,
            })
          : { error: new Error("missing appointment ids") };
        if (linkError) {
          toast.error(
            ar
              ? `اتحجزت السلسلة (${count} موعد) لكن تعذر ربطها بالباقة. اربط كل موعد بالباقة من تعديله قبل التنفيذ.`
              : `The series was booked (${count} appointments) but could not be linked to the package. Link each visit from its edit dialog before completion.`,
          );
          onSaved();
          return;
        }
        toast.success(
          ar
            ? `تم حجز ${count} موعد وربطهم بالباقة، والخصم تلقائي عند تنفيذ كل جلسة`
            : `Booked ${count} appointments linked to the package; each completion deducts automatically`,
        );
        onSaved();
        return;
      }
      toast.success(
        ar ? `تم حجز ${count} موعد في السلسلة` : `Booked ${count} appointments in the series`,
      );
      onSaved();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <CalendarRange className="size-4 text-muted-foreground" />
          <Label htmlFor="grouped-weekly-toggle">
            {ar ? "تكرار أسبوعي (حجز مجمّع)" : "Weekly repeat (grouped booking)"}
          </Label>
        </div>
        <Switch
          id="grouped-weekly-toggle"
          checked={enabled}
          onCheckedChange={toggleEnabled}
        />
      </div>

      {enabled ? (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-muted-foreground">
            {ar
              ? "نفس المريض والطبيب والخدمة والوقت بتوقيت القاهرة، في الأيام المختارة كل أسبوع. المعاينة إلزامية قبل الحفظ، وأي تعارض يوقف الحفظ لحد ما تتخطاه أو تغيّر موعده."
              : "Same patient, doctor, service, and Cairo time on the selected weekdays each week. Preview is mandatory, and any conflict blocks saving until you skip or move that occurrence."}
          </p>

          <div className="space-y-2">
            <Label>{ar ? "أيام الأسبوع" : "Weekdays"}</Label>
            <div className="flex flex-wrap gap-1.5">
              {[6, 0, 1, 2, 3, 4, 5].map((day) => (
                <Button
                  key={day}
                  type="button"
                  size="sm"
                  variant={weekdays.includes(day) ? "default" : "outline"}
                  className="h-8 px-2.5 text-xs"
                  onClick={() => toggleWeekday(day)}
                  aria-pressed={weekdays.includes(day)}
                >
                  {weekdayName(day, ar)}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>{ar ? "عدد الأسابيع" : "Weeks"}</Label>
              <Input
                type="number"
                min={1}
                max={MAX_GROUPED_OCCURRENCES}
                value={weeks}
                onChange={(e) => setWeeks(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "إجمالي المواعيد" : "Total appointments"}</Label>
              <div
                className={`flex h-10 items-center rounded-md border px-3 text-sm tabular-nums ${
                  plannedCount > MAX_GROUPED_OCCURRENCES
                    ? "border-destructive/50 text-destructive"
                    : "border-border"
                }`}
              >
                {plannedCount} / {MAX_GROUPED_OCCURRENCES}
              </div>
            </div>
          </div>

          {configErrors.includes("too_many_occurrences") ? (
            <p className="text-xs text-destructive">
              {ar
                ? `الحد الأقصى ${MAX_GROUPED_OCCURRENCES} موعداً في السلسلة الواحدة — قلّل الأيام أو الأسابيع.`
                : `A series is capped at ${MAX_GROUPED_OCCURRENCES} appointments — reduce the days or weeks.`}
            </p>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking || saving || configErrors.length > 0}
            onClick={() => void buildPreview()}
          >
            {checking ? <Loader2 className="me-2 size-4 animate-spin" /> : null}
            {ar ? "معاينة المواعيد وفحص التعارضات" : "Preview appointments and check conflicts"}
          </Button>

          {notSetUp ? (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs leading-5 text-amber-700 dark:text-amber-400">
              {ar
                ? "الحجز الأسبوعي المجمّع لسه ما اتفعّلش على السيستم — هيظهر هنا بعد تطبيق تحديث قاعدة البيانات. الحجز الفردي العادي شغال زي ما هو."
                : "Grouped weekly booking is not set up on the system yet — it will appear here after the database update. Ordinary single booking keeps working."}
            </p>
          ) : null}

          {preview.length ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline">
                  {ar
                    ? `${included.length} موعد هيتحفظ`
                    : `${included.length} to save`}
                </Badge>
                {conflicts.length ? (
                  <Badge variant="destructive">
                    {ar
                      ? `${conflicts.length} تعارض لازم يتحل`
                      : `${conflicts.length} conflicts to resolve`}
                  </Badge>
                ) : previewChecked ? (
                  <Badge variant="outline" className="border-emerald-500/40 text-emerald-600">
                    {ar ? "مفيش تعارضات" : "No conflicts"}
                  </Badge>
                ) : null}
                <span className="text-muted-foreground">
                  {context.doctorLabel ?? (ar ? "بدون طبيب" : "No doctor")}
                  {" · "}
                  {context.serviceLabel ?? (ar ? "بدون خدمة" : "No service")}
                </span>
              </div>

              <div className="max-h-72 space-y-2 overflow-y-auto pe-1">
                {preview.map((occurrence) => {
                  const hasConflict =
                    !occurrence.skipped && occurrence.reasons.length > 0;
                  return (
                    <div
                      key={occurrence.key}
                      className={`rounded-md border px-3 py-2 text-xs ${
                        occurrence.skipped
                          ? "border-border bg-muted/40 opacity-60"
                          : hasConflict
                            ? "border-destructive/40 bg-destructive/5"
                            : "border-border bg-background"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium tabular-nums">
                          {weekdayName(weekdayOfDateOnly(occurrence.date), ar)}{" "}
                          {occurrence.date} · {occurrence.time}
                          {occurrence.skipped
                            ? ar
                              ? " — متخطي"
                              : " — skipped"
                            : ""}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          onClick={() => toggleSkip(occurrence.key)}
                        >
                          {occurrence.skipped
                            ? ar
                              ? "إرجاع"
                              : "Restore"
                            : ar
                              ? "تخطي"
                              : "Skip"}
                        </Button>
                      </div>
                      {hasConflict ? (
                        <div className="mt-1.5 space-y-2">
                          <p className="flex items-start gap-1.5 text-destructive">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                            <span>
                              {occurrence.reasons
                                .map((reason) => conflictReasonLabel(reason, lang))
                                .join(ar ? "، " : ", ")}
                            </span>
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              type="datetime-local"
                              className="h-8 w-auto text-xs"
                              value={
                                moveDrafts[occurrence.key] ??
                                `${occurrence.date}T${occurrence.time}`
                              }
                              onChange={(e) =>
                                setMoveDrafts((current) => ({
                                  ...current,
                                  [occurrence.key]: e.target.value,
                                }))
                              }
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2 text-xs"
                              disabled={checking}
                              onClick={() => void applyMove(occurrence)}
                            >
                              {ar ? "نقل وإعادة فحص" : "Move and re-check"}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {balance && balance.plans > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {ar
                    ? `رصيد جلسات خطط العلاج النشطة المتبقي للحجز: ${balance.remaining} من ${balance.totalSessions}`
                    : `Remaining bookable treatment-plan sessions: ${balance.remaining} of ${balance.totalSessions}`}
                </p>
              ) : balanceUnknown ? (
                <p className="text-xs text-muted-foreground">
                  {ar
                    ? "تعذر التحقق من رصيد جلسات خطط العلاج — راجعه يدوياً قبل الحفظ."
                    : "Could not verify the treatment-plan session balance — check it manually before saving."}
                </p>
              ) : null}

              {needsBalanceWarning ? (
                <label className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs leading-5 text-amber-700 dark:text-amber-400">
                  <Checkbox
                    checked={balanceAcknowledged}
                    onCheckedChange={(value) =>
                      setBalanceAcknowledged(value === true)
                    }
                    className="mt-0.5"
                  />
                  <span>
                    {ar
                      ? `السلسلة (${included.length}) أكبر من رصيد الجلسات المتبقي (${balance?.remaining ?? 0}). ده تحذير بس ومش منع، ومفيش استهلاك تلقائي — أكّد إنك راجعته عشان تكمل.`
                      : `The series (${included.length}) exceeds the remaining session balance (${balance?.remaining ?? 0}). This is a warning, not a block, and nothing is consumed automatically — acknowledge it to continue.`}
                  </span>
                </label>
              ) : null}

              <Button
                type="button"
                className="gradient-primary text-primary-foreground"
                disabled={!canSave}
                onClick={() => void saveSeries()}
              >
                {saving ? <Loader2 className="me-2 size-4 animate-spin" /> : <Check className="me-2 size-4" />}
                {ar
                  ? `حفظ السلسلة (${included.length} موعد)`
                  : `Save series (${included.length} appointments)`}
              </Button>
              {!previewChecked && !notSetUp ? (
                <p className="text-xs text-muted-foreground">
                  {ar
                    ? "لازم تعاين وتفحص التعارضات قبل الحفظ."
                    : "Preview and check conflicts before saving."}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const STATUS_LABELS: Record<string, { ar: string; en: string }> = {
  scheduled: { ar: "مجدول", en: "Scheduled" },
  confirmed: { ar: "مؤكد", en: "Confirmed" },
  in_progress: { ar: "جارٍ", en: "In progress" },
  completed: { ar: "مكتمل", en: "Completed" },
  cancelled: { ar: "ملغي", en: "Cancelled" },
  no_show: { ar: "لم يحضر", en: "No-show" },
  departed: { ar: "غادر", en: "Departed" },
};

export function GroupedSeriesPanel({
  lang,
  branchId,
  tenantId,
  groupId,
  appointmentId,
  onChanged,
}: {
  lang: "ar" | "en";
  branchId: string | null;
  tenantId: string | null;
  groupId: string;
  appointmentId: string;
  onChanged: () => void;
}) {
  const ar = lang === "ar";
  const [group, setGroup] = useState<GroupedBookingGroup | null>(null);
  const [rows, setRows] = useState<GroupedAppointment[]>([]);
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<string | "remaining" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [groupRes, rowsRes] = await Promise.all([
      (supabase as any)
        .from("appointment_booking_groups")
        .select("*")
        .eq("id", groupId)
        .maybeSingle(),
      (supabase as any)
        .from("appointments")
        .select(
          "id,branch_id,patient_id,doctor_id,service_id,scheduled_at,duration_minutes,status,room,booking_group_id,booking_group_sequence",
        )
        .eq("booking_group_id", groupId)
        .is("deleted_at", null)
        .order("scheduled_at", { ascending: true }),
    ]);
    setLoading(false);
    const error = groupRes.error ?? rowsRes.error;
    if (error) {
      if (isMissingGroupedBookingError(error)) {
        setNotSetUp(true);
        return;
      }
      const failure = deskFailure(
        error,
        lang,
        ar ? "تعذر تحميل سلسلة الحجز" : "Could not load the booking series",
      );
      toast.error(failure.title, { description: failure.description });
      return;
    }
    setNotSetUp(false);
    setGroup(scopeBookingGroup(groupRes.data ?? null, tenantId, branchId));
    setRows(scopeGroupedAppointments(rowsRes.data ?? [], groupId, branchId));
  }, [ar, branchId, groupId, lang, tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  const nowIso = new Date().toISOString();
  const remaining = cancelRemainingCandidates(rows, nowIso);

  const cancelOne = async (row: GroupedAppointment) => {
    if (busy) return;
    setBusy(true);
    try {
      const { data, error } = await (supabase as any)
        .from("appointments")
        .update({ status: "cancelled" })
        .eq("id", row.id)
        .eq("booking_group_id", groupId)
        .eq("branch_id", branchId)
        .in("status", ["scheduled", "confirmed"])
        .gt("scheduled_at", new Date().toISOString())
        .select("id");
      if (error) {
        const failure = deskFailure(
          error,
          lang,
          ar ? "تعذر إلغاء الموعد" : "Could not cancel the appointment",
        );
        toast.error(failure.title, { description: failure.description });
        return;
      }
      if (rowsWritten(data) === 0) {
        toast.error(notConfirmedCopy(lang, "save"));
        await load();
        return;
      }
      toast.success(ar ? "تم إلغاء الموعد ده بس" : "Only this appointment was cancelled");
      setConfirmTarget(null);
      await load();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const cancelRemaining = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { data, error } = await (supabase as any).rpc(
        "cancel_grouped_booking_remaining",
        { p_group_id: groupId },
      );
      if (error) {
        if (isMissingGroupedBookingError(error)) {
          setNotSetUp(true);
          return;
        }
        const failure = deskFailure(
          error,
          lang,
          ar ? "تعذر إلغاء باقي السلسلة" : "Could not cancel the rest of the series",
        );
        toast.error(failure.title, { description: failure.description });
        return;
      }
      const count = Number((data as any)?.cancelled_count ?? 0);
      toast.success(
        ar
          ? `تم إلغاء ${count} موعد جاي، واللي عدى أو اكتمل ما اتلمسش`
          : `Cancelled ${count} upcoming appointments; past/completed rows were untouched`,
      );
      setConfirmTarget(null);
      await load();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  if (notSetUp) {
    return (
      <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs leading-5 text-amber-700 dark:text-amber-400">
        {ar
          ? "سلسلة الحجز الأسبوعي لسه ما اتفعّلتش على السيستم."
          : "The weekly booking series is not set up on the system yet."}
      </p>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarRange className="size-4 text-muted-foreground" />
          <span className="text-sm font-semibold">
            {ar ? "سلسلة حجز أسبوعي" : "Weekly booking series"}
          </span>
          {group ? (
            <Badge variant="outline" className="text-[11px]">
              {group.weekdays.map((d) => weekdayName(d, ar)).join(ar ? "، " : ", ")}
              {" · "}
              {ar ? `${group.weeks} أسبوع` : `${group.weeks} weeks`}
            </Badge>
          ) : null}
        </div>
        {remaining.length ? (
          confirmTarget === "remaining" ? (
            <span className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-7 px-2 text-xs"
                disabled={busy}
                onClick={() => void cancelRemaining()}
              >
                {ar ? `تأكيد إلغاء ${remaining.length} جاي` : `Confirm cancelling ${remaining.length}`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => setConfirmTarget(null)}
              >
                {ar ? "تراجع" : "Back"}
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => setConfirmTarget("remaining")}
            >
              <X className="me-1 size-3.5" />
              {ar ? "إلغاء اللي جاي كله" : "Cancel all upcoming"}
            </Button>
          )
        ) : null}
      </div>

      <p className="text-xs leading-5 text-muted-foreground">
        {ar
          ? "تغيير وقت الموعد الحالي من خانة التاريخ والوقت فوق، وهيتفحص تعارضه قبل الحفظ. إلغاء موعد واحد ما يلغييش باقي السلسلة."
          : "Change this appointment's time in the date/time field above; its conflicts are re-checked before saving. Cancelling one occurrence never cancels the rest."}
      </p>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {ar ? "جارٍ تحميل السلسلة..." : "Loading series..."}
        </p>
      ) : rows.length ? (
        <div className="max-h-56 space-y-1.5 overflow-y-auto pe-1">
          {rows.map((row) => {
            const parts = cairoPartsOfInstant(row.scheduled_at);
            const cancellable = cancelRemainingCandidates([row], nowIso).length > 0;
            return (
              <div
                key={row.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                  row.id === appointmentId
                    ? "border-primary/40 bg-primary/5"
                    : "border-border bg-background"
                }`}
              >
                <span className="tabular-nums">
                  #{row.booking_group_sequence ?? "—"} ·{" "}
                  {weekdayName(weekdayOfDateOnly(parts.date), ar)} {parts.date} ·{" "}
                  {parts.time}
                  {row.id === appointmentId ? (ar ? " — الحالي" : " — current") : ""}
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[11px]">
                    {STATUS_LABELS[row.status]?.[lang] ?? row.status}
                  </Badge>
                  {cancellable ? (
                    confirmTarget === row.id ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-7 px-2 text-xs"
                          disabled={busy}
                          onClick={() => void cancelOne(row)}
                        >
                          {ar ? "تأكيد الإلغاء" : "Confirm cancel"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          onClick={() => setConfirmTarget(null)}
                        >
                          {ar ? "تراجع" : "Back"}
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        disabled={busy}
                        onClick={() => setConfirmTarget(row.id)}
                      >
                        {ar ? "إلغاء ده بس" : "Cancel only this"}
                      </Button>
                    )
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {ar ? "مفيش مواعيد ظاهرة في السلسلة دي." : "No appointments visible in this series."}
        </p>
      )}
    </div>
  );
}
