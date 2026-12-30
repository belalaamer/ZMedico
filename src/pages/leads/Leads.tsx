import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarPlus, CheckCircle2, ClipboardList, Clock3, Download, Filter, LayoutGrid, ListChecks, MessageCircle, Phone, Plus, Search, Target, TrendingUp, UserRound, UserX, XCircle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { deskFailure } from "@/lib/deskFailure";
import { localDateOnly } from "@/lib/localDate";
import { buildSuppressionCsv } from "@/lib/leadSuppression";
import { useAuthorization } from "@/lib/authz/useAuthorization";
import { useUserRole } from "@/hooks/useUserRole";
import { canViewReceptionFollowup } from "@/lib/receptionFollowup";
import ReceptionFollowup from "@/pages/leads/ReceptionFollowup";
import { buildWhatsAppLink } from "@/lib/whatsapp";
import {
  hasNoNextStep,
  isNewUncontacted,
  isQueueActive,
  nextFollowUpFor,
  outcomePlan,
  queueLeads,
  queueTabFor,
  type FollowUpKind,
  type QueueTab,
} from "@/lib/leadFollowup";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

 type LeadPriority = "low" | "medium" | "high" | "urgent";

type Stage = {
  id: string;
  slug: string;
  name_en: string;
  name_ar: string;
  position: number;
  color: string;
  is_closed: boolean;
};

type Lead = {
  id: string;
  branch_id: string;
  full_name: string;
  phone: string;
  alternative_phone: string | null;
  complaint: string | null;
  source: string;
  platform: string | null;
  campaign_name: string | null;
  stage_id: string | null;
  lost_reason_id: string | null;
  lost_notes: string | null;
  assigned_to: string | null;
  priority: LeadPriority;
  lead_score: number;
  last_activity_at: string | null;
  next_followup_at: string | null;
  number_of_calls: number;
  number_of_whatsapp_messages: number;
  patient_id: string | null;
  appointment_id: string | null;
  created_at: string;
  stage?: Stage | null;
};

type Staff = { id: string; full_name: string | null; full_name_en: string | null; full_name_ar: string | null };
type LostReason = { id: string; slug: string; name_en: string; name_ar: string };

type NewLead = {
  full_name: string;
  phone: string;
  complaint: string;
  source: string;
  priority: LeadPriority;
  next_followup_at: string;
};

const INITIAL_FORM: NewLead = { full_name: "", phone: "", complaint: "", source: "manual", priority: "medium", next_followup_at: "" };

function stageName(stage: Stage, lang: "ar" | "en") {
  return lang === "ar" ? stage.name_ar || stage.name_en : stage.name_en || stage.name_ar;
}

function formatWhen(value: string | null, lang: "ar" | "en") {
  if (!value) return lang === "ar" ? "لا يوجد" : "None";
  return new Date(value).toLocaleString(lang === "ar" ? "ar-EG" : "en-EG", { dateStyle: "short", timeStyle: "short" });
}

function normalizePhone(value: string) {
  const digits = value.replace(/[^0-9]/g, "");
  return digits.startsWith("0") ? `2${digits}` : digits;
}

const priorityClass: Record<LeadPriority, string> = {
  low: "bg-muted text-muted-foreground",
  medium: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
  high: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  urgent: "bg-destructive/15 text-destructive",
};

export default function Leads() {
  const { lang } = useI18n();
  const { currentBranchId } = useBranch();
  const { user } = useAuth();
  const { authz } = useAuthorization();
  const navigate = useNavigate();
  const isArabic = lang === "ar";
  const [stages, setStages] = useState<Stage[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [newOpen, setNewOpen] = useState(false);
  const [form, setForm] = useState<NewLead>(INITIAL_FORM);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<"queue" | "board" | "followup">("queue");
  const { roles } = useUserRole();
  const canFollowup = canViewReceptionFollowup(roles);
  const [queueTab, setQueueTab] = useState<QueueTab>("due");
  const [lostReasons, setLostReasons] = useState<LostReason[]>([]);
  const [outcomeLead, setOutcomeLead] = useState<Lead | null>(null);
  const [outcomeKind, setOutcomeKind] = useState<FollowUpKind | null>(null);
  const [outcomeNote, setOutcomeNote] = useState("");
  const [lostReasonId, setLostReasonId] = useState("");
  const [outcomeSaving, setOutcomeSaving] = useState(false);

  const [lostReasonFilter, setLostReasonFilter] = useState("all");
  const [suppressionOpen, setSuppressionOpen] = useState(false);
  const [suppressionForm, setSuppressionForm] = useState({ phone: "", full_name: "", source: "manual", notes: "" });
  const [suppressionSaving, setSuppressionSaving] = useState(false);

  const canCreate = authz.can("leads.create");
  const canEdit = authz.can("leads.edit");
  const canExport = authz.can("leads.export");

  const load = async () => {
    if (!currentBranchId) {
      setStages([]);
      setLeads([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const [stageRes, leadRes, staffRes, reasonRes] = await Promise.all([
      supabase.from("lead_pipeline_stages").select("id,slug,name_en,name_ar,position,color,is_closed").or(`branch_id.eq.${currentBranchId},branch_id.is.null`).eq("is_active", true).order("position").limit(30),
      supabase.from("leads").select("id,branch_id,full_name,phone,alternative_phone,complaint,source,platform,campaign_name,stage_id,lost_reason_id,lost_notes,assigned_to,priority,lead_score,last_activity_at,next_followup_at,number_of_calls,number_of_whatsapp_messages,patient_id,appointment_id,created_at").eq("branch_id", currentBranchId).is("deleted_at", null).order("created_at", { ascending: false }).limit(300),
      supabase.from("profiles").select("id,full_name,full_name_en,full_name_ar").limit(100),
      supabase.from("lead_lost_reasons").select("id,slug,name_en,name_ar").or(`branch_id.eq.${currentBranchId},branch_id.is.null`).eq("is_active", true).order("position").limit(30),
    ]);
    if (stageRes.error) toast.error(stageRes.error.message);
    if (leadRes.error) toast.error(leadRes.error.message);
    const nextStages = (stageRes.data ?? []) as Stage[];
    const nextLeads = (leadRes.data ?? []) as Lead[];
    const byStage = new Map(nextStages.map((stage) => [stage.id, stage]));
    setStages(nextStages);
    setLeads(nextLeads.map((lead) => ({ ...lead, stage: lead.stage_id ? byStage.get(lead.stage_id) ?? null : null })));
    setStaff((staffRes.data ?? []) as Staff[]);
    setLostReasons((reasonRes.data ?? []) as LostReason[]);
    setLoading(false);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [currentBranchId]);

  const filteredLeads = useMemo(() => {
    const query = search.trim().toLowerCase();
    return leads.filter((lead) => {
      const matchesSearch = !query || [lead.full_name, lead.phone, lead.complaint, lead.source, lead.campaign_name].filter(Boolean).some((value) => String(value).toLowerCase().includes(query));
      const matchesStage = stageFilter === "all" || lead.stage_id === stageFilter;
      const matchesLostReason = lostReasonFilter === "all" || lead.lost_reason_id === lostReasonFilter;
      const matchesPriority = priorityFilter === "all" || lead.priority === priorityFilter;
      return matchesSearch && matchesStage && matchesLostReason && matchesPriority;
    });
  }, [leads, search, stageFilter, lostReasonFilter, priorityFilter]);

  const activeLeads = useMemo(() => leads.filter(isQueueActive), [leads]);

  const stats = useMemo(() => {
    const today = new Date();
    const dayKey = today.toDateString();
    return {
      newFirstResponse: activeLeads.filter(isNewUncontacted).length,
      followupsToday: activeLeads.filter((lead) => !isNewUncontacted(lead) && lead.next_followup_at && new Date(lead.next_followup_at).toDateString() === dayKey).length,
      overdue: activeLeads.filter((lead) => !isNewUncontacted(lead) && lead.next_followup_at && new Date(lead.next_followup_at).getTime() < Date.now()).length,
      noNext: activeLeads.filter(hasNoNextStep).length,
      unassigned: activeLeads.filter((lead) => !lead.assigned_to).length,
      booked: leads.filter((lead) => Boolean(lead.appointment_id)).length,
    };
  }, [activeLeads, leads]);

  const queueCounts = useMemo(() => {
    const counts: Record<QueueTab, number> = { due: 0, tomorrow: 0, week: 0, new: 0, no_next: 0, all: 0 };
    for (const lead of filteredLeads) {
      if (!isQueueActive(lead)) continue;
      counts.all += 1;
      const tab = queueTabFor(lead);
      if (tab) counts[tab] += 1;
    }
    return counts;
  }, [filteredLeads]);

  const queueRows = useMemo(() => queueLeads(filteredLeads, queueTab), [filteredLeads, queueTab]);
  const queueAlert = stats.newFirstResponse > 0 || stats.overdue > 0 || stats.noNext > 0;

  const lostStage = useMemo(() => stages.find((stage) => stage.slug === "lost-lead") ?? null, [stages]);
  const notInterestedReason = useMemo(() => lostReasons.find((reason) => reason.slug === "not-interested") ?? null, [lostReasons]);
  const notInterestedLeads = useMemo(
    () => leads.filter((lead) => lead.stage_id === lostStage?.id && lead.lost_reason_id === notInterestedReason?.id),
    [leads, lostStage, notInterestedReason],
  );
  const suppressionActive = Boolean(notInterestedReason && lostReasonFilter === notInterestedReason.id);

  const grouped = useMemo(() => stages.map((stage) => ({ stage, leads: filteredLeads.filter((lead) => lead.stage_id === stage.id) })), [stages, filteredLeads]);
  const uncategorized = filteredLeads.filter((lead) => !lead.stage_id || !stages.some((stage) => stage.id === lead.stage_id));

  const updateForm = (key: keyof NewLead, value: string) => setForm((current) => ({ ...current, [key]: value } as NewLead));

  const createLead = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentBranchId || !form.full_name.trim() || !form.phone.trim()) {
      toast.error(isArabic ? "اكتب الاسم ورقم الهاتف" : "Enter the name and phone number");
      return;
    }
    const defaultStage = stages.find((stage) => stage.slug === "new-lead") ?? stages[0];
    setSaving(true);
    const { data, error } = await supabase.from("leads").insert({
      branch_id: currentBranchId,
      full_name: form.full_name.trim(),
      phone: form.phone.trim(),
      phone_normalized: normalizePhone(form.phone),
      complaint: form.complaint.trim() || null,
      source: form.source || "manual",
      stage_id: defaultStage?.id ?? null,
      priority: form.priority,
      next_followup_at: form.next_followup_at ? new Date(form.next_followup_at).toISOString() : null,
      assigned_to: user?.id ?? null,
      created_by: user?.id ?? null,
      last_activity_at: new Date().toISOString(),
    }).select("id").single();
    if (!error && data) {
      await supabase.from("lead_activities").insert({ lead_id: data.id, branch_id: currentBranchId, activity_type: "lead_created", channel: "manual", body: form.complaint.trim() || null, created_by: user?.id ?? null });
      toast.success(isArabic ? "تم إنشاء العميل المحتمل" : "Lead created");
      setForm(INITIAL_FORM);
      setNewOpen(false);
      await load();
    } else if (error) {
      toast.error(error.message);
    }
    setSaving(false);
  };

  const saveSuppression = async () => {
    if (!currentBranchId || !lostStage || !notInterestedReason || suppressionSaving) return;
    if (!canCreate && !canEdit) return;
    const rawPhone = suppressionForm.phone.trim();
    if (!rawPhone) {
      toast.error(isArabic ? "اكتب رقم الهاتف" : "Enter the phone number");
      return;
    }
    setSuppressionSaving(true);
    const nowIso = new Date().toISOString();
    const normalized = normalizePhone(rawPhone);
    const note = suppressionForm.notes.trim() || (isArabic ? "تسجيل رقم غير مهتم" : "Not interested number");
    const fail = (error: unknown) => {
      const copy = deskFailure(error, lang, isArabic ? "تعذّر حفظ الرقم" : "Could not save the number");
      toast.error(copy.title, { description: copy.description });
    };
    try {
      const { data: existingRows, error: findError } = await supabase
        .from("leads")
        .select("id,stage_id,lost_reason_id")
        .eq("branch_id", currentBranchId)
        .eq("phone_normalized", normalized)
        .is("deleted_at", null)
        .limit(1);
      if (findError) { fail(findError); return; }
      const existing = (existingRows ?? [])[0] as { id: string; stage_id: string | null; lost_reason_id: string | null } | undefined;
      if (existing?.stage_id === lostStage.id && existing.lost_reason_id === notInterestedReason.id) {
        toast.message(isArabic ? "الرقم مسجل بالفعل كغير مهتم" : "This number is already in the not-interested list");
        setSuppressionOpen(false);
        setView("board");
        setStageFilter(lostStage.id);
        setLostReasonFilter(notInterestedReason.id);
        return;
      }
      const activity = {
        activity_type: "marked_lost",
        channel: "crm",
        body: note,
        metadata: { reason_id: notInterestedReason.id, source: suppressionForm.source } as import("@/integrations/supabase/types").Json,
        created_by: user?.id ?? null,
      };
      if (existing) {
        const { data, error } = await supabase.from("leads").update({
          stage_id: lostStage.id,
          lost_reason_id: notInterestedReason.id,
          lost_notes: suppressionForm.notes.trim() || null,
          next_followup_at: null,
          last_activity_at: nowIso,
        }).eq("id", existing.id).select("id");
        if (error) { fail(error); return; }
        if (rowsWritten(data) === 0) { fail(null); return; }
        const { error: activityError } = await supabase.from("lead_activities").insert({ lead_id: existing.id, branch_id: currentBranchId, ...activity });
        if (activityError) fail(activityError);
        toast.success(isArabic ? "تم تحويل الرقم إلى غير مهتم" : "Number moved to not interested");
      } else {
        const { data, error } = await supabase.from("leads").insert({
          branch_id: currentBranchId,
          full_name: suppressionForm.full_name.trim() || (isArabic ? "غير مهتم" : "Not interested"),
          phone: rawPhone,
          phone_normalized: normalized,
          source: suppressionForm.source || "manual",
          stage_id: lostStage.id,
          lost_reason_id: notInterestedReason.id,
          lost_notes: suppressionForm.notes.trim() || null,
          priority: "low",
          lead_score: 0,
          next_followup_at: null,
          assigned_to: user?.id ?? null,
          created_by: user?.id ?? null,
          last_activity_at: nowIso,
        }).select("id").single();
        if (error) { fail(error); return; }
        const { error: activityError } = await supabase.from("lead_activities").insert({ lead_id: data.id, branch_id: currentBranchId, ...activity });
        if (activityError) fail(activityError);
        toast.success(isArabic ? "تمت إضافة الرقم كغير مهتم" : "Number added to not interested");
      }
      setSuppressionOpen(false);
      setSuppressionForm({ phone: "", full_name: "", source: "manual", notes: "" });
      setView("board");
      setStageFilter(lostStage.id);
      setLostReasonFilter(notInterestedReason.id);
      await load();
    } finally {
      setSuppressionSaving(false);
    }
  };

  const exportSuppression = async () => {
    if (!currentBranchId || !lostStage || !notInterestedReason) return;
    const { data, error } = await supabase
      .from("leads")
      .select("full_name,phone,phone_normalized,source,campaign_name,lost_notes,created_at")
      .eq("branch_id", currentBranchId)
      .eq("stage_id", lostStage.id)
      .eq("lost_reason_id", notInterestedReason.id)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(5000);
    if (error) {
      const copy = deskFailure(error, lang, isArabic ? "تعذّر تصدير الأرقام" : "Could not export the numbers");
      toast.error(copy.title, { description: copy.description });
      return;
    }
    const rows = (data ?? []) as import("@/lib/leadSuppression").SuppressionLeadRow[];
    if (!rows.length) {
      toast.message(isArabic ? "لا توجد أرقام غير مهتمة للتصدير" : "No not-interested numbers to export");
      return;
    }
    const csv = buildSuppressionCsv(rows, lang === "ar" ? notInterestedReason.name_ar : notInterestedReason.name_en);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `zmedico-not-interested-${localDateOnly(new Date())}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success(isArabic ? `تم تصدير ${rows.length} رقماً` : `Exported ${rows.length} numbers`);
  };

  const moveLead = async (lead: Lead, stageId: string) => {
    if (!canEdit || lead.stage_id === stageId) return;
    const nextStage = stages.find((stage) => stage.id === stageId);
    if (!nextStage) return;
    const patch: import("@/integrations/supabase/types").TablesUpdate<"leads"> = { stage_id: stageId, last_activity_at: new Date().toISOString() };
    if (nextStage.slug === "lost-lead") {
      toast.message(isArabic ? "اختر سبب الخسارة من صفحة العميل المحتمل" : "Choose a lost reason on the lead details page");
      navigate(`/leads/${lead.id}`);
      return;
    }
    const { data, error } = await supabase.from("leads").update(patch).eq("id", lead.id).select("id");
    if (error) {
      toast.error(error.message);
      await load();
      return;
    }
    if (rowsWritten(data) === 0) {
      toast.error(notConfirmedCopy(lang, "save"));
      await load();
      return;
    }
    // An INSERT either writes or errors — RLS cannot turn it into zero rows —
    // so the activity log only needs its error checked, not counted.
    const { error: activityError } = await supabase.from("lead_activities").insert({ lead_id: lead.id, branch_id: lead.branch_id, activity_type: "stage_changed", channel: "crm", body: `${lead.stage?.name_en ?? "Lead"} → ${nextStage.name_en}`, created_by: user?.id ?? null, metadata: { from_stage_id: lead.stage_id, to_stage_id: stageId } });
    if (activityError) toast.message(isArabic ? "تم تحديث المرحلة، لكن لم يُسجَّل النشاط." : "Stage updated, but the activity could not be logged.");
    else toast.success(isArabic ? "تم تحديث المرحلة" : "Stage updated");
    await load();
  };

  const openOutcome = (lead: Lead) => {
    setOutcomeLead(lead);
    setOutcomeKind(null);
    setOutcomeNote("");
    setLostReasonId("");
  };

  const saveOutcome = async () => {
    if (!outcomeLead || !outcomeKind || outcomeSaving || !canEdit) return;
    if (outcomeKind === "not_interested" && !lostReasonId) {
      toast.error(isArabic ? "اختر سبب الخسارة" : "Choose a lost reason");
      return;
    }
    const lead = outcomeLead;
    const plan = outcomePlan(outcomeKind, lead, new Date(), outcomeNote);
    const nextStage = plan.stageSlug ? stages.find((stage) => stage.slug === plan.stageSlug) : null;
    if (plan.stageSlug && !nextStage) {
      toast.error(isArabic ? "المرحلة غير متاحة. حدّث الصفحة." : "That stage is unavailable. Refresh the page.");
      return;
    }
    setOutcomeSaving(true);
    const nowIso = new Date().toISOString();
    // The activity is written first: the database trigger reads the previous
    // attempt counters to choose the next cadence, then the lead patch records
    // this contact. Reversing the order would skip a rung on the ladder.
    const { error: activityError } = await supabase.from("lead_activities").insert({
      lead_id: lead.id,
      branch_id: lead.branch_id,
      activity_type: plan.activityType,
      channel: plan.channel,
      body: outcomeNote.trim() || outcomeLabel(outcomeKind, lang),
      metadata: plan.metadata as import("@/integrations/supabase/types").Json,
      created_by: user?.id ?? null,
    });
    if (activityError) {
      setOutcomeSaving(false);
      const copy = deskFailure(activityError, lang, isArabic ? "تعذّر تسجيل النتيجة" : "Could not save the outcome");
      toast.error(copy.title, { description: copy.description });
      return;
    }
    const patch: import("@/integrations/supabase/types").TablesUpdate<"leads"> = { last_activity_at: nowIso };
    if (plan.contact === "call") {
      patch.number_of_calls = lead.number_of_calls + 1;
      patch.last_contact_method = "call";
      patch.last_contact_at = nowIso;
    }
    if (plan.contact === "whatsapp") {
      patch.number_of_whatsapp_messages = lead.number_of_whatsapp_messages + 1;
      patch.last_contact_method = "whatsapp";
      patch.last_contact_at = nowIso;
    }
    if (nextStage) patch.stage_id = nextStage.id;
    if (outcomeKind === "not_interested") {
      patch.lost_reason_id = lostReasonId;
      patch.lost_notes = outcomeNote.trim() || null;
    }
    const { data, error } = await supabase.from("leads").update(patch).eq("id", lead.id).select("id");
    setOutcomeSaving(false);
    if (error) {
      const copy = deskFailure(error, lang, isArabic ? "تعذّر تحديث العميل المحتمل" : "Could not update the lead");
      toast.error(copy.title, { description: copy.description });
      await load();
      return;
    }
    if (rowsWritten(data) === 0) {
      toast.error(notConfirmedCopy(lang, "save"));
      await load();
      return;
    }
    toast.success(isArabic ? "تم تسجيل النتيجة وجدولة الخطوة القادمة" : "Outcome saved and next step scheduled");
    setOutcomeLead(null);
    setOutcomeKind(null);
    setOutcomeNote("");
    setLostReasonId("");
    await load();
  };

  const staffName = (id: string | null) => {
    if (!id) return isArabic ? "غير مسند" : "Unassigned";
    const item = staff.find((person) => person.id === id);
    return item ? (isArabic ? item.full_name_ar || item.full_name || item.full_name_en : item.full_name_en || item.full_name || item.full_name_ar) : id.slice(0, 8);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 inline-flex items-center gap-2 text-sm font-semibold text-primary"><Target className="size-4" />{isArabic ? "إدارة العملاء المحتملين" : "Lead CRM"}</div>
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{isArabic ? "لوحة الاستقبال" : "Reception dashboard"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{isArabic ? "كل عميل محتمل في مكان واحد، من أول تواصل حتى حجز الموعد." : "Every lead in one place, from first contact to booked appointment."}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={view === "queue" ? "default" : "outline"} size="sm" onClick={() => setView("queue")} className="gap-2"><ListChecks className="size-4" />{isArabic ? "طابوري" : "My queue"}</Button>
          <Button variant={view === "board" ? "default" : "outline"} size="sm" onClick={() => setView("board")} className="gap-2"><LayoutGrid className="size-4" />{isArabic ? "لوحة المراحل" : "Pipeline"}</Button>
          {canFollowup ? <Button variant={view === "followup" ? "default" : "outline"} size="sm" onClick={() => setView("followup")} className="gap-2"><ClipboardList className="size-4" />{isArabic ? "متابعة الاستقبال" : "Reception follow-up"}</Button> : null}
          <Button variant="outline" onClick={() => navigate("/leads/analytics")} className="gap-2"><TrendingUp className="size-4" />{isArabic ? "التحليلات وKPI" : "Analytics & KPI"}</Button>
          {(canCreate || canEdit) ? <Button variant="outline" onClick={() => { setSuppressionForm({ phone: "", full_name: "", source: "manual", notes: "" }); setSuppressionOpen(true); }} className="gap-2"><UserX className="size-4" />{isArabic ? "رقم غير مهتم" : "Not interested"}</Button> : null}
          {canCreate ? <Button onClick={() => setNewOpen(true)} className="gap-2"><Plus className="size-4" />{isArabic ? "عميل محتمل جديد" : "New lead"}</Button> : null}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {([
          [MessageCircle, isArabic ? "أول رد مطلوب" : "First response", stats.newFirstResponse, "text-blue-600"],
          [Clock3, isArabic ? "متابعات اليوم" : "Today's follow-ups", stats.followupsToday, "text-blue-600"],
          [XCircle, isArabic ? "متأخرة" : "Overdue", stats.overdue, "text-destructive"],
          [AlertTriangle, isArabic ? "بدون خطوة قادمة" : "No next step", stats.noNext, "text-amber-600"],
          [UserRound, isArabic ? "غير مسند" : "Unassigned", stats.unassigned, "text-amber-600"],
          [CalendarPlus, isArabic ? "حجوزات" : "Booked", stats.booked, "text-emerald-600"],
        ] as const).map(([Icon, label, value, color]) => {
          const StatIcon = Icon as typeof Target;
          return <Card key={String(label)} className="border-border/70 p-4 shadow-sm"><div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{label}</span><StatIcon className={cn("size-4", String(color))} /></div><p className="mt-2 text-2xl font-bold tabular-nums">{value}</p></Card>;
        })}
      </div>

      {view !== "followup" && queueAlert && (
        <Card className={cn("p-4 shadow-sm", stats.overdue > 0 ? "border-destructive/40 bg-destructive/5" : "border-amber-500/40 bg-amber-500/10")}>
          <div className="flex flex-wrap items-center gap-3">
            <AlertTriangle className={cn("size-5 shrink-0", stats.overdue > 0 ? "text-destructive" : "text-amber-600")} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{isArabic ? "ابدأ من هنا" : "Start here"}</div>
              <div className="text-sm text-muted-foreground">
                {isArabic
                  ? `عندك ${[
                    stats.newFirstResponse ? `${stats.newFirstResponse} محتاجين أول رد` : "",
                    stats.overdue ? `${stats.overdue} متابعة متأخرة` : "",
                    stats.noNext ? `${stats.noNext} بدون خطوة قادمة` : "",
                  ].filter(Boolean).join("، ")}.`
                  : `${[
                    stats.newFirstResponse ? `${stats.newFirstResponse} waiting for a first reply` : "",
                    stats.overdue ? `${stats.overdue} overdue follow-ups` : "",
                    stats.noNext ? `${stats.noNext} without a next step` : "",
                  ].filter(Boolean).join(", ")}.`}
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={() => { setView("queue"); setQueueTab(stats.newFirstResponse > 0 ? "new" : stats.overdue > 0 ? "due" : "no_next"); }}>
              {isArabic ? "ابدأ الآن" : "Start now"}
            </Button>
          </div>
        </Card>
      )}

      {view !== "followup" ? (
      <Card className="border-border/70 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1"><Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" /><Input className="ps-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={isArabic ? "ابحث بالاسم أو الهاتف أو المصدر…" : "Search by name, phone, or source…"} /></div>
          <div className="flex items-center gap-2"><Filter className="size-4 text-muted-foreground" /><Select value={stageFilter} onValueChange={(value) => { setStageFilter(value); setLostReasonFilter("all"); }}><SelectTrigger className="w-[180px]"><SelectValue placeholder={isArabic ? "كل المراحل" : "All stages"} /></SelectTrigger><SelectContent><SelectItem value="all">{isArabic ? "كل المراحل" : "All stages"}</SelectItem>{stages.map((stage) => <SelectItem key={stage.id} value={stage.id}>{stageName(stage, lang)}</SelectItem>)}</SelectContent></Select><Select value={priorityFilter} onValueChange={setPriorityFilter}><SelectTrigger className="w-[140px]"><SelectValue placeholder={isArabic ? "كل الأولويات" : "All priorities"} /></SelectTrigger><SelectContent><SelectItem value="all">{isArabic ? "كل الأولويات" : "All priorities"}</SelectItem>{(["urgent", "high", "medium", "low"] as LeadPriority[]).map((priority) => <SelectItem key={priority} value={priority}>{priorityLabel(priority, lang)}</SelectItem>)}</SelectContent></Select></div>
        </div>
        {(notInterestedReason && lostStage) || canExport ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
            {notInterestedReason && lostStage ? (
              <Button
                type="button"
                size="sm"
                variant={suppressionActive ? "default" : "outline"}
                className="gap-2"
                onClick={() => {
                  if (suppressionActive) {
                    setStageFilter("all");
                    setLostReasonFilter("all");
                  } else {
                    setView("board");
                    setStageFilter(lostStage.id);
                    setLostReasonFilter(notInterestedReason.id);
                  }
                }}
              >
                <UserX className="size-4" />
                {isArabic ? "غير مهتمين" : "Not interested"}
                <Badge variant={suppressionActive ? "secondary" : "outline"}>{notInterestedLeads.length}</Badge>
              </Button>
            ) : null}
            {canExport ? (
              <Button type="button" size="sm" variant="outline" className="gap-2" onClick={() => void exportSuppression()}>
                <Download className="size-4" />
                {isArabic ? "تصدير أرقام الاستبعاد" : "Export exclusion numbers"}
              </Button>
            ) : null}
            {canExport ? <span className="text-[11px] text-muted-foreground">{isArabic ? "لميتا: استخدم عمود phone_e164" : "For Meta: use the phone_e164 column"}</span> : null}
          </div>
        ) : null}
      </Card>
      ) : null}

      {view === "queue" && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {([
            ["due", isArabic ? "اليوم والمتأخر" : "Due & overdue"],
            ["new", isArabic ? "أول رد" : "First response"],
            ["no_next", isArabic ? "بدون خطوة" : "No next step"],
            ["tomorrow", isArabic ? "بكرة" : "Tomorrow"],
            ["week", isArabic ? "هذا الأسبوع" : "This week"],
            ["all", isArabic ? "الكل" : "All"],
          ] as Array<[QueueTab, string]>).map(([tab, label]) => (
            <Button key={tab} size="sm" variant={queueTab === tab ? "default" : "outline"} onClick={() => setQueueTab(tab)} className="shrink-0 gap-2">
              {label}<Badge variant={queueTab === tab ? "secondary" : "outline"}>{queueCounts[tab]}</Badge>
            </Button>
          ))}
        </div>
      )}

      {view !== "followup" && loading ? <Card className="p-10 text-center text-sm text-muted-foreground">{isArabic ? "جارٍ تحميل العملاء المحتملين…" : "Loading leads…"}</Card> : null}
      {!currentBranchId ? <Card className="p-10 text-center text-sm text-muted-foreground">{isArabic ? "اختر فرعًا لعرض الـCRM" : "Choose a branch to view CRM"}</Card> : null}
      {currentBranchId && view === "followup" && canFollowup ? (
        <ReceptionFollowup
          branchId={currentBranchId}
          lang={lang}
          stages={stages}
          staff={staff}
          onOpenLead={(leadId) => navigate(`/leads/${leadId}`)}
        />
      ) : null}
      {!loading && currentBranchId && view !== "followup" ? (view === "queue" ? (
        <div className="space-y-3">
          {queueRows.length === 0 ? (
            <Card className="p-10 text-center text-sm text-muted-foreground">
              {isArabic ? "لا توجد متابعات في هذا التصنيف." : "No follow-ups in this bucket."}
            </Card>
          ) : queueRows.map((lead) => (
            <QueueCard
              key={lead.id}
              lead={lead}
              lang={lang}
              staffName={staffName}
              onOpen={() => navigate(`/leads/${lead.id}`)}
              onOutcome={() => openOutcome(lead)}
            />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-4">
          {grouped.map(({ stage, leads: stageLeads }) => <Card key={stage.id} className="min-h-[300px] border-border/70 bg-muted/20 p-3 shadow-sm"><div className="mb-3 flex items-center justify-between gap-2 border-b pb-3"><div className="flex items-center gap-2"><span className="size-2.5 rounded-full" style={{ backgroundColor: stage.color }} /><h2 className="text-sm font-bold">{stageName(stage, lang)}</h2></div><Badge variant="secondary">{stageLeads.length}</Badge></div><div className="space-y-3">{stageLeads.map((lead) => <LeadCard key={lead.id} lead={lead} lang={lang} staffName={staffName} onOpen={() => navigate(`/leads/${lead.id}`)} onMove={moveLead} stages={stages} onOutcome={() => openOutcome(lead)} />)}</div></Card>)}
          {uncategorized.length ? <Card className="min-h-[300px] border-dashed p-3"><div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-bold">{isArabic ? "غير مصنف" : "Uncategorized"}</h2><Badge variant="secondary">{uncategorized.length}</Badge></div><div className="space-y-3">{uncategorized.map((lead) => <LeadCard key={lead.id} lead={lead} lang={lang} staffName={staffName} onOpen={() => navigate(`/leads/${lead.id}`)} onMove={moveLead} stages={stages} onOutcome={() => openOutcome(lead)} />)}</div></Card> : null}
        </div>
      )) : null}

      <Dialog open={suppressionOpen} onOpenChange={(open) => { if (!suppressionSaving) setSuppressionOpen(open); }}>
        <DialogContent dir={isArabic ? "rtl" : "ltr"} className="sm:max-w-lg">
          <DialogHeader><DialogTitle>{isArabic ? "تسجيل رقم غير مهتم" : "Add a not-interested number"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-muted-foreground">
              {isArabic
                ? "الرقم هيتسجل كعميل خاسر بسبب «غير مهتم»، ويظهر في فلتر غير مهتمين، ويُستخدم في تصدير أرقام الاستبعاد لميتا."
                : "The number is stored as a lost lead with the not-interested reason. It appears in the not-interested filter and in the Meta exclusion export."}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="supp-phone">{isArabic ? "رقم الهاتف" : "Phone number"}</Label>
                <Input id="supp-phone" dir="ltr" translate="no" value={suppressionForm.phone} onChange={(event) => setSuppressionForm((current) => ({ ...current, phone: event.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="supp-name">{isArabic ? "الاسم (اختياري)" : "Name (optional)"}</Label>
                <Input id="supp-name" value={suppressionForm.full_name} onChange={(event) => setSuppressionForm((current) => ({ ...current, full_name: event.target.value }))} />
              </div>
            </div>
            <div className="space-y-2">
              <Label>{isArabic ? "المصدر" : "Source"}</Label>
              <Select value={suppressionForm.source} onValueChange={(value) => setSuppressionForm((current) => ({ ...current, source: value }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["manual", "whatsapp", "facebook", "instagram"].map((source) => <SelectItem key={source} value={source}>{sourceLabel(source, lang)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="supp-notes">{isArabic ? "ملاحظات" : "Notes"}</Label>
              <Textarea id="supp-notes" rows={2} value={suppressionForm.notes} onChange={(event) => setSuppressionForm((current) => ({ ...current, notes: event.target.value }))} placeholder={isArabic ? "مثال: قال مش مهتم بالعلاج / رقم غلط / خارج المنطقة…" : "e.g. not interested, wrong number, out of area…"} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSuppressionOpen(false)} disabled={suppressionSaving}>{isArabic ? "إلغاء" : "Cancel"}</Button>
            <Button type="button" onClick={() => void saveSuppression()} disabled={suppressionSaving || !suppressionForm.phone.trim()}>
              {suppressionSaving ? (isArabic ? "جارٍ الحفظ…" : "Saving…") : (isArabic ? "حفظ كغير مهتم" : "Save as not interested")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(outcomeLead)} onOpenChange={(next) => { if (!next && !outcomeSaving) { setOutcomeLead(null); setOutcomeKind(null); setOutcomeNote(""); setLostReasonId(""); } }}>
        <DialogContent dir={isArabic ? "rtl" : "ltr"} className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{isArabic ? "تسجيل نتيجة التواصل" : "Log the outcome"}</DialogTitle></DialogHeader>
          {outcomeLead ? (
            <div className="space-y-4">
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="font-semibold">{outcomeLead.full_name}</div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span dir="ltr" translate="no">{outcomeLead.phone}</span>
                  {outcomeLead.complaint ? <span className="line-clamp-1">{outcomeLead.complaint}</span> : null}
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {OUTCOME_KINDS.map((kind) => {
                  const next = nextFollowUpFor(kind, outcomeLead);
                  const selected = outcomeKind === kind;
                  return (
                    <button key={kind} type="button" onClick={() => setOutcomeKind(kind)}
                      className={cn("rounded-lg border p-3 text-start transition-colors hover:bg-muted/60", selected && "border-primary bg-primary/5")}>
                      <div className="text-sm font-semibold">{outcomeLabel(kind, lang)}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {next ? `${isArabic ? "المتابعة" : "Next"}: ${formatWhen(next.toISOString(), lang)}` : (isArabic ? "إغلاق وخروج من الطابور" : "Close and leave the queue")}
                      </div>
                    </button>
                  );
                })}
              </div>
              {outcomeKind === "not_interested" && (
                <div className="space-y-2">
                  <Label>{isArabic ? "سبب الخسارة" : "Lost reason"}</Label>
                  <Select value={lostReasonId} onValueChange={setLostReasonId}>
                    <SelectTrigger><SelectValue placeholder={isArabic ? "اختر السبب" : "Choose a reason"} /></SelectTrigger>
                    <SelectContent>
                      {lostReasons.map((reason) => <SelectItem key={reason.id} value={reason.id}>{lang === "ar" ? reason.name_ar || reason.name_en : reason.name_en || reason.name_ar}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="outcome-note">{isArabic ? "ملاحظة (اختياري)" : "Note (optional)"}</Label>
                <Textarea id="outcome-note" rows={2} value={outcomeNote} onChange={(event) => setOutcomeNote(event.target.value)} placeholder={isArabic ? "ملخص ما قاله العميل…" : "What did the customer say?"} />
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setOutcomeLead(null); setOutcomeKind(null); setOutcomeNote(""); setLostReasonId(""); }} disabled={outcomeSaving}>{isArabic ? "إلغاء" : "Cancel"}</Button>
            <Button onClick={() => void saveOutcome()} disabled={!outcomeKind || outcomeSaving || (outcomeKind === "not_interested" && !lostReasonId)}>
              {outcomeSaving ? (isArabic ? "جارٍ التسجيل…" : "Saving…") : (isArabic ? "تسجيل النتيجة" : "Save outcome")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent dir={isArabic ? "rtl" : "ltr"}>
          <DialogHeader><DialogTitle>{isArabic ? "إضافة عميل محتمل" : "Add lead"}</DialogTitle></DialogHeader>
          <form className="space-y-4" onSubmit={createLead}>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="lead-name">{isArabic ? "الاسم" : "Name"}</Label><Input id="lead-name" value={form.full_name} onChange={(event) => updateForm("full_name", event.target.value)} required /></div><div className="space-y-2"><Label htmlFor="lead-phone">{isArabic ? "الهاتف" : "Phone"}</Label><Input id="lead-phone" value={form.phone} onChange={(event) => updateForm("phone", event.target.value)} required /></div></div>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="lead-source">{isArabic ? "المصدر" : "Source"}</Label><Select value={form.source} onValueChange={(value) => updateForm("source", value)}><SelectTrigger id="lead-source"><SelectValue /></SelectTrigger><SelectContent>{["manual", "facebook", "instagram", "whatsapp", "phone", "referral", "public_booking"].map((source) => <SelectItem key={source} value={source}>{sourceLabel(source, lang)}</SelectItem>)}</SelectContent></Select></div><div className="space-y-2"><Label htmlFor="lead-priority">{isArabic ? "الأولوية" : "Priority"}</Label><Select value={form.priority} onValueChange={(value) => updateForm("priority", value as LeadPriority)}><SelectTrigger id="lead-priority"><SelectValue /></SelectTrigger><SelectContent>{(["urgent", "high", "medium", "low"] as LeadPriority[]).map((priority) => <SelectItem key={priority} value={priority}>{priorityLabel(priority, lang)}</SelectItem>)}</SelectContent></Select></div></div>
            <div className="space-y-2"><Label htmlFor="lead-followup">{isArabic ? "موعد المتابعة (اختياري)" : "Next follow-up (optional)"}</Label><Input id="lead-followup" type="datetime-local" value={form.next_followup_at} onChange={(event) => updateForm("next_followup_at", event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="lead-complaint">{isArabic ? "الشكوى أو الملاحظات" : "Complaint or notes"}</Label><Textarea id="lead-complaint" value={form.complaint} onChange={(event) => updateForm("complaint", event.target.value)} rows={3} /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setNewOpen(false)}>{isArabic ? "إلغاء" : "Cancel"}</Button><Button type="submit" disabled={saving}>{saving ? (isArabic ? "جارٍ الحفظ…" : "Saving…") : (isArabic ? "حفظ العميل المحتمل" : "Save lead")}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function priorityLabel(value: LeadPriority, lang: "ar" | "en") {
  if (lang === "ar") return { urgent: "عاجلة", high: "عالية", medium: "متوسطة", low: "منخفضة" }[value];
  return { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" }[value];
}

function sourceLabel(value: string, lang: "ar" | "en") {
  if (lang === "ar") return { manual: "إدخال يدوي", facebook: "Facebook", instagram: "Instagram", whatsapp: "WhatsApp", phone: "مكالمة", referral: "إحالة", public_booking: "الحجز العام" }[value] || value;
  return { manual: "Manual", facebook: "Facebook", instagram: "Instagram", whatsapp: "WhatsApp", phone: "Phone", referral: "Referral", public_booking: "Public booking" }[value] || value;
}

function LeadCard({ lead, lang, staffName, onOpen, onMove, stages, onOutcome }: { lead: Lead; lang: "ar" | "en"; staffName: (id: string | null) => string; onOpen: () => void; onMove: (lead: Lead, stageId: string) => Promise<void>; stages: Stage[]; onOutcome: () => void }) {
  const isArabic = lang === "ar";
  const overdue = lead.next_followup_at ? new Date(lead.next_followup_at).getTime() < Date.now() : false;
  const whatsapp = buildWhatsAppLink(lead.phone, firstWhatsAppMessage(lead, lang));
  return (
    <article className="group rounded-xl border bg-background p-3 shadow-sm transition-shadow hover:shadow-md">
      <button type="button" className="w-full text-start" onClick={onOpen}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold">{lead.full_name}</h3>
            <p className="mt-1 flex items-center gap-1 truncate text-xs text-muted-foreground"><Phone className="size-3" />{lead.phone}</p>
          </div>
          <Badge className={cn("shrink-0 border-0 text-[10px]", priorityClass[lead.priority])}>{priorityLabel(lead.priority, lang)}</Badge>
        </div>
        <p className="mt-3 line-clamp-2 min-h-10 text-xs leading-5 text-muted-foreground">{lead.complaint || (isArabic ? "لا توجد ملاحظات بعد" : "No notes yet")}</p>
        <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] text-muted-foreground">
          <span className="rounded bg-muted px-2 py-1">{sourceLabel(lead.source, lang)}</span>
          <span className="rounded bg-muted px-2 py-1">{isArabic ? `درجة ${lead.lead_score}` : `Score ${lead.lead_score}`}</span>
        </div>
      </button>
      <div className="mt-3 flex items-center justify-between border-t pt-2 text-[10px] text-muted-foreground">
        <span className={cn("flex items-center gap-1", overdue && "font-semibold text-destructive")}><Clock3 className="size-3" />{formatWhen(lead.next_followup_at, lang)}</span>
        <span>{staffName(lead.assigned_to)}</span>
      </div>
      <div className="mt-2 flex items-center gap-1">
        <a className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted" href={`tel:${lead.phone}`} aria-label={isArabic ? "اتصال" : "Call"}><Phone className="size-3.5" /></a>
        {whatsapp ? <a className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted" href={whatsapp} target="_blank" rel="noreferrer" aria-label="WhatsApp"><MessageCircle className="size-3.5" /></a> : null}
        {lead.stage?.is_closed ? null : <Button type="button" variant="outline" size="sm" className="ms-auto h-8 gap-1 px-2 text-[11px]" onClick={onOutcome}><CheckCircle2 className="size-3.5" />{isArabic ? "نتيجة" : "Outcome"}</Button>}
        <select value={lead.stage_id ?? ""} onChange={(event) => void onMove(lead, event.target.value)} className="h-8 max-w-[110px] rounded-md border bg-background px-2 text-[10px]" aria-label={isArabic ? "تغيير المرحلة" : "Change stage"}>{stages.map((stage) => <option key={stage.id} value={stage.id}>{stageName(stage, lang)}</option>)}</select>
      </div>
    </article>
  );
}

function QueueCard({ lead, lang, staffName, onOpen, onOutcome }: { lead: Lead; lang: "ar" | "en"; staffName: (id: string | null) => string; onOpen: () => void; onOutcome: () => void }) {
  const isArabic = lang === "ar";
  const next = lead.next_followup_at ? new Date(lead.next_followup_at) : null;
  const overdue = next ? next.getTime() < Date.now() : false;
  const firstResponse = isNewUncontacted(lead);
  const dueLabel = firstResponse
    ? `${isArabic ? "منتظر منذ" : "Waiting"} ${waitedFor(lead.created_at, lang)}`
    : next
      ? formatWhen(lead.next_followup_at, lang)
      : (isArabic ? "بدون خطوة قادمة" : "No next step");
  const whatsapp = buildWhatsAppLink(lead.phone, firstWhatsAppMessage(lead, lang));
  return (
    <Card className={cn("border-border/70 p-4 shadow-sm", overdue && "border-destructive/40")}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onOpen} className="max-w-full truncate text-start text-sm font-bold hover:underline">{lead.full_name}</button>
            <Badge className={cn("shrink-0 border-0 text-[10px]", priorityClass[lead.priority])}>{priorityLabel(lead.priority, lang)}</Badge>
            {lead.stage ? <Badge variant="outline" className="text-[10px]">{stageName(lead.stage, lang)}</Badge> : null}
            {firstResponse ? <Badge className="border-0 bg-blue-500/10 text-[10px] text-blue-700 dark:text-blue-300">{isArabic ? "أول رد" : "First response"}</Badge> : null}
            {overdue ? <Badge variant="destructive" className="text-[10px]">{isArabic ? "متأخر" : "Overdue"}</Badge> : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span dir="ltr" translate="no" className="tabular-nums">{lead.phone}</span>
            <span>{sourceLabel(lead.source, lang)}{lead.campaign_name ? ` · ${lead.campaign_name}` : ""}</span>
            <span>{staffName(lead.assigned_to)}</span>
          </div>
          {lead.complaint ? <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">{lead.complaint}</p> : null}
          <div className={cn("flex items-center gap-1 text-xs", overdue ? "font-semibold text-destructive" : "text-muted-foreground")}><Clock3 className="size-3.5" />{dueLabel}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <a className="inline-flex size-9 items-center justify-center rounded-md border hover:bg-muted" href={`tel:${lead.phone}`} aria-label={isArabic ? "اتصال" : "Call"}><Phone className="size-4" /></a>
          {whatsapp ? <a className="inline-flex size-9 items-center justify-center rounded-md border hover:bg-muted" href={whatsapp} target="_blank" rel="noreferrer" aria-label="WhatsApp"><MessageCircle className="size-4" /></a> : null}
          <Button size="sm" variant="outline" onClick={onOutcome} className="h-9 gap-2"><CheckCircle2 className="size-4" />{isArabic ? "نتيجة" : "Outcome"}</Button>
        </div>
      </div>
    </Card>
  );
}

const OUTCOME_KINDS: FollowUpKind[] = ["no_answer", "whatsapp_sent", "tentative_booking", "appointment_booked", "snooze_day", "snooze_3d", "snooze_week", "not_interested"];

function outcomeLabel(kind: FollowUpKind, lang: "ar" | "en"): string {
  if (lang === "ar") {
    return {
      no_answer: "لا يوجد رد",
      whatsapp_sent: "تم إرسال واتساب",
      tentative_booking: "حجز مبدئي",
      appointment_booked: "تم حجز موعد",
      snooze_day: "تأجيل يوم",
      snooze_3d: "تأجيل 3 أيام",
      snooze_week: "تأجيل أسبوع",
      not_interested: "مش عايز",
    }[kind];
  }
  return {
    no_answer: "No answer",
    whatsapp_sent: "WhatsApp sent",
    tentative_booking: "Tentative booking",
    appointment_booked: "Appointment booked",
    snooze_day: "Snooze 1 day",
    snooze_3d: "Snooze 3 days",
    snooze_week: "Snooze 1 week",
    not_interested: "Not interested",
  }[kind];
}

function firstWhatsAppMessage(lead: Lead, lang: "ar" | "en"): string {
  if (lang === "ar") {
    return `أهلاً ${lead.full_name}، معك فريق الاستقبال. بخصوص استفسارك${lead.complaint ? ` عن ${lead.complaint}` : ""}، تحب نحجزلك ميعاد؟`;
  }
  return `Hello ${lead.full_name}, this is the reception team. About your enquiry${lead.complaint ? ` (${lead.complaint})` : ""}, would you like us to book an appointment?`;
}

function waitedFor(value: string, lang: "ar" | "en"): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 60) return lang === "ar" ? `${minutes} دقيقة` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lang === "ar" ? `${hours} ساعة` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return lang === "ar" ? `${days} يوم` : `${days} d`;
}
