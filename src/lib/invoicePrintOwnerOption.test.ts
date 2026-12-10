import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/pages/invoices/InvoiceDetail.tsx", "utf8");

describe("invoice print copy editing is system-owner only and print-only", () => {
  it("opens the editor only for the strict system-owner role", () => {
    expect(page).toContain('holdsAnyRole("system_owner")');
    expect(page).toContain("openPrintEditor");
    expect(page).toContain("applyInvoicePrintOverrides");
  });

  it("states that the changes are not saved to the system", () => {
    expect(page).toContain("تعديل نسخة الطباعة");
    expect(page).toContain("لا تُحفظ في النظام");
  });

  it("offers the fields the owner corrects before printing", () => {
    expect(page).toContain("print-invoice-number");
    expect(page).toContain("print-invoice-date");
    expect(page).toContain("print-invoice-notes");
    expect(page).toContain("تواريخ الدفعات على النسخة المطبوعة");
  });
});
