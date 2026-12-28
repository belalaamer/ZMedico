import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./worker";

function testEnv(assets: Env["ASSETS"] = {} as Env["ASSETS"]): Env {
  return { ASSETS: assets, EMAIL: { send: vi.fn() } as unknown as Env["EMAIL"], EMAIL_FROM: "noreply@example.test" };
}

afterEach(() => vi.restoreAllMocks());

describe("custom domain gateway", () => {
  it.each(["null", "[]", '"text"', "42", "true"])("rejects non-object portal payload %s", async (body) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await worker.fetch(new Request("https://zmedico.com/api/patient-portal-email", {
      method: "POST", headers: { Authorization: "Bearer test-jwt" }, body,
    }), testEnv());
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects methods other than POST without contacting Supabase", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await worker.fetch(new Request("https://zmedico.com/api/domains", { method: "GET" }), testEnv());

    expect(response.status).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a controlled gateway error when the domain service is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

    const response = await worker.fetch(new Request("https://zmedico.com/api/domains", {
      method: "POST",
      headers: { Authorization: "Bearer test-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "list", tenant_id: "tenant-1" }),
    }), testEnv());

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Domain service is unavailable" });
  });

  it("rejects oversized bodies at the Worker edge", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const body = JSON.stringify({ action: "list", tenant_id: "x", padding: "a".repeat(33_000) });

    const response = await worker.fetch(new Request("https://zmedico.com/api/domains", { method: "POST", body, headers: { "Content-Type": "application/json" } }), testEnv());

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks an unregistered provider subdomain on the index document", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn();

    const response = await worker.fetch(new Request("https://probe.zmedico.com/index.html", { method: "GET" }), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Tenant subdomain is not active");
    expect(assetsFetch).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("redirects the active provider subdomain root to /auth", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ tenant_id: "tenant-1", default_branch_id: "branch-1" }]), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn();

    const response = await worker.fetch(new Request("https://blitzphysio.zmedico.com/?utm_source=marketing", { method: "GET" }), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://blitzphysio.zmedico.com/auth?utm_source=marketing");
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it("redirects an active custom hostname root to its tenant login", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ tenant_id: "tenant-1", default_branch_id: "branch-1" }]), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn();

    const response = await worker.fetch(new Request("https://www.psipump.com/", { method: "GET" }), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://www.psipump.com/auth");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assetsFetch).not.toHaveBeenCalled();
  });


  it("injects tenant branding and link language into the HTML shell before first paint", async () => {
    const branding = [{
      tenant_id: "tenant-1", display_name: "Blitz Physio", tenant_name_en: "Blitz Physio", tenant_name_ar: "Blitz Physio",
      logo_url: "https://blitzphysio.com/assets/logo_dark.png", favicon_url: "https://blitzphysio.com/assets/logo_dark.png",
      primary_color: "#0D1520", secondary_color: "#155A87", accent_color: "#D6A24A", show_powered_by: false,
      display_name_source: "tenant", logo_source: "tenant", favicon_source: "tenant", colors_source: "tenant",
    }];
    const fetchMock = vi.fn(async (input: string) => new Response(
      JSON.stringify(String(input).includes("get_public_tenant_branding") ? branding : [{ tenant_id: "tenant-1" }]),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const shell = '<!doctype html><html lang="en"><head><meta name="theme-color" content="#3a1a5e" />'
      + '<meta name="apple-mobile-web-app-title" content="ZMedico" /><link rel="icon" type="image/x-icon" href="/favicon.ico" />'
      + '<link rel="manifest" href="/manifest.webmanifest" /><link rel="apple-touch-icon" href="/icon.svg" />'
      + '<title>ZMedico</title>'
      + '<meta name="description" content="ZMedico is an all-in-one clinic management system">'
      + '<meta name="author" content="ZMedico" />'
      + '<meta property="og:site_name" content="ZMedico" /><meta property="og:url" content="https://zmedico.com/" />'
      + '<meta property="og:title" content="ZMedico"><meta property="og:description" content="ZMedico is an all-in-one clinic management system">'
      + '<meta property="og:image" content="https://zmedico.com/og-image.png">'
      + '<meta name="twitter:title" content="ZMedico"><meta name="twitter:description" content="ZMedico is an all-in-one clinic management system">'
      + '<meta name="twitter:image" content="https://zmedico.com/og-image.png">'
      + '</head><body><div id="root"></div></body></html>';
    const assetsFetch = vi.fn().mockResolvedValue(new Response(shell, { status: 200, headers: { "Content-Type": "text/html" } }));

    const arabic = await worker.fetch(new Request("https://portal.blitzphysio.com/patient-portal/login?lang=ar"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));
    const arabicHtml = await arabic.text();
    expect(arabic.status).toBe(200);
    expect(arabicHtml).toContain('<html lang="ar" dir="rtl" data-tenant-branded="true"');
    expect(arabicHtml).toContain("--tenant-brand-primary:#0D1520");
    expect(arabicHtml).toContain("--tenant-brand-secondary:#155A87");
    expect(arabicHtml).toContain("--tenant-brand-accent:#D6A24A");
    expect(arabicHtml).toContain('<meta name="theme-color" content="#0D1520" />');
    expect(arabicHtml).toContain("<title>Blitz Physio</title>");
    expect(arabicHtml).toContain('href="https://blitzphysio.com/assets/logo_dark.png"');
    expect(arabicHtml).toContain("window.__ZMEDICO_TENANT_BRANDING__=");
    expect(arabicHtml).not.toContain("#3a1a5e");
    // Crawler/social metadata carries the clinic, never platform marketing.
    expect(arabicHtml).toContain('<meta name="description" content="Blitz Physio — حجز المواعيد أونلاين وبوابة المريض." />');
    expect(arabicHtml).toContain('<meta property="og:site_name" content="Blitz Physio" />');
    expect(arabicHtml).toContain('<meta property="og:url" content="https://portal.blitzphysio.com/patient-portal/login" />');
    expect(arabicHtml).toContain('<meta property="og:title" content="Blitz Physio" />');
    expect(arabicHtml).toContain('<meta property="og:image" content="https://blitzphysio.com/assets/logo_dark.png" />');
    expect(arabicHtml).toContain('<meta name="twitter:title" content="Blitz Physio" />');
    expect(arabicHtml).toContain('<link rel="apple-touch-icon" href="https://blitzphysio.com/assets/logo_dark.png" />');
    expect(arabicHtml).not.toContain("all-in-one clinic management");
    expect(arabicHtml).not.toContain("https://zmedico.com/og-image.png");
    expect(arabicHtml).not.toContain('href="/favicon.ico"');
    expect(arabicHtml).not.toContain('href="/icon.svg"');

    assetsFetch.mockResolvedValue(new Response(shell, { status: 200, headers: { "Content-Type": "text/html" } }));
    const english = await worker.fetch(new Request("https://book.blitzphysio.com/book?tenant=blitz-physio&lang=en"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));
    expect(await english.text()).toContain('<html lang="en" dir="ltr" data-tenant-branded="true"');
  });

  it("opens the partners front door on the partners sign-in, noindexed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ tenant_id: "tenant-1" }]), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn();

    const response = await worker.fetch(new Request("https://partners.blitzphysio.com/?lang=ar", { method: "GET" }), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://partners.blitzphysio.com/referrer-portal/login?lang=ar");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it("serves the clinic manifest and favicon on a tenant hostname, 404s unknown hosts, and leaves the platform assets alone", async () => {
    const branding = [{
      tenant_id: "tenant-1", display_name: "Blitz Physio", tenant_name_en: "Blitz Physio", tenant_name_ar: "Blitz Physio",
      logo_url: "https://blitzphysio.com/assets/logo_dark.png", favicon_url: null,
      primary_color: "#0D1520", secondary_color: "#155A87", accent_color: "#D6A24A", show_powered_by: false,
      display_name_source: "tenant", logo_source: "tenant", favicon_source: "zmedico", colors_source: "tenant",
    }];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const hostname = JSON.parse(String(init?.body ?? "{}"))._hostname as string;
      if (hostname === "unknown.example.com") {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify(String(input).includes("get_public_tenant_branding") ? branding : [{ tenant_id: "tenant-1" }]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn().mockResolvedValue(new Response('{"name":"ZMedico"}', { status: 200, headers: { "Content-Type": "application/manifest+json" } }));
    const env = testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]);

    const manifest = await worker.fetch(new Request("https://book.blitzphysio.com/manifest.webmanifest"), env);
    expect(manifest.status).toBe(200);
    const manifestJson = await manifest.json() as { name: string; theme_color: string; icons: { src: string }[] };
    expect(manifestJson.name).toBe("Blitz Physio");
    expect(manifestJson.theme_color).toBe("#0D1520");
    // Logo stands in as the icon when no dedicated favicon was uploaded.
    expect(manifestJson.icons[0]?.src).toBe("https://blitzphysio.com/assets/logo_dark.png");

    const favicon = await worker.fetch(new Request("https://book.blitzphysio.com/favicon.ico"), env);
    expect(favicon.status).toBe(302);
    expect(favicon.headers.get("Location")).toBe("https://blitzphysio.com/assets/logo_dark.png");

    for (const path of ["/manifest.webmanifest", "/favicon.ico"]) {
      const unknown = await worker.fetch(new Request(`https://unknown.example.com${path}`), env);
      expect(unknown.status).toBe(404);
    }
    expect(assetsFetch).not.toHaveBeenCalled();

    const platform = await worker.fetch(new Request("https://zmedico.com/manifest.webmanifest"), env);
    expect(platform.status).toBe(200);
    expect(await platform.text()).toContain('"name":"ZMedico"');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it("drops platform icon and social image links when the clinic uploaded none", async () => {
    const branding = [{
      tenant_id: "tenant-1", display_name: "Blitz Physio", tenant_name_en: "Blitz Physio", tenant_name_ar: "Blitz Physio",
      logo_url: null, favicon_url: null,
      primary_color: "#0D1520", secondary_color: "#155A87", accent_color: "#D6A24A", show_powered_by: false,
      display_name_source: "tenant", logo_source: "zmedico", favicon_source: "zmedico", colors_source: "tenant",
    }];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => new Response(
      JSON.stringify(String(input).includes("get_public_tenant_branding") ? branding : [{ tenant_id: "tenant-1" }]),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )));
    const shell = '<!doctype html><html lang="en"><head><meta name="theme-color" content="#3a1a5e" />'
      + '<meta name="apple-mobile-web-app-title" content="ZMedico" /><link rel="icon" href="/favicon.ico" />'
      + '<link rel="apple-touch-icon" href="/icon.svg" /><title>ZMedico</title>'
      + '<meta property="og:image" content="https://zmedico.com/og-image.png">'
      + '<meta name="twitter:image" content="https://zmedico.com/og-image.png">'
      + '</head><body><div id="root"></div></body></html>';
    const assetsFetch = vi.fn().mockResolvedValue(new Response(shell, { status: 200, headers: { "Content-Type": "text/html" } }));

    const response = await worker.fetch(new Request("https://book.blitzphysio.com/book?lang=en"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));
    const html = await response.text();
    expect(html).toContain("<title>Blitz Physio</title>");
    expect(html).not.toContain("/favicon.ico");
    expect(html).not.toContain("/icon.svg");
    expect(html).not.toContain("og-image.png");
  });

  it("keeps the patient portal root on its existing entry, noindexed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ tenant_id: "tenant-1" }]), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await worker.fetch(new Request("https://portal.blitzphysio.com/", { method: "GET" }), testEnv({ fetch: vi.fn() } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://portal.blitzphysio.com/auth");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("keeps the platform hostname on the public shell", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assetsFetch = vi.fn().mockResolvedValue(new Response("app shell", { status: 200, headers: { "Content-Type": "text/html" } }));

    const response = await worker.fetch(new Request("https://zmedico.com/", { method: "GET" }), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it("adds browser security headers to the HTML shell", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const assetsFetch = vi.fn().mockResolvedValue(new Response("app shell", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    }));

    const response = await worker.fetch(new Request("https://zmedico.com/"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(response.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'self'");
    expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=(self)");
  });

  it("rejects oversized patient portal email bodies before Supabase calls", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await worker.fetch(new Request("https://zmedico.com/api/patient-portal-email", {
      method: "POST",
      headers: { Authorization: "Bearer test-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ patient_id: "00000000-0000-0000-0000-000000000000", username: "u", temporary_password: "password", padding: "x".repeat(17_000) }),
    }), testEnv());

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an overlong portal username before authentication lookup", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await worker.fetch(new Request("https://zmedico.com/api/patient-portal-email", {
      method: "POST",
      headers: { Authorization: "Bearer test-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ patient_id: "00000000-0000-0000-0000-000000000000", username: "u".repeat(121), temporary_password: "password" }),
    }), testEnv());

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("distinguishes an unavailable authentication service from invalid credentials", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

    const response = await worker.fetch(new Request("https://zmedico.com/api/patient-portal-email", {
      method: "POST",
      headers: { Authorization: "Bearer test-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ patient_id: "00000000-0000-0000-0000-000000000000", username: "patient", temporary_password: "password" }),
    }), testEnv());

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Authentication service is unavailable" });
  });

  it("forwards the authenticated request to the Supabase function", async () => {
    const upstream = new Response(JSON.stringify({ domains: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    const fetchMock = vi.fn().mockResolvedValue(upstream);
    vi.stubGlobal("fetch", fetchMock);
    const body = JSON.stringify({ action: "list", tenant_id: "tenant-1" });

    const response = await worker.fetch(new Request("https://zmedico.com/api/domains", { method: "POST", body, headers: { Authorization: "Bearer test-jwt", apikey: "public-key", "Content-Type": "application/json" } }), testEnv());
    const forwardedRequest = fetchMock.mock.calls[0]?.[0] as string;
    const forwardedInit = fetchMock.mock.calls[0]?.[1] as RequestInit;

    expect(response.status).toBe(200);
    expect(forwardedRequest).toBe("https://rqcmnfzfytyyicelvifk.supabase.co/functions/v1/manage-custom-domain");
    expect(new Headers(forwardedInit.headers).get("Authorization")).toBe("Bearer test-jwt");
    expect(new Headers(forwardedInit.headers).get("apikey")).toBe("public-key");
    expect(await response.text()).toContain("domains");
  });
});

describe("missing asset handling", () => {
  function shellAssets() {
    return { fetch: vi.fn().mockResolvedValue(new Response("<html><div id='root'></div></html>", { status: 200, headers: { "Content-Type": "text/html" } })) } as unknown as Env["ASSETS"];
  }

  it("404s a missing image instead of returning the SPA shell", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const assets = shellAssets();

    const response = await worker.fetch(new Request("https://zmedico.com/this-does-not-exist.png"), testEnv(assets));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Asset not found");
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("404s a purged hashed chunk with the JavaScript message", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const response = await worker.fetch(new Request("https://zmedico.com/assets/index-DEADBEEF.js"), testEnv(shellAssets()));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("JavaScript asset not found");
  });

  it("404s a missing stylesheet that the asset binding answers with markup", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const response = await worker.fetch(new Request("https://zmedico.com/assets/index-DEADBEEF.css"), testEnv(shellAssets()));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Asset not found");
  });

  it("serves a real image unchanged and without a domain lookup", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const assetsFetch = vi.fn().mockResolvedValue(new Response("PNG", { status: 200, headers: { "Content-Type": "image/png" } }));

    const response = await worker.fetch(new Request("https://zmedico.com/og-image.png"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(await response.text()).toBe("PNG");
    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("keeps caching a real hashed chunk immutably", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const assetsFetch = vi.fn().mockResolvedValue(new Response("console.log(1)", { status: 200, headers: { "Content-Type": "text/javascript" } }));

    const response = await worker.fetch(new Request("https://zmedico.com/assets/index-3BEVO31l.js"), testEnv({ fetch: assetsFetch } as unknown as Env["ASSETS"]));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
  });

  it("never 404s a dot-free deep link, and never intercepts a .html path", async () => {
    vi.stubGlobal("fetch", vi.fn());
    // On Production the asset router canonicalises /index.html to / with a 307,
    // so this case pins the Worker's own rule against a stub that answers HTML,
    // not the redirect.
    for (const path of ["/queue", "/patients/12", "/index.html"]) {
      const response = await worker.fetch(new Request(`https://zmedico.com${path}`), testEnv(shellAssets()));

      expect(response.status).toBe(200);
      expect(await response.text()).toContain("<div id='root'>");
    }
  });

  it("routes /assets/* through the Worker so the guard can run there", () => {
    const config = readFileSync("wrangler.toml", "utf8");

    expect(config).toMatch(/run_worker_first\s*=\s*\["\/\*"\]/);
    expect(config).not.toContain("!/assets/*");
    expect(config).toContain('not_found_handling = "single-page-application"');
  });
});
