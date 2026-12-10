export type SuppressionLeadRow = {
  phone: string;
  phone_normalized?: string | null;
  full_name?: string | null;
  source?: string | null;
  campaign_name?: string | null;
  lost_notes?: string | null;
  created_at?: string | null;
};

/** Meta customer lists want the country code; the desk stores an Egyptian number. */
export function toE164(raw: string | null | undefined): string {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = `20${digits.slice(1)}`;
  return `+${digits}`;
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildSuppressionCsv(rows: SuppressionLeadRow[], reasonLabel: string): string {
  const header = ["phone", "phone_e164", "name", "source", "campaign", "reason", "notes", "added_at"];
  const lines = rows.map((row) => [
    row.phone,
    toE164(row.phone_normalized || row.phone),
    row.full_name,
    row.source,
    row.campaign_name,
    reasonLabel,
    row.lost_notes,
    row.created_at,
  ].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\n");
}
