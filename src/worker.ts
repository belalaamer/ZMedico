export interface Env {
  ASSETS: Fetcher;
  EMAIL: SendEmail;
  EMAIL_FROM: string;
  RESEND_API_KEY?: string;
}

const DOMAIN_FUNCTION_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/functions/v1/manage-custom-domain";
const SUPABASE_REST_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/rest/v1/rpc/resolve_active_tenant_domain";
const SUPABASE_BRANDING_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/rest/v1/rpc/get_public_tenant_branding";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Vu3oi0N4hmxPzTsScwrwFA_Wt3-CUyU";
// The only suffix a provider-issued clinic subdomain ends in. zmedico.com is
// the project's single domain for the site, e-mail and invitations, so the
// former belalaamer.com suffix is gone: that zone no longer resolves, its three
// clinics are already served on *.zmedico.com, and its two remaining
// tenant_domains rows are disabled.
const PROVIDER_SUBDOMAIN_SUFFIXES = ["zmedico.com"];
const DOMAIN_GATEWAY_PATH = "/api/domains";
const PATIENT_PORTAL_EMAIL_PATH = "/api/patient-portal-email";
const MAX_PORTAL_EMAIL_BODY_BYTES = 16 * 1024;
const SUPABASE_AUTH_USER_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/auth/v1/user";
const SUPABASE_PATIENT_CONTEXT_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/rest/v1/rpc/patient_portal_send_context";
const SUPABASE_EMAIL_TEMPLATE_URL = "https://rqcmnfzfytyyicelvifk.supabase.co/rest/v1/email_templates";
const PROVIDER_SUBDOMAIN_HEALTH_PATH = "/_zmedico/provisioning-check";
const MAX_GATEWAY_BODY_BYTES = 32 * 1024;
const UPSTREAM_TIMEOUT_MS = 10_000;
// The Cloudflare account subdomain still reads "belalaamer", so this preview
// host is not the retired marketing domain and cannot be renamed from here. It
// is kept because CI's smoke test and the CORS pin below both depend on it.
const DEFAULT_ORIGIN = "https://zmedico2.belalaamer.workers.dev";
// Platform-owned hostnames: the marketing site on the apex and www, plus the
// account-subdomain preview host above. A hostname absent from this set is
// treated as a tenant's own domain and must resolve to an active tenant_domains
// row, or it 404s -- which is how www used to break the marketing site.
const PLATFORM_HOSTNAMES = new Set([
  "zmedico.com",
  "www.zmedico.com",
  "zmedico2.belalaamer.workers.dev",
]);

type PortalEmailInput = {
  patient_id?: unknown;
  temporary_password?: unknown;
  username?: unknown;
  language?: unknown;
};

type PortalSendContext = {
  allowed?: boolean;
  email?: string | null;
  patient_name?: string | null;
  patient_name_ar?: string | null;
  support_email?: string | null;
  support_phone?: string | null;
  clinic_name?: string | null;
  clinic_name_ar?: string | null;
  email_enabled?: boolean;
  email_provider?: string | null;
  email_sender_name?: string | null;
  email_sender_address?: string | null;
  email_reply_to?: string | null;
};

type PortalEmailTemplate = {
  subject_en?: string | null;
  subject_ar?: string | null;
  body_en?: string | null;
  body_ar?: string | null;
};

function gatewayHeaders(request: Request): Headers {
  const origin = request.headers.get("Origin");
  const headers = new Headers({
    "Access-Control-Allow-Origin": origin === DEFAULT_ORIGIN ? origin : DEFAULT_ORIGIN,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-idempotency-key",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  return headers;
}

function isProviderSubdomainHost(hostname: string): boolean {
  for (const suffix of PROVIDER_SUBDOMAIN_SUFFIXES) {
    const withDot = `.${suffix}`;
    if (!hostname.endsWith(withDot)) continue;
    const slug = hostname.slice(0, -withDot.length);
    if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) return true;
  }
  return false;
}

async function hasActiveTenantDomain(hostname: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(SUPABASE_REST_URL, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ _hostname: hostname }),
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const payload = await response.json() as unknown;
    return Array.isArray(payload) && payload.length > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}


type TenantBrandingRow = {
  tenant_id?: unknown;
  display_name?: unknown;
  tenant_name_en?: unknown;
  tenant_name_ar?: unknown;
  logo_url?: unknown;
  favicon_url?: unknown;
  primary_color?: unknown;
  secondary_color?: unknown;
  accent_color?: unknown;
  show_powered_by?: unknown;
  display_name_source?: unknown;
  logo_source?: unknown;
  favicon_source?: unknown;
  colors_source?: unknown;
};

const ZMEDICO_BRAND_DEFAULTS = { primary: "#3a1a5e", secondary: "#6d3bb3", accent: "#d7b86e" } as const;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function brandColor(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
}

// Same conversion TenantBrandingContext applies after the RPC returns; doing
// it here lets the served HTML carry the tenant palette at first paint.
function hexToHslParts(value: string): { h: number; s: number; l: number; components: string } | null {
  if (!HEX_COLOR.test(value)) return null;
  const int = Number.parseInt(value.slice(1), 16);
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  const h = Math.round(hue);
  const sat = Math.round(saturation * 100);
  const l = Math.round(lightness * 100);
  return { h, s: sat, l, components: `${h} ${sat}% ${l}%` };
}

async function fetchTenantBranding(hostname: string): Promise<TenantBrandingRow | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(SUPABASE_BRANDING_URL, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ _hostname: hostname }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json() as unknown;
    const row = Array.isArray(payload) ? payload[0] : payload;
    return row && typeof row === "object" ? row as TenantBrandingRow : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function safeBrandUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch { return null; }
}

// Rewrite the SPA shell for a tenant hostname so the clinic identity is
// present in the first paint: palette variables + data-tenant-branded on
// <html> (the exact hooks index.css and TenantBrandingContext use), the
// tenant title/theme colour/favicon, the link language (?lang=) as lang/dir,
// and the branding row itself for React to start from. Without this the
// shell paints ZMedico purple and only recolours once React mounts and the
// branding RPC returns — the visible flash on app/portal/book hostnames.
function replaceMetaContent(html: string, attr: "name" | "property", key: string, value: string): string {
  const pattern = new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`, "i");
  const tag = `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`;
  return pattern.test(html) ? html.replace(pattern, tag) : html.replace("</head>", `${tag}</head>`);
}

function removeMeta(html: string, attr: "name" | "property", key: string): string {
  return html.replace(new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`, "i"), "");
}

// The tenant's own icon, preferring the dedicated favicon and falling back
// to the logo: a clinic that uploaded only a logo must not keep showing the
// platform "Z" in tabs and search results.
function tenantIconUrl(branding: TenantBrandingRow): string | null {
  if (branding.favicon_source !== "zmedico") {
    const favicon = safeBrandUrl(branding.favicon_url);
    if (favicon) return favicon;
  }
  return branding.logo_source === "zmedico" ? null : safeBrandUrl(branding.logo_url);
}

function tenantDisplayName(branding: TenantBrandingRow, lang: "ar" | "en" | null): string {
  const localizedName = lang === "ar"
    ? (typeof branding.tenant_name_ar === "string" && branding.tenant_name_ar.trim() ? branding.tenant_name_ar : branding.display_name)
    : (typeof branding.tenant_name_en === "string" && branding.tenant_name_en.trim() ? branding.tenant_name_en : branding.display_name);
  return branding.display_name_source === "zmedico"
    ? "ZMedico"
    : (typeof localizedName === "string" && localizedName.trim() ? localizedName.trim().slice(0, 120) : "ZMedico");
}

function tenantDescription(displayName: string, lang: "ar" | "en" | null): string {
  return lang === "ar"
    ? `${displayName} — حجز المواعيد أونلاين وبوابة المريض.`
    : `${displayName} — online appointment booking and patient portal.`;
}

function injectTenantBranding(html: string, branding: TenantBrandingRow, lang: "ar" | "en" | null, pageUrl: string): string {
  const tenantColors = branding.colors_source !== "zmedico";
  const primary = tenantColors ? brandColor(branding.primary_color, ZMEDICO_BRAND_DEFAULTS.primary) : ZMEDICO_BRAND_DEFAULTS.primary;
  const secondary = tenantColors ? brandColor(branding.secondary_color, ZMEDICO_BRAND_DEFAULTS.secondary) : ZMEDICO_BRAND_DEFAULTS.secondary;
  const accent = tenantColors ? brandColor(branding.accent_color, ZMEDICO_BRAND_DEFAULTS.accent) : ZMEDICO_BRAND_DEFAULTS.accent;
  const displayName = tenantDisplayName(branding, lang);
  const tenantNamed = branding.display_name_source !== "zmedico";
  const favicon = tenantIconUrl(branding);
  const logo = branding.logo_source === "zmedico" ? null : safeBrandUrl(branding.logo_url);
  const socialImage = logo ?? favicon;

  const variables: string[] = [];
  for (const [name, colour] of [["primary", primary], ["secondary", secondary], ["accent", accent]] as const) {
    variables.push(`--tenant-brand-${name}:${colour}`);
    const hsl = hexToHslParts(colour);
    if (hsl) {
      variables.push(`--tenant-brand-${name}-h:${hsl.h}`);
      variables.push(`--tenant-brand-${name}-s:${hsl.s}%`);
      variables.push(`--tenant-brand-${name}-l:${hsl.l}%`);
      variables.push(`--tenant-brand-${name}-hsl:${hsl.components}`);
    }
  }
  const secondaryHsl = hexToHslParts(secondary);
  const firstPaintBackground = secondaryHsl ? `hsl(${secondaryHsl.h} 45% 97%)` : "#ffffff";

  const htmlLang = lang ?? "en";
  const htmlDir = htmlLang === "ar" ? "rtl" : "ltr";
  let out = html.replace(/<html\b[^>]*>/i,
    `<html lang="${htmlLang}" dir="${htmlDir}" data-tenant-branded="true" style="${variables.join(";")}">`);
  out = out.replace(/<meta name="theme-color" content="[^"]*"\s*\/?>/i,
    `<meta name="theme-color" content="${primary}" />`);
  out = out.replace(/<meta name="apple-mobile-web-app-title" content="[^"]*"\s*\/?>/i,
    `<meta name="apple-mobile-web-app-title" content="${escapeHtml(displayName)}" />`);
  if (favicon) {
    out = out.replace(/<link rel="icon"[^>]*>/i,
      `<link rel="icon" data-tenant-favicon="true" href="${escapeHtml(favicon)}" />`);
    out = out.replace(/<link rel="apple-touch-icon"[^>]*>/i,
      `<link rel="apple-touch-icon" href="${escapeHtml(favicon)}" />`);
  } else if (tenantNamed) {
    // No tenant icon uploaded: drop the platform icon links rather than
    // presenting the ZMedico "Z" as this clinic's favicon.
    out = out.replace(/<link rel="icon"[^>]*>/i, "");
    out = out.replace(/<link rel="apple-touch-icon"[^>]*>/i, "");
  }
  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(displayName)}</title>`);
  // Everything a crawler or chat preview reads must carry the clinic, not
  // the platform marketing copy baked into the static shell: this is the
  // text search engines indexed for book.<clinic> while the title already
  // said the clinic's name.
  if (tenantNamed) {
    const description = tenantDescription(displayName, lang);
    out = replaceMetaContent(out, "name", "description", description);
    out = replaceMetaContent(out, "name", "author", displayName);
    out = replaceMetaContent(out, "property", "og:site_name", displayName);
    out = replaceMetaContent(out, "property", "og:title", displayName);
    out = replaceMetaContent(out, "property", "og:description", description);
    out = replaceMetaContent(out, "name", "twitter:title", displayName);
    out = replaceMetaContent(out, "name", "twitter:description", description);
    if (socialImage) {
      out = replaceMetaContent(out, "property", "og:image", socialImage);
      out = replaceMetaContent(out, "name", "twitter:image", socialImage);
    } else {
      out = removeMeta(out, "property", "og:image");
      out = removeMeta(out, "name", "twitter:image");
    }
  }
  out = replaceMetaContent(out, "property", "og:url", pageUrl);
  const brandingJson = JSON.stringify(branding)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const injection = `<style id="tenant-brand-first-paint">html,body{background:${firstPaintBackground}}</style>`
    + `<script>window.__ZMEDICO_TENANT_BRANDING__=${brandingJson};</script>`;
  out = out.includes("</head>") ? out.replace("</head>", `${injection}</head>`) : injection + out;
  return out;
}

function jsonResponse(body: unknown, status: number, request: Request): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...Object.fromEntries(gatewayHeaders(request)), "Content-Type": "application/json" } });
}

function applyBrowserSecurityHeaders(headers: Headers): Headers {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  return headers;
}

function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/{{\s*([a-z0-9_]+)\s*}}/gi, (_, key: string) => values[key] ?? "");
}
function cleanHeader(value: string, fallback: string, max = 120): string {
  const cleaned = value.replace(/[\r\n]+/g, " ").trim().slice(0, max);
  return cleaned || fallback;
}
function validEmail(value: string | null | undefined): value is string {
  return !!value && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && !/[\r\n]/.test(value);
}
function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function fetchWithTimeout(input: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson<T>(url: string, token: string, init?: RequestInit): Promise<{ response: Response | null; data: T | null }> {
  try {
    const response = await fetchWithTimeout(url, {
      ...init,
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const data = await response.json().catch(() => null) as T | null;
    return { response, data };
  } catch {
    return { response: null, data: null };
  }
}

async function sendPatientPortalEmail(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: gatewayHeaders(request) });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, request);
  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return jsonResponse({ error: "Unauthorized" }, 401, request);
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) return jsonResponse({ error: "Unauthorized" }, 401, request);

  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (contentLength > MAX_PORTAL_EMAIL_BODY_BYTES) return jsonResponse({ error: "Request body is too large" }, 413, request);
  let body: PortalEmailInput;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_PORTAL_EMAIL_BODY_BYTES) {
      return jsonResponse({ error: "Request body is too large" }, 413, request);
    }
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Invalid portal email request" }, 400, request);
    }
    body = parsed as PortalEmailInput;
  } catch { return jsonResponse({ error: "Invalid JSON" }, 400, request); }
  const patientId = typeof body.patient_id === "string" ? body.patient_id : "";
  const temporaryPassword = typeof body.temporary_password === "string" ? body.temporary_password : "";
  const username = typeof body.username === "string" ? body.username : "";
  const language = body.language === "en" ? "en" : "ar";
  if (!/^[0-9a-f-]{36}$/i.test(patientId) || !username || username.length > 120 || temporaryPassword.length < 8 || temporaryPassword.length > 256) {
    return jsonResponse({ error: "Invalid portal email request" }, 400, request);
  }

  const userResult = await fetchJson<{ id?: string }>(SUPABASE_AUTH_USER_URL, token);
  if (!userResult.response) return jsonResponse({ error: "Authentication service is unavailable" }, 502, request);
  if (userResult.response.status >= 500) return jsonResponse({ error: "Authentication service is unavailable" }, 502, request);
  if (!userResult.response.ok || !userResult.data?.id) return jsonResponse({ error: "Unauthorized" }, 401, request);
  const contextResult = await fetchJson<PortalSendContext>(SUPABASE_PATIENT_CONTEXT_URL, token, { method: "POST", body: JSON.stringify({ p_patient_id: patientId }) });
  if (!contextResult.response || contextResult.response.status >= 500) return jsonResponse({ error: "Patient service is unavailable" }, 502, request);
  if (!contextResult.response.ok || !contextResult.data?.allowed || !contextResult.data.email) return jsonResponse({ error: "Forbidden" }, 403, request);
  if (contextResult.data.email_enabled !== true) return jsonResponse({ error: "Email delivery is disabled for this workspace" }, 400, request);

  const templateUrl = `${SUPABASE_EMAIL_TEMPLATE_URL}?template_key=eq.patient_portal_credentials&is_active=eq.true&select=subject_en,subject_ar,body_en,body_ar&limit=1`;
  const templateResult = await fetchJson<PortalEmailTemplate[]>(templateUrl, token);
  if (!templateResult.response || !templateResult.response.ok) return jsonResponse({ error: "Email template service is unavailable" }, 503, request);
  const template = templateResult.data?.[0];
  if (!template) return jsonResponse({ error: "Patient portal email template is not configured" }, 503, request);

  const origin = new URL(request.url).origin;
  const supportContact = [contextResult.data.support_email, contextResult.data.support_phone].filter(Boolean).join(" / ") || (language === "ar" ? "تواصل مع العيادة" : "Contact the clinic");
  const values = {
    patient_name: contextResult.data.patient_name ?? "Patient",
    patient_name_ar: contextResult.data.patient_name_ar ?? contextResult.data.patient_name ?? "المريض",
    patient_portal_username: username,
    patient_portal_password: temporaryPassword,
    patient_portal_url: `${origin}/patient-portal/login`,
    support_contact: supportContact,
  };
  const subject = cleanHeader(renderTemplate((language === "ar" ? template.subject_ar : template.subject_en) ?? "Patient Portal access", values), "Patient Portal access");
  const text = renderTemplate((language === "ar" ? template.body_ar : template.body_en) ?? "", values);
  const html = `<div dir="${language === "ar" ? "rtl" : "ltr"}" style="font-family:Arial,sans-serif;white-space:pre-line">${escapeHtml(text)}</div>`;
  const senderAddress = validEmail(contextResult.data.email_sender_address) ? contextResult.data.email_sender_address : env.EMAIL_FROM;
  const displayName = cleanHeader(contextResult.data.email_sender_name || (language === "ar" ? contextResult.data.clinic_name_ar : contextResult.data.clinic_name) || "ZMedico", "ZMedico");
  const from = `${displayName} <${senderAddress}>`;
  const replyTo = validEmail(contextResult.data.email_reply_to) ? contextResult.data.email_reply_to : undefined;
  const provider = contextResult.data.email_provider === "resend" ? "resend" : "cloudflare";

  try {
    if (provider === "resend") {
      if (!env.RESEND_API_KEY) return jsonResponse({ error: "Resend is not configured on the Worker" }, 503, request);
      const resendResponse = await fetchWithTimeout("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [contextResult.data.email], subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
      });
      const resendBody = await resendResponse.json().catch(() => null) as { id?: string } | null;
      if (!resendResponse.ok || !resendBody?.id) return jsonResponse({ error: "Resend rejected the email" }, resendResponse.status >= 500 ? 502 : 400, request);
      return jsonResponse({ success: true, accepted: true, provider_message_id: resendBody.id }, 200, request);
    }
    await env.EMAIL.send({ to: contextResult.data.email, from, ...(replyTo ? { replyTo } : {}), subject, text, html });
    return jsonResponse({ success: true, accepted: true }, 200, request);
  } catch {
    return jsonResponse({ error: "Email provider rejected the message" }, 502, request);
  }
}

async function proxyDomainRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: gatewayHeaders(request) });
  if (request.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: { ...Object.fromEntries(gatewayHeaders(request)), "Content-Type": "application/json" } });

  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (contentLength > MAX_GATEWAY_BODY_BYTES) return new Response(JSON.stringify({ error: "Request body is too large" }), { status: 413, headers: { ...Object.fromEntries(gatewayHeaders(request)), "Content-Type": "application/json" } });

  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > MAX_GATEWAY_BODY_BYTES) return new Response(JSON.stringify({ error: "Request body is too large" }), { status: 413, headers: { ...Object.fromEntries(gatewayHeaders(request)), "Content-Type": "application/json" } });

  const forwardedHeaders = new Headers({
    Authorization: request.headers.get("Authorization") ?? "",
    apikey: request.headers.get("apikey") ?? "",
    "Content-Type": "application/json",
  });
  for (const name of ["x-client-info", "x-idempotency-key"]) {
    const value = request.headers.get(name);
    if (value) forwardedHeaders.set(name, value);
  }

  let upstream: Response;
  try {
    upstream = await fetchWithTimeout(DOMAIN_FUNCTION_URL, { method: "POST", headers: forwardedHeaders, body });
  } catch {
    return jsonResponse({ error: "Domain service is unavailable" }, 502, request);
  }
  const responseHeaders = gatewayHeaders(request);
  responseHeaders.set("Content-Type", upstream.headers.get("Content-Type") ?? "application/json");
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === DOMAIN_GATEWAY_PATH) return proxyDomainRequest(request);
    if (url.pathname === PATIENT_PORTAL_EMAIL_PATH) return sendPatientPortalEmail(request, env);

    const pathname = url.pathname;
    const hostname = url.hostname.toLowerCase();
    if (request.method === "GET" && pathname === PROVIDER_SUBDOMAIN_HEALTH_PATH && isProviderSubdomainHost(hostname)) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const isHtmlRequest = request.method === "GET" && (pathname === "/" || pathname === "/index.html" || !pathname.includes("."));
    // Entry label of a tenant-owned hostname (app/portal/book/partners.…):
    // each label is a different front door of the same tenant system.
    const hostLabel = hostname.split(".")[0];
    const noIndexHost = hostLabel === "app" || hostLabel === "portal" || hostLabel === "partners";
    const isPlatformHostname = PLATFORM_HOSTNAMES.has(hostname);
    // A platform hostname (the marketing site itself, on the apex or www) is
    // never a tenant's booking/app portal, even though "www" happens to also
    // satisfy the generic subdomain-slug pattern below. Without this guard a
    // www marketing host is misclassified as an unregistered tenant subdomain
    // and gets a 404 instead of the site.
    const providerSubdomain = !isPlatformHostname && isProviderSubdomainHost(hostname);
    const customTenantHostname = !isPlatformHostname && !hostname.endsWith(".workers.dev");
    // Installability identity on a tenant hostname: the static manifest and
    // favicon carry the platform name/icon, so serve the clinic's own (or
    // nothing) instead. Platform hostnames keep the static assets.
    if (request.method === "GET" && customTenantHostname
      && (pathname === "/manifest.webmanifest" || pathname === "/favicon.ico")) {
      if (!(await hasActiveTenantDomain(hostname))) {
        return new Response("Tenant domain is not active", { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
      }
      const branding = await fetchTenantBranding(hostname);
      const icon = branding ? tenantIconUrl(branding) : null;
      if (pathname === "/favicon.ico") {
        // Crawlers fall back to /favicon.ico when the shell icon is absent;
        // never answer a clinic hostname with the platform "Z".
        return icon
          ? new Response(null, { status: 302, headers: { Location: icon, "Cache-Control": "no-store" } })
          : new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
      }
      const displayName = branding ? tenantDisplayName(branding, null) : "ZMedico";
      const tenantNamed = branding?.display_name_source !== "zmedico";
      const manifest = {
        name: displayName,
        short_name: displayName.slice(0, 30),
        description: tenantNamed ? tenantDescription(displayName, null) : undefined,
        id: "/",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: branding && branding.colors_source !== "zmedico"
          ? brandColor(branding.primary_color, ZMEDICO_BRAND_DEFAULTS.primary)
          : ZMEDICO_BRAND_DEFAULTS.primary,
        icons: icon ? [{ src: icon, sizes: "any", purpose: "any" }] : [],
      };
      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      });
    }
    let tenantBranding: TenantBrandingRow | null = null;
    if (isHtmlRequest && (providerSubdomain || customTenantHostname)) {
      const active = await hasActiveTenantDomain(hostname);
      if (!active) return new Response(providerSubdomain ? "Tenant subdomain is not active" : "Tenant domain is not active", { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
      // A tenant-owned hostname is an application portal, not the public
      // marketing site. Redirect the browser so React Router also sees /auth.
      if (pathname === "/" || pathname === "/index.html") {
        const loginUrl = new URL(request.url);
        // The partners front door (referring doctors) opens straight on its
        // own sign-in, never the staff or patient one.
        loginUrl.pathname = hostLabel === "partners" ? "/referrer-portal/login" : "/auth";
        // Keep the query: ?lang= carries the website language into the
        // portal/booking, and UTM parameters carry campaign attribution.
        const redirectHeaders = new Headers({ Location: loginUrl.toString() });
        if (noIndexHost) redirectHeaders.set("X-Robots-Tag", "noindex, nofollow");
        return new Response(null, { status: 302, headers: redirectHeaders });
      }
      tenantBranding = await fetchTenantBranding(hostname);
    }
    if (isHtmlRequest) {
      url.searchParams.set("__zmedico_build", "whitelabel-20260825");
    }
    // Rebuild the synthetic HTML request without copying `request.signal`.
    // Node/Vitest can provide a cross-realm AbortSignal that undici rejects,
    // while Cloudflare's runtime does not need the original signal for this
    // asset fetch.
    const assetRequest = isHtmlRequest
      ? new Request(url, { method: request.method, headers: request.headers, redirect: request.redirect })
      : request;
    const response = await env.ASSETS.fetch(assetRequest);
    const contentType = response.headers.get("content-type") ?? "";
    const isJavaScriptRequest = /\.(?:m?js)$/.test(pathname);

    // `not_found_handling = "single-page-application"` makes the asset binding
    // answer every unmatched path with index.html, so a mistyped or already
    // purged image, font or manifest arrives as HTTP 200 containing markup.
    // All 117 router paths are dot-free, so a dotted path can only name an
    // asset; fail it instead of letting an <img>, a font loader or a crawler
    // read the shell. `.html` is exempt because /index.html is a real file.
    const isAssetPath = pathname.includes(".") && !/\.html?$/i.test(pathname);

    if (isAssetPath && (response.status === 404 || contentType.includes("text/html"))) {
      return new Response(isJavaScriptRequest ? "JavaScript asset not found" : "Asset not found", {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=UTF-8",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // Vite assets are content-hashed, so they can be cached immutably. This
    // prevents repeat visits on mobile networks from revalidating and
    // downloading the shared JavaScript/CSS bundle on every navigation.
    if (request.method === "GET" && response.ok && pathname.startsWith("/assets/")) {
      const headers = new Headers(response.headers);
      if (isJavaScriptRequest && !contentType) {
        headers.set("content-type", "text/javascript; charset=UTF-8");
      }
      headers.set("cache-control", "public, max-age=31536000, immutable");
      applyBrowserSecurityHeaders(headers);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }

    if (isHtmlRequest || (isJavaScriptRequest && !contentType)) {
      const headers = new Headers(response.headers);
      applyBrowserSecurityHeaders(headers);
      if (isHtmlRequest) {
        headers.set("cache-control", "no-store, max-age=0");
        if (noIndexHost) headers.set("X-Robots-Tag", "noindex, nofollow");
        if (tenantBranding && response.ok && contentType.includes("text/html")) {
          const langParam = url.searchParams.get("lang");
          const shell = injectTenantBranding(
            await response.text(),
            tenantBranding,
            langParam === "ar" || langParam === "en" ? langParam : null,
            `${url.origin}${url.pathname}`,
          );
          headers.delete("content-length");
          headers.delete("etag");
          return new Response(shell, { status: response.status, statusText: response.statusText, headers });
        }
      } else {
        headers.set("content-type", "text/javascript; charset=UTF-8");
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }

    return response;
  },
};
