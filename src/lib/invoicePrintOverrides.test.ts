import { describe, expect, it } from "vitest";
import { applyInvoicePrintOverrides, printDateValue } from "./invoicePrintOverrides";

const invoice = {
  id: "inv-1",
  invoice_number: "INV-2026-0001",
  invoice_date: "2026-12-01",
  notes: "stored note",
  total: 500,
};
const payments = [
  { id: "p1", payment_date: "2026-12-01", amount: 200 },
  { id: "p2", payment_date: "2026-12-02", amount: 300 },
];

describe("invoice print overrides", () => {
  it("returns a corrected copy without mutating the stored objects", () => {
    const result = applyInvoicePrintOverrides(invoice, payments, {
      invoiceNumber: "INV-CUSTOM-9",
      invoiceDate: "2026-12-05",
      notes: "printed note",
      paymentDates: { p1: "2026-12-04" },
    });

    expect(result.invoice.invoice_number).toBe("INV-CUSTOM-9");
    expect(result.invoice.invoice_date).toBe("2026-12-05");
    expect(result.invoice.notes).toBe("printed note");
    expect(result.payments[0].payment_date).toBe("2026-12-04");
    expect(result.payments[1].payment_date).toBe("2026-12-02");
    expect(invoice.invoice_number).toBe("INV-2026-0001");
    expect(payments[0].payment_date).toBe("2026-12-01");
  });

  it("keeps the stored values when an override is blank", () => {
    const result = applyInvoicePrintOverrides(invoice, payments, { invoiceNumber: "  ", invoiceDate: "" });
    expect(result.invoice.invoice_number).toBe("INV-2026-0001");
    expect(result.invoice.invoice_date).toBe("2026-12-01");
  });

  it("can deliberately clear the printed note", () => {
    const result = applyInvoicePrintOverrides(invoice, payments, { notes: "" });
    expect(result.invoice.notes).toBe("");
  });

  it("normalizes date values to the input value", () => {
    expect(printDateValue("2026-12-01T00:00:00Z")).toBe("2026-12-01");
    expect(printDateValue(null)).toBe("");
  });
});
