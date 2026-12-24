import { useCallback, useEffect, useState } from "react";
import { MessageSquarePlus, Stethoscope } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  doctorDisplayName,
  isMissingReferrerPortalError,
  validateNoteBody,
  type ReferrerDoctor,
  type ReferralNote,
} from "@/lib/referrerPortal";

// Staff side of the referrer portal inside the patient file: link the
// patient to the external doctor who referred them, see the doctor's
// notes with a new badge, and reply in the same documented thread.
// Ending the link revokes the doctor's access immediately.

type ReferralRow = {
  id: string;
  referring_doctor_id: string;
  status: "active" | "ended";
  referral_reason: string | null;
  referred_on: string;
};

export default function PatientReferralCard({ patientId, branchId }: { patientId: string; branchId: string | null }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { user } = useAuth();
  const [notSetUp, setNotSetUp] = useState(false);
  const [doctors, setDoctors] = useState<ReferrerDoctor[]>([]);
  const [referrals, setReferrals] = useState<ReferralRow[]>([]);
  const [notes, setNotes] = useState<Array<ReferralNote & { referring_doctor_id: string; read_by_staff_at: string | null }>>([]);
  const [selectedDoctor, setSelectedDoctor] = useState("");
  const [reason, setReason] = useState("");
  const [reply, setReply] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!branchId) return;
    const [doctorsRes, referralsRes, notesRes] = await Promise.all([
      (supabase as any).from("referring_doctors").select("*")
        .eq("branch_id", branchId).eq("status", "active").order("created_at"),
      (supabase as any).from("patient_referrals").select("*")
        .eq("patient_id", patientId).order("created_at", { ascending: false }),
      (supabase as any).from("referral_notes")
        .select("id,referring_doctor_id,author_kind,author_name,body,created_at,read_by_staff_at")
        .eq("patient_id", patientId).order("created_at"),
    ]);
    if (isMissingReferrerPortalError(doctorsRes.error) || isMissingReferrerPortalError(referralsRes.error)) {
      setNotSetUp(true);
      return;
    }
    setNotSetUp(false);
    setDoctors((doctorsRes.data ?? []) as ReferrerDoctor[]);
    setReferrals((referralsRes.data ?? []) as ReferralRow[]);
    setNotes(notesRes.data ?? []);
  }, [branchId, patientId]);

  useEffect(() => { void load(); }, [load]);

  const activeReferral = referrals.find((r) => r.status === "active") ?? null;
  const activeDoctor = activeReferral
    ? doctors.find((d) => d.id === activeReferral.referring_doctor_id) ?? null
    : null;
  const thread = activeReferral
    ? notes.filter((n) => n.referring_doctor_id === activeReferral.referring_doctor_id)
    : [];
  const unread = thread.filter((n) => n.author_kind === "referrer" && !n.read_by_staff_at).length;

  const link = async () => {
    if (!selectedDoctor || !branchId) return;
    const doctor = doctors.find((d) => d.id === selectedDoctor);
    if (!doctor) return;
    setSaving(true);
    const { error } = await (supabase as any).from("patient_referrals").insert({
      tenant_id: doctor.tenant_id,
      branch_id: branchId,
      patient_id: patientId,
      referring_doctor_id: doctor.id,
      referral_reason: reason.trim() || null,
      created_by: user?.id ?? null,
    });
    setSaving(false);
    if (error) { toast.error(ar ? "تعذر ربط الحالة بالدكتور" : "Could not link the case to the doctor"); return; }
    setReason("");
    setSelectedDoctor("");
    toast.success(ar ? "اتربطت الحالة بالدكتور المحول" : "Case linked to the referring doctor");
    await load();
  };

  const endLink = async () => {
    if (!activeReferral) return;
    const { error } = await (supabase as any).from("patient_referrals")
      .update({ status: "ended", updated_at: new Date().toISOString() })
      .eq("id", activeReferral.id);
    if (error) { toast.error(ar ? "تعذر إنهاء الربط" : "Could not end the link"); return; }
    toast.success(ar ? "انتهى الربط واتقفل وصول الدكتور للحالة" : "Link ended; the doctor's access to this case is closed");
    await load();
  };

  const markRead = async () => {
    await supabase.rpc("staff_referral_mark_notes_read" as any, { p_patient_id: patientId });
    await load();
  };

  const sendReply = async () => {
    if (!activeReferral) return;
    const invalid = validateNoteBody(reply);
    if (invalid) {
      toast.error(invalid === "empty" ? (ar ? "اكتب الرد أولًا" : "Write the reply first") : (ar ? "الرد أطول من 4000 حرف" : "Reply is longer than 4000 characters"));
      return;
    }
    setSaving(true);
    const { error } = await supabase.rpc("staff_referral_add_note" as any, {
      p_patient_id: patientId,
      p_body: reply.trim(),
      p_referring_doctor_id: activeReferral.referring_doctor_id,
    });
    setSaving(false);
    if (error) { toast.error(ar ? "تعذر حفظ الرد" : "Could not save the reply"); return; }
    setReply("");
    await load();
  };

  if (notSetUp) return null;

  return (
    <Card className="p-6 shadow-card mt-4" dir={ar ? "rtl" : "ltr"}>
      <div className="flex flex-wrap items-center gap-2">
        <Stethoscope className="size-5 text-primary" />
        <h3 className="font-semibold">{ar ? "الدكتور المحول" : "Referring doctor"}</h3>
        {unread > 0 && <Badge>{ar ? `${unread} ملحوظة جديدة` : `${unread} new notes`}</Badge>}
      </div>

      {!activeReferral ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {ar ? "اربط المريض بالدكتور اللي حوله، فيقدر يتابع الجلسات والتقدم من حسابه ويكتب ملحوظات للفريق."
              : "Link the patient to the doctor who referred them, so they can follow sessions and progress and write notes to the team."}
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <select value={selectedDoctor} onChange={(e) => setSelectedDoctor(e.target.value)}
              className="h-10 flex-1 rounded-md border bg-background px-3 text-sm">
              <option value="">{ar ? "اختر الدكتور المحول" : "Choose referring doctor"}</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {doctorDisplayName(d, lang)}{d.specialty_ar ? ` — ${d.specialty_ar}` : ""}
                </option>
              ))}
            </select>
            <input value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={ar ? "سبب التحويل (اختياري)" : "Referral reason (optional)"}
              className="h-10 flex-1 rounded-md border bg-background px-3 text-sm" />
            <Button disabled={saving || !selectedDoctor} onClick={link}>{ar ? "ربط" : "Link"}</Button>
          </div>
          {!doctors.length && (
            <p className="text-xs text-muted-foreground">
              {ar ? "لا دكاترة إحالة مسجلين بعد — أضفهم من صفحة «دكاترة الإحالة»." : "No referring doctors yet — add them from the Referring doctors page."}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">
              <strong>{activeDoctor ? doctorDisplayName(activeDoctor, lang) : "—"}</strong>
              {activeReferral.referral_reason ? <span className="text-muted-foreground"> · {activeReferral.referral_reason}</span> : null}
            </p>
            <Button size="sm" variant="outline" onClick={endLink}>{ar ? "إنهاء الربط" : "End link"}</Button>
          </div>

          <div className="space-y-3">
            {thread.length ? thread.map((n) => (
              <div key={n.id} className={`rounded-lg border p-3 ${n.author_kind === "referrer" ? "bg-primary/5" : ""}`}>
                <p className="text-xs text-muted-foreground">
                  {n.author_kind === "referrer"
                    ? (activeDoctor ? doctorDisplayName(activeDoctor, lang) : (ar ? "الدكتور المحول" : "Referring doctor"))
                    : (n.author_name || (ar ? "فريق العيادة" : "Clinic team"))}
                  {" · "}{new Date(n.created_at).toLocaleString(ar ? "ar-EG" : "en-EG", { dateStyle: "medium", timeStyle: "short" })}
                  {n.author_kind === "referrer" && !n.read_by_staff_at && <Badge className="ms-2">{ar ? "جديد" : "New"}</Badge>}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm">{n.body}</p>
              </div>
            )) : <p className="text-sm text-muted-foreground">{ar ? "لا ملحوظات بعد" : "No notes yet"}</p>}
          </div>

          {unread > 0 && (
            <Button size="sm" variant="outline" onClick={markRead}>{ar ? "تعليم كمقروء" : "Mark as read"}</Button>
          )}
          <div>
            <textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2} maxLength={4000}
              placeholder={ar ? "اكتب ردًا للدكتور المحول…" : "Write a reply to the referring doctor…"}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
            <Button className="mt-2" disabled={saving || !reply.trim()} onClick={sendReply}>
              <MessageSquarePlus className="me-2 size-4" />{ar ? "إرسال الرد" : "Send reply"}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
