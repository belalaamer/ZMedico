import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("./I18nContext", () => ({ useI18n: () => ({ lang: "en" }) }));

import { TenantBrandingProvider, useTenantBranding } from "./TenantBrandingContext";

const injected = {
  tenant_id: "tenant-1",
  display_name: "Blitz Physio",
  tenant_name_en: "Blitz Physio",
  tenant_name_ar: "Blitz Physio",
  logo_url: "https://blitzphysio.com/assets/logo_dark.png",
  favicon_url: "https://blitzphysio.com/assets/logo_dark.png",
  primary_color: "#0D1520",
  secondary_color: "#155A87",
  accent_color: "#D6A24A",
  show_powered_by: false,
  display_name_source: "tenant",
  logo_source: "tenant",
  favicon_source: "tenant",
  colors_source: "tenant",
} as const;

function Child() {
  const { branding, isBrandedTenantHost } = useTenantBranding();
  return <output aria-label="branding">{branding?.display_name ?? "none"}:{String(isBrandedTenantHost)}</output>;
}

afterEach(() => {
  cleanup();
  delete window.__ZMEDICO_TENANT_BRANDING__;
  document.documentElement.removeAttribute("data-tenant-branded");
  document.documentElement.removeAttribute("style");
  vi.clearAllMocks();
});

it("starts from the Worker-injected branding without waiting for the RPC", async () => {
  window.__ZMEDICO_TENANT_BRANDING__ = { ...injected };
  rpc.mockReturnValue(new Promise(() => {}));
  render(<TenantBrandingProvider><Child /></TenantBrandingProvider>);
  expect(screen.getByLabelText("branding")).toHaveTextContent("Blitz Physio:true");
  expect(document.documentElement.getAttribute("data-tenant-branded")).toBe("true");
  expect(document.documentElement.style.getPropertyValue("--tenant-brand-primary")).toBe("#0D1520");
  expect(document.title).toBe("Blitz Physio");
});

it("keeps injected branding when the refresh RPC fails", async () => {
  window.__ZMEDICO_TENANT_BRANDING__ = { ...injected };
  rpc.mockResolvedValue({ data: null, error: { message: "down" } });
  render(<TenantBrandingProvider><Child /></TenantBrandingProvider>);
  await waitFor(() => expect(rpc).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByLabelText("branding")).toHaveTextContent("Blitz Physio:true"));
});
