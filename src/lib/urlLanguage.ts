import type { Lang } from "@/lib/i18n";

// A language carried in the link (?lang=ar|en) — e.g. arriving from the
// clinic website's Arabic or English pages into booking / patient portal —
// outranks both the stored preference and the signed-in profile preference,
// so the destination opens in the language the visitor was just reading.
export function languageFromUrl(): Lang | null {
  try {
    const value = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("lang") : null;
    return value === "ar" || value === "en" ? value : null;
  } catch { return null; }
}
