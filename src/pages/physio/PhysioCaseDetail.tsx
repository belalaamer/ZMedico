import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Plus, TrendingUp, TrendingDown, Minus, Trash2, AlertCircle, Calendar, CalendarDays, BellRing, CheckCircle2, Clock, CalendarCheck, Activity, ClipboardList, FileText, Receipt, Stethoscope } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Can } from "@/components/Can";
import { CreateInvoiceDialog } from "@/pages/invoices/CreateInvoiceDialog";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { ListSkeleton } from "@/components/ListSkeleton";
import { subscribeResilient } from "@/lib/realtime";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatDateTime } from "@/lib/format";
import { patientDisplayName } from "@/lib/patientName";
import { doctorDisplayName } from "@/lib/doctorName";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { deskFailure } from "@/lib/deskFailure";
import { toast } from "sonner";
import { logPhiAccess } from "@/lib/observability/phiAudit";
import { enumLabel } from "@/lib/enumLabels";
import { localDateOnly } from "@/lib/localDate";

export default function PhysioCaseDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, lang } = useI18n();
  // R2: canonical authorization entry point.
  const { authz } = useAuthorization("PhysioCaseDetail");
  const [c, setC] = useState<any>(null);
  const [status, setStatus] = useState<"loading" | "notfound" | "error" | "loaded">("loading");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [reassessments, setReassessments] = useState<any[]>([]);
  const [therapists, setTherapists] = useState<any[]>([]);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [appointmentMap, setAppointmentMap] = useState<Record<string, any>>({});
  const [sessOpen, setSessOpen] = useState(false);
  const [reOpen, setReOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [statusDraft, setStatusDraft] = useState<{ status: "completed" | "paused"; text: string } | null>(null);
  const phiLogged = useRef(false);

  const loadAll = async () => {
    if (!id) return;
    const [caseRes, sessRes, rasRes] = await Promise.all([
      supabase.from("physio_cases" as any)
        .select("*, patients(first_name_en,last_name_en,first_name_ar,last_name_ar,name_language,patient_code), branches(name_en,name_ar)")
        .eq("id", id).is("deleted_at", null).maybeSingle(),
      supabase.from("physio_sessions" as any).select("*").eq("case_id", id).is("deleted_at", null).order("session_number", { ascending: true }),
      supabase.from("physio_reassessments" as any).select("*").eq("case_id", id).is("deleted_at", null).order("assessment_date", { ascending: false }),
    ]);
    if (caseRes.error) { setErrMsg(caseRes.error.message); setStatus("error"); return; }
    if (!caseRes.data) { setStatus("notfound"); return; }
    setC(caseRes.data);
    setSessions((sessRes.data as any) ?? []);
    setReassessments((rasRes.data as any) ?? []);
    setStatus("loaded");
    // Task B: log PHI access once after data arrives, guarded against re-fires.
    const caseData = caseRes.data as any;
    if (!phiLogged.current) {
      phiLogged.current = true;
      logPhiAccess("physio_case", caseData.id, { patientId: caseData.patient_id });
    }
    const branchId = (caseRes.data as any).branch_id;
    const patientId = (caseRes.data as any).patient_id;
    // Load patient's appointments at this branch for linking + display. Cancelled
    // rows stay in this read because a session already linked to one must still
    // render its label; they are dropped from the link options below.
    if (branchId && patientId) {
      const { data: appts } = await supabase.from("appointments")
        .select("id,scheduled_at,status,doctor_id,duration_minutes")
        .eq("branch_id", branchId).eq("patient_id", patientId)
        .is("deleted_at", null).order("scheduled_at", { ascending: false }).limit(100);
      const list = (appts as any) ?? [];
      setAppointments(list);
      const map: Record<string, any> = {};
      list.forEach((a: any) => { map[a.id] = a; });
      setAppointmentMap(map);
    }
    if (branchId) {
      // Branch-scoped therapist lookup via SECURITY DEFINER RPC so non-admin
      // physio roles (nurse/receptionist) can populate the therapist dropdown.
      const { data: tps } = await supabase.rpc("list_therapists", { _branch_id: branchId });
      setTherapists((tps ?? []) as any[]);
    }
  };
  useEffect(() => { loadAll(); }, [id]);

  // Resilient realtime — refresh sessions & reassessments for this case.
  useEffect(() => {
    if (!id) return;
    const refresh = () => { void loadAll(); };
    const off1 = subscribeResilient({
      name: `physio_sessions:${id}`,
      bind: (ch) => ch.on("postgres_changes" as any,
        { event: "*", schema: "public", table: "physio_sessions", filter: `case_id=eq.${id}` },
        () => refresh()),
      onReconnect: refresh,
    });
    const off2 = subscribeResilient({
      name: `physio_reassessments:${id}`,
      bind: (ch) => ch.on("postgres_changes" as any,
        { event: "*", schema: "public", table: "physio_reassessments", filter: `case_id=eq.${id}` },
        () => refresh()),
      onReconnect: refresh,
    });
    return () => { off1(); off2(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const patientName = (p: any) => patientDisplayName(p, lang);

  const statusLabel = (s: string) => enumLabel("physio_case_status", s, lang);
  const attendanceLabel = (s: string) => enumLabel("physio_attendance", s, lang);
  const trendLabel = (s: string) => enumLabel("physio_trend", s, lang);
  const appointmentStatusLabel = (s: string) => enumLabel("appointment_status", s, lang);

  const done = sessions.filter(s => s.attendance === "done").length;
  const remaining = Math.max(0, (c?.expected_sessions ?? 0) - done);
  const lastDone = useMemo(() => {
    const d = sessions.filter(s => s.attendance === "done").map(s => s.session_date).sort();
    return d.length ? d[d.length - 1] : null;
  }, [sessions]);
  const nextPlanned = useMemo(() => {
    const today = localDateOnly(new Date());
    const upcoming = sessions
      .filter(s => s.attendance === "scheduled" && s.session_date >= today)
      .map(s => s.session_date)
      .sort();
    return upcoming[0] ?? null;
  }, [sessions]);

  // A native prompt() answers Cancel with null, so the old code read a cancelled
  // "completion summary" as an empty one and wrote the status anyway: pressing
  // Cancel completed the case. Completed/paused now open a dialog the user has
  // to confirm, and dismissing it writes nothing.
  const requestStatus = (next: string) => {
    if (next === c.status) return;
    if (next === "completed" || next === "paused") {
      setStatusDraft({ status: next, text: "" });
      return;
    }
    void updateStatus(next);
  };

  const saveStatusDraft = async () => {
    const draft = statusDraft;
    setStatusDraft(null);
    if (draft) await updateStatus(draft.status, draft.text);
  };

  const updateStatus = async (status: string, note?: string) => {
    const patch: any = { status };
    if (status === "completed") {
      patch.completion_summary = note?.trim() || c?.completion_summary || null;
      patch.completed_at = new Date().toISOString();
    } else if (status === "paused") {
      patch.pause_reason = note?.trim() || c?.pause_reason || null;
    } else if (status === "active") {
      patch.completed_at = null;
    }
    const { data, error } = await supabase.from("physio_cases" as any).update(patch).eq("id", id!).select("id");
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر تحديث حالة الحالة العلاجية." : "The case status could not be updated.");
      return toast.error(failure.title, { description: failure.description });
    }
    // physio_cases_update_clinical only admits admin and same-branch doctors,
    // while this dialog is gated on medical_records.edit — a wider set.
    if (rowsWritten(data) === 0) return toast.error(notConfirmedCopy(lang, "save"));
    toast.success(lang === "ar" ? "تم التحديث" : "Updated"); loadAll();
  };

  const saveFollowup = async (patch: any) => {
    const { data, error } = await supabase.from("physio_cases" as any).update(patch).eq("id", id!).select("id");
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر حفظ متابعة الحالة." : "The follow-up could not be saved.");
      return toast.error(failure.title, { description: failure.description });
    }
    if (rowsWritten(data) === 0) return toast.error(notConfirmedCopy(lang, "save"));
    toast.success(lang === "ar" ? "تم التحديث" : "Updated"); loadAll();
  };

  const softDeleteCase = async () => {
    if (!confirm(lang === "ar" ? "حذف هذه الحالة العلاجية (ناعم)؟" : "Soft-delete this physiotherapy case?")) return;
    const { data, error } = await supabase.from("physio_cases" as any).update({ deleted_at: new Date().toISOString() } as any).eq("id", id!).select("id");
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر حذف الحالة." : "The case could not be deleted.");
      return toast.error(failure.title, { description: failure.description });
    }
    if (rowsWritten(data) === 0) return toast.error(notConfirmedCopy(lang, "delete"));
    toast.success(lang === "ar" ? "تم الحذف" : "Deleted");
    window.history.back();
  };

  if (status === "loading") return <div className="p-6"><ListSkeleton rows={6} /></div>;
  if (status === "notfound") return (
    <div className="p-10 text-center space-y-3">
      <div className="text-muted-foreground">{lang === "ar" ? "لم يتم العثور على الحالة أو تمت إزالتها." : "Case not found or has been removed."}</div>
      <Button asChild variant="outline"><Link to="/physio"><ArrowLeft className="size-4 me-2" />{lang === "ar" ? "رجوع" : "Back"}</Link></Button>
    </div>
  );
  if (status === "error") return (
    <div className="p-10 text-center space-y-3">
      <AlertCircle className="size-6 text-destructive mx-auto" />
      <div className="text-sm text-destructive">{errMsg ?? (lang === "ar" ? "تعذر تحميل الحالة." : "Failed to load.")}</div>
      <Button variant="outline" onClick={loadAll}>{lang === "ar" ? "إعادة المحاولة" : "Retry"}</Button>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" asChild><Link to="/physio"><ArrowLeft className="size-4" /></Link></Button>
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight" dir="auto">{patientName(c.patients)}</h1>
            <p className="text-sm text-muted-foreground">{c.diagnosis || "—"} · {lang === "ar" ? "بدءًا من" : "start"} {formatDate(c.start_date, lang)}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {authz.can("medical_records.edit") ? (
            <Select value={c.status} onValueChange={requestStatus}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{lang === "ar" ? "نشطة" : "Active"}</SelectItem>
                <SelectItem value="paused">{lang === "ar" ? "متوقفة" : "Paused"}</SelectItem>
                <SelectItem value="completed">{lang === "ar" ? "مكتملة" : "Completed"}</SelectItem>
                <SelectItem value="cancelled">{lang === "ar" ? "ملغاة" : "Cancelled"}</SelectItem>
              </SelectContent>
            </Select>
          ) : (
            <Badge variant="outline">{statusLabel(c.status)}</Badge>
          )}
          <Can module="medical_records" action="delete">
            <Button variant="ghost" size="icon" onClick={softDeleteCase} title={lang === "ar" ? "حذف الحالة" : "Delete case"}>
              <Trash2 className="size-4 text-destructive" />
            </Button>
          </Can>
        </div>
      </div>

      {c.status === "completed" && c.completion_summary && (
        <Card className="p-3 border-success/30 bg-success/5 text-sm">
          <div className="font-semibold mb-1">{lang === "ar" ? "ملخص الإتمام" : "Completion summary"}</div>
          <div className="whitespace-pre-wrap">{c.completion_summary}</div>
        </Card>
      )}
      {c.status === "paused" && (
        <Card className="p-3 border-warning/30 bg-warning/5 text-sm">
          <div className="font-semibold mb-1">{lang === "ar" ? "الحالة متوقفة" : "Paused"}</div>
          <div className="whitespace-pre-wrap">{c.pause_reason || "—"}</div>
        </Card>
      )}
      {c.status === "active" && c.followup_enabled && c.followup_due_date && c.followup_due_date < localDateOnly(new Date()) && (
        <Card className="p-3 border-destructive/40 bg-destructive/5 text-sm flex items-center gap-2">
          <AlertCircle className="size-4 text-destructive" />
          <span>
            {lang === "ar"
              ? `المتابعة متأخرة (المطلوبة ${formatDate(c.followup_due_date, lang)}). يُنصح بإعادة التقييم.`
              : `Follow-up overdue (due ${formatDate(c.followup_due_date, lang)}). Consider a reassessment.`}
          </span>
        </Card>
      )}
      {(c.expected_sessions ?? 0) > 0 && sessions.filter(s => s.attendance === "done").length >= (c.expected_sessions ?? 0) && c.status === "active" && (
        <Card className="p-3 border-primary/30 bg-primary/5 text-sm">
          {lang === "ar"
            ? "وصلت إلى عدد الجلسات المتوقع. أعد التقييم أو علّم الحالة كمكتملة."
            : "Expected sessions reached. Consider a reassessment or marking the case as completed."}
        </Card>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="p-4 shadow-card border-l-4 border-l-emerald-500 bg-emerald-500/5">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{lang === "ar" ? "المكتملة" : "Completed"}</div>
              <div className="text-3xl font-bold tabular-nums mt-1">{done}</div>
            </div>
            <CheckCircle2 className="size-5 text-emerald-500/70" />
          </div>
        </Card>
        <Card className={`p-4 shadow-card border-l-4 ${remaining === 0 ? "border-l-primary bg-primary/5" : "border-l-amber-500 bg-amber-500/5"}`}>
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{lang === "ar" ? "المتبقي" : "Remaining"}</div>
              <div className="text-3xl font-bold tabular-nums mt-1">{remaining}</div>
            </div>
            <Clock className={`size-5 ${remaining === 0 ? "text-primary/70" : "text-amber-500/70"}`} />
          </div>
        </Card>
        <Card className="p-4 shadow-card border-l-4 border-l-sky-500 bg-sky-500/5">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{lang === "ar" ? "آخر جلسة" : "Last session"}</div>
              <div className="text-sm font-semibold mt-1">{lastDone ? formatDate(lastDone, lang) : "—"}</div>
            </div>
            <Activity className="size-5 text-sky-500/70" />
          </div>
        </Card>
        <Card className="p-4 shadow-card border-l-4 border-l-primary bg-primary/5">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{lang === "ar" ? "الجلسة القادمة" : "Next planned"}</div>
              <div className="text-sm font-semibold mt-1">{nextPlanned ? formatDate(nextPlanned, lang) : "—"}</div>
            </div>
            <CalendarCheck className="size-5 text-primary/70" />
          </div>
        </Card>
      </div>

      <Can module="medical_records" action="create">
        <Card className="p-4 shadow-card flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="size-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
              <Stethoscope className="size-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">{lang === "ar" ? "إجراءات سريعة" : "Quick actions"}</div>
              <div className="text-xs text-muted-foreground">{lang === "ar" ? "توثيق جلسة أو تسجيل إعادة تقييم" : "Document a session or record a reassessment"}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <SessionDialog
              open={sessOpen} setOpen={setSessOpen}
              caseId={c.id} nextNumber={(sessions[sessions.length - 1]?.session_number ?? 0) + 1}
              defaultTherapistId={c.therapist_id}
              therapists={therapists}
              lang={lang}
              appointments={appointments}
              onSaved={loadAll}
            />
            <ReassessmentDialog
              open={reOpen} setOpen={setReOpen}
              caseId={c.id} initialFromCase={c.diagnosis ?? ""}
              therapists={therapists} lang={lang} defaultTherapistId={c.therapist_id}
              onSaved={loadAll}
            />
            <Can permission="appointments.create">
              <Button variant="outline" size="sm" onClick={() => navigate(`/calendar?patient_id=${c.patient_id}&book=1`)}>
                <CalendarDays className="size-4 me-1" />{lang === "ar" ? "حجز الجلسة القادمة" : "Book next session"}
              </Button>
            </Can>
          </div>
        </Card>
      </Can>

      <Tabs defaultValue="sessions" className="space-y-4">
        <TabsList>
          <TabsTrigger value="sessions">{lang === "ar" ? "الجلسات" : "Sessions"}</TabsTrigger>
          <TabsTrigger value="reassessments">{lang === "ar" ? "إعادة التقييم" : "Reassessments"}</TabsTrigger>
          <TabsTrigger value="overview">{lang === "ar" ? "الخطة" : "Plan"}</TabsTrigger>
          <TabsTrigger value="followup">{lang === "ar" ? "المتابعة" : "Follow-up"}</TabsTrigger>
        </TabsList>

        <TabsContent value="sessions" className="space-y-3">
          <Card className="overflow-hidden">
            {sessions.length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">{lang === "ar" ? "لا توجد جلسات بعد." : "No sessions yet."}</div>
            ) : (
              <div className="p-4">
                <ol className="relative border-s-2 border-border ms-3 space-y-4">
                  {sessions.map(s => {
                    const dotClass =
                      s.attendance === "done" ? "bg-emerald-500 ring-emerald-500/20" :
                      s.attendance === "missed" ? "bg-destructive ring-destructive/20" :
                      s.attendance === "cancelled" ? "bg-muted-foreground ring-muted-foreground/20" :
                      "bg-primary ring-primary/20";
                    const badgeClass =
                      s.attendance === "done" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30" :
                      s.attendance === "missed" ? "bg-destructive/10 text-destructive border-destructive/30" :
                      s.attendance === "cancelled" ? "bg-muted text-muted-foreground border-border" :
                      "bg-primary/10 text-primary border-primary/30";
                    return (
                      <li key={s.id} className="ms-6">
                        <span className={`absolute -start-[9px] mt-1.5 size-4 rounded-full ring-4 ${dotClass}`} />
                        <Card className="p-3 space-y-1.5 shadow-card">
                          <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div className="font-semibold text-sm">{lang === "ar" ? `جلسة رقم ${s.session_number}` : `Session #${s.session_number}`} · {formatDate(s.session_date, lang)}</div>
                            <Badge variant="outline" className={`capitalize ${badgeClass}`}>{attendanceLabel(s.attendance)}</Badge>
                          </div>
                          {s.appointment_id ? (
                            appointmentMap[s.appointment_id] ? (
                              <div className="text-xs flex items-center gap-1 text-muted-foreground">
                                <Calendar className="size-3" />
                                {lang === "ar" ? "موعد مرتبط · " : "Linked appointment · "}
                                {formatDateTime(appointmentMap[s.appointment_id].scheduled_at, lang)} · {appointmentStatusLabel(appointmentMap[s.appointment_id].status)}
                              </div>
                            ) : (
                              <div className="text-xs flex items-center gap-1 text-muted-foreground">
                                <Calendar className="size-3" />
                                {lang === "ar" ? "موعد مرتبط · " : "Linked appointment · "}
                                <span className="font-mono">#{String(s.appointment_id).slice(0, 8)}</span>
                              </div>
                            )
                          ) : (
                            <div className="text-[11px] text-muted-foreground">{lang === "ar" ? "جلسة غير مرتبطة بموعد" : "Standalone (no appointment)"}</div>
                          )}
                          {(s.pain_level !== null && s.pain_level !== undefined) && (
                            <div className="text-xs"><span className="text-muted-foreground">{lang === "ar" ? "الألم: " : "Pain: "}</span><span className="font-medium tabular-nums">{s.pain_level}/10</span></div>
                          )}
                          {s.interventions && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "التدخلات: " : "Interventions: "}</span>{s.interventions}</div>}
                          {s.progress_note && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "التقدم: " : "Progress: "}</span>{s.progress_note}</div>}
                          {s.next_recommendation && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "الخطة التالية: " : "Next: "}</span>{s.next_recommendation}</div>}
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <Can permission="invoices.create">
                              <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setInvoiceOpen(true)}>
                                <Receipt className="size-3.5 me-1" />{lang === "ar" ? "فاتورة الجلسة" : "Invoice this session"}
                              </Button>
                            </Can>
                            <Can permission="appointments.create">
                              <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => navigate(`/calendar?patient_id=${c.patient_id}&book=1`)}>
                                <CalendarDays className="size-3.5 me-1" />{lang === "ar" ? "الجلسة القادمة" : "Next session"}
                              </Button>
                            </Can>
                          </div>
                        </Card>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="reassessments" className="space-y-3">
          <Card className="overflow-hidden">
            {reassessments.length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">{lang === "ar" ? "لا توجد إعادة تقييم بعد." : "No reassessments yet."}</div>
            ) : (
              <div className="divide-y divide-border">
                {reassessments.map(r => (
                  <div key={r.id} className="p-4 space-y-1">
                    <div className="flex items-center justify-between">
                      <div className="font-medium">{formatDate(r.assessment_date, lang)}</div>
                      <Badge variant="outline" className={r.trend === "improving" ? "status-completed" : r.trend === "worsening" ? "status-cancelled" : "status-pending"}>
                        {r.trend === "improving" ? <TrendingUp className="size-3 me-1 inline" /> : r.trend === "worsening" ? <TrendingDown className="size-3 me-1 inline" /> : <Minus className="size-3 me-1 inline" />}
                        {trendLabel(r.trend)}
                      </Badge>
                    </div>
                    {r.initial_condition && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "الحالة المبدئية: " : "Initial: "}</span>{r.initial_condition}</div>}
                    {r.current_condition && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "الحالة الحالية: " : "Current: "}</span>{r.current_condition}</div>}
                    {r.plan_update && <div className="text-sm"><span className="text-muted-foreground">{lang === "ar" ? "تحديث الخطة: " : "Plan update: "}</span>{r.plan_update}</div>}
                    {r.notes && <div className="text-sm text-muted-foreground">{r.notes}</div>}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="overview">
          <Card className="p-4 space-y-3">
            <Field label={lang === "ar" ? "الهدف" : "Goal"} value={c.treatment_goal} />
            <Field label={lang === "ar" ? "خطة العلاج" : "Plan"} value={c.treatment_plan} />
            <Field label={lang === "ar" ? "ملاحظات" : "Notes"} value={c.notes} />
            <Field label={lang === "ar" ? "عدد الجلسات المتوقع" : "Expected sessions"} value={String(c.expected_sessions ?? 0)} />
          </Card>
        </TabsContent>

        <TabsContent value="followup">
          <div className="space-y-4">
            <Card className="p-5 shadow-card">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-start gap-3">
                  <div className="size-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                    <BellRing className="size-5" />
                  </div>
                  <div>
                    <div className="font-semibold">{lang === "ar" ? "تذكيرات المتابعة" : "Follow-up reminders"}</div>
                    <div className="text-xs text-muted-foreground">{lang === "ar" ? "تتبّع متى تحتاج هذه الحالة إعادة تقييم أو متابعة." : "Track when this case needs a reassessment or check-in."}</div>
                  </div>
                </div>
                <Can module="medical_records" action="edit" fallback={<Badge variant="outline">{lang === "ar" ? (c.followup_enabled ? "مفعّل" : "متوقف") : (c.followup_enabled ? "On" : "Off")}</Badge>}>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">{lang === "ar" ? (c.followup_enabled ? "مفعّل" : "متوقف") : (c.followup_enabled ? "Enabled" : "Disabled")}</span>
                    <Switch checked={!!c.followup_enabled} onCheckedChange={(v) => saveFollowup({ followup_enabled: v })} />
                  </div>
                </Can>
              </div>
            </Card>

            <Can module="medical_records" action="edit">
              <Card className="p-5 shadow-card space-y-4">
                <div>
                  <div className="text-sm font-semibold mb-1">{lang === "ar" ? "الموعد" : "Schedule"}</div>
                  <div className="text-xs text-muted-foreground mb-3">{lang === "ar" ? "حدّد المدة بين المتابعات وتاريخ المتابعة القادمة." : "Configure the interval and due date for the next follow-up."}</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>{lang === "ar" ? "المدة (بالأيام)" : "Interval (days)"}</Label>
                      <Input type="number" min={1} defaultValue={c.followup_interval_days ?? 14}
                        onBlur={(e) => saveFollowup({ followup_interval_days: Number(e.target.value) || 14 })} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>{lang === "ar" ? "المتابعة القادمة" : "Next follow-up due"}</Label>
                      <Input type="date" defaultValue={c.followup_due_date ?? ""}
                        onBlur={(e) => saveFollowup({ followup_due_date: e.target.value || null })} />
                    </div>
                  </div>
                </div>
                <div className="border-t border-border pt-4">
                  <div className="text-sm font-semibold mb-1">{lang === "ar" ? "تحديد سريع" : "Quick set"}</div>
                  <div className="text-xs text-muted-foreground mb-3">{lang === "ar" ? "احسب المتابعة القادمة تلقائيًا من المدة التي حددتها." : "Auto-compute the next follow-up from your interval."}</div>
                  <div className="flex gap-2 flex-wrap">
                    <Button variant="outline" size="sm" onClick={() => {
                      const d = new Date(); d.setDate(d.getDate() + (c.followup_interval_days ?? 14));
                      saveFollowup({ followup_enabled: true, followup_due_date: localDateOnly(d) });
                    }}>{lang === "ar" ? "حسب المدة" : "Suggest from interval"}</Button>
                    {reassessments[0]?.assessment_date && (
                      <Button variant="outline" size="sm" onClick={() => {
                        // Anchored at local noon because `assessment_date` is a
                        // `date` column: `new Date("YYYY-MM-DD")` is UTC midnight,
                        // which the day walk below would read as the previous local
                        // day in any zone west of Greenwich.
                        const d = new Date(`${reassessments[0].assessment_date}T12:00:00`); d.setDate(d.getDate() + (c.followup_interval_days ?? 14));
                        saveFollowup({ followup_enabled: true, followup_due_date: localDateOnly(d) });
                      }}>{lang === "ar" ? "من آخر إعادة تقييم" : "From last reassessment"}</Button>
                    )}
                  </div>
                </div>
              </Card>
            </Can>
          </div>
        </TabsContent>
      </Tabs>

      <Dialog open={!!statusDraft} onOpenChange={(open) => { if (!open) setStatusDraft(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {statusDraft?.status === "completed"
                ? (lang === "ar" ? "إتمام الحالة العلاجية" : "Complete physiotherapy case")
                : (lang === "ar" ? "إيقاف الحالة مؤقتًا" : "Pause physiotherapy case")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="case-status-note">
              {statusDraft?.status === "completed"
                ? (lang === "ar" ? "ملخص الإتمام (اختياري)" : "Completion summary (optional)")
                : (lang === "ar" ? "سبب الإيقاف (اختياري)" : "Pause reason (optional)")}
            </Label>
            <Textarea id="case-status-note" rows={3} value={statusDraft?.text ?? ""}
              onChange={(e) => setStatusDraft((d) => (d ? { ...d, text: e.target.value } : d))} />
            <p className="text-xs text-muted-foreground">
              {lang === "ar"
                ? "يمكنك تركه فارغًا. الضغط على إلغاء يبقي الحالة دون تغيير."
                : "You can leave this empty. Cancel leaves the status unchanged."}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDraft(null)}>{lang === "ar" ? "إلغاء" : "Cancel"}</Button>
            <Button onClick={saveStatusDraft} className="gradient-primary text-primary-foreground">{lang === "ar" ? "حفظ" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {invoiceOpen && (
        <CreateInvoiceDialog
          open
          onOpenChange={(next) => { if (!next) setInvoiceOpen(false); }}
          presetPatientId={c.patient_id}
          onSaved={() => setInvoiceOpen(false)}
        />
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-sm whitespace-pre-wrap">{value || "—"}</div>
    </div>
  );
}

function SessionDialog({ open, setOpen, caseId, nextNumber, defaultTherapistId, therapists, lang, appointments, onSaved }: any) {
  const [form, setForm] = useState<any>({
    session_number: nextNumber, session_date: localDateOnly(new Date()),
    therapist_id: defaultTherapistId ?? "", attendance: "done", pain_level: "",
    pain_note: "", interventions: "", progress_note: "", symptom_change: "",
    mobility_note: "", strength_note: "", adherence: "", home_exercise: "",
    therapist_assessment: "", next_recommendation: "", next_review_plan: "",
    appointment_id: "",
  });
  useEffect(() => { setForm((f: any) => ({ ...f, session_number: nextNumber, therapist_id: defaultTherapistId ?? "" })); }, [nextNumber, defaultTherapistId]);

  const save = async () => {
    const { data: u } = await supabase.auth.getUser();
    // Resolve session_number against the latest DB state to avoid races.
    const { data: last } = await supabase.from("physio_sessions" as any)
      .select("session_number").eq("case_id", caseId).is("deleted_at", null)
      .order("session_number", { ascending: false }).limit(1).maybeSingle();
    const nextNum = ((last as any)?.session_number ?? 0) + 1;
    const desired = Number(form.session_number) || nextNum;
    const payload: any = {
      ...form, case_id: caseId,
      session_number: Math.max(desired, nextNum),
      pain_level: form.pain_level === "" ? null : Number(form.pain_level),
      therapist_id: form.therapist_id || null,
      appointment_id: form.appointment_id || null,
      created_by: u.user?.id ?? null,
    };
    const { error } = await supabase.from("physio_sessions" as any).insert(payload);
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر حفظ الجلسة." : "The session could not be saved.");
      return toast.error(failure.title, { description: failure.description });
    }
    toast.success(lang === "ar" ? "تم الحفظ" : "Saved"); setOpen(false); onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button className="gradient-primary text-primary-foreground"><Plus className="me-2 size-4" />{lang === "ar" ? "تسجيل جلسة" : "Log session"}</Button></DialogTrigger>
      <DialogContent className="max-w-3xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ClipboardList className="size-5 text-primary" />{lang === "ar" ? "تسجيل جلسة علاج طبيعي" : "Log physio session"}</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="soap" className="mt-2">
          <TabsList className="grid grid-cols-2 w-full">
            <TabsTrigger value="soap"><FileText className="me-2 size-4" />{lang === "ar" ? "ملاحظات S.O.A.P." : "S.O.A.P. Notes"}</TabsTrigger>
            <TabsTrigger value="admin"><Calendar className="me-2 size-4" />{lang === "ar" ? "بيانات التسجيل" : "Admin / Log"}</TabsTrigger>
          </TabsList>

          <TabsContent value="soap" className="space-y-4 mt-4">
            <fieldset className="rounded-lg border border-border p-4 space-y-3">
              <legend className="px-2 text-xs font-semibold uppercase tracking-wide text-primary">{lang === "ar" ? "ذاتي" : "Subjective"}</legend>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>{lang === "ar" ? "الألم (0–10)" : "Pain (0–10)"}</Label><Input type="number" min={0} max={10} value={form.pain_level} onChange={e => setForm({ ...form, pain_level: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>{lang === "ar" ? "تغيّر الأعراض" : "Symptom change"}</Label><Input value={form.symptom_change} onChange={e => setForm({ ...form, symptom_change: e.target.value })} /></div>
                <div className="space-y-1.5 md:col-span-2"><Label>{lang === "ar" ? "الالتزام" : "Adherence"}</Label><Input value={form.adherence} onChange={e => setForm({ ...form, adherence: e.target.value })} /></div>
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-border p-4 space-y-3">
              <legend className="px-2 text-xs font-semibold uppercase tracking-wide text-primary">{lang === "ar" ? "موضوعي" : "Objective"}</legend>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>{lang === "ar" ? "الحركة / المدى الحركي" : "Mobility / ROM"}</Label><Input value={form.mobility_note} onChange={e => setForm({ ...form, mobility_note: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>{lang === "ar" ? "القوة / الوظيفة" : "Strength / function"}</Label><Input value={form.strength_note} onChange={e => setForm({ ...form, strength_note: e.target.value })} /></div>
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-border p-4 space-y-3">
              <legend className="px-2 text-xs font-semibold uppercase tracking-wide text-primary">{lang === "ar" ? "التقييم" : "Assessment"}</legend>
              <div className="grid grid-cols-1 gap-3">
                <div className="space-y-1.5"><Label>{lang === "ar" ? "تقييم الأخصائي" : "Therapist assessment"}</Label><Textarea rows={2} value={form.therapist_assessment} onChange={e => setForm({ ...form, therapist_assessment: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>{lang === "ar" ? "ملاحظة التقدم" : "Progress note"}</Label><Textarea rows={2} value={form.progress_note} onChange={e => setForm({ ...form, progress_note: e.target.value })} /></div>
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-border p-4 space-y-3">
              <legend className="px-2 text-xs font-semibold uppercase tracking-wide text-primary">{lang === "ar" ? "الخطة" : "Plan"}</legend>
              <div className="grid grid-cols-1 gap-3">
                <div className="space-y-1.5"><Label>{lang === "ar" ? "التدخلات / التمارين المنفذة" : "Interventions / exercises performed"}</Label><Textarea rows={2} value={form.interventions} onChange={e => setForm({ ...form, interventions: e.target.value })} /></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label>{lang === "ar" ? "تمارين منزلية" : "Home exercise"}</Label><Input value={form.home_exercise} onChange={e => setForm({ ...form, home_exercise: e.target.value })} /></div>
                  <div className="space-y-1.5"><Label>{lang === "ar" ? "توصية الجلسة القادمة" : "Next session recommendation"}</Label><Input value={form.next_recommendation} onChange={e => setForm({ ...form, next_recommendation: e.target.value })} /></div>
                </div>
                <div className="space-y-1.5"><Label>{lang === "ar" ? "خطة المراجعة القادمة" : "Plan for next review"}</Label><Input value={form.next_review_plan} onChange={e => setForm({ ...form, next_review_plan: e.target.value })} /></div>
              </div>
            </fieldset>
          </TabsContent>

          <TabsContent value="admin" className="mt-4">
            <fieldset className="rounded-lg border border-border p-4 space-y-3">
              <legend className="px-2 text-xs font-semibold uppercase tracking-wide text-primary">{lang === "ar" ? "سجل الجلسة" : "Session log"}</legend>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>{lang === "ar" ? "رقم الجلسة" : "Session #"}</Label><Input type="number" value={form.session_number} onChange={e => setForm({ ...form, session_number: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>{lang === "ar" ? "التاريخ" : "Date"}</Label><Input type="date" value={form.session_date} onChange={e => setForm({ ...form, session_date: e.target.value })} /></div>
                <div className="space-y-1.5">
                  <Label>{lang === "ar" ? "الأخصائي" : "Therapist"}</Label>
                  <Select value={form.therapist_id || "_none"} onValueChange={v => setForm({ ...form, therapist_id: v === "_none" ? "" : v })}>
                    <SelectTrigger><SelectValue placeholder={lang === "ar" ? "الأخصائي" : "Therapist"} /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_none">—</SelectItem>
                      {therapists.map((s: any) => <SelectItem key={s.id} value={s.id}>{doctorDisplayName(s, lang) || s.id.slice(0,8)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{lang === "ar" ? "الحضور" : "Attendance"}</Label>
                  <Select value={form.attendance} onValueChange={v => setForm({ ...form, attendance: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="scheduled">{lang === "ar" ? "مجدولة" : "Scheduled"}</SelectItem>
                      <SelectItem value="done">{lang === "ar" ? "تمت" : "Done"}</SelectItem>
                      <SelectItem value="missed">{lang === "ar" ? "لم تحضر" : "Missed"}</SelectItem>
                      <SelectItem value="cancelled">{lang === "ar" ? "ملغاة" : "Cancelled"}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>{lang === "ar" ? "الربط بموعد (اختياري)" : "Link to appointment (optional)"}</Label>
                  <Select value={form.appointment_id || "_none"} onValueChange={v => {
                    const aid = v === "_none" ? "" : v;
                    const appt = (appointments ?? []).find((a: any) => a.id === aid);
                    setForm((f: any) => ({
                      ...f, appointment_id: aid,
                      session_date: appt ? localDateOnly(new Date(appt.scheduled_at)) : f.session_date,
                    }));
                  }}>
                    <SelectTrigger><SelectValue placeholder={lang === "ar" ? "جلسة غير مرتبطة بموعد" : "Standalone session"} /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_none">{lang === "ar" ? "— بدون موعد —" : "— Standalone —"}</SelectItem>
                      {(appointments ?? []).filter((a: any) => a.status !== "cancelled").slice(0, 50).map((a: any) => (
                        <SelectItem key={a.id} value={a.id}>{formatDateTime(a.scheduled_at, lang)} · {enumLabel("appointment_status", a.status, lang)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </fieldset>
          </TabsContent>
        </Tabs>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>{lang === "ar" ? "إلغاء" : "Cancel"}</Button>
          <Button onClick={save} className="gradient-primary text-primary-foreground">{lang === "ar" ? "حفظ" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReassessmentDialog({ open, setOpen, caseId, initialFromCase, therapists, lang, defaultTherapistId, onSaved }: any) {
  const [form, setForm] = useState<any>({
    assessment_date: localDateOnly(new Date()),
    therapist_id: defaultTherapistId ?? "",
    initial_condition: initialFromCase ?? "",
    current_condition: "", trend: "unchanged", plan_update: "", notes: "",
  });
  useEffect(() => {
    setForm((f: any) => ({ ...f, initial_condition: initialFromCase ?? f.initial_condition, therapist_id: defaultTherapistId ?? f.therapist_id }));
  }, [initialFromCase, defaultTherapistId]);

  const save = async () => {
    const { data: u } = await supabase.auth.getUser();
    const payload: any = { ...form, case_id: caseId, therapist_id: form.therapist_id || null, created_by: u.user?.id ?? null };
    const { error } = await supabase.from("physio_reassessments" as any).insert(payload);
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر حفظ إعادة التقييم." : "The reassessment could not be saved.");
      return toast.error(failure.title, { description: failure.description });
    }
    toast.success(lang === "ar" ? "تم الحفظ" : "Saved"); setOpen(false); onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button className="gradient-primary text-primary-foreground"><Plus className="me-2 size-4" />{lang === "ar" ? "إضافة إعادة تقييم" : "Add reassessment"}</Button></DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>{lang === "ar" ? "إعادة تقييم" : "Reassessment"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div><Label>{lang === "ar" ? "التاريخ" : "Date"}</Label><Input type="date" value={form.assessment_date} onChange={e => setForm({ ...form, assessment_date: e.target.value })} /></div>
          <div>
            <Label>{lang === "ar" ? "الأخصائي" : "Therapist"}</Label>
            <Select value={form.therapist_id || "_none"} onValueChange={v => setForm({ ...form, therapist_id: v === "_none" ? "" : v })}>
              <SelectTrigger><SelectValue placeholder={lang === "ar" ? "الأخصائي" : "Therapist"} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="_none">—</SelectItem>
                {therapists.map((s: any) => <SelectItem key={s.id} value={s.id}>{doctorDisplayName(s, lang) || s.id.slice(0,8)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-2"><Label>{lang === "ar" ? "الحالة المبدئية" : "Initial condition"}</Label><Textarea rows={2} value={form.initial_condition} onChange={e => setForm({ ...form, initial_condition: e.target.value })} /></div>
          <div className="md:col-span-2"><Label>{lang === "ar" ? "الحالة الحالية" : "Current condition"}</Label><Textarea rows={2} value={form.current_condition} onChange={e => setForm({ ...form, current_condition: e.target.value })} /></div>
          <div>
            <Label>{lang === "ar" ? "الاتجاه" : "Trend"}</Label>
            <Select value={form.trend} onValueChange={v => setForm({ ...form, trend: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="improving">{lang === "ar" ? "في تحسن" : "Improving"}</SelectItem>
                <SelectItem value="unchanged">{lang === "ar" ? "بدون تغيير" : "Unchanged"}</SelectItem>
                <SelectItem value="worsening">{lang === "ar" ? "في تدهور" : "Worsening"}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-2"><Label>{lang === "ar" ? "تحديث الخطة" : "Plan update"}</Label><Textarea rows={2} value={form.plan_update} onChange={e => setForm({ ...form, plan_update: e.target.value })} /></div>
          <div className="md:col-span-2"><Label>{lang === "ar" ? "ملاحظات" : "Notes"}</Label><Textarea rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>{lang === "ar" ? "إلغاء" : "Cancel"}</Button>
          <Button onClick={save} className="gradient-primary text-primary-foreground">{lang === "ar" ? "حفظ" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
