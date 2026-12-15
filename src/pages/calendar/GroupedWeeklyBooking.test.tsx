import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  GroupedSeriesPanel,
  GroupedWeeklyBookingSection,
  type GroupedBookingContext,
} from "./GroupedWeeklyBooking";

// Grouped weekly booking UI. All data synthetic; Supabase is mocked.
// The flow under test: preview marks the conflict, saving stays blocked
// until reception skips it and acknowledges the balance warning, then
// exactly the included occurrences are sent to the atomic create RPC.

const state = vi.hoisted(() => ({
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  rpcHandler: null as null | ((name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>),
  tables: {} as Record<string, unknown[]>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "in", "order", "gt"]) {
    chain[method] = () => chain;
  }
  chain.then = (onValue: (result: { data: unknown; error: unknown }) => unknown) =>
    Promise.resolve({ data: state.tables[table] ?? [], error: null }).then(onValue);
  chain.maybeSingle = () =>
    Promise.resolve({
      data: (state.tables[table] ?? [])[0] ?? null,
      error: null,
    });
  chain.update = () => chain;
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => builder(table),
    rpc: (name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args });
      return state.rpcHandler
        ? state.rpcHandler(name, args)
        : Promise.resolve({ data: null, error: null });
    },
  },
}));

const context: GroupedBookingContext = {
  branchId: "branch-1",
  tenantId: "tenant-1",
  patientId: "patient-1",
  doctorId: "doctor-1",
  doctorLabel: "Dr. Test",
  serviceId: "service-1",
  serviceLabel: "Physio session",
  procedure: "Physio session",
  resourceId: "",
  room: "",
  durationMinutes: 30,
  notes: "",
  scheduledAt: "2026-12-19T18:00", // Saturday, Cairo wall clock
};

afterEach(() => {
  cleanup();
  state.rpcCalls = [];
  state.rpcHandler = null;
  state.tables = {};
  vi.clearAllMocks();
});

describe("GroupedWeeklyBookingSection", () => {
  it("blocks saving on a conflict until skipped and balance acknowledged", async () => {
    state.tables = {
      treatment_plans: [
        {
          id: "plan-1",
          branch_id: "branch-1",
          status: "active",
          total_sessions: 2,
          deleted_at: null,
        },
      ],
      treatment_sessions: [],
      appointments: [],
    };
    state.rpcHandler = async (name, args) => {
      if (name === "preview_grouped_weekly_booking") {
        const occurrences = args.p_occurrences as string[];
        return {
          data: occurrences.map((occurrence, index) => ({
            occurrence,
            conflict_reasons: index === 1 ? ["doctor_overlap"] : [],
          })),
          error: null,
        };
      }
      if (name === "create_grouped_weekly_booking") {
        return {
          data: { group_id: "group-1", appointment_ids: ["a", "b", "c"], count: 3 },
          error: null,
        };
      }
      return { data: null, error: null };
    };
    const onSaved = vi.fn();
    render(
      <GroupedWeeklyBookingSection
        lang="en"
        context={context}
        enabled
        onEnabledChange={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Preview appointments/ }),
    );

    expect(
      await screen.findByText(/Doctor already has an overlapping appointment/),
    ).toBeInTheDocument();
    const saveButton = screen.getByRole("button", { name: /Save series/ });
    expect(saveButton).toBeDisabled();

    // Skip the conflicted (second) occurrence.
    fireEvent.click(screen.getAllByRole("button", { name: "Skip" })[1]);

    // 3 included > 2 remaining sessions: warning must be acknowledged.
    expect(
      await screen.findByText(/exceeds the remaining session balance/),
    ).toBeInTheDocument();
    expect(saveButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(saveButton).not.toBeDisabled());

    fireEvent.click(saveButton);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    const create = state.rpcCalls.find(
      (call) => call.name === "create_grouped_weekly_booking",
    );
    expect(create).toBeTruthy();
    expect(create!.args.p_occurrences).toHaveLength(3);
    expect(create!.args.p_weekdays).toEqual([6]);
    expect(create!.args.p_weeks).toBe(4);
  });

  it("shows not-set-up when the migration is missing and never saves", async () => {
    state.tables = { treatment_plans: [], treatment_sessions: [], appointments: [] };
    state.rpcHandler = async () => ({
      data: null,
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.preview_grouped_weekly_booking in the schema cache",
      },
    });
    render(
      <GroupedWeeklyBookingSection
        lang="en"
        context={context}
        enabled
        onEnabledChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Preview appointments/ }),
    );
    expect(
      await screen.findByText(/not set up on the system yet/),
    ).toBeInTheDocument();
    expect(
      state.rpcCalls.some((call) => call.name === "create_grouped_weekly_booking"),
    ).toBe(false);
  });
});

describe("GroupedSeriesPanel", () => {
  it("lists the series and cancels only the upcoming rest via RPC", async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    state.tables = {
      appointment_booking_groups: [
        {
          id: "group-1",
          tenant_id: "tenant-1",
          branch_id: "branch-1",
          patient_id: "patient-1",
          doctor_id: "doctor-1",
          service_id: "service-1",
          resource_id: null,
          room: null,
          duration_minutes: 30,
          weekdays: [6],
          weeks: 4,
          starts_on: "2026-12-19",
          local_time: "18:00:00",
          status: "active",
          created_at: past,
          updated_at: past,
        },
      ],
      appointments: [
        {
          id: "appt-past",
          branch_id: "branch-1",
          patient_id: "patient-1",
          doctor_id: "doctor-1",
          service_id: "service-1",
          scheduled_at: past,
          duration_minutes: 30,
          status: "completed",
          room: null,
          booking_group_id: "group-1",
          booking_group_sequence: 1,
        },
        {
          id: "appt-future",
          branch_id: "branch-1",
          patient_id: "patient-1",
          doctor_id: "doctor-1",
          service_id: "service-1",
          scheduled_at: future,
          duration_minutes: 30,
          status: "scheduled",
          room: null,
          booking_group_id: "group-1",
          booking_group_sequence: 2,
        },
      ],
    };
    state.rpcHandler = async (name) =>
      name === "cancel_grouped_booking_remaining"
        ? { data: { group_id: "group-1", cancelled_count: 1 }, error: null }
        : { data: null, error: null };
    const onChanged = vi.fn();
    render(
      <GroupedSeriesPanel
        lang="en"
        branchId="branch-1"
        tenantId="tenant-1"
        groupId="group-1"
        appointmentId="appt-future"
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByText(/Weekly booking series/)).toBeInTheDocument();
    expect(screen.getByText(/Completed/)).toBeInTheDocument();
    // The completed past row offers no cancel action.
    expect(screen.getAllByRole("button", { name: "Cancel only this" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Cancel all upcoming/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Confirm cancelling 1/ }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(
      state.rpcCalls.some((call) => call.name === "cancel_grouped_booking_remaining"),
    ).toBe(true);
  });
});
