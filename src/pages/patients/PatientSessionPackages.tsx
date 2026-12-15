import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CalendarClock, Package, Plus, Receipt, RotateCcw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import {
  alertLabel,
  daysUntilExpiry,
  isMissingSessionPackagesError,
  packageAlerts,
  packageDerivedStatus,
  packageDisplayName,
  packageRemaining,
  packageUsed,
  scopePatientPackages,
  type PatientSessionPackage,
  type SessionPackageConsumption,
  type SessionPackageDefinition,
} from "@/lib/sessionPackages";

// Session packages in the patient file: balance, expiry, internal alerts,
// the auditable consumption ledger, selling a package, documented
// reversal and documented cancellation. Consumption itself is automatic
// in the database when a linked session is completed; this screen never
// deducts by hand. Billing is link/display only: selling never creates
// or edits an invoice. Degrades to a "not set up yet" note while the
// migration is not applied.

type PlanOption = { id: string; name_ar: string | null; name_en: string | null; status: string };
type InvoiceOption = { id: string; invoice_number: string | null; total: number; branch_id?: string | null; status?: string | null };

const KIND_LABEL: Record<string, { ar: string; en: string }> = {
  consumption: { ar: "استهلاك جلسة منفذة", en: "Completed session" },
  no_show_charge: { ar: "خصم عدم حضور موثق", en: "Documented no-show charge" },
  uncovered_completion: { ar: "جلسة منفذة بدون رصيد يغطيها", en: "Completed without cover" },
  reversal: { ar: "تراجع موثق", en: "Documented reversal" },
};

export default function PatientSessionPackages({ patientId, invoices: patientInvoices = [] }: { patientId: string; invoices?: InvoiceOption[] }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [definitions, setDefinitions] = useState<SessionPackageDefinition[]>([]);
  const [packages, setPackages] = useState<PatientSessionPackage[]>([]);
  const [consumptions, setConsumptions] = useState<SessionPackageConsumption[]>([]);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [openLedger, setOpenLedger] = useState<string | null>(null);

  const [sellOpen, setSellOpen] = useState(false);
  const [sellForm, setSellForm] = useState({ definition_id: "", starts_on: localDateOnly(), treatment_plan_id: "", invoice_id: "" });
  const [saving, setSaving] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<PatientSessionPackage | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [reverseTarget, setReverseTarget] = useState<SessionPackageConsumption | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  const load = useCallback(async () => {
    if (!currentBranchId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const [defsRes, pkgsRes, plansRes] = await Promise.all([
      (supabase as any)
        .from("session_package_definitions")
        .select("*")
        .eq("branch_id", currentBranchId)
        .eq("is_active", true)
        .order("created_at", { ascending: false }),
      (supabase as any)
        .from("patient_session_packages")
        .select("*")
        .eq("branch_id", currentBranchId)
        .eq("patient_id", patientId)
        .order("created_at", { ascending: false }),
      (supabase as any)
        .from("treatment_plans")
        .select("id,name_ar,name_en,status")
        .eq("patient_id", patientId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false }),
    ]);

    if (isMissingSessionPackagesError(pkgsRes.error) || isMissingSessionPackagesError(defsRes.error)) {
      setNotSetUp(true);
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    setDefinitions(defsRes.data ?? []);
    const scoped = scopePatientPackages((pkgsRes.data ?? []) as PatientSessionPackage[], {
      tenantId: subscription?.tenant_id ?? null,
      branchId: currentBranchId,
      patientId,
    });
    setPackages(scoped);
    // The plan picker is an optional link; a role without access to it
    // simply sees an empty picker, never a broken screen. Invoices come
    // from the profile's own ledger read (passed in), filtered to this
    // branch and never cancelled, so no second invoices read exists here.
    setPlans(plansRes.error ? [] : (plansRes.data ?? []));

    if (scoped.length) {
      const { data } = await (supabase as any)
        .from("session_package_consumptions")
        .select("*")
        .in("patient_package_id", scoped.map((p) => p.id))
        .order("created_at", { ascending: false });
      setConsumptions(data ?? []);
    } else {
      setConsumptions([]);
    }
    setLoading(false);
  }, [currentBranchId, patientId, subscription?.tenant_id]);

  useEffect(() => {
    void load();
  }, [load]);

  const sell = async () => {
    if (!sellForm.definition_id) {
      toast.error(ar ? "اختر الباقة الأول" : "Choose a package first");
      return;
    }
    setSaving(true);
    const { error } = await (supabase as any).rpc("sell_session_package", {
      p_definition_id: sellForm.definition_id,
      p_patient_id: patientId,
      p_starts_on: sellForm.starts_on || null,
      p_treatment_plan_id: sellForm.treatment_plan_id || null,
      p_invoice_id: sellForm.invoice_id || null,
    });
    setSaving(false);
    if (error) {
      const failureMessage = isMissingSessionPackagesError(error)
        ? ar
          ? "باقات الجلسات لسه ما اتفعّلتش على السيستم."
          : "Session packages are not set up yet."
        : ar
          ? "تعذر بيع الباقة. راجع البيانات وحاول تاني."
          : "Could not sell the package. Check the details and retry.";
      toast.error(failureMessage);
      return;
    }
    toast.success(ar ? "تم بيع الباقة وإضافتها لملف المريض" : "Package sold and added to the patient file");
    setSellOpen(false);
    setSellForm({ definition_id: "", starts_on: localDateOnly(), treatment_plan_id: "", invoice_id: "" });
    void load();
  };

  const cancelPackage = async () => {
    if (!cancelTarget || !cancelReason.trim()) return;
    setSaving(true);
    const { error } = await (supabase as any).rpc("cancel_patient_session_package", {
      p_patient_package_id: cancelTarget.id,
      p_reason: cancelReason.trim(),
    });
    setSaving(false);
    if (error) {
      toast.error(ar ? "تعذر إلغاء الباقة." : "Could not cancel the package.");
      return;
    }
    toast.success(ar ? "تم إلغاء الباقة بتوثيق السبب" : "Package cancelled with documented reason");
    setCancelTarget(null);
    setCancelReason("");
    void load();
  };

  const reverseConsumption = async () => {
    if (!reverseTarget || !reverseReason.trim()) return;
    setSaving(true);
    const { error } = await (supabase as any).rpc("reverse_session_package_consumption", {
      p_consumption_id: reverseTarget.id,
      p_reason: reverseReason.trim(),
    });
    setSaving(false);
    if (error) {
      toast.error(ar ? "تعذر التراجع عن الخصم." : "Could not reverse the charge.");
      return;
    }
    toast.success(ar ? "تم التراجع ورجعت الجلسة للرصيد" : "Reversed; the session is back in the balance");
    setReverseTarget(null);
    setReverseReason("");
    void load();
  };

  const today = localDateOnly();
  const invoices = patientInvoices.filter(
    (inv) => inv.status !== "cancelled" && (!inv.branch_id || inv.branch_id === currentBranchId),
  );
  const selectedDefinition = definitions.find((d) => d.id === sellForm.definition_id);

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="font-semibold flex items-center gap-2">
          <Package className="size-4" />
          {ar ? "باقات الجلسات" : "Session Packages"}
        </h3>
        {!notSetUp && (
          <Can permission="invoices.create">
            <Button size="sm" className="gradient-primary text-primary-foreground" onClick={() => setSellOpen(true)}>
              <Plus className="size-4 me-1" />
              {ar ? "بيع باقة" : "Sell package"}
            </Button>
          </Can>
        )}
      </div>

      {notSetUp ? (
        <Card className="p-5 text-sm text-muted-foreground">
          {ar
            ? "باقات الجلسات لسه ما اتفعّلتش على السيستم. الحجز وخطط العلاج والفواتير شغالين عادي، والباقات هتظهر هنا بعد تفعيلها."
            : "Session packages are not set up yet. Booking, treatment plans and invoices keep working; packages will appear here once enabled."}
        </Card>
      ) : loading ? (
        <Card className="p-5 text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>
      ) : packages.length === 0 ? (
        <Card className="p-5 text-sm text-muted-foreground">
          {ar
            ? "لا توجد باقات جلسات لهذا المريض بعد. عرّف الباقات من صفحة «باقات الجلسات» ثم بع واحدة من هنا."
            : "No session packages for this patient yet. Define packages on the Session Packages page, then sell one here."}
        </Card>
      ) : (
        <div className="space-y-3">
          {packages.map((pkg) => {
            const remaining = packageRemaining(pkg, consumptions);
            const used = packageUsed(pkg, consumptions);
            const alerts = packageAlerts(pkg, remaining, today);
            const derived = packageDerivedStatus(pkg, remaining, today);
            const days = daysUntilExpiry(pkg.expires_on, today);
            const ledger = consumptions.filter((c) => c.patient_package_id === pkg.id);
            const plan = plans.find((p) => p.id === pkg.treatment_plan_id);
            return (
              <Card key={pkg.id} className="p-5 shadow-card space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold">{packageDisplayName(pkg, lang)}</span>
                      <Badge variant="outline">
                        {derived === "cancelled"
                          ? ar ? "ملغية" : "Cancelled"
                          : derived === "expired"
                            ? ar ? "منتهية" : "Expired"
                            : derived === "exhausted"
                              ? ar ? "خلصت" : "Exhausted"
                              : ar ? "نشطة" : "Active"}
                      </Badge>
                      {alerts.map((kind) => (
                        <Badge key={kind} variant="destructive" className="gap-1">
                          <AlertTriangle className="size-3" />
                          {alertLabel(kind, lang)}
                        </Badge>
                      ))}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-3 gap-y-1">
                      <span>{formatMoney(pkg.price, lang)}</span>
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="size-3.5" />
                        {ar ? "تنتهي" : "Expires"} {formatDate(pkg.expires_on, lang)}
                        {pkg.status === "active" &&
                          (days >= 0
                            ? ar ? ` (باقي ${days} يوم)` : ` (${days} days left)`
                            : ar ? ` (منتهية من ${-days} يوم)` : ` (expired ${-days} days ago)`)}
                      </span>
                      {plan && <span>{ar ? "خطة:" : "Plan:"} {ar ? plan.name_ar || plan.name_en : plan.name_en || plan.name_ar}</span>}
                      {pkg.invoice_id && (
                        <Link to={`/invoices/${pkg.invoice_id}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                          <Receipt className="size-3.5" />
                          {ar ? "الفاتورة المرتبطة" : "Linked invoice"}
                        </Link>
                      )}
                    </div>
                  </div>
                  <div className="text-end">
                    <div className="text-2xl font-bold tabular-nums">{remaining}</div>
                    <div className="text-xs text-muted-foreground">
                      {ar ? `جلسة متبقية من ${pkg.total_sessions}` : `sessions left of ${pkg.total_sessions}`}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1">
                    <span>{ar ? `اتنفذ ${used} جلسة` : `${used} sessions used`}</span>
                    <span>{pkg.total_sessions ? Math.round((used / pkg.total_sessions) * 100) : 0}%</span>
                  </div>
                  <Progress value={pkg.total_sessions ? (used / pkg.total_sessions) * 100 : 0} />
                </div>

                <p className="text-xs text-muted-foreground">
                  {ar
                    ? "الخصم تلقائي عند تنفيذ جلسة مرتبطة بالباقة، مرة واحدة لكل جلسة. الإلغاء وعدم الحضور ما بيخصموش إلا بتوثيق صريح."
                    : "Deduction is automatic when a linked session is completed, once per session. Cancellation and no-show never deduct without explicit documentation."}
                </p>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setOpenLedger(openLedger === pkg.id ? null : pkg.id)}
                  >
                    {ar ? `سجل الاستهلاك (${ledger.length})` : `Consumption ledger (${ledger.length})`}
                  </Button>
                  {pkg.status === "active" && (
                    <Can permission="invoices.edit">
                      <Button size="sm" variant="outline" onClick={() => setCancelTarget(pkg)}>
                        <XCircle className="size-4 me-1" />
                        {ar ? "إلغاء الباقة" : "Cancel package"}
                      </Button>
                    </Can>
                  )}
                </div>

                {openLedger === pkg.id && (
                  <div className="divide-y divide-border rounded-md border">
                    {ledger.length === 0 ? (
                      <div className="p-3 text-sm text-muted-foreground">
                        {ar ? "لسه مفيش استهلاك على الباقة دي." : "No consumption on this package yet."}
                      </div>
                    ) : (
                      ledger.map((row) => (
                        <div key={row.id} className="flex items-center gap-3 p-3 text-sm flex-wrap">
                          <span className={`font-bold tabular-nums ${row.delta < 0 ? "text-destructive" : row.delta > 0 ? "text-emerald-600" : "text-muted-foreground"}`}>
                            {row.delta > 0 ? `+${row.delta}` : row.delta}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="font-medium">
                              {KIND_LABEL[row.kind]?.[lang] ?? row.kind}
                              {row.reversed_at && (
                                <span className="text-muted-foreground"> · {ar ? "اتتراجع عنه" : "reversed"}</span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {formatDateTime(row.created_at, lang)}
                              {row.reason ? ` · ${row.reason}` : ""}
                              {row.reverse_reason ? ` · ${ar ? "سبب التراجع:" : "Reversal reason:"} ${row.reverse_reason}` : ""}
                            </div>
                          </div>
                          {row.kind !== "reversal" && !row.reversed_at && (
                            <Can permission="appointments.edit">
                              <Button size="sm" variant="ghost" onClick={() => setReverseTarget(row)}>
                                <RotateCcw className="size-4 me-1" />
                                {ar ? "تراجع" : "Reverse"}
                              </Button>
                            </Can>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={sellOpen} onOpenChange={setSellOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ar ? "بيع باقة جلسات" : "Sell session package"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>{ar ? "الباقة" : "Package"}</Label>
              <Select value={sellForm.definition_id} onValueChange={(v) => setSellForm({ ...sellForm, definition_id: v })}>
                <SelectTrigger>
                  <SelectValue placeholder={ar ? "اختر باقة معرّفة" : "Choose a defined package"} />
                </SelectTrigger>
                <SelectContent>
                  {definitions.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {packageDisplayName(d, lang)} · {d.total_sessions} {ar ? "جلسة" : "sessions"} · {formatMoney(d.price, lang)} · {d.validity_days} {ar ? "يوم" : "days"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {definitions.length === 0 && (
                <p className="text-xs text-amber-600">
                  {ar
                    ? "مفيش باقات معرّفة للفرع ده لسه. عرّفها الأول من صفحة «باقات الجلسات»."
                    : "No packages defined for this branch yet. Define them first on the Session Packages page."}
                </p>
              )}
              {selectedDefinition && (
                <p className="text-xs text-muted-foreground">
                  {ar
                    ? `الرصيد ${selectedDefinition.total_sessions} جلسة، والصلاحية ${selectedDefinition.validity_days} يوم من تاريخ البدء. البيع ما بينشئش فاتورة؛ ربط فاتورة موجودة اختياري للتوثيق بس.`
                    : `${selectedDefinition.total_sessions} sessions, valid ${selectedDefinition.validity_days} days from the start date. Selling creates no invoice; linking an existing one is documentation only.`}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label>{ar ? "تاريخ البدء" : "Start date"}</Label>
              <Input type="date" value={sellForm.starts_on} onChange={(e) => setSellForm({ ...sellForm, starts_on: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{ar ? "خطة علاج (اختياري)" : "Treatment plan (optional)"}</Label>
                <Select
                  value={sellForm.treatment_plan_id || "__none__"}
                  onValueChange={(v) => setSellForm({ ...sellForm, treatment_plan_id: v === "__none__" ? "" : v })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— {ar ? "بدون" : "None"} —</SelectItem>
                    {plans.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {ar ? p.name_ar || p.name_en : p.name_en || p.name_ar}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{ar ? "فاتورة موجودة (اختياري)" : "Existing invoice (optional)"}</Label>
                <Select
                  value={sellForm.invoice_id || "__none__"}
                  onValueChange={(v) => setSellForm({ ...sellForm, invoice_id: v === "__none__" ? "" : v })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— {ar ? "بدون" : "None"} —</SelectItem>
                    {invoices.map((inv) => (
                      <SelectItem key={inv.id} value={inv.id}>
                        {inv.invoice_number || inv.id.slice(0, 8)} · {formatMoney(inv.total, lang)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSellOpen(false)}>{ar ? "إلغاء" : "Cancel"}</Button>
            <Button disabled={saving || !sellForm.definition_id} onClick={sell} className="gradient-primary text-primary-foreground">
              {ar ? "بيع وإضافة للمريض" : "Sell to patient"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!cancelTarget} onOpenChange={(o) => { if (!o) { setCancelTarget(null); setCancelReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ar ? "إلغاء الباقة" : "Cancel package"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {ar
                ? "الباقة الملغية ما بتستهلكش جلسات بعد كده، وسجلها بيضل موجود للمراجعة. السبب إلزامي وبيتوثق."
                : "A cancelled package consumes nothing further and its ledger stays for review. A reason is required and documented."}
            </p>
            <Label>{ar ? "سبب الإلغاء (إلزامي)" : "Cancellation reason (required)"}</Label>
            <Textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCancelTarget(null)}>{ar ? "تراجع" : "Go back"}</Button>
            <Button variant="destructive" disabled={saving || !cancelReason.trim()} onClick={cancelPackage}>
              {ar ? "إلغاء الباقة" : "Cancel package"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reverseTarget} onOpenChange={(o) => { if (!o) { setReverseTarget(null); setReverseReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ar ? "التراجع عن خصم جلسة" : "Reverse a session charge"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {ar
                ? "الجلسة هترجع للرصيد، والخصم الأصلي بيضل في السجل مع سبب التراجع. السبب إلزامي."
                : "The session returns to the balance; the original charge stays in the ledger with the reversal reason. A reason is required."}
            </p>
            <Label>{ar ? "سبب التراجع (إلزامي)" : "Reversal reason (required)"}</Label>
            <Textarea value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReverseTarget(null)}>{ar ? "تراجع" : "Go back"}</Button>
            <Button disabled={saving || !reverseReason.trim()} onClick={reverseConsumption} className="gradient-primary text-primary-foreground">
              {ar ? "تأكيد التراجع" : "Confirm reversal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
