import { useEffect, useState } from "react";
import SettingsLayout from "./SettingsLayout";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { supabase } from "@/integrations/supabase/client";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";
import { toast } from "sonner";

type CatalogService = { id: string; name_en: string; name_ar: string };

type BookingResource = {
  id?: string;
  branch_id?: string;
  name_en: string;
  name_ar: string;
  resource_type: "room" | "equipment" | "provider";
  capacity: number;
  is_active: boolean;
  display_order: number;
};

const resourceTable = supabase as unknown as {
  from: (table: string) => any;
};

export default function AppointmentSettings() {
  const { t, lang } = useI18n();
  const { branches, currentBranchId } = useBranch();
  const [branchId, setBranchId] = useState(currentBranchId ?? "");
  // RBOOK-01: mirrors appointment_settings.require_confirmation's own
  // database column default (true) for a branch that has no row yet, so
  // this form's displayed toggle matches what public_create_booking_for_tenant
  // actually does for that branch instead of silently showing "off".
  const [f, setF] = useState<any>({
    slot_duration_minutes: 30, buffer_minutes: 0, max_appointments_per_slot: 1,
    allow_online_booking: true, require_confirmation: true, booking_request_hold_minutes: 15, pending_booking_holds_slot: true,
    cancellation_deadline_hours: 24, reminder_hours_before: [24, 2],
    max_future_booking_days: 30, min_advance_booking_hours: 1,
  });
  const [resources, setResources] = useState<BookingResource[]>([]);
  const [catalogServices, setCatalogServices] = useState<CatalogService[]>([]);
  const [resourceServices, setResourceServices] = useState<Record<string, string[]>>({});
  const [newResource, setNewResource] = useState<BookingResource>({
    name_en: "", name_ar: "", resource_type: "room", capacity: 1, is_active: true, display_order: 0,
  });
  const [resourcesLoading, setResourcesLoading] = useState(false);
  // pending_booking_holds_slot ships in a later migration; until the column
  // exists the toggle stays disabled and save() omits the field so existing
  // settings keep saving.
  const [pendingHoldSupported, setPendingHoldSupported] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BookingResource | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!branchId) return;
    supabase.from("appointment_settings").select("*").eq("branch_id", branchId).maybeSingle()
      .then(({ data }) => {
        setPendingHoldSupported(!!data && "pending_booking_holds_slot" in data);
        if (data) setF((current: any) => ({ ...current, ...data }));
      });
    void loadResources(branchId);
    void loadCatalogServices();
  }, [branchId]);

  const loadCatalogServices = async () => {
    const { data, error } = await supabase.from("services").select("id,name_en,name_ar").eq("is_active", true).is("deleted_at", null).order("name_en").limit(200);
    if (error) { toast.error(error.message); return; }
    setCatalogServices((data ?? []) as CatalogService[]);
  };

  const loadResources = async (selectedBranchId = branchId) => {
    if (!selectedBranchId) { setResources([]); setResourceServices({}); return; }
    setResourcesLoading(true);
    const { data, error } = await resourceTable.from("booking_resources")
      .select("id,branch_id,name_en,name_ar,resource_type,capacity,is_active,display_order")
      .eq("branch_id", selectedBranchId)
      .order("display_order", { ascending: true })
      .order("name_en", { ascending: true });
    setResourcesLoading(false);
    if (error) { toast.error(error.message); return; }
    const nextResources = (data ?? []) as BookingResource[];
    setResources(nextResources);
    const { data: mappingData, error: mappingError } = await resourceTable.from("booking_resource_services").select("resource_id,service_id").in("resource_id", nextResources.map((resource) => resource.id));
    if (mappingError && !String(mappingError.message).toLowerCase().includes("does not exist")) { toast.error(mappingError.message); return; }
    const nextMapping: Record<string, string[]> = {};
    (mappingData ?? []).forEach((row: { resource_id: string; service_id: string }) => {
      nextMapping[row.resource_id] = [...(nextMapping[row.resource_id] ?? []), row.service_id];
    });
    setResourceServices(nextMapping);
  };

  const save = async () => {
    if (!branchId) return toast.error(t("branch"));
    const { pending_booking_holds_slot, ...rest } = f;
    const payload = pendingHoldSupported ? { ...rest, pending_booking_holds_slot } : rest;
    const { error } = await supabase.from("appointment_settings").upsert({ ...payload, branch_id: branchId }, { onConflict: "branch_id" });
    if (error) return toast.error(error.message);
    toast.success(t("saved"));
  };

  const saveResource = async (resource: BookingResource) => {
    if (!branchId) return toast.error(t("branch"));
    const nameEn = resource.name_en.trim();
    const nameAr = resource.name_ar.trim();
    if (!nameEn || !nameAr) return toast.error(lang === "ar" ? "اكتب اسم الغرفة بالعربية والإنجليزية" : "Enter the room name in Arabic and English");
    const capacity = Math.max(1, Math.min(100, Number(resource.capacity) || 1));
    const { data: saved, error } = await resourceTable.from("booking_resources").upsert({
      ...resource, id: resource.id, branch_id: branchId, name_en: nameEn, name_ar: nameAr, capacity,
    }).select("id").single();
    if (error) { toast.error(error.message); return; }
    const resourceId = saved?.id ?? resource.id;
    if (resourceId) {
      // zero-rows-ok — this clears the room's old service list before re-inserting
      // the selection, so a room that had no services mapped yet legitimately
      // deletes nothing. The insert below and loadResources() decide what the
      // screen shows; no message counts these rows.
      const { error: deleteMappingError } = await resourceTable.from("booking_resource_services").delete().eq("resource_id", resourceId);
      if (deleteMappingError) { toast.error(deleteMappingError.message); return; }
      const selectedServiceIds = resourceServices[resourceId] ?? [];
      if (selectedServiceIds.length) {
        const { error: insertMappingError } = await resourceTable.from("booking_resource_services").insert(selectedServiceIds.map((serviceId) => ({ resource_id: resourceId, service_id: serviceId, service_kind: "service" })));
        if (insertMappingError) { toast.error(insertMappingError.message); return; }
      }
    }
    toast.success(lang === "ar" ? "تم حفظ المورد" : "Resource saved");
    await loadResources();
  };

  const addResource = async () => {
    await saveResource({ ...newResource, display_order: resources.length });
    setNewResource({ name_en: "", name_ar: "", resource_type: "room", capacity: 1, is_active: true, display_order: resources.length + 1 });
  };

  const toggleResourceService = (resourceId: string, serviceId: string, checked: boolean) => {
    setResourceServices((current) => {
      const selected = new Set(current[resourceId] ?? []);
      if (checked) selected.add(serviceId); else selected.delete(serviceId);
      return { ...current, [resourceId]: Array.from(selected) };
    });
  };

  const deleteResource = async (resource: BookingResource) => {
    if (!resource.id) return;
    setDeleting(true);
    try {
      const { data, error } = await resourceTable.from("booking_resources").delete().eq("id", resource.id).eq("branch_id", branchId).select("id");
      if (error) { toast.error(error.message); return; }
      if (rowsWritten(data) === 0) { toast.error(notConfirmedCopy(lang, "delete")); await loadResources(); return; }
      toast.success(lang === "ar" ? "تم حذف المورد" : "Resource removed");
      await loadResources();
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const updateResource = (id: string, patch: Partial<BookingResource>) => {
    setResources((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item));
  };

  return (
    <SettingsLayout>
      <div className="space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3 bg-background border-b border-border/60 py-3 -mx-1 px-1">
          <h1 className="text-2xl font-bold">{t("appointmentSettings")}</h1>
          <div className="flex items-center gap-2 flex-wrap">
            <Select value={branchId} onValueChange={setBranchId}>
              <SelectTrigger className="w-56"><SelectValue placeholder={t("branch")} /></SelectTrigger>
              <SelectContent>{branches.map(b => <SelectItem key={b.id} value={b.id}>{lang === "ar" ? b.name_ar : b.name_en}</SelectItem>)}</SelectContent>
            </Select>
            <Button className="gradient-primary text-primary-foreground" onClick={save}>{t("save")}</Button>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{lang === "ar" ? "الغرف والموارد وسعة الحجز" : "Rooms, resources & booking capacity"}</CardTitle>
            <CardDescription>
              {lang === "ar"
                ? "أضف كل غرفة مرة واحدة. كل حجز يستهلك خانة واحدة من سعة الغرفة، ويمكن حجز نفس الوقت أكثر من مرة حتى تمتلئ الغرف المتاحة."
                : "Add each room once. Every booking consumes one capacity unit, so the same time can be booked again until all eligible rooms are full."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-4 md:grid-cols-[1fr_1fr_150px_120px_auto] md:items-end">
              <div><Label>{lang === "ar" ? "اسم الغرفة بالإنجليزية" : "Room name in English"}</Label><Input value={newResource.name_en} onChange={(e) => setNewResource({ ...newResource, name_en: e.target.value })} placeholder="Room 1" /></div>
              <div><Label>{lang === "ar" ? "اسم الغرفة بالعربية" : "Room name in Arabic"}</Label><Input value={newResource.name_ar} onChange={(e) => setNewResource({ ...newResource, name_ar: e.target.value })} placeholder="الغرفة 1" /></div>
              <div><Label>{lang === "ar" ? "السعة" : "Capacity"}</Label><Input type="number" min={1} max={100} value={newResource.capacity} onChange={(e) => setNewResource({ ...newResource, capacity: +e.target.value })} /></div>
              <div><Label>{lang === "ar" ? "النوع" : "Type"}</Label><Select value={newResource.resource_type} onValueChange={(value) => setNewResource({ ...newResource, resource_type: value as BookingResource["resource_type"] })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="room">{lang === "ar" ? "غرفة" : "Room"}</SelectItem><SelectItem value="equipment">{lang === "ar" ? "جهاز" : "Equipment"}</SelectItem><SelectItem value="provider">{lang === "ar" ? "مقدم خدمة" : "Provider"}</SelectItem></SelectContent></Select></div>
              <Button onClick={addResource} disabled={!branchId || !newResource.name_en.trim() || !newResource.name_ar.trim()}>{lang === "ar" ? "إضافة" : "Add"}</Button>
            </div>

            {resourcesLoading ? <p className="text-sm text-muted-foreground">{lang === "ar" ? "جارٍ تحميل الموارد…" : "Loading resources…"}</p> : null}
            {!resourcesLoading && !resources.length ? <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">{lang === "ar" ? "لم تتم إضافة غرف بعد. إلى أن تضيف موارد، سيستمر النظام في استخدام سعة الفرع العامة." : "No resources yet. Until you add them, the system will keep using the branch-wide capacity setting."}</p> : null}
            <div className="space-y-3">
              {resources.map((resource) => (
                <div key={resource.id} className="grid grid-cols-1 gap-3 rounded-lg border p-4 md:grid-cols-[1fr_1fr_150px_120px_auto_auto] md:items-end">
                  <div><Label>{lang === "ar" ? "الإنجليزية" : "English"}</Label><Input value={resource.name_en} onChange={(e) => updateResource(resource.id!, { name_en: e.target.value })} /></div>
                  <div><Label>{lang === "ar" ? "العربية" : "Arabic"}</Label><Input value={resource.name_ar} onChange={(e) => updateResource(resource.id!, { name_ar: e.target.value })} /></div>
                  <div><Label>{lang === "ar" ? "السعة" : "Capacity"}</Label><Input type="number" min={1} max={100} value={resource.capacity} onChange={(e) => updateResource(resource.id!, { capacity: +e.target.value })} /></div>
                  <div><Label>{lang === "ar" ? "نشطة" : "Active"}</Label><div className="flex h-10 items-center"><Switch checked={resource.is_active} onCheckedChange={(value) => updateResource(resource.id!, { is_active: value })} /></div></div>
                  <Button variant="outline" onClick={() => saveResource(resource)}>{t("save")}</Button>
                  <Button variant="ghost" className="text-destructive" onClick={() => setDeleteTarget(resource)}>{lang === "ar" ? "حذف" : "Remove"}</Button>
                  <div className="md:col-span-6">
                    <Label>{lang === "ar" ? "الخدمات المسموح بها (اختياري)" : "Allowed services (optional)"}</Label>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {catalogServices.length ? catalogServices.map((service) => {
                        const checked = (resourceServices[resource.id!] ?? []).includes(service.id);
                        return <label key={service.id} className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs"><input type="checkbox" checked={checked} onChange={(event) => toggleResourceService(resource.id!, service.id, event.target.checked)} />{lang === "ar" ? service.name_ar : service.name_en}</label>;
                      }) : <span className="text-xs text-muted-foreground">{lang === "ar" ? "لا توجد خدمات نشطة" : "No active services"}</span>}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{lang === "ar" ? "إذا لم تختر خدمات، تظل الغرفة متاحة لكل الخدمات. عند اختيار خدمة، ستستخدم هذه الخدمة الغرف المحددة لها فقط." : "With no selection, the room remains available for all services. Once a service is selected, it uses only rooms mapped to it."}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {lang === "ar"
                ? "مثال: إذا أضفت 3 غرف بسعة 1، يمكن قبول 3 مرضى في نفس الوقت للخدمة نفسها، ثم يغلق الموعد تلقائيًا عند امتلاء الغرف. لخدمة جماعية، اجعل سعة الغرفة 4 مثلًا، فيصبح الحد 12 مريضًا عبر 3 غرف."
                : "Example: 3 rooms with capacity 1 allow 3 patients at the same time for the same service. For a group service, capacity 4 per room gives up to 12 concurrent patients across 3 rooms."}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{lang === "ar" ? "الوقت وهيكل الفترات" : "Time & Slot Architecture"}</CardTitle>
            <CardDescription>{lang === "ar" ? "طول الفترة، الفواصل، وسعة الحجز الاحتياطية عند عدم استخدام موارد" : "Slot length, buffers, and fallback capacity when no resources are configured."}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div><Label>{t("slotDuration")}</Label><Input type="number" min={5} value={f.slot_duration_minutes} onChange={e => setF({ ...f, slot_duration_minutes: +e.target.value })} /></div>
              <div><Label>{t("bufferMinutes")}</Label><Input type="number" min={0} value={f.buffer_minutes} onChange={e => setF({ ...f, buffer_minutes: +e.target.value })} /></div>
              <div><Label>{t("maxAppointmentsPerSlot")}</Label><Input type="number" min={1} value={f.max_appointments_per_slot} onChange={e => setF({ ...f, max_appointments_per_slot: +e.target.value })} /></div>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{lang === "ar" ? "بعد إضافة غرفة واحدة على الأقل، لن يعتمد الحجز العام على هذا الرقم، بل سيحسب السعة الفعلية للغرف النشطة." : "Once at least one room is added, public booking uses active room capacity instead of this fallback number."}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{lang === "ar" ? "قواعد الحجز والإلغاء" : "Booking & Cancellation Rules"}</CardTitle>
            <CardDescription>{lang === "ar" ? "حدود الحجز المسبق ومهل الإلغاء" : "Advance booking windows and cancellation deadlines."}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div><Label>{t("cancellationDeadlineHours")}</Label><Input type="number" min={0} value={f.cancellation_deadline_hours} onChange={e => setF({ ...f, cancellation_deadline_hours: +e.target.value })} /></div>
              <div><Label>{t("maxFutureBookingDays")}</Label><Input type="number" min={1} value={f.max_future_booking_days} onChange={e => setF({ ...f, max_future_booking_days: +e.target.value })} /></div>
              <div><Label>{t("minAdvanceBookingHours")}</Label><Input type="number" min={0} value={f.min_advance_booking_hours} onChange={e => setF({ ...f, min_advance_booking_hours: +e.target.value })} /></div>
              <div><Label>{lang === "ar" ? "مدة الاحتفاظ بطلب الحجز (دقيقة)" : "Booking request hold (minutes)"}</Label><Input type="number" min={1} max={1440} value={f.booking_request_hold_minutes} onChange={e => setF({ ...f, booking_request_hold_minutes: Math.max(1, Math.min(1440, +e.target.value || 1)) })} /><p className="text-xs text-muted-foreground mt-1">{lang === "ar" ? "تتحرر السعة تلقائيًا عند انتهاء المدة دون تأكيد." : "Capacity is released when the request expires without confirmation."}</p></div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{lang === "ar" ? "الحجز الإلكتروني والتنبيهات" : "Online Booking & Notifications"}</CardTitle>
            <CardDescription>{lang === "ar" ? "التحكم في الحجز الذاتي وإعدادات التذكير" : "Self-service booking controls and reminder cadence."}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="flex items-center justify-between rounded-lg border p-3"><Label>{t("allowOnlineBooking")}</Label><Switch checked={!!f.allow_online_booking} onCheckedChange={v => setF({ ...f, allow_online_booking: v })} /></div>
              <div className="flex items-center justify-between rounded-lg border p-3"><Label>{t("requireConfirmation")}</Label><Switch checked={!!f.require_confirmation} onCheckedChange={v => setF({ ...f, require_confirmation: v })} /></div>
              <div className="flex items-center justify-between rounded-lg border p-3"><Label>{lang === "ar" ? "الطلب المعلّق يحجز الميعاد" : "Pending request holds the slot"}</Label><Switch disabled={!pendingHoldSupported} checked={f.pending_booking_holds_slot !== false} onCheckedChange={v => setF({ ...f, pending_booking_holds_slot: v })} /></div>
              <p className="text-xs leading-5 text-muted-foreground md:col-span-2 lg:col-span-3">{!pendingHoldSupported
                ? (lang === "ar" ? "خيار حجز الميعاد للطلبات المعلقة لسه ما اتفعّلش في قاعدة البيانات." : "The pending-hold option is not activated in the database yet.")
                : f.pending_booking_holds_slot !== false
                  ? (lang === "ar" ? "الطلب المعلّق بيحجز الميعاد لحد ما تنتهي مهلة الاحتفاظ أو الاستقبال يأكد." : "A pending request reserves the slot until its hold expires or staff confirm it.")
                  : (lang === "ar" ? "الطلب المعلّق ما بيحجزش الميعاد ولا بينتهي تلقائيًا: المواعيد تفضل متاحة لحد ما الاستقبال يتواصل ويأكد، وساعتها بس الميعاد يتحجز. كده الحجوزات الوهمية ما تقفلش المواعيد وحجوزات الليل ما تضيعش." : "A pending request holds nothing and never auto-expires: slots stay available until reception contacts the patient and confirms, and only then is the slot taken. Fake requests cannot lock the schedule and night requests are not lost.")}</p>
              <p className="text-xs leading-5 text-muted-foreground md:col-span-2 lg:col-span-3">{lang === "ar" ? "عند التفعيل، تظهر الحجوزات العامة كطلبات معلقة وتحتاج إلى تأكيد من فريق العيادة. عند الإيقاف، يتم تأكيدها تلقائيًا." : "When enabled, public bookings become pending requests that require staff confirmation. When disabled, they are confirmed automatically."}</p>
              <div className="rounded-lg border p-3 space-y-2"><Label>{t("reminderHoursBefore")}</Label><Input value={(f.reminder_hours_before ?? []).join(",")} onChange={e => setF({ ...f, reminder_hours_before: e.target.value.split(",").map(s => +s.trim()).filter(Boolean) })} placeholder="24, 2" /><p className="text-xs text-muted-foreground">{lang === "ar" ? "قيم مفصولة بفواصل" : "Comma-separated hours"}</p></div>
            </div>
          </CardContent>
        </Card>

        <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && !deleting && setDeleteTarget(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{lang === "ar" ? "حذف المورد؟" : "Delete this resource?"}</AlertDialogTitle>
              <AlertDialogDescription>
                {lang === "ar"
                  ? `سيُحذف «${deleteTarget?.name_ar || deleteTarget?.name_en || ""}» نهائياً مع خدماته المرتبطة. المواعيد التي سُجلت فيه تبقى لكنها تفقد تحديد الغرفة، ولا يمكن التراجع.`
                  : `${deleteTarget?.name_en ?? ""} and its service mappings will be deleted permanently. Appointments already booked in it are kept but lose their room assignment. This cannot be undone.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>{t("cancel")}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => deleteTarget && deleteResource(deleteTarget)}
                disabled={deleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {deleting ? (lang === "ar" ? "جارٍ الحذف..." : "Deleting...") : t("delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </SettingsLayout>
  );
}
