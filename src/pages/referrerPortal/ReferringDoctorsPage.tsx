import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, Stethoscope } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  doctorDisplayName,
  isMissingReferrerPortalError,
  validateReferringDoctorInput,
  type ReferrerDoctor,
} from "@/lib/referrerPortal";

// Staff management for external referring doctors: create/edit, suspend,
// create portal login / reset password (temporary password shown once,
// handed to the doctor by staff; no email is sent), and recent audit.

type AuditRow = {
  id: string;
  referring_doctor_id: string;
  patient_id: string | null;
  action: string;
  created_at: string;
};

const emptyForm = { name_ar: "", name_en: "", specialty_ar: "", clinic_name: "", phone: "", email: "" };

export default function ReferringDoctorsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const { user } = useAuth();
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [doctors, setDoctors] = useState<ReferrerDoctor[]>([]);
  const [referralCounts, setReferralCounts] = useState<Record<string, number>>({});
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<ReferrerDoctor | null>(null);
  const [saving, setSaving] = useState(false);
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null);

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const [doctorsRes, referralsRes, auditRes] = await Promise.all([
      (supabase as any).from("referring_doctors").select("*")
        .eq("branch_id", currentBranchId).order("created_at", { ascending: false }),
      (supabase as any).from("patient_referrals").select("referring_doctor_id,status")
        .eq("branch_id", currentBranchId).eq("status", "active"),
      (supabase as any).from("referrer_portal_audit").select("*")
        .eq("branch_id", currentBranchId).order("created_at", { ascending: false }).limit(20),
    ]);
    if (isMissingReferrerPortalError(doctorsRes.error)) {
      setNotSetUp(true);
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    setDoctors((doctorsRes.data ?? []) as ReferrerDoctor[]);
    const counts: Record<string, number> = {};
    (referralsRes.data ?? []).forEach((r: { referring_doctor_id: string }) => {
      counts[r.referring_doctor_id] = (counts[r.referring_doctor_id] ?? 0) + 1;
    });
    setReferralCounts(counts);
    setAudit((auditRes.data ?? []) as AuditRow[]);
    setLoading(false);
  }, [currentBranchId]);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    const invalid = validateReferringDoctorInput(form);
    if (invalid) {
      toast.error(invalid === "name_required"
        ? (ar ? "اسم الدكتور مطلوب" : "Doctor name is required")
        : (ar ? "البريد الإلكتروني غير صالح" : "Email is invalid"));
      return;
    }
    if (!currentBranchId || !subscription?.tenant_id) return;
    setSaving(true);
    const payload = {
      name_ar: form.name_ar.trim() || null,
      name_en: form.name_en.trim() || null,
      specialty_ar: form.specialty_ar.trim() || null,
      clinic_name: form.clinic_name.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim().toLowerCase() || null,
      updated_at: new Date().toISOString(),
    };
    const { error } = editing
      ? await (supabase as any).from("referring_doctors").update(payload).eq("id", editing.id)
      : await (supabase as any).from("referring_doctors").insert({
          ...payload,
          tenant_id: subscription.tenant_id,
          branch_id: currentBranchId,
          created_by: user?.id ?? null,
        });
    setSaving(false);
    if (error) { toast.error(ar ? "تعذر الحفظ، أعد المحاولة" : "Could not save, please retry"); return; }
    setForm(emptyForm);
    setEditing(null);
    toast.success(ar ? "اتحفظ الدكتور" : "Doctor saved");
    await load();
  };

  const toggleStatus = async (doctor: ReferrerDoctor) => {
    const next = doctor.status === "active" ? "suspended" : "active";
    const { error } = await (supabase as any).from("referring_doctors")
      .update({ status: next, updated_at: new Date().toISOString() }).eq("id", doctor.id);
    if (error) { toast.error(ar ? "تعذر تغيير الحالة" : "Could not change status"); return; }
    toast.success(next === "suspended"
      ? (ar ? "اتوقف حساب الدكتور فورًا" : "Doctor account suspended immediately")
      : (ar ? "اتفعّل حساب الدكتور" : "Doctor account reactivated"));
    await load();
  };

  const accountAction = async (doctor: ReferrerDoctor, action: "create_login" | "reset_password") => {
    const { data, error } = await supabase.functions.invoke("referrer-portal-account", {
      body: { action, referring_doctor_id: doctor.id },
    });
    if (error || !(data as any)?.success) {
      toast.error(ar ? "تعذر تنفيذ العملية، تأكد من بريد الدكتور وأعد المحاولة" : "Could not complete the action; check the doctor email and retry");
      return;
    }
    const creds = (data as any).credentials as { email: string; password: string } | undefined;
    if (creds) setCredentials(creds);
    else toast.success(ar ? "الحساب موجود أصلًا" : "Login already exists");
    await load();
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center">
        <Stethoscope className="mx-auto mb-3 size-8 text-primary" />
        <h1 className="text-xl font-bold">{ar ? "بوابة دكتور الإحالة لسه ما اتفعّلتش" : "Referrer portal is not set up yet"}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{ar ? "هتظهر هنا إدارة دكاترة الإحالة بعد تفعيل الخدمة على قاعدة البيانات." : "Referring-doctor management will appear here once the service is enabled on the database."}</p>
      </Card>
    );
  }

  const actionLabel = (a: string) => ({
    login_snapshot: ar ? "فتح البوابة" : "Opened portal",
    view_case: ar ? "شاف حالة" : "Viewed a case",
    note_created: ar ? "كتب ملحوظة" : "Wrote a note",
  }[a] ?? a);

  return (
    <div className="space-y-6" dir={ar ? "rtl" : "ltr"}>
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-black"><Stethoscope className="size-6 text-primary" />{ar ? "دكاترة الإحالة" : "Referring doctors"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {ar ? "كل دكتور له حساب بيتابع بيه حالاته المحولة بس، ويكتب ملحوظات للفريق. من غير أسعار أو فواتير."
            : "Each doctor gets a login to follow only their referred cases and write notes to the team. No prices or invoices."}
        </p>
      </div>

      {credentials && (
        <Card className="border-primary/40 bg-primary/5 p-5">
          <h2 className="flex items-center gap-2 font-bold"><KeyRound className="size-5 text-primary" />{ar ? "بيانات دخول مؤقتة — سلّمها للدكتور بنفسك" : "Temporary login — hand it to the doctor yourself"}</h2>
          <p className="mt-2 text-sm" dir="ltr">{credentials.email} / {credentials.password}</p>
          <p className="mt-1 text-xs text-muted-foreground">{ar ? "دي المرة الوحيدة اللي كلمة المرور بتظهر فيها، والدكتور هيغيرها أول دخول. ما اتبعتش أي إيميل." : "This is the only time the password is shown; the doctor changes it at first login. No email was sent."}</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={() => setCredentials(null)}>{ar ? "تمام، سلّمتها" : "Done, handed over"}</Button>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-bold">{editing ? (ar ? "تعديل دكتور" : "Edit doctor") : (ar ? "إضافة دكتور إحالة" : "Add referring doctor")}</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {([
            ["name_ar", ar ? "الاسم بالعربي" : "Name (Arabic)"],
            ["name_en", ar ? "الاسم بالإنجليزي" : "Name (English)"],
            ["specialty_ar", ar ? "التخصص" : "Specialty"],
            ["clinic_name", ar ? "عيادته / مكانه" : "Clinic / place"],
            ["phone", ar ? "الموبايل" : "Mobile"],
            ["email", ar ? "البريد (لاسم الدخول)" : "Email (login name)"],
          ] as Array<[keyof typeof emptyForm, string]>).map(([key, label]) => (
            <label key={key} className="space-y-1.5 text-sm">
              <span className="font-medium">{label}</span>
              <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
            </label>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <Button disabled={saving} onClick={save}><Plus className="me-2 size-4" />{saving ? "…" : editing ? (ar ? "حفظ التعديل" : "Save changes") : (ar ? "إضافة" : "Add")}</Button>
          {editing && <Button variant="outline" onClick={() => { setEditing(null); setForm(emptyForm); }}>{ar ? "إلغاء" : "Cancel"}</Button>}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b p-5"><h2 className="font-bold">{ar ? "الدكاترة" : "Doctors"}</h2></div>
        <div className="divide-y">
          {loading ? <p className="p-6 text-center text-sm text-muted-foreground">…</p>
            : doctors.length ? doctors.map((doctor) => (
              <div key={doctor.id} className="flex flex-wrap items-center justify-between gap-3 p-5">
                <div>
                  <p className="font-semibold">
                    {doctorDisplayName(doctor, lang)}
                    {doctor.specialty_ar && <span className="ms-2 text-sm text-muted-foreground">{doctor.specialty_ar}</span>}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {doctor.clinic_name ?? ""}{doctor.phone ? ` · ${doctor.phone}` : ""}{doctor.email ? ` · ${doctor.email}` : ""}
                    {" · "}{ar ? `${referralCounts[doctor.id] ?? 0} حالة نشطة` : `${referralCounts[doctor.id] ?? 0} active cases`}
                    {doctor.last_seen_at ? (ar ? ` · آخر دخول ${new Date(doctor.last_seen_at).toLocaleDateString("ar-EG")}` : ` · last seen ${new Date(doctor.last_seen_at).toLocaleDateString("en-EG")}`) : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={doctor.status === "active" ? "default" : "secondary"}>
                    {doctor.status === "active" ? (ar ? "نشط" : "Active") : (ar ? "موقوف" : "Suspended")}
                  </Badge>
                  <Badge variant="outline">{doctor.auth_user_id ? (ar ? "له حساب دخول" : "Has login") : (ar ? "من غير حساب" : "No login")}</Badge>
                  <Button size="sm" variant="outline" onClick={() => {
                    setEditing(doctor);
                    setForm({
                      name_ar: doctor.name_ar ?? "", name_en: doctor.name_en ?? "",
                      specialty_ar: doctor.specialty_ar ?? "", clinic_name: doctor.clinic_name ?? "",
                      phone: doctor.phone ?? "", email: doctor.email ?? "",
                    });
                  }}>{ar ? "تعديل" : "Edit"}</Button>
                  {!doctor.auth_user_id
                    ? <Button size="sm" onClick={() => accountAction(doctor, "create_login")}>{ar ? "إنشاء حساب دخول" : "Create login"}</Button>
                    : <Button size="sm" variant="outline" onClick={() => accountAction(doctor, "reset_password")}>{ar ? "إعادة كلمة السر" : "Reset password"}</Button>}
                  <Button size="sm" variant={doctor.status === "active" ? "destructive" : "default"} onClick={() => toggleStatus(doctor)}>
                    {doctor.status === "active" ? (ar ? "إيقاف" : "Suspend") : (ar ? "تفعيل" : "Reactivate")}
                  </Button>
                </div>
              </div>
            )) : <p className="p-6 text-center text-sm text-muted-foreground">{ar ? "لا دكاترة إحالة بعد" : "No referring doctors yet"}</p>}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-bold">{ar ? "آخر نشاط في البوابة" : "Recent portal activity"}</h2>
        <div className="mt-3 space-y-2">
          {audit.length ? audit.map((row) => {
            const doctor = doctors.find((d) => d.id === row.referring_doctor_id);
            return (
              <p key={row.id} className="text-sm text-muted-foreground">
                {doctor ? doctorDisplayName(doctor, lang) : "—"} · {actionLabel(row.action)} · {new Date(row.created_at).toLocaleString(ar ? "ar-EG" : "en-EG", { dateStyle: "medium", timeStyle: "short" })}
              </p>
            );
          }) : <p className="text-sm text-muted-foreground">{ar ? "لا نشاط بعد" : "No activity yet"}</p>}
        </div>
      </Card>
    </div>
  );
}
