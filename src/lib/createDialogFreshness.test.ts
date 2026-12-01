import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const invoice = readFileSync("src/pages/invoices/CreateInvoiceDialog.tsx", "utf8");
const patients = readFileSync("src/pages/patients/Patients.tsx", "utf8");
const payment = readFileSync("src/pages/payments/RecordPaymentDialog.tsx", "utf8");

describe("create dialogs start fresh after an abandoned entry", () => {
  it("resets the invoice draft on close unless a pending operation exists", () => {
    expect(invoice).toContain("const resetDraft = () => {");
    expect(invoice).toContain(
      "if (pendingInvoiceSaveRef.current || pendingCollectionRef.current || unresolvedDirectInvoiceIdRef.current)",
    );
    expect(invoice).toContain("resetDraft();");
    expect(invoice).toContain('setItems([{ item_type: "service", description_en: ""');
  });

  it("clears the patient registration form on every open path", () => {
    expect(patients).toContain("const resetPatientForm = () => {");
    expect(patients).toContain("if (o) resetPatientForm();");
    expect(patients).toContain("if (open) resetPatientForm();");
  });

  it("keeps the payment dialog reset on every open", () => {
    expect(payment).toContain("if (!open) return;");
    expect(payment).toContain('setPid(patientId ?? "");');
  });
});
