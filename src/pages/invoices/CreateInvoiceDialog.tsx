import { useEffect, useMemo, useRef, useState } from "react";
import { Trash2, Plus } from "lucide-react";
import { ChevronDown, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatMoney } from "@/lib/format";
import { useDataSync, notifyDataChange } from "@/lib/dataSync";
import { fetchActiveContract, resolveAllLines, distributeClaim, type LineCoverage, type LineForCoverage } from "@/lib/insuranceContracts";
import { Badge } from "@/components/ui/badge";
import { usePatientSearch } from "@/hooks/usePatientSearch";
import {
  PATIENT_PICKER_LIMIT,
  fetchPatientOption,
  patientPickerCopy,
  pickedPatientLabel,
  type PatientOption,
} from "@/lib/patientSearch";
import { doctorDisplayName } from "@/lib/doctorName";
import { rowsWritten } from "@/lib/writeOutcome";
import { buildPaymentRow, collectionRefusal, type PaymentMethod } from "@/lib/collectPayment";
import { localDateOnly } from "@/lib/localDate";

type Item = {
  item_type: "service" | "product" | "procedure";
  product_id?: string | null;
  description_en: string;
  description_ar: string;
  quantity: number;
  unit_price: number;
};

export function CreateInvoiceDialog({
  open, onOpenChange, onSaved, presetPatientId,
}: { open: boolean; onOpenChange: (v: boolean) => void; onSaved: (id?: string) => void; presetPatientId?: string }) {
  const { t, lang } = useI18n();
  const { currentBranchId, branchSelectionReady, subscription } = useBranch();
  const { user } = useAuth();
  const [products, setProducts] = useState<any[]>([]);
  const [procedures, setProcedures] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<Array<{ id: string; full_name: string | null; full_name_en?: string | null; full_name_ar?: string | null }>>([]);
  const [doctorId, setDoctorId] = useState<string>("");
  const [stocks, setStocks] = useState<Record<string, number>>({});
  const [patientId, setPatientId] = useState<string>(presetPatientId ?? "");
  const [date, setDate] = useState<string>(localDateOnly(new Date()));
  const [discountPct, setDiscountPct] = useState<number>(0);
  const [taxPct, setTaxPct] = useState<number>(0);
  const [notes, setNotes] = useState("");
  const [insuranceCompanies, setInsuranceCompanies] = useState<any[]>([]);
  const [insuranceCompanyId, setInsuranceCompanyId] = useState<string>("");
  const [coverageRatio, setCoverageRatio] = useState<number>(0);
  const [activeContract, setActiveContract] = useState<any>(null);
  const [lineCoverage, setLineCoverage] = useState<LineCoverage[]>([]);
  const [manualOverride, setManualOverride] = useState(false);
  const [manualClaim, setManualClaim] = useState<number>(0);
  const [items, setItems] = useState<Item[]>([{ item_type: "service", description_en: "", description_ar: "", quantity: 1, unit_price: 0 }]);
  // A registered service already names itself, so its free-text description is only shown
  // when the desk asks to edit it (or when the line is custom); the row stays one control high.
  const [descriptionEdit, setDescriptionEdit] = useState<Record<number, boolean>>({});
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);
  const [patientProcedures, setPatientProcedures] = useState<any[]>([]);
  const [selectedProcIds, setSelectedProcIds] = useState<Record<string, boolean>>({});
  const [couponCode, setCouponCode] = useState("");
  const [couponInfo, setCouponInfo] = useState<{ id: string; code: string; amount: number } | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);
  // Collecting at the desk used to mean closing this screen, opening the
  // payments page and re-typing who the money is from. The strip below writes
  // the same `payments` row the standalone dialog writes, once the invoice
  // exists -- a draft never collects, because a draft is not a bill yet.
  const [collectNow, setCollectNow] = useState(false);
  const [collectAmount, setCollectAmount] = useState<number>(0);
  const [collectMethod, setCollectMethod] = useState<PaymentMethod>("cash");
  const [collectRef, setCollectRef] = useState("");
  const [collectWalletBalance, setCollectWalletBalance] = useState<number | null>(null);
  const [collectionMode, setCollectionMode] = useState<"drawer" | "legacy" | null>(null);
  const [collectionModeFailed, setCollectionModeFailed] = useState(false);
  const collectAmountEdited = useRef(false);
  // Progressive disclosure: hide insurance, coupon, and tax behind an
  // "Advanced options" section. Auto-expand if any advanced value is in use.
  const [showAdvanced, setShowAdvanced] = useState(false);
  useEffect(() => {
    if (insuranceCompanyId || couponInfo || (Number(taxPct) || 0) > 0) setShowAdvanced(true);
  }, [insuranceCompanyId, couponInfo, taxPct]);

  useEffect(() => { setPatientId(presetPatientId ?? ""); setDoctorId(""); }, [presetPatientId, open]);

  useEffect(() => {
    if (open) return;
    setCollectNow(false); setCollectAmount(0); setCollectMethod("cash"); setCollectRef("");
    setCollectWalletBalance(null); setCollectionMode(null); setCollectionModeFailed(false);
    collectAmountEdited.current = false;
  }, [open]);

  useEffect(() => {
    if (!open || !branchSelectionReady || !currentBranchId || typeof (supabase as any).rpc !== "function") {
      setCollectionMode(null);
      setCollectionModeFailed(false);
      return;
    }
    let active = true;
    setCollectionMode(null);
    setCollectionModeFailed(false);
    void Promise.resolve(
      (supabase as any).rpc("fn_treasury_collection_mode", { _branch_id: currentBranchId }),
    )
      .then((res: any) => {
        if (!active) return;
        if (res?.error) {
          setCollectionModeFailed(true);
          return;
        }
        setCollectionMode(res?.data === "drawer" ? "drawer" : "legacy");
      })
      .catch(() => {
        if (active) setCollectionModeFailed(true);
      });
    return () => { active = false; };
  }, [open, branchSelectionReady, currentBranchId]);

  // C4: the invoice is issued to whoever the desk can find. This searched the
  // branch's newest 500 patients and filtered the rest in the browser, so a
  // patient outside that page could not be invoiced at all.
  const patientSearch = usePatientSearch({
    ready: branchSelectionReady,
    branchId: currentBranchId,
    lang,
  });
  const pickerCopy = patientPickerCopy(lang);
  const [patientEcho, setPatientEcho] = useState<PatientOption | null>(null);

  // Opened from a patient's own row, profile, or an appointment, the dialog is
  // handed an id and nothing else, so ask for that one row to label it.
  useEffect(() => {
    if (!open || !presetPatientId) {
      setPatientEcho(null);
      return;
    }
    let active = true;
    void fetchPatientOption(supabase, { id: presetPatientId, lang }).then((hit) => {
      if (active && hit) setPatientEcho({ id: hit.id, label: hit.label });
    });
    return () => { active = false; };
  }, [open, presetPatientId, lang]);

  useEffect(() => {
    if (!open) return;
    if (!branchSelectionReady || !currentBranchId || !subscription?.tenant_id) {
      setProducts([]); setProcedures([]); setServices([]); setDoctors([]); setStocks({});
      return;
    }
    supabase.from("products").select("id,sku,name_en,name_ar,selling_price,min_stock_level").eq("tenant_id", subscription.tenant_id).eq("is_active", true).is("deleted_at", null).order("name_en").limit(1000)
      .then(({ data }) => setProducts(data ?? []));
    supabase.from("procedures").select("id,name_en,name_ar,default_price,is_active,deleted_at").eq("is_active", true).is("deleted_at", null).eq("tenant_id", subscription.tenant_id).order("name_en").limit(1000)
      .then(({ data }) => setProcedures((data ?? []).filter((p: any) => p.deleted_at == null && p.is_active !== false)));
    // Services are the third billable line type. They are tenant-scoped and active, exactly
    // like products and procedures; the price comes from services.default_price.
    supabase.from("services").select("id,name_en,name_ar,default_price,is_active,deleted_at").eq("tenant_id", subscription.tenant_id).eq("is_active", true).is("deleted_at", null).order("name_en").limit(1000)
      .then(({ data }) => setServices((data ?? []).filter((s: any) => s.deleted_at == null && s.is_active !== false)));
    supabase.from("insurance_companies").select("id,name_en,name_ar,default_coverage_ratio,is_active").eq("is_active", true).order("name_en")
      .then(({ data }) => setInsuranceCompanies(data ?? []));
    // Strict doctor list via SECURITY DEFINER RPC so non-admin staff (e.g. Front Desk)
    // can see doctors without needing SELECT on other users' user_roles rows.
    supabase.rpc("list_doctors_for_branch", { _branch_id: currentBranchId }).then(({ data }) => setDoctors((data ?? []) as any));
  }, [open, branchSelectionReady, currentBranchId, subscription?.tenant_id]);

  useDataSync(["patients"], () => {
    if (open) patientSearch.reload();
  });

  useEffect(() => {
    if (!open || !branchSelectionReady || !currentBranchId) return;
    const q = supabase.from("inventory").select("product_id, quantity").eq("branch_id", currentBranchId);
    q.then(({ data }) => {
      const map: Record<string, number> = {};
      (data ?? []).forEach((x: any) => { map[x.product_id] = (map[x.product_id] ?? 0) + Number(x.quantity); });
      setStocks(map);
    });
  }, [open, branchSelectionReady, currentBranchId]);

  // Auto-fill insurance from patient
  useEffect(() => {
    if (!patientId || !branchSelectionReady || !currentBranchId) { setInsuranceCompanyId(""); setCoverageRatio(0); return; }
    supabase.from("patients").select("insurance_company_id,insurance_coverage_ratio").eq("id", patientId).eq("branch_id", currentBranchId).maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        if (data.insurance_company_id) {
          setInsuranceCompanyId(data.insurance_company_id);
          setCoverageRatio(Number(data.insurance_coverage_ratio) || 0);
        } else {
          setInsuranceCompanyId(""); setCoverageRatio(0);
        }
      });
  }, [patientId, branchSelectionReady, currentBranchId]);

  // When the insurance company changes, fetch its currently-active contract.
  // Null means "no contract" — the flat coverage path is used as a safe fallback.
  useEffect(() => {
    setManualOverride(false);
    if (!insuranceCompanyId) { setActiveContract(null); return; }
    fetchActiveContract(insuranceCompanyId).then(setActiveContract);
  }, [insuranceCompanyId]);

  // Load patient's recorded procedures (from medical records) for quick add
  useEffect(() => {
    if (!open || !patientId || !branchSelectionReady || !currentBranchId) { setPatientProcedures([]); setSelectedProcIds({}); return; }
    (async () => {
      const { data: rps, error } = await supabase
        .from("record_procedures")
        .select("id, medical_record_id, procedure_id, quantity, tooth_number, created_at, medical_records!inner(patient_id,visit_date), procedures!inner(id,name_en,name_ar,default_price,deleted_at,is_active)")
        .eq("medical_records.patient_id", patientId)
        .eq("medical_records.branch_id", currentBranchId)
        .is("procedures.deleted_at", null)
        .eq("procedures.is_active", true)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) {
        console.error("[CreateInvoiceDialog] patient procedures query failed", error);
        setPatientProcedures([]);
        setSelectedProcIds({});
        return;
      }
      setPatientProcedures(
        (rps ?? [])
          .filter((r: any) => r.procedures && r.procedures.deleted_at == null && r.procedures.is_active !== false)
          .map((r: any) => ({ ...r, visit_date: r.medical_records?.visit_date })),
      );
      setSelectedProcIds({});
    })();
  }, [open, patientId, branchSelectionReady, currentBranchId]);

  const addSelectedProcedures = () => {
    const picks = patientProcedures.filter((r) => selectedProcIds[r.id]);
    if (picks.length === 0) { toast.error(lang === "ar" ? "اختر إجراء واحد على الأقل" : "Select at least one procedure"); return; }
    const newItems: Item[] = picks.map((r) => ({
      item_type: "procedure",
      product_id: null,
      description_en: `${r.procedures?.name_en ?? "Procedure"}${r.tooth_number ? ` (#${r.tooth_number})` : ""}`,
      description_ar: `${r.procedures?.name_ar ?? r.procedures?.name_en ?? "إجراء"}${r.tooth_number ? ` (#${r.tooth_number})` : ""}`,
      quantity: Number(r.quantity) || 1,
      unit_price: Number(r.procedures?.default_price) || 0,
    }));
    setItems((prev) => {
      const filtered = prev.filter((it) => it.description_en.trim() || it.unit_price > 0);
      return [...filtered, ...newItems];
    });
    setSelectedProcIds({});
    toast.success(lang === "ar" ? `تمت إضافة ${picks.length} إجراء` : `Added ${picks.length} procedure(s)`);
  };

  const subtotal = useMemo(() => items.reduce((s, it) => s + (Number(it.quantity)||0) * (Number(it.unit_price)||0), 0), [items]);
  const discount = useMemo(() => +(subtotal * (Number(discountPct)||0) / 100).toFixed(2), [subtotal, discountPct]);
  const couponDiscount = couponInfo ? Math.min(couponInfo.amount, Math.max(0, subtotal - discount)) : 0;
  const taxBase = subtotal - discount - couponDiscount;
  const tax = useMemo(() => +(taxBase * (Number(taxPct)||0) / 100).toFixed(2), [taxBase, taxPct]);
  const total = +(subtotal - discount - couponDiscount + tax).toFixed(2);

  // Recompute per-line coverage whenever items / contract change. Keeps invoice_items
  // audit amounts in lockstep with the contract resolver.
  useEffect(() => {
    if (!insuranceCompanyId || !activeContract?.id) { setLineCoverage([]); return; }
    let cancelled = false;
    const lines: LineForCoverage[] = items.map((it) => ({
      item_type: it.item_type,
      product_id: it.item_type === "service" ? null : (it.product_id ?? null),
      line_total: (Number(it.quantity) || 0) * (Number(it.unit_price) || 0),
    }));
    resolveAllLines(activeContract.id, lines).then((res) => { if (!cancelled) setLineCoverage(res); });
    return () => { cancelled = true; };
  }, [items, activeContract?.id, insuranceCompanyId]);

  // Contract-derived claim = sum of per-line resolver outputs.
  const contractClaim = useMemo(
    () => +(lineCoverage.reduce((s, r) => s + (Number(r.covered_amount) || 0), 0)).toFixed(2),
    [lineCoverage],
  );
  // Flat fallback (legacy behaviour) — used when company is selected but no contract exists.
  const flatClaim = +(total * (Number(coverageRatio) || 0) / 100).toFixed(2);

  // Final claim: manual override wins, else contract-derived if contract exists, else flat fallback.
  const claimAmount = !insuranceCompanyId
    ? 0
    : manualOverride
      ? Math.max(0, Math.min(total, +manualClaim.toFixed(2)))
      : activeContract
        ? Math.min(total, contractClaim)
        : flatClaim;
  const patientShare = +(total - claimAmount).toFixed(2);
  const claimSource: "manual" | "contract" | "flat" | "none" =
    !insuranceCompanyId ? "none" : manualOverride ? "manual" : activeContract ? "contract" : "flat";
  // An unreachable resolver reports zero for every line. Presenting that as a
  // coverage decision bills the patient for care the contract does cover.
  const coverageUnresolved = claimSource === "contract" && lineCoverage.some((r) => r.unresolved);

  // The desk collects what the patient owes, not what the invoice totals: with a
  // claim on it, the covered part is billed to the insurer. Once the desk types an
  // amount the strip stops following the calculation, so editing a line cannot
  // silently rewrite the money they are about to take.
  useEffect(() => {
    if (collectAmountEdited.current) return;
    setCollectAmount(+Math.max(0, patientShare).toFixed(2));
  }, [patientShare]);

  useEffect(() => {
    if (!collectNow || collectMethod !== "wallet" || !patientId) { setCollectWalletBalance(null); return; }
    let active = true;
    supabase.from("patient_wallets").select("balance").eq("patient_id", patientId).maybeSingle()
      .then(({ data }) => { if (active) setCollectWalletBalance(Number((data as { balance?: number } | null)?.balance ?? 0)); });
    return () => { active = false; };
  }, [collectNow, collectMethod, patientId]);

  const updateItem = (idx: number, patch: Partial<Item>) =>
    setItems((arr) => arr.map((it, i) => (i === idx ? { ...it, ...patch } : it)));

  const pickProduct = (idx: number, productId: string) => {
    const p = products.find((x) => x.id === productId);
    if (!p) return;
    updateItem(idx, {
      item_type: "product",
      product_id: productId,
      description_en: p.name_en,
      description_ar: p.name_ar,
      unit_price: Number(p.selling_price) || 0,
    });
  };

  const pickProcedure = (idx: number, procedureId: string) => {
    const p = procedures.find((x) => x.id === procedureId);
    if (!p) return;
    updateItem(idx, {
      item_type: "procedure",
      product_id: procedureId,
      description_en: p.name_en,
      description_ar: p.name_ar || p.name_en,
      unit_price: Number(p.default_price) || 0,
    });
  };

  const pickService = (idx: number, serviceId: string) => {
    const s = services.find((x) => x.id === serviceId);
    if (!s) return;
    updateItem(idx, {
      item_type: "service",
      product_id: serviceId,
      description_en: s.name_en,
      description_ar: s.name_ar || s.name_en,
      unit_price: Number(s.default_price) || 0,
    });
    // A registered service supplies the description; collapse the free-text input again.
    setDescriptionEdit((current) => ({ ...current, [idx]: false }));
  };

  const applyCoupon = async () => {
    const code = couponCode.trim();
    if (!code) return;
    setCouponLoading(true);
    if (!branchSelectionReady || !currentBranchId) {
      toast.error(t("selectBranch"));
      return;
    }
    const { data, error } = await (supabase as any).rpc("apply_coupon_code", {
      _code: code,
      _subtotal: subtotal - discount,
      _branch_id: currentBranchId,
    });
    setCouponLoading(false);
    if (error) { toast.error(error.message); return; }
    if (!data?.ok) {
      const msg = data?.error || "invalid";
      toast.error(lang === "ar" ? `كوبون غير صالح: ${msg}` : `Invalid coupon: ${msg}`);
      setCouponInfo(null);
      return;
    }
    setCouponInfo({ id: data.coupon_id, code: data.code, amount: Number(data.discount_amount) || 0 });
    toast.success(lang === "ar" ? "تم تطبيق الكوبون" : "Coupon applied");
  };

  const save = async (status: "draft" | "pending") => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    if (!branchSelectionReady || !currentBranchId) { toast.error(t("selectBranch")); submittingRef.current = false; return; }
    const { data: patientInBranch } = await supabase.from("patients").select("id").eq("id", patientId).eq("branch_id", currentBranchId).maybeSingle();
    if (!patientInBranch) { toast.error(t("selectPatient")); submittingRef.current = false; return; }
    if (!patientId) { toast.error(t("selectPatient")); submittingRef.current = false; return; }
    if (items.length === 0 || items.every((it) => !it.description_en)) { toast.error(t("addAtLeastOneItem")); submittingRef.current = false; return; }
    const collectAmountValue = +(Number(collectAmount) || 0).toFixed(2);
    const willCollect = collectNow && status === "pending";
    let resolvedCollectionMode = collectionMode;
    if (willCollect) {
      if (collectAmountValue <= 0) { toast.error(t("amountRequired")); submittingRef.current = false; return; }
      if (collectMethod === "wallet") {
        if (collectWalletBalance === null) { toast.error(t("walletBalanceLoading")); submittingRef.current = false; return; }
        if (collectAmountValue > collectWalletBalance + 0.009) { toast.error(t("walletInsufficient")); submittingRef.current = false; return; }
      } else if (typeof (supabase as any).rpc === "function") {
        if (!resolvedCollectionMode && !collectionModeFailed) {
          const modeRes = await (supabase as any).rpc("fn_treasury_collection_mode", { _branch_id: currentBranchId });
          if (modeRes?.error) {
            toast.error(lang === "ar" ? "تعذّر تحديد مسار التحصيل" : "Could not determine the collection path");
            submittingRef.current = false;
            return;
          }
          resolvedCollectionMode = modeRes?.data === "drawer" ? "drawer" : "legacy";
          setCollectionMode(resolvedCollectionMode);
        } else if (collectionModeFailed) {
          toast.error(lang === "ar" ? "تعذّر تحديد مسار التحصيل" : "Could not determine the collection path");
          submittingRef.current = false;
          return;
        }
      }
    }
    setSaving(true);
    const invoicePayload: Record<string, unknown> = {
      patient_id: patientId,
      branch_id: currentBranchId,
      invoice_date: date,
      subtotal, discount: discount + couponDiscount, tax,
      status, notes: notes || null,
      created_by: user?.id ?? null,
      doctor_id: doctorId || null,
      insurance_company_id: insuranceCompanyId || null,
      claim_amount: insuranceCompanyId ? claimAmount : 0,
    };

    if (insuranceCompanyId) {
      invoicePayload.claim_status = "pending";
    }

    const { data: inv, error } = await supabase
      .from("invoices")
      .insert(invoicePayload as any, { defaultToNull: false })
      .select("id, invoice_number")
      .single();
    if (error || !inv) { setSaving(false); submittingRef.current = false; toast.error(error?.message ?? "Failed"); return; }

    if (couponInfo) {
      const { error: couponRedemptionError } = await (supabase as any)
        .from("coupon_redemptions")
        .insert({
          coupon_id: couponInfo.id,
          invoice_id: inv.id,
          patient_id: patientId,
          branch_id: currentBranchId,
          discount_amount: couponDiscount,
          redeemed_by: user?.id ?? null,
        });

      if (couponRedemptionError) {
        const taxWithoutCoupon = +((subtotal - discount) * (Number(taxPct) || 0) / 100).toFixed(2);
        const { data: rolledBack, error: rollbackCouponError } = await supabase
          .from("invoices")
          .update({
            discount,
            tax: taxWithoutCoupon,
          } as any)
          .eq("id", inv.id)
          .eq("branch_id", currentBranchId)
          .select("id");

        // Zero rows means the discount is still on the invoice with no redemption
        // behind it, which is the same money problem as a rejected rollback — so
        // it takes the same branch instead of the "kept without the discount" one.
        if (rollbackCouponError || rowsWritten(rolledBack) === 0) {
          setSaving(false);
          submittingRef.current = false;
          toast.error(
            lang === "ar"
              ? "تعذر تسجيل الكوبون وإلغاء خصمه تلقائيًا. راجع الفاتورة قبل المتابعة."
              : "Coupon redemption failed and its discount could not be removed automatically. Review the invoice before continuing.",
          );
          return;
        }

        setCouponInfo(null);
        setCouponCode("");
        toast.warning(
          lang === "ar"
            ? "لم يتم تسجيل الكوبون، لذلك تم إنشاء الفاتورة بدون خصم الكوبون."
            : "The coupon could not be redeemed, so the invoice was kept without the coupon discount.",
        );
      }
    }

    // Per-line audit coverage so SUM(insurance_covered_amount) === invoices.claim_amount.
    // - contract mode: use resolver outputs directly
    // - manual / flat fallback: distribute claim proportionally to gross line totals
    const grossPerLine = items
      .filter((it) => it.description_en.trim())
      .map((it) => (Number(it.quantity) || 0) * (Number(it.unit_price) || 0));
    let perLineCovered: number[];
    let perLineRuleId: (string | null)[];
    if (insuranceCompanyId && activeContract && !manualOverride) {
      // align with current resolver output, but cap to claimAmount in case of rounding drift
      const raw = items
        .map((it, i) => ({ it, cov: lineCoverage[i] }))
        .filter(({ it }) => it.description_en.trim());
      perLineCovered = raw.map(({ cov }) => Number(cov?.covered_amount) || 0);
      perLineRuleId = raw.map(({ cov }) => cov?.rule_id ?? null);
      // Force sum == claimAmount (correct last non-zero on rounding drift).
      const sum = +perLineCovered.reduce((a, b) => a + b, 0).toFixed(2);
      const drift = +(claimAmount - sum).toFixed(2);
      if (drift !== 0) {
        for (let i = perLineCovered.length - 1; i >= 0; i--) {
          if (grossPerLine[i] > 0) { perLineCovered[i] = +(perLineCovered[i] + drift).toFixed(2); break; }
        }
      }
    } else if (insuranceCompanyId && claimAmount > 0) {
      perLineCovered = distributeClaim(grossPerLine, claimAmount);
      perLineRuleId = grossPerLine.map(() => null);
    } else {
      perLineCovered = grossPerLine.map(() => 0);
      perLineRuleId = grossPerLine.map(() => null);
    }

    const rows = items
      .filter((it) => it.description_en.trim())
      .map((it, i) => ({
        invoice_id: inv.id,
        item_type: it.item_type,
        product_id: it.item_type === "product" ? (it.product_id ?? null) : null,
        description_en: it.description_en,
        description_ar: it.description_ar || null,
        quantity: Number(it.quantity) || 1,
        unit_price: Number(it.unit_price) || 0,
        insurance_covered_amount: perLineCovered[i] || 0,
        insurance_rule_id: perLineRuleId[i] ?? null,
      }));
    if (rows.length) {
      const { error: e2 } = await supabase.from("invoice_items").insert(rows as any);
      if (e2) { setSaving(false); submittingRef.current = false; toast.error(e2.message); return; }
    }

    // Product stock is posted by a protected invoice workflow RPC. This keeps
    // invoice permissions separate from manual inventory-adjustment permissions.
    if (status !== "draft" && rows.some((it) => it.item_type === "product" && it.product_id)) {
      const { error: inventoryError } = await supabase.rpc("consume_invoice_products", {
        p_invoice_id: inv.id,
      });
      if (inventoryError) {
        toast.error(inventoryError.message);
      } else {
        notifyDataChange("inventory");
      }
    }

    // The invoice exists, so the collection can point at it. A rejected payment
    // leaves the invoice standing -- reporting that as one red toast, or as a
    // success, would hide money the desk still has to take.
    let paymentFailed = false;
    let paymentFailureCopy: string | null = null;
    if (willCollect) {
      if (collectMethod !== "wallet" && resolvedCollectionMode === "drawer") {
        const { error: paymentError } = await (supabase as any).rpc("fn_treasury_payment_collect", {
          _branch_id: currentBranchId,
          _patient_id: patientId,
          _invoice_id: inv.id,
          _splits: [
            {
              amount: collectAmountValue,
              payment_method: collectMethod,
              reference_number: collectRef || null,
              notes: null,
            },
          ],
          _idempotency_key: crypto.randomUUID(),
          _request_id: crypto.randomUUID(),
          _payment_date: date,
          _shift_id: null,
          _notes: null,
        });
        if (paymentError) {
          paymentFailed = true;
          paymentFailureCopy = collectionRefusal(paymentError.message, lang);
        } else {
          notifyDataChange("payments");
        }
      } else {
        const { error: paymentError } = await supabase.from("payments").insert([buildPaymentRow({
          patientId,
          invoiceId: inv.id,
          branchId: currentBranchId,
          date,
          amount: collectAmountValue,
          method: collectMethod,
          reference: collectRef,
          receivedBy: user?.id ?? null,
        })] as any);
        if (paymentError) paymentFailed = true;
        else notifyDataChange("payments");
      }
    }

    setSaving(false);
    submittingRef.current = false;
    if (collectNow && status === "draft") toast.info(t("draftSavedNoPayment"));
    {
      const num = String(inv.invoice_number ?? "");
      const isTemp = !num || /^TMP[-_]/i.test(num);
      toast.success(
        isTemp
          ? (t("invoice") + " " + (t("save") ?? "created"))
          : `${t("invoice")} ${num}`,
      );
    }
    if (paymentFailed) toast.error(paymentFailureCopy ?? t("paymentNotRecorded"));
    setItems([{ item_type: "service", description_en: "", description_ar: "", quantity: 1, unit_price: 0 }]);
    setCollectNow(false); setCollectRef(""); setCollectMethod("cash"); setCollectWalletBalance(null);
    collectAmountEdited.current = false;
    setDiscountPct(0); setTaxPct(0); setNotes(""); setPatientId(""); setDoctorId("");
    setInsuranceCompanyId(""); setCoverageRatio(0);
    setActiveContract(null); setLineCoverage([]); setManualOverride(false); setManualClaim(0);
    setCouponCode(""); setCouponInfo(null);
    onSaved(inv.id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-border px-6 py-4"><DialogTitle>{t("newInvoice")}</DialogTitle></DialogHeader>

        <div data-testid="invoice-dialog-body" className="min-h-0 flex-1 overflow-y-auto px-6 py-4 pe-1">
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="space-y-2">
            <Label>{t("patientName")}</Label>
            <Combobox
              value={patientId}
              onChange={(v) => {
                const picked = patientSearch.options.find((p) => p.id === v);
                setPatientEcho(picked ? { id: picked.id, label: picked.label } : null);
                setPatientId(v);
              }}
              options={patientSearch.options.map((p) => ({
                // UX fix: this picker identifies who the invoice is for, not where
                // they sit in the clinic numbering -- show just the name, matching the
                // "referred by" and appointment-booking pickers; "#N" stays on Patients.
                value: p.id,
                label: p.label,
                // Two patients can share a name; the number they were found by says
                // which one this invoice is about to charge.
                detail: p.phone ?? undefined,
              }))}
              placeholder={t("selectPatient")}
              searchPlaceholder={lang === "ar" ? "ابحث عن مريض..." : "Search patient..."}
              emptyText={patientSearch.failed ? pickerCopy.failed : pickerCopy.empty}
              searchingText={pickerCopy.searching}
              hintText={
                patientSearch.options.length >= PATIENT_PICKER_LIMIT ? pickerCopy.truncated : undefined
              }
              selectedLabel={pickedPatientLabel(patientEcho, patientSearch.options, patientId)}
              searching={patientSearch.searching}
              onSearch={(term) => patientSearch.search(term)}
            />
          </div>
          <div className="space-y-2">
            <Label>{t("invoiceDate")}</Label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>
              {lang === "ar" ? "الطبيب المعالج" : "Attending Doctor"}
              <span className="ms-1 text-xs text-muted-foreground">
                ({lang === "ar" ? "اختياري" : "Optional"})
              </span>
            </Label>
            <Combobox
              value={doctorId || "__none__"}
              onChange={(v) => setDoctorId(v === "__none__" ? "" : v)}
              options={[
                { value: "__none__", label: lang === "ar" ? "بدون طبيب / بيع عام" : "No Doctor / General Sale" },
                ...doctors.map((d) => ({ value: d.id, label: doctorDisplayName(d, lang) })),
              ]}
              placeholder={lang === "ar" ? "اختر الطبيب" : "Select doctor"}
              searchPlaceholder={lang === "ar" ? "ابحث عن طبيب..." : "Search doctor..."}
              emptyText={lang === "ar" ? "لا يوجد أطباء" : "No doctors found"}
            />
          </div>
        </div>

        {showAdvanced && (
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>{t("insuranceCompany")}</Label>
            <Select
              value={insuranceCompanyId || "__none__"}
              onValueChange={(v) => {
                if (v === "__none__") { setInsuranceCompanyId(""); setCoverageRatio(0); return; }
                setInsuranceCompanyId(v);
                const c = insuranceCompanies.find((x) => x.id === v);
                if (c) setCoverageRatio(Number(c.default_coverage_ratio) || 0);
              }}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">{t("noInsurance")}</SelectItem>
                {insuranceCompanies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{lang === "ar" ? (c.name_ar || c.name_en) : c.name_en}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{t("coverageRatio")} <span className="text-xs text-muted-foreground">{lang === "ar" ? "(احتياطي إذا لا يوجد عقد)" : "(fallback if no contract)"}</span></Label>
            <NumberInput value={coverageRatio} onChange={setCoverageRatio} disabled={!insuranceCompanyId || !!activeContract} />
            {insuranceCompanyId && (
              <div className="text-[11px] text-muted-foreground">
                {activeContract
                  ? <>📄 {lang === "ar" ? "العقد النشط:" : "Active contract:"} <span className="font-medium text-foreground">{lang === "ar" ? (activeContract.name_ar || activeContract.name_en) : activeContract.name_en}</span> · {activeContract.default_coverage_percent}% {lang === "ar" ? "افتراضي" : "default"}</>
                  : <>⚠ {lang === "ar" ? "لا يوجد عقد نشط — استخدام النسبة الثابتة." : "No active contract — using flat coverage."}</>}
              </div>
            )}
          </div>
        </div>
        )}

        {patientId && patientProcedures.length > 0 && (
          <div className="border border-border rounded-lg overflow-hidden">
            <div className="flex items-center justify-between bg-muted/50 px-3 py-2">
              <div className="text-sm font-medium">
                {lang === "ar" ? "إجراءات المريض المسجّلة" : "Patient's recorded procedures"}
                <span className="ms-2 text-xs text-muted-foreground">({patientProcedures.length})</span>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={addSelectedProcedures}>
                <Plus className="me-1 size-4" />
                {lang === "ar" ? "إضافة المحدد للفاتورة" : "Add selected to invoice"}
              </Button>
            </div>
            <div className="max-h-48 overflow-y-auto divide-y divide-border">
              {patientProcedures.map((r) => {
                const checked = !!selectedProcIds[r.id];
                const name = lang === "ar" ? (r.procedures?.name_ar || r.procedures?.name_en) : (r.procedures?.name_en || r.procedures?.name_ar);
                return (
                  <label key={r.id} className="flex items-center gap-3 px-3 py-2 hover:bg-muted/30 cursor-pointer text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => setSelectedProcIds((s) => ({ ...s, [r.id]: e.target.checked }))}
                      className="size-4"
                    />
                    <span className="flex-1 truncate">
                      {name || "—"}
                      {r.tooth_number && <span className="text-xs text-muted-foreground"> · #{r.tooth_number}</span>}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">× {Number(r.quantity)}</span>
                    <span className="text-xs text-muted-foreground">{r.visit_date ? new Date(r.visit_date).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-US") : ""}</span>
                    <span className="font-medium tabular-nums w-24 text-end">{formatMoney(Number(r.procedures?.default_price) || 0, lang)}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="border border-border rounded-lg overflow-hidden">
          <div className="hidden md:grid grid-cols-12 items-center gap-3 bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground">
            <div className="col-span-2 min-w-0">{t("itemType")}</div>
            <div className="col-span-3 min-w-0">{t("description")}</div>
            <div className="col-span-2 min-w-0 text-end">{t("quantity")}</div>
            <div className="col-span-2 min-w-0 text-end">{t("unitPrice")}</div>
            <div className="col-span-2 min-w-0 text-end">{t("total")}</div>
            <div className="col-span-1 min-w-0"></div>
          </div>
          {items.map((it, idx) => (
            <div key={idx} data-testid="invoice-item-row" className="grid grid-cols-1 items-start gap-3 border-t border-border px-3 py-3 md:grid-cols-12">
              <div className="min-w-0 md:col-span-2">
                <div className="mb-1 text-[11px] text-muted-foreground md:hidden">{t("itemType")}</div>
                <Select value={it.item_type} onValueChange={(v) => updateItem(idx, { item_type: v as Item["item_type"], product_id: v === "product" ? it.product_id : null })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="service">{t("service")}</SelectItem>
                    <SelectItem value="product">{t("product")}</SelectItem>
                    <SelectItem value="procedure">{t("procedure")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div data-testid="invoice-item-description" className="grid min-w-0 gap-1 md:col-span-3">
                <div className="text-[11px] text-muted-foreground md:hidden">{t("description")}</div>
                {it.item_type === "product" ? (
                  <Select value={it.product_id ?? ""} onValueChange={(v) => pickProduct(idx, v)}>
                    <SelectTrigger><SelectValue placeholder={t("selectProduct")} /></SelectTrigger>
                    <SelectContent>
                      {products.map((p) => {
                        const qty = stocks[p.id] ?? 0;
                        const low = qty <= (p.min_stock_level ?? 0);
                        return (
                          <SelectItem key={p.id} value={p.id}>
                            <span className="flex items-center gap-2">
                              <span>{lang === "ar" ? p.name_ar : p.name_en}</span>
                              <span className={`text-[10px] tabular-nums ${qty <= 0 ? "text-destructive" : low ? "text-warning" : "text-muted-foreground"}`}>
                                · {t("available")}: {qty}
                              </span>
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                ) : it.item_type === "procedure" ? (
                  <Select value={it.product_id ?? ""} onValueChange={(v) => pickProcedure(idx, v)}>
                    <SelectTrigger><SelectValue placeholder={lang === "ar" ? "اختر إجراء" : "Select procedure"} /></SelectTrigger>
                    <SelectContent>
                      {procedures.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          <span className="flex items-center gap-2">
                            <span>{lang === "ar" ? (p.name_ar || p.name_en) : p.name_en}</span>
                            <span className="text-[10px] tabular-nums text-muted-foreground">· {formatMoney(Number(p.default_price)||0, lang)}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="space-y-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <Select
                        value={it.product_id ?? "__none__"}
                        onValueChange={(v) => {
                          if (v === "__none__") {
                            updateItem(idx, { product_id: null });
                            setDescriptionEdit((current) => ({ ...current, [idx]: true }));
                            return;
                          }
                          pickService(idx, v);
                        }}
                      >
                        <SelectTrigger className="w-auto min-w-0 flex-1"><SelectValue placeholder={lang === "ar" ? "اختر خدمة" : "Select service"} /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">{lang === "ar" ? "بند مخصص" : "Custom line"}</SelectItem>
                          {services.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              <span className="flex items-center gap-2">
                                <span>{lang === "ar" ? (s.name_ar || s.name_en) : s.name_en}</span>
                                <span className="text-[10px] tabular-nums text-muted-foreground">· {formatMoney(Number(s.default_price) || 0, lang)}</span>
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        aria-label={lang === "ar" ? "تعديل الوصف" : "Edit description"}
                        aria-pressed={Boolean(descriptionEdit[idx])}
                        onClick={() => setDescriptionEdit((current) => ({ ...current, [idx]: !current[idx] }))}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    </div>
                    {(!it.product_id || descriptionEdit[idx]) && (
                      <Input value={it.description_en} placeholder="Description" onChange={(e) => updateItem(idx, { description_en: e.target.value, description_ar: e.target.value })} />
                    )}
                  </div>
                )}
              </div>
              <div className="min-w-0 md:col-span-2">
                <div className="mb-1 text-[11px] text-muted-foreground md:hidden">{t("quantity")}</div>
                <NumberInput className="w-full text-end" value={it.quantity} onChange={(v) => updateItem(idx, { quantity: v })} />
              </div>
              <div className="min-w-0 md:col-span-2">
                <div className="mb-1 text-[11px] text-muted-foreground md:hidden">{t("unitPrice")}</div>
                <NumberInput className="w-full text-end" value={it.unit_price} onChange={(v) => updateItem(idx, { unit_price: v })} />
              </div>
              <div className="min-w-0 self-center md:col-span-2 md:text-end">
                <div className="mb-1 text-[11px] text-muted-foreground md:hidden">{t("total")}</div>
                <div className="font-medium tabular-nums">
                  {formatMoney((Number(it.quantity)||0) * (Number(it.unit_price)||0), lang)}
                </div>
              </div>
              <div className="flex min-w-0 justify-end self-center md:col-span-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={lang === "ar" ? "حذف البند" : "Remove item"}
                  onClick={() => setItems((a) => a.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
          ))}
          <div className="px-3 py-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" onClick={() => setItems((a) => [...a, { item_type: "service", description_en: "", description_ar: "", quantity: 1, unit_price: 0 }])}>
              <Plus className="me-2 size-4" />{t("addItem")}
            </Button>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>{t("notes")}</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={4} />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t("subtotal")}</span>
              <span className="font-medium tabular-nums">{formatMoney(subtotal, lang)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{t("discount")} %</span>
              <NumberInput className="w-24 text-end" value={discountPct} onChange={setDiscountPct} />
              <span className="font-medium tabular-nums w-28 text-end">- {formatMoney(discount, lang)}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowAdvanced(v => !v)}
              className="w-full flex items-center justify-between text-xs text-primary hover:underline pt-1"
              aria-expanded={showAdvanced}
            >
              <span>{lang === "ar" ? "خيارات متقدمة (تأمين / كوبون / ضريبة)" : "Advanced options (insurance / coupon / tax)"}</span>
              <ChevronDown className={`size-4 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
            </button>
            {showAdvanced && (
            <>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{t("tax")} %</span>
              <NumberInput className="w-24 text-end" value={taxPct} onChange={setTaxPct} />
              <span className="font-medium tabular-nums w-28 text-end">+ {formatMoney(tax, lang)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground shrink-0">{lang === "ar" ? "كوبون" : "Coupon"}</span>
              <Input
                className="h-9 flex-1"
                value={couponCode}
                onChange={(e) => { setCouponCode(e.target.value); if (couponInfo) setCouponInfo(null); }}
                placeholder={lang === "ar" ? "أدخل الكود" : "Enter code"}
              />
              {couponInfo ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => { setCouponInfo(null); setCouponCode(""); }}>{lang === "ar" ? "إزالة" : "Remove"}</Button>
              ) : (
                <Button type="button" size="sm" variant="outline" disabled={couponLoading || !couponCode.trim()} onClick={applyCoupon}>{lang === "ar" ? "تطبيق" : "Apply"}</Button>
              )}
            </div>
            {couponInfo && (
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{lang === "ar" ? `خصم الكوبون (${couponInfo.code})` : `Coupon discount (${couponInfo.code})`}</span>
                <span className="font-medium tabular-nums w-28 text-end text-success">- {formatMoney(couponDiscount, lang)}</span>
              </div>
            )}
            {insuranceCompanyId && (
              <>
                <div className="flex items-center justify-between text-sm border-t border-border pt-2 gap-2">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    {t("insuranceShare")}
                    {claimSource === "contract" && !coverageUnresolved && (
                      <Badge variant="outline" className="text-[10px] border-success text-success">{lang === "ar" ? "من العقد" : "Contract"}</Badge>
                    )}
                    {coverageUnresolved && (
                      <Badge variant="outline" className="text-[10px] border-destructive text-destructive">{lang === "ar" ? "لم تُحسب" : "Not resolved"}</Badge>
                    )}
                    {claimSource === "manual" && (
                      <Badge variant="outline" className="text-[10px] border-warning text-warning">{lang === "ar" ? "تعديل يدوي" : "Manual"}</Badge>
                    )}
                    {claimSource === "flat" && (
                      <Badge variant="outline" className="text-[10px]">{lang === "ar" ? `ثابت ${coverageRatio}%` : `Flat ${coverageRatio}%`}</Badge>
                    )}
                  </span>
                  {manualOverride ? (
                    <NumberInput
                      className="w-32 text-end"
                      value={manualClaim}
                      onChange={(v) => setManualClaim(Math.max(0, Math.min(total, Number(v) || 0)))}
                    />
                  ) : (
                    <span className="font-medium tabular-nums text-success">{formatMoney(claimAmount, lang)}</span>
                  )}
                </div>
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => {
                      if (manualOverride) { setManualOverride(false); }
                      else { setManualClaim(claimAmount); setManualOverride(true); }
                    }}
                  >
                    {manualOverride
                      ? (lang === "ar" ? "استعادة من العقد" : "Reset to contract")
                      : (lang === "ar" ? "تعديل يدوي للمبلغ" : "Override manually")}
                  </button>
                  <span className="text-muted-foreground">
                    {t("patientShare")}: <span className="font-medium tabular-nums text-foreground">{formatMoney(patientShare, lang)}</span>
                  </span>
                </div>
                {coverageUnresolved && (
                  <p role="alert" className="text-xs text-destructive">
                    {lang === "ar"
                      ? "تعذّر حساب تغطية التعاقد، لذلك المعروض ٠. هذا ليس قرار تغطية: راجع التعاقد أو اضبط المبلغ يدويًا قبل الحفظ."
                      : "Contract coverage could not be calculated, so the amount shown is 0. That is not a coverage decision: check the contract or set the amount manually before saving."}
                  </p>
                )}
              </>
            )}
            </>
            )}
            <div className="flex items-center justify-between text-base font-bold border-t border-border pt-2">
              <span>{t("finalTotal")}</span>
              <span className="tabular-nums text-primary">{formatMoney(total, lang)}</span>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-border">
          <label className="flex flex-wrap items-center gap-2 px-3 py-2 cursor-pointer">
            <input type="checkbox" className="size-4" checked={collectNow} onChange={(e) => setCollectNow(e.target.checked)} />
            <span className="text-sm font-medium">{t("collectNow")}</span>
            <span className="text-xs text-muted-foreground">{t("collectNowHint")}</span>
          </label>
          {collectNow && (
            <div className="grid sm:grid-cols-3 gap-3 border-t border-border px-3 pb-3 pt-3">
              <div className="space-y-2">
                <Label>{t("amount")}</Label>
                <NumberInput
                  value={collectAmount}
                  onChange={(v) => { collectAmountEdited.current = true; setCollectAmount(Number(v) || 0); }}
                />
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  {t("patientShare")}: {formatMoney(Math.max(0, patientShare), lang)}
                </p>
              </div>
              <div className="space-y-2">
                <Label>{t("method")}</Label>
                <Select value={collectMethod} onValueChange={(v) => setCollectMethod(v as PaymentMethod)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">{t("cash")}</SelectItem>
                    <SelectItem value="card">{t("card")}</SelectItem>
                    <SelectItem value="bank_transfer">{t("bankTransfer")}</SelectItem>
                    <SelectItem value="insurance">{t("insurance")}</SelectItem>
                    <SelectItem value="wallet">{t("wallet")}</SelectItem>
                  </SelectContent>
                </Select>
                {collectMethod === "wallet" && (
                  <p className={`text-[11px] tabular-nums ${
                    collectWalletBalance !== null && collectAmount > collectWalletBalance + 0.009 ? "text-destructive" : "text-muted-foreground"
                  }`}>
                    {t("walletBalanceLabel")}: {collectWalletBalance === null ? t("walletBalanceLoading") : collectWalletBalance.toFixed(2)}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label>{t("referenceNumber")}</Label>
                <Input dir="auto" value={collectRef} onChange={(e) => setCollectRef(e.target.value)} maxLength={60} />
              </div>
            </div>
          )}
        </div>
        </div>

        <DialogFooter className="border-t border-border px-6 py-4">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t("cancel")}</Button>
          <Button type="button" variant="outline" onClick={() => save("draft")} disabled={saving}>{t("saveDraft")}</Button>
          <Button
            type="button"
            className="gradient-primary text-primary-foreground"
            onClick={() => save("pending")}
            disabled={saving || (collectNow && collectMethod === "wallet" && collectWalletBalance === null)}
          >{collectNow ? t("saveAndCollect") : t("save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
