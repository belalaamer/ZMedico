import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useDataSync } from "@/lib/dataSync";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Fab } from "@/components/ui/fab";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Plus, Send, CalendarDays, LayoutGrid, Clock, Filter, X, CalendarRange, Check, ArrowRight, Wallet as WalletIcon, AlertCircle, History, Loader2, MoreHorizontal, Phone, Search } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Can } from "@/components/Can";
import { doctorDisplayName } from "@/lib/doctorName";
import { containsArabicScript, patientDisplayName } from "@/lib/patientName";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Combobox } from "@/components/ui/combobox";
import { usePatientSearch } from "@/hooks/usePatientSearch";
import { cn } from "@/lib/utils";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney, formatDate } from "@/lib/format";
import { toast } from "sonner";
import { RowActions } from "@/components/RowActions";
import { useIsMobile } from "@/hooks/use-mobile";
import { buildStatusPatch } from "@/lib/appointmentStatus";
import { matchesStatusFilter, nextStatusFilter } from "@/lib/appointmentStatusFilter";
import { reminderSendOutcome } from "@/lib/reminderSendOutcome";
import {
  deepLinkBanner, deepLinkPatientId, patientDeepLinkId, withoutPatientParam,
  type DeepLinkedPatient, type PatientNameRow,
} from "@/lib/calendarPatientDeepLink";
import { PATIENT_PICKER_LIMIT, patientPickerCopy, pickedPatientLabel } from "@/lib/patientSearch";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { deskFailure } from "@/lib/deskFailure";
import { localDateTimeInput } from "@/lib/localDate";
import {
  conflictReasonLabel,
  isMissingGroupedBookingError,
  type ConflictReason,
} from "@/lib/groupedBooking";
import {
  GroupedSeriesPanel,
  GroupedWeeklyBookingSection,
} from "./GroupedWeeklyBooking";
import {
  AppointmentSessionPackagePanel,
  AppointmentSessionPackagePicker,
} from "./AppointmentSessionPackage";

function statusLabel(s: Appt["status"], t: (k: any) => string) {
  const map: Record<Appt["status"], string> = {
    scheduled: "statusScheduled",
    confirmed: "statusConfirmed",
    in_progress: "statusInProgress",
    completed: "statusCompleted",
    cancelled: "statusCancelled",
    no_show: "statusNoShow",
    departed: "statusDeparted",
  };
  return t(map[s]);
}

type Appt = {
  id: string;
  patient_id: string;
  doctor_id: string | null;
  scheduled_at: string;
  duration_minutes: number;
  status: "scheduled" | "confirmed" | "in_progress" | "completed" | "cancelled" | "no_show" | "departed";
  booking_request_status?: "not_applicable" | "pending" | "confirmed" | "rejected" | "expired";
  booking_request_expires_at?: string | null;
  booking_rejection_reason?: string | null;
  service_id: string | null;
  procedure: string | null;
  room: string | null;
  resource_id: string | null;
  notes: string | null;
  booking_group_id?: string | null;
  session_package_id?: string | null;
  booking_group_sequence?: number | null;
  services?: { name_en: string | null; name_ar: string | null } | null;
  patients?: { first_name_en: string; last_name_en: string | null; first_name_ar: string | null; last_name_ar: string | null; patient_code: number; phone?: string | null };
};

function startOfDay(d: Date) { const x = new Date(d); x.setHours(0,0,0,0); return x; }
function addDays(d: Date, n: number) { const x = new Date(d); x.setDate(x.getDate()+n); return x; }
function startOfWeek(d: Date) { const x = startOfDay(d); const dow = x.getDay(); return addDays(x, -dow); }
function startOfMonth(d: Date) { const x = new Date(d.getFullYear(), d.getMonth(), 1); x.setHours(0,0,0,0); return x; }
function sameDay(a: Date, b: Date) { return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate(); }

const statusClass: Record<Appt["status"], string> = {
  scheduled: "status-progress",
  confirmed: "status-completed",
  in_progress: "status-progress",
  completed: "status-completed",
  cancelled: "status-cancelled",
  no_show: "status-cancelled",
  departed: "status-departed",
};

// HSL tokens for time-grid blocks (uses semantic tokens)
const statusBlock: Record<Appt["status"], string> = {
  scheduled:   "bg-primary/15 border-primary/40 text-foreground",
  confirmed:   "bg-emerald-500/15 border-emerald-500/40 text-foreground",
  in_progress: "bg-amber-500/15 border-amber-500/40 text-foreground",
  completed:   "bg-emerald-500/20 border-emerald-500/50 text-foreground",
  cancelled:   "bg-destructive/15 border-destructive/40 text-foreground line-through opacity-70",
  no_show:     "bg-destructive/10 border-destructive/30 text-foreground opacity-70",
  departed:    "bg-muted border-border text-muted-foreground",
};

// Left-accent border color per status — used to make blocks pop on the grid.
const statusAccent: Record<Appt["status"], string> = {
  scheduled:   "border-l-primary",
  confirmed:   "border-l-emerald-500",
  in_progress: "border-l-amber-500",
  completed:   "border-l-emerald-600",
  cancelled:   "border-l-destructive",
  no_show:     "border-l-destructive",
  departed:    "border-l-muted-foreground",
};

// Default fallback when a branch has no working hours configured.
const DEFAULT_DAY_START_HOUR = 0;
const DEFAULT_DAY_END_HOUR = 24; // exclusive
const HOUR_HEIGHT = 56; // px

// Parse "HH:MM[:SS]" → total minutes since midnight. Returns null on bad input.
function parseMinutes(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(h) || Number.isNaN(mm)) return null;
  return Math.max(0, Math.min(24 * 60, h * 60 + mm));
}

// Parse "HH:MM[:SS]" → hour number (0..24). Returns null on bad input.
function parseHour(s: string | null | undefined, mode: "floor" | "ceil"): number | null {
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(h)) return null;
  if (mode === "floor") return Math.max(0, Math.min(24, h));
  // ceil to next full hour if any minutes
  const ceil = mm > 0 ? h + 1 : h;
  return Math.max(0, Math.min(24, ceil));
}

export default function CalendarPage() {
  const { t, lang } = useI18n();
  const isAr = lang === "ar";
  const { currentBranchId, branchSelectionReady, subscription } = useBranch();
  const { user } = useAuth();
  const isMobile = useIsMobile();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const didScrollRef = useRef(false);
  const [date, setDate] = useState<Date>(startOfDay(new Date()));
  const [view, setView] = useState<"day" | "week" | "month">("day");
  const [miniOpen, setMiniOpen] = useState(false);
  const [monthCursor, setMonthCursor] = useState<Date>(startOfMonth(new Date()));
  const [items, setItems] = useState<Appt[]>([]);
  const loadRequestRef = useRef(0);
  // Queue's walk-in dialog already guarded this way; the booking dialog didn't,
  // so a double tap on a lagging phone created two appointments.
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [doctors, setDoctors] = useState<{ id: string; full_name: string | null; full_name_en?: string | null; full_name_ar?: string | null }[]>([]);
  const [serviceDoctors, setServiceDoctors] = useState<{ id: string; full_name: string | null; full_name_en?: string | null; full_name_ar?: string | null }[] | null>(null);
  const [doctorFilter, setDoctorFilter] = useState<string>("all");
  // Doctor-centric default (FINAL-03 UX audit): mirrors the existing,
  // already-shipped Queue.tsx pattern (see doctorDefaultApplied there) so a
  // logged-in doctor lands on their own schedule instead of the branch-wide
  // list. Applied once per mount; the doctor can freely switch back to "All
  // doctors" afterwards and we do not re-apply. Presentation-only default —
  // does not change the underlying query, filters, or any authorization.
  const [doctorDefaultApplied, setDoctorDefaultApplied] = useState(false);
  const [roomFilter, setRoomFilter] = useState<string>("all");
  const [roomBoard, setRoomBoard] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  // A patient search that filters the board by name, clinic number or phone, so the desk
  // can find one appointment in a busy day without scrolling every column.
  const [query, setQuery] = useState("");
  const [monthDots, setMonthDots] = useState<Record<string, number>>({});
  // C4: the booking picker holds one page of server matches, not the clinic. It used to
  // load the newest 200 patients and filter them in the browser, so a patient past #200
  // could not be booked from the calendar at all -- and a name list could never be found
  // by phone.
  const patientSearch = usePatientSearch({ ready: branchSelectionReady, branchId: currentBranchId, lang });
  const patients = patientSearch.options;
  const [rooms, setRooms] = useState<string[]>([]);
  const [services, setServices] = useState<{ id: string; name_en: string; name_ar: string; duration: number }[]>([]);
  const [resources, setResources] = useState<{ id: string; name_en: string; name_ar: string; capacity: number; is_active: boolean }[]>([]);
  const [open, setOpen] = useState(false);
  // The booking dialog shows the four fields a booking actually needs; service, room,
  // notes and status live behind "More details" so Save stays on screen.
  const [showDetails, setShowDetails] = useState(false);
  const [groupedEnabled, setGroupedEnabled] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({
    patient_id: "", doctor_id: "", scheduled_at: "", duration_minutes: 30, service_id: "", procedure: "", room: "", resource_id: "", notes: "", session_package_id: "",
    status: "scheduled" as Appt["status"],
  });
  // Only include session_package_id in the booking payload once the picker
  // proved the packages tables exist; before the migration is applied the
  // column does not exist and sending it would break ordinary booking.
  const [sessionPackagesAvailable, setSessionPackagesAvailable] = useState(false);
  const [patientCtx, setPatientCtx] = useState<{ wallet: number; outstanding: number; lastVisit: string | null } | null>(null);
  const [patientCtxLoading, setPatientCtxLoading] = useState(false);
  // Register the caller without leaving the calendar, then book them in the same dialog.
  const [newPatientOpen, setNewPatientOpen] = useState(false);
  const [newPatientForm, setNewPatientForm] = useState({ name_en: "", name_ar: "", phone: "" });
  const [creatingPatient, setCreatingPatient] = useState(false);
  const creatingPatientRef = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectingAppointment, setRejectingAppointment] = useState<Appt | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  // C3: ?patient_id=<uuid> is written by the patients list and by the profile's Book
  // action. The row is kept, not the label, so a language switch re-labels without a
  // second query.
  const [deepLinkRow, setDeepLinkRow] = useState<{ id: string; row: PatientNameRow | null; failed: boolean } | null>(null);

  // Per-branch working hours window (source of truth: branches.working_hours_start/end).
  const [dayStartHour, setDayStartHour] = useState<number>(DEFAULT_DAY_START_HOUR);
  const [dayEndHour, setDayEndHour] = useState<number>(DEFAULT_DAY_END_HOUR);
  // Exact minutes-since-midnight for the working band (null if branch has no config).
  const [workStartMin, setWorkStartMin] = useState<number | null>(null);
  const [workEndMin, setWorkEndMin] = useState<number | null>(null);

  const [workingDays, setWorkingDays] = useState<number[]>([0,1,2,3,4,5,6]);
  const loadBranchHours = async () => {
    if (!currentBranchId) {
      setDayStartHour(DEFAULT_DAY_START_HOUR);
      setDayEndHour(DEFAULT_DAY_END_HOUR);
      setWorkingDays([0,1,2,3,4,5,6]);
      return;
    }
    const { data } = await supabase
      .from("branches")
      .select("working_hours_start,working_hours_end,working_days")
      .eq("id", currentBranchId)
      .maybeSingle();
    const start = parseHour((data as any)?.working_hours_start, "floor");
    const end = parseHour((data as any)?.working_hours_end, "ceil");
    const sMin = parseMinutes((data as any)?.working_hours_start);
    const eMin = parseMinutes((data as any)?.working_hours_end);
    const wd = (data as any)?.working_days;
    setWorkingDays(Array.isArray(wd) ? wd.map(Number).filter((n: number) => n >= 0 && n <= 6) : [0,1,2,3,4,5,6]);
    if (start != null && end != null && end > start) {
      setDayStartHour(start);
      setDayEndHour(end);
    } else {
      setDayStartHour(DEFAULT_DAY_START_HOUR);
      setDayEndHour(DEFAULT_DAY_END_HOUR);
    }
    if (sMin != null && eMin != null && eMin > sMin) {
      setWorkStartMin(sMin);
      setWorkEndMin(eMin);
    } else {
      setWorkStartMin(null);
      setWorkEndMin(null);
    }
  };
  useEffect(() => { loadBranchHours(); /* eslint-disable-next-line */ }, [currentBranchId]);
  useDataSync(["branches"], () => { loadBranchHours(); });

  // Load patient financial context whenever a patient is picked in the booking dialog
  useEffect(() => {
    if (!open || !form.patient_id || !branchSelectionReady || !currentBranchId) { setPatientCtx(null); return; }
    let cancelled = false;
    setPatientCtxLoading(true);
    (async () => {
      const [walletRes, invRes, lastApptRes] = await Promise.all([
        (supabase as any).from("patient_wallets").select("balance").eq("patient_id", form.patient_id).maybeSingle(),
        supabase.from("invoices").select("total,paid_amount").eq("patient_id", form.patient_id).eq("branch_id", currentBranchId).is("deleted_at", null).in("status", ["pending", "partial"]),
        supabase.from("appointments").select("scheduled_at").eq("patient_id", form.patient_id).eq("branch_id", currentBranchId).is("deleted_at", null).in("status", ["completed", "departed"]).order("scheduled_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (cancelled) return;
      const wallet = Number(walletRes?.data?.balance ?? 0);
      const outstanding = ((invRes.data ?? []) as any[]).reduce((s, r) => s + (Number(r.total || 0) - Number(r.paid_amount || 0)), 0);
      const lastVisit = (lastApptRes.data as any)?.scheduled_at ?? null;
      setPatientCtx({ wallet, outstanding, lastVisit });
      setPatientCtxLoading(false);
    })();
    return () => { cancelled = true; };
  }, [form.patient_id, open, branchSelectionReady, currentBranchId]);

  // Force day view on mobile when user lands on week (too cramped). Month is fine.
  useEffect(() => {
    if (isMobile && view === "week") setView("day");
  }, [isMobile, view]);

  // Keep mini month cursor in sync with selected date
  useEffect(() => {
    setMonthCursor((mc) =>
      (mc.getFullYear() === date.getFullYear() && mc.getMonth() === date.getMonth())
        ? mc
        : startOfMonth(date)
    );
  }, [date]);

  const dayLabel = useMemo(
    () => date.toLocaleDateString(lang === "ar" ? "ar-EG" : "en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }),
    [date, lang]
  );

  const rangeStart = useMemo(() => {
    if (view === "day") return startOfDay(date);
    if (view === "week") return startOfWeek(date);
    return startOfMonth(date);
  }, [date, view]);
  const rangeEnd = useMemo(() => {
    if (view === "day") return addDays(rangeStart, 1);
    if (view === "week") return addDays(rangeStart, 7);
    return new Date(rangeStart.getFullYear(), rangeStart.getMonth() + 1, 1);
  }, [rangeStart, view]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(rangeStart, i)), [rangeStart]);
  const hours = useMemo(
    () => Array.from({ length: Math.max(1, dayEndHour - dayStartHour) }, (_, i) => dayStartHour + i),
    [dayStartHour, dayEndHour]
  );
  // Extra label for the closing hour (e.g. 10 PM) rendered at the bottom
  // edge of the last hour row so the full branch window is visible.
  const endHourLabel = dayEndHour;

  const load = async () => {
    const requestId = ++loadRequestRef.current;
    const branchId = currentBranchId;
    if (!branchSelectionReady || !branchId) {
      setItems([]);
      return;
    }
    {
      const { error: expiryError } = await supabase.rpc("expire_public_booking_requests", { p_branch_id: branchId });
      if (expiryError && !String(expiryError.message).includes("booking_request_expiry_forbidden")) {
        console.warn("Could not expire booking requests", expiryError.message);
      }
    }
    const start = rangeStart.toISOString();
    const end = rangeEnd.toISOString();
    let q = supabase.from("appointments")
      .select("*, patients!inner(first_name_en,last_name_en,first_name_ar,last_name_ar,name_language,patient_code,phone,deleted_at), services(name_en,name_ar)")
      .gte("scheduled_at", start).lt("scheduled_at", end)
      .is("deleted_at", null)
      .is("patients.deleted_at", null)
      .order("scheduled_at", { ascending: true });
    q = q.eq("branch_id", branchId);
    const { data, error } = await q;
    if (requestId !== loadRequestRef.current) return;
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر تحميل التقويم." : "Could not load the calendar.");
      toast.error(failure.title, { description: failure.description });
      return;
    }
    setItems((data ?? []) as any);
  };

  useEffect(() => { void load(); /* eslint-disable-next-line */ }, [rangeStart.getTime(), rangeEnd.getTime(), branchSelectionReady, currentBranchId]);
  useDataSync(["appointments", "calendar"], () => { void load(); });

  // Load doctor options for filter
  useEffect(() => {
    (async () => {
      // Use SECURITY DEFINER RPC so non-admin roles can populate the doctor filter
      // without direct SELECT on user_roles (which restricts to own row).
      if (!currentBranchId) {
        setDoctors([]);
        return;
      }
      const { data } = await supabase.rpc("list_doctors_for_branch", { _branch_id: currentBranchId });
      const list = ((data ?? []) as any[]).map((p: any) => ({
        id: p.id,
        full_name: p.full_name ?? p.id.slice(0, 8),
        full_name_en: p.full_name_en ?? null,
        full_name_ar: p.full_name_ar ?? null,
      }));
      list.sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
      setDoctors(list);
    })();
  }, [currentBranchId]);

  // If the signed-in user IS one of the doctors, default the calendar to
  // "My schedule" on first load — mirrors the equivalent, already-approved
  // Queue.tsx behavior. The doctor can switch to "All doctors" freely
  // afterwards; we never re-apply once the default has run.
  useEffect(() => {
    if (doctorDefaultApplied || !user?.id || doctors.length === 0) return;
    if (doctors.some((d) => d.id === user.id)) {
      setDoctorFilter(user.id);
    }
    setDoctorDefaultApplied(true);
  }, [user?.id, doctors, doctorDefaultApplied]);

  const isDoctorUser = !!user?.id && doctors.some((d) => d.id === user.id);
  const bookingDoctors = form.service_id ? (serviceDoctors ?? []) : doctors;

  useEffect(() => {
    if (!form.service_id || !currentBranchId) {
      setServiceDoctors(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const { data, error } = await (supabase as any).rpc("list_doctors_for_service", {
        p_branch_id: currentBranchId,
        p_service_id: form.service_id,
        p_service_kind: "service",
      });
      if (cancelled) return;
      if (error) {
        const failure = deskFailure(error, lang, lang === "ar" ? "تعذر تحميل أطباء هذه الخدمة." : "Could not load the doctors for this service.");
        toast.error(failure.title, { description: failure.description });
        setServiceDoctors([]);
        return;
      }
      setServiceDoctors((data ?? []) as typeof doctors);
      if (form.doctor_id && !(data ?? []).some((doctor: { id: string }) => doctor.id === form.doctor_id)) {
        setForm((current) => ({ ...current, doctor_id: "" }));
      }
    })();
    return () => { cancelled = true; };
  }, [form.service_id, currentBranchId]);

  // Read ?date=YYYY-MM-DD and ?appt=<id> from URL
  useEffect(() => {
    const d = searchParams.get("date");
    const appt = searchParams.get("appt");
    if (d) {
      const parsed = new Date(d + "T00:00:00");
      if (!isNaN(parsed.getTime())) {
        setDate(startOfDay(parsed));
        setMonthCursor(startOfMonth(parsed));
        setView("day");
      }
    }
    if (appt) {
      setHighlightId(appt);
      const tm = setTimeout(() => {
        const el = document.getElementById(`appt-${appt}`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 300);
      const clear = setTimeout(() => {
        setHighlightId(null);
        const next = new URLSearchParams(searchParams);
        next.delete("appt");
        next.delete("date");
        setSearchParams(next, { replace: true });
      }, 4000);
      return () => { clearTimeout(tm); clearTimeout(clear); };
    }
    // eslint-disable-next-line
  }, [searchParams]);

  // C3: resolve the deep-linked patient once per id. A failed lookup and a patient that
  // genuinely is not there are kept apart, because the desk needs to know which happened.
  const deepLinkId = patientDeepLinkId(searchParams.get("patient_id"));
  useEffect(() => {
    if (!deepLinkId) { setDeepLinkRow(null); return; }
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.from("patients")
        .select("id,first_name_en,last_name_en,first_name_ar,last_name_ar,name_language")
        .eq("id", deepLinkId).is("deleted_at", null).maybeSingle();
      if (cancelled) return;
      if (error) { setDeepLinkRow({ id: deepLinkId, row: null, failed: true }); return; }
      setDeepLinkRow({ id: deepLinkId, row: (data ?? null) as PatientNameRow | null, failed: false });
    })();
    return () => { cancelled = true; };
  }, [deepLinkId]);

  const deepLink: DeepLinkedPatient | null = useMemo(() => {
    if (!deepLinkId || deepLinkRow?.id !== deepLinkId) return null;
    return {
      id: deepLinkId,
      name: deepLinkRow.row ? patientDisplayName(deepLinkRow.row, lang) : null,
      lookupFailed: deepLinkRow.failed,
    };
  }, [deepLinkRow, deepLinkId, lang]);

  const deepLinkPending = Boolean(deepLinkId) && !deepLink;
  const deepLinkCopy = deepLinkBanner(lang, deepLink);

  const clearPatientDeepLink = () => {
    if (deepLinkId) {
      // "Clear patient" means the form too, not only the banner: the id it just
      // removed was the one the picker was holding.
      setForm((current) => (current.patient_id === deepLinkId ? { ...current, patient_id: "" } : current));
      setPatientEcho((current) => (current?.id === deepLinkId ? null : current));
      setSearchParams(withoutPatientParam(searchParams), { replace: true });
    }
    setDeepLinkRow(null);
  };

  // The page of matches is bounded, so the chosen patient is often legitimately absent
  // from it. The row the desk picked -- or the appointment being edited -- names them.
  const [patientEcho, setPatientEcho] = useState<{ id: string; label: string } | null>(null);
  const bookingPatientLabel = (patientId: string): string | null =>
    pickedPatientLabel(patientEcho, patients, patientId)
    ?? (patientId && deepLinkPatientId(deepLink) === patientId ? deepLink?.name ?? null : null);

  const pickerCopy = patientPickerCopy(lang);
  const loadPatientOptions = (term: string) => {
    void patientSearch.search(term);
  };
  useDataSync(["patients"], () => patientSearch.reload());

  // Month dots
  const loadMonthDots = async () => {
    if (!branchSelectionReady || !currentBranchId) {
      setMonthDots({});
      return;
    }
    const start = startOfMonth(monthCursor).toISOString();
    const endDate = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1);
    const end = endDate.toISOString();
    let q = supabase.from("appointments")
      .select("scheduled_at")
      .gte("scheduled_at", start).lt("scheduled_at", end)
      .is("deleted_at", null)
      // The dot is "how busy is this day"; a cancelled visit is not work, and
      // cancellation is a status, so deleted_at alone kept counting it.
      .neq("status", "cancelled")
      .eq("branch_id", currentBranchId);
    const { data } = await q;
    const dots: Record<string, number> = {};
    for (const r of (data ?? []) as { scheduled_at: string }[]) {
      const k = new Date(r.scheduled_at).toDateString();
      dots[k] = (dots[k] ?? 0) + 1;
    }
    setMonthDots(dots);
  };
  useEffect(() => { void loadMonthDots(); /* eslint-disable-next-line */ }, [monthCursor.getTime(), branchSelectionReady, currentBranchId]);
  useDataSync(["appointments"], () => { void loadMonthDots(); });

  // Booking uses tenant-scoped services/visit types. Clinical procedures remain
  // part of the medical record rather than the receptionist-facing booking list.
  const loadServices = () => {
    if (!branchSelectionReady || !currentBranchId || !subscription?.tenant_id) {
      setServices([]);
      return;
    }
    supabase.from("services")
      .select("id,name_en,name_ar,default_duration_minutes")
      .eq("tenant_id", subscription.tenant_id)
      .eq("is_active", true).eq("requires_appointment", true).is("deleted_at", null)
      .order("display_order").order("name_en")
      .then(({ data }) => {
        setServices((data ?? []).map((s: any) => ({
          id: s.id,
          name_en: s.name_en || s.name_ar || "",
          name_ar: s.name_ar || s.name_en || "",
          duration: Number(s.default_duration_minutes) || 30,
        })));
      });
  };
  const loadRooms = async () => {
    if (!branchSelectionReady || !currentBranchId) {
      setResources([]);
      setRooms([]);
      return;
    }
    const resourceQuery = (supabase as any).from("booking_resources")
      .select("id,name_en,name_ar,capacity,is_active")
      .eq("branch_id", currentBranchId)
      .eq("is_active", true)
      .order("display_order", { ascending: true });
    const appointmentQuery = supabase.from("appointments").select("room").eq("branch_id", currentBranchId).not("room", "is", null).is("deleted_at", null).limit(1000);
    const [{ data: resourceData }, { data: appointmentData }] = await Promise.all([resourceQuery, appointmentQuery]);
    const nextResources = (resourceData ?? []) as { id: string; name_en: string; name_ar: string; capacity: number; is_active: boolean }[];
    setResources(nextResources);
    const set = new Set<string>(nextResources.map((r) => r.name_en).filter(Boolean));
    (appointmentData ?? []).forEach((r: any) => { if (r.room) set.add(String(r.room).trim()); });
    setRooms(Array.from(set).sort());
  };
  useEffect(() => { loadServices(); }, [lang, branchSelectionReady, currentBranchId, subscription?.tenant_id]);
  useEffect(() => { void loadRooms(); }, [branchSelectionReady, currentBranchId]);
  useDataSync(["appointments"], () => { void loadRooms(); });

  const openNew = () => {
    setEditId(null);
    setShowDetails(false);
    setGroupedEnabled(false);
    // UX fix: this entry point (the toolbar "New Appointment" button and the
    // mobile FAB) previously left scheduled_at completely empty -- unlike
    // openNewAt() below (triggered by clicking a grid slot), which always
    // prefills it. An empty required datetime-local field gives no visual
    // cue that anything is wrong until the user tries to save, so default
    // it to the next half-hour slot on the day currently being viewed --
    // easy to adjust, never blank.
    const now = new Date();
    const base = sameDay(date, now) ? new Date(now) : (() => { const d = new Date(date); d.setHours(9, 0, 0, 0); return d; })();
    // Round up to the next 30-minute mark (e.g. 10:07 -> 10:30, 10:35 -> 11:00).
    const remainder = base.getMinutes() % 30;
    if (remainder !== 0 || base.getSeconds() > 0) base.setMinutes(base.getMinutes() + (30 - remainder), 0, 0);
    const local = localDateTimeInput(base);
    // C3: an arrival from a patient screen carries that patient into the form instead of
    // being discarded, and an unverified id is never prefilled.
    const linked = deepLinkPatientId(deepLink);
    setPatientEcho(linked && deepLink?.name ? { id: linked, label: deepLink.name } : null);
    setForm({ patient_id: linked, doctor_id: "", scheduled_at: local, duration_minutes: 30, service_id: "", procedure: "", room: "", resource_id: "", notes: "", session_package_id: "", status: "scheduled" });
    setOpen(true);
  };
  const openNewAt = (slot: Date) => {
    setEditId(null);
    setShowDetails(false);
    setGroupedEnabled(false);
    const local = localDateTimeInput(slot);
    const linked = deepLinkPatientId(deepLink);
    setPatientEcho(linked && deepLink?.name ? { id: linked, label: deepLink.name } : null);
    setForm({ patient_id: linked, doctor_id: "", scheduled_at: local, duration_minutes: 30, service_id: "", procedure: "", room: "", resource_id: "", notes: "", session_package_id: "", status: "scheduled" });
    setOpen(true);
  };
  const openEdit = (a: Appt) => {
    setEditId(a.id);
    setShowDetails(true);
    setGroupedEnabled(false);
    const dt = new Date(a.scheduled_at);
    const local = localDateTimeInput(dt);
    setPatientEcho(a.patient_id && a.patients ? { id: a.patient_id, label: patientDisplayName(a.patients, lang) } : null);
    setForm({
      patient_id: a.patient_id,
      doctor_id: a.doctor_id ?? "",
      scheduled_at: local,
      duration_minutes: a.duration_minutes,
      service_id: a.service_id ?? "",
      procedure: a.procedure ?? "",
      room: a.room ?? "",
      resource_id: a.resource_id ?? resources.find((resource) => resource.name_en === a.room)?.id ?? "",
      notes: a.notes ?? "",
      session_package_id: a.session_package_id ?? "",
      status: a.status,
    });
    setOpen(true);
  };

  // A queue handoff asks the calendar to open the booking dialog directly
  // (`?patient_id=…&book=1`), so "Book next session" is one click, not a banner then a button.
  const autoBookRef = useRef(false);
  useEffect(() => {
    if (autoBookRef.current) return;
    if (searchParams.get("book") !== "1") return;
    if (!deepLink?.name) return;
    autoBookRef.current = true;
    openNew();
    const next = new URLSearchParams(searchParams);
    next.delete("book");
    setSearchParams(next, { replace: true });
  }, [searchParams, deepLink, openNew, setSearchParams]);

  // Keyboard-first desk: N books, T jumps to today, arrows move the period, D/W/M switch
  // the view. Guards skip every field and every open dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      if (open || newPatientOpen || rejectOpen) return;
      if (event.key === "n" || event.key === "N") { event.preventDefault(); openNew(); }
      else if (event.key === "t" || event.key === "T") { event.preventDefault(); setDate(startOfDay(new Date())); }
      else if (event.key === "ArrowRight") { event.preventDefault(); setDate(addDays(date, view === "week" ? 7 : 1)); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); setDate(addDays(date, view === "week" ? -7 : -1)); }
      else if (event.key === "d" || event.key === "D") setView("day");
      else if (event.key === "w" || event.key === "W") { if (!isMobile) setView("week"); }
      else if (event.key === "m" || event.key === "M") setView("month");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [date, view, isMobile, open, newPatientOpen, rejectOpen, openNew]);

  // Soft-cancel an appointment instead of hard-deleting it so the row stays
  // available for queue history, reports, and audit. Hard delete is no longer
  // exposed in the UI; admins can purge rows via the database directly.
  const cancelAppointment = async (a: Appt): Promise<void> => {
    if (a.status === "cancelled") { toast.message(lang === "ar" ? "الموعد ملغي بالفعل" : "Appointment already cancelled"); return; }
    const patch = buildStatusPatch("cancelled", {
      checked_in_at: (a as any).checked_in_at ?? null,
      started_at: (a as any).started_at ?? null,
    });
    const { data, error } = await supabase.from("appointments").update(patch as any).eq("id", a.id).select("id");
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر إلغاء الموعد." : "The appointment could not be cancelled.");
      toast.error(failure.title, { description: failure.description });
      return;
    }
    if (rowsWritten(data) === 0) { toast.error(notConfirmedCopy(lang, "save")); load(); return; }
    toast.success(lang === "ar" ? "تم إلغاء الموعد" : "Appointment cancelled");
    load();
  };

  const changeStatus = async (a: Appt, status: Appt["status"]): Promise<void> => {
    // Use shared helper so checked_in_at / started_at stay consistent with Queue.
    const patch = buildStatusPatch(status, {
      checked_in_at: (a as any).checked_in_at ?? null,
      started_at: (a as any).started_at ?? null,
    });
    const { data, error } = await supabase.from("appointments").update(patch as any).eq("id", a.id).select("id");
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر تحديث حالة الموعد." : "The appointment status could not be changed.");
      toast.error(failure.title, { description: failure.description });
      return;
    }
    if (rowsWritten(data) === 0) { toast.error(notConfirmedCopy(lang, "save")); load(); return; }
    toast.success(t("saved"));
    load();
  };

  const editingAppointment = editId ? items.find((item) => item.id === editId) ?? null : null;

  const confirmBookingRequest = async (appointment: Appt) => {
    if (actionBusy) return;
    setActionBusy(true);
    const { error } = await supabase.rpc("confirm_public_booking", { p_appointment_id: appointment.id });
    setActionBusy(false);
    if (error) {
      const message = String(error.message || "");
      toast.error(message.includes("booking_request_expired")
        ? (lang === "ar" ? "انتهت مهلة طلب الحجز وتحررت السعة." : "The booking request expired and its capacity was released.")
        : message.includes("slot_unavailable")
          ? (lang === "ar" ? "لم تعد السعة متاحة لهذا الموعد." : "The capacity is no longer available for this appointment.")
          : (lang === "ar" ? "تعذر تأكيد طلب الحجز." : "Could not confirm the booking request."));
      await load();
      return;
    }
    toast.success(lang === "ar" ? "تم تأكيد طلب الحجز" : "Booking request confirmed");
    setOpen(false);
    await load();
  };

  const openRejectDialog = (appointment: Appt) => {
    setRejectingAppointment(appointment);
    setRejectReason("");
    setRejectOpen(true);
  };

  const rejectBookingRequest = async () => {
    if (!rejectingAppointment || actionBusy) return;
    const reason = rejectReason.trim();
    if (!reason) {
      toast.error(lang === "ar" ? "اكتب سبب رفض طلب الحجز" : "Enter a reason for rejecting the booking request");
      return;
    }
    setActionBusy(true);
    const { error } = await supabase.rpc("reject_public_booking", {
      p_appointment_id: rejectingAppointment.id,
      p_reason: reason,
    });
    setActionBusy(false);
    if (error) {
      toast.error(lang === "ar" ? "تعذر رفض طلب الحجز" : "Could not reject the booking request");
      return;
    }
    toast.success(lang === "ar" ? "تم رفض طلب الحجز وتحرير السعة" : "Booking request rejected and capacity released");
    setRejectOpen(false);
    setRejectingAppointment(null);
    setOpen(false);
    await load();
  };

  // Forward-only progression along the standard reception flow.
  const nextStatus = (s: Appt["status"]): Appt["status"] | null => {
    switch (s) {
      case "scheduled":   return "confirmed";
      case "confirmed":   return "in_progress";
      case "in_progress": return "completed";
      default: return null;
    }
  };
  const nextStatusLabel = (s: Appt["status"]): string | null => {
    const n = nextStatus(s);
    if (!n) return null;
    if (lang === "ar") {
      return n === "confirmed" ? "وصل" : n === "in_progress" ? "ابدأ" : "تم";
    }
    return n === "confirmed" ? "Arrived" : n === "in_progress" ? "Start" : "Done";
  };

  const sendReminderNow = async (a: Appt) => {
    // Find a pending reminder for this appointment (or create an immediate one) then trigger send.
    const { data: existing } = await supabase
      .from("reminders")
      .select("id")
      .eq("appointment_id", a.id)
      .eq("status", "pending")
      .limit(1)
      .maybeSingle();
    let reminderId = existing?.id as string | undefined;
    if (!reminderId) {
      const p = a.patients!;
      const nameEn = patientDisplayName(p, "en");
      const nameAr = patientDisplayName(p, "ar");
      const when = new Date(a.scheduled_at).toLocaleString();
      const { data: ins, error: insErr } = await supabase.from("reminders").insert({
        appointment_id: a.id, patient_id: a.patient_id, branch_id: currentBranchId,
        reminder_type: "whatsapp", scheduled_time: new Date().toISOString(),
        message_en: `Hi ${nameEn}, reminder for your appointment on ${when}.`,
        message_ar: `مرحبا ${nameAr}، تذكير بموعدك في ${when}.`,
        status: "pending",
      } as any).select("id").single();
      if (insErr) {
        const failure = deskFailure(insErr, lang, lang === "ar" ? "تعذر جدولة التذكير." : "The reminder could not be scheduled.");
        toast.error(failure.title, { description: failure.description });
        return;
      }
      reminderId = ins!.id as string;
    }
    const { data, error } = await supabase.functions.invoke("send-reminder", { body: { reminder_id: reminderId } });
    const outcome = await reminderSendOutcome({ data: data as any, error, lang, single: true });
    if (outcome.tone === "error") toast.error(outcome.title, { description: outcome.description });
    else toast.success(outcome.title, { description: outcome.description });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    // UX fix: this validation message was hardcoded in English regardless of
    // the active language, and was a single generic message even when only
    // one of the two required fields was missing. Localized, and now names
    // the specific missing field(s) so the user knows exactly what to fix
    // instead of guessing.
    if (!form.patient_id || !form.scheduled_at) {
      const missing = !form.patient_id && !form.scheduled_at
        ? (lang === "ar" ? "المريض والتاريخ/الوقت" : "a patient and a date/time")
        : !form.patient_id
          ? (lang === "ar" ? "المريض" : "a patient")
          : (lang === "ar" ? "التاريخ والوقت" : "a date/time");
      toast.error(lang === "ar" ? `من فضلك اختر ${missing}` : `Please select ${missing}`);
      return;
    }
    if (!editId && groupedEnabled) {
      toast.error(lang === "ar"
        ? "استخدم زر حفظ السلسلة بعد المعاينة، أو أوقف التكرار الأسبوعي للحجز الفردي."
        : "Use Save series after preview, or turn weekly repeat off for a single booking.");
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
    const payload: any = {
      patient_id: form.patient_id,
      doctor_id: form.doctor_id || null,
      scheduled_at: new Date(form.scheduled_at).toISOString(),
      duration_minutes: Number(form.duration_minutes) || 30,
      service_id: form.service_id || null,
      procedure: form.procedure || null,
      resource_id: form.resource_id || null,
      room: form.resource_id ? (resources.find((resource) => resource.id === form.resource_id)?.name_en || form.room || null) : (form.room || null),
      notes: form.notes || null,
    };
    if (sessionPackagesAvailable || form.session_package_id) {
      payload.session_package_id = form.session_package_id || null;
    }
    // Moving one occurrence of a weekly series re-checks the same conflict
    // rules as the series preview and blocks the save on any reason; the
    // rest of the series is never touched by this edit.
    if (
      editId &&
      editingAppointment?.booking_group_id &&
      payload.scheduled_at !== editingAppointment.scheduled_at &&
      currentBranchId
    ) {
      const { data: checkRows, error: checkError } = await (supabase as any).rpc(
        "preview_grouped_weekly_booking",
        {
          p_branch_id: currentBranchId,
          p_patient_id: form.patient_id,
          p_doctor_id: form.doctor_id || null,
          p_service_id: form.service_id || null,
          p_resource_id: form.resource_id || null,
          p_room: payload.room,
          p_duration_minutes: payload.duration_minutes,
          p_occurrences: [payload.scheduled_at],
          p_exclude_appointment_id: editId,
        },
      );
      if (checkError) {
        toast.error(isMissingGroupedBookingError(checkError)
          ? (lang === "ar"
            ? "فحص تعارض السلسلة لسه ما اتفعّلش على السيستم، فلم يُحفظ تغيير الوقت."
            : "Series conflict checking is not set up yet, so the time change was not saved.")
          : (lang === "ar"
            ? "تعذر فحص تعارض الوقت الجديد، فلم يُحفظ التغيير."
            : "Could not check the new time for conflicts, so nothing was saved."));
        return;
      }
      const reasons = ((checkRows?.[0]?.conflict_reasons ?? []) as ConflictReason[]);
      if (reasons.length) {
        toast.error(lang === "ar"
          ? `الوقت الجديد متعارض: ${reasons.map((r) => conflictReasonLabel(r, "ar")).join("، ")}. لم يُحفظ التغيير.`
          : `The new time conflicts: ${reasons.map((r) => conflictReasonLabel(r, "en")).join(", ")}. Nothing was saved.`);
        return;
      }
    }
    if (editId && editingAppointment && form.status !== editingAppointment.status) {
      // The row quick-actions and this dialog were two separate implementations
      // of the same transition. Only the quick-actions kept the queue stamps,
      // so reopening a visit here left a stale checked_in_at and the Queue board
      // still showed a patient who was no longer in the room.
      Object.assign(payload, buildStatusPatch(form.status, {
        checked_in_at: (editingAppointment as any).checked_in_at ?? null,
        started_at: (editingAppointment as any).started_at ?? null,
      }));
    } else if (editId) {
      payload.status = form.status;
    }
    // Only the edit arm needs the read-back: an insert the policy rejects
    // raises (42501) and lands in the error path below, while an update that
    // filters to zero rows answers 2xx with no error.
    const { data, error } = editId
      ? await supabase.from("appointments").update(payload).eq("id", editId).select("id")
      : await supabase.from("appointments").insert({ ...payload, branch_id: currentBranchId, status: "scheduled" });
    if (error) {
      const failure = deskFailure(error, lang, lang === "ar" ? "تعذر حفظ الموعد." : "The appointment could not be saved.");
      toast.error(failure.title, { description: failure.description });
      return;
    }
    if (editId && rowsWritten(data) === 0) { toast.error(notConfirmedCopy(lang, "save")); load(); return; }
    toast.success(lang === "ar" ? "تم حفظ الموعد" : "Appointment saved");
    setOpen(false); setEditId(null);
    // C3: the link asked for one booking; keeping it would prefill the next form with the
    // patient who was just saved.
    clearPatientDeepLink();
    setPatientEcho(null);
    setForm({ patient_id: "", doctor_id: "", scheduled_at: "", duration_minutes: 30, service_id: "", procedure: "", room: "", resource_id: "", notes: "", session_package_id: "", status: "scheduled" });
    load();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ---- Workflow helpers: the desk should not have to hunt for a free slot, discover a
  // double booking only after saving, or leave the calendar to register a caller.
  const bookingConflict = useMemo(() => {
    if (!form.scheduled_at) return null;
    const start = new Date(form.scheduled_at).getTime();
    const end = start + (Number(form.duration_minutes) || 30) * 60_000;
    return items.find((a) => {
      if (a.id === editId) return false;
      if (a.status === "cancelled" || a.status === "no_show") return false;
      const s = new Date(a.scheduled_at).getTime();
      const e = s + a.duration_minutes * 60_000;
      if (!(start < e && end > s)) return false;
      const sameDoctor = Boolean(form.doctor_id) && a.doctor_id === form.doctor_id;
      const sameRoom = (Boolean(form.resource_id) && a.resource_id === form.resource_id) || (Boolean(form.room) && a.room === form.room);
      return sameDoctor || sameRoom;
    }) ?? null;
  }, [form.scheduled_at, form.duration_minutes, form.doctor_id, form.resource_id, form.room, items, editId]);

  const findNextFreeSlot = () => {
    const base = form.scheduled_at ? new Date(form.scheduled_at) : new Date(date);
    if (!sameDay(base, date)) {
      toast.error(isAr ? "انتقل إلى ذلك اليوم أولًا ثم اضغط أقرب وقت." : "Switch to that day first, then pick the next free slot.");
      return;
    }
    const duration = Number(form.duration_minutes) || 30;
    const busy = items
      .filter((a) => a.id !== editId && a.status !== "cancelled" && a.status !== "no_show")
      .filter((a) => !form.doctor_id || a.doctor_id === form.doctor_id)
      .map((a) => {
        const s = new Date(a.scheduled_at);
        const start = s.getHours() * 60 + s.getMinutes();
        return [start, start + a.duration_minutes] as const;
      });
    const from = Math.max(dayStartHour * 60, Math.ceil((base.getHours() * 60 + base.getMinutes()) / 30) * 30);
    for (let m = from; m + duration <= dayEndHour * 60; m += 30) {
      if (!busy.some(([s, e]) => m < e && m + duration > s)) {
        const slot = new Date(base);
        slot.setHours(Math.floor(m / 60), m % 60, 0, 0);
        setForm((current) => ({ ...current, scheduled_at: localDateTimeInput(slot) }));
        return;
      }
    }
    toast.error(isAr ? "لا يوجد وقت فارغ متبقٍ في هذا اليوم." : "No free slot left in this day.");
  };

  const shiftScheduled = (minutes: number) => {
    const base = form.scheduled_at ? new Date(form.scheduled_at) : new Date(date);
    setForm((current) => ({ ...current, scheduled_at: localDateTimeInput(new Date(base.getTime() + minutes * 60_000)) }));
  };

  const createPatientInline = async () => {
    if (creatingPatientRef.current) return;
    const nameEn = newPatientForm.name_en.trim();
    const nameAr = newPatientForm.name_ar.trim();
    const phone = newPatientForm.phone.trim();
    if (!nameEn && !nameAr) {
      toast.error(isAr ? "اكتب اسم المريض." : "Enter the patient's name.");
      return;
    }
    if (!currentBranchId) {
      toast.error(t("selectBranch"));
      return;
    }
    creatingPatientRef.current = true;
    setCreatingPatient(true);
    try {
      const payload = {
        // The enabled BEFORE INSERT trigger allocates zero under an advisory lock.
        patient_code: 0,
        first_name_en: nameEn || nameAr,
        last_name_en: null,
        first_name_ar: nameAr || nameEn,
        last_name_ar: null,
        name_language: containsArabicScript(nameAr || nameEn) ? "ar" : "en",
        phone: phone || null,
        branch_id: currentBranchId,
        whatsapp_opt_in: false,
      };
      const { data, error } = await supabase.from("patients").insert(payload).select("id").single();
      if (error || !data) {
        const failure = deskFailure(error, lang, isAr ? "تعذر إضافة المريض." : "The patient could not be added.");
        toast.error(failure.title, { description: failure.description });
        return;
      }
      setPatientEcho({ id: data.id, label: nameAr || nameEn });
      setForm((current) => ({ ...current, patient_id: data.id }));
      setNewPatientForm({ name_en: "", name_ar: "", phone: "" });
      setNewPatientOpen(false);
      void patientSearch.reload();
      toast.success(isAr ? "تمت إضافة المريض واختياره للحجز." : "Patient added and selected for this booking.");
    } finally {
      creatingPatientRef.current = false;
      setCreatingPatient(false);
    }
  };

  // Doctor/room scope only: the status cards below report this set, so their
  // numbers survive whichever card the operator selects.
  const scopedItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((a) => {
      if (doctorFilter !== "all" && (a.doctor_id ?? "__none__") !== doctorFilter) return false;
      if (roomFilter !== "all" && (a.room ?? "__none__") !== roomFilter) return false;
      if (needle) {
        const p = a.patients;
        const haystack = `${patientDisplayName(p, "en")} ${patientDisplayName(p, "ar")} ${p?.patient_code ?? ""} ${p?.phone ?? ""}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [items, doctorFilter, roomFilter, query]);

  // Group items by day for week view
  const itemsByDay = useMemo(() => {
    const filtered = scopedItems.filter((a) => matchesStatusFilter(statusFilter, a.status));
    const map: Record<string, Appt[]> = {};
    for (const a of filtered) {
      const k = new Date(a.scheduled_at).toDateString();
      (map[k] ??= []).push(a);
    }
    return map;
  }, [scopedItems, statusFilter]);

  const filteredItems = useMemo(
    () => Object.values(itemsByDay).flat(),
    [itemsByDay]
  );

  const roomBoardColumns = useMemo(() => {
    if (!resources.length) return [];
    const dayItems = itemsByDay[date.toDateString()] ?? [];
    const hasUnassigned = dayItems.some((item) => !resources.some((resource) => resource.id === item.resource_id || (!item.resource_id && (item.room === resource.name_en || item.room === resource.name_ar))));
    return hasUnassigned ? [...resources, { id: "__unassigned__", name_en: "Unassigned", name_ar: "بدون غرفة", capacity: 0, is_active: true }] : resources;
  }, [resources, itemsByDay, date]);

  const roomBoardMatches = (item: Appt, resource: { id: string; name_en: string; name_ar: string }) =>
    item.resource_id === resource.id || (!item.resource_id && (item.room === resource.name_en || item.room === resource.name_ar));

  // Stats for current visible range
  const stats = useMemo(() => {
    const s = { total: scopedItems.length, upcoming: 0, completed: 0, missed: 0 };
    for (const a of scopedItems) {
      if (matchesStatusFilter("upcoming", a.status)) s.upcoming++;
      else if (matchesStatusFilter("completed", a.status)) s.completed++;
      else if (matchesStatusFilter("missed", a.status)) s.missed++;
    }
    return s;
  }, [scopedItems]);

  // Block position for time grid.
  //
  // Bug fix: an appointment scheduled outside the branch's configured
  // working-hours window (dayStartHour..dayEndHour) previously produced a
  // `top` value outside the day column's own bounds -- e.g. a 10:00 AM
  // appointment when the visible grid only covers 3 PM-10 PM computed to
  // `top: -300px`. Since the day column has no fixed/clipped height of its
  // own (its height comes implicitly from the stacked hour rows) and no
  // overflow clipping, that put the absolutely-positioned appointment card
  // outside the grid's visible area entirely -- overlapping whatever UI sits
  // above it (or scrolled out of reach with no way to scroll further up),
  // making the appointment effectively invisible/misplaced even though the
  // underlying scheduled_at was stored correctly. This is a real scenario:
  // walk-ins, emergencies, or manually-created appointments can legitimately
  // fall outside standard business hours.
  //
  // Fix: clamp `top` to the visible grid range [0, gridHeightPx - height],
  // and flag clamped (out-of-hours) appointments with `isOutOfHours` so the
  // caller can render a visual indicator -- the displayed time label itself
  // (via timeStr) is untouched and always reflects the real scheduled_at.
  const blockStyle = (a: Appt, lane = 0, lanes = 1) => {
    const dt = new Date(a.scheduled_at);
    const minutesFromStart = (dt.getHours() - dayStartHour) * 60 + dt.getMinutes();
    const rawTop = (minutesFromStart / 60) * HOUR_HEIGHT;
    const height = Math.max(28, (a.duration_minutes / 60) * HOUR_HEIGHT - 2);
    const gridHeightPx = Math.max(1, dayEndHour - dayStartHour) * HOUR_HEIGHT;
    const top = Math.max(0, Math.min(rawTop, gridHeightPx - height));
    const isOutOfHours = rawTop !== top;
    // Side-by-side lanes when appointments overlap. Small horizontal padding
    // is applied via inline left/right instead of the previous inset-x-1.
    const gap = 2; // px between lanes
    const widthPct = 100 / lanes;
    const leftPct = widthPct * lane;
    return {
      style: {
        top: `${top}px`,
        height: `${height}px`,
        left: `calc(${leftPct}% + ${lane === 0 ? 4 : gap}px)`,
        width: `calc(${widthPct}% - ${lane === 0 || lane === lanes - 1 ? 6 : gap * 2}px)`,
      } as React.CSSProperties,
      isOutOfHours,
    };
  };

  // Assign each appointment to a lane so overlapping events render side-by-side.
  // Returns Map<apptId, {lane, lanes}> where `lanes` = total lanes in the
  // overlap cluster the appt belongs to.
  const layoutDay = (day: Appt[]) => {
    const sorted = [...day].sort(
      (a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
    );
    const out = new Map<string, { lane: number; lanes: number }>();
    let cluster: Appt[] = [];
    let clusterEnd = 0;
    const flush = () => {
      if (!cluster.length) return;
      const lanes: number[] = []; // end-time per lane
      const assigned: Record<string, number> = {};
      for (const a of cluster) {
        const s = new Date(a.scheduled_at).getTime();
        const e = s + a.duration_minutes * 60000;
        let idx = lanes.findIndex((end) => end <= s);
        if (idx === -1) { lanes.push(e); idx = lanes.length - 1; }
        else lanes[idx] = e;
        assigned[a.id] = idx;
      }
      const total = lanes.length;
      for (const a of cluster) out.set(a.id, { lane: assigned[a.id], lanes: total });
      cluster = [];
      clusterEnd = 0;
    };
    for (const a of sorted) {
      const s = new Date(a.scheduled_at).getTime();
      const e = s + a.duration_minutes * 60000;
      if (cluster.length && s >= clusterEnd) flush();
      cluster.push(a);
      clusterEnd = Math.max(clusterEnd, e);
    }
    flush();
    return out;
  };

  const timeStr = (d: Date) => d.toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-US",
    { hour: "2-digit", minute: "2-digit", hour12: true });
  const fullName = (p: NonNullable<Appt["patients"]>) => patientDisplayName(p, lang);
  const appointmentServiceLabel = (a: Appt) => {
    if (a.services) return lang === "ar" ? (a.services.name_ar || a.services.name_en) : (a.services.name_en || a.services.name_ar);
    return a.procedure;
  };

  const renderApptBlock = (a: Appt, lane = 0, lanes = 1) => {
    const { style, isOutOfHours } = blockStyle(a, lane, lanes);
    return (
    <div
      key={a.id}
      id={`appt-${a.id}`}
      className={cn(
        "group absolute rounded-md border border-l-4 text-start overflow-hidden shadow-sm",
        "hover:shadow-md hover:z-20 hover:scale-[1.01] transition-all",
        statusBlock[a.status],
        statusAccent[a.status],
        highlightId === a.id && "ring-2 ring-primary shadow-lg z-20",
        lanes > 1 && "ring-1 ring-background/60",
        // Pinned to the top/bottom edge of the visible grid because its real
        // time falls outside the branch's configured working hours -- the
        // dashed ring calls that out so the pinned position isn't mistaken
        // for the actual appointment time (shown correctly below regardless).
        isOutOfHours && "ring-2 ring-dashed ring-muted-foreground/50",
        // A public booking awaiting staff confirmation must be easy to spot
        // without opening it -- without this ring it renders identically to
        // any other scheduled appointment on the grid.
        a.booking_request_status === "pending" && "ring-2 ring-amber-500 ring-offset-1",
      )}
      style={style}
      title={`${fullName(a.patients!)} · ${timeStr(new Date(a.scheduled_at))}${isOutOfHours ? ` (${lang === "ar" ? "خارج ساعات العمل" : "outside working hours"})` : ""}`}
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); navigate(`/appointments/${a.id}`); }}
        className="block h-full w-full px-2 py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <div className="text-xs font-bold leading-tight truncate">
          {fullName(a.patients!)}
        </div>
        <div className="text-[11px] leading-tight truncate text-muted-foreground">
          {timeStr(new Date(a.scheduled_at))}
          {isOutOfHours && <span className="ms-1" aria-hidden>⚠</span>}
          {a.booking_request_status === "pending" && (
            <span className="ms-1 font-semibold text-amber-600 dark:text-amber-400" title={lang === "ar" ? "طلب حجز في انتظار التأكيد" : "Booking request awaiting confirmation"}>
              {lang === "ar" ? "بانتظار التأكيد" : "Needs confirmation"}
            </span>
          )}
        </div>
        {(appointmentServiceLabel(a) || a.room) && (
          <div className="text-[10px] leading-tight truncate text-muted-foreground/90">
            {appointmentServiceLabel(a) || "—"}{a.room ? ` · ${a.room}` : ""}
          </div>
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            onClick={(e) => e.stopPropagation()}
            aria-label={lang === "ar" ? "إجراءات الموعد" : "Appointment actions"}
            className="absolute end-1 top-1 rounded bg-background/85 p-0.5 text-muted-foreground shadow-sm opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100"
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <Can permission="appointments.edit">
            {a.status === "scheduled" ? (
              <DropdownMenuItem onSelect={() => { void changeStatus(a, "confirmed"); }}>
                <Check className="me-2 size-4" />{lang === "ar" ? "وصل" : "Arrived"}
              </DropdownMenuItem>
            ) : null}
            {a.status === "scheduled" || a.status === "confirmed" ? (
              <DropdownMenuItem onSelect={() => { void changeStatus(a, "in_progress"); }}>
                <ArrowRight className="me-2 size-4" />{lang === "ar" ? "ابدأ" : "Start"}
              </DropdownMenuItem>
            ) : null}
            {a.status === "in_progress" ? (
              <DropdownMenuItem onSelect={() => { void changeStatus(a, "completed"); }}>
                <Check className="me-2 size-4" />{lang === "ar" ? "تم" : "Done"}
              </DropdownMenuItem>
            ) : null}
            {a.status === "scheduled" || a.status === "confirmed" ? (
              <DropdownMenuItem onSelect={() => { void changeStatus(a, "confirmed").then(() => navigate("/queue")); }}>
                <Send className="me-2 size-4" />{lang === "ar" ? "أرسل إلى الطابور" : "Send to queue"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openEdit(a)}>
              <CalendarDays className="me-2 size-4" />{t("edit")}
            </DropdownMenuItem>
          </Can>
          <DropdownMenuItem onSelect={() => navigate(`/patients/${a.patient_id}`)}>
            <History className="me-2 size-4" />{t("openChart")}
          </DropdownMenuItem>
          {a.patients?.phone && (
            <DropdownMenuItem onSelect={() => { window.location.href = `tel:${a.patients?.phone}`; }}>
              <Phone className="me-2 size-4" />{lang === "ar" ? "اتصال" : "Call"}
            </DropdownMenuItem>
          )}
          {a.status !== "cancelled" && a.status !== "completed" && a.status !== "no_show" ? (
            <Can permission="appointments.edit">
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onSelect={() => { void cancelAppointment(a); }}>
                <X className="me-2 size-4" />{t("cancelVisit")}
              </DropdownMenuItem>
            </Can>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    );
  };

  // Month grid (sidebar mini calendar)
  const monthGrid = useMemo(() => {
    const first = startOfMonth(monthCursor);
    const leading = first.getDay();
    const cells: (Date | null)[] = [];
    for (let i = 0; i < leading; i++) cells.push(null);
    const daysIn = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0).getDate();
    for (let d = 1; d <= daysIn; d++) cells.push(new Date(monthCursor.getFullYear(), monthCursor.getMonth(), d));
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [monthCursor]);

  const weekHeader = (d: Date) => d.toLocaleDateString(lang === "ar" ? "ar-EG" : "en-US", { weekday: "short" });

  // Now-line position (only on current day cells)
  const now = new Date();
  const nowTop = ((now.getHours() - dayStartHour) * 60 + now.getMinutes()) / 60 * HOUR_HEIGHT;
  const showNowLine = now.getHours() >= dayStartHour && now.getHours() < dayEndHour;

  // Open today's grid at the current time instead of at the branch's opening hour, so the
  // desk sees the next appointment without scrolling first. Once only; arrows still work.
  useEffect(() => {
    if (didScrollRef.current) return;
    if (view === "month") return;
    if (!sameDay(date, new Date())) return;
    didScrollRef.current = true;
    const el = gridScrollRef.current;
    if (el) el.scrollTop = Math.max(0, nowTop - 96);
  }, [view, date, nowTop]);

  const sidebarContent = (
    <div className="space-y-4">
      <Card className={`p-4 shadow-card ${workStartMin == null || workEndMin == null ? "border-dashed bg-muted/40" : ""}`}>
        {(workStartMin == null || workEndMin == null) && (
          <div className="mb-3 text-[11px] text-muted-foreground text-center leading-snug">
            {lang === "ar" ? "لا توجد ساعات عمل محددة لهذا الفرع" : "No working hours for this branch"}
          </div>
        )}
        <div className="flex items-center justify-between mb-3">
          <button onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1))}
            className="size-7 inline-flex items-center justify-center rounded hover:bg-muted">
            <ChevronLeft className="size-4 rtl:rotate-180" />
          </button>
          <div className="text-sm font-semibold">
            {monthCursor.toLocaleDateString(lang === "ar" ? "ar-EG" : "en-US", { month: "long", year: "numeric" })}
          </div>
          <button onClick={() => setMonthCursor(new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1))}
            className="size-7 inline-flex items-center justify-center rounded hover:bg-muted">
            <ChevronRight className="size-4 rtl:rotate-180" />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-muted-foreground mb-1">
          {(lang === "ar"
            ? ["أحد","اثن","ثلا","أرب","خمي","جمع","سبت"]
            : ["S","M","T","W","T","F","S"]
          ).map((d, i) => <div key={i}>{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {monthGrid.map((d, i) => {
            if (!d) return <div key={i} />;
            const active = sameDay(d, date);
            const today = sameDay(d, new Date());
            const count = monthDots[d.toDateString()] ?? 0;
            return (
              <button key={i} onClick={() => { setDate(d); setMiniOpen(false); }}
                className={`aspect-square rounded-lg relative flex flex-col items-center justify-center
                  ${active ? "gradient-primary text-primary-foreground" : today ? "ring-1 ring-primary text-primary" : "hover:bg-muted"}`}>
                <span className="font-medium">{d.getDate()}</span>
                {count > 0 && (
                  <span className={`absolute bottom-1 size-1 rounded-full ${active ? "bg-primary-foreground" : "bg-primary"}`} />
                )}
              </button>
            );
          })}
        </div>
      </Card>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{t("calendar")}</h1>
          <p className="text-sm text-muted-foreground mt-1 capitalize">{dayLabel}</p>
        </div>
        <div className="flex gap-2 items-center">
          <div className="inline-flex rounded-md border border-border overflow-hidden">
            <button
              onClick={() => setView("day")}
              className={`px-3 h-9 text-sm inline-flex items-center gap-1 ${view === "day" ? "bg-muted" : "hover:bg-muted/50"}`}
            >
              <CalendarDays className="size-4" /> {lang === "ar" ? "يوم" : "Day"}
            </button>
            {!isMobile && (
              <button
                onClick={() => setView("week")}
                className={`px-3 h-9 text-sm inline-flex items-center gap-1 border-s border-border ${view === "week" ? "bg-muted" : "hover:bg-muted/50"}`}
              >
                <LayoutGrid className="size-4" /> {lang === "ar" ? "أسبوع" : "Week"}
              </button>
            )}
            <button
              onClick={() => setView("month")}
              className={`px-3 h-9 text-sm inline-flex items-center gap-1 border-s border-border ${view === "month" ? "bg-muted" : "hover:bg-muted/50"}`}
            >
              <CalendarRange className="size-4" /> {lang === "ar" ? "شهر" : "Month"}
            </button>
          </div>
          {view === "day" && resources.length ? (
            <Button variant={roomBoard ? "default" : "outline"} size="sm" onClick={() => setRoomBoard((value) => !value)} className="gap-1">
              <LayoutGrid className="size-4" />{lang === "ar" ? "جدول الغرف" : "Room board"}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="icon"
            aria-label={lang === "ar" ? "الفترة السابقة" : "Previous period"}
            onClick={() => {
              if (view === "month") setDate(new Date(date.getFullYear(), date.getMonth() - 1, 1));
              else setDate(addDays(date, view === "week" ? -7 : -1));
            }}
          ><ChevronLeft className="size-4 rtl:rotate-180" /></Button>
          <Button variant="outline" size="sm" onClick={() => setDate(startOfDay(new Date()))}>{t("today")}</Button>
          {view !== "month" ? (
            <Button
              variant="outline"
              size="icon"
              aria-label={lang === "ar" ? "الذهاب إلى الوقت الحالي" : "Jump to now"}
              onClick={() => {
                const el = gridScrollRef.current;
                if (el) el.scrollTo({ top: Math.max(0, nowTop - 96), behavior: "smooth" });
              }}
            ><Clock className="size-4" /></Button>
          ) : null}
          <Button
            variant="outline"
            size="icon"
            aria-label={lang === "ar" ? "الفترة التالية" : "Next period"}
            onClick={() => {
              if (view === "month") setDate(new Date(date.getFullYear(), date.getMonth() + 1, 1));
              else setDate(addDays(date, view === "week" ? 7 : 1));
            }}
          ><ChevronRight className="size-4 rtl:rotate-180" /></Button>
          <Popover open={miniOpen} onOpenChange={setMiniOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="icon" aria-label={lang === "ar" ? "التقويم" : "Calendar"}>
                <CalendarDays className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(320px,calc(100vw-1rem))] p-0">
              {sidebarContent}
            </PopoverContent>
          </Popover>
          {/* Escape or a backdrop tap during the save hid the form while the write
              was still landing, so the operator never knew which way it went. */}
          <Dialog open={open} onOpenChange={(o) => { if (!savingRef.current) setOpen(o); }}>
            <DialogTrigger asChild>
              <Button className="gradient-primary text-primary-foreground hidden md:inline-flex" onClick={openNew}><Plus className="me-2 size-4" />{t("newAppointment")}</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg w-[calc(100vw-2rem)] sm:w-full p-5 sm:p-6 max-h-[90dvh] overflow-y-auto">
              <DialogHeader><DialogTitle>{editId ? t("edit") : t("newAppointment")}</DialogTitle></DialogHeader>
              <form onSubmit={handleSave} className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label>{t("patientName")}</Label>
                    <Can permission="patients.create">
                      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setNewPatientOpen(true)}>
                        <Plus className="me-1 size-3.5" />{t("newPatient")}
                      </Button>
                    </Can>
                  </div>
                  <Combobox
                    options={patients.map((p) => ({
                      value: p.id,
                      label: p.label,
                      // Two patients can share a name; the number they were found by is
                      // the one piece of evidence that says which one this is.
                      detail: p.phone ?? undefined,
                    }))}
                    value={form.patient_id}
                    onChange={(next) => {
                      const picked = patients.find((p) => p.id === next);
                      setPatientEcho(picked ? { id: picked.id, label: picked.label } : null);
                      setForm((current) => ({ ...current, patient_id: next, session_package_id: current.patient_id === next ? current.session_package_id : "" }));
                    }}
                    placeholder={lang === "ar" ? "ابحث عن مريض..." : "Search patient..."}
                    searchPlaceholder={pickerCopy.searchPlaceholder}
                    emptyText={patientSearch.failed ? pickerCopy.failed : pickerCopy.empty}
                    searchingText={pickerCopy.searching}
                    hintText={patients.length >= PATIENT_PICKER_LIMIT ? pickerCopy.truncated : undefined}
                    selectedLabel={bookingPatientLabel(form.patient_id)}
                    searching={patientSearch.searching}
                    onSearch={loadPatientOptions}
                  />
                  {form.patient_id && (
                    <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs flex flex-wrap items-center gap-x-4 gap-y-1">
                      {patientCtxLoading || !patientCtx ? (
                        <span className="text-muted-foreground">{lang === "ar" ? "جارٍ تحميل بيانات المريض..." : "Loading patient context..."}</span>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1">
                            <WalletIcon className="size-3.5 text-muted-foreground" />
                            <span className="text-muted-foreground">{lang === "ar" ? "المحفظة:" : "Wallet:"}</span>
                            <span className={`font-medium tabular-nums ${patientCtx.wallet > 0 ? "text-emerald-600" : ""}`}>{formatMoney(patientCtx.wallet, lang)}</span>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <AlertCircle className={`size-3.5 ${patientCtx.outstanding > 0 ? "text-destructive" : "text-muted-foreground"}`} />
                            <span className="text-muted-foreground">{lang === "ar" ? "متبقي:" : "Outstanding:"}</span>
                            <span className={`font-medium tabular-nums ${patientCtx.outstanding > 0 ? "text-destructive" : ""}`}>{formatMoney(patientCtx.outstanding, lang)}</span>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <History className="size-3.5 text-muted-foreground" />
                            <span className="text-muted-foreground">{lang === "ar" ? "آخر زيارة:" : "Last visit:"}</span>
                            <span className="font-medium">{patientCtx.lastVisit ? formatDate(patientCtx.lastVisit, lang) : (lang === "ar" ? "—" : "—")}</span>
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>{lang === "ar" ? "الطبيب" : "Doctor"}</Label>
                    <Combobox
                      value={form.doctor_id}
                      onChange={(v) => setForm({ ...form, doctor_id: v })}
                      options={bookingDoctors.map((d) => ({ value: d.id, label: doctorDisplayName(d, lang) }))}
                      placeholder={lang === "ar" ? "— بدون —" : "— None —"}
                      searchPlaceholder={lang === "ar" ? "ابحث عن طبيب..." : "Search doctor..."}
                      emptyText={form.service_id && serviceDoctors?.length === 0 ? (lang === "ar" ? "لا يوجد طبيب مؤهل لهذه الخدمة" : "No doctor is assigned to this service") : (lang === "ar" ? "لا يوجد أطباء" : "No doctors found")}
                      allowClear
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{t("scheduledAt")}</Label>
                    <Input type="datetime-local" value={form.scheduled_at} onChange={(e) => setForm({ ...form, scheduled_at: e.target.value })} required />
                    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={findNextFreeSlot}>
                      <Clock className="me-1 size-3.5" />{lang === "ar" ? "أقرب وقت فارغ" : "Next free slot"}
                    </Button>
                    {editId ? (
                      <div className="flex flex-wrap gap-1.5">
                        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => shiftScheduled(15)}>+15m</Button>
                        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => shiftScheduled(30)}>+30m</Button>
                        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => shiftScheduled(60)}>+1h</Button>
                        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => shiftScheduled(24 * 60)}>{lang === "ar" ? "غدًا" : "Tomorrow"}</Button>
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>{t("durationMin")}</Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      value={String(form.duration_minutes ?? "")}
                      onChange={(e) => {
                        // Accept Arabic-Indic & Persian digits
                        const ascii = e.target.value
                          .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
                          .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
                          .replace(/[^\d]/g, "");
                        setForm({ ...form, duration_minutes: ascii === "" ? 0 : Number(ascii) });
                      }}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {[15, 30, 45, 60].map((minutes) => (
                        <Button
                          key={minutes}
                          type="button"
                          variant={Number(form.duration_minutes) === minutes ? "default" : "outline"}
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => setForm({ ...form, duration_minutes: minutes })}
                        >
                          {minutes}m
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2">
                    {bookingConflict ? (
                      <p className="text-[11px] leading-4 text-amber-600">
                        {lang === "ar"
                          ? `يتعارض مع ${fullName(bookingConflict.patients!)} في ${timeStr(new Date(bookingConflict.scheduled_at))}.`
                          : `Overlaps ${fullName(bookingConflict.patients!)} at ${timeStr(new Date(bookingConflict.scheduled_at))}.`}
                      </p>
                    ) : null}
                  </div>
                </div>
                <AppointmentSessionPackagePicker
                  lang={lang}
                  branchId={currentBranchId}
                  tenantId={subscription?.tenant_id ?? null}
                  patientId={form.patient_id}
                  value={form.session_package_id}
                  onChange={(packageId) => setForm((current) => ({ ...current, session_package_id: packageId }))}
                  onAvailability={setSessionPackagesAvailable}
                />
                {!editId ? (
                  <Can permission="appointments.create">
                    <GroupedWeeklyBookingSection
                      lang={lang}
                      enabled={groupedEnabled}
                      onEnabledChange={setGroupedEnabled}
                      context={{
                        branchId: currentBranchId,
                        tenantId: subscription?.tenant_id ?? null,
                        patientId: form.patient_id,
                        doctorId: form.doctor_id,
                        doctorLabel: (() => {
                          const doctor = bookingDoctors.find((d) => d.id === form.doctor_id);
                          return doctor ? doctorDisplayName(doctor, lang) : null;
                        })(),
                        serviceId: form.service_id,
                        serviceLabel: (() => {
                          const service = services.find((s) => s.id === form.service_id);
                          return service
                            ? (lang === "ar" ? service.name_ar : service.name_en)
                            : null;
                        })(),
                        procedure: form.procedure,
                        resourceId: form.resource_id,
                        room: form.resource_id
                          ? (resources.find((resource) => resource.id === form.resource_id)?.name_en || form.room)
                          : form.room,
                        durationMinutes: Number(form.duration_minutes) || 30,
                        notes: form.notes,
                        scheduledAt: form.scheduled_at,
                        sessionPackageId: form.session_package_id,
                      }}
                      onSaved={() => {
                        setOpen(false);
                        setEditId(null);
                        setGroupedEnabled(false);
                        clearPatientDeepLink();
                        setPatientEcho(null);
                        setForm({ patient_id: "", doctor_id: "", scheduled_at: "", duration_minutes: 30, service_id: "", procedure: "", room: "", resource_id: "", notes: "", session_package_id: "", status: "scheduled" });
                        load();
                      }}
                    />
                  </Can>
                ) : null}
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => setShowDetails((value) => !value)}>
                  {showDetails ? <ChevronUp className="me-1 size-3.5" /> : <ChevronDown className="me-1 size-3.5" />}
                  {showDetails ? (lang === "ar" ? "تفاصيل أقل" : "Fewer details") : (lang === "ar" ? "المزيد من التفاصيل" : "More details")}
                </Button>
                {showDetails ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-2">
                        <Label>{lang === "ar" ? "الخدمة / نوع الزيارة" : "Service / appointment type"}</Label>
                        <Select
                          value={form.service_id || "__none__"}
                          onValueChange={(v) => {
                            if (v === "__none__") {
                              setForm({ ...form, service_id: "", procedure: "" });
                              return;
                            }
                            const selected = services.find((s) => s.id === v);
                            setForm({
                              ...form,
                              service_id: v,
                              // Keep a snapshot for legacy reports and old rows while
                              // service_id remains the canonical booking relationship.
                              procedure: selected?.name_en || selected?.name_ar || "",
                              duration_minutes: selected?.duration || form.duration_minutes,
                            });
                          }}
                        >
                          <SelectTrigger><SelectValue placeholder={lang === "ar" ? "اختر الخدمة" : "Choose service"} /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">— {lang === "ar" ? "بدون خدمة" : "No service"} —</SelectItem>
                            {services.map((service) => (
                              <SelectItem key={service.id} value={service.id}>
                                {lang === "ar" ? service.name_ar : service.name_en} · {service.duration}m
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[11px] leading-4 text-muted-foreground">
                          {lang === "ar" ? "الإجراءات الطبية التي تم تنفيذها تُسجل داخل السجل الطبي بعد حضور المريض." : "Clinical procedures performed are documented in the medical record after the patient visit."}
                        </p>
                        {form.procedure && !form.service_id ? (
                          <p className="text-[11px] leading-4 text-amber-600">
                            {lang === "ar" ? "هذا موعد قديم يحتوي على إجراء محفوظ؛ اختر خدمة جديدة لتحديثه." : "This legacy appointment has a saved procedure; choose a service to update it."}
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-2">
                        <Label>{t("room")}</Label>
                        {resources.length ? (
                          <Select value={form.resource_id || "__none__"} onValueChange={(value) => {
                            const selected = resources.find((resource) => resource.id === value);
                            setForm({ ...form, resource_id: value === "__none__" ? "" : value, room: selected?.name_en || "" });
                          }}>
                            <SelectTrigger><SelectValue placeholder={lang === "ar" ? "اختر الغرفة" : "Choose room"} /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">— {lang === "ar" ? "بدون غرفة محددة" : "No specific room"} —</SelectItem>
                              {resources.map((resource) => <SelectItem key={resource.id} value={resource.id}>{lang === "ar" ? resource.name_ar : resource.name_en} · {resource.capacity} {lang === "ar" ? "سعة" : "capacity"}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        ) : (
                          <>
                            <Input list="calendar-rooms-list" value={form.room} onChange={(e) => setForm({ ...form, room: e.target.value, resource_id: "" })} maxLength={40} placeholder={t("selectRoom")} />
                            <datalist id="calendar-rooms-list">{rooms.map((r) => <option key={r} value={r} />)}</datalist>
                          </>
                        )}
                        <p className="text-[11px] leading-4 text-muted-foreground">{resources.length ? (lang === "ar" ? "اختيار الغرفة يثبت المورد الذي سيستهلكه الموعد." : "Selecting a room assigns the resource consumed by this appointment.") : (lang === "ar" ? "أضف الغرف من إعدادات المواعيد لتفعيل حساب السعة." : "Add rooms in Appointment Settings to enable capacity-aware booking.")}</p>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label>{t("notes")}</Label>
                      <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={1000} />
                    </div>
                    {editId && (
                      <div className="space-y-2">
                        <Label>{t("status")}</Label>
                        <Select disabled={editingAppointment?.booking_request_status === "pending"} value={form.status} onValueChange={(v) => setForm({ ...form, status: v as Appt["status"] })}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="scheduled">{t("statusScheduled")}</SelectItem>
                            <SelectItem value="confirmed">{t("statusConfirmed")}</SelectItem>
                            <SelectItem value="in_progress">{t("statusInProgress")}</SelectItem>
                            <SelectItem value="completed">{t("statusCompleted")}</SelectItem>
                            <SelectItem value="cancelled">{t("statusCancelled")}</SelectItem>
                            <SelectItem value="no_show">{t("statusNoShow")}</SelectItem>
                            <SelectItem value="departed">{t("statusDeparted")}</SelectItem>
                          </SelectContent>
                        </Select>
                        {editId && editingAppointment ? (
                  <AppointmentSessionPackagePanel
                    lang={lang}
                    appointmentId={editId}
                    status={editingAppointment.status}
                    sessionPackageId={editingAppointment.session_package_id ?? form.session_package_id ?? null}
                    onChanged={() => { void load(); }}
                  />
                ) : null}
                {editingAppointment?.booking_request_status === "pending" ? (
                          <p className="text-xs text-amber-600">
                            {lang === "ar" ? "استخدم زر التأكيد أو الرفض لمعالجة طلب الحجز. لا يمكن تغيير الحالة يدويًا قبل المعالجة." : "Use Confirm or Reject to process this booking request. Manual status changes are disabled until it is processed."}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}
                {editId && editingAppointment?.booking_group_id ? (
                  <Can permission="appointments.edit">
                    <GroupedSeriesPanel
                      lang={lang}
                      branchId={currentBranchId}
                      tenantId={subscription?.tenant_id ?? null}
                      groupId={editingAppointment.booking_group_id}
                      appointmentId={editId}
                      onChanged={() => { void load(); }}
                    />
                  </Can>
                ) : null}
                {editingAppointment?.booking_request_status === "pending" ? (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-3">
                    <div>
                      <div className="font-semibold text-sm">{lang === "ar" ? "طلب حجز في انتظار المراجعة" : "Booking request awaiting review"}</div>
                      {editingAppointment.booking_request_expires_at ? <div className="text-xs text-muted-foreground mt-1">{lang === "ar" ? "تنتهي المهلة: " : "Hold expires: "}{new Date(editingAppointment.booking_request_expires_at).toLocaleString(lang === "ar" ? "ar-EG" : "en-EG")}</div> : null}
                    </div>
                    <Can permission="appointments.edit">
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" className="bg-emerald-600 text-white hover:bg-emerald-700" disabled={actionBusy} onClick={() => confirmBookingRequest(editingAppointment)}>
                          <Check className="size-4 me-1" />{lang === "ar" ? "تأكيد الحجز" : "Confirm booking"}
                        </Button>
                        <Button type="button" variant="destructive" disabled={actionBusy} onClick={() => openRejectDialog(editingAppointment)}>
                          <X className="size-4 me-1" />{lang === "ar" ? "رفض الطلب" : "Reject request"}
                        </Button>
                      </div>
                    </Can>
                  </div>
                ) : null}
                <DialogFooter>
                  <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>{t("cancel")}</Button>
                  <Button type="submit" className="gradient-primary text-primary-foreground" disabled={saving || (!editId && groupedEnabled)}>{t("save")}</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* C3: the patient the link arrived with, stated out loud instead of silently dropped. */}
      {deepLinkPending || deepLinkCopy ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
          {deepLinkPending || !deepLinkCopy ? (
            <span role="status" className="text-sm text-muted-foreground">
              {lang === "ar" ? "جارٍ التحقق من المريض…" : "Checking the patient…"}
            </span>
          ) : (
            <>
              <div className="min-w-0">
                <div className="text-sm font-semibold truncate">{deepLinkCopy.title}</div>
                <div className="text-xs text-muted-foreground">{deepLinkCopy.detail}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant={deepLink?.name ? "default" : "outline"} onClick={openNew}>
                  <Plus className="me-2 size-4" />{deepLinkCopy.action}
                </Button>
                <Button size="icon" variant="ghost" aria-label={deepLinkCopy.dismiss} onClick={clearPatientDeepLink}>
                  <X className="size-4" />
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* Stats strip — each card filters the list to exactly what it counted */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {([
          { key: "all",      label: lang === "ar" ? "إجمالي"  : "Total",     value: stats.total,     cls: "text-foreground" },
          { key: "upcoming", label: lang === "ar" ? "قادمة"   : "Upcoming",  value: stats.upcoming, cls: "text-primary" },
          { key: "completed",label: lang === "ar" ? "مكتمل"   : "Completed", value: stats.completed, cls: "text-emerald-500" },
          { key: "missed",   label: lang === "ar" ? "ملغية"   : "Cancelled", value: stats.missed,   cls: "text-destructive" },
        ] as const).map((s) => {
          const active = statusFilter === s.key;
          return (
            <button
              key={s.key}
              type="button"
              aria-pressed={active}
              onClick={() => setStatusFilter(nextStatusFilter(statusFilter, s.key))}
              className="text-start"
            >
              <Card className={`p-4 shadow-card transition-all hover:shadow-elegant ${active ? "ring-2 ring-primary" : ""}`}>
                <div className="text-xs text-muted-foreground">{s.label}</div>
                <div className={`text-2xl font-bold mt-1 ${s.cls}`}>{s.value}</div>
              </Card>
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <Card className="p-3 shadow-card flex md:flex-wrap items-stretch md:items-center gap-2 overflow-x-auto md:overflow-visible">
        <div className="inline-flex items-center gap-1 text-xs text-muted-foreground me-1 shrink-0">
          <Filter className="size-3.5" /> {lang === "ar" ? "تصفية:" : "Filter:"}
        </div>
        <div className="relative min-w-[180px] flex-1 sm:max-w-xs shrink-0">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={lang === "ar" ? "ابحث عن مريض بالاسم أو الرقم" : "Find a patient by name or number"}
            className="h-10 ps-9 text-sm md:h-9 md:text-xs"
          />
          {query ? (
            <button type="button" onClick={() => setQuery("")} className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label={lang === "ar" ? "مسح البحث" : "Clear search"}>
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        <Select value={doctorFilter} onValueChange={setDoctorFilter}>
          <SelectTrigger className="h-10 md:h-9 w-auto min-w-[140px] text-sm md:text-xs shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{lang === "ar" ? "كل الأطباء" : "All doctors"}</SelectItem>
            {isDoctorUser && user?.id && (
              <SelectItem value={user.id}>{lang === "ar" ? "جدولي" : "My schedule"}</SelectItem>
            )}
            <SelectItem value="__none__">{lang === "ar" ? "بدون طبيب" : "Unassigned"}</SelectItem>
            {doctors.map((d) => <SelectItem key={d.id} value={d.id}>{doctorDisplayName(d, lang)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={roomFilter} onValueChange={setRoomFilter}>
          <SelectTrigger className="h-10 md:h-9 w-auto min-w-[120px] text-sm md:text-xs shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{lang === "ar" ? "كل الغرف" : "All rooms"}</SelectItem>
            <SelectItem value="__none__">{lang === "ar" ? "بدون غرفة" : "No room"}</SelectItem>
            {rooms.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-10 md:h-9 w-auto min-w-[130px] text-sm md:text-xs shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{lang === "ar" ? "كل الحالات" : "All statuses"}</SelectItem>
            {/* The cards filter by these group tokens; without an option here the
                trigger would render blank after a card click. */}
            <SelectItem value="upcoming">{lang === "ar" ? "قادمة (مجدولة + مؤكدة)" : "Upcoming (scheduled + confirmed)"}</SelectItem>
            <SelectItem value="missed">{lang === "ar" ? "ملغية (ملغاة + لم تحضر)" : "Cancelled (cancelled + no-show)"}</SelectItem>
            <SelectItem value="scheduled">{t("statusScheduled")}</SelectItem>
            <SelectItem value="confirmed">{t("statusConfirmed")}</SelectItem>
            <SelectItem value="in_progress">{t("statusInProgress")}</SelectItem>
            <SelectItem value="completed">{t("statusCompleted")}</SelectItem>
            <SelectItem value="cancelled">{t("statusCancelled")}</SelectItem>
            <SelectItem value="no_show">{t("statusNoShow")}</SelectItem>
            <SelectItem value="departed">{t("statusDeparted")}</SelectItem>
          </SelectContent>
        </Select>
        {(doctorFilter !== "all" || roomFilter !== "all" || statusFilter !== "all") && (
          <Button size="sm" variant="ghost" className="h-8 text-xs"
            onClick={() => { setDoctorFilter("all"); setRoomFilter("all"); setStatusFilter("all"); }}>
            <X className="size-3 me-1" />{lang === "ar" ? "مسح" : "Clear"}
          </Button>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4">
        {view === "day" && roomBoard && roomBoardColumns.length ? (
          <Card className="shadow-card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b p-4">
              <div><h2 className="font-bold">{lang === "ar" ? "جدول الغرف اليومي" : "Daily room board"}</h2><p className="text-xs text-muted-foreground">{lang === "ar" ? "كل عمود يمثل غرفة، والإلغاء يحرر السعة تلقائيًا." : "Each column is a room; cancelled appointments release capacity automatically."}</p></div>
              <Badge variant="outline">{roomBoardColumns.length} {lang === "ar" ? "موارد" : "resources"}</Badge>
            </div>
            <div className="overflow-x-auto">
              <div className="min-w-[760px]">
                <div className="grid border-b bg-muted/30" style={{ gridTemplateColumns: `76px repeat(${roomBoardColumns.length}, minmax(180px, 1fr))` }}>
                  <div className="border-e p-3 text-xs font-semibold text-muted-foreground">{lang === "ar" ? "الوقت" : "Time"}</div>
                  {roomBoardColumns.map((resource) => <div key={resource.id} className="border-e p-3 text-sm font-semibold last:border-e-0">{lang === "ar" ? resource.name_ar : resource.name_en}<span className="ms-2 text-xs font-normal text-muted-foreground">{resource.capacity ? `${resource.capacity} ${lang === "ar" ? "سعة" : "capacity"}` : ""}</span></div>)}
                </div>
                {hours.map((hour) => {
                  const hourStart = hour * 60;
                  const hourEnd = hourStart + 60;
                  return <div key={hour} className="grid min-h-[84px] border-b last:border-b-0" style={{ gridTemplateColumns: `76px repeat(${roomBoardColumns.length}, minmax(180px, 1fr))` }}>
                    <div className="border-e p-2 text-end text-xs text-muted-foreground">{new Date(2000, 0, 1, hour).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-US", { hour: "numeric", minute: "2-digit", hour12: true })}</div>
                    {roomBoardColumns.map((resource) => {
                      const roomItems = (itemsByDay[date.toDateString()] ?? []).filter((item) => {
                        const start = new Date(item.scheduled_at);
                        const minute = start.getHours() * 60 + start.getMinutes();
                        const isRoom = resource.id === "__unassigned__" ? !resources.some((candidate) => roomBoardMatches(item, candidate)) : roomBoardMatches(item, resource);
                        return isRoom && minute >= hourStart && minute < hourEnd;
                      });
                      return <div key={resource.id} className="border-e p-2 last:border-e-0"><div className="space-y-1">{roomItems.map((item) => <button key={item.id} type="button" onClick={() => openEdit(item)} className={cn("w-full rounded-md border p-2 text-start text-xs", statusBlock[item.status])}><div className="font-semibold">{timeStr(new Date(item.scheduled_at))} · {fullName(item.patients!)}</div><div className="mt-1 truncate text-muted-foreground">{item.services?.[lang === "ar" ? "name_ar" : "name_en"] || item.procedure || (lang === "ar" ? "موعد" : "Appointment")}</div></button>)}</div></div>;
                    })}
                  </div>;
                })}
              </div>
            </div>
          </Card>
        ) : null}
        {view === "month" ? (
          <Card className="shadow-card p-3">
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-muted-foreground mb-2">
              {(lang === "ar"
                ? ["أحد","إثن","ثلا","أرب","خمي","جمع","سبت"]
                : ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"]
              ).map((d) => <div key={d} className="font-medium">{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {(() => {
                const first = startOfMonth(date);
                const leading = first.getDay();
                const daysIn = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
                const cells: (Date | null)[] = [];
                for (let i = 0; i < leading; i++) cells.push(null);
                for (let d = 1; d <= daysIn; d++) cells.push(new Date(date.getFullYear(), date.getMonth(), d));
                while (cells.length % 7 !== 0) cells.push(null);
                return cells.map((d, i) => {
                  if (!d) return <div key={i} className="aspect-square sm:aspect-auto sm:min-h-[88px]" />;
                  const today = sameDay(d, new Date());
                  const dayItems = itemsByDay[d.toDateString()] ?? [];
                  return (
                    <button
                      key={i}
                      onClick={() => { setDate(d); setView("day"); }}
                      className={`text-start rounded-lg border border-border p-1.5 sm:p-2 hover:bg-muted/40 transition-colors min-h-[64px] sm:min-h-[88px] flex flex-col gap-1 ${today ? "ring-1 ring-primary" : ""}`}
                    >
                      <div className={`text-xs font-semibold ${today ? "text-primary" : ""}`}>{d.getDate()}</div>
                      <div className="flex-1 flex flex-col gap-0.5 overflow-hidden">
                        {dayItems.slice(0, isMobile ? 2 : 3).map((a) => (
                          <div key={a.id} className={`text-[10px] leading-tight truncate rounded px-1 py-0.5 border ${statusBlock[a.status]}`}>
                            {timeStr(new Date(a.scheduled_at))} {fullName(a.patients!)}
                          </div>
                        ))}
                        {dayItems.length > (isMobile ? 2 : 3) && (
                          <div className="text-[10px] text-muted-foreground">+{dayItems.length - (isMobile ? 2 : 3)}</div>
                        )}
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
          </Card>
        ) : (
        /* Time grid */
        <Card className="shadow-card overflow-hidden">
          {view === "week" && (
            <div
              className="grid border-b border-border overflow-x-auto"
              style={{
                gridTemplateColumns: `56px repeat(7, minmax(${isMobile ? "72px" : "0"}, 1fr))`,
                minWidth: isMobile ? "640px" : undefined,
              }}
            >
              <div />
              {weekDays.map((d) => {
                const today = sameDay(d, new Date());
                return (
                  <button key={d.toISOString()} onClick={() => { setDate(d); setView("day"); }}
                    className={`p-2 text-center hover:bg-muted/40 transition-colors ${today ? "bg-primary/5" : ""}`}>
                    <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{weekHeader(d)}</div>
                    <div className={`text-lg font-semibold ${today ? "text-primary" : ""}`}>{d.getDate()}</div>
                    <div className="text-[10px] text-muted-foreground">{(itemsByDay[d.toDateString()] ?? []).length || ""}</div>
                  </button>
                );
              })}
            </div>
          )}

          <div className="overflow-auto" style={{ maxHeight: "70dvh" }} ref={gridScrollRef}>
            {workStartMin == null || workEndMin == null ? (
              <div className="p-12 text-center">
                <Clock className="size-10 mx-auto text-muted-foreground mb-3" />
                <div className="text-base font-medium">
                  {lang === "ar" ? "لا توجد ساعات عمل محددة لهذا الفرع" : "No working hours configured for this branch"}
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {lang === "ar"
                    ? "قم بتحديد ساعات عمل الفرع من الإعدادات لعرض التقويم هنا."
                    : "Set branch working hours in Settings to show the calendar here."}
                </div>
              </div>
            ) : (
            <div
              className="grid relative"
              style={{
                gridTemplateColumns: view === "week"
                  ? `56px repeat(7, minmax(${isMobile ? "72px" : "0"}, 1fr))`
                  : "56px 1fr",
                minWidth: view === "week" && isMobile ? "640px" : undefined,
              }}
            >
              {/* Hour labels column */}
              <div className="border-e border-border bg-muted/20">
                {hours.map((h) => (
                  <div key={h} className="text-[10px] text-muted-foreground text-end pe-2 pt-1" style={{ height: HOUR_HEIGHT }}>
                    {new Date(2000, 0, 1, h).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-US", { hour: "numeric", hour12: true })}
                  </div>
                ))}
                {/* Closing-hour marker — sits flush with the bottom edge of
                    the last row so the branch's end time is visible. */}
                <div className="text-[10px] text-muted-foreground text-end pe-2 -mt-2">
                  {new Date(2000, 0, 1, Math.min(23, endHourLabel), endHourLabel >= 24 ? 59 : 0)
                    .toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-US", { hour: "numeric", hour12: true })}
                </div>
              </div>

              {/* Day columns */}
              {(view === "week" ? weekDays : [date]).map((d) => {
                const dayKey = d.toDateString();
                const dayItems = itemsByDay[dayKey] ?? [];
                const isToday = sameDay(d, new Date());
                const hasHours = workStartMin != null && workEndMin != null;
                const bandTop = hasHours ? ((workStartMin! - dayStartHour * 60) / 60) * HOUR_HEIGHT : 0;
                const bandHeight = hasHours ? ((workEndMin! - workStartMin!) / 60) * HOUR_HEIGHT : 0;
                const isClosed = !workingDays.includes(d.getDay());
                return (
                  <div key={dayKey} className="relative border-e border-border last:border-e-0">
                    {/* Working-hours highlight band (behind everything, non-interactive) */}
                    {hasHours && !isClosed && (
                      <div
                        aria-hidden
                        className="absolute inset-x-0 bg-primary/5 pointer-events-none"
                        style={{ top: bandTop, height: bandHeight }}
                      />
                    )}
                    {/* Hour rows (clickable to create) */}
                    {hours.map((h) => (
                      <button
                        key={h}
                        onClick={() => {
                          const slot = new Date(d); slot.setHours(h, 0, 0, 0);
                          openNewAt(slot);
                        }}
                        className="block w-full border-b border-border/60 hover:bg-primary/5 transition-colors"
                        style={{ height: HOUR_HEIGHT }}
                        aria-label={`${t("createAt")} ${h}:00`}
                      />
                    ))}
                    {/* Now line */}
                    {isToday && showNowLine && (
                      <div className="absolute inset-x-0 z-10 pointer-events-none" style={{ top: nowTop }}>
                        <div className="h-px bg-destructive" />
                        <div className="size-2 -mt-1 ms-0 rounded-full bg-destructive" />
                      </div>
                    )}
                    {/* Appointment blocks (side-by-side when overlapping) */}
                    {(() => {
                      const lanesMap = layoutDay(dayItems);
                      return dayItems.map((a) => {
                        const info = lanesMap.get(a.id) ?? { lane: 0, lanes: 1 };
                        return renderApptBlock(a, info.lane, info.lanes);
                      });
                    })()}
                    {/* Closed-day overlay — subtle muted tint + label; keeps the
                        time grid readable and does not block interaction. */}
                    {isClosed && (
                      <div
                        aria-hidden
                        className="absolute inset-0 pointer-events-none bg-muted/40 backdrop-blur-[0.5px] flex items-start justify-center pt-3"
                        style={{
                          backgroundImage:
                            "repeating-linear-gradient(135deg, hsl(var(--muted-foreground) / 0.06) 0 6px, transparent 6px 12px)",
                        }}
                      >
                        <span className="text-[10px] uppercase tracking-wider text-muted-foreground bg-background/70 border border-border rounded-full px-2 py-0.5">
                          {lang === "ar" ? "مغلق" : "Closed"}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            )}
          </div>

          {filteredItems.length === 0 && (
            <div className="p-6 text-center text-sm text-muted-foreground border-t border-border">
              {t("noAppointments")} — {lang === "ar" ? "اضغط على أي خانة لإنشاء موعد" : "click any slot to create one"}
            </div>
          )}
        </Card>
        )}
      </div>
      {/* Register the caller here, then the same booking dialog continues with them selected. */}
      <Dialog open={newPatientOpen} onOpenChange={(value) => { if (!creatingPatientRef.current) setNewPatientOpen(value); }}>
        <DialogContent className="max-w-md w-[calc(100vw-2rem)] sm:w-full">
          <DialogHeader><DialogTitle>{t("newPatient")}</DialogTitle></DialogHeader>
          <form onSubmit={(event) => { event.preventDefault(); void createPatientInline(); }} className="space-y-3">
            <div className="space-y-1.5">
              <Label>{lang === "ar" ? "الاسم بالإنجليزية" : "Name in English"}</Label>
              <Input dir="ltr" value={newPatientForm.name_en} onChange={(event) => setNewPatientForm((current) => ({ ...current, name_en: event.target.value }))} maxLength={160} placeholder="Mohamed Ibrahim" />
            </div>
            <div className="space-y-1.5">
              <Label>{lang === "ar" ? "الاسم بالعربية" : "Name in Arabic"}</Label>
              <Input value={newPatientForm.name_ar} onChange={(event) => setNewPatientForm((current) => ({ ...current, name_ar: event.target.value }))} maxLength={160} placeholder="محمد إبراهيم" />
            </div>
            <div className="space-y-1.5">
              <Label>{lang === "ar" ? "الهاتف" : "Phone"}</Label>
              <Input dir="ltr" type="tel" value={newPatientForm.phone} onChange={(event) => setNewPatientForm((current) => ({ ...current, phone: event.target.value }))} maxLength={30} />
            </div>
            <p className="text-xs text-muted-foreground">{lang === "ar" ? "سيُضاف المريض إلى الفرع الحالي ويُختار في هذا الحجز." : "The patient is added to the current branch and selected for this booking."}</p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNewPatientOpen(false)} disabled={creatingPatient}>{t("cancel")}</Button>
              <Button type="submit" disabled={creatingPatient}>{creatingPatient ? <Loader2 className="me-2 size-4 animate-spin" /> : <Plus className="me-2 size-4" />}{t("save")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent className="max-w-md w-[calc(100vw-2rem)] sm:w-full">
          <DialogHeader><DialogTitle>{lang === "ar" ? "رفض طلب الحجز" : "Reject booking request"}</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="booking-rejection-reason">{lang === "ar" ? "سبب الرفض" : "Reason for rejection"}</Label>
            <Textarea id="booking-rejection-reason" value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} maxLength={1000} rows={5} placeholder={lang === "ar" ? "اكتب سببًا واضحًا يمكن الرجوع إليه..." : "Write a clear reason for the record..."} />
            <p className="text-xs text-muted-foreground">{lang === "ar" ? "سيتم حفظ السبب في سجل الموعد، ولن يتم إرسال رسالة خارجية تلقائيًا." : "The reason is saved with the appointment; no external message is sent automatically."}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRejectOpen(false)}>{t("cancel")}</Button>
            <Button type="button" variant="destructive" disabled={actionBusy || !rejectReason.trim()} onClick={rejectBookingRequest}>{lang === "ar" ? "تأكيد الرفض" : "Confirm rejection"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Fab ariaLabel={t("newAppointment")} onClick={openNew}>
        <Plus className="size-6" />
      </Fab>
    </div>
  );
}
