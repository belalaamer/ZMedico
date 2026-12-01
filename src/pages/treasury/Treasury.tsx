import { useEffect, useRef, useState } from "react";
import { useDataSync } from "@/lib/dataSync";
import { Banknote, ArrowDownToLine, ArrowUpFromLine, TrendingUp, ArrowLeftRight, Lock, HandCoins } from "lucide-react";
import { Link } from "react-router-dom";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/contexts/I18nContext";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatMoney, formatDateTime } from "@/lib/format";
import { dropReversedPairs } from "@/lib/treasuryVisibility";
import { enumCopy, TREASURY_TX_TYPE_KEY } from "@/lib/enumKeys";
import { TransferDialog } from "./TransferDialog";
import { RowActions } from "@/components/RowActions";
import { Can } from "@/components/Can";
import { notConfirmedCopy, rowsWritten } from "@/lib/writeOutcome";

// One treasury holds one currency, so any branch total has to stay split by
// currency: a number that adds EGP to USD does not exist in any ledger.
type MoneyByCurrency = Record<string, number>;

const addMoney = (into: MoneyByCurrency, currency: string, amount: number) => {
  into[currency] = (into[currency] ?? 0) + amount;
};

export default function Treasury() {
  const { t, lang } = useI18n();
  const { currentBranchId, branchSelectionReady } = useBranch();
  const { user } = useAuth();
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [adj, setAdj] = useState({ open: false, type: "income", amount: 0, desc_en: "", desc_ar: "", treasury_id: "" });
  const [adjIsCash, setAdjIsCash] = useState<"cash" | "non_cash">("cash");
  const [today, setToday] = useState<{ income: MoneyByCurrency; expense: MoneyByCurrency }>({ income: {}, expense: {} });
  const [transferOpen, setTransferOpen] = useState(false);
  const [pendingSettlement, setPendingSettlement] = useState<string[]>([]);
  // Unlike TransferDialog, the manual adjustment had no in-flight guard: a
  // double click posted the ledger entry twice.
  const adjSubmittingRef = useRef(false);
  const [adjSaving, setAdjSaving] = useState(false);
  const loadRequestRef = useRef(0);

  const load = async () => {
    const requestId = ++loadRequestRef.current;
    const branchId = currentBranchId;
    if (!branchSelectionReady || !branchId) {
      setTreasuries([]);
      setTxs([]);
      setToday({ income: {}, expense: {} });
      return;
    }
    const { data: cycleRows, error: cycleError } = await (supabase as any).rpc("fn_financial_cycle_current", {
      _branch_id: branchId,
    });
    if (cycleError) {
      setTreasuries([]); setTxs([]); setToday({ income: {}, expense: {} });
      toast.error(cycleError.message);
      return;
    }
    const currentCycleId = (cycleRows ?? [])[0]?.cycle_id as string | undefined;
    const { data: configuredCycles, error: configuredCyclesError } = await (supabase as any).rpc("fn_financial_cycles_for_branch", {
      _branch_id: branchId,
    });
    if (configuredCyclesError) {
      setTreasuries([]); setTxs([]); setToday({ income: {}, expense: {} });
      toast.error(configuredCyclesError.message);
      return;
    }
    let tq = supabase.from("treasury").select("*").eq("branch_id", branchId).is("deleted_at", null).order("created_at");
    if (currentCycleId) tq = tq.eq("financial_cycle_id", currentCycleId);
    else if ((configuredCycles ?? []).length > 0) {
      setTreasuries([]); setTxs([]); setToday({ income: {}, expense: {} });
      return;
    } else {
      tq = tq.eq("is_active", true);
    }
    const { data: trs, error: trsError } = await tq;
    if (trsError) { toast.error(trsError.message); return; }
    if (requestId !== loadRequestRef.current) return;
    setTreasuries(trs ?? []);
    // The generic transfer is not a custody settlement. Fetch the read model
    // that names drawers with a closed, unsettled shift and disable them in
    // the transfer dialog; the database guard remains the authority.
    void (supabase as any).rpc("fn_treasury_shift_state_v2", { _branch_id: branchId })
      .then(({ data }: any) => {
        if (requestId !== loadRequestRef.current) return;
        setPendingSettlement(
          (data ?? [])
            .filter((r: any) => r.last_status === "closed_pending_settlement")
            .map((r: any) => r.treasury_id),
        );
      })
      .catch(() => { /* the server guard still prevents the transfer */ });

    const ids = (trs ?? []).map((t: any) => t.id);
    if (ids.length) {
      // treasury_transactions is scoped through its parent treasury; it has no branch_id column.
      const { data: tx, error: txError } = await supabase.from("treasury_transactions").select("*").in("treasury_id", ids).order("created_at", { ascending: false }).limit(100);
      if (txError) { toast.error(txError.message); return; }
      // Hide reversed rows and the rows they reverse, for expenses and payments
      // alike: voiding an invoice posts a payment_reversal next to the original
      // cash-in, and both used to sit on the desk inflating each card.
      const visible = dropReversedPairs(tx ?? []);
      if (requestId !== loadRequestRef.current) return;
      setTxs(visible);

      const startISO = new Date(new Date().setHours(0,0,0,0)).toISOString();
      const { data: tt, error: ttError } = await supabase.from("treasury_transactions").select("transaction_type,amount,reference_type,reference_id,created_at,treasury_id").in("treasury_id", ids).gte("created_at", startISO);
      if (ttError) { toast.error(ttError.message); return; }
      const ttVisible = dropReversedPairs(tt ?? []);
      const currencyOfTreasury = new Map((trs ?? []).map((tr: any) => [tr.id as string, String(tr.currency || "EGP")]));
      const inc: MoneyByCurrency = {};
      const exp: MoneyByCurrency = {};
      for (const r of ttVisible as any[]) {
        // Internal transfers move cash between our own tills. Counting both
        // legs here turns a settlement into today's income and expense.
        if (r.reference_type === "transfer") continue;
        const currency = currencyOfTreasury.get(r.treasury_id) ?? "EGP";
        if (r.transaction_type === "income") addMoney(inc, currency, Number(r.amount));
        else if (r.transaction_type === "expense") addMoney(exp, currency, Number(r.amount));
      }
      if (requestId !== loadRequestRef.current) return;
      setToday({ income: inc, expense: exp });
    } else {
      setTxs([]); setToday({ income: {}, expense: {} });
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line */ }, [branchSelectionReady, currentBranchId]);
  useDataSync(["treasury_transactions", "payments", "expenses"], () => { void load(); });

  const softDeleteTreasury = async (tr: any): Promise<void> => {
    if (!branchSelectionReady || !currentBranchId || tr.branch_id !== currentBranchId) { toast.error(t("selectBranch")); return; }
    const { count } = await supabase.from("treasury_transactions").select("id", { count: "exact", head: true }).eq("treasury_id", tr.id);
    if ((count ?? 0) > 0) { toast.error(t("transactionsExist")); return; }
    // deleted_at is no longer in the authenticated column allowlist. The
    // reviewed RPC repeats the same empty-history/open-shift checks under a row
    // lock and records the archive without restoring table-level UPDATE.
    const { data, error } = await (supabase as any).rpc("fn_treasury_archive", {
      _treasury_id: tr.id,
    });
    if (error) { toast.error(error.message); return; }
    if (rowsWritten(data) === 0) { toast.error(notConfirmedCopy(lang, "delete")); load(); return; }
    toast.success(t("delete")); load();
  };

  const cashByCurrency: MoneyByCurrency = {};
  const nonCashByCurrency: MoneyByCurrency = {};
  for (const tr of treasuries) {
    const currency = String(tr.currency || "EGP");
    addMoney(cashByCurrency, currency, Number(tr.current_balance));
    addMoney(nonCashByCurrency, currency, Number(tr.non_cash_balance ?? 0));
  }
  const defaultCurrency = String(treasuries[0]?.currency || "EGP");
  const currencyById = new Map(treasuries.map((tr) => [tr.id as string, String(tr.currency || "EGP")]));

  // One line per currency. A branch that holds a single currency — which is every
  // branch today — sees exactly the same card it saw before.
  const moneyLines = (m: MoneyByCurrency) => {
    const entries = Object.entries(m);
    const rows: [string, number][] = entries.length ? entries : [[defaultCurrency, 0]];
    return rows.map(([currency, value]) => ({ currency, text: formatMoney(value, lang, currency) }));
  };

  const submitAdj = async () => {
    if (adjSubmittingRef.current) return;
    if (!branchSelectionReady || !currentBranchId) { toast.error(t("selectBranch")); return; }
    if (!adj.treasury_id || !adj.amount || !adj.desc_en) { toast.error(t("fillAllFields")); return; }
    adjSubmittingRef.current = true;
    setAdjSaving(true);
    try {
    const { error } = await supabase.rpc("add_treasury_tx", {
      _treasury_id: adj.treasury_id,
      _type: adj.type,
      _amount: adj.amount,
      _ref_type: "manual",
      _ref_id: null,
      _desc_en: adj.desc_en,
      _desc_ar: adj.desc_ar || adj.desc_en,
      _by: user?.id ?? null,
      _is_cash: adjIsCash === "cash",
    } as any);
    if (error) { toast.error(error.message); return; }
    toast.success(t("save"));
    setAdj({ open: false, type: "income", amount: 0, desc_en: "", desc_ar: "", treasury_id: "" });
    load();
    } finally {
      adjSubmittingRef.current = false;
      setAdjSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{t("treasury")}</h1>
        </div>
        <div className="flex gap-2">
          <Can permission="treasury.shift.use">
            <Button variant="outline" asChild>
              <Link to="/treasury/shift">
                <HandCoins className="me-2 size-4" />{t("shiftDesk")}
              </Link>
            </Button>
          </Can>
          <Button variant="outline" asChild>
            <Link to="/treasury/daily-close">
              <Lock className="me-2 size-4" />{t("dailyClose")}
            </Link>
          </Button>
          <Can permission="treasury.tx.write">
            <Button variant="outline" onClick={() => setTransferOpen(true)} disabled={treasuries.length < 2}>
              <ArrowLeftRight className="me-2 size-4" />{t("transferFunds")}
            </Button>
          </Can>
          <Can permission="treasury.tx.write">
            <Dialog open={adj.open} onOpenChange={(v) => { if (!adjSubmittingRef.current) setAdj({ ...adj, open: v }); }}>
            <DialogTrigger asChild>
              <Button className="gradient-primary text-primary-foreground">{t("adjust")}</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>{t("adjust")}</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label>{t("treasury")}</Label>
                  <Select value={adj.treasury_id} onValueChange={(v) => setAdj({ ...adj, treasury_id: v })}>
                    <SelectTrigger><SelectValue placeholder={t("selectTreasury")} /></SelectTrigger>
                    <SelectContent>{treasuries.map((tr) => <SelectItem key={tr.id} value={tr.id}>{lang === "ar" ? tr.name_ar : tr.name_en}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>{t("transactionType")}</Label>
                    <Select value={adj.type} onValueChange={(v) => setAdj({ ...adj, type: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="income">{t("income")}</SelectItem>
                        <SelectItem value="expense">{t("expense")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>{t("amount")}</Label>
                    <Input type="number" min={0.01} step="0.01" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: Number(e.target.value) })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{t("cashOrNonCash")}</Label>
                  <Select value={adjIsCash} onValueChange={(v) => setAdjIsCash(v as "cash" | "non_cash")}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cash">{t("cash")}</SelectItem>
                      <SelectItem value="non_cash">{t("nonCash")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{t("description")}</Label>
                  <Input value={adj.desc_en} onChange={(e) => setAdj({ ...adj, desc_en: e.target.value, desc_ar: e.target.value })} maxLength={200} />
                </div>
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setAdj({ ...adj, open: false })} disabled={adjSaving}>{t("cancel")}</Button>
                <Button className="gradient-primary text-primary-foreground" onClick={submitAdj} disabled={adjSaving}>{t("save")}</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          </Can>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
      // These two cards add every till's whole history together, so they are
      // titled as history: the number a cashier is accountable for right now is
      // on the shift desk, not here.
      { label: t("cashBalanceCumulative"), money: cashByCurrency, icon: Banknote, tone: "from-primary to-primary-glow" },
      { label: t("nonCashBalanceCumulative"), money: nonCashByCurrency, icon: Banknote, tone: "from-info to-info" },
          { label: t("todayIncome"), money: today.income, icon: ArrowDownToLine, tone: "from-success to-success" },
          { label: t("todayExpenses"), money: today.expense, icon: ArrowUpFromLine, tone: "from-destructive to-destructive" },
        ].map((m) => (
          <Card key={m.label} className="p-4 shadow-card">
            <div className="flex items-start justify-between">
              <div className="text-xs font-medium text-muted-foreground">{m.label}</div>
              <div className={`size-8 rounded-lg bg-gradient-to-br ${m.tone} text-white flex items-center justify-center`}>
                <m.icon className="size-4" />
              </div>
            </div>
            <div className="mt-2 space-y-0.5">
              {moneyLines(m.money).map((line) => (
                <div key={line.currency} className="text-xl font-bold tabular-nums leading-tight">{line.text}</div>
              ))}
            </div>
          </Card>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="p-4 shadow-card lg:col-span-1 space-y-3">
          <h2 className="font-semibold">{t("treasury")}</h2>
          {treasuries.length === 0 ? (
            <div className="text-sm text-muted-foreground">—</div>
          ) : treasuries.map((tr) => (
            <div key={tr.id} className="border border-border rounded-lg p-3">
              <div className="flex items-center justify-between">
                <div className="font-medium">{lang === "ar" ? tr.name_ar : tr.name_en}</div>
                <Can permission="treasury.delete">
                  <RowActions canEdit={false} onDelete={() => softDeleteTreasury(tr)} />
                </Can>
              </div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-primary">{formatMoney(Number(tr.current_balance) + Number(tr.non_cash_balance ?? 0), lang, tr.currency)}</div>
              <div className="text-[10px] text-muted-foreground">{t("totalBalance")}</div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md bg-muted/40 p-2">
                  <div className="text-muted-foreground">{t("cashBalance")}</div>
                  <div className="font-semibold tabular-nums">{formatMoney(tr.current_balance, lang, tr.currency)}</div>
                </div>
                <div className="rounded-md bg-muted/40 p-2">
                  <div className="text-muted-foreground">{t("nonCashBalance")}</div>
                  <div className="font-semibold tabular-nums">{formatMoney(tr.non_cash_balance ?? 0, lang, tr.currency)}</div>
                </div>
              </div>
            </div>
          ))}
        </Card>

        <Card className="lg:col-span-2 shadow-card overflow-hidden">
          <div className="p-4 font-semibold border-b border-border">{t("transactions")}</div>
          {txs.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground text-sm">{t("noTransactions")}</div>
          ) : (
            <div className="divide-y divide-border max-h-[480px] overflow-y-auto">
              {txs.map((x) => {
                const isInc = x.transaction_type === "income";
                const isTrf = x.reference_type === "transfer" || x.transaction_type === "transfer";
                const currency = currencyById.get(x.treasury_id) ?? defaultCurrency;
                return (
                  <div key={x.id} className="flex items-center gap-3 p-3 text-sm">
                    <Badge variant="outline" className={isTrf ? "status-progress" : isInc ? "status-completed" : "status-departed"}>
                      {enumCopy(TREASURY_TX_TYPE_KEY, isTrf ? "transfer" : x.transaction_type, t)}
                    </Badge>
                    <div className="flex-1 min-w-0">
                      <div className="font-medium truncate">{lang === "ar" ? (x.description_ar || x.description_en) : x.description_en}</div>
                      <div className="text-xs text-muted-foreground">{formatDateTime(x.created_at, lang)}</div>
                    </div>
                    <div className="text-end">
                      <div className={`font-semibold tabular-nums ${isTrf ? "text-muted-foreground" : isInc ? "text-success" : "text-destructive"}`}>
                        {isInc ? "+" : "-"} {formatMoney(x.amount, lang, currency)}
                      </div>
                      <div className="text-[11px] text-muted-foreground tabular-nums">{t("balanceAfter")}: {formatMoney(x.balance_after, lang, currency)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <TransferDialog
        open={transferOpen} onOpenChange={setTransferOpen}
        treasuries={treasuries}
        blockedTreasuryIds={pendingSettlement}
        onSaved={() => { setTransferOpen(false); load(); }}
      />
    </div>
  );
}
