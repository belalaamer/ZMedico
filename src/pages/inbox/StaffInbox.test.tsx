import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Staff inbox render contract, synthetic data only:
// - conversations list + open chat render from conversations/messages
// - a missing nightly-review table (PR #313 not applied yet) degrades to
//   "no review data" instead of breaking the page
// - with review data, summary/intent/draft render and approving a draft is
//   an internal state change only (no send path exists on this page)

const state = vi.hoisted(() => ({ reviewsExist: true }));

const events = vi.hoisted(() => ({
  update: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: events.toast }) }));
vi.mock("@/contexts/I18nContext", () => ({
  useI18n: () => ({ lang: "ar", t: (key: string) => key }),
}));
vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({
    currentBranchId: "branch-1",
    branchSelectionReady: true,
    subscription: { tenant_id: "tenant-a" },
  }),
}));
vi.mock("@/lib/authz/useAuthorization", () => ({
  useAuthorization: () => ({ authz: { can: () => true } }),
}));

vi.mock("@/integrations/supabase/client", () => {
  const rowsFor = (table: string) => {
    if (table === "conversations") {
      return [
        {
          id: "conv-1",
          tenant_id: "tenant-a",
          branch_id: "branch-1",
          channel: "whatsapp",
          external_contact_id: "201000000001",
          patient_id: "pt-1",
          status: "human_active",
          handoff_reason: "asked for human",
          handoff_at: "2026-12-13T10:05:00Z",
          last_message_at: "2026-12-13T10:00:00Z",
          created_at: "2026-12-13T09:00:00Z",
          updated_at: "2026-12-13T10:00:00Z",
        },
        {
          id: "conv-foreign",
          tenant_id: "tenant-b",
          branch_id: "branch-1",
          channel: "whatsapp",
          external_contact_id: "201000000099",
          patient_id: null,
          status: "ai_active",
          handoff_reason: null,
          handoff_at: null,
          last_message_at: "2026-12-13T12:00:00Z",
          created_at: "2026-12-13T09:00:00Z",
          updated_at: "2026-12-13T12:00:00Z",
        },
      ];
    }
    if (table === "patients") {
      return [
        {
          id: "pt-1",
          first_name_ar: "مريض",
          last_name_ar: "تجريبي",
          first_name_en: null,
          last_name_en: null,
          phone: "01000000001",
        },
      ];
    }
    if (table === "messages") {
      return [
        {
          id: "msg-1",
          tenant_id: "tenant-a",
          conversation_id: "conv-1",
          direction: "inbound",
          sender_type: "patient",
          message_type: "text",
          content: "عندي ألم في ضهري وعايز أحجز",
          media_url: null,
          ai_generated: false,
          delivery_status: null,
          created_at: "2026-12-13T10:00:00Z",
        },
      ];
    }
    if (table === "conversation_nightly_reviews") {
      return [
        {
          id: "rev-1",
          tenant_id: "tenant-a",
          branch_id: "branch-1",
          conversation_id: "conv-1",
          patient_id: "pt-1",
          review_date: "2026-12-13",
          summary: "ألم ظهر ونية حجز واضحة",
          booking_intent_score: 88,
          tag: "hot_lead",
          follow_up_draft: "أهلاً بيك، تحب نحجزلك تقييم بكره؟",
          approval_status: "pending",
          created_at: "2026-12-13T23:00:00Z",
        },
      ];
    }
    return [];
  };

  return {
    supabase: {
      from: (table: string) => {
        const chain: Record<string, unknown> = {};
        for (const name of ["select", "eq", "in", "is", "or", "order", "limit"]) {
          chain[name] = () => chain;
        }
        chain.then = (
          resolve: (value: unknown) => unknown,
          reject: (reason: unknown) => unknown,
        ) => {
          if (table === "conversation_nightly_reviews" && !state.reviewsExist) {
            return Promise.resolve({
              data: null,
              error: {
                code: "PGRST205",
                message:
                  "Could not find the table 'public.conversation_nightly_reviews' in the schema cache",
              },
            }).then(resolve, reject);
          }
          return Promise.resolve({ data: rowsFor(table), error: null }).then(
            resolve,
            reject,
          );
        };
        chain.update = (payload: unknown) => {
          events.update(table, payload);
          const write: Record<string, unknown> = {
            then: (
              r: (value: unknown) => unknown,
              j: (reason: unknown) => unknown,
            ) =>
              Promise.resolve({ data: [{ id: "rev-1" }], error: null }).then(r, j),
          };
          write.eq = () => write;
          write.select = () => write;
          return write;
        };
        return chain;
      },
    },
  };
});

import StaffInbox from "./StaffInbox";

beforeEach(() => {
  state.reviewsExist = true;
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("staff inbox page", () => {
  it("renders the list, hides foreign-tenant rows, and opens a chat with its review", async () => {
    render(<StaffInbox />);
    const entry = await screen.findByRole("button", { name: /مريض تجريبي/ });
    expect(screen.queryByText("201000000099")).toBeNull();
    expect(screen.getByText(/88 نية حجز/)).toBeInTheDocument();

    fireEvent.click(entry);
    expect(await screen.findByText("عندي ألم في ضهري وعايز أحجز")).toBeInTheDocument();
    expect(screen.getAllByText("ألم ظهر ونية حجز واضحة").length).toBeGreaterThan(0);
    expect(screen.getByText("أهلاً بيك، تحب نحجزلك تقييم بكره؟")).toBeInTheDocument();
  });

  it("approving a draft only records the decision — nothing is sent", async () => {
    render(<StaffInbox />);
    fireEvent.click(await screen.findByRole("button", { name: /مريض تجريبي/ }));
    fireEvent.click(await screen.findByRole("button", { name: /اعتماد/ }));
    await waitFor(() =>
      expect(events.update).toHaveBeenCalledWith("conversation_nightly_reviews", {
        approval_status: "approved",
      }),
    );
    expect(await screen.findByText(/معتمدة — لسه ما اتبعتتش/)).toBeInTheDocument();
  });

  it("still renders conversations when the nightly-review table does not exist yet", async () => {
    state.reviewsExist = false;
    render(<StaffInbox />);
    expect(
      await screen.findByRole("button", { name: /مريض تجريبي/ }),
    ).toBeInTheDocument();
    // No review data, no hot filter, no crash.
    expect(screen.queryByText(/نية حجز عالية/)).toBeNull();
    expect(screen.queryByText(/88 نية حجز/)).toBeNull();
  });

  it("filters human-handled conversations", async () => {
    render(<StaffInbox />);
    await screen.findByRole("button", { name: /مريض تجريبي/ });
    fireEvent.click(screen.getByRole("button", { name: "الوكيل" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /مريض تجريبي/ })).toBeNull(),
    );
  });
});
