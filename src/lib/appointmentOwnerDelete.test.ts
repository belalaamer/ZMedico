import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync(
  "supabase/migrations/20261201150000_appointment_owner_only_delete.sql",
  "utf8",
);
const page = readFileSync("src/pages/appointments/AppointmentDetail.tsx", "utf8");

describe("appointment deletion is system-owner only", () => {
  it("guards the RPC, the deleted_at transition, and the hard-delete policy", () => {
    expect(sql).toContain("soft_delete_appointment");
    expect(sql).toContain("only the system owner may delete appointments");
    expect(sql).toContain("_tg_appointments_owner_only_delete");
    expect(sql).toContain("appts_delete_system_owner");
  });

  it("shows the delete action only to the strict system-owner role", () => {
    expect(page).toContain('holdsAnyRole("system_owner")');
    expect(page).toContain('rpc("soft_delete_appointment"');
  });
});
