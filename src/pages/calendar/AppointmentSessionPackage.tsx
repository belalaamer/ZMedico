import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Package, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Can } from "@/components/Can";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import {
  alertLabel,
  isExpiredOn,
  isMissingSessionPackagesError,
  packageAlerts,
  packageDisplayName,
  packageRemaining,
  scopePatientPackages,
  type PatientSessionPackage,
  type SessionPackageConsumption,
} from "@/lib/sessionPackages";

// Session-package picker inside the booking dialog plus the charge panel
// inside the edit dialog. The picker shows the patient's package balance
// at booking time; linking is optional and consumption is automatic in
// the database when the visit is completed. While the migration is not
// applied the picker reports unavailable and the booking payload omits
// the package column entirely, so ordinary booking is untouched.

export function AppointmentSessionPackagePicker({
  lang,
  branchId,
  tenantId,
  patientId,
  value,
  onChange,
  onAvailability,
}: {
  lang: "ar" | "en";
  branchId: string | null;
  tenantId: string | null;
  patientId: string;
  value: string;
  onChange: (packageId: string) => void;
  onAvailability: (available: boolean) => void;
}) {
  const ar = lang === "ar";
  const [notSetUp, setNotSetUp] = useState(false);
  const [packages, setPackages] = useState<PatientSessionPackage[]>([]);
  const [consumptions, setConsumptions] = useState<SessionPackageConsumption[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!branchId || !patientId) {
        setPackages([]);
        setConsumptions([]);
        return;
      }
      const { data, error } = await (supabase as any)
        .from("patient_session_packages")
        .select("*")
        .eq("branch_id", branchId)
        .eq("patient_id", patientId)
        .eq("status", "active")
        .order("expires_on", { ascending: true });
      if (cancelled) return;
      if (error) {
        if (isMissingSessionPackagesError(error)) {
          setNotSetUp(true);
          onAvailability(false);
        }
        setPackages([]);
        return;
      }
      setNotSetUp(false);
      onAvailability(true);
      const scoped = scopePatientPackages((data ?? []) as PatientSessionPackage[], {
        tenantId,
        branchId,
        patientId,
      });
      setPackages(scoped);
      if (scoped.length) {
        const { data: rows } = await (supabase as any)
          .from("session_package_consumptions")
          .select("*")
          .in("patient_package_id", scoped.map((p) => p.id));
        if (!cancelled) setConsumptions(rows ?? []);
      } else {
        setConsumptions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, patientId, tenantId]);

  if (!patientId) return null;

  if (notSetUp) {
    return (
      <p className="text-xs text-muted-foreground">
        {ar
          ? "باقات الجلسات لسه ما اتفعّلتش، فالحجز ده من غير ربط باقة."
          : "Session packages are not set up yet, so this booking has no package link."}
      </p>
    );
  }

  const today = localDateOnly();
  const selected = packages.find((p) => p.id === value) ?? null;
  const selectedRemaining = selected ? packageRemaining(selected, consumptions) : null;

  return (
    <div className="space-y-2">
      <Label className="flex items-center gap-1">
        <Package className="size-4" />
        {ar ? "باقة جلسات (اختياري)" : "Session package (optional)"}
      </Label>
      <Select value={value || "__none__"} onValueChange={(v) => onChange(v === "__none__" ? "" : v)}>
        <SelectTrigger>
          <SelectValue placeholder={ar ? "بدون باقة" : "No package"} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">— {ar ? "بدون باقة" : "No package"} —</SelectItem>
          {packages.map((pkg) => {
            const remaining = packageRemaining(pkg, consumptions);
            const expired = isExpiredOn(pkg, today);
            const unusable = expired || remaining <= 0;
            return (
              <SelectItem key={pkg.id} value={pkg.id} disabled={unusable}>
                {packageDisplayName(pkg, lang)} · {ar ? `متبقي ${remaining} من ${pkg.total_sessions}` : `${remaining} of ${pkg.total_sessions} left`}
                {expired ? (ar ? " · منتهية" : " · expired") : remaining <= 0 ? (ar ? " · خلصت" : " · exhausted") : ""}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {packages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "المريض ده معندوش باقة جلسات نشطة في الفرع ده."
            : "This patient has no active session package in this branch."}
        </p>
      ) : selected ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {ar
              ? `رصيد الباقة ${selectedRemaining} من ${selected.total_sessions} جلسة، وتنتهي ${formatDate(selected.expires_on, lang)}. الخصم تلقائي عند تنفيذ الجلسة، مرة واحدة بس.`
              : `Package balance ${selectedRemaining} of ${selected.total_sessions}, expires ${formatDate(selected.expires_on, lang)}. Deduction is automatic on completion, once only.`}
          </p>
          {packageAlerts(selected, selectedRemaining ?? 0, today).map((kind) => (
            <Badge key={kind} variant="destructive" className="gap-1 me-1">
              <AlertTriangle className="size-3" />
              {alertLabel(kind, lang)}
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "اربط الموعد بباقة عشان الجلسة تتخصم تلقائياً لما تتنفذ. الإلغاء وعدم الحضور ما بيخصموش إلا بتوثيق صريح."
            : "Link the visit to a package so the session deducts automatically when completed. Cancellation and no-show never deduct without explicit documentation."}
        </p>
      )}
    </div>
  );
}

export function AppointmentSessionPackagePanel({
  lang,
  appointmentId,
  status,
  sessionPackageId,
  onChanged,
}: {
  lang: "ar" | "en";
  appointmentId: string;
  status: string;
  sessionPackageId: string | null | undefined;
  onChanged: () => void;
}) {
  const ar = lang === "ar";
  const [pkg, setPkg] = useState<PatientSessionPackage | null>(null);
  const [consumptions, setConsumptions] = useState<SessionPackageConsumption[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!sessionPackageId) {
      setPkg(null);
      setConsumptions([]);
      return;
    }
    const [pkgRes, consRes] = await Promise.all([
      (supabase as any).from("patient_session_packages").select("*").eq("id", sessionPackageId).maybeSingle(),
      (supabase as any)
        .from("session_package_consumptions")
        .select("*")
        .eq("patient_package_id", sessionPackageId)
        .order("created_at", { ascending: false }),
    ]);
    if (pkgRes.error || !pkgRes.data) {
      setPkg(null);
      return;
    }
    setPkg(pkgRes.data);
    setConsumptions(consRes.data ?? []);
  }, [sessionPackageId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!sessionPackageId || !pkg) return null;

  const remaining = packageRemaining(pkg, consumptions);
  const activeCharge =
    consumptions.find(
      (c) =>
        c.appointment_id === appointmentId &&
        !c.reversed_at &&
        ["consumption", "no_show_charge", "uncovered_completion"].includes(c.kind),
    ) ?? null;
  const canNoShowCharge = (status === "no_show" || status === "cancelled") && !activeCharge;

  const run = async (rpc: string, args: Record<string, unknown>, successAr: string, successEn: string) => {
    if (!reason.trim()) {
      toast.error(ar ? "اكتب السبب الأول، التوثيق إلزامي." : "Write the reason first; documentation is required.");
      return;
    }
    setBusy(true);
    const { error } = await (supabase as any).rpc(rpc, args);
    setBusy(false);
    if (error) {
      toast.error(ar ? "تعذر تنفيذ الإجراء على الباقة." : "Could not apply the package action.");
      return;
    }
    toast.success(ar ? successAr : successEn);
    setReason("");
    await load();
    onChanged();
  };

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-semibold text-sm flex items-center gap-1">
          <Package className="size-4" />
          {packageDisplayName(pkg, lang)}
        </span>
        <Badge variant="outline">
          {ar ? `متبقي ${remaining} من ${pkg.total_sessions}` : `${remaining} of ${pkg.total_sessions} left`}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        {activeCharge?.kind === "consumption"
          ? ar
            ? "الجلسة دي اتخصمت من الباقة عند تنفيذها، مرة واحدة بس."
            : "This visit was deducted from the package on completion, once only."
          : activeCharge?.kind === "no_show_charge"
            ? ar
              ? "اتخصمت جلسة عدم حضور/إلغاء بتوثيق صريح."
              : "A documented no-show/cancellation charge was deducted."
            : activeCharge?.kind === "uncovered_completion"
              ? ar
                ? "الجلسة اتنفذت من غير رصيد يغطيها (رصيد صفر أو باقة منتهية)، واتسجلت في سجل الباقة من غير خصم."
                : "The visit completed without package cover (zero balance or expired) and was recorded in the ledger with no deduction."
              : status === "no_show" || status === "cancelled"
                ? ar
                  ? "مفيش خصم على الباقة: الإلغاء وعدم الحضور ما بيخصموش افتراضياً. الخصم هنا اختياري وبسبب موثق بس."
                  : "No package deduction: cancellation and no-show never deduct by default. Charging here is optional and needs a documented reason."
                : ar
                  ? "لسه مفيش خصم؛ الخصم بيحصل تلقائياً لما الجلسة تتنفذ."
                  : "No deduction yet; it happens automatically when the session is completed."}
      </p>
      {(activeCharge || canNoShowCharge) && (
        <Can permission="appointments.edit">
          <div className="space-y-2">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              placeholder={ar ? "السبب (إلزامي وبيتوثق في سجل الباقة)" : "Reason (required, documented in the package ledger)"}
            />
            <div className="flex flex-wrap gap-2">
              {activeCharge && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !reason.trim()}
                  onClick={() =>
                    run(
                      "reverse_session_package_consumption",
                      { p_consumption_id: activeCharge.id, p_reason: reason.trim() },
                      "تم التراجع ورجعت الجلسة للرصيد",
                      "Reversed; the session is back in the balance",
                    )
                  }
                >
                  <RotateCcw className="size-4 me-1" />
                  {ar ? "تراجع عن الخصم" : "Reverse charge"}
                </Button>
              )}
              {canNoShowCharge && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy || !reason.trim()}
                  onClick={() =>
                    run(
                      "charge_no_show_session_package",
                      { p_appointment_id: appointmentId, p_reason: reason.trim() },
                      "اتخصمت جلسة عدم الحضور بتوثيق",
                      "No-show session charged with documentation",
                    )
                  }
                >
                  {ar ? "خصم جلسة عدم حضور بتوثيق" : "Charge no-show session"}
                </Button>
              )}
            </div>
          </div>
        </Can>
      )}
    </div>
  );
}
