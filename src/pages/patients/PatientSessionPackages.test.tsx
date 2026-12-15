import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PatientSessionPackages from "./PatientSessionPackages";

// Session packages in the patient file. All data synthetic; Supabase is
// mocked. Under test: the not-set-up state before the migration, balance
// + internal alert + ledger rendering, and selling through the RPC.

const state = vi.hoisted(() => ({
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  tables: {} as Record<string, { data: unknown[] | null; error: unknown }>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

vi.mock("@/contexts/I18nContext", () => ({
  useI18n: () => ({ lang: "ar" }),
}));

vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({
    currentBranchId: "branch-1",
    subscription: { tenant_id: "tenant-1" },
  }),
}));

vi.mock("@/components/Can", () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "in", "order", "limit"]) {
    chain[method] = () => chain;
  }
  chain.then = (onValue: (result: { data: unknown; error: unknown }) => unknown) =>
    Promise.resolve(state.tables[table] ?? { data: [], error: null }).then(onValue);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => builder(table),
    rpc: (name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args });
      return Promise.resolve({ data: { patient_package_id: "pkg-new" }, error: null });
    },
  },
}));

const definition = {
  id: "def-1",
  tenant_id: "tenant-1",
  branch_id: "branch-1",
  name_ar: "باقة 6 جلسات",
  name_en: "6-session package",
  total_sessions: 6,
  price: 3600,
  validity_days: 60,
  is_active: true,
};

afterEach(() => {
  cleanup();
  state.rpcCalls = [];
  state.tables = {};
  vi.clearAllMocks();
});

describe("PatientSessionPackages", () => {
  it("shows the not-set-up state while the migration is missing", async () => {
    state.tables = {
      session_package_definitions: { data: null, error: { code: "42P01", message: "relation does not exist" } },
      patient_session_packages: { data: null, error: { code: "42P01", message: "relation does not exist" } },
      treatment_plans: { data: [], error: null },
      invoices: { data: [], error: null },
    };
    render(<PatientSessionPackages patientId="patient-1" />);
    expect(await screen.findByText(/لسه ما اتفعّلتش/)).toBeTruthy();
    expect(screen.queryByText("بيع باقة")).toBeNull();
  });

  it("shows balance, low-balance alert and the consumption ledger", async () => {
    const soon = new Date();
    soon.setDate(soon.getDate() + 30);
    state.tables = {
      session_package_definitions: { data: [definition], error: null },
      patient_session_packages: {
        data: [
          {
            id: "pkg-1",
            tenant_id: "tenant-1",
            branch_id: "branch-1",
            patient_id: "patient-1",
            definition_id: "def-1",
            treatment_plan_id: null,
            invoice_id: null,
            name_ar: "باقة 6 جلسات",
            name_en: "6-session package",
            total_sessions: 6,
            price: 3600,
            starts_on: "2026-12-01",
            expires_on: soon.toISOString().slice(0, 10),
            status: "active",
          },
          // Foreign-branch row must be scoped out defensively.
          {
            id: "pkg-foreign",
            tenant_id: "tenant-1",
            branch_id: "branch-2",
            patient_id: "patient-1",
            definition_id: "def-1",
            treatment_plan_id: null,
            invoice_id: null,
            name_ar: "باقة فرع تاني",
            name_en: "Other branch",
            total_sessions: 6,
            price: 3600,
            starts_on: "2026-12-01",
            expires_on: soon.toISOString().slice(0, 10),
            status: "active",
          },
        ],
        error: null,
      },
      session_package_consumptions: {
        data: Array.from({ length: 5 }, (_, i) => ({
          id: `c-${i}`,
          patient_package_id: "pkg-1",
          appointment_id: `appt-${i}`,
          treatment_session_id: null,
          kind: "consumption",
          delta: -1,
          reason: null,
          reversed_at: null,
          created_at: "2026-12-10T10:00:00Z",
        })),
        error: null,
      },
      treatment_plans: { data: [], error: null },
      invoices: { data: [], error: null },
    };
    render(<PatientSessionPackages patientId="patient-1" />);

    expect(await screen.findByText("باقة 6 جلسات")).toBeTruthy();
    expect(screen.queryByText("باقة فرع تاني")).toBeNull();
    expect(screen.getByText("1")).toBeTruthy(); // remaining
    expect(screen.getByText(/جلسة متبقية من 6/)).toBeTruthy();
    expect(screen.getByText("رصيد قليل")).toBeTruthy();

    fireEvent.click(screen.getByText(/سجل الاستهلاك \(5\)/));
    expect(await screen.findAllByText("استهلاك جلسة منفذة")).toHaveLength(5);
  });

  it("sells a package through the RPC with optional links empty", async () => {
    state.tables = {
      session_package_definitions: { data: [definition], error: null },
      patient_session_packages: { data: [], error: null },
      treatment_plans: { data: [], error: null },
      invoices: { data: [], error: null },
    };
    render(<PatientSessionPackages patientId="patient-1" />);

    fireEvent.click(await screen.findByText("بيع باقة"));
    const trigger = await screen.findByText("اختر باقة معرّفة");
    fireEvent.click(trigger);
    const option = await screen.findByText(/باقة 6 جلسات · 6 جلسة/);
    fireEvent.click(option);
    fireEvent.click(screen.getByText("بيع وإضافة للمريض"));

    await waitFor(() => expect(state.rpcCalls).toHaveLength(1));
    expect(state.rpcCalls[0].name).toBe("sell_session_package");
    expect(state.rpcCalls[0].args).toMatchObject({
      p_definition_id: "def-1",
      p_patient_id: "patient-1",
      p_treatment_plan_id: null,
      p_invoice_id: null,
    });
  });
});
