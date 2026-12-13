import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { CreateInvoiceDialog } from "./CreateInvoiceDialog";
import { localDateOnly } from "@/lib/localDate";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  notifyDataChange: vi.fn(),
  inserts: [] as Array<{ table: string; rows: unknown }>,
  navigate: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
    useLocation: () => ({ pathname: "/invoices", state: null, search: "", hash: "", key: "test" }),
  };
});

type Resp = { data?: unknown; error?: { code?: string; message: string } | null };
let invoicesResponse: Resp = {};
let invoicesGate: Promise<Resp> | null = null;
let paymentsResponse: Resp = {};
let walletResponse: Resp = {};
let servicesResponse: Resp = { data: [], error: null };

function responseFor(table: string): Resp | Promise<Resp> {
  if (table === "invoices") return invoicesGate ?? invoicesResponse;
  if (table === "payments") return paymentsResponse;
  if (table === "patient_wallets") return walletResponse;
  if (table === "services") return servicesResponse;
  if (table === "patients") return { data: { id: "pat-1", insurance_company_id: null } };
  return { data: [], error: null };
}

function queryBuilder(table: string): any {
  const api: Record<string, unknown> = {};
  const again = () => api;
  api.insert = (rows: unknown) => { mocks.inserts.push({ table, rows }); return again(); };
  api.update = () => again();
  api.delete = () => again();
  api.select = () => again();
  for (const m of ["eq", "neq", "is", "in", "gt", "gte", "lt", "lte", "like", "ilike", "or", "not", "order", "limit", "range", "contains", "match"]) {
    api[m] = () => again();
  }
  const resolve = () => Promise.resolve(responseFor(table));
  api.single = resolve;
  api.maybeSingle = resolve;
  api.then = (onFulfilled?: (v: Resp) => unknown) => resolve().then(onFulfilled);
  return api;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => queryBuilder(table), rpc: mocks.rpc },
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (s: string) => s, lang: "en" }) }));
vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({ currentBranchId: "branch-1", branchSelectionReady: true, subscription: { tenant_id: "tenant-1" } }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess, info: mocks.toastInfo } }));
vi.mock("@/lib/dataSync", () => ({ useDataSync: () => undefined, notifyDataChange: mocks.notifyDataChange }));
vi.mock("@/hooks/usePatientSearch", () => ({
  usePatientSearch: () => ({ options: [], searching: false, failed: false, search: vi.fn(), reload: vi.fn() }),
}));
vi.mock("@/lib/insuranceContracts", () => ({
  fetchActiveContract: vi.fn().mockResolvedValue(null),
  resolveAllLines: vi.fn().mockReturnValue([]),
  distributeClaim: vi.fn().mockReturnValue([]),
}));
vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange }: { children: ReactNode; value: string; onValueChange: (v: string) => void }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}><option value="" />{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));

/** The collect strip is the block the "Collect payment now" label opens. */
function strip() {
  return within(screen.getByText("collectNow").closest("div") as HTMLElement);
}

function setup() {
  const onSaved = vi.fn();
  const onOpenChange = vi.fn();
  const view = render(<CreateInvoiceDialog open onOpenChange={onOpenChange} onSaved={onSaved} presetPatientId="pat-1" />);
  fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Consultation" } });
  fireEvent.click(within(screen.getByText("collectNow").closest("div") as HTMLElement).getByRole("checkbox"));
  return { view, onSaved, onOpenChange, primary: () => screen.getByRole("button", { name: "saveAndCollect" }) };
}

function amountInput() {
  return strip().getAllByRole("textbox")[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  mocks.inserts.length = 0;
  invoicesResponse = { data: { ok: true, invoice_id: "inv-1", invoice_number: "INV-0001", replayed: false }, error: null };
  invoicesGate = null;
  paymentsResponse = { data: null, error: null };
  walletResponse = { data: { balance: 100 } };
  servicesResponse = { data: [], error: null };
  mocks.rpc.mockImplementation(async (fn: string) => (
    fn === "create_invoice_atomic" ? (invoicesGate ?? invoicesResponse) : { data: [], error: null }
  ));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("dialog layout", () => {
  it("keeps the header and footer fixed and scrolls only the body", () => {
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} presetPatientId="pat-1" />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("max-h-[90dvh]");

    const body = screen.getByTestId("invoice-dialog-body");
    expect(body.className).toContain("overflow-y-auto");
    expect(body.contains(screen.getByRole("button", { name: "save" }))).toBe(false);
    expect(body.contains(screen.getByRole("button", { name: "cancel" }))).toBe(false);
  });

  it("keeps the item columns on one grid with a real gap and shrinkable cells", () => {
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} presetPatientId="pat-1" />);
    const row = screen.getAllByTestId("invoice-item-row")[0];
    expect(row.className).toContain("gap-3");
    expect(row.className).toContain("md:grid-cols-12");
    expect(screen.getByTestId("invoice-item-description").className).toContain("min-w-0");
  });
});

describe("service line types", () => {  it("collapses the description after a registered service is picked, and re-opens it with the pencil", async () => {
    servicesResponse = {
      data: [{ id: "svc-1", name_en: "Physiotherapy", name_ar: "علاج طبيعي", default_price: 250, is_active: true, deleted_at: null }],
      error: null,
    };
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} presetPatientId="pat-1" />);

    expect(screen.getByPlaceholderText("Description")).toBeInTheDocument();
    const option = await screen.findByRole("option", { name: /Physiotherapy/ });
    fireEvent.change(option.closest("select") as HTMLSelectElement, { target: { value: "svc-1" } });

    await waitFor(() => expect(screen.queryByPlaceholderText("Description")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    expect(screen.getByPlaceholderText("Description")).toBeInTheDocument();
  });

  it("offers the tenant's services with their price, and picks that price", async () => {
    servicesResponse = {
      data: [{ id: "svc-1", name_en: "Physiotherapy", name_ar: "علاج طبيعي", default_price: 250, is_active: true, deleted_at: null }],
      error: null,
    };
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} presetPatientId="pat-1" />);

    const option = await screen.findByRole("option", { name: /Physiotherapy/ });
    const select = option.closest("select") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "svc-1" } });

    expect(screen.getByDisplayValue("250")).toBeInTheDocument();
  });
});

describe("collecting money on the invoice screen", () => {
  it("posts the invoice and the payment from one click, with the money columns the ledger expects", async () => {
    const { onSaved, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "150" } });
    fireEvent.change(strip().getByRole("combobox"), { target: { value: "card" } });
    fireEvent.change(strip().getAllByRole("textbox")[1], { target: { value: "R-9" } });
    fireEvent.click(primary());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.inserts.map((i) => i.table)).toEqual(["payments"]);
    expect(mocks.inserts[0].rows).toEqual([{
      patient_id: "pat-1",
      invoice_id: "inv-1",
      branch_id: "branch-1",
      payment_date: localDateOnly(new Date()),
      reference_number: "R-9",
      notes: null,
      received_by: "user-1",
      amount: 150,
      payment_method: "card",
    }]);
    expect(mocks.rpc).toHaveBeenCalledWith("create_invoice_atomic", expect.objectContaining({
      p_patient_id: "pat-1",
      p_branch_id: "branch-1",
      p_status: "pending",
      p_items: [expect.objectContaining({ description_en: "Consultation", quantity: 1 })],
    }));
    expect(mocks.notifyDataChange).toHaveBeenCalledWith("payments");
  });

  it("leaves the ledger untouched when the desk does not tick collect", async () => {
    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Consultation" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.rpc).toHaveBeenCalledWith("create_invoice_atomic", expect.objectContaining({ p_status: "pending" }));
  });

  it("refuses to start writing when the collect amount is zero", async () => {
    const { onSaved, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "0" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("amountRequired"));
    expect(mocks.inserts).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("refuses a wallet collection above the recorded balance before any invoice exists", async () => {
    const { primary } = setup();
    fireEvent.change(strip().getByRole("combobox"), { target: { value: "wallet" } });
    await waitFor(() => expect(strip().getByText(/walletBalanceLabel/)).toBeInTheDocument());
    fireEvent.change(amountInput(), { target: { value: "250" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("walletInsufficient"));
    expect(mocks.inserts).toHaveLength(0);
  });

  it("still reports the saved invoice when the payment is rejected, and never claims the money arrived", async () => {
    paymentsResponse = { error: { code: "23505", message: "duplicate payment rejected" } };
    const { primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "40" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("paymentNotRecorded"));
    expect(mocks.toastSuccess).toHaveBeenCalledWith("invoice INV-0001");
    expect(mocks.notifyDataChange).not.toHaveBeenCalledWith("payments");
    expect(mocks.rpc).toHaveBeenCalledWith("create_invoice_atomic", expect.anything());
    expect(mocks.inserts.some((i) => i.table === "invoices")).toBe(false);
  });

  it("blocks Escape while the invoice insert is still in flight", async () => {
    const completedInvoice = invoicesResponse;
    let release!: (value: Resp) => void;
    invoicesGate = new Promise((resolve) => { release = resolve; });
    const { onSaved, onOpenChange, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "40" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("create_invoice_atomic", expect.anything()));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(mocks.toastInfo).toHaveBeenCalledWith("Wait until the invoice finishes saving.");

    release(completedInvoice);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
  });

  it("keeps an ambiguous direct-payment failure unresolved until the desk reviews Payments", async () => {
    paymentsResponse = { error: { message: "TypeError: Failed to fetch" } };
    const { onSaved, onOpenChange, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "40" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      "The invoice is saved, but the payment result is unconfirmed. Review Payments before collecting again.",
    ));
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls.filter(([fn]) => fn === "create_invoice_atomic")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry collection" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Close and review later" }));
    expect(onSaved).toHaveBeenCalledWith("inv-1");
  });

  it("maps an insert-time wallet shortfall to insufficient balance instead of an unconfirmed payment", async () => {
    paymentsResponse = { error: { code: "23514", message: "Insufficient wallet balance: have 20, need 50" } };
    const { onSaved, primary } = setup();
    fireEvent.change(strip().getByRole("combobox"), { target: { value: "wallet" } });
    await waitFor(() => expect(strip().getByText(/walletBalanceLabel/)).toBeInTheDocument());
    fireEvent.change(amountInput(), { target: { value: "50" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("walletInsufficient"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(screen.queryByRole("button", { name: "Close and review later" })).toBeNull();
  });

  it("says so when a draft carries a collect tick, because a draft is not a bill yet", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "saveDraft" }));

    await waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledWith("draftSavedNoPayment"));
    expect(mocks.inserts.some((i) => i.table === "payments")).toBe(false);
  });

  it("routes non-wallet collection through fn_treasury_payment_collect in drawer mode", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      if (fn === "fn_treasury_payment_collect") return { data: { payment_ids: ["pay-1"] }, error: null };
      return { data: [], error: null };
    });
    const { onSaved, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "200" } });
    fireEvent.change(strip().getAllByRole("textbox")[1], { target: { value: "CASH-1" } });
    fireEvent.click(primary());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "create_invoice_atomic",
      expect.objectContaining({ p_status: "pending" }),
    );
    expect(mocks.rpc).toHaveBeenCalledWith(
      "fn_treasury_payment_collect",
      expect.objectContaining({
        _branch_id: "branch-1",
        _patient_id: "pat-1",
        _invoice_id: "inv-1",
        _splits: [{ amount: 200, payment_method: "cash", reference_number: "CASH-1", notes: null }],
        _shift_id: null,
      }),
    );
    expect(mocks.notifyDataChange).toHaveBeenCalledWith("payments");
  });

  it("collects a cash and card split from the invoice screen", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      if (fn === "fn_treasury_payment_collect") return { data: { payment_ids: ["pay-1", "pay-2"] }, error: null };
      return { data: [], error: null };
    });
    const { onSaved, primary } = setup();
    const row = screen.getByTestId("invoice-item-row");
    fireEvent.change(within(row).getAllByRole("textbox")[2], { target: { value: "500" } });
    fireEvent.change(amountInput(), { target: { value: "120" } });
    fireEvent.change(strip().getAllByRole("textbox")[1], { target: { value: "SPLIT-1" } });
    fireEvent.click(screen.getByLabelText("splitPayment"));
    fireEvent.change(strip().getAllByRole("textbox")[2], { target: { value: "80" } });
    fireEvent.click(primary());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.rpc).toHaveBeenCalledWith(
      "fn_treasury_payment_collect",
      expect.objectContaining({
        _invoice_id: "inv-1",
        _splits: [
          { amount: 120, payment_method: "cash", reference_number: "SPLIT-1", notes: null },
          { amount: 80, payment_method: "card", reference_number: "SPLIT-1", notes: null },
        ],
      }),
    );
  });

  it("keeps the created invoice and reuses the same collection identity after an ambiguous failure", async () => {
    const collectCalls: Array<{
      _idempotency_key: string;
      _request_id: string;
      _splits: Array<{ amount: number; payment_method: string; reference_number: string | null }>;
    }> = [];
    mocks.rpc.mockImplementation(async (fn: string, args?: {
      _idempotency_key: string;
      _request_id: string;
      _splits: Array<{ amount: number; payment_method: string; reference_number: string | null }>;
    }) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      if (fn === "fn_treasury_payment_collect") {
        collectCalls.push({
          _idempotency_key: args!._idempotency_key,
          _request_id: args!._request_id,
          _splits: args!._splits,
        });
        if (collectCalls.length === 1) return { data: null, error: { message: "network response lost" } };
        return { data: { payment_ids: ["pay-1"] }, error: null };
      }
      return { data: [], error: null };
    });
    const { onSaved, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "200" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("network response lost"));
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls.filter(([fn]) => fn === "create_invoice_atomic")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "saveDraft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "cancel" })).toBeNull();

    fireEvent.change(amountInput(), { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry collection" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(collectCalls).toHaveLength(2);
    expect(collectCalls[1]._idempotency_key).toBe(collectCalls[0]._idempotency_key);
    expect(collectCalls[1]._request_id).toBe(collectCalls[0]._request_id);
    expect(collectCalls[1]._splits).toEqual([{ amount: 200, payment_method: "cash", reference_number: null, notes: null }]);
    expect(mocks.rpc.mock.calls.filter(([fn]) => fn === "create_invoice_atomic")).toHaveLength(1);
  });

  it("shows the shift refusal and never falls back to direct insert when drawer collection is refused", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      if (fn === "fn_treasury_payment_collect") {
        return { data: null, error: { code: "55000", message: "No open cash shift for this cashier" } };
      }
      return { data: [], error: null };
    });
    const { primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "120" } });
    fireEvent.click(primary());

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("No open drawer shift. Open a shift before collecting cash."),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("invoice INV-0001");
    expect(mocks.inserts.some((i) => i.table === "payments")).toBe(false);
    expect(mocks.notifyDataChange).not.toHaveBeenCalledWith("payments");
  });

  it("aborts before creating an invoice when collection mode cannot be determined", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_treasury_collection_mode") return { data: null, error: { message: "network timeout" } };
      return { data: [], error: null };
    });
    const { onSaved, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "100" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Could not determine the collection path"));
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.rpc).not.toHaveBeenCalledWith("create_invoice_atomic", expect.anything());
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("keeps wallet collection on the wallet ledger path even when branch mode is drawer", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      return { data: [], error: null };
    });
    const { onSaved, primary } = setup();
    fireEvent.change(strip().getByRole("combobox"), { target: { value: "wallet" } });
    await waitFor(() => expect(strip().getByText(/walletBalanceLabel/)).toBeInTheDocument());
    fireEvent.change(amountInput(), { target: { value: "50" } });
    fireEvent.click(primary());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.inserts.some((i) => i.table === "payments")).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalledWith("fn_treasury_payment_collect", expect.anything());
  });

  it("retries an ambiguous invoice save with the same request and original payload", async () => {
    const calls: Array<Record<string, unknown>> = [];
    mocks.rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === "create_invoice_atomic") {
        calls.push(args!);
        if (calls.length === 1) return { data: null, error: { message: "network response lost" } };
        return invoicesResponse;
      }
      return { data: [], error: null };
    });
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={onOpenChange} onSaved={onSaved} presetPatientId="pat-1" />);
    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Original consultation" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      "The invoice save result is unconfirmed. Retrying uses the same operation identity to prevent duplication.",
    ));
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "cancel" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Edited after ambiguity" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry invoice save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(calls).toHaveLength(2);
    expect(calls[1].p_request_id).toBe(calls[0].p_request_id);
    expect(calls[1].p_items).toEqual(calls[0].p_items);
    expect(calls[1].p_items).toEqual([expect.objectContaining({ description_en: "Original consultation" })]);
    expect(mocks.inserts).toHaveLength(0);
  });

  it("keeps the form editable after a definitive atomic invoice rejection", async () => {
    invoicesResponse = { data: null, error: { code: "23514", message: "Invoice item quantity is invalid" } };
    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Consultation" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Invoice item quantity is invalid"));
    expect(screen.queryByRole("button", { name: "Retry invoice save" })).toBeNull();
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.inserts).toHaveLength(0);
  });

  it("re-quotes a coupon on the post-discount base when a line changes", async () => {
    const couponCalls: Array<{ _subtotal: number }> = [];
    mocks.rpc.mockImplementation(async (fn: string, args?: { _subtotal: number }) => {
      if (fn === "apply_coupon_code") {
        couponCalls.push(args!);
        return {
          data: {
            ok: true,
            coupon_id: "coupon-1",
            code: "PCT50",
            discount_amount: +(Number(args!._subtotal) * 0.5).toFixed(2),
          },
          error: null,
        };
      }
      if (fn === "fn_treasury_collection_mode") return { data: "legacy", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      return { data: [], error: null };
    });
    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Consultation" } });

    const row = screen.getAllByTestId("invoice-item-row")[0];
    const rowInputs = within(row).getAllByRole("textbox");
    fireEvent.change(rowInputs[2], { target: { value: "100" } });

    const discountRow = screen.getByText(/^discount/).closest("div") as HTMLElement;
    fireEvent.change(within(discountRow).getByRole("textbox"), { target: { value: "10" } });

    fireEvent.click(screen.getByRole("button", { name: /Advanced options/ }));
    fireEvent.change(screen.getByPlaceholderText("Enter code"), { target: { value: "PCT50" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(couponCalls).toHaveLength(1));
    expect(couponCalls[0]._subtotal).toBe(90);

    fireEvent.change(rowInputs[2], { target: { value: "200" } });
    await waitFor(() => expect(couponCalls.length).toBeGreaterThanOrEqual(2));
    expect(couponCalls[couponCalls.length - 1]._subtotal).toBe(180);

    await waitFor(() => expect(screen.getByRole("button", { name: "save" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.rpc).toHaveBeenCalledWith("create_invoice_atomic", expect.objectContaining({
      p_manual_discount: 20,
      p_coupon_id: "coupon-1",
    }));
  });

  it("restores an ambiguous invoice save after a reload and reuses its request", async () => {
    const key = "zmedico:invoice-pending:v1:user-1:branch-1";
    const calls: Array<Record<string, unknown>> = [];
    mocks.rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === "create_invoice_atomic") {
        calls.push(args!);
        if (calls.length === 1) return { data: null, error: { message: "network response lost" } };
        return invoicesResponse;
      }
      if (fn === "fn_treasury_collection_mode") return { data: "legacy", error: null };
      return { data: [], error: null };
    });
    const first = render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} presetPatientId="pat-1" />);
    fireEvent.change(screen.getByPlaceholderText("Description"), { target: { value: "Reloaded consultation" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      "The invoice save result is unconfirmed. Retrying uses the same operation identity to prevent duplication.",
    ));
    await waitFor(() => expect(window.sessionStorage.getItem(key)).toContain("p_request_id"));
    first.unmount();

    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    const retry = await screen.findByRole("button", { name: "Retry invoice save" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(calls).toHaveLength(2);
    expect(calls[1].p_request_id).toBe(calls[0].p_request_id);
    expect(calls[1].p_items).toEqual(calls[0].p_items);
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });

  it("restores an ambiguous drawer collection after a reload and reuses its key", async () => {
    const key = "zmedico:invoice-pending:v1:user-1:branch-1";
    const collectCalls: Array<{
      _idempotency_key: string;
      _request_id: string;
      _splits: Array<{ amount: number; payment_method: string; reference_number: string | null }>;
    }> = [];
    mocks.rpc.mockImplementation(async (fn: string, args?: {
      _idempotency_key: string;
      _request_id: string;
      _splits: Array<{ amount: number; payment_method: string; reference_number: string | null }>;
    }) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "create_invoice_atomic") return invoicesResponse;
      if (fn === "fn_treasury_payment_collect") {
        collectCalls.push({
          _idempotency_key: args!._idempotency_key,
          _request_id: args!._request_id,
          _splits: args!._splits,
        });
        if (collectCalls.length === 1) return { data: null, error: { message: "network response lost" } };
        return { data: { payment_ids: ["pay-1"] }, error: null };
      }
      return { data: [], error: null };
    });
    const { view, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "200" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("network response lost"));
    await waitFor(() => expect(window.sessionStorage.getItem(key)).toContain("requestId"));
    view.unmount();

    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    const retry = await screen.findByRole("button", { name: "Retry collection" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(collectCalls).toHaveLength(2);
    expect(collectCalls[1]._idempotency_key).toBe(collectCalls[0]._idempotency_key);
    expect(collectCalls[1]._request_id).toBe(collectCalls[0]._request_id);
    expect(collectCalls[1]._splits).toEqual(collectCalls[0]._splits);
    expect(mocks.rpc.mock.calls.filter(([fn]) => fn === "create_invoice_atomic")).toHaveLength(1);
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });

  it("keeps a direct-payment review warning after a reload instead of offering an automatic retry", async () => {
    const key = "zmedico:invoice-pending:v1:user-1:branch-1";
    paymentsResponse = { error: { message: "TypeError: Failed to fetch" } };
    const { view, primary } = setup();
    fireEvent.change(amountInput(), { target: { value: "40" } });
    fireEvent.click(primary());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      "The invoice is saved, but the payment result is unconfirmed. Review Payments before collecting again.",
    ));
    await waitFor(() => expect(window.sessionStorage.getItem(key)).toContain("unresolvedDirectInvoiceId"));
    view.unmount();

    const onSaved = vi.fn();
    render(<CreateInvoiceDialog open onOpenChange={vi.fn()} onSaved={onSaved} presetPatientId="pat-1" />);
    const closeReview = await screen.findByRole("button", { name: "Close and review later" });
    expect(screen.queryByRole("button", { name: "Retry collection" })).toBeNull();
    await waitFor(() => expect(closeReview).toBeEnabled());
    fireEvent.click(closeReview);

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("inv-1"));
    expect(mocks.inserts).toHaveLength(1);
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });
});

describe("shift gate", () => {
  it("redirects to the till desk when the custodian's drawer is not open", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_my_till_gate") return { data: [{ has_custody: true, has_open: false }], error: null };
      return { data: [], error: null };
    });
    const onOpenChange = vi.fn();

    render(<CreateInvoiceDialog open onOpenChange={onOpenChange} onSaved={vi.fn()} presetPatientId="pat-1" />);

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        "/treasury/shift",
        expect.objectContaining({
          state: expect.objectContaining({ zmedicoShiftGate: true }),
        }),
      ),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
