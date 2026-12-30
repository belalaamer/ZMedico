import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarCheck,
  Clock3,
  MessageCircle,
  Phone,
  RefreshCw,
  UserRound,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatClinicTimestamp } from "@/lib/clinicTime";
import { deskFailure } from "@/lib/deskFailure";
import {
  UNATTRIBUTED,
  buildAlerts,
  cairoPeriodRange,
  filterLeadsByEmployee,
  lastContactByLead,
  summarizeEmployees,
  type FollowupActivity,
  type FollowupLead,
  type FollowupPeriod,
} from "@/lib/receptionFollowup";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Stage = { id: string; slug: string; name_en: string; name_ar: string; is_closed: boolean };
type Staff = { id: string; full_name: string | null; full_name_en: string | null; full_name_ar: string | null };

const LEAD_COLUMNS =
  "id,full_name,phone,source,campaign_name,stage_id,assigned_to,created_by,created_at,last_contact_at,last_contact_method,next_followup_at,number_of_calls,number_of_whatsapp_messages,patient_id,appointment_id,converted_at";
const LEAD_LIMIT = 1000;
const ACTIVITY_LIMIT = 5000;
const CONTACT_TYPES = ["call_attempt", "no_answer", "whatsapp_sent", "tentative_booking", "appointment_booked"];

function sourceLabel(value: string, lang: "ar" | "en") {
  if (lang === "ar") {
    return (
      {
        manual: "إدخال يدوي",
        facebook: "Facebook",
        instagram: "Instagram",
        whatsapp: "WhatsApp",
        phone: "مكالمة",
        referral: "إحالة",
        public_booking: "الحجز العام",
        tiktok: "TikTok",
      }[value] || value
    );
  }
  return (
    {
      manual: "Manual",
      facebook: "Facebook",
      instagram: "Instagram",
      whatsapp: "WhatsApp",
      phone: "Phone",
      referral: "Referral",
      public_booking: "Public booking",
      tiktok: "TikTok",
    }[value] || value
  );
}

function waitedFor(value: string, lang: "ar" | "en", now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(value).getTime()) / 60_000));
  if (minutes < 60) return lang === "ar" ? `${minutes} دقيقة` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lang === "ar" ? `${hours} ساعة` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return lang === "ar" ? `${days} يوم` : `${days} d`;
}

export default function ReceptionFollowup({
  branchId,
  lang,
  stages,
  staff,
  onOpenLead,
}: {
  branchId: string;
  lang: "ar" | "en";
  stages: Stage[];
  staff: Staff[];
  onOpenLead: (leadId: string) => void;
}) {
  const isArabic = lang === "ar";
  const [period, setPeriod] = useState<FollowupPeriod>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [leads, setLeads] = useState<FollowupLead[]>([]);
  const [activities, setActivities] = useState<FollowupActivity[]>([]);
  const [converted, setConverted] = useState<FollowupLead[]>([]);
  const [contactActivities, setContactActivities] = useState<FollowupActivity[]>([]);
  const [alertLeads, setAlertLeads] = useState<FollowupLead[]>([]);
  const [profiles, setProfiles] = useState<Staff[]>(staff);
  const [employeeFilter, setEmployeeFilter] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const range = useMemo(
    () =>
      cairoPeriodRange(period, new Date(), {
        from: customFrom || cairoPeriodRange("today").startDate,
        to: customTo || cairoPeriodRange("today").endDate,
      }),
    [period, customFrom, customTo],
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      const nowIso = new Date().toISOString();
      const [leadRes, activityRes, convertedRes, uncontactedRes, overdueRes] = await Promise.all([
        supabase
          .from("leads")
          .select(LEAD_COLUMNS)
          .eq("branch_id", branchId)
          .is("deleted_at", null)
          .gte("created_at", range.startIso)
          .lt("created_at", range.endIso)
          .order("created_at", { ascending: false })
          .limit(LEAD_LIMIT),
        supabase
          .from("lead_activities")
          .select("lead_id,activity_type,channel,created_by,occurred_at")
          .eq("branch_id", branchId)
          .gte("occurred_at", range.startIso)
          .lt("occurred_at", range.endIso)
          .order("occurred_at", { ascending: false })
          .limit(ACTIVITY_LIMIT),
        supabase
          .from("leads")
          .select(LEAD_COLUMNS)
          .eq("branch_id", branchId)
          .is("deleted_at", null)
          .gte("converted_at", range.startIso)
          .lt("converted_at", range.endIso)
          .limit(LEAD_LIMIT),
        supabase
          .from("leads")
          .select(LEAD_COLUMNS)
          .eq("branch_id", branchId)
          .is("deleted_at", null)
          .eq("number_of_calls", 0)
          .eq("number_of_whatsapp_messages", 0)
          .order("created_at", { ascending: true })
          .limit(300),
        supabase
          .from("leads")
          .select(LEAD_COLUMNS)
          .eq("branch_id", branchId)
          .is("deleted_at", null)
          .lt("next_followup_at", nowIso)
          .order("next_followup_at", { ascending: true })
          .limit(300),
      ]);
      if (cancelled) return;
      const firstError = [leadRes, activityRes, convertedRes, uncontactedRes, overdueRes].find(
        (res) => res.error,
      )?.error;
      if (firstError) {
        const copy = deskFailure(firstError, lang, isArabic ? "تعذّر تحميل متابعة الاستقبال" : "Could not load reception follow-up");
        toast.error(copy.title, { description: copy.description });
      }

      const nextLeads = (leadRes.data ?? []) as FollowupLead[];
      const nextActivities = (activityRes.data ?? []) as FollowupActivity[];
      setLeads(nextLeads);
      setActivities(nextActivities);
      setConverted((convertedRes.data ?? []) as FollowupLead[]);
      setTruncated(nextLeads.length >= LEAD_LIMIT || nextActivities.length >= ACTIVITY_LIMIT);

      const alertById = new Map<string, FollowupLead>();
      for (const lead of [
        ...((uncontactedRes.data ?? []) as FollowupLead[]),
        ...((overdueRes.data ?? []) as FollowupLead[]),
      ]) {
        alertById.set(lead.id, lead);
      }
      setAlertLeads([...alertById.values()]);

      // Latest contact per listed lead may predate the period, so it is
      // fetched by lead id rather than from the period activity window.
      const contacts: FollowupActivity[] = [];
      for (let i = 0; i < nextLeads.length; i += 200) {
        const ids = nextLeads.slice(i, i + 200).map((lead) => lead.id);
        const { data } = await supabase
          .from("lead_activities")
          .select("lead_id,activity_type,channel,created_by,occurred_at")
          .eq("branch_id", branchId)
          .in("lead_id", ids)
          .in("activity_type", CONTACT_TYPES)
          .order("occurred_at", { ascending: false })
          .limit(2000);
        contacts.push(...((data ?? []) as FollowupActivity[]));
      }
      if (cancelled) return;
      setContactActivities(contacts);

      // Resolve names for every author in view; never show a raw UUID.
      const known = new Map(staff.map((person) => [person.id, person]));
      const wanted = new Set<string>();
      for (const lead of [...nextLeads, ...alertById.values()]) {
        if (lead.created_by) wanted.add(lead.created_by);
        if (lead.assigned_to) wanted.add(lead.assigned_to);
      }
      for (const activity of [...nextActivities, ...contacts]) {
        if (activity.created_by) wanted.add(activity.created_by);
      }
      const missing = [...wanted].filter((id) => !known.has(id));
      if (missing.length) {
        const { data } = await supabase
          .from("profiles")
          .select("id,full_name,full_name_en,full_name_ar")
          .in("id", missing);
        for (const person of (data ?? []) as Staff[]) known.set(person.id, person);
      }
      if (cancelled) return;
      setProfiles([...known.values()]);
      setLoading(false);
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, range.startIso, range.endIso, reloadKey]);

  const nameOf = (id: string | null) => {
    if (!id || id === UNATTRIBUTED) return isArabic ? "تلقائي / بدون مسجل" : "Automatic / unattributed";
    const person = profiles.find((item) => item.id === id);
    if (!person) return isArabic ? "موظف سابق" : "Former staff";
    return (
      (isArabic
        ? person.full_name_ar || person.full_name || person.full_name_en
        : person.full_name_en || person.full_name || person.full_name_ar) ||
      (isArabic ? "بدون اسم" : "Unnamed")
    );
  };

  const summaries = useMemo(
    () => summarizeEmployees(leads, activities, converted),
    [leads, activities, converted],
  );
  const visibleLeads = useMemo(
    () => filterLeadsByEmployee(leads, activities, employeeFilter),
    [leads, activities, employeeFilter],
  );
  const lastContact = useMemo(() => lastContactByLead(contactActivities), [contactActivities]);
  const stagesById = useMemo(() => new Map(stages.map((stage) => [stage.id, stage])), [stages]);
  const alerts = useMemo(() => buildAlerts(alertLeads, stagesById), [alertLeads, stagesById]);
  const nowMs = Date.now();

  const periodButtons: Array<[FollowupPeriod, string]> = [
    ["today", isArabic ? "النهاردة" : "Today"],
    ["yesterday", isArabic ? "امبارح" : "Yesterday"],
    ["day_before", isArabic ? "أول امبارح" : "Day before"],
    ["last7", isArabic ? "آخر 7 أيام" : "Last 7 days"],
    ["custom", isArabic ? "فترة مخصصة" : "Custom"],
  ];

  const summaryCells = (row: (typeof summaries)[number]) =>
    [
      [isArabic ? "دخل" : "Entered", row.entered],
      [isArabic ? "مكالمات" : "Calls", row.calls],
      ["WhatsApp", row.whatsapp],
      [isArabic ? "تغيير مرحلة" : "Stage changes", row.stageChanges],
      [isArabic ? "حجز/مريض" : "Booked", row.booked],
      [isArabic ? "خسارة" : "Lost", row.lost],
    ] as const;

  return (
    <div className="space-y-4">
      <Card className="border-border/70 p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {periodButtons.map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant={period === key ? "default" : "outline"}
              className="min-h-11"
              onClick={() => {
                setPeriod(key);
                setEmployeeFilter(null);
              }}
            >
              {label}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="ms-auto min-h-11 gap-2"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            <RefreshCw className="size-4" />
            {isArabic ? "تحديث" : "Refresh"}
          </Button>
        </div>
        {period === "custom" ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="text-xs text-muted-foreground">
              {isArabic ? "من" : "From"}
              <Input
                type="date"
                value={customFrom}
                onChange={(event) => setCustomFrom(event.target.value)}
                className="mt-1 min-h-11 w-[170px]"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              {isArabic ? "إلى" : "To"}
              <Input
                type="date"
                value={customTo}
                onChange={(event) => setCustomTo(event.target.value)}
                className="mt-1 min-h-11 w-[170px]"
              />
            </label>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-muted-foreground">
          {isArabic
            ? `الفترة بتوقيت القاهرة: ${range.startDate} إلى ${range.endDate}`
            : `Cairo period: ${range.startDate} to ${range.endDate}`}
          {truncated
            ? isArabic
              ? " — تنبيه: النتائج وصلت للحد الأقصى، ضيّق الفترة لأرقام دقيقة."
              : " — Results hit the fetch limit; narrow the period for exact numbers."
            : ""}
        </p>
      </Card>

      {(alerts.uncontacted.length > 0 || alerts.overdue.length > 0) && (
        <Card className="border-destructive/40 bg-destructive/5 p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2 font-semibold">
            <AlertTriangle className="size-5 text-destructive" />
            {isArabic ? "تنبيهات متابعة" : "Follow-up alerts"}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <div className="mb-2 text-sm font-semibold">
                {isArabic
                  ? `جديد بلا أي تواصل (${alerts.uncontacted.length})`
                  : `New, never contacted (${alerts.uncontacted.length})`}
              </div>
              <ul className="space-y-1.5">
                {alerts.uncontacted.slice(0, 15).map((lead) => (
                  <li key={lead.id}>
                    <button
                      type="button"
                      onClick={() => onOpenLead(lead.id)}
                      className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1.5 text-start text-sm hover:bg-background"
                    >
                      <span className="font-semibold">{lead.full_name}</span>
                      <span className="text-xs text-muted-foreground">
                        {sourceLabel(lead.source, lang)} · {nameOf(lead.assigned_to ?? lead.created_by)}
                      </span>
                      <Badge variant="destructive" className="ms-auto text-[10px]">
                        {isArabic ? "منتظر" : "Waiting"} {waitedFor(lead.created_at, lang, nowMs)}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="mb-2 text-sm font-semibold">
                {isArabic
                  ? `متابعة متأخرة (${alerts.overdue.length})`
                  : `Overdue follow-ups (${alerts.overdue.length})`}
              </div>
              <ul className="space-y-1.5">
                {alerts.overdue.slice(0, 15).map((lead) => (
                  <li key={lead.id}>
                    <button
                      type="button"
                      onClick={() => onOpenLead(lead.id)}
                      className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1.5 text-start text-sm hover:bg-background"
                    >
                      <span className="font-semibold">{lead.full_name}</span>
                      <span className="text-xs text-muted-foreground">
                        {nameOf(lead.assigned_to ?? lead.created_by)}
                      </span>
                      <Badge variant="destructive" className="ms-auto text-[10px]">
                        {isArabic ? "متأخر" : "Late"}{" "}
                        {lead.next_followup_at ? waitedFor(lead.next_followup_at, lang, nowMs) : ""}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      {loading ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">
          {isArabic ? "جارٍ تحميل متابعة الاستقبال…" : "Loading reception follow-up…"}
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {summaries.length === 0 ? (
              <Card className="p-8 text-center text-sm text-muted-foreground sm:col-span-2 xl:col-span-3">
                {isArabic ? "لا يوجد نشاط مسجل في الفترة دي." : "No logged activity in this period."}
              </Card>
            ) : (
              summaries.map((row) => (
                <button
                  key={row.employeeId}
                  type="button"
                  onClick={() =>
                    setEmployeeFilter((current) =>
                      current === row.employeeId ? null : row.employeeId,
                    )
                  }
                  className={cn(
                    "rounded-xl border bg-card p-4 text-start shadow-sm transition-colors hover:bg-muted/40",
                    employeeFilter === row.employeeId && "border-primary bg-primary/5",
                  )}
                >
                  <div className="mb-3 flex items-center gap-2 font-bold">
                    <UserRound className="size-4 text-primary" />
                    <span className="min-w-0 truncate">{nameOf(row.employeeId)}</span>
                    {employeeFilter === row.employeeId ? (
                      <Badge variant="secondary" className="ms-auto text-[10px]">
                        {isArabic ? "مفلتر — دوس للإلغاء" : "Filtered — tap to clear"}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {summaryCells(row).map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-muted/50 px-1 py-2">
                        <div className="text-lg font-bold tabular-nums">{value}</div>
                        <div className="text-[10px] leading-4 text-muted-foreground">{label}</div>
                      </div>
                    ))}
                  </div>
                </button>
              ))
            )}
          </div>

          <Card className="border-border/70 p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className="font-bold">
                {isArabic ? "ليدز الفترة" : "Leads in period"} ({visibleLeads.length})
              </h2>
              {employeeFilter ? (
                <Badge variant="secondary">
                  {nameOf(employeeFilter)}
                  <button
                    type="button"
                    className="ms-2 underline"
                    onClick={() => setEmployeeFilter(null)}
                  >
                    {isArabic ? "إلغاء الفلتر" : "Clear"}
                  </button>
                </Badge>
              ) : null}
            </div>
            {visibleLeads.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {isArabic ? "لا توجد ليدز مدخلة في الفترة دي." : "No leads entered in this period."}
              </p>
            ) : (
              <ul className="divide-y">
                {visibleLeads.map((lead) => {
                  const contact = lastContact.get(lead.id);
                  const stage = lead.stage_id ? stagesById.get(lead.stage_id) : null;
                  return (
                    <li key={lead.id}>
                      <button
                        type="button"
                        onClick={() => onOpenLead(lead.id)}
                        className="flex w-full flex-col gap-1 px-2 py-3 text-start hover:bg-muted/40"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{lead.full_name}</span>
                          <span dir="ltr" translate="no" className="text-xs tabular-nums text-muted-foreground">
                            {lead.phone}
                          </span>
                          <Badge variant="outline" className="text-[10px]">
                            {sourceLabel(lead.source, lang)}
                            {lead.campaign_name ? ` · ${lead.campaign_name}` : ""}
                          </Badge>
                          {stage ? (
                            <Badge variant="secondary" className="text-[10px]">
                              {isArabic ? stage.name_ar || stage.name_en : stage.name_en || stage.name_ar}
                            </Badge>
                          ) : null}
                          {lead.appointment_id || lead.patient_id ? (
                            <Badge className="border-0 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-300">
                              <CalendarCheck className="me-1 size-3" />
                              {lead.patient_id
                                ? isArabic
                                  ? "بقى مريض"
                                  : "Patient"
                                : isArabic
                                  ? "محجوز"
                                  : "Booked"}
                            </Badge>
                          ) : null}
                        </span>
                        <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span>
                            {isArabic ? "دخّله" : "Entered by"} {nameOf(lead.created_by)} ·{" "}
                            {formatClinicTimestamp(lead.created_at, lang)}
                          </span>
                          {contact ? (
                            <span className="inline-flex items-center gap-1">
                              {contact.activity_type === "whatsapp_sent" ? (
                                <MessageCircle className="size-3" />
                              ) : (
                                <Phone className="size-3" />
                              )}
                              {isArabic ? "آخر تواصل" : "Last contact"} {nameOf(contact.created_by)} ·{" "}
                              {formatClinicTimestamp(contact.occurred_at, lang)}
                            </span>
                          ) : lead.last_contact_at ? (
                            <span className="inline-flex items-center gap-1">
                              <Clock3 className="size-3" />
                              {isArabic ? "آخر تواصل" : "Last contact"}{" "}
                              {formatClinicTimestamp(lead.last_contact_at, lang)}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-destructive">
                              <XCircle className="size-3" />
                              {isArabic ? "لسه ما اتكلمش" : "Not contacted yet"}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
