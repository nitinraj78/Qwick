/**
 * Ads Manager results import.
 *
 * Turns an exported CSV into facts Qwick can reason about, and refuses to
 * pretend it knows more than the file contains.
 *
 * Three export kinds exist in Ads Manager and they are not interchangeable:
 * cumulative values are a point-in-time SNAPSHOT of totals, daily values are
 * per-day FACTS, and export-for-edit is CONFIGURATION with no performance in
 * it at all. Appending a cumulative export to daily facts double-counts every
 * row, which is why they are detected apart and stored apart.
 */

import { parseCsvWithHeader } from "@/lib/export/csv";
import { decimalStringToMicros } from "@/lib/platform/openai-ads-facts";

export type ExportKind = "cumulative_values" | "daily_values" | "for_edit" | "unknown";

/** The most granular entity the file actually describes. */
export type Granularity = "campaign" | "ad_group" | "ad" | "unknown";

export type ImportedRow = {
  externalCampaignId: string | null;
  externalAdGroupId: string | null;
  externalAdId: string | null;
  /** Names are labels, never join keys. */
  observedName: string | null;
  date: string | null;
  impressions: number | null;
  clicks: number | null;
  spendMicros: number | null;
  conversions: number | null;
  revenueMicros: number | null;
  platformStatus: string | null;
};

export type ImportResult = {
  kind: ExportKind;
  granularity: Granularity;
  rows: ImportedRow[];
  /** Set when the file cannot be trusted as performance data. */
  problems: string[];
  notes: string[];
};

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "_");

/** Header aliases seen across exports. Order matters: first match wins. */
const FIELDS: { key: keyof ImportedRow; aliases: string[] }[] = [
  { key: "externalCampaignId", aliases: ["campaign_id"] },
  { key: "externalAdGroupId", aliases: ["ad_group_id", "adgroup_id"] },
  { key: "externalAdId", aliases: ["ad_id"] },
  {
    key: "observedName",
    aliases: ["ad_name", "adgroup_name", "ad_group_name", "campaign_name", "name"],
  },
  { key: "date", aliases: ["date", "day", "reporting_date"] },
  { key: "impressions", aliases: ["impressions", "impr"] },
  { key: "clicks", aliases: ["clicks"] },
  { key: "spendMicros", aliases: ["spend", "cost", "amount_spent"] },
  { key: "conversions", aliases: ["conversions", "conv"] },
  { key: "revenueMicros", aliases: ["revenue", "conversion_value", "value"] },
  {
    key: "platformStatus",
    // A real campaign export from the owner's account names this column
    // `campaign_status`, not `status`. Missing it silently produced a
    // "no delivery status in this export" note on a file that had one.
    aliases: [
      "status",
      "campaign_status",
      "ad_group_status",
      "adgroup_status",
      "ad_status",
      "delivery_status",
      "delivery",
    ],
  },
];

function num(v: string | undefined): number | null {
  if (v === undefined) return null;
  const t = v.trim().replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function money(v: string | undefined): number | null {
  if (v === undefined) return null;
  // Strip a currency symbol and thousands separators; keep the sign.
  const t = v.trim().replace(/[^\d.-]/g, "");
  if (t === "") return null;
  try {
    return decimalStringToMicros(t);
  } catch {
    return null;
  }
}

/**
 * Which export this is, from its headers alone.
 *
 * A date column means per-day facts. Performance columns without a date mean
 * a cumulative snapshot. Neither means configuration.
 */
export function detectKind(headers: readonly string[]): ExportKind {
  const h = new Set(headers.map(norm));
  const hasPerf = ["impressions", "clicks", "spend", "cost"].some((k) => h.has(k));
  const hasDate = ["date", "day", "reporting_date"].some((k) => h.has(k));
  if (hasPerf && hasDate) return "daily_values";
  if (hasPerf) return "cumulative_values";
  if (h.has("ad_group_id") || h.has("campaign_id") || h.has("context_hints")) return "for_edit";
  return "unknown";
}

/**
 * The most granular entity present. Performance must never be attributed
 * below this — if the file is ad-group level, an individual context hint
 * cannot be named as the winner.
 */
export function detectGranularity(headers: readonly string[]): Granularity {
  const h = new Set(headers.map(norm));
  if (h.has("ad_id")) return "ad";
  if (h.has("ad_group_id") || h.has("adgroup_id")) return "ad_group";
  if (h.has("campaign_id")) return "campaign";
  return "unknown";
}

export function importCsv(csv: string): ImportResult {
  const { header, records } = parseCsvWithHeader(csv);
  const problems: string[] = [];
  const notes: string[] = [];

  if (header.length === 0) {
    return {
      kind: "unknown",
      granularity: "unknown",
      rows: [],
      problems: ["The file is empty."],
      notes,
    };
  }

  const kind = detectKind(header);
  const granularity = detectGranularity(header);

  if (kind === "unknown") {
    problems.push(
      "This does not look like an Ads Manager export. Expected one of: cumulative values, daily values, or export for edit.",
    );
  }
  if (kind === "for_edit") {
    notes.push(
      "This is a configuration export, not performance data. It is used to reconcile what actually applied after an upload, and carries no impressions, clicks or spend.",
    );
  }
  if (kind === "cumulative_values") {
    notes.push(
      "Cumulative export: these are totals at a point in time, not per-day facts. They are stored as a snapshot — appending them to daily data would double-count every row.",
    );
  }
  if (granularity === "unknown" && kind !== "unknown") {
    problems.push(
      "No campaign, ad group or ad ID column found. Performance cannot be joined to anything, and names are not reliable keys because they change over time.",
    );
  }

  const map = new Map<keyof ImportedRow, string>();
  for (const { key, aliases } of FIELDS) {
    const found = header.find((h) => aliases.includes(norm(h)));
    if (found) map.set(key, found);
  }

  const get = (r: Record<string, string>, k: keyof ImportedRow) => {
    const col = map.get(k);
    return col === undefined ? undefined : r[col];
  };

  const rows: ImportedRow[] = records.map((r) => ({
    externalCampaignId: get(r, "externalCampaignId")?.trim() || null,
    externalAdGroupId: get(r, "externalAdGroupId")?.trim() || null,
    externalAdId: get(r, "externalAdId")?.trim() || null,
    observedName: get(r, "observedName")?.trim() || null,
    date: get(r, "date")?.trim() || null,
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spendMicros: money(get(r, "spendMicros")),
    conversions: num(get(r, "conversions")),
    revenueMicros: money(get(r, "revenueMicros")),
    platformStatus: get(r, "platformStatus")?.trim() || null,
  }));

  if (rows.length === 0 && kind !== "unknown") {
    problems.push("The file has headers but no rows.");
  }

  return { kind, granularity, rows, problems, notes };
}

/** Stable content hash, so the same file cannot be imported twice. */
export function contentChecksum(csv: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < csv.length; i++) {
    const c = csv.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return `fnv1a:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
