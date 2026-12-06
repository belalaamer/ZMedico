import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { RecordPaymentDialog } from "./RecordPaymentDialog";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  inserts: [] as Array<{ table: string; rows: unknown }>,
  navigate: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
    useLocation: () => ({ pathname: "/payments", state: null, search: "", hash: "", key: "test" }),
  };
});

function queryBuilder(table: string): any {
  const api: Record<string, unknown> = {};
  const again = () => api;
  api.insert = (rows: unknown) => { mocks.inserts.push({ table, rows }); return Promise.resolve({ data: null, error: null }); };
  api.select = () => again();
  for (const m of ["eq", "neq", "is", "in", "order", "limit", "gt"]) {
    api[m] = () => again();
  }
  const res = table === "patient_wallets"
    ? { data: { balance: 100 }, error: null }
    : { data: [], error: null };
  api.maybeSingle = () => Promise.resolve(res);
  api.then = (onFulfilled?: (v: unknown) => unknown) => Promise.resolve(res).then(onFulfilled);
  return api;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => queryBuilder(table), rpc: mocks.rpc },
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (s: string) => s, lang: "en" }) }));
vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({ currentBranchId: "branch-1", branchSelectionReady: true }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
vi.mock("@/lib/dataSync", () => ({ useDataSync: () => undefined }));
vi.mock("@/hooks/usePatientSearch", () => ({
  usePatientSearch: () => ({ options: [], searching: false, failed: false, search: vi.fn(), reload: vi.fn() }),
}));
vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange }: { children: ReactNode; value: string; onValueChange: (v: string) => void }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserts.length = 0;
  mocks.rpc.mockImplementation(async (fn: string) => {
    if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
    return { data: null, error: null };
  });
});

afterEach(() => { cleanup(); });

describe("RecordPaymentDialog cutover safety", () => {
  it("blocks cash wallet top-ups in drawer mode before inserting into payments", async () => {
    render(<RecordPaymentDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} patientId="pat-1" defaultAmount={100} />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fn_treasury_collection_mode", { _branch_id: "branch-1" }));

    fireEvent.click(screen.getByRole("switch", { name: "walletTopupMode" }));
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Cash wallet top-ups are not supported on a drawer custody route. Use card or bank transfer instead.",
      ),
    );
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.rpc).not.toHaveBeenCalledWith("fn_treasury_payment_collect", expect.anything());
  });

  it("blocks mixed cash+wallet splits in drawer mode", async () => {
    render(
      <RecordPaymentDialog
        open
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        patientId="pat-1"
        invoiceId="inv-1"
        defaultAmount={200}
      />,
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fn_treasury_collection_mode", { _branch_id: "branch-1" }));

    fireEvent.click(screen.getByRole("switch", { name: "splitPayment" }));
    const inputs = screen.getAllByRole("textbox");
    fireEvent.change(inputs[0], { target: { value: "120" } });
    fireEvent.change(inputs[2], { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "A mixed cash+wallet split is not supported on a drawer branch. Record the two payments separately.",
      ),
    );
    expect(mocks.inserts).toHaveLength(0);
  });

  it("reuses the exact same idempotency_key and request_id when retrying after a failed collect response", async () => {
    let calls = 0;
    const collectCalls: Array<{ _idempotency_key: string; _request_id: string }> = [];
    mocks.rpc.mockImplementation(async (fn: string, args: any) => {
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      if (fn === "fn_treasury_payment_collect") {
        calls += 1;
        collectCalls.push({ _idempotency_key: args._idempotency_key, _request_id: args._request_id });
        if (calls === 1) return { data: null, error: { message: "upstream connection reset" } };
        return { data: { idempotent_replay: true }, error: null };
      }
      return { data: null, error: null };
    });

    const onSaved = vi.fn();
    render(<RecordPaymentDialog open onOpenChange={vi.fn()} onSaved={onSaved} patientId="pat-1" defaultAmount={150} />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fn_treasury_collection_mode", { _branch_id: "branch-1" }));

    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("upstream connection reset"));

    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    expect(collectCalls).toHaveLength(2);
    expect(collectCalls[1]._idempotency_key).toBe(collectCalls[0]._idempotency_key);
    expect(collectCalls[1]._request_id).toBe(collectCalls[0]._request_id);
  });

  it("redirects a custodian with no open shift to the till desk before collecting", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_my_till_gate") return { data: [{ has_custody: true, has_open: false }], error: null };
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      return { data: null, error: null };
    });
    const onOpenChange = vi.fn();

    render(<RecordPaymentDialog open onOpenChange={onOpenChange} onSaved={vi.fn()} patientId="pat-1" defaultAmount={100} />);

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

  it("keeps the payment dialog open when the custodian's shift is already open", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_my_till_gate") return { data: [{ has_custody: true, has_open: true }], error: null };
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      return { data: null, error: null };
    });
    const onOpenChange = vi.fn();

    render(<RecordPaymentDialog open onOpenChange={onOpenChange} onSaved={vi.fn()} patientId="pat-1" defaultAmount={100} />);

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fn_my_till_gate", { _branch_id: "branch-1" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fn_treasury_collection_mode", { _branch_id: "branch-1" }));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
