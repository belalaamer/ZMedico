import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Package, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatMoney } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import { patientDisplayName } from "@/lib/patientName";
import {
  alertLabel,
  filterPackageAlerts,
  isMissingSessionPackagesError,
  packageAlerts,
  packageDisplayName,
  packageRemaining,
  scopePatientPackages,
  validateDefinitionInput,
  type PackageAlertKind,
  type PatientSessionPackage,
  type SessionPackageConsumption,
  type SessionPackageDefinition,
} from "@/lib/sessionPackages";

// Session packages home: define sellable packages for the branch and see
// internal, display-only alerts (low balance, expiring soon, expired,
// exhausted) with a filter. Nothing is sent anywhere from here: no
// WhatsApp and no external message. Selling happens in the patient file.
// Degrades to a "not set up yet" note while the migration is not applied.

type PatientName = {
  id: string;
  first_name_ar: string | null;
  last_name_ar: string | null;
  first_name_en: string | null;
  last_name_en: string | null;
};

const FILTERS: (PackageAlertKind | "all")[] = ["all", "low_balance", "expiring_soon", "expired", "exhausted"];

export default function SessionPackagesPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [definitions, setDefinitions] = useState<SessionPackageDefinition[]>([]);
  const [packages, setPackages] = useState<PatientSessionPackage[]>([]);
  const [consumptions, setConsumptions] = useState<SessionPackageConsumption[]>([]);
  const [patients, setPatients] = useState<Record<string, PatientName>>({});
  const [filter, setFilter] = useState<PackageAlertKind | "all">("all");

  const [defOpen, setDefOpen] = useState(false);
  const [editing, setEditing] = useState<SessionPackageDefinition | null>(null);
  const [defForm, setDefForm] = useState({ name_ar: "", name_en: "", total_sessions: 6, price: 0, validity_days: 60, is_active: true });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!currentBranchId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const [defsRes, pkgsRes] = await Promise.all([
      (supabase as any)
        .from("session_package_definitions")
        .select("*")
        .eq("branch_id", currentBranchId)
        .order("created_at", { ascending: false }),
      (supabase as any)
        .from("patient_session_packages")
        .select("*")
        .eq("branch_id", currentBranchId)
        .eq("status", "active")
        .order("expires_on", { ascending: true })
        .limit(500),
    ]);

    if (isMissingSessionPackagesError(defsRes.error) || isMissingSessionPackagesError(pkgsRes.error)) {
      setNotSetUp(true);
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    setDefinitions(defsRes.data ?? []);
    const scoped = scopePatientPackages((pkgsRes.data ?? []) as PatientSessionPackage[], {
      tenantId: subscription?.tenant_id ?? null,
      branchId: currentBranchId,
    });
    setPackages(scoped);

    if (scoped.length) {
      const [consRes, patientsRes] = await Promise.all([
        (supabase as any)
          .from("session_package_consumptions")
          .select("*")
          .in("patient_package_id", scoped.map((p) => p.id)),
        (supabase as any)
          .from("patients")
          .select("id,first_name_ar,last_name_ar,first_name_en,last_name_en")
          .in("id", [...new Set(scoped.map((p) => p.patient_id))]),
      ]);
      setConsumptions(consRes.data ?? []);
      const map: Record<string, PatientName> = {};
      (patientsRes.data ?? []).forEach((p: PatientName) => {
        map[p.id] = p;
      });
      setPatients(map);
    } else {
      setConsumptions([]);
      setPatients({});
    }
    setLoading(false);
  }, [currentBranchId, subscription?.tenant_id]);

  useEffect(() => {
    void load();
  }, [load]);

  const today = localDateOnly();
  const alertRows = useMemo(
    () =>
      packages.map((pkg) => {
        const remaining = packageRemaining(pkg, consumptions);
        return { pkg, remaining, alerts: packageAlerts(pkg, remaining, today) };
      }),
    [packages, consumptions, today],
  );
  const visibleAlerts = filterPackageAlerts(alertRows, filter);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0 };
    for (const row of alertRows) {
      if (row.alerts.length) c.all += 1;
      for (const kind of row.alerts) c[kind] = (c[kind] ?? 0) + 1;
    }
    return c;
  }, [alertRows]);

  const openDefinition = (def: SessionPackageDefinition | null) => {
    setEditing(def);
    setDefForm(
      def
        ? {
            name_ar: def.name_ar ?? "",
            name_en: def.name_en ?? "",
            total_sessions: def.total_sessions,
            price: Number(def.price),
            validity_days: def.validity_days,
            is_active: def.is_active,
          }
        : { name_ar: "", name_en: "", total_sessions: 6, price: 0, validity_days: 60, is_active: true },
    );
    setDefOpen(true);
  };

  const saveDefinition = async () => {
    const invalid = validateDefinitionInput({
      nameAr: defForm.name_ar,
      nameEn: defForm.name_en,
      totalSessions: defForm.total_sessions,
      price: defForm.price,
      validityDays: defForm.validity_days,
    });
    if (invalid) {
      toast.error(
        ar
          ? "راجع بيانات الباقة: الاسم وعدد الجلسات (1–200) والسعر ومدة الصلاحية (1–1095 يوم)."
          : "Check the package: name, sessions (1–200), price and validity (1–1095 days).",
      );
      return;
    }
    setSaving(true);
    const { error } = editing
      ? await (supabase as any).rpc("update_session_package_definition", {
          p_definition_id: editing.id,
          p_name_ar: defForm.name_ar || null,
          p_name_en: defForm.name_en || null,
          p_total_sessions: defForm.total_sessions,
          p_price: defForm.price,
          p_validity_days: defForm.validity_days,
          p_is_active: defForm.is_active,
        })
      : await (supabase as any).rpc("create_session_package_definition", {
          p_branch_id: currentBranchId,
          p_name_ar: defForm.name_ar || null,
          p_name_en: defForm.name_en || null,
          p_total_sessions: defForm.total_sessions,
          p_price: defForm.price,
          p_validity_days: defForm.validity_days,
        });
    setSaving(false);
    if (error) {
      const failureMessage = isMissingSessionPackagesError(error)
        ? ar
          ? "باقات الجلسات لسه ما اتفعّلتش على السيستم."
          : "Session packages are not set up yet."
        : ar
          ? "تعذر حفظ الباقة."
          : "Could not save the package.";
      toast.error(failureMessage);
      return;
    }
    toast.success(ar ? "تم حفظ تعريف الباقة" : "Package definition saved");
    setDefOpen(false);
    void load();
  };

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Package className="size-5" />
            {ar ? "باقات الجلسات" : "Session Packages"}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {ar
              ? "تعريف الباقات وتنبيهات داخلية للعرض بس: رصيد قليل، قرب انتهاء، منتهية. مفيش أي إرسال خارجي من هنا."
              : "Package definitions and display-only internal alerts: low balance, expiring soon, expired. Nothing is sent externally from here."}
          </p>
        </div>
        {!notSetUp && (
          <Can permission="invoices.edit">
            <Button className="gradient-primary text-primary-foreground" onClick={() => openDefinition(null)}>
              <Plus className="size-4 me-1" />
              {ar ? "تعريف باقة جديدة" : "Define package"}
            </Button>
          </Can>
        )}
      </div>

      {notSetUp ? (
        <Card className="p-6 text-sm text-muted-foreground">
          {ar
            ? "باقات الجلسات لسه ما اتفعّلتش على السيستم. الحجز وخطط العلاج والفواتير شغالين عادي، والصفحة دي هتشتغل بعد تفعيل الباقات."
            : "Session packages are not set up yet. Booking, treatment plans and invoices keep working; this page activates with the packages."}
        </Card>
      ) : loading ? (
        <Card className="p-6 text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>
      ) : (
        <>
          <section className="space-y-3">
            <h2 className="font-semibold">{ar ? "الباقات المعرّفة للفرع" : "Defined packages for this branch"}</h2>
            {definitions.length === 0 ? (
              <Card className="p-5 text-sm text-muted-foreground">
                {ar
                  ? "مفيش باقات معرّفة لسه. عرّف باقة (اسم وعدد جلسات وسعر ومدة صلاحية) وبعدين بعها من ملف المريض."
                  : "No packages defined yet. Define one (name, sessions, price, validity), then sell it from the patient file."}
              </Card>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {definitions.map((def) => (
                  <Card key={def.id} className="p-4 shadow-card space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold">{packageDisplayName(def, lang)}</span>
                      <Badge variant={def.is_active ? "outline" : "secondary"}>
                        {def.is_active ? (ar ? "نشطة" : "Active") : ar ? "موقوفة" : "Inactive"}
                      </Badge>
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {def.total_sessions} {ar ? "جلسة" : "sessions"} · {formatMoney(def.price, lang)} ·{" "}
                      {ar ? `صلاحية ${def.validity_days} يوم` : `${def.validity_days} days validity`}
                    </div>
                    <Can permission="invoices.edit">
                      <Button size="sm" variant="outline" onClick={() => openDefinition(def)}>
                        <Pencil className="size-4 me-1" />
                        {ar ? "تعديل" : "Edit"}
                      </Button>
                    </Can>
                  </Card>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {ar
                ? "تعديل تعريف الباقة بيأثر على البيع اللي جاي بس؛ الباقات المباعة محتفظة بعدد جلساتها وسعرها وقت البيع."
                : "Editing a definition affects future sales only; sold packages keep their sessions and price from sale time."}
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-semibold flex items-center gap-2">
              <AlertTriangle className="size-4" />
              {ar ? "تنبيهات الباقات (عرض داخلي بس)" : "Package alerts (internal display only)"}
            </h2>
            <div className="flex flex-wrap gap-2">
              {FILTERS.map((kind) => (
                <Button
                  key={kind}
                  size="sm"
                  variant={filter === kind ? "default" : "outline"}
                  onClick={() => setFilter(kind)}
                >
                  {kind === "all" ? (ar ? "الكل" : "All") : alertLabel(kind, lang)} ({counts[kind] ?? 0})
                </Button>
              ))}
            </div>
            {visibleAlerts.length === 0 ? (
              <Card className="p-5 text-sm text-muted-foreground">
                {ar ? "مفيش تنبيهات في التصنيف ده دلوقتي." : "No alerts in this category right now."}
              </Card>
            ) : (
              <Card className="shadow-card overflow-hidden">
                <div className="divide-y divide-border">
                  {visibleAlerts.map(({ pkg, remaining, alerts }) => (
                    <div key={pkg.id} className="flex items-center gap-4 p-4 flex-wrap">
                      <div className="min-w-0 flex-1">
                        <Link to={`/patients/${pkg.patient_id}?tab=financial`} className="font-medium text-primary hover:underline">
                          {patients[pkg.patient_id]
                            ? patientDisplayName(patients[pkg.patient_id], lang)
                            : ar ? "مريض" : "Patient"}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {packageDisplayName(pkg, lang)} · {ar ? "تنتهي" : "expires"} {formatDate(pkg.expires_on, lang)}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {alerts.map((kind) => (
                          <Badge key={kind} variant="destructive">{alertLabel(kind, lang)}</Badge>
                        ))}
                      </div>
                      <div className="text-end">
                        <div className="font-bold tabular-nums">{remaining}</div>
                        <div className="text-xs text-muted-foreground">
                          {ar ? `متبقية من ${pkg.total_sessions}` : `left of ${pkg.total_sessions}`}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </section>
        </>
      )}

      <Dialog open={defOpen} onOpenChange={setDefOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing ? (ar ? "تعديل تعريف الباقة" : "Edit package definition") : ar ? "تعريف باقة جلسات" : "Define session package"}
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "اسم الباقة بالعربي" : "Package name (Arabic)"}</Label>
              <Input dir="auto" value={defForm.name_ar} onChange={(e) => setDefForm({ ...defForm, name_ar: e.target.value })} placeholder={ar ? "مثال: باقة 6 جلسات علاج طبيعي" : "e.g. 6 physio sessions"} />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label>{ar ? "اسم الباقة بالإنجليزي (اختياري)" : "Package name (English, optional)"}</Label>
              <Input dir="auto" value={defForm.name_en} onChange={(e) => setDefForm({ ...defForm, name_en: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "عدد الجلسات" : "Sessions"}</Label>
              <Input type="number" min={1} max={200} value={defForm.total_sessions} onChange={(e) => setDefForm({ ...defForm, total_sessions: Number(e.target.value) })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "السعر" : "Price"}</Label>
              <Input type="number" min={0} value={defForm.price} onChange={(e) => setDefForm({ ...defForm, price: Number(e.target.value) })} />
            </div>
            <div className="space-y-1">
              <Label>{ar ? "مدة الصلاحية (يوم)" : "Validity (days)"}</Label>
              <Input type="number" min={1} max={1095} value={defForm.validity_days} onChange={(e) => setDefForm({ ...defForm, validity_days: Number(e.target.value) })} />
            </div>
            {editing && (
              <div className="flex items-center gap-2 pt-6">
                <Switch checked={defForm.is_active} onCheckedChange={(v) => setDefForm({ ...defForm, is_active: v })} />
                <Label>{ar ? "نشطة للبيع" : "Active for sale"}</Label>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDefOpen(false)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving} onClick={saveDefinition} className="gradient-primary text-primary-foreground">
              {ar ? "حفظ" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
