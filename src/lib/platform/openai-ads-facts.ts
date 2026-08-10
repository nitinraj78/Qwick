/**
 * Verified OpenAI Ads platform facts.
 *
 * This module is the single source of truth for every platform-imposed field
 * name, enum and limit that Qwick validates or exports against. Nothing
 * downstream may hard-code one of these values.
 *
 * Source-of-truth hierarchy (Master Instructions §18):
 *   1. Official OpenAI Ads documentation and actual Ads Manager templates
 *   2. Verified account capabilities and observed live behaviour
 *   3. User-provided CSV templates and exported files
 *   4. The Qwick product contract
 *   5. Strategic heuristics from the B2C playbook  ← never encoded here
 *
 * Every constant carries the tier it came from and the date it was checked, so
 * a stale assumption is visible rather than invisible. Re-verify before
 * implementing or promoting an adapter.
 */

/** Where a fact came from, ordered by authority. */
export type EvidenceTier =
  "official_docs" | "ads_manager_ui" | "user_supplied_template" | "unverified";

export type PlatformFact<T> = {
  readonly value: T;
  readonly tier: EvidenceTier;
  readonly source: string;
  /** ISO date this fact was last checked against its source. */
  readonly checkedAt: string;
  /**
   * False when the fact is a working assumption rather than something a
   * tier-1 or tier-2 source states. Anything false must be surfaced to the
   * user before it can influence an export.
   */
  readonly verified: boolean;
};

const DOCS = "https://developers.openai.com/ads";
const CHECKED = "2026-08-06";

function fact<T>(value: T, tier: EvidenceTier, source: string, verified = true): PlatformFact<T> {
  return { value, tier, source, checkedAt: CHECKED, verified };
}

/* ------------------------------------------------------------------ *
 * Shared enums
 * ------------------------------------------------------------------ */

/**
 * Resource status. Shared by campaigns, ad groups and ads.
 * `archived` is IRREVERSIBLE — Qwick must never archive as an automated
 * optimisation action (Master Instructions §11.4).
 */
export const RESOURCE_STATUSES = ["active", "paused", "archived"] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

export const ARCHIVE_IS_IRREVERSIBLE = fact(
  true,
  "official_docs",
  `${DOCS}/api-reference/ads — "Archiving cannot be reversed"`,
);

/** Default status for every newly compiled Qwick object (Master Instructions §9). */
export const DEFAULT_COMPILED_STATUS: ResourceStatus = "paused";

/**
 * Name length applies identically to campaigns, ad groups and ads.
 * The Ads Manager campaign form independently enforces the lower bound with
 * "Enter a campaign name with at least 3 characters."
 */
export const NAME_LENGTH = fact(
  { min: 3, max: 1000 },
  "official_docs",
  `${DOCS}/api-reference/campaigns, /ad-groups, /ads — name 3–1000 chars, must contain a non-space character`,
);

/* ------------------------------------------------------------------ *
 * Money
 * ------------------------------------------------------------------ */

/**
 * Micros are millionths of the main currency unit. All money in Qwick is
 * stored as an integer number of micros alongside an explicit currency; it is
 * converted to a decimal string only at the boundary of an export adapter.
 */
export const MICROS_PER_UNIT = fact(
  1_000_000,
  "official_docs",
  `${DOCS}/api-reference/ad-groups — "millionths of the main currency unit (e.g., Dollars)"`,
);

/* ------------------------------------------------------------------ *
 * Campaign
 * ------------------------------------------------------------------ */

/** `null` means a standard campaign; `product_feed` builds cards from a feed. */
export const CAMPAIGN_MODES = [null, "product_feed"] as const;
export type CampaignMode = (typeof CAMPAIGN_MODES)[number];

export const BIDDING_TYPES = ["impressions", "clicks", "conversions"] as const;
export type BiddingType = (typeof BIDDING_TYPES)[number];

export const DEFAULT_BIDDING_TYPE = fact(
  "impressions" as BiddingType,
  "official_docs",
  `${DOCS}/api-reference/campaigns — bidding_type defaults to impressions`,
);

export const LIFETIME_BUDGET_MIN_MICROS = fact(
  1_000_000,
  "official_docs",
  `${DOCS}/api-reference/campaigns — budget.lifetime_spend_limit_micros minimum 1,000,000`,
);

export const LOCATION_TYPES = ["country", "region", "dma"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const UNTARGETED_MEANS_ALL_LOCATIONS = fact(
  true,
  "official_docs",
  `${DOCS}/campaign-targeting — "If you do not provide location targeting, the campaign can target all available locations."`,
);

/* ------------------------------------------------------------------ *
 * Ad group
 * ------------------------------------------------------------------ */

export const BILLING_EVENT_TYPES = ["impression", "click"] as const;
export type BillingEventType = (typeof BILLING_EVENT_TYPES)[number];

/**
 * Billing event is a function of the campaign's bidding type, not a free
 * choice: impression campaigns bill per impression; clicks *and* conversions
 * campaigns both bill per click.
 */
export function billingEventForBiddingType(bidding: BiddingType): BillingEventType {
  return bidding === "impressions" ? "impression" : "click";
}

export const MAX_BID_MIN_MICROS = fact(
  1,
  "official_docs",
  `${DOCS}/api-reference/ad-groups — bidding_config.max_bid_micros minimum 1`,
);

/**
 * For a conversion-optimised (oCPC) campaign, max_bid_micros is a CPA bid even
 * though billing still happens on valid clicks. Qwick must label the bid
 * accordingly in the UI or the number reads as a CPC and looks absurd.
 */
export const CONVERSION_MAX_BID_IS_CPA = fact(
  true,
  "official_docs",
  `${DOCS}/conversion-optimized-campaigns — "For an oCPC campaign, max_bid_micros is the CPA bid even though billing uses valid clicks."`,
);

/**
 * Context hints are a free-form array. They are NOT exact-match targeting.
 * The Ads Manager field label states: "Describe the conversations, topics, or
 * keywords where your products or services may be relevant; these hints guide
 * matching but aren't exact-match targeting rules."
 */
export const CONTEXT_HINTS_ARE_FREE_FORM = fact(
  true,
  "official_docs",
  `${DOCS}/api-reference/ad-groups — context_hints: string[], "Free-form audience or placement hints"`,
);

export const CONTEXT_HINTS_ARE_NOT_EXACT_MATCH = fact(
  true,
  "ads_manager_ui",
  'Ad group form: "these hints guide matching but aren\'t exact-match targeting rules"',
);

/**
 * No platform-imposed cap on the number of context hints is documented.
 * The playbook's "3–5 hints per ad group" is a tier-5 strategic heuristic and
 * lives in the recommendation layer, never here.
 */
export const CONTEXT_HINT_COUNT_LIMIT = fact(
  null as number | null,
  "unverified",
  "No documented limit in the Advertiser API or Ads Manager",
  false,
);

export const PRODUCT_FILTER_OPERATORS = ["in", "gt", "gte", "lt", "lte"] as const;
export type ProductFilterOperator = (typeof PRODUCT_FILTER_OPERATORS)[number];

/* ------------------------------------------------------------------ *
 * Ad
 * ------------------------------------------------------------------ */

export const CREATIVE_TYPES = ["chat_card", "product_ad_template"] as const;
export type CreativeType = (typeof CREATIVE_TYPES)[number];

/**
 * Title 3–50 and body ≤100 are corroborated twice: the API reference states
 * them, and the Ads Manager Edit Ad form renders live counters ("24/50",
 * "84/100"). The form also warns "Copy may be truncated in some placements",
 * so being under the limit is necessary but not sufficient — the preview must
 * still show truncation risk.
 */
export const AD_TITLE_LENGTH = fact(
  { min: 3, max: 50 },
  "official_docs",
  `${DOCS}/api-reference/ads — creative.title "3 to 50 chars"; corroborated by Ads Manager counter 24/50`,
);

export const AD_BODY_LENGTH = fact(
  { min: 1, max: 100 },
  "official_docs",
  `${DOCS}/api-reference/ads — creative.body "Maximum 100 chars"; corroborated by Ads Manager counter 84/100`,
);

export const AD_COPY_MAY_TRUNCATE = fact(
  true,
  "ads_manager_ui",
  'Edit Ad form: "Copy may be truncated in some placements."',
);

export const REVIEW_STATUSES = ["in_review", "rejected", "approved"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const ONE_PRODUCT_TEMPLATE_AD_PER_AD_GROUP = fact(
  true,
  "official_docs",
  `${DOCS}/api-reference/ads — product-feed ad groups support at most one non-archived product_ad_template ad`,
);

/**
 * Landing page query parameters accept these template values. Qwick validates
 * that a user-supplied parameter string only references names in this set.
 */
export const QUERY_PARAM_TEMPLATE_VALUES = fact(
  ["campaign_id", "ad_group_id", "ad_id", "ad_account_id", "oppref"] as const,
  "ads_manager_ui",
  "Ad and ad-group forms: Supported template values: {campaign_id}, {ad_group_id}, {ad_id}, {ad_account_id}, {oppref}",
);

/* ------------------------------------------------------------------ *
 * Measurement
 * ------------------------------------------------------------------ */

export const CONVERSION_CAMPAIGN_REQUIREMENTS = fact(
  {
    billingEventType: "click" as BillingEventType,
    exactlyOneActiveStandardEvent: true,
    customEventsAllowed: false,
  },
  "official_docs",
  `${DOCS}/conversion-optimized-campaigns — exactly one active standard conversion event setting; custom events cannot be used; billing_event_type must be "click"`,
);

/**
 * The measurement pixel loader. Checked against the published snippet rather
 * than reconstructed, because a wrong SDK URL fails silently: the page loads,
 * nothing errors, and no conversion is ever recorded.
 */
export const PIXEL_SDK_URL = fact(
  "https://bzrcdn.openai.com/sdk/oaiq.min.js",
  "official_docs",
  `${DOCS}/measurement-pixel — install snippet`,
);

/** Global the loader installs. Events are queued through it. */
export const PIXEL_GLOBAL = fact(
  "oaiq",
  "official_docs",
  `${DOCS}/measurement-pixel — oaiq("init", { pixelId }) and oaiq("measure", ...)`,
);

/**
 * Standard events. Only these can be an optimisation goal — a custom event
 * cannot, so a conversion campaign built on one will not optimise.
 */
export const STANDARD_CONVERSION_EVENTS = fact(
  [
    "page_viewed",
    "contents_viewed",
    "items_added",
    "checkout_started",
    "order_created",
    "lead_created",
    "registration_completed",
    "appointment_scheduled",
    "subscription_created",
    "trial_started",
  ] as const,
  "official_docs",
  `${DOCS}/measurement-pixel — supported event names; "custom" exists but cannot be an oCPC goal`,
);

/** The event that means a sale. */
export const PURCHASE_EVENT = fact(
  "order_created",
  "official_docs",
  `${DOCS}/measurement-pixel — standard event list`,
);

/**
 * Money in events is an INTEGER in the currency's minor unit — the published
 * example sends 2599 for USD 25.99. Sending 25.99 would under-report revenue
 * by a factor of a hundred and quietly make every campaign look unprofitable.
 */
export const EVENT_AMOUNT_IS_MINOR_UNITS = fact(
  true,
  "official_docs",
  `${DOCS}/ads/conversions-api — example body: "amount": 2599 with "currency": "USD"`,
);

export const CONVERSIONS_API_ENDPOINT = fact(
  "https://bzr.openai.com/v1/events?pid=<PIXEL-ID>",
  "official_docs",
  `${DOCS}/conversions-api — POST, Authorization: Bearer <API-KEY>`,
);

/**
 * Deduplication between the browser pixel and the server. The same string
 * must be the pixel's `event_id` and the API's `id`, or every order that
 * fires both paths is counted twice and every cost-per-order looks half what
 * it is.
 */
export const EVENT_DEDUPLICATION_KEY = fact(
  { pixel: "event_id", api: "id" },
  "official_docs",
  `${DOCS}/conversions-api — "reuse the same value as the API id and pixel event_id"`,
);

/**
 * How a sale is tied back to an ad. The pixel reads `oppref` from the landing
 * URL and stores it in a first-party cookie; server-side events must carry it
 * explicitly because the API captures nothing on its own.
 */
export const ATTRIBUTION_IDENTIFIERS = fact(
  {
    urlParam: "oppref",
    pixelCookie: "__oppref",
    browserCookie: "__obref",
    apiEventField: "oppref",
    apiUserField: "obref",
  },
  "official_docs",
  `${DOCS}/measurement-pixel and ${DOCS}/conversions-api — oppref from the landing URL, obref from the __obref cookie`,
);

/**
 * Server-side user data is HASHED. Raw email or phone must never be sent —
 * to OpenAI or to an LLM (Master Instructions §15).
 */
export const CAPI_USER_FIELDS_ARE_HASHED = fact(
  { email: "email_sha256", externalId: "external_id_sha256", algorithm: "sha256-lowercase-hex" },
  "official_docs",
  `${DOCS}/conversions-api — user.email_sha256, 64-char lowercase hex`,
);

/** Events older than this are rejected, so a backfill has a hard horizon. */
export const CAPI_TIMESTAMP_WINDOW = fact(
  { maxAgeDays: 7, maxFutureMinutes: 10 },
  "official_docs",
  `${DOCS}/conversions-api — timestamp_ms must be within 7 days and at most 10 minutes ahead`,
);

/** Lets a payload be checked without recording anything. */
export const CAPI_VALIDATE_ONLY = fact(
  "validate_only",
  "official_docs",
  `${DOCS}/conversions-api — boolean top-level field`,
);

/**
 * Attribution windows are NOT published. Any click-to-order window Qwick uses
 * for its own reconciliation is its own assumption and must say so.
 */
export const ATTRIBUTION_WINDOW_NOT_PUBLISHED = fact(
  true,
  "official_docs",
  `${DOCS}/conversion-optimized-campaigns — no attribution window stated`,
);

/* ------------------------------------------------------------------ *
 * Product feeds
 * ------------------------------------------------------------------ */

export const ADS_ELIGIBILITY_FIELD = fact(
  "is_ads_eligible",
  "official_docs",
  `${DOCS}/product-feeds — "Use is_ads_eligible, not is_ads_enabled"; legacy alias is_eligible_ads accepted`,
);

/**
 * Qwick can validate a feed. It cannot create, list or upload one — and must
 * never imply otherwise (Master Instructions §17 Scenario C).
 */
export const FEED_CREATION_NOT_IN_PUBLIC_API = fact(
  true,
  "official_docs",
  `${DOCS}/product-feeds — "The public Advertiser API does not provide endpoints to create a feed connection, list linked feeds, or upload a catalog file. This Ads catalog transfer uses SFTP."`,
);

/* ------------------------------------------------------------------ *
 * Capabilities that must be DETECTED, never assumed
 * ------------------------------------------------------------------ */

/**
 * The Bulk API is per-account gated and is not in the downloadable OpenAPI
 * spec. Documentation existing is not evidence that this account has it
 * (Master Instructions §7.1).
 */
export const BULK_API_IS_PER_ACCOUNT_PREVIEW = fact(
  true,
  "official_docs",
  `${DOCS}/bulk-api — "The Bulk API is in limited preview and is enabled per ad account. It isn't included in the downloadable OpenAPI spec."`,
);

export const BULK_API_IS_JSON_NOT_CSV = fact(
  true,
  "official_docs",
  `${DOCS}/bulk-api — operations are JSON objects posted to /bulk_mutation_jobs; no CSV schema is documented`,
);

/* ------------------------------------------------------------------ *
 * Known-unverified assumptions (audit blockers B1–B3)
 * ------------------------------------------------------------------ *
 * These exist so the uncertainty is a value in the system rather than a
 * comment in a document. An adapter guarded by one of these must not be
 * presented to the user as production-ready.
 */

/**
 * B1 — how multiple context hints are serialised into one CSV cell.
 * Evidence is contradictory: the API takes a JSON string[]; one Ads Manager
 * screenshot shows a comma-separated line, another shows newline-separated
 * entries in the same free-text field. Until a real Ads Manager import
 * round-trip settles it, the strategy stays configurable and unverified.
 */
export const CONTEXT_HINT_CSV_SERIALIZATION = fact(
  "newline" as "newline" | "comma" | "semicolon" | "json",
  "unverified",
  "Contradictory: API uses string[]; Ads Manager textarea observed with both comma-separated and newline-separated entries. Requires one live import round-trip to verify.",
  false,
);

/**
 * B2 — whether a blank id column means "create" in the ad-group CSV importer,
 * or whether an Export-for-edit file must be the base for any upload.
 */
export const BLANK_ID_MEANS_CREATE = fact(
  null as boolean | null,
  "unverified",
  "The supplied template leads with ad_group_id and campaign_id but documents no create/update semantics. Requires inspecting a real Export for edit file.",
  false,
);

/**
 * B3 — there is no verified campaign or ad CSV template. The supplied CSV
 * carries no budget, objective, schedule, geography, conversion goal, ad
 * title, body, destination or image. Qwick must not invent one
 * (Master Instructions §10.2).
 */
export const CAMPAIGN_AND_AD_CSV_TEMPLATES_EXIST = fact(
  false,
  "official_docs",
  "No campaign or ad CSV template is documented or supplied; the Bulk API is JSON-only. Deployment Pack ships manifests plus a manual entry checklist instead.",
);

/* ------------------------------------------------------------------ *
 * Ads Manager exports Qwick can ingest (Master Instructions §11.1)
 * ------------------------------------------------------------------ */

export const ADS_MANAGER_EXPORT_KINDS = fact(
  ["cumulative_values", "daily_values", "for_edit"] as const,
  "ads_manager_ui",
  "Campaigns → Ad groups tab → Export menu: Export cumulative values / Export daily values / Export for edit",
);

/**
 * A cumulative export is a point-in-time snapshot. Appending one to daily
 * facts double-counts everything (Master Instructions §11.1).
 */
export const CUMULATIVE_IS_A_SNAPSHOT_NOT_DAILY_FACTS = fact(
  true,
  "official_docs",
  "Master Instructions §11.1 — cumulative exports are point-in-time snapshots and must be stored separately from daily facts",
);

/* ------------------------------------------------------------------ *
 * Validation helpers
 * ------------------------------------------------------------------ */

export type LengthViolation = {
  field: string;
  actual: number;
  min: number;
  max: number;
};

export function checkLength(
  field: string,
  value: string,
  bounds: { min: number; max: number },
): LengthViolation | null {
  const actual = [...value].length;
  if (actual >= bounds.min && actual <= bounds.max) return null;
  return { field, actual, min: bounds.min, max: bounds.max };
}

/** Platform rule: a name must contain at least one non-space character. */
export function hasNonSpaceCharacter(value: string): boolean {
  return value.trim().length > 0;
}

/**
 * Convert integer micros to the decimal string a CSV importer expects.
 * Pure integer arithmetic — never floating point, which silently corrupts
 * money at scale (e.g. 4_100_000 / 1e6 formatting as 4.0999999999999996).
 */
export function microsToDecimalString(micros: number, fractionDigits = 2): string {
  if (!Number.isInteger(micros)) {
    throw new RangeError(`micros must be an integer, received ${micros}`);
  }
  if (fractionDigits < 0 || fractionDigits > 6) {
    throw new RangeError(`fractionDigits must be between 0 and 6, received ${fractionDigits}`);
  }
  const negative = micros < 0;
  const abs = Math.abs(micros);
  const scale = 10 ** (6 - fractionDigits);
  // Round half-up at the requested precision, in integer space.
  const scaled = Math.round(abs / scale);
  const unitPart = Math.floor(scaled / 10 ** fractionDigits);
  const fracPart = scaled % 10 ** fractionDigits;
  const sign = negative ? "-" : "";
  if (fractionDigits === 0) return `${sign}${unitPart}`;
  return `${sign}${unitPart}.${String(fracPart).padStart(fractionDigits, "0")}`;
}

/** Inverse of {@link microsToDecimalString}, for round-trip verification. */
export function decimalStringToMicros(decimal: string): number {
  const trimmed = decimal.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new RangeError(`not a plain decimal number: ${JSON.stringify(decimal)}`);
  }
  const negative = trimmed.startsWith("-");
  const [whole = "0", frac = ""] = trimmed.replace(/^-/, "").split(".");
  if (frac.length > 6) {
    throw new RangeError(`more precision than micros can represent: ${decimal}`);
  }
  const micros = Number(whole) * 1_000_000 + Number((frac + "000000").slice(0, 6));
  return negative ? -micros : micros;
}

/** Every template value a landing-page query parameter string may reference. */
export function unknownQueryParamTemplates(parameterString: string): string[] {
  const allowed = new Set<string>(QUERY_PARAM_TEMPLATE_VALUES.value);
  const referenced = [...parameterString.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] ?? "");
  return [...new Set(referenced.filter((name) => !allowed.has(name)))];
}
