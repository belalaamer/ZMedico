import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import PatientWalletTab from "./PatientWalletTab";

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
    useLocation: () => ({ pathname: "/patients/pat-1", state: null, search: "", hash: "", key: "test" }),
  };
});
vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({ roles: [], isAdmin: false, isSystemOwner: false, loading: false }),
}));

function queryBuilder(table: string): any {
  const api: Record<string, unknown> = {};
  const again = () => api;
  api.insert = (rows: unknown) => { mocks.inserts.push({ table, rows }); return Promise.resolve({ data: null, error: null }); };
  api.select = () => again();
  for (const m of ["eq", "order", "limit"]) {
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
vi.mock("@/contexts/BranchContext", () => ({ useBranch: () => ({ currentBranchId: "branch-1", branchSelectionReady: true }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/lib/authz/useAuthorization", () => ({
  useAuthorization: () => ({ authz: { isSuperAdmin: () => false } }),
}));
vi.mock("@/components/Can", () => ({ Can: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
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

describe("PatientWalletTab TopupDialog cutover guard", () => {
  it("blocks cash top-up in drawer mode while allowing card top-up", async () => {
    render(<PatientWalletTab patientId="pat-1" />);
    await waitFor(() => expect(screen.getByRole("button", { name: /topupWallet/i })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /topupWallet/i }));
    const dialog = within(await screen.findByRole("dialog"));
    await waitFor(() => expect(dialog.getByRole("alert")).toHaveTextContent(/Cash wallet top-up is blocked/));

    const saveBtn = dialog.getByRole("button", { name: "save" });
    fireEvent.change(dialog.getAllByRole("textbox")[0], { target: { value: "50" } });
    expect(saveBtn).toBeDisabled();
    expect(mocks.inserts).toHaveLength(0);

    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "card" } });
    await waitFor(() => expect(saveBtn).not.toBeDisabled());
    fireEvent.click(saveBtn);

    await waitFor(() => expect(mocks.inserts.some((i) => i.table === "payments")).toBe(true));
    expect(mocks.inserts[0].rows).toMatchObject({
      payment_method: "card",
      is_wallet_topup: true,
      amount: 50,
    });
  });

  it("redirects a custodian with no open shift to the till desk before a top-up", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "fn_my_till_gate") return { data: [{ has_custody: true, has_open: false }], error: null };
      if (fn === "fn_treasury_collection_mode") return { data: "drawer", error: null };
      return { data: null, error: null };
    });
    render(<PatientWalletTab patientId="pat-1" />);
    await waitFor(() => expect(screen.getByRole("button", { name: /topupWallet/i })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /topupWallet/i }));

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        "/treasury/shift",
        expect.objectContaining({
          state: expect.objectContaining({ zmedicoShiftGate: true }),
        }),
      ),
    );
  });
});
