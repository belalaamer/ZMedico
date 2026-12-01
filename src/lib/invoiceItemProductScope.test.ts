import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const dialog = readFileSync("src/pages/invoices/CreateInvoiceDialog.tsx", "utf8");
const migration = readFileSync(
  "supabase/migrations/20261201130000_invoice_items_product_scope.sql",
  "utf8",
);

describe("invoice lines only link products to the products FK", () => {
  it("sends a product_id only for a product line", () => {
    expect(dialog).toContain(
      'product_id: it.item_type === "product" ? (it.product_id ?? null) : null',
    );
  });

  it("normalises every non-product line before the FK is checked", () => {
    expect(migration).toContain("NEW.item_type <> 'product'::public.invoice_item_type");
    expect(migration).toContain("NEW.product_id := null");
    expect(migration).toContain("before insert or update of item_type, product_id");
  });
});
