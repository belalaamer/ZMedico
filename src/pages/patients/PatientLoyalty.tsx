import { useCallback, useEffect, useMemo, useState } from "react";
import { Gift, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { localDateOnly } from "@/lib/localDate";
import {
  LOYALTY_SOURCE_LABEL_AR,
  expiringPoints,
  isMissingReportDesignerError,
  isRedeemable,
  loyaltyBalance,
  scopeReportRows,
  suggestedPoints,
  validateLoyaltyEntry,
  type LoyaltyLedgerEntry,
  type LoyaltyRules,
  type LoyaltySource,
} from "@/lib/reportDesigner";

// Loyalty points in the patient file: branch rules only suggest points;
// every grant/redemption is manual, documented (reason + reference +
// actor) and append-only with reversal entries. The balance can never go
// negative (validated here and again by a database trigger). Redemption
// never discounts or edits an invoice automatically, points never expire
// silently, and nothing is sent to the patient. Degrades to a "not set
// up yet" note while the migration is not applied.

export default function PatientLoyalty({ patientId }: { patientId: string }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rules, setRules] = useState<LoyaltyRules | null>(null);
  const [entries, setEntries] = useState<LoyaltyLedgerEntry[]>([]);
  const [earn, setEarn] = useState({ source: "package" as LoyaltySource, points: "", reason: "", reference: "" });
  const [redeem, setRedeem] = useState({ points: "", reason: "", reference: "" });
  const [reversing, setReversing] = useState<LoyaltyLedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const [rl, led] = await Promise.all([
      (supabase as any).from("loyalty_rules").select("*").eq("branch_id", currentBranchId).maybeSingle(),
      (supabase as any).from("loyalty_ledger").select("*").eq("patient_id", patientId).eq("branch_id", currentBranchId).order("created_at", { ascending: false }),
    ]);
    const firstError = [rl, led].find((r) => r.error)?.error;
    if (firstError) {
      if (isMissingReportDesignerError(firstError)) setNotSetUp(true);
      else toast.error(ar ? "تعذر تحميل نقاط الولاء" : "Could not load loyalty points");
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    const scope = { tenantId, branchId: currentBranchId };
    setRules(rl.data ? scopeReportRows([rl.data], scope)[0] ?? null : null);
    setEntries(scopeReportRows(led.data ?? [], { ...scope, patientId }));
    setLoading(false);
  }, [currentBranchId, tenantId, patientId, ar]);

  useEffect(() => { void load(); }, [load]);

  const balance = useMemo(
    () => loyaltyBalance(entries, { tenantId, branchId: currentBranchId, patientId }),
    [entries, tenantId, currentBranchId, patientId],
  );
  const redeemable = isRedeemable(balance, rules);
  const expiring = expiringPoints(entries, rules, localDateOnly(), { tenantId, branchId: currentBranchId, patientId });
  const reversedIds = useMemo(
    () => new Set(entries.map((e) => e.reverses_entry_id).filter(Boolean)),
    [entries],
  );
  const suggestion = suggestedPoints(rules, earn.source);

  const insertEntry = async (payload: Record<string, unknown>) => {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id;
    if (!userId) { toast.error(ar ? "لازم تسجيل دخول لتوثيق العملية" : "Sign-in required to document the entry"); return false; }
    setSaving(true);
    const { error } = await (supabase as any).from("loyalty_ledger").insert({
      tenant_id: tenantId, branch_id: currentBranchId, patient_id: patientId,
      created_by: userId, ...payload,
    });
    setSaving(false);
    if (error) {
      const message = String(error.message ?? "");
      toast.error(
        message.includes("loyalty_insufficient_balance")
          ? (ar ? "الرصيد مش كفاية — النقاط ما تروحش بالسالب" : "Insufficient balance — points never go negative")
          : (ar ? "تعذر حفظ عملية النقاط" : "Could not save the points entry"),
      );
      return false;
    }
    void load();
    return true;
  };

  const submitEarn = async () => {
    const points = Number(earn.points || suggestion);
    const error = validateLoyaltyEntry({ kind: "earn", source: earn.source, points, reason: earn.reason, balance });
    if (error || !earn.reference.trim()) {
      toast.error(ar ? "دخل عدد نقاط صحيح وسبب ومرجع موثق (باقة/إحالة/جلسة)" : "Enter valid points with a documented reason and reference");
      return;
    }
    if (await insertEntry({
      kind: "earn", source: earn.source, points_delta: points,
      reason: earn.reason.trim(), reference_text: earn.reference.trim(),
    })) {
      setEarn({ source: "package", points: "", reason: "", reference: "" });
      toast.success(ar ? "اتمنحت النقاط واتوثقت في السجل" : "Points granted and documented");
    }
  };

  const submitRedeem = async () => {
    const points = Number(redeem.points);
    const error = validateLoyaltyEntry({ kind: "redeem", source: "redemption", points, reason: redeem.reason, balance });
    if (error === "insufficient_balance") {
      toast.error(ar ? "الرصيد مش كفاية للاستبدال ده" : "Balance is not enough for this redemption");
      return;
    }
    if (error || !redeem.reference.trim()) {
      toast.error(ar ? "دخل عدد نقاط صحيح وسبب ومرجع الاستبدال" : "Enter valid points with redemption reason and reference");
      return;
    }
    if (await insertEntry({
      kind: "redeem", source: "redemption", points_delta: -points,
      reason: redeem.reason.trim(), reference_text: redeem.reference.trim(),
    })) {
      setRedeem({ points: "", reason: "", reference: "" });
      toast.success(ar ? "اتسجل الاستبدال — من غير أي خصم تلقائي على فاتورة" : "Redemption recorded — no automatic invoice discount");
    }
  };

  const submitReverse = async () => {
    if (!reversing) return;
    if (reverseReason.trim().length < 3) {
      toast.error(ar ? "سبب التراجع مطلوب وموثق" : "A documented reversal reason is required");
      return;
    }
    if (await insertEntry({
      kind: "reversal", source: "reversal", points_delta: -reversing.points_delta,
      reason: reverseReason.trim(), reference_text: reversing.reference_text,
      reverses_entry_id: reversing.id,
    })) {
      setReversing(null);
      setReverseReason("");
      toast.success(ar ? "اتسجل التراجع في السجل" : "Reversal recorded");
    }
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center space-y-2">
        <Gift className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="font-medium">{ar ? "نقاط الولاء لسه ما اتفعّلتش" : "Loyalty points are not set up yet"}</p>
        <p className="text-sm text-muted-foreground">
          {ar ? "هتشتغل بعد تنفيذ تحديث قاعدة البيانات الخاص بها. الفواتير والباقات شغالة عادي." : "It will work after its database update is applied. Invoices and packages keep working."}
        </p>
      </Card>
    );
  }
  if (loading) return <p className="text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</p>;

  return (
    <Card className="p-4 space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h3 className="font-bold flex items-center gap-2"><Gift className="h-5 w-5" />{ar ? "نقاط الولاء" : "Loyalty Points"}</h3>
        <Badge variant="outline" className="text-base px-3 py-1">
          {ar ? `الرصيد: ${balance} نقطة` : `Balance: ${balance} points`}
        </Badge>
        {redeemable && (
          <Badge className="bg-emerald-600 text-white">
            {ar ? "رصيد قابل للاستبدال" : "Redeemable balance"}
            {rules?.redemption_value_text ? ` — ${rules.redemption_value_text}` : ""}
          </Badge>
        )}
        {expiring > 0 && (
          <Badge variant="outline" className="border-amber-500 text-amber-700">
            {ar ? `${expiring} نقطة قربت من مدة الانتهاء — تنبيه عرض فقط، مفيش حذف تلقائي` : `${expiring} points near expiry window — display warning only, nothing auto-removed`}
          </Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {rules
          ? (ar
              ? `قواعد الفرع: باقة ${rules.points_per_package} · إحالة ${rules.points_per_referral} · جلسة ${rules.points_per_session} · حد الاستبدال ${rules.redeem_threshold_points}. المنح والاستبدال يدوي وموثق، ومفيش خصم تلقائي على أي فاتورة.`
              : `Branch rules: package ${rules.points_per_package} · referral ${rules.points_per_referral} · session ${rules.points_per_session} · threshold ${rules.redeem_threshold_points}. Grants/redemptions are manual and documented; no automatic invoice discount.`)
          : (ar ? "قواعد النقاط لسه ما اتظبطتش للفرع ده من صفحة مصمم التقارير — المنح اليدوي الموثق شغال برضه." : "Branch rules are not configured yet in the report designer — documented manual grants still work.")}
      </p>

      <Can permission="invoices.create" fallback={<p className="text-sm text-muted-foreground">{ar ? "منح واستبدال النقاط بصلاحية إنشاء فواتير (الاستقبال/الحسابات)." : "Granting/redeeming needs the invoices create permission (reception/accounts)."}</p>}>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-3 rounded border p-3">
            <h4 className="font-semibold text-sm">{ar ? "منح نقاط يدوي موثق" : "Manual documented grant"}</h4>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{ar ? "السبب المصدر" : "Source"}</Label>
                <Select value={earn.source} onValueChange={(v) => setEarn({ ...earn, source: v as LoyaltySource, points: "" })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="package">{LOYALTY_SOURCE_LABEL_AR.package}</SelectItem>
                    <SelectItem value="referral">{LOYALTY_SOURCE_LABEL_AR.referral}</SelectItem>
                    <SelectItem value="session">{LOYALTY_SOURCE_LABEL_AR.session}</SelectItem>
                    <SelectItem value="manual">{LOYALTY_SOURCE_LABEL_AR.manual}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{ar ? `النقاط${suggestion ? ` (اقتراح القواعد: ${suggestion})` : ""}` : `Points${suggestion ? ` (rule suggestion: ${suggestion})` : ""}`}</Label>
                <Input type="number" min="1" placeholder={suggestion ? String(suggestion) : ""} value={earn.points}
                  onChange={(e) => setEarn({ ...earn, points: e.target.value })} />
              </div>
            </div>
            <div><Label>{ar ? "سبب المنح" : "Grant reason"}</Label>
              <Input dir="rtl" value={earn.reason} onChange={(e) => setEarn({ ...earn, reason: e.target.value })} /></div>
            <div><Label>{ar ? "المرجع (رقم باقة/اسم المحال/تاريخ جلسة)" : "Reference (package/referred patient/session date)"}</Label>
              <Input dir="rtl" value={earn.reference} onChange={(e) => setEarn({ ...earn, reference: e.target.value })} /></div>
            <Button size="sm" onClick={submitEarn} disabled={saving}>{ar ? "منح النقاط" : "Grant points"}</Button>
          </div>

          <div className="space-y-3 rounded border p-3">
            <h4 className="font-semibold text-sm">{ar ? "استبدال يدوي موثق" : "Manual documented redemption"}</h4>
            <div>
              <Label>{ar ? "النقاط المستبدلة" : "Points to redeem"}</Label>
              <Input type="number" min="1" value={redeem.points} onChange={(e) => setRedeem({ ...redeem, points: e.target.value })} />
            </div>
            <div><Label>{ar ? "سبب الاستبدال" : "Redemption reason"}</Label>
              <Input dir="rtl" value={redeem.reason} onChange={(e) => setRedeem({ ...redeem, reason: e.target.value })} /></div>
            <div><Label>{ar ? "المرجع (جلسة/خدمة اتقدمت)" : "Reference (session/service given)"}</Label>
              <Input dir="rtl" value={redeem.reference} onChange={(e) => setRedeem({ ...redeem, reference: e.target.value })} /></div>
            <Button size="sm" variant="outline" onClick={submitRedeem} disabled={saving || balance <= 0}>
              {ar ? "تسجيل الاستبدال" : "Record redemption"}
            </Button>
            <p className="text-xs text-muted-foreground">
              {ar ? "الاستبدال عملية موثقة منفصلة — ما بيخصمش من فاتورة ولا يعدّلها تلقائياً." : "Redemption is a separate documented entry — it never discounts or edits an invoice automatically."}
            </p>
          </div>
        </div>
      </Can>

      {reversing && (
        <div className="flex items-end gap-3 flex-wrap rounded border border-amber-500/50 p-3">
          <div className="flex-1 min-w-[220px]">
            <Label>{ar ? `سبب التراجع عن عملية ${reversing.points_delta > 0 ? "+" : ""}${reversing.points_delta} نقطة` : "Reversal reason"}</Label>
            <Input dir="rtl" value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
          </div>
          <Button size="sm" onClick={submitReverse} disabled={saving}>{ar ? "تأكيد التراجع" : "Confirm reversal"}</Button>
          <Button size="sm" variant="ghost" onClick={() => setReversing(null)}>{ar ? "إلغاء" : "Cancel"}</Button>
        </div>
      )}

      <div>
        <h4 className="font-semibold text-sm mb-2">{ar ? "سجل النقاط" : "Points ledger"}</h4>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{ar ? "لسه مفيش عمليات نقاط للمريض ده في الفرع ده." : "No points entries for this patient at this branch yet."}</p>
        ) : (
          <div className="divide-y text-sm">
            {entries.map((e) => (
              <div key={e.id} className="flex items-center gap-3 py-2 flex-wrap">
                <Badge variant={e.points_delta > 0 ? "default" : "secondary"}>
                  {e.points_delta > 0 ? "+" : ""}{e.points_delta}
                </Badge>
                <span className="font-medium">{LOYALTY_SOURCE_LABEL_AR[e.source]}</span>
                <span className="text-muted-foreground">{e.reason}{e.reference_text ? ` · ${e.reference_text}` : ""}</span>
                <span className="text-xs text-muted-foreground">{String(e.created_at).slice(0, 10)}</span>
                {reversedIds.has(e.id) && <Badge variant="outline">{ar ? "اتتراجع عنها" : "Reversed"}</Badge>}
                {e.kind !== "reversal" && !reversedIds.has(e.id) && (
                  <Can permission="invoices.create">
                    <Button variant="ghost" size="sm" className="ms-auto" onClick={() => setReversing(e)}>
                      <Undo2 className="h-4 w-4 me-1" />{ar ? "تراجع" : "Reverse"}
                    </Button>
                  </Can>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
