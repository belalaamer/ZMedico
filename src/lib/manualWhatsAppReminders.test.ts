import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const statusMigration = readFileSync("supabase/migrations/20261210104626_reminder_manual_status.sql", "utf8");
const gateMigration = readFileSync("supabase/migrations/20261210104639_manual_whatsapp_reminder_gate.sql", "utf8");
const page = readFileSync("src/pages/reminders/ScheduledReminders.tsx", "utf8");

describe("manual WhatsApp reminder queue", () => {
  it("adds a manual status and keeps the cron away from it", () => {
    expect(statusMigration).toContain("add value if not exists 'manual'");
    expect(gateMigration).toContain("NEW.status := 'manual'");
    expect(gateMigration).toContain("whatsapp_enabled");
    expect(gateMigration).toContain("before insert on public.reminders");
  });

  it("lets the desk open WhatsApp with the rendered message and mark it sent", () => {
    expect(page).toContain("buildWhatsAppLink");
    expect(page).toContain("openWhatsApp");
    expect(page).toContain("markSent");
    expect(page).toContain('status: "pending" | "sent" | "failed" | "cancelled" | "manual"');
  });

  it("surfaces the manual count and filter", () => {
    expect(page).toContain("manualCount");
    expect(page).toContain('value="manual"');
    expect(page).toContain("manualSend");
  });
});
