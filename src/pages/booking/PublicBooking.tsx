import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Check, ChevronLeft, Clock3, Globe2, MapPin, Phone, ShieldCheck, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/contexts/I18nContext";
import { useTenantBranding } from "@/contexts/TenantBrandingContext";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { getPublicBookingLocator } from "@/lib/publicBookingTenant";
import { getGuestBookingClient } from "@/lib/publicBookingClient";
import { toast } from "sonner";
import { localizedTenantName } from "@/lib/tenantName";
import { captureAdAttribution, getStoredAdAttribution } from "@/lib/adAttribution";
import { nearestBookingDay } from "@/lib/nearestBookingDay";
import { localDateOnly } from "@/lib/localDate";
import { BOOKING_INPUT_LIMITS, buildGuestBookingMetadata, clampUrlValue } from "@/lib/bookingInputLimits";
import { bookingFailureCopy } from "@/lib/bookingFailureCopy";

 type Lang = "ar" | "en";

type Branch = {
  id: string;
  name_en: string;
  name_ar: string;
  address: string | null;
  phone: string | null;
  city: string | null;
  working_hours_start: string | null;
  working_hours_end: string | null;
  working_days: number[] | null;
  max_future_booking_days: number;
  min_advance_booking_hours: number;
  slot_duration_minutes: number;
  require_confirmation: boolean;
};

type BookingOption = {
  id: string;
  name_en: string;
  name_ar: string;
  duration_minutes: number;
  source: "service";
};

type Doctor = {
  id: string;
  full_name: string | null;
  full_name_en: string | null;
  full_name_ar: string | null;
};

type Slot = {
  slot_start: string;
  slot_end: string;
  available: boolean;
};

type BookingResult = {
  booking_reference: string;
  scheduled_at: string;
  status: string;
  service_name_en: string;
  service_name_ar: string;
  branch_name_en: string;
  branch_name_ar: string;
};

type PublicBookingOptions = {
  tenant_id: string;
  tenant_name: string;
  tenant_name_en?: string | null;
  tenant_name_ar?: string | null;
  tenant_slug: string;
  branches: Branch[];
  services: BookingOption[];
  doctors: Doctor[];
};

// A logged-in patient-portal session that clicked "Book new appointment" from
// inside their own portal lands here too (the two share this same booking
// flow). This context, when present, identifies them server-side so the
// resulting appointment is attached to their existing patient record instead
// of asking them to re-type name/phone/email -- which previously risked
// creating a disconnected duplicate patient if anything didn't match exactly.
type PortalBookingContext = {
  tenant_id: string;
  branch_id: string;
  branch_name_en: string | null;
  branch_name_ar: string | null;
  patient_name_en: string | null;
  patient_name_ar: string | null;
  patient_phone: string | null;
};

type RpcError = { message?: string } | null;

function publicRpc<T>(name: string, args?: Record<string, unknown>) {
  const client = supabase as unknown as {
    rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: T | null; error: RpcError }>;
  };
  return client.rpc(name, args);
}

// The same envelope, sent without a session so PostgREST evaluates it as the
// role the public booking RPC is actually granted to. Only for the guest
// create; see getGuestBookingClient().
function guestRpc<T>(name: string, args?: Record<string, unknown>) {
  const client = getGuestBookingClient() as unknown as {
    rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: T | null; error: RpcError }>;
  };
  return client.rpc(name, args);
}

const WEEKDAY_NAMES: Record<Lang, string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  ar: ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"],
};

// Same-day booking is allowed (the actual "how soon" cutoff is enforced by
// the branch's min_advance_booking_hours in public_booking_slots_for_tenant,
// not by the date picker), so the search starts from today (offset 0) and
// lets the slots endpoint naturally hide any time closer than the required
// advance-booking buffer.
function nextBookableDate(branch?: Branch | null) {
  const today = new Date();
  for (let offset = 0; offset <= 14; offset += 1) {
    const candidate = new Date(today);
    candidate.setDate(today.getDate() + offset);
    if (!branch?.working_days?.length || branch.working_days.includes(candidate.getDay())) {
      return localDateOnly(candidate);
    }
  }
  return localDateOnly(today);
}

function displayName(item: { name_en?: string | null; name_ar?: string | null }, lang: Lang) {
  return lang === "ar" ? item.name_ar || item.name_en || "—" : item.name_en || item.name_ar || "—";
}

function doctorName(doctor: Doctor, lang: Lang) {
  if (lang === "ar") return doctor.full_name_ar || doctor.full_name || doctor.full_name_en || "—";
  return doctor.full_name_en || doctor.full_name || doctor.full_name_ar || "—";
}

function formatSlot(iso: string, lang: Lang) {
  return new Date(iso).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-EG", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function formatBookingDate(iso: string, lang: Lang) {
  return new Date(iso).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-EG", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function getInitialDate(branch?: Branch | null) {
  return nextBookableDate(branch);
}

export default function PublicBooking() {
  const { lang, setLang } = useI18n();
  const isArabic = lang === "ar";
  const isArabicRef = useRef(isArabic);
  useEffect(() => { isArabicRef.current = isArabic; }, [isArabic]);
  useEffect(() => { captureAdAttribution(); }, []);
  const { branding, isBrandedTenantHost } = useTenantBranding();
  const [tenantId, setTenantId] = useState<string | null>(null);
  // Start from the Worker-injected clinic identity (present at first paint
  // on a tenant hostname) instead of flashing the platform name until the
  // booking options RPC returns; empty on the platform host until the
  // ?tenant= clinic resolves.
  const [tenantName, setTenantName] = useState(() => branding?.display_name ?? "");
  const [tenantNames, setTenantNames] = useState({ en: "", ar: "" });
  const [branches, setBranches] = useState<Branch[]>([]);
  const [services, setServices] = useState<BookingOption[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState(false);
  const [slotsRetry, setSlotsRetry] = useState(0);
  const [nearestLoading, setNearestLoading] = useState(false);
  const nearestBusy = useRef(false);
  const searchGeneration = useRef(0);
  useEffect(() => {
    searchGeneration.current += 1;
    nearestBusy.current = false;
    setNearestLoading(false);
    return () => { searchGeneration.current += 1; };
  }, [tenantId, branchId, serviceId, doctorId, date, slotsRetry]);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BookingResult | null>(null);
  const [form, setForm] = useState({ fullName: "", phone: "", email: "", complaint: "" });
  // Portal-aware booking: null while checking / not a portal session, an object
  // once a logged-in patient with an active portal account is confirmed.
  const [portalContext, setPortalContext] = useState<PortalBookingContext | null>(null);
  // The same probe, as a promise, so the options loader can wait for it instead
  // of racing it. See the tenant fallback in load().
  const portalProbe = useRef<Promise<PortalBookingContext | null> | null>(null);

  const branch = useMemo(() => branches.find((item) => item.id === branchId) ?? null, [branches, branchId]);
  const service = useMemo(() => services.find((item) => item.id === serviceId) ?? null, [services, serviceId]);

  // Detect an authenticated patient-portal session up front. This never trusts
  // anything from the client for the actual booking (the RPC re-resolves the
  // patient/branch/tenant from auth.uid() itself) -- it only decides whether
  // to render the "book as yourself" UI shortcut instead of the anonymous form.
  useEffect(() => {
    let cancelled = false;
    portalProbe.current = (async () => {
      const { data: userData } = await supabase.auth.getUser();
      if (cancelled || !userData?.user) return null;
      const { data, error } = await publicRpc<PortalBookingContext | null>("patient_portal_booking_context");
      if (cancelled || error || !data) return null;
      setPortalContext(data);
      return data;
    })();
    return () => { cancelled = true; };
  }, []);

  const isPortalPatient = Boolean(portalContext && tenantId && portalContext.tenant_id === tenantId);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoadingOptions(true);
      setOptionsError(null);
      const locator = getPublicBookingLocator(window.location.hostname, window.location.search);
      let resolvedTenantId: string | null = null;
      if (locator.mode === "custom-domain") {
        const resolved = await publicRpc<Array<{ tenant_id?: string | null }>>("resolve_active_tenant_domain", { _hostname: locator.hostname });
        resolvedTenantId = resolved.data?.[0]?.tenant_id ?? null;
        if (resolved.error || !resolvedTenantId) {
          setOptionsError(isArabic ? "رابط الحجز غير مرتبط بعيادة نشطة" : "This booking link is not linked to an active clinic");
          setLoadingOptions(false);
          return;
        }
      } else if (locator.mode === "tenant-query") {
        const resolved = await publicRpc<Array<{ tenant_id?: string | null }>>("public_booking_tenant_by_slug", { p_slug: locator.slug });
        resolvedTenantId = resolved.data?.[0]?.tenant_id ?? null;
        if (resolved.error || !resolvedTenantId) {
          setOptionsError(isArabic ? "العيادة غير موجودة أو اشتراكها منتهٍ" : "The clinic does not exist or its subscription is inactive");
          setLoadingOptions(false);
          return;
        }
      } else {
        // No custom domain and no ?tenant=. A signed-in portal patient still has
        // a tenant, and patient_portal_booking_context derives it from auth.uid()
        // on the server -- which is what lets the portal's "Book new appointment"
        // CTA (a plain /book link) reach their own clinic instead of dead-ending
        // here. Nobody else has a tenant to inherit, so every other visitor still
        // gets the original message.
        const context = await (portalProbe.current ?? Promise.resolve(null));
        if (cancelled) return;
        if (!context?.tenant_id) {
          setOptionsError(isArabic ? "رابط الحجز يحتاج إلى معرف العيادة" : "This booking link needs a clinic identifier");
          setLoadingOptions(false);
          return;
        }
        resolvedTenantId = context.tenant_id;
      }
      const { data, error } = await publicRpc<PublicBookingOptions>("public_booking_options_for_tenant", { p_tenant_id: resolvedTenantId });
      if (cancelled) return;
      if (error || !data) {
        setOptionsError(error?.message || (isArabic ? "تعذر تحميل خيارات الحجز" : "Unable to load booking options"));
        setLoadingOptions(false);
        return;
      }
      setTenantId(data.tenant_id ?? resolvedTenantId);
      setTenantNames({ en: data.tenant_name_en?.trim() || data.tenant_name || "", ar: data.tenant_name_ar?.trim() || data.tenant_name || "" });
      setTenantName(localizedTenantName({ name: data.tenant_name, name_en: data.tenant_name_en, name_ar: data.tenant_name_ar }, isArabic ? "ar" : "en"));
      const nextBranches = (data.branches ?? []) as Branch[];
      const nextServices = (data?.services ?? []) as BookingOption[];
      setBranches(nextBranches);
      setServices(nextServices);
      // Doctors are loaded through the service-aware RPC below; do not render
      // the unfiltered options payload while the selected service is resolving.
      setDoctors([]);
      setBranchId((current) => current || nextBranches[0]?.id || "");
      setServiceId((current) => current || nextServices[0]?.id || "");
      setDate((current) => current || getInitialDate(nextBranches[0]));
      setLoadingOptions(false);
    };
    void load();
    return () => { cancelled = true; };
  }, [isArabic]);

  useEffect(() => {
    if (!tenantNames.en && !tenantNames.ar) return;
    setTenantName(localizedTenantName({ name_en: tenantNames.en, name_ar: tenantNames.ar }, isArabic ? "ar" : "en", branding?.display_name ?? ""));
  }, [isArabic, tenantNames, branding?.display_name]);

  useEffect(() => {
    if (!branch) return;
    setDate((current) => current || getInitialDate(branch));
  }, [branch]);

  // A portal patient always books at the branch their own patient record
  // belongs to -- branches are a strict isolation boundary elsewhere in the
  // product, so cross-branch booking isn't offered here either. Once we know
  // this is a portal session for the tenant the page resolved to, pin the
  // branch and stop deferring to whatever the options payload preselected.
  useEffect(() => {
    if (isPortalPatient && portalContext) {
      setBranchId(portalContext.branch_id);
    }
  }, [isPortalPatient, portalContext]);

  useEffect(() => {
    // A doctor selection belongs to the current branch + catalog item. Clear it
    // immediately so a previous service cannot leak into the next request while
    // the service-aware doctor list is loading.
    setDoctorId("");
    setDoctors([]);
    if (!branchId || !serviceId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await publicRpc<Doctor[]>("list_doctors_for_service", {
        p_branch_id: branchId,
        p_service_id: serviceId,
        p_service_kind: "service",
      });
      if (cancelled) return;
      if (error) {
        setDoctors([]);
        toast.error(error.message || (isArabic ? "تعذر تحميل الأطباء المؤهلين" : "Unable to load eligible doctors"));
        return;
      }
      const eligible = (data ?? []) as Doctor[];
      setDoctors(eligible);
    })();
    return () => { cancelled = true; };
  }, [branchId, serviceId, service?.source]);

  useEffect(() => {
    let cancelled = false;
    const loadSlots = async () => {
      setSlotsError(false);
      if (!branchId || !serviceId || !date) {
        setSlots([]);
        setSlotsLoading(false);
        return;
      }
      if (!tenantId) {
        setSlots([]);
        setSlotsLoading(false);
        return;
      }
      setSlotsLoading(true);
      setSelectedSlot(null);
      try {
        const { data, error } = await publicRpc<Slot[]>("public_booking_slots_for_tenant", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_service_id: serviceId,
        p_date: date,
        p_doctor_id: doctorId || null,
      });
        if (cancelled) return;
        if (error) throw new Error("availability");
        setSlots((data ?? []).filter((slot) => slot.available));
      } catch {
        if (cancelled) return;
        setSlots([]);
        setSlotsError(true);
        console.warn("[PublicBooking] Availability request failed; retry is available.");
      } finally {
        if (!cancelled) setSlotsLoading(false);
      }
    };
    void loadSlots();
    return () => { cancelled = true; };
  }, [tenantId, branchId, serviceId, doctorId, date, slotsRetry]);

  // A slot is ephemeral; if it disappears while the user is on the details
  // step, return to the time picker instead of rendering a null slot.
  useEffect(() => {
    if (step === 3 && !selectedSlot) setStep(2);
  }, [step, selectedSlot]);

  // Same-day booking is allowed; the branch's min_advance_booking_hours
  // setting (enforced by public_booking_slots_for_tenant) is what actually
  // hides same-day slots that are too soon, not this date picker.
  const minDate = localDateOnly(new Date());
  const maxDate = useMemo(() => {
    const days = branch?.max_future_booking_days ?? 30;
    const max = new Date();
    max.setDate(max.getDate() + days);
    return localDateOnly(max);
  }, [branch]);

  const findNearest = async () => {
    if (nearestBusy.current || slotsLoading || !tenantId || !branchId || !serviceId) return;
    nearestBusy.current = true;
    const generation = ++searchGeneration.current;
    setNearestLoading(true);
    try {
      // Bound the search to 14 days and the branch's booking horizon.
      // Eligibility and advance-notice rules remain exclusively server enforced.
      const cairoToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const horizon = new Date(`${cairoToday}T12:00:00Z`);
      horizon.setUTCDate(horizon.getUTCDate() + (branch?.max_future_booking_days ?? 30));
      // Deliberately UTC, not localDateOnly: `horizon` is noon UTC on the *tenant's*
      // calendar day and nearestBookingDay walks UTC day keys from it, so reading this
      // back on the visitor's wall clock would move the booking horizon by a day.
      const found = await nearestBookingDay<Slot>(cairoToday, horizon.toISOString().slice(0, 10), branch?.working_days ?? null, async day => {
        const response = await publicRpc<Slot[]>("public_booking_slots_for_tenant", {
          p_tenant_id: tenantId, p_branch_id: branchId, p_service_id: serviceId,
          p_date: day, p_doctor_id: doctorId || null,
        });
        if (response.error) throw new Error("availability");
        return response.data ?? [];
      }, () => searchGeneration.current === generation);
      if (searchGeneration.current !== generation) return;
      if (found) {
          // Reload the date's current availability; never reserve a stale result.
          setDate(found.day);
          setSlotsError(false);
          setSlots(found.slots);
          setSelectedSlot(null);
          setStep(2);
          toast.success(isArabicRef.current ? "تم العثور على أقرب يوم متاح؛ اختر الوقت للتأكيد." : "Earliest available day found. Select a time to continue.");
          return;
      }
      toast.info(isArabicRef.current ? "لا توجد مواعيد متاحة خلال فترة البحث (حتى ١٤ يومًا). جرّب تاريخًا آخر." : "No availability in the search window (up to 14 days). Try another date.");
    } catch {
      if (searchGeneration.current === generation) toast.error(isArabicRef.current ? "تعذر البحث عن المواعيد. حاول مجددًا." : "Unable to search availability. Please retry.");
    } finally {
      if (searchGeneration.current === generation) {
        nearestBusy.current = false;
        setNearestLoading(false);
      }
    }
  };

  const dateHelp = useMemo(() => {
    if (!date) return "";
    const day = new Date(`${date}T12:00:00`).getDay();
    if (branch?.working_days?.length && !branch.working_days.includes(day)) {
      return isArabic ? "هذا الفرع مغلق في اليوم المختار" : "This branch is closed on the selected day";
    }
    return WEEKDAY_NAMES[lang][day];
  }, [branch, date, isArabic, lang]);

  const setField = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const continueToTime = () => {
    if (!branchId || !serviceId) {
      toast.error(isArabic ? "اختر الفرع والخدمة أولاً" : "Choose a branch and service first");
      return;
    }
    setStep(2);
  };

  const continueToDetails = () => {
    if (!selectedSlot) {
      toast.error(isArabic ? "اختر وقت الموعد أولاً" : "Choose an appointment time first");
      return;
    }
    setStep(3);
  };

  const submitBooking = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedSlot || !branchId || !serviceId) return;
    if (!isPortalPatient && (!form.fullName.trim() || !form.phone.trim())) {
      toast.error(isArabic ? "اكتب الاسم ورقم الهاتف" : "Enter your name and phone number");
      return;
    }
    setSubmitting(true);
    const params = new URLSearchParams(window.location.search);
    if (!tenantId) { setSubmitting(false); return; }

    // A portal patient's booking is always attached to their own existing
    // patient record: the RPC resolves patient/branch/tenant from auth.uid()
    // via patient_portal_accounts, ignoring anything the client sends for
    // identity. This is what actually fixes the duplicate-patient risk --
    // previously this page always called the anonymous RPC below even for a
    // logged-in patient, matching by re-typed phone digits only.
    const { data, error } = isPortalPatient
      ? await publicRpc<BookingResult>("patient_portal_create_booking", {
          p_service_id: serviceId,
          p_slot_start: selectedSlot.slot_start,
          p_doctor_id: doctorId || null,
          p_complaint: form.complaint.trim() || null,
          p_metadata: {
            utm_source: params.get("utm_source"),
            utm_medium: params.get("utm_medium"),
            utm_campaign: params.get("utm_campaign"),
            landing_path: window.location.pathname,
          },
        })
      // The guest branch is sent without a session: on Production this RPC is
      // granted to anon only, so a JWT here would be refused, not trusted more.
      : await guestRpc<BookingResult>("public_create_booking_for_tenant", {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
          p_service_id: serviceId,
          p_slot_start: selectedSlot.slot_start,
          p_full_name: form.fullName.trim(),
          p_phone: form.phone.trim(),
          p_doctor_id: doctorId || null,
          p_email: form.email.trim() || null,
          p_complaint: form.complaint.trim() || null,
          // Every value below is read off the URL, so `maxLength` on a field cannot
          // reach it: a long `utm_source` in a link somebody else built used to
          // raise `invalid_booking_input` and block the patient forever.
          p_source: clampUrlValue(params.get("utm_source"), BOOKING_INPUT_LIMITS.source) || "public_booking",
          p_metadata: buildGuestBookingMetadata({
            utmSource: params.get("utm_source"),
            utmMedium: params.get("utm_medium"),
            utmCampaign: params.get("utm_campaign"),
            landingPath: window.location.pathname,
            attribution: getStoredAdAttribution(),
          }),
        });
    setSubmitting(false);
    if (error) {
      const message = String(error.message || "");
      toast.error(bookingFailureCopy(message, isArabic));
      if (message.includes("slot_unavailable")) {
        setStep(2);
        setSelectedSlot(null);
      }
      return;
    }
    if (data) setResult(data);
  };

  if (result) {
    const statusText = result.status === "confirmed"
      ? (isArabic ? "تم تأكيد الموعد" : "Appointment confirmed")
      : (isArabic ? "تم استلام طلب الحجز" : "Booking request received");
    return (
      <main className="min-h-dvh bg-gradient-to-b from-primary/10 via-background to-background px-4 py-8" dir={isArabic ? "rtl" : "ltr"}>
        <div className="mx-auto flex min-h-[80dvh] max-w-xl items-center justify-center">
          <Card className="w-full overflow-hidden border-primary/20 shadow-xl">
            <div className="bg-primary px-6 py-8 text-primary-foreground">
              <div className="mb-4 inline-flex size-14 items-center justify-center rounded-full bg-primary-foreground/15">
                <Check className="size-8" />
              </div>
                  <p className="text-sm opacity-80">{tenantName}</p>
              <h1 className="mt-1 text-2xl font-bold">{statusText}</h1>
            </div>
            <div className="space-y-5 p-6">
              <div className="rounded-2xl border border-primary/20 bg-primary/5 p-5 text-center">
                <p className="text-sm text-muted-foreground">{isArabic ? "رقم الحجز" : "Booking reference"}</p>
                <p className="mt-1 text-3xl font-black tracking-widest text-primary">{result.booking_reference}</p>
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-3"><CalendarDays className="size-4 text-primary" /><span>{formatBookingDate(result.scheduled_at, lang)}</span></div>
                <div className="flex items-center gap-3"><Clock3 className="size-4 text-primary" /><span>{formatSlot(result.scheduled_at, lang)}</span></div>
                <div className="flex items-center gap-3"><MapPin className="size-4 text-primary" /><span>{displayName({ name_en: result.branch_name_en, name_ar: result.branch_name_ar }, lang)}</span></div>
                <div className="flex items-center gap-3"><ShieldCheck className="size-4 text-primary" /><span>{displayName({ name_en: result.service_name_en, name_ar: result.service_name_ar }, lang)}</span></div>
              </div>
              <p className="rounded-xl bg-muted/60 p-4 text-sm leading-6 text-muted-foreground">
                {result.status === "confirmed"
                  ? (isArabic ? "احتفظ برقم الحجز الخاص بك لأي استفسار مستقبلي." : "Keep your booking reference for any future inquiry.")
                  : (isArabic ? "سيقوم فريق الاستقبال بمراجعة الطلب والتواصل معك لتأكيد الموعد." : "Our reception team will review the request and contact you to confirm the appointment.")}
              </p>
              {isPortalPatient ? (
                <Button className="w-full" onClick={() => window.location.assign("/patient-portal")}>
                  {isArabic ? "الرجوع إلى بوابة المريض" : "Back to patient portal"}
                </Button>
              ) : (
                <Button className="w-full" variant="outline" onClick={() => window.location.reload()}>
                  {isArabic ? "حجز موعد آخر" : "Book another appointment"}
                </Button>
              )}
            </div>
          </Card>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-[radial-gradient(circle_at_top_left,hsl(var(--primary)/0.15),transparent_36%),linear-gradient(180deg,hsl(var(--muted)/0.45),hsl(var(--background)))] px-4 py-6 md:px-8 md:py-10" dir={isArabic ? "rtl" : "ltr"}>
      <div className="mx-auto max-w-5xl">
        {/* The language button is `shrink-0`, so an unwrapping row lets any font
            wider than Inter push it past the screen: CI measured it at 320 px
            before the web font swapped in, and the header spilled 25 px. */}
        <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/20 bg-background/80 px-3 py-1 text-xs font-semibold text-primary shadow-sm">
              <ShieldCheck className="size-3.5" />
              {isArabic ? "حجز آمن ومباشر" : "Secure direct booking"}
            </div>
            <div className="flex items-center gap-3">
              {branding?.logo_url ? (
                <img src={branding.logo_url} alt={tenantName || branding.display_name} className="h-12 w-auto max-w-40 object-contain" />
              ) : null}
              <p className="text-sm font-semibold text-primary">{tenantName || branding?.display_name || ""}</p>
            </div>
            <h1 className="mt-1 text-3xl font-black tracking-tight md:text-5xl">
              {isArabic ? "احجز موعدك بسهولة" : "Book your appointment"}
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground md:text-base">
              {isArabic ? "اختر الفرع والخدمة والوقت المناسب، وسيتولى فريقنا باقي الخطوات." : "Choose your branch, service, and preferred time. Our team will take care of the rest."}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setLang(isArabic ? "en" : "ar")} className="shrink-0 gap-2">
            <Globe2 className="size-4" />{isArabic ? "English" : "العربية"}
          </Button>
        </header>

        {optionsError ? (
          <Card className="mx-auto max-w-xl border-destructive/30 bg-destructive/5 p-6 text-center">
            <h2 className="text-lg font-bold text-foreground">{isArabic ? "رابط الحجز غير مكتمل" : "This booking link is incomplete"}</h2>
            <p className="mt-2 text-sm leading-6 text-destructive">{optionsError}</p>
            <p className="mt-3 text-sm text-muted-foreground">{isArabic ? "افتح رابط العيادة الصحيح أو تواصل مع العيادة للحصول على رابط الحجز." : "Open your clinic's booking link or contact the clinic for the correct link."}</p>
            <Button asChild className="mt-5"><a href="/">{isBrandedTenantHost
              ? (isArabic ? `العودة إلى ${tenantName || branding?.display_name || "العيادة"}` : `Back to ${tenantName || branding?.display_name || "the clinic"}`)
              : (isArabic ? "العودة إلى ZMedico" : "Back to ZMedico")}</a></Button>
          </Card>
        ) : (
        <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
          <Card className="overflow-hidden border-primary/10 shadow-lg">
            {/*
              A phone does not have room for three step labels and a slash each on one
              line: at 320px the old row broke "Branch & service" across three lines and
              the badges drifted onto separate baselines (measured in a browser, not
              inferred — nothing was clipped, it just stopped reading as steps). Each
              badge+label pair is therefore one unbreakable group, no label may wrap
              mid-phrase, and below `sm` the slashes go: they carry no information the
              numbered badges do not, and an orphaned "/" at a line end is the thing
              that makes a wrapped list look broken. Desktop (>=640px) renders exactly
              what it did before.
            */}
            <div
              data-booking-steps
              className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b bg-background/80 px-5 py-4 text-sm font-semibold"
            >
              <span className="flex shrink-0 items-center gap-2">
                <span className={cn("flex size-8 items-center justify-center rounded-full", step >= 1 ? "bg-primary text-primary-foreground" : "bg-muted")}>1</span>
                <span data-booking-step-label className={cn("whitespace-nowrap", step >= 1 ? "text-foreground" : "text-muted-foreground")}>{isArabic ? "الفرع والخدمة" : "Branch & service"}</span>
              </span>
              <span className="mx-1 hidden text-muted-foreground sm:inline">/</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className={cn("flex size-8 items-center justify-center rounded-full", step >= 2 ? "bg-primary text-primary-foreground" : "bg-muted")}>2</span>
                <span data-booking-step-label className={cn("whitespace-nowrap", step >= 2 ? "text-foreground" : "text-muted-foreground")}>{isArabic ? "الوقت" : "Time"}</span>
              </span>
              <span className="mx-1 hidden text-muted-foreground sm:inline">/</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className={cn("flex size-8 items-center justify-center rounded-full", step >= 3 ? "bg-primary text-primary-foreground" : "bg-muted")}>3</span>
                <span data-booking-step-label className={cn("whitespace-nowrap", step >= 3 ? "text-foreground" : "text-muted-foreground")}>{isArabic ? (isPortalPatient ? "تأكيد الحجز" : "بياناتك") : (isPortalPatient ? "Confirm" : "Your details")}</span>
              </span>
            </div>

            <div className="space-y-6 p-5 md:p-7">
              {loadingOptions ? (
                <div className="space-y-4 py-10 text-center text-sm text-muted-foreground">{isArabic ? "جارٍ تحميل خيارات الحجز…" : "Loading booking options…"}</div>
              ) : (
                <>
                  {step === 1 ? (
                    <section className="space-y-5" aria-labelledby="booking-step-one">
                      <div>
                        <h2 id="booking-step-one" className="text-xl font-bold">{isArabic ? "ابدأ باختيار الخدمة" : "Start with a service"}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">{isArabic ? "اختر الفرع والخدمة والتاريخ، ثم سنعرض الأطباء والمواعيد المؤهلين فقط." : "Choose a branch, service, and date. We will then show only eligible doctors and times."}</p>
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        {isPortalPatient ? (
                          // A portal patient's branch is fixed to their own patient
                          // record's branch (see the pin effect above) -- never a
                          // dropdown, same treatment as the single-branch case below.
                          <div className="space-y-2">
                            <Label>{isArabic ? "الفرع" : "Branch"}</Label>
                            <div className="flex h-10 items-center rounded-md border border-input bg-muted/40 px-3 text-sm text-muted-foreground">
                              <MapPin className="me-2 size-3.5 shrink-0" />
                              {displayName({ name_en: portalContext?.branch_name_en, name_ar: portalContext?.branch_name_ar }, lang)}
                            </div>
                          </div>
                        ) : branches.length > 1 ? (
                          <div className="space-y-2">
                            <Label htmlFor="booking-branch">{isArabic ? "الفرع" : "Branch"}</Label>
                            <select id="booking-branch" value={branchId} onChange={(event) => setBranchId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none ring-offset-background focus:ring-2 focus:ring-ring">
                              <option value="">{isArabic ? "اختر الفرع" : "Choose branch"}</option>
                              {branches.map((item) => <option key={item.id} value={item.id}>{displayName(item, lang)}</option>)}
                            </select>
                            {branch?.address ? <p className="flex items-start gap-1 text-xs text-muted-foreground"><MapPin className="mt-0.5 size-3 shrink-0" />{branch.address}</p> : null}
                          </div>
                        ) : branches.length === 1 ? (
                          // A single-branch workspace has nothing to choose between, so the
                          // field is pinned to that branch instead of showing a one-item dropdown.
                          <div className="space-y-2">
                            <Label>{isArabic ? "الفرع" : "Branch"}</Label>
                            <div className="flex h-10 items-center rounded-md border border-input bg-muted/40 px-3 text-sm text-muted-foreground">
                              <MapPin className="me-2 size-3.5 shrink-0" />
                              {displayName(branches[0], lang)}
                            </div>
                            {branch?.address ? <p className="flex items-start gap-1 text-xs text-muted-foreground"><MapPin className="mt-0.5 size-3 shrink-0" />{branch.address}</p> : null}
                          </div>
                        ) : null}
                        <div className="space-y-2">
                          <Label htmlFor="booking-service">{isArabic ? "الخدمة" : "Service"}</Label>
                          <select id="booking-service" value={serviceId} onChange={(event) => setServiceId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none ring-offset-background focus:ring-2 focus:ring-ring">
                            <option value="">{isArabic ? "اختر الخدمة" : "Choose service"}</option>
                            {services.map((item) => <option key={`${item.source}-${item.id}`} value={item.id}>{displayName(item, lang)}</option>)}
                          </select>
                          {!services.length ? <p className="text-xs text-amber-600">{isArabic ? "لم تُضف خدمات للحجز الإلكتروني بعد." : "No online services are configured yet."}</p> : null}
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="booking-date">{isArabic ? "التاريخ" : "Date"}</Label>
                        <Input id="booking-date" type="date" min={minDate} max={maxDate} value={date} onChange={(event) => setDate(event.target.value)} />
                        <p className="text-xs text-muted-foreground">{dateHelp || (isArabic ? "اختر يومًا مناسبًا" : "Choose a suitable day")}</p>
                      </div>
                      <Button className="w-full" onClick={continueToTime} disabled={!branchId || !serviceId}>{isArabic ? "عرض المواعيد المتاحة" : "Show available times"}</Button>
                    </section>
                  ) : null}

                  {step === 2 ? (
                    <section className="space-y-5" aria-labelledby="booking-step-two">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 id="booking-step-two" className="text-xl font-bold">{isArabic ? "اختر الوقت المناسب" : "Choose a convenient time"}</h2>
                          <p className="mt-1 text-sm text-muted-foreground">{dateHelp} · {displayName(branch ?? {}, lang)} · {displayName(service ?? {}, lang)}</p>
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => setStep(1)} className="gap-1"><ChevronLeft className="size-4 rtl:rotate-180" />{isArabic ? "تعديل" : "Edit"}</Button>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="booking-doctor">{isArabic ? "الطبيب (اختياري)" : "Doctor (optional)"}</Label>
                        <select id="booking-doctor" value={doctorId} onChange={(event) => setDoctorId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none ring-offset-background focus:ring-2 focus:ring-ring">
                          <option value="">{isArabic ? "أي طبيب متاح" : "Any available doctor"}</option>
                          {doctors.map((item) => <option key={item.id} value={item.id}>{doctorName(item, lang)}</option>)}
                        </select>
                        {doctors.length > 0 ? <p className="text-xs text-muted-foreground">{isArabic ? `تم العثور على ${doctors.length} طبيب مؤهل لهذه الخدمة.` : `${doctors.length} eligible doctor${doctors.length === 1 ? "" : "s"} found for this service.`}</p> : <p className="text-xs text-muted-foreground">{isArabic ? "لا يوجد تخصيص محدد لطبيب؛ سيبحث النظام عن طبيب متاح." : "No specific doctor assignment is configured; the system will find an available doctor."}</p>}
                      </div>
                      {/* The shared Button base sets whitespace-nowrap, and this is the
                          longest label on the screen: at 320 px English the one-line
                          box measured 289 px wide inside a 246 px content column, so it
                          crossed its own card and ran 6 px off the device (measured in a
                          browser). Wrapping costs nothing on desktop, where the label
                          already fits one line, and min-h keeps the 40 px height it had. */}
                      <Button type="button" variant="outline" disabled={nearestLoading || slotsLoading} onClick={() => void findNearest()} className="h-auto min-h-[40px] whitespace-normal text-center">{nearestLoading ? (isArabic ? "جارٍ البحث…" : "Searching…") : (isArabic ? "أقرب موعد متاح خلال ١٤ يومًا" : "Find earliest availability within 14 days")}</Button>
                      {slotsLoading ? <div className="py-10 text-center text-sm text-muted-foreground">{isArabic ? "جارٍ البحث عن المواعيد…" : "Finding available times…"}</div> : null}
                      {!slotsLoading && slotsError ? <div role="alert" className="rounded-2xl border border-destructive/40 p-5 space-y-3 text-sm"><p>{isArabic ? "تعذر تحميل المواعيد. تحقق من الاتصال وحاول مجددًا." : "Unable to load availability. Check your connection and retry."}</p><Button type="button" variant="outline" onClick={() => setSlotsRetry(value => value + 1)}>{isArabic ? "إعادة المحاولة" : "Retry"}</Button></div> : null}
                      {!slotsLoading && !slotsError && !slots.length ? <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">{isArabic ? "لا توجد مواعيد متاحة لهذا اليوم. اختر تاريخًا آخر." : "No available times for this day. Please choose another date."}</div> : null}
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {slots.map((slot) => <button type="button" key={slot.slot_start} onClick={() => setSelectedSlot(slot)} className={cn("rounded-xl border px-3 py-3 text-sm font-semibold transition-colors", selectedSlot?.slot_start === slot.slot_start ? "border-primary bg-primary text-primary-foreground shadow-md" : "bg-background hover:border-primary hover:bg-primary/5")}>{formatSlot(slot.slot_start, lang)}</button>)}
                      </div>
                      <Button className="w-full" onClick={continueToDetails} disabled={!selectedSlot || nearestLoading || slotsLoading}>{isArabic ? "متابعة البيانات" : "Continue with details"}</Button>
                    </section>
                  ) : null}

                  {step === 3 && selectedSlot ? (
                    <form className="space-y-5" onSubmit={submitBooking} aria-labelledby="booking-step-three">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 id="booking-step-three" className="text-xl font-bold">{isArabic ? (isPortalPatient ? "تأكيد الحجز" : "أكمل بيانات الحجز") : (isPortalPatient ? "Confirm your booking" : "Complete your booking")}</h2>
                          <p className="mt-1 text-sm text-muted-foreground">{formatBookingDate(selectedSlot!.slot_start, lang)} · {formatSlot(selectedSlot!.slot_start, lang)}</p>
                        </div>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setStep(2)} className="gap-1"><ChevronLeft className="size-4 rtl:rotate-180" />{isArabic ? "رجوع" : "Back"}</Button>
                      </div>
                      {isPortalPatient ? (
                        // Booking as an already-identified patient: no name/phone/email
                        // re-entry, just a read-only confirmation of who this booking
                        // will be attached to (their own existing patient record).
                        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                          <p className="flex items-center gap-2 text-sm font-semibold"><UserRound className="size-4 text-primary" />{isArabic ? "الحجز باسم" : "Booking as"}</p>
                          <p className="mt-1 text-sm">{isArabic ? (portalContext?.patient_name_ar || portalContext?.patient_name_en) : (portalContext?.patient_name_en || portalContext?.patient_name_ar)}</p>
                          {portalContext?.patient_phone ? <p className="mt-0.5 text-xs text-muted-foreground">{portalContext.patient_phone}</p> : null}
                        </div>
                      ) : (
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div className="space-y-2"><Label htmlFor="booking-name">{isArabic ? "الاسم بالكامل" : "Full name"}</Label><div className="relative"><UserRound className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" /><Input id="booking-name" className="ps-9" value={form.fullName} onChange={(event) => setField("fullName", event.target.value)} maxLength={BOOKING_INPUT_LIMITS.fullName} autoComplete="name" required /></div></div>
                          <div className="space-y-2"><Label htmlFor="booking-phone">{isArabic ? "رقم الهاتف" : "Mobile number"}</Label><div className="relative"><Phone className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" /><Input id="booking-phone" className="ps-9" value={form.phone} onChange={(event) => setField("phone", event.target.value)} maxLength={BOOKING_INPUT_LIMITS.phone} placeholder="01xxxxxxxxx" autoComplete="tel" inputMode="tel" required /></div></div>
                        </div>
                      )}
                      {!isPortalPatient ? (
                        <div className="space-y-2"><Label htmlFor="booking-email">{isArabic ? "البريد الإلكتروني (اختياري)" : "Email (optional)"}</Label><Input id="booking-email" type="email" value={form.email} onChange={(event) => setField("email", event.target.value)} maxLength={BOOKING_INPUT_LIMITS.email} autoComplete="email" /></div>
                      ) : null}
                      {/* Capped only on the guest path: `patient_portal_create_booking`
                          raises no length error at all, so a cap there would refuse a
                          reason that books successfully today. */}
                      <div className="space-y-2"><Label htmlFor="booking-complaint">{isArabic ? "سبب الزيارة باختصار (اختياري)" : "Short reason for visit (optional)"}</Label><Textarea id="booking-complaint" value={form.complaint} onChange={(event) => setField("complaint", event.target.value)} maxLength={isPortalPatient ? undefined : BOOKING_INPUT_LIMITS.complaint} rows={3} /></div>
                      <div className="rounded-xl bg-muted/60 p-4 text-xs leading-5 text-muted-foreground"><ShieldCheck className="mb-1 inline-block size-4 text-primary" /> {isArabic ? "نستخدم بياناتك لتنسيق الموعد والتواصل بشأنه فقط." : "We use your details only to coordinate and communicate about this appointment."}</div>
                      <Button type="submit" className="w-full" disabled={submitting}>{submitting ? (isArabic ? "جارٍ تأكيد الحجز…" : "Confirming booking…") : (isArabic ? "تأكيد الحجز" : "Confirm booking")}</Button>
                    </form>
                  ) : null}
                </>
              )}
            </div>
          </Card>

          <aside className="space-y-4">
            <Card className="border-primary/10 bg-background/85 p-5 shadow-lg">
              <div className="mb-4 flex items-center gap-3"><div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><CalendarDays className="size-5" /></div><div><h2 className="font-bold">{isArabic ? "ملخص الحجز" : "Booking summary"}</h2><p className="text-xs text-muted-foreground">{isArabic ? "سيظهر هنا بعد الاختيار" : "Updates as you choose"}</p></div></div>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">{isArabic ? "الفرع" : "Branch"}</span><span className="text-end font-medium">{isPortalPatient ? displayName({ name_en: portalContext?.branch_name_en, name_ar: portalContext?.branch_name_ar }, lang) : (branch ? displayName(branch, lang) : "—")}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">{isArabic ? "الخدمة" : "Service"}</span><span className="text-end font-medium">{service ? displayName(service, lang) : "—"}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">{isArabic ? "الطبيب" : "Doctor"}</span><span className="text-end font-medium">{doctorId ? doctorName(doctors.find((item) => item.id === doctorId) ?? { id: doctorId, full_name: null, full_name_en: null, full_name_ar: null }, lang) : (isArabic ? "سيختاره النظام" : "Selected automatically")}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">{isArabic ? "التاريخ" : "Date"}</span><span className="text-end font-medium">{date ? new Date(`${date}T12:00:00`).toLocaleDateString(isArabic ? "ar-EG" : "en-EG") : "—"}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">{isArabic ? "الوقت" : "Time"}</span><span className="text-end font-medium">{selectedSlot ? formatSlot(selectedSlot.slot_start, lang) : "—"}</span></div>
              </div>
            </Card>
            <Card className="border-primary/10 bg-primary/5 p-5">
              <h2 className="font-bold">{isArabic ? "قبل الحجز" : "Before you book"}</h2>
              <ul className="mt-3 space-y-3 text-sm leading-5 text-muted-foreground">
                <li className="flex gap-2"><Clock3 className="mt-0.5 size-4 shrink-0 text-primary" />{isArabic ? "احضر قبل الموعد بعشر دقائق." : "Please arrive 10 minutes before your appointment."}</li>
                <li className="flex gap-2"><Phone className="mt-0.5 size-4 shrink-0 text-primary" />{isArabic ? "قد يتواصل معك الاستقبال لتأكيد بعض التفاصيل." : "Reception may contact you to confirm details."}</li>
                <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />{isArabic ? "لا نطلب بيانات طبية حساسة في نموذج الحجز." : "We do not request sensitive medical information in this form."}</li>
              </ul>
            </Card>
          </aside>
        </div>
        )}
        <footer className="mt-8 text-center text-xs text-muted-foreground">{isArabic ? `${tenantName} · حجز المواعيد` : `${tenantName} · Appointment booking`}</footer>
      </div>
    </main>
  );
}
