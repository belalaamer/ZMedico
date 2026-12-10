export type InvoicePrintOverrides = {
  invoiceNumber?: string;
  invoiceDate?: string;
  notes?: string;
  paymentDates?: Record<string, string>;
};

export function printDateValue(value: unknown): string {
  return String(value ?? "").slice(0, 10);
}

/**
 * Builds the copy the PDF renderer sees. The stored invoice/payment objects
 * are never mutated, so a print correction cannot become an accounting change.
 */
export function applyInvoicePrintOverrides(
  invoice: any,
  payments: any[],
  overrides: InvoicePrintOverrides,
): { invoice: any; payments: any[] } {
  const invoiceNumber = overrides.invoiceNumber?.trim() || invoice.invoice_number;
  const invoiceDate = overrides.invoiceDate?.trim() || invoice.invoice_date;
  return {
    invoice: {
      ...invoice,
      invoice_number: invoiceNumber,
      invoice_date: invoiceDate,
      notes: overrides.notes !== undefined ? overrides.notes : invoice.notes,
    },
    payments: payments.map((payment) => {
      const printedDate = overrides.paymentDates?.[payment.id];
      return printedDate ? { ...payment, payment_date: printedDate } : payment;
    }),
  };
}
