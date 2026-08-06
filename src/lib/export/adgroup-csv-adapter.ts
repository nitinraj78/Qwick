/**
 * Ad-group CSV export adapter (schema version 1).
 *
 * Bound to the exact template supplied by the user:
 *
 *     ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints
 *
 * The header is frozen. Master Instructions §10.1 forbids adding, renaming,
 * reordering or recapitalising these columns in this adapter, so the header is
 * asserted by a test rather than merely written down.
 *
 * This adapter is NOT production-ready and says so in its own output. The
 * serialisation of multiple context hints into one cell is unverified — see
 * audit blocker B1 — and `adapterReadiness()` reports that until a live
 * Ads Manager import round-trip settles it.
 */

import {
  CONTEXT_HINT_CSV_SERIALIZATION,
  BLANK_ID_MEANS_CREATE,
  MAX_BID_MIN_MICROS,
  NAME_LENGTH,
  checkLength,
  decimalStringToMicros,
  hasNonSpaceCharacter,
  microsToDecimalString,
} from "@/lib/platform/openai-ads-facts";
import { CRLF, parseCsvWithHeader, serializeCsv } from "./csv";

/** The supplied template header, exactly and in order. Do not edit. */
export const AD_GROUP_CSV_HEADER = [
  "ad_group_id",
  "campaign_id",
  "campaign_name",
  "adgroup_name",
  "max_bid",
  "context_hints",
] as const;

export type AdGroupCsvColumn = (typeof AD_GROUP_CSV_HEADER)[number];

export const AD_GROUP_CSV_SCHEMA_VERSION = "adgroup-csv-v1";

/**
 * How an array of hints becomes one CSV cell. Unverified — kept configurable
 * so the choice is an explicit, reviewable decision rather than a buried
 * constant.
 */
export type HintSerialization = "newline" | "comma" | "semicolon" | "json";

/**
 * Create mode leaves platform IDs blank; update mode requires the real ones.
 * Whether the importer actually accepts blank IDs as "create" is unverified
 * (blocker B2), which is why create mode emits a warning.
 */
export type CsvMode = "create" | "update";

/** The canonical internal shape. Independent of any CSV template. */
export type AdGroupExportInput = {
  /** Internal Qwick ID — never written to the CSV. */
  qwickAdGroupId: string;
  /** Platform ad group ID, when one exists. */
  externalAdGroupId: string | null;
  /** Platform campaign ID, when one exists. */
  externalCampaignId: string | null;
  campaignName: string;
  adGroupName: string;
  /** Integer micros. Converted at the boundary, never stored as a float. */
  maxBidMicros: number;
  currency: string;
  /** Stored internally as an array, always. */
  contextHints: string[];
};

export type ExportOptions = {
  mode: CsvMode;
  hintSerialization?: HintSerialization;
  /** Decimal places for max_bid. Two matches the Ads Manager bid field. */
  bidFractionDigits?: number;
};

export type ValidationIssue = {
  severity: "error" | "warning";
  code: string;
  qwickAdGroupId: string | null;
  field: AdGroupCsvColumn | null;
  message: string;
};

export type ExportResult = {
  csv: string;
  header: readonly string[];
  rowCount: number;
  issues: ValidationIssue[];
  /** Only true when zero errors were found AND the round-trip check passed. */
  downloadable: boolean;
  schemaVersion: string;
  hintSerialization: HintSerialization;
  mode: CsvMode;
};

/* ------------------------------------------------------------------ *
 * Hint serialisation
 * ------------------------------------------------------------------ */

const HINT_SEPARATORS: Record<Exclude<HintSerialization, "json">, string> = {
  newline: "\n",
  comma: ", ",
  semicolon: "; ",
};

export function serializeHints(hints: readonly string[], strategy: HintSerialization): string {
  if (strategy === "json") return JSON.stringify(hints);
  return hints.join(HINT_SEPARATORS[strategy]);
}

/**
 * Inverse of {@link serializeHints}, used by the round-trip check.
 *
 * Comma and semicolon strategies are lossy by construction: a hint that itself
 * contains the separator cannot be recovered. That is not a bug in the parser,
 * it is the reason those strategies produce a validation error upstream.
 */
export function deserializeHints(cell: string, strategy: HintSerialization): string[] {
  if (cell === "") return [];
  if (strategy === "json") {
    const parsed: unknown = JSON.parse(cell);
    if (!Array.isArray(parsed) || parsed.some((h) => typeof h !== "string")) {
      throw new TypeError("context_hints JSON cell is not an array of strings");
    }
    return parsed as string[];
  }
  const separator = strategy === "newline" ? /\r?\n/ : strategy === "comma" ? /,\s*/ : /;\s*/;
  return cell
    .split(separator)
    .map((h) => h.trim())
    .filter((h) => h.length > 0);
}

/**
 * A hint that contains the active separator cannot survive the round trip.
 * Newline strategy is the safest default precisely because hints are prose
 * fragments that routinely contain commas — as the Ads Manager screenshot of a
 * comma-separated hint list demonstrates, where "keratosis pilaris (KP)" and
 * "strawberry legs" are separate hints but "Korean and Japanese beauty
 * routines" is one.
 */
export function hintCollidesWithSeparator(hint: string, strategy: HintSerialization): boolean {
  switch (strategy) {
    case "json":
      return false;
    case "newline":
      return /[\r\n]/.test(hint);
    case "comma":
      return hint.includes(",");
    case "semicolon":
      return hint.includes(";");
  }
}

/* ------------------------------------------------------------------ *
 * Readiness
 * ------------------------------------------------------------------ */

export type AdapterReadiness = {
  productionReady: boolean;
  reasons: string[];
};

/**
 * Honest self-report. Master Instructions §10.1: do not label the
 * serialisation production-ready until it has been verified against a real
 * Ads Manager import.
 */
export function adapterReadiness(mode: CsvMode): AdapterReadiness {
  const reasons: string[] = [];
  if (!CONTEXT_HINT_CSV_SERIALIZATION.verified) {
    reasons.push(
      "Multiple context hints are serialised into one cell using an unverified format. " +
        "Confirm with one real Ads Manager import before treating this file as upload-ready.",
    );
  }
  if (mode === "create" && BLANK_ID_MEANS_CREATE.value === null) {
    reasons.push(
      "Create mode leaves ad_group_id and campaign_id blank. Whether the importer reads a " +
        "blank ID as 'create a new object' has not been verified against the current importer.",
    );
  }
  return { productionReady: reasons.length === 0, reasons };
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

function validateRow(
  input: AdGroupExportInput,
  options: Required<Pick<ExportOptions, "mode" | "hintSerialization">>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const at = (
    severity: ValidationIssue["severity"],
    code: string,
    field: AdGroupCsvColumn | null,
    message: string,
  ) => issues.push({ severity, code, qwickAdGroupId: input.qwickAdGroupId, field, message });

  for (const [field, value] of [
    ["campaign_name", input.campaignName],
    ["adgroup_name", input.adGroupName],
  ] as const) {
    const violation = checkLength(field, value, NAME_LENGTH.value);
    if (violation) {
      at(
        "error",
        "name_length",
        field,
        `${field} is ${violation.actual} characters; the platform requires ${violation.min}–${violation.max}.`,
      );
    }
    if (!hasNonSpaceCharacter(value)) {
      at("error", "name_blank", field, `${field} must contain a non-space character.`);
    }
  }

  if (!Number.isInteger(input.maxBidMicros)) {
    at(
      "error",
      "bid_not_integer",
      "max_bid",
      `max_bid_micros must be an integer number of micros, received ${input.maxBidMicros}.`,
    );
  } else if (input.maxBidMicros < MAX_BID_MIN_MICROS.value) {
    at(
      "error",
      "bid_below_minimum",
      "max_bid",
      `max_bid_micros must be at least ${MAX_BID_MIN_MICROS.value}; received ${input.maxBidMicros}.`,
    );
  }

  if (!input.currency) {
    at("error", "currency_missing", "max_bid", "A bid without a currency cannot be exported.");
  }

  if (options.mode === "update") {
    if (!input.externalAdGroupId) {
      at(
        "error",
        "missing_external_ad_group_id",
        "ad_group_id",
        "Update mode requires the real platform ad group ID; exporting a blank ID would create a duplicate rather than update the existing ad group.",
      );
    }
    if (!input.externalCampaignId) {
      at(
        "error",
        "missing_external_campaign_id",
        "campaign_id",
        "Update mode requires the real platform campaign ID.",
      );
    }
  }

  if (input.contextHints.length === 0) {
    at(
      "warning",
      "no_context_hints",
      "context_hints",
      "This ad group has no context hints. Hints are optional on the platform, but an ad group without them gives delivery nothing to match on.",
    );
  }

  for (const hint of input.contextHints) {
    if (!hasNonSpaceCharacter(hint)) {
      at("error", "hint_blank", "context_hints", "A context hint is empty or whitespace-only.");
      continue;
    }
    if (hintCollidesWithSeparator(hint, options.hintSerialization)) {
      at(
        "error",
        "hint_separator_collision",
        "context_hints",
        `The hint ${JSON.stringify(hint)} contains the "${options.hintSerialization}" separator, so it cannot be recovered from the exported cell. Choose a different serialisation or reword the hint.`,
      );
    }
  }

  return issues;
}

function detectDuplicates(inputs: readonly AdGroupExportInput[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seenExternal = new Map<string, string>();
  const seenNamePair = new Map<string, string>();

  for (const input of inputs) {
    if (input.externalAdGroupId) {
      const previous = seenExternal.get(input.externalAdGroupId);
      if (previous) {
        issues.push({
          severity: "error",
          code: "duplicate_external_ad_group_id",
          qwickAdGroupId: input.qwickAdGroupId,
          field: "ad_group_id",
          message: `Ad group ID ${input.externalAdGroupId} appears more than once (also on ${previous}). Two rows targeting the same platform object would apply in an undefined order.`,
        });
      } else {
        seenExternal.set(input.externalAdGroupId, input.qwickAdGroupId);
      }
    }

    const namePair = `${input.campaignName} ${input.adGroupName}`;
    const previousName = seenNamePair.get(namePair);
    if (previousName) {
      issues.push({
        severity: "warning",
        code: "duplicate_name_pair",
        qwickAdGroupId: input.qwickAdGroupId,
        field: "adgroup_name",
        message: `Another ad group in this export already uses the name ${JSON.stringify(input.adGroupName)} under campaign ${JSON.stringify(input.campaignName)}. Names are labels, not identifiers, but duplicates make reconciliation ambiguous.`,
      });
    } else {
      seenNamePair.set(namePair, input.qwickAdGroupId);
    }
  }

  return issues;
}

/* ------------------------------------------------------------------ *
 * Export
 * ------------------------------------------------------------------ */

function toRow(
  input: AdGroupExportInput,
  options: Required<ExportOptions>,
): Record<AdGroupCsvColumn, string> {
  const blankIds = options.mode === "create";
  return {
    ad_group_id: blankIds ? "" : (input.externalAdGroupId ?? ""),
    campaign_id: blankIds ? "" : (input.externalCampaignId ?? ""),
    campaign_name: input.campaignName,
    adgroup_name: input.adGroupName,
    max_bid: Number.isInteger(input.maxBidMicros)
      ? microsToDecimalString(input.maxBidMicros, options.bidFractionDigits)
      : "",
    context_hints: serializeHints(input.contextHints, options.hintSerialization),
  };
}

/**
 * Reparse the generated CSV and compare every field back to the source
 * objects. Master Instructions §10.1 requires this before a download is
 * allowed: a file that does not survive its own parser must never reach a
 * system that spends money.
 */
export function verifyRoundTrip(
  csv: string,
  inputs: readonly AdGroupExportInput[],
  options: Required<ExportOptions>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { header, records } = parseCsvWithHeader(csv);

  if (header.join(",") !== AD_GROUP_CSV_HEADER.join(",")) {
    issues.push({
      severity: "error",
      code: "header_mismatch",
      qwickAdGroupId: null,
      field: null,
      message: `Reparsed header ${JSON.stringify(header)} does not match the required template header.`,
    });
    return issues;
  }

  if (records.length !== inputs.length) {
    issues.push({
      severity: "error",
      code: "row_count_mismatch",
      qwickAdGroupId: null,
      field: null,
      message: `Reparsed ${records.length} rows from a ${inputs.length}-ad-group export.`,
    });
    return issues;
  }

  inputs.forEach((input, index) => {
    const record = records[index] as Record<string, string>;
    const expected = toRow(input, options);

    for (const column of AD_GROUP_CSV_HEADER) {
      if (column === "context_hints" || column === "max_bid") continue;
      if (record[column] !== expected[column]) {
        issues.push({
          severity: "error",
          code: "field_corrupted",
          qwickAdGroupId: input.qwickAdGroupId,
          field: column,
          message: `Round trip changed ${column}: wrote ${JSON.stringify(expected[column])}, read back ${JSON.stringify(record[column])}.`,
        });
      }
    }

    // Money is compared in micros, not as text, so a formatting choice can
    // never be mistaken for a value change and vice versa.
    if (Number.isInteger(input.maxBidMicros)) {
      let readBackMicros: number | null = null;
      try {
        readBackMicros = decimalStringToMicros(record["max_bid"] ?? "");
      } catch {
        readBackMicros = null;
      }
      const expectedMicros = decimalStringToMicros(expected.max_bid);
      if (readBackMicros !== expectedMicros) {
        issues.push({
          severity: "error",
          code: "bid_corrupted",
          qwickAdGroupId: input.qwickAdGroupId,
          field: "max_bid",
          message: `Round trip changed max_bid: wrote ${expected.max_bid}, read back ${JSON.stringify(record["max_bid"])}.`,
        });
      }
      if (expectedMicros !== input.maxBidMicros) {
        issues.push({
          severity: "warning",
          code: "bid_precision_loss",
          qwickAdGroupId: input.qwickAdGroupId,
          field: "max_bid",
          message: `Bid ${input.maxBidMicros} micros is rounded to ${expected.max_bid} at ${options.bidFractionDigits} decimal places for export.`,
        });
      }
    }

    // Hints are compared as arrays, because the cell text is a transport
    // detail and the array is the thing the campaign actually means.
    let readBackHints: string[] | null = null;
    try {
      readBackHints = deserializeHints(record["context_hints"] ?? "", options.hintSerialization);
    } catch (error) {
      issues.push({
        severity: "error",
        code: "hints_unparseable",
        qwickAdGroupId: input.qwickAdGroupId,
        field: "context_hints",
        message: `Exported context_hints cell could not be reparsed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    if (readBackHints && !arraysEqual(readBackHints, input.contextHints)) {
      issues.push({
        severity: "error",
        code: "hints_corrupted",
        qwickAdGroupId: input.qwickAdGroupId,
        field: "context_hints",
        message: `Round trip changed the context hints: wrote ${JSON.stringify(input.contextHints)}, read back ${JSON.stringify(readBackHints)}.`,
      });
    }
  });

  return issues;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Build the ad-group CSV, validate it, and refuse to mark it downloadable if
 * anything is wrong.
 */
export function exportAdGroupCsv(
  inputs: readonly AdGroupExportInput[],
  options: ExportOptions,
): ExportResult {
  const resolved: Required<ExportOptions> = {
    mode: options.mode,
    hintSerialization: options.hintSerialization ?? CONTEXT_HINT_CSV_SERIALIZATION.value,
    bidFractionDigits: options.bidFractionDigits ?? 2,
  };

  const issues: ValidationIssue[] = [
    ...inputs.flatMap((input) => validateRow(input, resolved)),
    ...detectDuplicates(inputs),
  ];

  const rows = [
    [...AD_GROUP_CSV_HEADER],
    ...inputs.map((input) => {
      const row = toRow(input, resolved);
      return AD_GROUP_CSV_HEADER.map((column) => row[column]);
    }),
  ];
  const csv = serializeCsv(rows);

  // Only round-trip a file that is otherwise valid; verifying a file we
  // already know is broken just produces noise on top of the real errors.
  const hasErrors = issues.some((i) => i.severity === "error");
  const roundTripIssues = hasErrors ? [] : verifyRoundTrip(csv, inputs, resolved);
  const allIssues = [...issues, ...roundTripIssues];

  return {
    csv,
    header: AD_GROUP_CSV_HEADER,
    rowCount: inputs.length,
    issues: allIssues,
    downloadable: !allIssues.some((i) => i.severity === "error"),
    schemaVersion: AD_GROUP_CSV_SCHEMA_VERSION,
    hintSerialization: resolved.hintSerialization,
    mode: resolved.mode,
  };
}

/** Header-only file, byte-identical to the supplied template. */
export function adGroupCsvTemplate(): string {
  return AD_GROUP_CSV_HEADER.join(",") + CRLF;
}
