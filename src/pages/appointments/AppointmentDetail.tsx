import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/ListSkeleton";
import { Activity, ArrowLeft, ExternalLink, Stethoscope, User as UserIcon, MapPin, Clock, ScrollText, Receipt, CheckCircle2, MessageCircle, Check, X, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { deskFailure } from "@/lib/deskFailure";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { CreateInvoiceDialog } from "@/pages/invoices/CreateInvoiceDialog";
import { Can } from "@/components/Can";
import { doctorDisplayName } from "@/lib/doctorName";
import { formatDateTime } from "@/lib/format";
import type { DictKey } from "@/lib/i18n";
import { appointmentWhatsAppMessage, openWhatsApp } from "@/lib/whatsapp";
import { getOrCreateAppointmentMedicalRecord } from "@/lib/medicalRecordEncounter";

import { QUEUE_AUDIT_ACTIONS as QUEUE_ACTIONS, QUEUE_AUDIT_SAFE_KEYS as SAFE_KEYS, queueActionLabel } from "@/lib/queueAuditActions";

// The badge used to print the raw DB enum with underscores swapped for spaces,
// so an Arabic screen read "in progress". CalendarPage already maps these seven
// statuses onto dictionary keys; this is the same mapping, so the two screens
// cannot drift apart on an unknown status — anything unmapped still falls back
// to the old text rather than rendering nothing.
const STATUS_KEYS: Record<string, DictKey> = {
  scheduled: "statusScheduled",
  confirmed: "statusConfirmed",
  in_progress: "statusInProgress",
  completed: "statusCompleted",
  cancelled: "statusCancelled",
  no_show: "statusNoShow",
  departed: "statusDeparted",
};

function fmt(iso: string | null | undefined, lang: "en" | "ar") {
  if (!iso) return "—";
  try { return formatDateTime(iso, lang); } catch { return "—"; }
}
function diff(o: any, n: any) {
  const so: any = {}; const sn: any = {};
  SAFE_KEYS.forEach((k) => { if (o && k in o) so[k] = o[k]; if (n && k in n) sn[k] = n[k]; });
  const keys = new Set([...Object.keys(so), ...Object.keys(sn)]);
  const parts: string[] = [];
  keys.forEach((k) => {
    if (JSON.stringify(so[k]) === JSON.stringify(sn[k])) return;
    const f = (v: any) => v == null ? "—" : typeof v === "string" && v.length > 24 ? v.slice(0, 24) + "…" : String(v);
    parts.push(`${k}: ${f(so[k])} → ${f(sn[k])}`);
  });
  return parts.join(" · ");
}

export default function AppointmentDetailPage() {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const { user } = useAuth();
  const { authz } = useAuthorization("AppointmentDetail");
  // Strict role membership: admins do not inherit appointment deletion.
  const isSystemOwner = authz.holdsAnyRole("system_owner");
  const { appointmentId } = useParams<{ appointmentId: string }>();
  const [loading, setLoading] = useState(true);
  const [appt, setAppt] = useState<any | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<Record<string, { full_name: string | null; full_name_en?: string | null; full_name_ar?: string | null }>>({});
  const [record, setRecord] = useState<{ id: string } | null>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [bookingActionBusy, setBookingActionBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!appointmentId) return;
    let active = true;
    (async () => {
      setLoading(true);
      const [{ data: a, error: aErr }, { data: l }] = await Promise.all([
        supabase
          .from("appointments")
          .select("id,patient_id,doctor_id,branch_id,room,scheduled_at,status,procedure,service_id,priority,checked_in_at,started_at,is_walk_in,duration_minutes,booking_request_status,booking_request_expires_at,booking_rejection_reason,services(name_en,name_ar),patients(first_name_en,last_name_en,first_name_ar,last_name_ar,name_language,patient_code,phone),branches(name_en,name_ar)")
          .eq("id", appointmentId)
          .is("deleted_at", null)
          .maybeSingle(),
        supabase
          .from("audit_logs")
          .select("id,action,user_id,created_at,old_values,new_values")
          .eq("entity_type", "appointment")
          .eq("entity_id", appointmentId)
          .in("action", QUEUE_ACTIONS)
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
      if (!active) return;
      if (aErr) toast.error(aErr.message);
      setAppt(a);
      setLogs(l ?? []);
      // hydrate user names + doctor name + linked medical record
      const userIds = Array.from(new Set(((l ?? []).map((r: any) => r.user_id).filter(Boolean) as string[]).concat(a?.doctor_id ? [a.doctor_id] : [])));
      if (userIds.length) {
        const { data: pr } = await supabase.from("profiles").select("id,full_name,full_name_en,full_name_ar").in("id", userIds);
        const map: Record<string, { full_name: string | null; full_name_en?: string | null; full_name_ar?: string | null }> = {};
        (pr ?? []).forEach((p: any) => { map[p.id] = p; });
        if (active) setProfiles(map);
      }
      const { data: rec } = await supabase
        .from("medical_records")
        .select("id")
        .eq("appointment_id", appointmentId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(1);
      if (active) setRecord(rec?.[0] ?? null);
      setLoading(false);
    })();
    return () => { active = false; };
  }, [appointmentId]);

  const patientName = useMemo(() => {
    const p = appt?.patients;
    if (!p) return "—";
    return lang === "ar"
      ? `${p.first_name_ar ?? p.first_name_en} ${p.last_name_ar ?? p.last_name_en ?? ""}`.trim()
      : `${p.first_name_en} ${p.last_name_en ?? ""}`.trim();
  }, [appt, lang]);

  const branchName = useMemo(() => {
    const b = appt?.branches; if (!b) return "—";
    return lang === "ar" ? (b.name_ar ?? b.name_en) : b.name_en;
  }, [appt, lang]);

  // Cancelling from the queue flips `status` only and leaves the hold `pending`,
  // and confirm_public_booking checks the hold but not the status — so a dead
  // appointment could be confirmed back to life from this screen.
  const bookingHoldPending = appt?.booking_request_status === "pending" && appt?.status !== "cancelled";

  const confirmBookingRequest = async () => {
    if (!appt || bookingActionBusy) return;
    setBookingActionBusy(true);
    const { error } = await supabase.rpc("confirm_public_booking", { p_appointment_id: appt.id });
    setBookingActionBusy(false);
    if (error) {
      const message = String(error.message || "");
      toast.error(message.includes("booking_request_expired")
        ? (lang === "ar" ? "انتهت مهلة الطلب وتحررت السعة." : "The request expired and capacity was released.")
        : message.includes("slot_unavailable")
          ? (lang === "ar" ? "لم تعد السعة متاحة لهذا الموعد." : "Capacity is no longer available for this appointment.")
          : (lang === "ar" ? "تعذر تأكيد طلب الحجز." : "Could not confirm the booking request."));
      return;
    }
    setAppt((current: any) => current ? { ...current, status: "confirmed", booking_request_status: "confirmed", booking_request_expires_at: null } : current);
    toast.success(lang === "ar" ? "تم تأكيد طلب الحجز" : "Booking request confirmed");
  };

  const deleteAppointment = async () => {
    if (!appt || deleting) return;
    setDeleting(true);
    const { error } = await (supabase as any).rpc("soft_delete_appointment", {
      _appointment_id: appt.id,
    });
    setDeleting(false);
    if (error) {
      toast.error(deskFailure(
        error,
        lang,
        lang === "ar" ? "تعذر حذف الموعد" : "Could not delete the appointment",
      ).title);
      return;
    }
    setDeleteOpen(false);
    toast.success(lang === "ar" ? "تم حذف الموعد" : "Appointment deleted");
    nav("/queue");
  };

  const rejectBookingRequest = async () => {
    if (!appt || bookingActionBusy) return;
    const reason = rejectReason.trim();
    if (!reason) {
      toast.error(lang === "ar" ? "اكتب سبب الرفض" : "Enter a rejection reason");
      return;
    }
    setBookingActionBusy(true);
    const { error } = await supabase.rpc("reject_public_booking", { p_appointment_id: appt.id, p_reason: reason });
    setBookingActionBusy(false);
    if (error) {
      toast.error(lang === "ar" ? "تعذر رفض طلب الحجز" : "Could not reject the booking request");
      return;
    }
    setAppt((current: any) => current ? { ...current, status: "cancelled", booking_request_status: "rejected", booking_request_expires_at: null, booking_rejection_reason: reason } : current);
    setRejectOpen(false);
    setRejectReason("");
    toast.success(lang === "ar" ? "تم رفض الطلب وتحرير السعة" : "Request rejected and capacity released");
  };

  if (loading) {
    return <div className="p-4 sm:p-6 space-y-4"><Card className="p-0 overflow-hidden"><ListSkeleton rows={6} /></Card></div>;
  }
  if (!appt) {
    return (
      <div className="p-4 sm:p-6">
        <Card className="p-10 text-center text-muted-foreground">{t("noData")}</Card>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <header className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Link to="/queue" className="text-muted-foreground hover:text-foreground"><ArrowLeft className="size-5" /></Link>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold leading-tight">{t("appointmentDetailTitle")}</h1>
            <p className="text-xs sm:text-sm text-muted-foreground">{patientName} · {fmt(appt.scheduled_at, lang)}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button asChild variant="outline" size="sm" className="h-9">
            <Link to={`/patients/${appt.patient_id}`}><UserIcon className="size-4 me-1" />{t("openChart")}</Link>
          </Button>
          {appt.patients?.phone && (
            <Button
              variant="outline"
              size="sm"
              className="h-9 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
              onClick={() => {
                const ok = openWhatsApp(
                  appt.patients.phone,
                  appointmentWhatsAppMessage({ patientName, appointmentDate: fmt(appt.scheduled_at, lang), branchName, lang }),
                );
                if (!ok) toast.error(lang === "ar" ? "رقم الهاتف غير صالح" : "Invalid phone number");
              }}
            >
              <MessageCircle className="size-4 me-1" />
              {lang === "ar" ? "رسالة WhatsApp" : "WhatsApp message"}
            </Button>
          )}
          {record && (
            <Button asChild size="sm" className="h-9">
              <Link to={`/medical/consultation/${record.id}`}><Stethoscope className="size-4 me-1" />{t("openConsultation")}</Link>
            </Button>
          )}
          {appt.status === "completed" && !record && (
            <Can permission="medical_records.create">
              <Button
                size="sm"
                className="h-9 gradient-primary text-primary-foreground"
                disabled={starting}
                onClick={async () => {
                  setStarting(true);
                  try {
                    const encounter = await getOrCreateAppointmentMedicalRecord({
                      appointmentId: appt.id,
                      patientId: appt.patient_id,
                      branchId: appt.branch_id,
                      doctorId: appt.doctor_id ?? user?.id ?? null,
                      createdBy: user?.id ?? null,
                    });
                    nav(`/medical/records/${encounter.id}`);
                  } catch (e: any) {
                    toast.error(e?.message ?? (lang === "ar" ? "تعذر بدء الاستشارة" : "Could not start consultation"));
                  } finally {
                    setStarting(false);
                  }
                }}
              >
                <Stethoscope className="size-4 me-1" />
                {lang === "ar" ? "بدء الاستشارة" : "Start Consultation"}
              </Button>
            </Can>
          )}
          {appt.status === "completed" && (
            <Can permission="medical_records.create">
              <Button
                asChild
                size="sm"
                variant="outline"
                className="h-9 border-primary/30 text-primary hover:bg-primary/10"
              >
                <Link to={`/physio?patient=${appt.patient_id}&appointment=${appt.id}&new=1`}>
                  <Activity className="size-4 me-1" />
                  {lang === "ar" ? "بدء حالة علاج طبيعي" : "Start Physio Case"}
                </Link>
              </Button>
            </Can>
          )}
          {appt.status === "completed" && (
            <Can permission="invoices.create">
              <Button
                size="sm"
                variant="outline"
                className="h-9 border-primary/30 text-primary hover:bg-primary/10"
                onClick={() => setInvoiceOpen(true)}
              >
                <Receipt className="size-4 me-1" />
                {lang === "ar" ? "إنشاء فاتورة" : "Generate Invoice"}
              </Button>
            </Can>
          )}
          {isSystemOwner && (
            <Button
              size="sm"
              variant="outline"
              className="h-9 border-destructive/30 text-destructive hover:bg-destructive/10"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="size-4 me-1" />
              {lang === "ar" ? "حذف الموعد" : "Delete appointment"}
            </Button>
          )}
        </div>
      </header>

      {appt.status === "completed" && (
        <Card className="p-4 flex items-start gap-3 border-emerald-500/30 bg-emerald-500/5">
          <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
          <div className="text-sm">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
              {lang === "ar" ? "الموعد مكتمل — الخطوات التالية" : "Appointment completed — next steps"}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {lang === "ar"
                ? "تابع مباشرة إلى السجل الطبي أو ابدأ حالة علاج طبيعي أو أصدر الفاتورة."
                : "Continue to the medical record, start a physio case, or issue the invoice."}
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="p-4 space-y-3 lg:col-span-1">
          <div className="text-xs text-muted-foreground">{t("status")}</div>
          <Badge variant="outline" className="capitalize">{STATUS_KEYS[String(appt.status)] ? t(STATUS_KEYS[String(appt.status)]) : String(appt.status).replace(/_/g, " ")}</Badge>
          {bookingHoldPending && <Badge variant="secondary" className="ms-1">{lang === "ar" ? "طلب يحتاج تأكيدًا" : "Awaiting confirmation"}</Badge>}
          {appt.booking_request_status === "rejected" && <Badge variant="destructive" className="ms-1">{lang === "ar" ? "مرفوض" : "Rejected"}</Badge>}
          {bookingHoldPending ? (
            <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
              <div className="text-xs text-muted-foreground">{appt.booking_request_expires_at ? (lang === "ar" ? `تنتهي المهلة: ${fmt(appt.booking_request_expires_at, lang)}` : `Hold expires: ${fmt(appt.booking_request_expires_at, lang)}`) : (lang === "ar" ? "في انتظار المراجعة" : "Awaiting review")}</div>
              <Can permission="appointments.edit">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" disabled={bookingActionBusy} onClick={confirmBookingRequest}><Check className="size-4 me-1" />{lang === "ar" ? "تأكيد الحجز" : "Confirm booking"}</Button>
                  <Button size="sm" variant="destructive" disabled={bookingActionBusy} onClick={() => setRejectOpen(true)}><X className="size-4 me-1" />{lang === "ar" ? "رفض الطلب" : "Reject request"}</Button>
                </div>
              </Can>
            </div>
          ) : null}
          {appt.booking_request_status === "expired" && <Badge variant="secondary" className="ms-1">{lang === "ar" ? "منتهي" : "Expired"}</Badge>}
          {appt.is_walk_in && <Badge variant="secondary" className="ms-1">{t("walkIn")}</Badge>}
          {appt.booking_request_status === "rejected" && appt.booking_rejection_reason ? (
            <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs leading-5">
              <div className="font-semibold text-destructive">{lang === "ar" ? "سبب الرفض" : "Rejection reason"}</div>
              <div className="mt-1 text-muted-foreground">{appt.booking_rejection_reason}</div>
            </div>
          ) : null}
          {(appt.priority ?? 0) > 0 && <Badge variant="destructive" className="ms-1">{t("urgent")}</Badge>}
          <div className="pt-2 space-y-1.5 text-sm">
            <div className="flex items-center gap-2"><UserIcon className="size-4 text-muted-foreground" /><span>{t("doctor")}: {appt.doctor_id ? (profiles[appt.doctor_id] ? doctorDisplayName(profiles[appt.doctor_id], lang) : appt.doctor_id.slice(0, 8)) : "—"}</span></div>
            <div className="flex items-center gap-2"><MapPin className="size-4 text-muted-foreground" /><span>{branchName}{appt.room ? ` · ${t("room")}: ${appt.room}` : ""}</span></div>
            <div className="flex items-center gap-2"><Clock className="size-4 text-muted-foreground" /><span>{t("appointmentTime")}: {fmt(appt.scheduled_at, lang)}</span></div>
            <div className="flex items-center gap-2"><Clock className="size-4 text-muted-foreground" /><span>{t("checkedInAt")}: {fmt(appt.checked_in_at, lang)}</span></div>
            <div className="flex items-center gap-2"><Clock className="size-4 text-muted-foreground" /><span>{t("inSessionTime")}: {fmt(appt.started_at, lang)}</span></div>
          </div>
          {(appt.services || appt.procedure) && (
            <div className="pt-2 text-sm text-muted-foreground">
              {appt.services
                ? (lang === "ar" ? (appt.services.name_ar || appt.services.name_en) : (appt.services.name_en || appt.services.name_ar))
                : appt.procedure}
            </div>
          )}
        </Card>

        <Card className="p-4 lg:col-span-2">
          <div className="flex items-center gap-2 mb-3">
            <ScrollText className="size-4 text-muted-foreground" />
            <h2 className="font-semibold">{t("queueActionsHistory")}</h2>
            <Link to={`/queue/audit?appointment=${appt.id}`} className="ms-auto text-xs text-primary inline-flex items-center gap-1 hover:underline">
              {t("openInAudit")}<ExternalLink className="size-3" />
            </Link>
          </div>
          {logs.length === 0 ? (
            <div className="py-10 text-center text-muted-foreground text-sm">{t("noData")}</div>
          ) : (
            <ol className="relative ms-3 border-s border-border space-y-3">
              {logs.map((r) => (
                <li key={r.id} className="ps-4">
                  <div className="absolute -start-1.5 mt-1.5 size-3 rounded-full bg-primary/40 border border-primary/60" />
                  <div className="flex items-center gap-2 flex-wrap text-sm">
                    <Badge variant="outline" className="text-[10px] capitalize">{queueActionLabel(r.action, lang)}</Badge>
                    <span className="text-xs text-muted-foreground">{fmt(r.created_at, lang)}</span>
                    <span className="text-xs text-muted-foreground">· {profiles[r.user_id]?.full_name ?? (r.user_id ? r.user_id.slice(0, 8) : "—")}</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">{diff(r.old_values, r.new_values) || "—"}</div>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent className="max-w-md w-[calc(100vw-2rem)] sm:w-full">
          <DialogHeader><DialogTitle>{lang === "ar" ? "رفض طلب الحجز" : "Reject booking request"}</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="appointment-rejection-reason">{lang === "ar" ? "سبب الرفض" : "Reason for rejection"}</Label>
            <Textarea id="appointment-rejection-reason" value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} maxLength={1000} rows={5} placeholder={lang === "ar" ? "اكتب سببًا واضحًا..." : "Write a clear reason..."} />
            <p className="text-xs text-muted-foreground">{lang === "ar" ? "سيتم حفظ السبب ضمن سجل الموعد." : "The reason will be saved with the appointment."}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRejectOpen(false)}>{t("cancel")}</Button>
            <Button type="button" variant="destructive" disabled={bookingActionBusy || !rejectReason.trim()} onClick={rejectBookingRequest}>{lang === "ar" ? "تأكيد الرفض" : "Confirm rejection"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={deleteOpen} onOpenChange={(o) => { if (!deleting) setDeleteOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{lang === "ar" ? "حذف الموعد" : "Delete appointment"}</AlertDialogTitle>
            <AlertDialogDescription>
              {lang === "ar"
                ? "سيختفي الموعد من القوائم والطابور، مع الاحتفاظ بسجل التدقيق. لا يمكن التراجع عن الحذف."
                : "The appointment will disappear from lists and the queue. Its audit history remains. This cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => { event.preventDefault(); void deleteAppointment(); }}
            >
              {deleting ? (lang === "ar" ? "جارٍ الحذف..." : "Deleting...") : (lang === "ar" ? "حذف" : "Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <CreateInvoiceDialog
        open={invoiceOpen}
        onOpenChange={setInvoiceOpen}
        presetPatientId={appt.patient_id}
        onSaved={() => setInvoiceOpen(false)}
      />
    </div>
  );
}
