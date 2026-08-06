/**
 * Campaign and ad group naming.
 *
 * Modelled on the SEM convention the client already runs: a name is a
 * queryable record, not a label. Purpose comes FIRST so that sorting the
 * Campaigns tab groups by intent, and every segment is delimited the same way
 * so names can be parsed back apart during reconciliation.
 *
 *   Campaign : {Brand} | {Purpose} | {Objective} | {Geo} | v{n}
 *   Ad group : {Purpose} | {Shopper job} | {Decision stage}
 *   Ad       : {Purpose} | {Promise} | {Variant}
 *
 * Purpose is the decision-stage intent (Awareness, Research, Compare,
 * Evaluate, Decision) — the thing the previous naming left out entirely, which
 * made an ad group called "Self-tanning enthusiasts" impossible to place in a
 * funnel or report on.
 *
 * Ad names are organisational only and never shown to a shopper, so encoding
 * structure there costs nothing and buys reporting.
 */

import { NAME_LENGTH, checkLength, hasNonSpaceCharacter } from "@/lib/platform/openai-ads-facts";
import type { BiddingType } from "@/lib/platform/openai-ads-facts";

export const SEPARATOR = " | ";

/** Decision-stage purpose. Ordered from top of funnel down. */
export const PURPOSES = ["Awareness", "Research", "Compare", "Evaluate", "Decision"] as const;
export type Purpose = (typeof PURPOSES)[number];

/**
 * Which purpose a campaign objective serves. Reach buys presence, so it is
 * awareness work; clicks buy consideration; conversions buy the decision.
 */
export function purposeForObjective(objective: BiddingType): Purpose {
  if (objective === "impressions") return "Awareness";
  if (objective === "clicks") return "Research";
  return "Decision";
}

/** Journey stage labels vary by report; map them onto the canonical set. */
export function purposeFromStage(stage: string): Purpose | null {
  const s = stage.trim().toLowerCase();
  const found = PURPOSES.find((p) => p.toLowerCase() === s);
  if (found) return found;
  if (s.startsWith("aware")) return "Awareness";
  if (s.startsWith("research") || s.startsWith("consider")) return "Research";
  if (s.startsWith("compar")) return "Compare";
  if (s.startsWith("evaluat")) return "Evaluate";
  if (s.startsWith("decis") || s.startsWith("purchase") || s.startsWith("buy")) return "Decision";
  return null;
}

/** Separators inside a segment would make the name unparseable. */
export function sanitizeSegment(value: string): string {
  return value.replace(/[|]/g, "/").replace(/\s+/g, " ").trim();
}

function join(segments: (string | null | undefined)[], maxLength: number): string {
  const parts = segments.map((s) => (s ? sanitizeSegment(s) : "")).filter((s) => s.length > 0);

  let name = parts.join(SEPARATOR);
  if (name.length <= maxLength) return name;

  // Truncate the LAST segment only — the leading segments carry purpose and
  // structure, which are the parts a human scans and a report groups by.
  const fixed = parts.slice(0, -1).join(SEPARATOR);
  const room = maxLength - fixed.length - SEPARATOR.length;
  const last = parts[parts.length - 1] ?? "";
  if (room <= 1) return fixed.slice(0, maxLength);
  name = fixed + SEPARATOR + last.slice(0, room).trimEnd();
  return name;
}

export type CampaignNameParts = {
  brand: string;
  purpose: Purpose;
  objective: BiddingType;
  geo?: string;
  version?: number;
};

export function campaignName(parts: CampaignNameParts): string {
  const objective =
    parts.objective === "impressions"
      ? "Reach"
      : parts.objective === "clicks"
        ? "Clicks"
        : "Conversions";
  return join(
    [parts.brand, parts.purpose, objective, parts.geo, parts.version ? `v${parts.version}` : null],
    NAME_LENGTH.value.max,
  );
}

export type AdGroupNameParts = {
  purpose: Purpose;
  /** The one shopper job this ad group serves. */
  shopperJob: string;
  stage?: string;
};

export function adGroupName(parts: AdGroupNameParts): string {
  return join([parts.purpose, parts.shopperJob, parts.stage], NAME_LENGTH.value.max);
}

export type AdNameParts = {
  purpose: Purpose;
  promise: string;
  variant?: string;
};

export function adName(parts: AdNameParts): string {
  return join([parts.purpose, parts.promise, parts.variant ?? "A"], NAME_LENGTH.value.max);
}

/** Parse a generated name back into its segments, for reconciliation. */
export function parseName(name: string): string[] {
  return name
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
}

export type NamingIssue = { code: string; message: string };

/**
 * Names are checked, not assumed. A name that fails the platform's own rules
 * blocks an import, and one without a purpose segment cannot be grouped.
 */
export function validateName(name: string, kind: "campaign" | "ad group" | "ad"): NamingIssue[] {
  const issues: NamingIssue[] = [];

  if (!hasNonSpaceCharacter(name)) {
    issues.push({ code: "blank", message: `The ${kind} name is empty.` });
    return issues;
  }

  const violation = checkLength("name", name, NAME_LENGTH.value);
  if (violation) {
    issues.push({
      code: "length",
      message: `The ${kind} name is ${violation.actual} characters; the platform requires ${violation.min}–${violation.max}.`,
    });
  }

  const segments = parseName(name);
  if (segments.length < 2) {
    issues.push({
      code: "no_structure",
      message: `The ${kind} name has no segments. Use "${SEPARATOR.trim()}" so purpose and context can be read and reported on separately.`,
    });
  }

  const first = segments[0] ?? "";
  const hasPurpose =
    kind === "campaign"
      ? segments.some((s) => (PURPOSES as readonly string[]).includes(s))
      : (PURPOSES as readonly string[]).includes(first);

  if (!hasPurpose) {
    issues.push({
      code: "no_purpose",
      message: `The ${kind} name does not state its purpose. Lead with one of: ${PURPOSES.join(", ")} — otherwise the ${kind} cannot be placed in a funnel or reported on by stage.`,
    });
  }

  return issues;
}

/* ------------------------------------------------------------------ *
 * Inferring a stage from what a hint actually says
 * ------------------------------------------------------------------ */

/**
 * Signals that place a shopper moment in the funnel.
 *
 * This replaces assigning stages by position. Cycling through the journey
 * stages produced a "Research" campaign containing one ad group of every
 * stage, and labelled "Sustainable Beauty Shoppers" as Decision purely because
 * it happened to be fifth. A stage has to come from what the hint says.
 *
 * Ordered most-specific first: a hint that mentions both a comparison and a
 * purchase is a comparison.
 */
const STAGE_SIGNALS: { purpose: Purpose; patterns: RegExp[] }[] = [
  {
    purpose: "Decision",
    patterns: [
      /\bbuy\b|\bpurchase\b|\border\b|\bcheckout\b|\bdiscount\b|\bcoupon\b|\bdeal\b/i,
      /\bwhere can i (get|buy|find)\b|\bin stock\b|\bshipping\b|\bdelivery\b/i,
      /\bprice\b|\bhow much\b|\bcost\b/i,
    ],
  },
  {
    purpose: "Compare",
    patterns: [
      /\bvs\b|\bversus\b|\bcompare[ds]?\b|\bcomparison\b|\bdifference between\b/i,
      /\bbetter than\b|\balternative(s)? to\b|\binstead of\b|\bor\b.*\?\s*$/i,
      /\bwhich (one|is|brand|product)\b|\bbest\b/i,
    ],
  },
  {
    purpose: "Evaluate",
    patterns: [
      /\breview(s)?\b|\bdoes it (work|help)\b|\bis it (safe|worth|good)\b/i,
      /\bhow long\b|\bhow often\b|\bside effect|\bsensitive skin\b|\bhygien/i,
      /\bdurab|\blast(s)?\b|\bcertif|\bingredient/i,
    ],
  },
  {
    purpose: "Research",
    patterns: [
      /\bhow (do|to|can) i\b|\bhow does\b|\bwhat (is|are|tool|type)\b|\bwhy\b/i,
      /\blooking for\b|\btreat|\bremove\b|\bsmooth\b|\bprep\b|\broutine/i,
    ],
  },
  {
    purpose: "Awareness",
    patterns: [/\bdiscover\b|\bnew to\b|\bnever (heard|tried)\b|\bwhat even is\b/i],
  },
];

/**
 * Best-effort stage for a hint, from its own wording.
 *
 * Returns null rather than guessing when nothing matches — the caller then
 * falls back to the campaign's own purpose and can say so, instead of a
 * confident-looking label nobody can defend.
 */
export function inferPurposeFromHint(hint: string): Purpose | null {
  for (const { purpose, patterns } of STAGE_SIGNALS) {
    if (patterns.some((p) => p.test(hint))) return purpose;
  }
  return null;
}
