import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, CalendarPlus, Clock3, FileText, LogOut, Mail, Phone, ShieldCheck, Activity, Upload, FolderOpen } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

type PortalData = {
  patient: { id: string; patient_code: number | null; first_name_en: string; last_name_en: string | null; first_name_ar: string | null; last_name_ar: string | null; name_language: string | null; phone: string | null; email: string | null; dob: string | null; gender: string | null };
  clinic: { name_en: string; name_ar: string; support_email: string | null; support_phone: string | null; complaint_instructions_en: string | null; complaint_instructions_ar: string | null };
  appointments: Array<{ id: string; scheduled_at: string; status: string; service_name_en: string | null; service_name_ar: string | null; doctor_name_en: string | null; doctor_name_ar: string | null; room: string | null }>;
  invoices: Array<{ id: string; invoice_number: string | null; invoice_date: string; status: string; total: number | null; paid_amount: number | null; balance: number | null }>;
  physio_cases: Array<{ id: string; diagnosis: string | null; treatment_goal: string | null; status: string; start_date: string; expected_sessions: number; followup_enabled: boolean; followup_due_date: string | null }>;
  sessions: Array<{ id: string; case_id: string; session_number: number; session_date: string; attendance: string; pain_level: number | null; symptom_change: string | null; interventions: string | null; home_exercise: string | null; next_recommendation: string | null; next_review_plan: string | null }>;
};

function patientName(p: PortalData["patient"], lang: "ar" | "en") {
  return lang === "ar"
    ? [p.first_name_ar || p.first_name_en, p.last_name_ar || p.last_name_en].filter(Boolean).join(" ")
    : [p.first_name_en || p.first_name_ar, p.last_name_en || p.last_name_ar].filter(Boolean).join(" ");
}
function date(value: string | null, lang: "ar" | "en") { return value ? new Date(value).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-EG", { year: "numeric", month: "long", day: "numeric" }) : "—"; }
function dateTime(value: string, lang: "ar" | "en") { return new Date(value).toLocaleString(lang === "ar" ? "ar-EG" : "en-EG", { dateStyle: "medium", timeStyle: "short" }); }
function labelStatus(value: string, lang: "ar" | "en") {
  const labels: Record<string, [string, string]> = { scheduled: ["مطلوب تأكيده", "Scheduled"], confirmed: ["مؤكد", "Confirmed"], completed: ["مكتمل", "Completed"], cancelled: ["ملغي", "Cancelled"], in_progress: ["جارٍ", "In progress"], done: ["تمت", "Done"], missed: ["لم يحضر", "Missed"] };
  return labels[value]?.[lang === "ar" ? 0 : 1] || value;
}

// A real RPC-call error (as opposed to a normal {active:false} business
// result) from these SECURITY DEFINER functions almost always means the
// session's JWT was rejected outright -- expired/invalid access token
// restored from localStorage past its lifetime, refresh failure, etc.
// PostgREST/GoTrue surface that as an HTTP 401 with wording like
// "JWT expired" / "invalid JWT" / "invalid claim" / "session ... not found".
function isAuthSessionError(error: unknown): boolean {
  const anyErr = error as { status?: number; code?: string; message?: string } | null;
  if (!anyErr) return false;
  if (anyErr.status === 401) return true;
  const text = `${anyErr.code ?? ""} ${anyErr.message ?? ""}`.toLowerCase();
  return /jwt|token|session|unauthoriz|not authenticated|invalid claim/.test(text);
}

type PortalDoc = { id: string; document_type: string; file_name: string; file_size: number | null; file_url: string; uploaded_via: string; review_status: string; created_at: string };
const DOC_TYPES: Array<[string, string, string]> = [
  ["xray", "أشعة سينية", "X-ray"], ["mri", "رنين مغناطيسي", "MRI"], ["ct_scan", "أشعة مقطعية", "CT scan"],
  ["lab_result", "نتيجة تحاليل", "Lab result"], ["report", "تقرير طبي", "Medical report"], ["other", "ملف آخر", "Other file"],
];

function PortalDocuments({ lang, patientId }: { lang: "ar" | "en"; patientId: string }) {
  const [docs, setDocs] = useState<PortalDoc[]>([]);
  const [docType, setDocType] = useState("xray");
  const [consent, setConsent] = useState(false);
  const [uploading, setUploading] = useState(false);
  const load = async () => {
    const { data } = await supabase.rpc("patient_portal_documents" as any);
    setDocs(Array.isArray(data) ? (data as PortalDoc[]) : []);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (!consent) { toast.error(lang === "ar" ? "وافق على مشاركة الملف مع فريق العيادة أولًا" : "Please consent to sharing the file with the clinic team first"); return; }
    const ALLOWED = /\.(jpe?g|png|webp|gif|pdf|dcm|dicom)$/i;
    setUploading(true);
    for (const file of Array.from(files)) {
      if (file.size > 20 * 1024 * 1024 || !ALLOWED.test(file.name)) {
        toast.error(lang === "ar" ? `${file.name}: نوع أو حجم غير مدعوم (حتى 20MB)` : `${file.name}: unsupported type or size (up to 20MB)`);
        continue;
      }
      const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100) || "file";
      const path = `${patientId}/${Date.now()}-${safe}`;
      const { error: upErr } = await supabase.storage.from("patient-docs").upload(path, file);
      if (upErr) { toast.error(lang === "ar" ? "تعذر رفع الملف، أعد المحاولة" : "Upload failed, please retry"); continue; }
      const { error } = await supabase.rpc("patient_portal_register_upload" as any, {
        p_path: path, p_file_name: file.name, p_file_size: file.size, p_document_type: docType, p_consent: true,
      });
      if (error) { await supabase.storage.from("patient-docs").remove([path]); toast.error(lang === "ar" ? "تعذر تسجيل الملف، أعد المحاولة" : "Could not register the file, please retry"); continue; }
      toast.success(lang === "ar" ? "تم رفع الملف، وسيصل تنبيه للفريق لمراجعته" : "File uploaded — the team has been notified to review it");
    }
    setUploading(false);
    load();
  };
  const open = async (path: string) => {
    const { data } = await supabase.storage.from("patient-docs").createSignedUrl(path, 3600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank");
  };
  const typeLabel = (v: string) => DOC_TYPES.find(([k]) => k === v)?.[lang === "ar" ? 1 : 2] || v;
  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-2 text-lg font-bold"><FolderOpen className="size-5 text-primary" />{lang === "ar" ? "أشعاتي وملفاتي" : "My scans & files"}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{lang === "ar" ? "ارفع أشعة أو تقريرًا أو صورة، وسيظهر مباشرة في ملفك عند فريق العيادة." : "Upload a scan, report or image — it appears directly in your file for the clinic team."}</p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex-1 space-y-1.5 text-sm">
          <span className="font-medium">{lang === "ar" ? "نوع الملف" : "File type"}</span>
          <select value={docType} onChange={(e) => setDocType(e.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
            {DOC_TYPES.map(([k, ar, en]) => <option key={k} value={k}>{lang === "ar" ? ar : en}</option>)}
          </select>
        </label>
        <label className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-2.5 text-sm ${consent ? "hover:bg-muted/40" : "opacity-60"}`}>
          <Upload className="size-4" />{uploading ? (lang === "ar" ? "جارٍ الرفع…" : "Uploading…") : (lang === "ar" ? "رفع ملف" : "Upload file")}
          <input type="file" multiple accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,.dcm,.dicom" className="hidden" disabled={uploading} onChange={(e) => upload(e.target.files)} />
        </label>
      </div>
      <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
        {lang === "ar" ? "أوافق على مشاركة الملفات التي أرفعها مع فريق العيادة المعالج، وأعلم أنها تُحفظ بشكل خاص ولا يطّلع عليها إلا الفريق المختص." : "I consent to sharing the files I upload with my treating clinic team, and understand they are stored privately and seen only by the authorised team."}
      </label>
      <div className="mt-4 divide-y">
        {docs.length ? docs.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <button onClick={() => open(d.file_url)} className="min-w-0 text-start">
              <span className="block truncate text-sm font-medium hover:underline">{d.file_name}</span>
              <span className="text-xs text-muted-foreground">{typeLabel(d.document_type)} · {date(d.created_at, lang)}{d.uploaded_via === "patient_portal" ? (lang === "ar" ? " · رفعته أنت" : " · uploaded by you") : ""}</span>
            </button>
            <Badge variant={d.review_status === "pending" ? "default" : "outline"}>
              {d.review_status === "pending" ? (lang === "ar" ? "بانتظار مراجعة الفريق" : "Awaiting team review") : (lang === "ar" ? "تمت مراجعته" : "Reviewed")}
            </Badge>
          </div>
        )) : <p className="py-4 text-center text-sm text-muted-foreground">{lang === "ar" ? "لا توجد ملفات بعد" : "No files yet"}</p>}
      </div>
    </Card>
  );
}

export default function PatientPortal() {
  const { lang, setLang } = useI18n();
  const { user, loading: authLoading, signOut } = useAuth();
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [firstPasswordSetup, setFirstPasswordSetup] = useState(true);
  const [newPassword, setNewPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [username, setUsername] = useState("");
  const [usernameSaving, setUsernameSaving] = useState(false);
  // P7: "failed" may succeed on retry, "inactive" never will. They shared one card
  // whose only instruction was the invitation link -- single-use, already consumed.
  const [blocked, setBlocked] = useState<"inactive" | "failed" | null>(null);

  // RBAC-12 fix: this route was never wrapped in an auth check at all --
  // visiting it with no session (or a session for a different account,
  // e.g. a stale staff login) called patient_portal_password_state()
  // anyway, which just returns {active:false} for a null/mismatched
  // auth.uid() rather than erroring. The page then rendered the generic
  // "Patient portal unavailable" message, indistinguishable from a
  // genuinely disabled account, instead of sending an unauthenticated
  // visitor to the login page where they belong.
  useEffect(() => {
    if (!authLoading && !user) {
      window.location.assign("/patient-portal/login");
    }
  }, [authLoading, user]);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    (async () => {
      const { data: state, error: stateError } = await supabase.rpc("patient_portal_password_state");
      if (!active) return;
      // RBAC-12 follow-up: patient_portal_password_state() only ever returns
      // {active:false} through normal business logic (no matching account,
      // disabled, etc.) -- it does not error for that case, since it runs
      // fine even when auth.uid() is null. An actual `stateError` here means
      // the RPC call itself was rejected, almost always because the session
      // held in this tab is stale (expired/invalid JWT restored from
      // localStorage past its lifetime). Treating that the same as "genuinely
      // no account" showed the same misleading "portal unavailable" card a
      // patient with a real, active account could hit just by returning to
      // an old tab -- it should instead be treated like no session at all
      // and bounce to login, not told their account is unavailable.
      if (stateError && isAuthSessionError(stateError)) {
        await supabase.auth.signOut();
        window.location.assign("/patient-portal/login");
        return;
      }
      if (stateError || !(state as any)?.active) {
        // Same login surface: an external referring doctor lands here too
        // and is routed to their own portal instead of a dead end.
        if (!stateError) {
          const { data: referrerState } = await supabase.rpc("referrer_portal_state" as any);
          if (!active) return;
          if ((referrerState as any)?.active) {
            window.location.assign("/referrer-portal");
            return;
          }
        }
        setBlocked(stateError ? "failed" : "inactive");
        toast.error(stateError
          ? (lang === "ar" ? "تعذر التحقق من الحساب. تحقق من الاتصال وأعد المحاولة." : "Could not verify your account. Check your connection and try again.")
          : (lang === "ar" ? "لا يمكن الوصول إلى بوابة المريض بهذا الحساب" : "This account cannot access the patient portal"));
        setLoading(false);
        return;
      }
      // ZMED-301: activated_at IS NULL is the state an invitation leaves the patient in -- no secret of
      // their own. patient_portal_password_state() already folds that into must_change_password; checking
      // `activated === false` as well covers a database where only one of the two RPCs is migrated.
      const activated = (state as { activated?: boolean } | null)?.activated;
      const forceChange = (state as { must_change_password?: boolean } | null)?.must_change_password === true || activated === false;
      setMustChangePassword(forceChange);
      setFirstPasswordSetup(activated === false);
      if (forceChange) {
        setData(null);
        setLoading(false);
        return;
      }
      const [{ data: snapshot, error }, { data: profile }] = await Promise.all([
        supabase.rpc("patient_portal_snapshot"),
        user?.id ? supabase.from("profiles").select("username").eq("id", user.id).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      if (!active) return;
      if (error && isAuthSessionError(error)) {
        await supabase.auth.signOut();
        window.location.assign("/patient-portal/login");
        return;
      }
      if (error) { setBlocked("failed"); toast.error(lang === "ar" ? "تعذر تحميل بيانات بوابة المريض. تحقق من الاتصال وأعد المحاولة." : "Could not load your portal data. Check your connection and try again."); setLoading(false); return; }
      setData(snapshot as unknown as PortalData);
      setUsername(profile?.username ?? "");
      setLoading(false);
    })();
    return () => { active = false; };
  }, [lang, authLoading, user]);

  const logout = async () => { await signOut(); window.location.assign("/auth"); };
  const saveUsername = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(value)) { toast.error(lang === "ar" ? "استخدم 3–32 حرفًا إنجليزيًا أو أرقامًا أو نقطة أو شرطة" : "Use 3–32 letters, numbers, dot, underscore, or hyphen"); return; }
    setUsernameSaving(true);
    const { data: result, error } = await supabase.rpc("patient_portal_set_username", { p_username: value });
    setUsernameSaving(false);
    if (error || !(result as any)?.username) { toast.error(lang === "ar" ? "اسم المستخدم مستخدم بالفعل أو غير صالح" : "Username is already in use or invalid"); return; }
    setUsername(value);
    toast.success(lang === "ar" ? "تم حفظ اسم المستخدم" : "Username saved");
  };

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 8) { toast.error(lang === "ar" ? "كلمة المرور يجب ألا تقل عن 8 أحرف" : "Password must be at least 8 characters"); return; }
    setPasswordSaving(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) { setPasswordSaving(false); toast.error(error.message); return; }
    const { data: completed, error: completeError } = await supabase.rpc("patient_portal_complete_password_change");
    setPasswordSaving(false);
    if (completeError || completed !== true) { toast.error(lang === "ar" ? "تم تغيير كلمة المرور لكن تعذر تفعيل الحساب؛ أعد المحاولة." : "Password changed, but the account could not be activated. Please retry."); return; }
    setNewPassword("");
    setMustChangePassword(false);
    toast.success(lang === "ar" ? "تم تغيير كلمة المرور وتفعيل الحساب" : "Password changed and account activated");
    window.location.reload();
  };
  if (authLoading || !user) return <main className="min-h-dvh grid place-items-center text-muted-foreground">…</main>;
  if (loading) return <main className="min-h-dvh grid place-items-center text-muted-foreground">…</main>;
  if (mustChangePassword) {
    const title = firstPasswordSetup
      ? (lang === "ar" ? "عيّن كلمة مرورك للمتابعة" : "Set your password to continue")
      : (lang === "ar" ? "يجب تغيير كلمة المرور" : "Password change required");
    const hint = firstPasswordSetup
      ? (lang === "ar" ? "رابط الدعوة يُستخدم مرة واحدة ولا يمنحك كلمة مرور. عيّن واحدة الآن، وإلا لن تتمكن من الدخول إلى بوابة المريض بعد إغلاق هذه الصفحة." : "Your invitation link can be used once and does not come with a password. Set one now — otherwise you cannot sign in to the Patient Portal after this page is closed.")
      : (lang === "ar" ? "لأمان حسابك، يجب تعيين كلمة مرور جديدة قبل عرض أي بيانات في بوابة المريض." : "For your security, set a new password before any Patient Portal data can be displayed.");
    return (
      <main className="min-h-dvh grid place-items-center bg-muted/30 p-6" dir={lang === "ar" ? "rtl" : "ltr"}>
        <Card className="w-full max-w-md p-6">
          <div className="text-center">
            <ShieldCheck className="mx-auto size-10 text-primary" />
            <h1 className="mt-3 text-2xl font-black">{title}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{hint}</p>
          </div>
          <form onSubmit={savePassword} className="mt-6 space-y-3">
            <input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={8} required placeholder={lang === "ar" ? "كلمة مرور جديدة" : "New password"} className="h-10 w-full rounded-md border bg-background px-3 text-sm" autoComplete="new-password" />
            {/* P4: the submit button stays disabled under 8 characters, so the rule has to be on screen. */}
            <p className="text-xs text-muted-foreground">{lang === "ar" ? "8 أحرف على الأقل." : "At least 8 characters."}</p>
            <Button type="submit" className="w-full" disabled={passwordSaving || newPassword.length < 8}>{passwordSaving ? "…" : (firstPasswordSetup ? (lang === "ar" ? "تعيين كلمة المرور والمتابعة" : "Set password and continue") : (lang === "ar" ? "تغيير كلمة المرور والمتابعة" : "Change password and continue"))}</Button>
          </form>
          <button type="button" className="mt-4 w-full text-center text-xs text-primary hover:underline" onClick={logout}>{lang === "ar" ? "تسجيل الخروج" : "Sign out"}</button>
        </Card>
      </main>
    );
  }
  // P7: a refused request is worth retrying; a disabled account never is.
  if (!data) return <main className="min-h-dvh grid place-items-center p-6" dir={lang === "ar" ? "rtl" : "ltr"}><Card className="max-w-md p-6 text-center"><ShieldCheck className="mx-auto mb-3 size-8 text-primary" />{blocked === "failed" ? <><h1 className="text-xl font-bold">{lang === "ar" ? "تعذر فتح بوابة المريض" : "The patient portal could not be loaded"}</h1><p className="mt-2 text-sm leading-6 text-muted-foreground">{lang === "ar" ? "حدث خطأ أثناء فتح حسابك. أعد المحاولة، وإن تكرر الأمر تواصل مع العيادة." : "Something went wrong while opening your account. Try again, and if it keeps happening contact the clinic."}</p><Button className="mt-4" onClick={() => window.location.reload()}>{lang === "ar" ? "إعادة المحاولة" : "Try again"}</Button></> : <><h1 className="text-xl font-bold">{lang === "ar" ? "بوابة المريض غير متاحة" : "Patient portal unavailable"}</h1><p className="mt-2 text-sm leading-6 text-muted-foreground">{lang === "ar" ? "حسابك لدى هذه العيادة غير مفعّل. تواصل مع العيادة لتفعيل الوصول؛ رابط الدعوة يُستخدم مرة واحدة ولا يمكنه إعادة فتح الحساب." : "This clinic has not enabled your account. Contact the clinic to enable access; the invitation link works only once and cannot reopen an account."}</p></>}</Card></main>;

  const upcoming = data.appointments.filter((item) => !["cancelled", "completed"].includes(item.status));
  const supportEmail = data.clinic.support_email;
  const supportPhone = data.clinic.support_phone;
  const complaintText = lang === "ar" ? data.clinic.complaint_instructions_ar : data.clinic.complaint_instructions_en;

  return <main className="min-h-dvh bg-muted/30 px-4 py-6 md:px-8" dir={lang === "ar" ? "rtl" : "ltr"}>
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border bg-background p-5 shadow-sm">
        <div><p className="text-sm font-semibold text-primary">{lang === "ar" ? data.clinic.name_ar : data.clinic.name_en}</p><h1 className="mt-1 text-2xl font-black">{lang === "ar" ? `مرحبًا ${patientName(data.patient, lang)}` : `Welcome, ${patientName(data.patient, lang)}`}</h1><p className="mt-1 text-sm text-muted-foreground">{lang === "ar" ? "ملفك الصحي ومواعيدك في مكان واحد" : "Your health information and appointments in one place"}</p></div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild size="sm" className="gradient-primary text-primary-foreground">
            <Link to="/book"><CalendarPlus className="me-2 size-4" />{lang === "ar" ? "حجز موعد جديد" : "Book new appointment"}</Link>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{lang === "ar" ? "English" : "العربية"}</Button>
          <Button variant="ghost" size="icon" onClick={logout} aria-label={lang === "ar" ? "تسجيل الخروج" : "Sign out"}><LogOut className="size-4" /></Button>
        </div>
      </header>

      <section className="grid gap-4 md:grid-cols-3">
        <Card className="p-5"><p className="text-xs text-muted-foreground">{lang === "ar" ? "اسم المريض" : "Patient name"}</p><p className="mt-1 text-lg font-bold">{patientName(data.patient, lang)}</p>{data.patient.patient_code ? <p className="mt-1 text-xs text-muted-foreground">#{data.patient.patient_code}</p> : null}</Card>
        <Card className="p-5"><p className="text-xs text-muted-foreground">{lang === "ar" ? "المواعيد القادمة" : "Upcoming appointments"}</p><p className="mt-1 text-3xl font-black text-primary">{upcoming.length}</p></Card>
        <Card className="p-5"><p className="text-xs text-muted-foreground">{lang === "ar" ? "جلسات العلاج" : "Treatment sessions"}</p><p className="mt-1 text-3xl font-black text-primary">{data.sessions.length}</p></Card>
      </section>

      <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b p-5">
              <h2 className="flex items-center gap-2 text-lg font-bold"><CalendarDays className="size-5 text-primary" />{lang === "ar" ? "المواعيد" : "Appointments"}</h2>
              <Button asChild size="sm" variant="outline">
                <Link to="/book"><CalendarPlus className="me-2 size-4" />{lang === "ar" ? "حجز جديد" : "New booking"}</Link>
              </Button>
            </div>
            <div className="divide-y">{data.appointments.length ? data.appointments.map((item) => <div key={item.id} className="p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">{lang === "ar" ? item.service_name_ar || item.service_name_en : item.service_name_en || item.service_name_ar}</p><p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><Clock3 className="size-3.5" />{dateTime(item.scheduled_at, lang)}</p></div><Badge variant="outline">{labelStatus(item.status, lang)}</Badge></div>{item.doctor_name_en || item.doctor_name_ar ? <p className="mt-2 text-sm text-muted-foreground">{lang === "ar" ? item.doctor_name_ar || item.doctor_name_en : item.doctor_name_en || item.doctor_name_ar}</p> : null}</div>) : <div className="p-6 text-center space-y-3"><p className="text-sm text-muted-foreground">{lang === "ar" ? "لا توجد مواعيد مسجلة" : "No appointments recorded"}</p><Button asChild size="sm"><Link to="/book"><CalendarPlus className="me-2 size-4" />{lang === "ar" ? "احجز أول موعد" : "Book your first appointment"}</Link></Button></div>}</div>
          </Card>

          <Card className="overflow-hidden"><div className="border-b p-5"><h2 className="flex items-center gap-2 text-lg font-bold"><Activity className="size-5 text-primary" />{lang === "ar" ? "الجلسات وما تم تنفيذُه" : "Sessions and what was done"}</h2></div><div className="divide-y">{data.sessions.length ? data.sessions.map((item) => <div key={item.id} className="space-y-2 p-5"><div className="flex flex-wrap items-center justify-between gap-3"><p className="font-semibold">{lang === "ar" ? `الجلسة رقم ${item.session_number}` : `Session ${item.session_number}`} · {date(item.session_date, lang)}</p><Badge variant="outline">{labelStatus(item.attendance, lang)}</Badge></div>{item.interventions ? <p className="text-sm"><strong>{lang === "ar" ? "ما تم تنفيذه: " : "What was done: "}</strong>{item.interventions}</p> : null}{item.symptom_change ? <p className="text-sm"><strong>{lang === "ar" ? "التغير الملحوظ: " : "Progress: "}</strong>{item.symptom_change}</p> : null}{item.home_exercise ? <p className="rounded-md bg-primary/5 p-3 text-sm"><strong>{lang === "ar" ? "تمرين منزلي: " : "Home exercise: "}</strong>{item.home_exercise}</p> : null}{item.next_recommendation ? <p className="text-sm text-muted-foreground"><strong>{lang === "ar" ? "التوصية التالية: " : "Next recommendation: "}</strong>{item.next_recommendation}</p> : null}</div>) : <p className="p-6 text-center text-sm text-muted-foreground">{lang === "ar" ? "لا توجد جلسات مسجلة" : "No sessions recorded"}</p>}</div></Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5"><h2 className="flex items-center gap-2 text-lg font-bold"><FileText className="size-5 text-primary" />{lang === "ar" ? "الخطة والمتابعة" : "Treatment plan & follow-up"}</h2><div className="mt-4 space-y-4">{data.physio_cases.length ? data.physio_cases.map((item) => <div key={item.id} className="border-b pb-4 last:border-0 last:pb-0"><div className="flex items-center justify-between gap-3"><p className="font-semibold">{item.diagnosis || (lang === "ar" ? "خطة علاج" : "Treatment plan")}</p><Badge variant="outline">{labelStatus(item.status, lang)}</Badge></div>{item.treatment_goal ? <p className="mt-2 text-sm text-muted-foreground">{item.treatment_goal}</p> : null}<p className="mt-2 text-xs text-muted-foreground">{lang === "ar" ? `عدد الجلسات المتوقع: ${item.expected_sessions}` : `Expected sessions: ${item.expected_sessions}`}</p>{item.followup_enabled && item.followup_due_date ? <p className="mt-2 text-sm text-primary">{lang === "ar" ? `موعد المتابعة: ${date(item.followup_due_date, lang)}` : `Follow-up due: ${date(item.followup_due_date, lang)}`}</p> : null}</div>) : <p className="text-sm text-muted-foreground">{lang === "ar" ? "لا توجد خطة علاج مسجلة" : "No treatment plan recorded"}</p>}</div></Card>

          <Card className="p-5"><h2 className="flex items-center gap-2 text-lg font-bold"><FileText className="size-5 text-primary" />{lang === "ar" ? "الفواتير والرصيد" : "Invoices & balance"}</h2><div className="mt-4 space-y-3">{data.invoices.length ? data.invoices.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 border-b pb-3 last:border-0"><div><p className="text-sm font-semibold">{item.invoice_number || item.id.slice(0, 8)}</p><p className="text-xs text-muted-foreground">{date(item.invoice_date, lang)}</p></div><div className="text-end"><p className="text-sm font-medium">{Number(item.total ?? 0).toLocaleString()} </p><p className="text-xs text-muted-foreground">{lang === "ar" ? `متبقي: ${Number(item.balance ?? 0).toLocaleString()}` : `Balance: ${Number(item.balance ?? 0).toLocaleString()}`}</p></div></div>) : <p className="text-sm text-muted-foreground">{lang === "ar" ? "لا توجد فواتير" : "No invoices"}</p>}</div></Card>

          <Card className="border-primary/20 bg-primary/5 p-5"><h2 className="font-bold">{lang === "ar" ? "الشكاوى والتواصل" : "Complaints & contact"}</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">{complaintText || (lang === "ar" ? "للاستفسارات أو الشكاوى تواصل مع العيادة عبر إحدى القنوات التالية." : "For questions or complaints, contact the clinic through one of the channels below.")}</p><div className="mt-4 flex flex-wrap gap-2">{supportEmail ? <Button asChild variant="outline" size="sm"><a href={`mailto:${supportEmail}`}><Mail className="me-2 size-4" />{supportEmail}</a></Button> : null}{supportPhone ? <Button asChild variant="outline" size="sm"><a href={`tel:${supportPhone}`}><Phone className="me-2 size-4" />{supportPhone}</a></Button> : null}{!supportEmail && !supportPhone ? <p className="text-xs text-muted-foreground">{lang === "ar" ? "لم تضبط العيادة قنوات التواصل بعد." : "The clinic has not configured contact channels yet."}</p> : null}</div></Card>
        </div>
      </div>
      <PortalDocuments lang={lang} patientId={data.patient.id} />
      <Card className="border-primary/20 bg-background p-5">
        <h2 className="font-bold">{lang === "ar" ? "اسم المستخدم" : "Username"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{lang === "ar" ? "اختياري. يمكنك استخدامه بدل البريد الإلكتروني عند الدخول." : "Optional. You can use it instead of your email when signing in."}</p>
        <form onSubmit={saveUsername} className="mt-3 flex flex-col gap-3 sm:flex-row"><input type="text" value={username} onChange={(event) => setUsername(event.target.value.replace(/\s/g, "").toLowerCase())} minLength={3} maxLength={32} pattern="[a-z0-9][a-z0-9._-]{2,31}" placeholder="patient.name" className="h-10 flex-1 rounded-md border bg-background px-3 text-sm" autoComplete="username" /><Button type="submit" disabled={usernameSaving}>{usernameSaving ? "…" : (lang === "ar" ? "حفظ الاسم" : "Save username")}</Button></form>
      </Card>
      <Card className="border-primary/20 bg-background p-5">
        <h2 className="font-bold">{lang === "ar" ? "تأمين الحساب" : "Secure your account"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{lang === "ar" ? "حدّث كلمة مرورك في أي وقت. تحتاج 8 أحرف على الأقل، ويستخدمها البريد الإلكتروني عند الدخول." : "Change your password whenever you like. It needs at least 8 characters and is what your e-mail sign-in uses."}</p>
        <form onSubmit={savePassword} className="mt-3 flex flex-col gap-3 sm:flex-row"><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={8} placeholder={lang === "ar" ? "كلمة مرور جديدة" : "New password"} className="h-10 flex-1 rounded-md border bg-background px-3 text-sm" autoComplete="new-password" /><Button type="submit" disabled={passwordSaving || newPassword.length < 8}>{passwordSaving ? "…" : (lang === "ar" ? "حفظ كلمة المرور" : "Save password")}</Button></form>
      </Card>
      <p className="text-center text-xs text-muted-foreground">{lang === "ar" ? "هذه البوابة تعرض بياناتك الصحية فقط ولا تحتوي على أدوات تعديل أو حذف للسجلات الطبية." : "This portal shows only your own health information. It does not provide tools to edit or delete medical records."}</p>
      <p className="text-center text-xs text-muted-foreground">{user?.email}</p>
    </div>
  </main>;
}
