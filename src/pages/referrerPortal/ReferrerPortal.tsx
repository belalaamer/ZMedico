import { useEffect, useMemo, useState } from "react";
import { Activity, CalendarDays, KeyRound, LogOut, MessageSquarePlus, Package, Search, ShieldCheck, Stethoscope } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { localDateOnly } from "@/lib/localDate";
import { toast } from "sonner";
import {
  doctorDisplayName,
  filterReferrerCases,
  goalProgressPercent,
  isMissingReferrerPortalError,
  isReferrerAccessDenied,
  packageBalanceState,
  patientDisplayName,
  scopeReferrerCases,
  totalUnreadNotes,
  validateNoteBody,
  validatePasswordChange,
  type ReferrerCaseFilter,
  type ReferrerCaseSummary,
  type ReferrerGoal,
  type ReferrerPackage,
  type ReferralNote,
} from "@/lib/referrerPortal";

// Referrer portal phase 1: the external doctor sees only cases with an
// active referral link to them (enforced by SECURITY DEFINER RPCs; this
// page adds defensive scoping). Package balance is shown with no prices;
// invoices never appear. Nothing is sent externally.

type CaseDetail = {
  patient: ReferrerCaseSummary["patient"] & { dob: string | null; gender: string | null };
  referral: { id: string; referred_on: string; referral_reason: string | null };
  physio_cases: Array<{ id: string; diagnosis: string | null; treatment_goal: string | null; status: string; start_date: string; expected_sessions: number }>;
  sessions: Array<{ id: string; session_number: number; session_date: string; attendance: string; pain_level: number | null; symptom_change: string | null; interventions: string | null; home_exercise: string | null; next_recommendation: string | null }>;
  treatment_plans: Array<{ id: string; name_ar: string | null; name_en: string | null; status: string; start_date: string | null; end_date: string | null; total_sessions: number | null; goals: ReferrerGoal[] }>;
  upcoming_appointments: Array<{ id: string; scheduled_at: string; status: string; service_name_ar: string | null; service_name_en: string | null }>;
  packages: ReferrerPackage[];
  notes: ReferralNote[];
};

function fmtDate(value: string | null, lang: "ar" | "en") {
  return value ? new Date(value).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-EG", { year: "numeric", month: "long", day: "numeric" }) : "—";
}
function fmtDateTime(value: string, lang: "ar" | "en") {
  return new Date(value).toLocaleString(lang === "ar" ? "ar-EG" : "en-EG", { dateStyle: "medium", timeStyle: "short" });
}

export default function ReferrerPortal() {
  const { lang, setLang } = useI18n();
  const { user, loading: authLoading, signOut } = useAuth();
  const ar = lang === "ar";
  const [phase, setPhase] = useState<"loading" | "not_activated" | "inactive" | "must_change" | "ready">("loading");
  const [doctorNames, setDoctorNames] = useState<{ name_ar: string | null; name_en: string | null }>({ name_ar: null, name_en: null });
  const [cases, setCases] = useState<ReferrerCaseSummary[]>([]);
  const [filter, setFilter] = useState<ReferrerCaseFilter>("active");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [noteBody, setNoteBody] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [changeNewPassword, setChangeNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changeSaving, setChangeSaving] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) window.location.assign("/referrer-portal/login");
  }, [authLoading, user]);

  const loadCases = async () => {
    const { data, error } = await supabase.rpc("referrer_portal_cases" as any);
    if (error) {
      if (isMissingReferrerPortalError(error)) { setPhase("not_activated"); return; }
      toast.error(ar ? "تعذر تحميل حالاتك، أعد المحاولة" : "Could not load your cases, please retry");
      return;
    }
    setCases(scopeReferrerCases(data));
    setPhase("ready");
  };

  useEffect(() => {
    if (authLoading || !user) return;
    (async () => {
      const { data, error } = await supabase.rpc("referrer_portal_state" as any);
      if (error) {
        setPhase(isMissingReferrerPortalError(error) ? "not_activated" : "inactive");
        return;
      }
      const state = data as { active?: boolean; must_change_password?: boolean; doctor?: { name_ar: string | null; name_en: string | null } } | null;
      if (!state?.active) { setPhase("inactive"); return; }
      setDoctorNames({ name_ar: state.doctor?.name_ar ?? null, name_en: state.doctor?.name_en ?? null });
      if (state.must_change_password) { setPhase("must_change"); return; }
      await loadCases();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user]);

  const visible = useMemo(() => filterReferrerCases(cases, filter, search, lang), [cases, filter, search, lang]);
  const unread = totalUnreadNotes(cases);
  const doctorName = doctorDisplayName(doctorNames, lang);

  const openCase = async (patientId: string) => {
    setDetailLoading(true);
    const { data, error } = await supabase.rpc("referrer_portal_case" as any, { p_patient_id: patientId });
    setDetailLoading(false);
    if (error) {
      const denied = isReferrerAccessDenied(error);
      toast.error(denied
        ? (ar ? "الحالة دي مش من حالاتك المحولة" : "This case is not one of your referrals")
        : (ar ? "تعذر فتح الحالة، أعد المحاولة" : "Could not open the case, please retry"));
      return;
    }
    setDetail(data as CaseDetail);
    setCases((prev) => prev.map((c) => (c.patient.id === patientId ? { ...c, unread_notes: 0 } : c)));
  };

  const addNote = async () => {
    if (!detail) return;
    const invalid = validateNoteBody(noteBody);
    if (invalid) {
      toast.error(invalid === "empty"
        ? (ar ? "اكتب الملحوظة أولًا" : "Write the note first")
        : (ar ? "الملحوظة أطول من 4000 حرف" : "Note is longer than 4000 characters"));
      return;
    }
    setNoteSaving(true);
    const { error } = await supabase.rpc("referrer_portal_add_note" as any, {
      p_patient_id: detail.patient.id,
      p_body: noteBody.trim(),
    });
    setNoteSaving(false);
    if (error) { toast.error(ar ? "تعذر حفظ الملحوظة، أعد المحاولة" : "Could not save the note, please retry"); return; }
    setNoteBody("");
    toast.success(ar ? "اتسجلت ملحوظتك وهتظهر لفريق العيادة في ملف الحالة" : "Your note is recorded and visible to the clinic team in the case file");
    await openCase(detail.patient.id);
  };

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 8) { toast.error(ar ? "كلمة المرور يجب ألا تقل عن 8 أحرف" : "Password must be at least 8 characters"); return; }
    setPasswordSaving(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) { setPasswordSaving(false); toast.error(ar ? "تعذر تغيير كلمة المرور، جرّب كلمة أقوى وأعد المحاولة" : "Could not change the password; try a stronger one and retry"); return; }
    const { data: completed, error: completeError } = await supabase.rpc("referrer_portal_complete_password_change" as any);
    setPasswordSaving(false);
    if (completeError || completed !== true) {
      toast.error(ar ? "تم تغيير كلمة المرور لكن تعذر التفعيل؛ أعد المحاولة" : "Password changed, but activation failed. Please retry.");
      return;
    }
    setNewPassword("");
    await loadCases();
  };


  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = validatePasswordChange({ current: currentPassword, next: changeNewPassword, confirm: confirmPassword });
    if (invalid) {
      toast.error({
        current_required: ar ? "اكتب كلمة المرور الحالية" : "Enter your current password",
        too_short: ar ? "كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف" : "New password must be at least 8 characters",
        needs_letter_and_number: ar ? "كلمة المرور الجديدة لازم فيها حروف وأرقام" : "New password needs letters and numbers",
        confirm_mismatch: ar ? "تأكيد كلمة المرور مش مطابق" : "Password confirmation does not match",
        same_as_current: ar ? "كلمة المرور الجديدة لازم تختلف عن الحالية" : "New password must differ from the current one",
      }[invalid]);
      return;
    }
    if (!user?.email) { toast.error(ar ? "تعذر تغيير كلمة المرور، أعد المحاولة" : "Could not change the password, please retry"); return; }
    setChangeSaving(true);
    const { error: verifyError } = await supabase.auth.signInWithPassword({ email: user.email, password: currentPassword });
    if (verifyError) {
      setChangeSaving(false);
      toast.error(ar ? "كلمة المرور الحالية غير صحيحة" : "Current password is incorrect");
      return;
    }
    const { error } = await supabase.auth.updateUser({ password: changeNewPassword });
    setChangeSaving(false);
    if (error) { toast.error(ar ? "تعذر تغيير كلمة المرور، جرّب كلمة أقوى وأعد المحاولة" : "Could not change the password; try a stronger one and retry"); return; }
    setCurrentPassword("");
    setChangeNewPassword("");
    setConfirmPassword("");
    setChangeOpen(false);
    toast.success(ar ? "اتغيرت كلمة المرور بنجاح" : "Password changed successfully");
  };

  const logout = async () => { await signOut(); window.location.assign("/referrer-portal/login"); };

  if (authLoading || !user || phase === "loading") {
    return <main className="min-h-dvh grid place-items-center text-muted-foreground">…</main>;
  }
  if (phase === "not_activated") {
    return (
      <main className="min-h-dvh grid place-items-center p-4 sm:p-6" dir={ar ? "rtl" : "ltr"}>
        <Card className="w-full max-w-md p-5 text-center sm:p-6">
          <Stethoscope className="mx-auto mb-3 size-8 text-primary" />
          <h1 className="text-xl font-bold">{ar ? "بوابة دكتور الإحالة لسه ما اتفعّلتش" : "The referrer portal is not set up yet"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{ar ? "الخدمة دي لسه بتتجهز، تواصل مع العيادة." : "This service is still being set up; please contact the clinic."}</p>
        </Card>
      </main>
    );
  }
  if (phase === "inactive") {
    return (
      <main className="min-h-dvh grid place-items-center p-4 sm:p-6" dir={ar ? "rtl" : "ltr"}>
        <Card className="w-full max-w-md p-5 text-center sm:p-6">
          <ShieldCheck className="mx-auto mb-3 size-8 text-primary" />
          <h1 className="text-xl font-bold">{ar ? "بوابة دكتور الإحالة غير متاحة" : "Referrer portal unavailable"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{ar ? "الحساب ده مش مفعّل كبوابة دكتور إحالة، أو تم إيقافه. تواصل مع العيادة." : "This account is not enabled as a referrer portal account, or it has been suspended. Please contact the clinic."}</p>
          <button type="button" className="mt-2 inline-flex min-h-11 items-center px-3 text-sm text-primary hover:underline" onClick={logout}>{ar ? "تسجيل الخروج" : "Sign out"}</button>
        </Card>
      </main>
    );
  }
  if (phase === "must_change") {
    return (
      <main className="min-h-dvh grid place-items-center bg-muted/30 p-4 sm:p-6" dir={ar ? "rtl" : "ltr"}>
        <Card className="w-full max-w-md p-5 sm:p-6">
          <div className="text-center">
            <ShieldCheck className="mx-auto size-10 text-primary" />
            <h1 className="mt-3 text-2xl font-black">{ar ? "عيّن كلمة مرورك للمتابعة" : "Set your password to continue"}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{ar ? "كلمة المرور المؤقتة لازم تتغير قبل عرض أي حالة." : "The temporary password must be changed before any case is shown."}</p>
          </div>
          <form onSubmit={savePassword} className="mt-6 space-y-3">
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={8} required
              placeholder={ar ? "كلمة مرور جديدة" : "New password"} autoComplete="new-password"
              className="h-11 w-full rounded-md border bg-background px-3 text-base sm:text-sm" />
            <p className="text-xs text-muted-foreground">{ar ? "8 أحرف على الأقل." : "At least 8 characters."}</p>
            <Button type="submit" className="w-full" disabled={passwordSaving || newPassword.length < 8}>
              {passwordSaving ? "…" : (ar ? "تعيين كلمة المرور والمتابعة" : "Set password and continue")}
            </Button>
          </form>
          <button type="button" className="mt-2 flex min-h-11 w-full items-center justify-center text-sm text-primary hover:underline" onClick={logout}>{ar ? "تسجيل الخروج" : "Sign out"}</button>
        </Card>
      </main>
    );
  }

  const todayIso = localDateOnly();

  return (
    <main className="min-h-dvh bg-muted/30 px-3 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-4 sm:py-6 md:px-8" dir={ar ? "rtl" : "ltr"}>
      <div className="mx-auto max-w-6xl space-y-4 sm:space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border bg-background p-4 shadow-sm sm:gap-4 sm:p-5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-semibold text-primary"><Stethoscope className="size-4" />{ar ? "بوابة دكتور الإحالة" : "Referrer portal"}</p>
            <h1 className="mt-1 break-words text-xl font-black sm:text-2xl">{ar ? `أهلًا د. ${doctorName}` : `Welcome, Dr. ${doctorName}`}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{ar ? "حالاتك اللي حولتها للعيادة، وتقدمها لحظة بلحظة" : "The cases you referred to the clinic, and their progress"}</p>
          </div>
          <div className="grid w-full grid-cols-[1fr_1fr_auto] items-center gap-2 sm:flex sm:w-auto sm:shrink-0 sm:flex-wrap">
            {unread > 0 && <Badge className="col-span-3 justify-center py-1.5 sm:col-span-1">{ar ? `${unread} ملحوظة جديدة من الفريق` : `${unread} new team notes`}</Badge>}
            <Button variant="outline" size="sm" className="min-w-0 px-2 sm:px-3" onClick={() => setLang(ar ? "en" : "ar")}>{ar ? "English" : "العربية"}</Button>
            <Button variant="outline" size="sm" className="min-w-0 whitespace-nowrap px-2 text-[13px] sm:px-3 sm:text-sm" onClick={() => setChangeOpen(true)}>
              <KeyRound className="me-2 size-4" />{ar ? "تغيير كلمة المرور" : "Change password"}
            </Button>
            <Button variant="ghost" size="icon" onClick={logout} aria-label={ar ? "تسجيل الخروج" : "Sign out"}><LogOut className="size-4" /></Button>
          </div>
        </header>

        {!detail ? (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b p-4 sm:p-5">
              <h2 className="text-lg font-bold">{ar ? "حالاتي" : "My cases"}</h2>
              <div className="flex flex-1 gap-1 sm:flex-none">
                {(["active", "ended", "all"] as ReferrerCaseFilter[]).map((f) => (
                  <Button key={f} size="sm" className="flex-1 sm:flex-none" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)}>
                    {f === "active" ? (ar ? "نشطة" : "Active") : f === "ended" ? (ar ? "منتهية" : "Ended") : (ar ? "الكل" : "All")}
                  </Button>
                ))}
              </div>
              <label className="relative w-full sm:ms-auto sm:w-64">
                <Search className="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder={ar ? "ابحث بالاسم أو الكود أو التشخيص" : "Search name, code or diagnosis"}
                  className="h-11 w-full rounded-md border bg-background ps-9 pe-3 text-base sm:text-sm" />
              </label>
            </div>
            <div className="divide-y">
              {visible.length ? visible.map((c) => (
                <button key={c.referral_id} type="button" disabled={detailLoading}
                  onClick={() => openCase(c.patient.id)}
                  className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-start hover:bg-muted/40 sm:p-5">
                  <div>
                    <p className="font-semibold">
                      {patientDisplayName(c.patient, lang)}
                      {c.patient.patient_code != null && <span className="ms-2 text-xs text-muted-foreground">#{c.patient.patient_code}</span>}
                      {c.unread_notes > 0 && <Badge className="ms-2">{ar ? "جديد" : "New"}</Badge>}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {c.diagnosis || (ar ? "حالة علاج طبيعي" : "Physiotherapy case")}
                      {" · "}{ar ? `حولته ${fmtDate(c.referred_on, lang)}` : `Referred ${fmtDate(c.referred_on, lang)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="outline">{ar ? `${c.sessions_done} جلسة تمت` : `${c.sessions_done} sessions done`}</Badge>
                    {c.last_pain_level != null && <Badge variant="outline">{ar ? `الألم الآن ${c.last_pain_level}/10` : `Pain now ${c.last_pain_level}/10`}</Badge>}
                    {c.next_appointment_at && <Badge variant="outline">{ar ? `الجاي: ${fmtDateTime(c.next_appointment_at, lang)}` : `Next: ${fmtDateTime(c.next_appointment_at, lang)}`}</Badge>}
                    {c.referral_status === "ended" && <Badge variant="secondary">{ar ? "إحالة منتهية" : "Referral ended"}</Badge>}
                  </div>
                </button>
              )) : (
                <p className="p-5 text-center text-sm text-muted-foreground sm:p-6">
                  {ar ? "لا توجد حالات مطابقة" : "No matching cases"}
                </p>
              )}
            </div>
          </Card>
        ) : (
          <div className="space-y-4 sm:space-y-6">
            <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => setDetail(null)}>{ar ? "رجوع لحالاتي" : "Back to my cases"}</Button>
            <Card className="p-4 sm:p-5">
              <h2 className="text-xl font-black">{patientDisplayName(detail.patient, lang)}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {ar ? `حولته ${fmtDate(detail.referral.referred_on, lang)}` : `Referred ${fmtDate(detail.referral.referred_on, lang)}`}
                {detail.referral.referral_reason ? ` · ${detail.referral.referral_reason}` : ""}
              </p>
              {detail.physio_cases.map((pc) => (
                <div key={pc.id} className="mt-3 border-t pt-3">
                  <p className="font-semibold">{pc.diagnosis || (ar ? "خطة علاج" : "Treatment plan")}</p>
                  {pc.treatment_goal && <p className="mt-1 text-sm text-muted-foreground">{pc.treatment_goal}</p>}
                </div>
              ))}
            </Card>

            <div className="grid gap-4 sm:gap-6 lg:grid-cols-[1.15fr_0.85fr]">
              <div className="min-w-0 space-y-4 sm:space-y-6">
                <Card className="overflow-hidden">
                  <div className="border-b p-4 sm:p-5"><h3 className="flex items-center gap-2 text-lg font-bold"><Activity className="size-5 text-primary" />{ar ? "الجلسات وما تم فيها" : "Sessions and what was done"}</h3></div>
                  <div className="divide-y">
                    {detail.sessions.length ? detail.sessions.map((s) => (
                      <div key={s.id} className="space-y-2 p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <p className="font-semibold">{ar ? `الجلسة رقم ${s.session_number}` : `Session ${s.session_number}`} · {fmtDate(s.session_date, lang)}</p>
                          {s.pain_level != null && <Badge variant="outline">{ar ? `الألم ${s.pain_level}/10` : `Pain ${s.pain_level}/10`}</Badge>}
                        </div>
                        {s.interventions && <p className="text-sm"><strong>{ar ? "ما تم: " : "Done: "}</strong>{s.interventions}</p>}
                        {s.symptom_change && <p className="text-sm"><strong>{ar ? "التغير: " : "Progress: "}</strong>{s.symptom_change}</p>}
                        {s.next_recommendation && <p className="text-sm text-muted-foreground"><strong>{ar ? "التالي: " : "Next: "}</strong>{s.next_recommendation}</p>}
                      </div>
                    )) : <p className="p-5 text-center text-sm text-muted-foreground sm:p-6">{ar ? "لا توجد جلسات مسجلة بعد" : "No sessions recorded yet"}</p>}
                  </div>
                </Card>

                <Card className="p-4 sm:p-5">
                  <h3 className="text-lg font-bold">{ar ? "الخطة والأهداف والقياسات" : "Plan, goals and measurements"}</h3>
                  <div className="mt-4 space-y-5">
                    {detail.treatment_plans.length ? detail.treatment_plans.map((plan) => (
                      <div key={plan.id}>
                        <p className="font-semibold">{(ar ? plan.name_ar || plan.name_en : plan.name_en || plan.name_ar) || (ar ? "خطة علاج" : "Treatment plan")}</p>
                        <div className="mt-3 space-y-3">
                          {plan.goals.length ? plan.goals.map((goal) => {
                            const pct = goalProgressPercent(goal);
                            const latest = goal.measurements[goal.measurements.length - 1];
                            return (
                              <div key={goal.id} className="rounded-lg border p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-sm font-medium">{(ar ? goal.label_ar || goal.label_en : goal.label_en || goal.label_ar) || goal.kind}</p>
                                  {pct != null && <Badge variant="outline">{ar ? `تقدم ${pct}%` : `${pct}% progress`}</Badge>}
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {ar ? `البداية ${goal.baseline_value}${goal.unit} · الهدف ${goal.target_value}${goal.unit}` : `Baseline ${goal.baseline_value}${goal.unit} · Target ${goal.target_value}${goal.unit}`}
                                  {latest ? (ar ? ` · آخر قياس ${latest.value}${goal.unit} (${fmtDate(latest.measured_at, lang)})` : ` · Latest ${latest.value}${goal.unit} (${fmtDate(latest.measured_at, lang)})`) : (ar ? " · لا قياسات بعد" : " · No measurements yet")}
                                </p>
                                {pct != null && (
                                  <div className="mt-2 h-2 overflow-hidden rounded bg-muted">
                                    <div className="h-full bg-primary" style={{ width: `${Math.max(0, pct)}%` }} />
                                  </div>
                                )}
                              </div>
                            );
                          }) : <p className="text-sm text-muted-foreground">{ar ? "لا أهداف قياسية مسجلة في الخطة دي" : "No measured goals on this plan"}</p>}
                        </div>
                      </div>
                    )) : <p className="text-sm text-muted-foreground">{ar ? "لا توجد خطة علاج مسجلة" : "No treatment plan recorded"}</p>}
                  </div>
                </Card>
              </div>

              <div className="min-w-0 space-y-4 sm:space-y-6">
                <Card className="p-4 sm:p-5">
                  <h3 className="flex items-center gap-2 text-lg font-bold"><CalendarDays className="size-5 text-primary" />{ar ? "المواعيد القادمة" : "Upcoming appointments"}</h3>
                  <div className="mt-4 space-y-3">
                    {detail.upcoming_appointments.length ? detail.upcoming_appointments.map((a) => (
                      <div key={a.id} className="flex items-center justify-between gap-3 border-b pb-3 last:border-0">
                        <p className="text-sm font-medium">{(ar ? a.service_name_ar || a.service_name_en : a.service_name_en || a.service_name_ar) || "—"}</p>
                        <p className="text-xs text-muted-foreground">{fmtDateTime(a.scheduled_at, lang)}</p>
                      </div>
                    )) : <p className="text-sm text-muted-foreground">{ar ? "لا مواعيد قادمة" : "No upcoming appointments"}</p>}
                  </div>
                </Card>

                <Card className="p-4 sm:p-5">
                  <h3 className="flex items-center gap-2 text-lg font-bold"><Package className="size-5 text-primary" />{ar ? "رصيد الباقة" : "Package balance"}</h3>
                  <div className="mt-4 space-y-3">
                    {detail.packages.length ? detail.packages.map((pkg) => {
                      const state = packageBalanceState(pkg, todayIso);
                      return (
                        <div key={pkg.id} className="border-b pb-3 last:border-0">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-semibold">{(ar ? pkg.name_ar || pkg.name_en : pkg.name_en || pkg.name_ar) || (ar ? "باقة جلسات" : "Session package")}</p>
                            <Badge variant="outline">
                              {state === "active" ? (ar ? "نشطة" : "Active")
                                : state === "exhausted" ? (ar ? "خلصت" : "Exhausted")
                                : state === "expired" ? (ar ? "انتهت صلاحيتها" : "Expired")
                                : (ar ? "ملغية" : "Cancelled")}
                            </Badge>
                          </div>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {ar ? `فاضل ${pkg.remaining_sessions} من ${pkg.total_sessions} جلسة · صالحة لحد ${fmtDate(pkg.expires_on, lang)}`
                              : `${pkg.remaining_sessions} of ${pkg.total_sessions} sessions left · valid until ${fmtDate(pkg.expires_on, lang)}`}
                          </p>
                        </div>
                      );
                    }) : <p className="text-sm text-muted-foreground">{ar ? "لا باقة جلسات مسجلة" : "No session package recorded"}</p>}
                  </div>
                </Card>

                <Card className="p-4 sm:p-5">
                  <h3 className="flex items-center gap-2 text-lg font-bold"><MessageSquarePlus className="size-5 text-primary" />{ar ? "ملحوظات متبادلة مع الفريق" : "Notes with the clinic team"}</h3>
                  <div className="mt-4 space-y-3">
                    {detail.notes.length ? detail.notes.map((n) => (
                      <div key={n.id} className={`rounded-lg border p-3 ${n.author_kind === "referrer" ? "bg-primary/5" : ""}`}>
                        <p className="text-xs text-muted-foreground">
                          {n.author_kind === "referrer" ? (ar ? "أنت" : "You") : (n.author_name || (ar ? "فريق العيادة" : "Clinic team"))}
                          {" · "}{fmtDateTime(n.created_at, lang)}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap text-sm">{n.body}</p>
                      </div>
                    )) : <p className="text-sm text-muted-foreground">{ar ? "لا ملحوظات بعد. اكتب أول ملحوظة وهتوصل لفريق العيادة في ملف الحالة." : "No notes yet. Write the first one and it reaches the clinic team in the case file."}</p>}
                  </div>
                  <textarea value={noteBody} onChange={(e) => setNoteBody(e.target.value)} rows={3} maxLength={4000}
                    placeholder={ar ? "اكتب ملحوظة لدكتور العلاج الطبيعي…" : "Write a note for the physiotherapist…"}
                    className="mt-4 w-full rounded-md border bg-background px-3 py-2 text-base sm:text-sm" />
                  <Button className="mt-2 w-full" disabled={noteSaving || !noteBody.trim()} onClick={addNote}>
                    {noteSaving ? "…" : (ar ? "إرسال الملحوظة للفريق" : "Send note to the team")}
                  </Button>
                </Card>
              </div>
            </div>
          </div>
        )}

        <Dialog open={changeOpen} onOpenChange={setChangeOpen}>
          <DialogContent className="max-w-md w-[calc(100vw-2rem)] sm:w-full" dir={ar ? "rtl" : "ltr"}>
            <DialogHeader>
              <DialogTitle>{ar ? "تغيير كلمة المرور" : "Change password"}</DialogTitle>
            </DialogHeader>
            <form onSubmit={changePassword} className="space-y-3">
              <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required
                placeholder={ar ? "كلمة المرور الحالية" : "Current password"} autoComplete="current-password"
                className="h-11 w-full rounded-md border bg-background px-3 text-base sm:text-sm" />
              <input type="password" value={changeNewPassword} onChange={(e) => setChangeNewPassword(e.target.value)} required minLength={8}
                placeholder={ar ? "كلمة مرور جديدة" : "New password"} autoComplete="new-password"
                className="h-11 w-full rounded-md border bg-background px-3 text-base sm:text-sm" />
              <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={8}
                placeholder={ar ? "تأكيد كلمة المرور الجديدة" : "Confirm new password"} autoComplete="new-password"
                className="h-11 w-full rounded-md border bg-background px-3 text-base sm:text-sm" />
              <p className="text-xs text-muted-foreground">{ar ? "8 أحرف على الأقل، وفيها حروف وأرقام." : "At least 8 characters, with letters and numbers."}</p>
              <DialogFooter>
                <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setChangeOpen(false)}>{ar ? "إلغاء" : "Cancel"}</Button>
                <Button type="submit" className="w-full sm:w-auto" disabled={changeSaving}>{changeSaving ? "…" : (ar ? "تغيير كلمة المرور" : "Change password")}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <p className="text-center text-xs text-muted-foreground">
          {ar ? "البوابة دي بتعرض حالاتك المحولة بس، من غير أي أسعار أو فواتير." : "This portal shows only your referred cases, with no prices or invoices."}
        </p>
      </div>
    </main>
  );
}
