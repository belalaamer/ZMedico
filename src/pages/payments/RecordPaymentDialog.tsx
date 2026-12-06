import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useDataSync } from "@/lib/dataSync";
import { usePatientSearch } from "@/hooks/usePatientSearch";
import { useShiftGate } from "@/hooks/useShiftGate";
import { PATIENT_PICKER_LIMIT, patientPickerCopy, pickedPatientLabel, type PatientOption } from "@/lib/patientSearch";
import { localDateOnly } from "@/lib/localDate";
import { buildPaymentRow, collectionRefusal, isWalletShortfall } from "@/lib/collectPayment";

type Method = "cash" | "card" | "bank_transfer" | "insurance" | "wallet";

export function RecordPaymentDialog({
  open, onOpenChange, onSaved, invoiceId, patientId, defaultAmount,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void;
  invoiceId?: string | null; patientId?: string; defaultAmount?: number;
}) {
  // UX fix: `lang` is now destructured alongside `t` so the "Amount
  // required" / fallback "Error" messages below can be localized -- this
  // file previously only pulled `t`, so those two messages were stuck in
  // English regardless of the active language.
  const { t, lang } = useI18n();
  const { currentBranchId, branchSelectionReady } = useBranch();
  const { user } = useAuth();
  const ensureOpenShift = useShiftGate();
  const gateRunRef = useRef(0);

  // C4: who this payment is for is searched on the server, in this branch, by
  // name or phone -- one page at a time instead of the clinic's newest 500.
  const patientSearch = usePatientSearch({
    ready: branchSelectionReady,
    branchId: currentBranchId,
    lang,
  });
  const pickerCopy = patientPickerCopy(lang);
  const [patientEcho, setPatientEcho] = useState<PatientOption | null>(null);
  const [pid, setPid] = useState<string>(patientId ?? "");
  const [iid, setIid] = useState<string>(invoiceId ?? "");
  const [invoices, setInvoices] = useState<{ id: string; label: string; remaining: number }[]>([]);
  const [amount, setAmount] = useState<number>(defaultAmount ?? 0);
  const [method, setMethod] = useState<Method>("cash");
  const [date, setDate] = useState<string>(localDateOnly(new Date()));
  const [ref, setRef] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);
  const [split, setSplit] = useState(false);
  const [method2, setMethod2] = useState<Method>("wallet");
  const [amount2, setAmount2] = useState<number>(0);
  const [remaining, setRemaining] = useState<number>(defaultAmount ?? 0);
  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [walletBalanceLoading, setWalletBalanceLoading] = useState<boolean>(false);
  const [isTopup, setIsTopup] = useState<boolean>(false);
  // Activation is per custodian: a branch route alone is not enough. An
  // employee without an active custody drawer stays on the existing
  // payments.insert path, so one activated cashier does not block the others.
  const [collectionMode, setCollectionMode] = useState<"drawer" | "legacy" | null>(null);
  const [collectionModeError, setCollectionModeError] = useState<string | null>(null);
  const collectionKeyRef = useRef<{ key: string; requestId: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const runId = ++gateRunRef.current;
    void ensureOpenShift().then((ok) => {
      if (runId === gateRunRef.current && !ok) onOpenChange(false);
    });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    setPid(patientId ?? "");
    setPatientEcho(null);
    setIid(invoiceId ?? "");
    setAmount(defaultAmount ?? 0);
    setMethod("cash"); setRef(""); setNotes("");
    setDate(localDateOnly(new Date()));
    setSplit(false); setMethod2("wallet"); setAmount2(0);
    setRemaining(defaultAmount ?? 0);
    setIsTopup(false);
    setWalletBalance(0);
    collectionKeyRef.current = null;
  }, [open, patientId, invoiceId, defaultAmount]);

  useEffect(() => {
    if (!open || !branchSelectionReady || !currentBranchId) {
      setCollectionMode(null);
      setCollectionModeError(null);
      return;
    }
    let active = true;
    setCollectionMode(null);
    setCollectionModeError(null);
    void (supabase as any)
      .rpc("fn_treasury_collection_mode", { _branch_id: currentBranchId })
      .then(({ data, error }: any) => {
        if (!active) return;
        if (error) {
          setCollectionModeError(error.message ?? (lang === "ar" ? "تعذّر تحديد مسار التحصيل" : "Could not determine the collection path"));
          return;
        }
        setCollectionMode(data === "drawer" ? "drawer" : "legacy");
      });
    return () => { active = false; };
  }, [open, branchSelectionReady, currentBranchId, lang]);

  // Load open invoices for the selected patient (when not fixed by parent)
  useEffect(() => {
    if (!open || invoiceId) return;
    if (!pid) { setInvoices([]); return; }
    supabase
      .from("invoices")
      .select("id,invoice_number,total,paid_amount,status,invoice_date,deleted_at")
      .eq("patient_id", pid)
      .is("deleted_at", null)
      .in("status", ["pending", "partial", "draft"])
      .order("invoice_date", { ascending: false })
      .limit(50)
      .then(({ data }) => {
        const rows = (data ?? [])
          .filter((i: any) => i.deleted_at == null)
          .map((i: any) => ({
            id: i.id,
            remaining: +(Number(i.total) - Number(i.paid_amount)).toFixed(2),
            label: `${i.invoice_number} · ${(+(Number(i.total) - Number(i.paid_amount))).toFixed(2)}`,
          }))
          .filter((i) => i.remaining > 0);
        setInvoices(rows);
      });
  }, [open, pid, invoiceId]);

  // Load wallet balance when wallet is relevant (selected as method or method2).
  useEffect(() => {
    if (!open || !pid) { setWalletBalance(0); setWalletBalanceLoading(false); return; }
    let active = true;
    setWalletBalanceLoading(true);
    (supabase as any)
      .from("patient_wallets")
      .select("balance")
      .eq("patient_id", pid)
      .maybeSingle()
      .then(({ data }: any) => {
        if (!active) return;
        setWalletBalance(Number(data?.balance ?? 0));
        setWalletBalanceLoading(false);
      });
    return () => { active = false; };
  }, [open, pid]);

  const onInvoiceChange = (v: string) => {
    setIid(v);
    const found = invoices.find((i) => i.id === v);
    if (found) { setAmount(found.remaining); setRemaining(found.remaining); setAmount2(0); }
  };

  // A patient registered in the Patients screen while this dialog is open should
  // appear on the next keystroke; re-running the current query is enough.
  useDataSync(["patients"], () => { if (!patientId) patientSearch.reload(); });

  const save = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    if (!pid) { toast.error(t("selectPatient")); submittingRef.current = false; return; }
    if (!amount || amount <= 0) { toast.error(lang === "ar" ? "المبلغ مطلوب" : "Amount required"); submittingRef.current = false; return; }
    if (isTopup) {
      if (method === "wallet" || (split && method2 === "wallet")) {
        toast.error(t("walletTopupCannotUseWallet")); submittingRef.current = false; return;
      }
    } else {
      const walletInvolved = method === "wallet" || (split && method2 === "wallet");
      if (walletInvolved && walletBalanceLoading) {
        toast.error(t("walletBalanceLoading")); submittingRef.current = false; return;
      }
      // Validate wallet usage against current balance.
      const walletSpend = (method === "wallet" ? Number(amount) : 0) + (split && method2 === "wallet" ? Number(amount2) : 0);
      if (walletSpend > walletBalance + 0.009) {
        toast.error(t("walletInsufficient")); submittingRef.current = false; return;
      }
    }
    if (split) {
      if (method === method2) { toast.error(t("bothMethodsRequired")); submittingRef.current = false; return; }
      if (!amount2 || amount2 <= 0) { toast.error(t("bothMethodsRequired")); submittingRef.current = false; return; }
      const sum = +(Number(amount) + Number(amount2)).toFixed(2);
      const cap = remaining > 0 ? remaining : (defaultAmount ?? 0);
      if (cap > 0 && sum > cap + 0.009) { toast.error(t("splitSumExceeds")); submittingRef.current = false; return; }
    }
    const walletInvolved = isTopup || method === "wallet" || (split && method2 === "wallet");
    if (!currentBranchId) { toast.error(t("selectBranch")); submittingRef.current = false; return; }
    if ((!walletInvolved || (isTopup && method === "cash")) && !collectionMode) {
      toast.error(collectionModeError ?? (lang === "ar" ? "تعذّر تحديد مسار التحصيل" : "Could not determine the collection path"));
      submittingRef.current = false;
      return;
    }
    // Cash wallet top-ups write directly to payments (routed to Clinic Safe,
    // bypassing drawer custody). Refuse them on an activated drawer custodian so
    // physical cash cannot bypass the drawer.
    if (collectionMode === "drawer" && isTopup && method === "cash") {
      toast.error(lang === "ar"
        ? "شحن المحفظة نقدًا غير مدعوم على مسار درج العهدة. استخدم البطاقة أو التحويل البنكي."
        : "Cash wallet top-ups are not supported on a drawer custody route. Use card or bank transfer instead.");
      submittingRef.current = false;
      return;
    }
    // fn_treasury_payment_collect owns cash routing; wallet lines are not part
    // of its contract. A mixed cash+wallet split on a drawer branch must not
    // fall back to the legacy insert, or the cash part would leave the shift.
    if (collectionMode === "drawer" && !isTopup && walletInvolved
        && (method !== "wallet" || (split && method2 !== "wallet"))) {
      toast.error(lang === "ar"
        ? "الدفع المختلط بين النقد والمحفظة غير مدعوم على فرع مفعّل لعهدة الدرج. سجّل الحركتين منفصلتين."
        : "A mixed cash+wallet split is not supported on a drawer branch. Record the two payments separately.");
      submittingRef.current = false;
      return;
    }

    setSaving(true);
    try {
      // Wallet movements are outside fn_treasury_payment_collect by contract.
      // They keep the existing wallet ledger path; every other method uses the
      // drawer-aware RPC once the branch has been activated for it.
      if (!walletInvolved && collectionMode === "drawer") {
        const key = collectionKeyRef.current ?? {
          key: crypto.randomUUID(),
          requestId: crypto.randomUUID(),
        };
        collectionKeyRef.current = key;
        const splits = [
          {
            amount,
            payment_method: method,
            reference_number: ref || null,
            notes: notes || null,
          },
          ...(split ? [{
            amount: amount2,
            payment_method: method2,
            reference_number: ref || null,
            notes: notes || null,
          }] : []),
        ];
        const { error } = await (supabase as any).rpc("fn_treasury_payment_collect", {
          _branch_id: currentBranchId,
          _patient_id: pid,
          _invoice_id: iid || null,
          _splits: splits,
          _idempotency_key: key.key,
          _request_id: key.requestId,
          _payment_date: date,
          _shift_id: null,
          _notes: notes || null,
        });
        if (error) {
          // A missing shift or missing route is a refusal, not an invitation
          // to write around the contract. Keep the key so a genuine retry can
          // replay a committed batch instead of posting a second one.
          toast.error(collectionRefusal(error.message, lang));
          return;
        }
        collectionKeyRef.current = null;
        toast.success(t("paid"));
        onSaved();
        return;
      }

      const common = {
        patientId: pid,
        invoiceId: iid || null,
        branchId: currentBranchId,
        date,
        reference: ref,
        notes,
        receivedBy: user?.id ?? null,
        walletTopup: isTopup,
      };
      const rows: Record<string, unknown>[] = [buildPaymentRow({ ...common, amount, method })];
      if (split) rows.push(buildPaymentRow({ ...common, amount: amount2, method: method2 }));
      const { error } = await supabase.from("payments").insert(rows as any);
      if (error) {
        const isInsufficient = !isTopup && walletInvolved && isWalletShortfall(error as any);
        toast.error(isInsufficient ? t("walletInsufficient") : (error.message ?? (lang === "ar" ? "خطأ" : "Error")));
        return;
      }
      toast.success(t("paid"));
      onSaved();
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("recordPayment")}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
            <div>
              <Label htmlFor="topup-toggle" className="cursor-pointer">{t("walletTopupMode")}</Label>
              <p className="text-[11px] text-muted-foreground">{t("walletTopupModeHint")}</p>
            </div>
            <Switch
              id="topup-toggle"
              checked={isTopup}
              onCheckedChange={(v) => {
                setIsTopup(v);
                if (v) {
                  setSplit(false);
                  if (method === "wallet") setMethod("cash");
                }
              }}
            />
          </div>
          {!patientId && (
            <div className="space-y-2">
              <Label>{t("patientName")}</Label>
              <Combobox
                value={pid}
                onChange={(v) => {
                  const picked = patientSearch.options.find((p) => p.id === v);
                  setPatientEcho(picked ? { id: picked.id, label: picked.label } : null);
                  setPid(v);
                }}
                options={patientSearch.options.map((p) => ({
                  value: p.id,
                  label: p.label,
                  // Two patients can share a name; the number they were found by is
                  // the evidence that says which one the money belongs to.
                  detail: p.phone ?? undefined,
                }))}
                placeholder={t("selectPatient")}
                searchPlaceholder={lang === "ar" ? "ابحث عن مريض..." : "Search patient..."}
                emptyText={patientSearch.failed ? pickerCopy.failed : pickerCopy.empty}
                searchingText={pickerCopy.searching}
                hintText={
                  patientSearch.options.length >= PATIENT_PICKER_LIMIT ? pickerCopy.truncated : undefined
                }
                selectedLabel={pickedPatientLabel(patientEcho, patientSearch.options, pid)}
                searching={patientSearch.searching}
                onSearch={(term) => patientSearch.search(term)}
              />
            </div>
          )}
          {!invoiceId && pid && !isTopup && (
            <div className="space-y-2">
              <Label>{t("invoice")}</Label>
              <Combobox
                value={iid}
                onChange={onInvoiceChange}
                options={invoices.map((i) => ({ value: i.id, label: i.label }))}
                placeholder={invoices.length ? "—" : (t("noInvoices") ?? "—")}
                searchPlaceholder={lang === "ar" ? "ابحث عن فاتورة..." : "Search invoice..."}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>{t("amount")}</Label>
              <NumberInput value={amount} onChange={setAmount} />
            </div>
            <div className="space-y-2">
              <Label>{t("invoiceDate")}</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>{t("method")}</Label>
              <Select value={method} onValueChange={(v) => setMethod(v as Method)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">{t("cash")}</SelectItem>
                  <SelectItem value="card">{t("card")}</SelectItem>
                  <SelectItem value="bank_transfer">{t("bankTransfer")}</SelectItem>
                  <SelectItem value="insurance">{t("insurance")}</SelectItem>
                  {!isTopup && <SelectItem value="wallet">{t("wallet")}</SelectItem>}
                </SelectContent>
              </Select>
              {pid && !isTopup && (method === "wallet" || (split && method2 === "wallet")) && (
                <p className={`text-[11px] tabular-nums ${
                  ((method === "wallet" ? amount : 0) + (split && method2 === "wallet" ? amount2 : 0)) > walletBalance + 0.009
                    ? "text-destructive" : "text-muted-foreground"
                }`}>
                  {t("walletBalanceLabel")}: {walletBalance.toFixed(2)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>{t("referenceNumber")}</Label>
              <Input dir="auto" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={60} />
            </div>
          </div>
          {!isTopup && (
            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <Label htmlFor="split-toggle" className="cursor-pointer">{t("splitPayment")}</Label>
              <Switch id="split-toggle" checked={split} onCheckedChange={(v) => { setSplit(v); if (!v) setAmount2(0); }} />
            </div>
          )}
          {split && !isTopup && (
            <div className="grid grid-cols-2 gap-3 rounded-md border border-dashed border-border p-3">
              <div className="space-y-2">
                <Label>{t("method2")}</Label>
                <Select value={method2} onValueChange={(v) => setMethod2(v as Method)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">{t("cash")}</SelectItem>
                    <SelectItem value="card">{t("card")}</SelectItem>
                    <SelectItem value="bank_transfer">{t("bankTransfer")}</SelectItem>
                    <SelectItem value="insurance">{t("insurance")}</SelectItem>
                    <SelectItem value="wallet">{t("wallet")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("amount")} ({t("method2")})</Label>
                <NumberInput value={amount2} onChange={setAmount2} />
              </div>
              <div className="col-span-2 text-xs text-muted-foreground tabular-nums flex justify-between">
                <span>{t("remaining")}: {(remaining || defaultAmount || 0).toFixed(2)}</span>
                <span>{t("total")}: {(Number(amount) + Number(amount2)).toFixed(2)}</span>
              </div>
            </div>
          )}
          <div className="space-y-2">
            <Label>{t("notes")}</Label>
            <Textarea dir="auto" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
          </div>
          {collectionModeError && !isTopup && method !== "wallet" && !(split && method2 === "wallet") && (
            <div className="text-[11px] text-destructive" role="alert">{collectionModeError}</div>
          )}
          {!collectionModeError && collectionMode === "legacy" && (
            <div className="text-[11px] text-muted-foreground">
              {lang === "ar"
                ? "هذا المستخدم غير مفعّل لعهدة الدرج بعد؛ تُسجّل الدفعة على مسار الخزينة الحالي."
                : "This user is not activated for drawer custody yet; the payment uses the existing treasury path."}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t("cancel")}</Button>
          <Button
            type="button"
            className="gradient-primary text-primary-foreground"
            onClick={save}
            disabled={saving || (!isTopup && (method === "wallet" || (split && method2 === "wallet")) && walletBalanceLoading)}
          >{t("save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
