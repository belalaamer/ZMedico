import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Contract over the pending-booking no-hold migration: additive flag with
// today's behaviour as default, pending consumes no capacity and never
// auto-expires when the flag is off, first confirmation wins.

const migration = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261218170000_pending_booking_no_hold.sql",
  ),
  "utf8",
);
const rollback = readFileSync(
  resolve(process.cwd(), "docs/pending-booking-no-hold/rollback.sql"),
  "utf8",
);
const settingsUi = readFileSync(
  resolve(process.cwd(), "src/pages/settings/AppointmentSettings.tsx"),
  "utf8",
);

describe("pending booking no-hold migration contract", () => {
  it("is additive: one flag column defaulting to today's hold behaviour", () => {
    expect(migration).toContain(
      "ADD COLUMN IF NOT EXISTS pending_booking_holds_slot boolean NOT NULL DEFAULT true",
    );
    expect(migration).not.toMatch(/drop table|drop column|delete from/i);
  });

  it("slots ignore pending when the flag is off (doctor, resource, branch)", () => {
    const occurrences = migration.match(
      /COALESCE\(v_settings\.pending_booking_holds_slot, true\)/g,
    );
    // 4 slot checks + 1 resource pick in create + 3 confirm checks + expiry CASE
    expect(occurrences?.length).toBeGreaterThanOrEqual(9);
  });

  it("no-hold pending requests never auto-expire", () => {
    expect(migration).toContain("ELSE NULL");
    expect(migration).toContain("never auto-expire");
    // expiry jobs also respect a branch flipped to no-hold
    expect(migration).toContain(
      "SELECT s.pending_booking_holds_slot",
    );
  });

  it("room capacity trigger skips no-hold pending and excludes it from counts", () => {
    expect(migration).toContain(
      "IF NEW.booking_request_status = 'pending' AND NOT v_pending_holds_slot THEN",
    );
    expect(migration).toContain("OR (v_pending_holds_slot");
  });

  it("confirmation re-checks capacity so the first confirmation wins", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.confirm_public_booking");
    expect(migration).toContain("v_conflict := v_overlap_count >= GREATEST(v_capacity, 1)");
    expect(migration).toContain("RAISE EXCEPTION 'slot_unavailable'");
  });

  it("settings UI is safe before the migration is applied", () => {
    expect(settingsUi).toContain("pendingHoldSupported");
    expect(settingsUi).toContain("disabled={!pendingHoldSupported}");
  });

  it("rollback restores hold behaviour without deleting requests", () => {
    expect(rollback).toContain("pending_booking_holds_slot = true");
    expect(rollback).not.toMatch(/delete from|drop table/i);
  });
});

// Synthetic scenario model mirroring the SQL rules above: capacity 1,
// flag off. Two pending requests for the same slot both succeed and the
// slot stays available; first confirmation takes it; second is refused.
describe("synthetic no-hold scenario", () => {
  type Req = { id: string; status: "pending" | "confirmed" | "rejected" };
  const capacity = 1;
  const taken = (reqs: Req[]) =>
    reqs.filter((r) => r.status === "confirmed").length;
  const slotAvailable = (reqs: Req[]) => taken(reqs) < capacity;
  const confirm = (reqs: Req[], id: string) => {
    const req = reqs.find((r) => r.id === id)!;
    if (taken(reqs) >= capacity) return "slot_unavailable";
    req.status = "confirmed";
    return "confirmed";
  };

  it("spam pending requests cannot lock the slot; first confirm wins", () => {
    const reqs: Req[] = [
      { id: "spam-1", status: "pending" },
      { id: "spam-2", status: "pending" },
      { id: "real-patient", status: "pending" },
    ];
    expect(slotAvailable(reqs)).toBe(true);
    expect(confirm(reqs, "real-patient")).toBe("confirmed");
    expect(slotAvailable(reqs)).toBe(false);
    expect(confirm(reqs, "spam-1")).toBe("slot_unavailable");
  });
});
