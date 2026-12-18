import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useI18n } from "./I18nContext";
import { localizedTenantName } from "@/lib/tenantName";
import { hexToHslParts } from "@/lib/tenantBrandingColors";

export type BrandingSource = "zmedico" | "tenant";

const ZMEDICO_DEFAULTS = {
  display_name: "ZMedico",
  logo_url: null,
  favicon_url: null,
  primary_color: "#3a1a5e",
  secondary_color: "#6d3bb3",
  accent_color: "#d7b86e",
} as const;

export type TenantBranding = {
  tenant_id: string;
  display_name: string;
  tenant_name_en: string | null;
  tenant_name_ar: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  show_powered_by: boolean;
  display_name_source: BrandingSource;
  logo_source: BrandingSource;
  favicon_source: BrandingSource;
  colors_source: BrandingSource;
};

type BrandingContextValue = {
  branding: TenantBranding | null;
  loading: boolean;
  isBrandedTenantHost: boolean;
};

const BrandingContext = createContext<BrandingContextValue>({ branding: null, loading: false, isBrandedTenantHost: false });

declare global {
  interface Window {
    // Injected by the Worker into the HTML shell on tenant hostnames so the
    // clinic palette, name and favicon are right at first paint instead of
    // flashing the platform purple until the branding RPC returns.
    __ZMEDICO_TENANT_BRANDING__?: TenantBranding;
  }
}

function injectedBranding(): TenantBranding | null {
  try {
    const row = typeof window !== "undefined" ? window.__ZMEDICO_TENANT_BRANDING__ : undefined;
    return row && typeof row === "object" && typeof row.display_name === "string" ? row : null;
  } catch { return null; }
}

function isPlatformHost(hostname: string) {
  return !hostname || hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".workers.dev") || hostname === "zmedico.com" || hostname === "www.zmedico.com";
}

export function TenantBrandingProvider({ children }: { children: ReactNode }) {
  const { lang } = useI18n();
  const [branding, setBranding] = useState<TenantBranding | null>(() => injectedBranding());
  const [loading, setLoading] = useState(false);
  const [isBrandedTenantHost, setIsBrandedTenantHost] = useState(() => injectedBranding() !== null);

  useEffect(() => {
    let active = true;
    const hostname = typeof window === "undefined" ? "" : window.location.hostname.toLowerCase();
    // The Worker only injects branding on tenant hostnames, so its presence
    // is itself proof of a branded host.
    const brandedHost = injectedBranding() !== null || !isPlatformHost(hostname);
    setIsBrandedTenantHost(brandedHost);
    if (!brandedHost) {
      setBranding(null);
      setLoading(false);
      return () => { active = false; };
    }

    setLoading(true);
    void Promise.resolve(supabase.rpc("get_public_tenant_branding", { _hostname: hostname }))
      .then(({ data, error }) => {
        if (!active) return;
        const row = Array.isArray(data) ? data[0] : data;
        // Keep the Worker-injected branding if the refresh fails: dropping
        // it would flash the platform palette the injection exists to avoid.
        if (!error && row) setBranding(row as TenantBranding);
        else if (!injectedBranding()) setBranding(null);
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          if (!injectedBranding()) setBranding(null);
          setLoading(false);
        }
      });
    return () => { active = false; };
  }, []);

  const effectiveBranding = useMemo(() => {
    if (!branding) return null;
    return {
      ...branding,
      display_name: branding.display_name_source === "zmedico"
        ? ZMEDICO_DEFAULTS.display_name
        : localizedTenantName(branding, lang === "ar" ? "ar" : "en"),
      logo_url: branding.logo_source === "zmedico" ? ZMEDICO_DEFAULTS.logo_url : branding.logo_url,
      favicon_url: branding.favicon_source === "zmedico" ? ZMEDICO_DEFAULTS.favicon_url : branding.favicon_url,
      primary_color: branding.colors_source === "zmedico" ? ZMEDICO_DEFAULTS.primary_color : branding.primary_color,
      secondary_color: branding.colors_source === "zmedico" ? ZMEDICO_DEFAULTS.secondary_color : branding.secondary_color,
      accent_color: branding.colors_source === "zmedico" ? ZMEDICO_DEFAULTS.accent_color : branding.accent_color,
    };
  }, [branding, lang]);

  useEffect(() => {
    document.title = effectiveBranding?.display_name || "ZMedico";
    return () => { document.title = "ZMedico"; };
  }, [effectiveBranding]);

  useEffect(() => {
    const existing = document.head.querySelector<HTMLLinkElement>('link[data-tenant-favicon="true"]');
    const link = existing ?? document.head.appendChild(document.createElement("link"));
    link.setAttribute("data-tenant-favicon", "true");
    link.rel = "icon";
    const faviconUrl = effectiveBranding?.favicon_url?.toLowerCase() || "";
    link.type = faviconUrl.includes(".ico") ? "image/x-icon" : faviconUrl.includes(".svg") ? "image/svg+xml" : faviconUrl.includes(".webp") ? "image/webp" : "image/png";
    if (effectiveBranding?.favicon_url) {
      link.href = effectiveBranding.favicon_url;
    } else {
      link.removeAttribute("href");
    }
    return () => {
      link.remove();
    };
  }, [effectiveBranding?.favicon_url]);

  useEffect(() => {
    const root = document.documentElement;
    const properties = [
      "--tenant-brand-primary",
      "--tenant-brand-secondary",
      "--tenant-brand-accent",
      "--tenant-brand-primary-h",
      "--tenant-brand-primary-s",
      "--tenant-brand-primary-l",
      "--tenant-brand-primary-hsl",
      "--tenant-brand-secondary-h",
      "--tenant-brand-secondary-s",
      "--tenant-brand-secondary-l",
      "--tenant-brand-secondary-hsl",
      "--tenant-brand-accent-h",
      "--tenant-brand-accent-s",
      "--tenant-brand-accent-l",
      "--tenant-brand-accent-hsl",
    ];
    const clear = () => {
      root.removeAttribute("data-tenant-branded");
      properties.forEach((property) => root.style.removeProperty(property));
    };
    if (!effectiveBranding) {
      clear();
      return;
    }
    root.setAttribute("data-tenant-branded", "true");
    const colours = [
      ["primary", effectiveBranding.primary_color],
      ["secondary", effectiveBranding.secondary_color],
      ["accent", effectiveBranding.accent_color],
    ] as const;
    colours.forEach(([name, colour]) => {
      root.style.setProperty(`--tenant-brand-${name}`, colour);
      const hsl = hexToHslParts(colour);
      if (!hsl) return;
      root.style.setProperty(`--tenant-brand-${name}-h`, String(hsl.h));
      root.style.setProperty(`--tenant-brand-${name}-s`, `${hsl.s}%`);
      root.style.setProperty(`--tenant-brand-${name}-l`, `${hsl.l}%`);
      root.style.setProperty(`--tenant-brand-${name}-hsl`, hsl.components);
    });
    return clear;
  }, [effectiveBranding]);

  const value = useMemo(() => ({ branding: effectiveBranding, loading, isBrandedTenantHost }), [effectiveBranding, loading, isBrandedTenantHost]);
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

export function useTenantBranding() {
  return useContext(BrandingContext);
}
