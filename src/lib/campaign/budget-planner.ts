/**
 * Objective and budget planner.
 *
 * Answers the question a media buyer actually asks: given this budget, this
 * account, and what we have measured, should this campaign buy reach, clicks,
 * or conversions — and what does that budget honestly buy?
 *
 * Every rule here is computable from something the system already holds: the
 * conversion-event table, the account's own past campaigns, the live probe
 * mention rate, and arithmetic on the bid. Nothing is benchmarked against
 * invented industry figures, because that is how the ROI engine went wrong.
 */

import { MICROS_PER_UNIT, microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import type { BiddingType } from "@/lib/platform/openai-ads-facts";

/** What the user tells us. None of it is inferred. */
export type PlannerInput = {
  budgetMicros: number;
  currency: string;
  /** Proposed max bid. Null means "recommend one for me". */
  maxBidMicros: number | null;
  /**
   * Whether an active standard conversion event exists on the account. This
   * is a platform fact read from the conversions table, not a guess.
   */
  hasActiveStandardConversionEvent: boolean;
  /** Past campaigns the user has actually run, if any. */
  history: CampaignHistory[];
  /**
   * Whether the user has actually answered the history question.
   *
   * An unanswered question is not a "no". Treating it as one produced a plan
   * quoting a USD 1.00 bid and ~50 clicks for an account whose real max CPC
   * was USD 4.00 — a 4x miss on the one number the client can check in a
   * minute. Absence of an answer now blocks the bid claim instead of
   * silently becoming evidence.
   */
  historyAnswered: boolean;
  /** Measured brand mention rate from live probes, or null if not measured. */
  measuredMentionRate: number | null;
  probeCount: number;
  /** Commercial inputs. Absent means the value-based bid cannot be computed. */
  economics?: Economics;
  /**
   * What this category is known to cost — the max CPC already set on a live ad
   * group, or the account's observed CPC. Used to judge whether a bid will
   * clear the auction at all.
   */
  knownMarketBidMicros?: number | null;
};

export type CampaignHistory = {
  label: string;
  objective: BiddingType;
  spendMicros: number;
  impressions: number | null;
  clicks: number | null;
  conversions: number | null;
};

export type Verdict = {
  objective: BiddingType;
  /** Why this objective, in the user's terms. */
  reasoning: string[];
  /** Objectives ruled out, and why. Shown so the choice is auditable. */
  ruledOut: { objective: BiddingType; reason: string }[];
  bid: BidPlan;
  warnings: PlannerWarning[];
  /** Where the recommendation came from, so nothing reads as a benchmark. */
  basis: string;
};

export type BidPlan = {
  maxBidMicros: number;
  /**
   * The MOST clicks (or impressions) the budget can buy at that bid — budget
   * divided by bid. It is a ceiling, not a forecast: it assumes every auction
   * is won at exactly this price. Real delivery is lower, and can be zero if
   * the bid is below the clearing price.
   */
  estimatedUnits: number;
  unit: "clicks" | "impressions";
  recommendedByQwick: boolean;
  rationale: string;
};

export type PlannerWarning = {
  code: string;
  severity: "blocking" | "high" | "medium";
  message: string;
};

/**
 * Below this many clicks a campaign cannot teach you anything: not which hint
 * pulled, not which creative worked, and certainly not a conversion rate. It
 * is a floor for *learning*, deliberately not dressed up as a performance
 * benchmark.
 */
export const MIN_CLICKS_TO_LEARN = 30;

/** A first click campaign with no history: bid low, buy volume, learn. */
export const DEFAULT_LEARNING_BID_MICROS = 1_000_000;

const money = (micros: number, currency: string) =>
  `${currency} ${microsToDecimalString(micros, 2)}`;

/** Observed cost per click across the user's own past click campaigns. */
export function observedCpcMicros(history: readonly CampaignHistory[]): number | null {
  const usable = history.filter((h) => (h.clicks ?? 0) > 0 && h.spendMicros > 0);
  if (usable.length === 0) return null;
  const spend = usable.reduce((a, h) => a + h.spendMicros, 0);
  const clicks = usable.reduce((a, h) => a + (h.clicks ?? 0), 0);
  return Math.round(spend / clicks);
}

/** Observed conversion rate across past campaigns that recorded conversions. */
export function observedConversionRate(history: readonly CampaignHistory[]): number | null {
  const usable = history.filter((h) => h.conversions !== null && (h.clicks ?? 0) > 0);
  if (usable.length === 0) return null;
  const clicks = usable.reduce((a, h) => a + (h.clicks ?? 0), 0);
  const conversions = usable.reduce((a, h) => a + (h.conversions ?? 0), 0);
  if (clicks === 0) return null;
  return conversions / clicks;
}

export function hasRunAnything(history: readonly CampaignHistory[]): boolean {
  return history.some((h) => h.spendMicros > 0);
}

/* ------------------------------------------------------------------ *
 * The recommendation
 * ------------------------------------------------------------------ */

export function planCampaign(input: PlannerInput): Verdict {
  const ruledOut: Verdict["objective"] extends never ? never : Verdict["ruledOut"] = [];
  const warnings: PlannerWarning[] = [];
  const reasoning: string[] = [];

  const ran = hasRunAnything(input.history);
  const cpc = observedCpcMicros(input.history);
  const cvr = observedConversionRate(input.history);

  /* --- Conversions: a platform gate, not a preference --- */
  if (!input.hasActiveStandardConversionEvent) {
    ruledOut.push({
      objective: "conversions",
      reason:
        "No active standard conversion event exists on this ad account, so there is nothing for the campaign to optimise toward. A conversion campaign cannot be created until one is configured and firing.",
    });
  }

  /* --- Reach: only when the brand is genuinely not being named --- */
  const mention = input.measuredMentionRate;
  const mentionKnown = mention !== null && input.probeCount > 0;

  if (mentionKnown && mention >= 40) {
    ruledOut.push({
      objective: "impressions",
      reason: `Live probes already name this brand in ${mention}% of category answers. Paying for impressions buys presence the brand is earning unprompted; the gap is in the answers where it is absent, which is a clicks problem.`,
    });
  }

  /* --- Choose --- */
  let objective: BiddingType;

  if (input.hasActiveStandardConversionEvent && ran && (cvr ?? 0) > 0) {
    objective = "conversions";
    reasoning.push(
      `A standard conversion event is active and past campaigns recorded a ${(cvr! * 100).toFixed(1)}% conversion rate, so the account has enough signal to optimise toward conversions rather than clicks.`,
    );
  } else if (!ran && mentionKnown && mention < 40) {
    objective = "impressions";
    reasoning.push(
      `Nothing has run on this account yet and live probes name the brand in only ${mention}% of category answers. Reach establishes presence first; optimising for clicks before anyone recognises the brand pays a premium for cold traffic.`,
    );
  } else if (!ran && !mentionKnown) {
    objective = "impressions";
    reasoning.push(
      "Nothing has run on this account and no mention rate has been measured. Reach is the honest starting point: it is the only objective that produces useful data without assuming an audience already knows the brand.",
    );
  } else {
    objective = "clicks";
    if (mentionKnown && mention >= 40) {
      reasoning.push(
        `Live probes name the brand in ${mention}% of category answers, so awareness is not the constraint. Clicks put budget behind the answers where the brand is absent.`,
      );
    }
    if (ran) {
      reasoning.push(
        "Past campaigns exist on this account, so the objective can move past awareness.",
      );
    }
    if (!input.hasActiveStandardConversionEvent) {
      reasoning.push(
        "Conversions are unavailable until a standard conversion event is configured, so clicks is the most specific objective the account can currently run.",
      );
    }
  }

  /* --- Bid and what the budget actually buys --- */
  const bid = planBid(input, objective, cpc);

  if (objective !== "impressions" && bid.estimatedUnits < MIN_CLICKS_TO_LEARN) {
    warnings.push({
      code: "budget_too_small_to_learn",
      severity: "high",
      message:
        `At ${money(bid.maxBidMicros, input.currency)} per click, ${money(input.budgetMicros, input.currency)} buys about ${bid.estimatedUnits} clicks. ` +
        `Below roughly ${MIN_CLICKS_TO_LEARN} clicks a campaign cannot show which hint pulled or which creative worked, so the spend produces no decision. ` +
        `Either lower the bid or raise the budget.`,
    });
  }

  if (input.maxBidMicros !== null && cpc !== null && input.maxBidMicros > cpc * 2) {
    warnings.push({
      code: "bid_far_above_observed_cpc",
      severity: "medium",
      message: `The proposed bid of ${money(input.maxBidMicros, input.currency)} is more than double the ${money(cpc, input.currency)} this account has actually paid per click. A higher bid wins more auctions, but paying twice the observed rate is a choice worth making deliberately.`,
    });
  }

  /* --- Is the bid worth paying, and will it even serve? --- */
  const economics = input.economics ?? {
    averageOrderValueMicros: null,
    grossMarginBps: null,
    conversionRate: null,
  };
  const breakEven = breakEvenCpcMicros(economics);
  const marketBid = input.knownMarketBidMicros ?? cpc;

  if (breakEven === null) {
    warnings.push({
      code: "no_value_based_bid",
      severity: "high",
      message:
        "This bid is sized from the budget, not from what a click is worth. To bid the way a media buyer does, provide average order value, gross margin and site conversion rate — then the ceiling becomes AOV x margin x conversion rate, and any bid above it loses money on every order.",
    });
  } else if (bid.maxBidMicros > breakEven) {
    warnings.push({
      code: "bid_above_break_even",
      severity: "blocking",
      message: `A bid of ${money(bid.maxBidMicros, input.currency)} is above the break-even cost per click of ${money(breakEven, input.currency)} implied by your own order value, margin and conversion rate. Every order won at this bid loses money.`,
    });
  }

  const risk = deliveryRisk(bid.maxBidMicros, marketBid);
  if (risk === "may_not_serve") {
    warnings.push({
      code: "bid_may_not_serve",
      severity: "blocking",
      message: `A bid of ${money(bid.maxBidMicros, input.currency)} is less than half the ${money(marketBid!, input.currency)} this category is known to cost on your account. The click estimate assumes you win the auction at this price; below the clearing price you may get no impressions at all, which looks like nothing happened rather than like a result.`,
    });
  }

  warnings.push({
    code: "flat_bid_across_stages",
    severity: "medium",
    message:
      "Every ad group is proposed at the same bid. A shopper asking where to buy is worth more per click than one asking what the product is, so set a higher bid on Decision and Evaluate ad groups than on Awareness. Qwick has no measurement of that ratio for your account, so it will not invent one.",
  });

  if (!input.historyAnswered) {
    warnings.push({
      code: "history_unanswered",
      severity: "blocking",
      message:
        "You have not said whether this ad account has run campaigns before. Until you do, the bid below is a guess sized from the budget, not from what this account actually pays per click. If campaigns exist, open Ads Manager, read the max CPC on an existing ad group, and enter it — a wrong bid changes the click estimate several times over.",
    });
  }

  if (input.probeCount > 0 && input.probeCount < 5) {
    warnings.push({
      code: "thin_measurement",
      severity: "medium",
      message: `Only ${input.probeCount} probes returned answers, so the mention rate behind this recommendation is thin. Treat the objective as provisional.`,
    });
  }

  if (objective === "conversions") {
    warnings.push({
      code: "cpa_bid_semantics",
      severity: "high",
      message:
        "On a conversion campaign the maximum bid is a cost-per-acquisition bid, not a cost-per-click one, even though billing still happens on valid clicks. Set it to what an order is worth, not what a click is worth.",
    });
  }

  return {
    objective,
    reasoning,
    ruledOut,
    bid,
    warnings,
    basis: buildBasis(input, cpc, cvr, ran),
  };
}

function planBid(input: PlannerInput, objective: BiddingType, observedCpc: number | null): BidPlan {
  const unit: BidPlan["unit"] = objective === "impressions" ? "impressions" : "clicks";

  if (input.maxBidMicros !== null) {
    return {
      maxBidMicros: input.maxBidMicros,
      estimatedUnits: unitsFor(input.budgetMicros, input.maxBidMicros),
      unit,
      recommendedByQwick: false,
      rationale: "Your bid. Qwick reports what it buys; it does not overrule you.",
    };
  }

  // Prefer the account's own observed cost per click over any default.
  if (observedCpc !== null && objective !== "impressions") {
    return {
      maxBidMicros: observedCpc,
      estimatedUnits: unitsFor(input.budgetMicros, observedCpc),
      unit,
      recommendedByQwick: true,
      rationale: `Set to ${money(observedCpc, input.currency)}, the cost per click this account has actually paid across its past campaigns. Measured, not benchmarked.`,
    };
  }

  // No history: bid low enough that the budget buys enough clicks to learn.
  const toLearn = Math.floor(input.budgetMicros / MIN_CLICKS_TO_LEARN);
  const bid = Math.max(1, Math.min(DEFAULT_LEARNING_BID_MICROS, toLearn));
  return {
    maxBidMicros: bid,
    estimatedUnits: unitsFor(input.budgetMicros, bid),
    unit,
    recommendedByQwick: true,
    rationale:
      (input.historyAnswered
        ? "No past campaign exists to read a cost per click from, so this is "
        : "Campaign history has not been provided, so this bid is NOT based on what this account pays. It is ") +
      `sized backwards from the budget: ` +
      `${money(input.budgetMicros, input.currency)} split across at least ${MIN_CLICKS_TO_LEARN} clicks. ` +
      `The goal of a first campaign is enough data to decide, not the top of the auction.`,
  };
}

function unitsFor(budgetMicros: number, bidMicros: number): number {
  if (bidMicros <= 0) return 0;
  return Math.floor(budgetMicros / bidMicros);
}

function buildBasis(
  input: PlannerInput,
  cpc: number | null,
  cvr: number | null,
  ran: boolean,
): string {
  const parts: string[] = [];
  parts.push(
    !input.historyAnswered
      ? "UNKNOWN campaign history — not yet answered"
      : ran
        ? `${input.history.length} past campaign${input.history.length === 1 ? "" : "s"} on this account`
        : "no past campaigns on this account",
  );
  parts.push(cpc === null ? "no observed cost per click" : `observed cost per click`);
  parts.push(cvr === null ? "no observed conversion rate" : "observed conversion rate");
  parts.push(
    input.measuredMentionRate === null || input.probeCount === 0
      ? "no measured mention rate"
      : `mention rate measured across ${input.probeCount} live probes`,
  );
  parts.push(
    input.hasActiveStandardConversionEvent
      ? "an active standard conversion event"
      : "no active conversion event",
  );
  return `Based on ${parts.join(", ")}. No industry benchmarks are used.`;
}

/** Human-readable summary for the client-facing plan. */
export function summarize(v: Verdict, currency: string, budgetMicros: number): string {
  const label =
    v.objective === "impressions" ? "Reach" : v.objective === "clicks" ? "Clicks" : "Conversions";
  return (
    `${label} · ${money(budgetMicros, currency)} lifetime · max bid ${money(v.bid.maxBidMicros, currency)} ` +
    `· approximately ${v.bid.estimatedUnits} ${v.bid.unit}`
  );
}

export { MICROS_PER_UNIT };

/* ------------------------------------------------------------------ *
 * Bidding on value, not on budget
 * ------------------------------------------------------------------ */

/**
 * Commercial inputs. All user-supplied — Qwick measures none of them, so it
 * asks rather than assumes.
 */
export type Economics = {
  averageOrderValueMicros: number | null;
  /** Gross margin in basis points. 4000 = 40%. */
  grossMarginBps: number | null;
  /** Site conversion rate as a fraction. Null when never measured. */
  conversionRate: number | null;
};

/**
 * The most you can pay for a click and still break even.
 *
 *   AOV x margin x conversion rate
 *
 * This is the number a media buyer actually bids against. Sizing a bid from
 * the budget instead — which is what this planner did — answers "what can I
 * afford" rather than "what is it worth", and those are different questions
 * with different answers.
 *
 * Returns null when any input is missing. A break-even bid computed from a
 * guessed conversion rate is exactly the kind of invented precision this
 * system exists to refuse.
 */
export function breakEvenCpcMicros(e: Economics): number | null {
  if (
    e.averageOrderValueMicros === null ||
    e.grossMarginBps === null ||
    e.conversionRate === null
  ) {
    return null;
  }
  if (e.averageOrderValueMicros <= 0 || e.conversionRate <= 0) return null;
  const contribution = (e.averageOrderValueMicros * e.grossMarginBps) / 10_000;
  return Math.max(1, Math.round(contribution * e.conversionRate));
}

/**
 * Stage weighting. A shopper asking where to buy is worth more per click than
 * one asking what exfoliation is, so a flat bid across every ad group
 * underpays the bottom of the funnel and overpays the top.
 *
 * These are DEFAULTS the user is expected to override, not measurements, and
 * every surface that shows them must say so. They exist because a flat bid is
 * a worse starting point than a declared, adjustable opinion.
 */
export const DEFAULT_STAGE_BID_WEIGHTS: Record<string, number> = {
  Awareness: 0.5,
  Research: 0.75,
  Compare: 1.0,
  Evaluate: 1.25,
  Decision: 1.5,
};

export function weightedBidMicros(baseMicros: number, stage: string): number {
  const weight = DEFAULT_STAGE_BID_WEIGHTS[stage] ?? 1;
  return Math.max(1, Math.round(baseMicros * weight));
}

/**
 * Whether a bid is likely to clear the auction at all.
 *
 * `knownMarketBidMicros` is whatever evidence exists about what this category
 * costs — the account's own observed CPC, or the max CPC already configured on
 * a live ad group. Bidding far below it risks a campaign that never serves,
 * which is worse than an expensive one because it looks like nothing happened.
 */
export function deliveryRisk(
  bidMicros: number,
  knownMarketBidMicros: number | null,
): "unknown" | "likely_serves" | "may_not_serve" {
  if (knownMarketBidMicros === null || knownMarketBidMicros <= 0) return "unknown";
  return bidMicros < knownMarketBidMicros * 0.5 ? "may_not_serve" : "likely_serves";
}

/* ------------------------------------------------------------------ *
 * A bid is a range, not a number
 * ------------------------------------------------------------------ */

export type BidRange = {
  lowMicros: number;
  likelyMicros: number;
  highMicros: number;
  /** Volume at each end. The spread is the point. */
  unitsAtLow: number;
  unitsAtHigh: number;
  note: string;
};

/**
 * What a click will actually cost is set by an auction Qwick cannot see.
 *
 * Quoting one number — "USD 1.00, about 50 clicks" — reads as a forecast and
 * is the single most checkable thing in a client plan. It was also wrong: the
 * account's live ad group sat at USD 4.00, so the real answer was closer to 12
 * clicks, and at USD 1.00 possibly zero.
 *
 * The honest shape is a range. Where the account has evidence — its own
 * observed cost per click, or the max CPC already configured — the range is
 * centred there. Where it has none, the range is wide and says so, because a
 * narrow range from no data is the same lie in a smaller font.
 */
export function bidRange(
  budgetMicros: number,
  likelyMicros: number,
  hasMarketEvidence: boolean,
): BidRange {
  // With evidence, ±40%. Without, the plausible band is far wider — a category
  // can clear anywhere from cents to several currency units.
  const spread = hasMarketEvidence ? 0.4 : 0.75;
  const low = Math.max(1, Math.round(likelyMicros * (1 - spread)));
  const high = Math.max(low + 1, Math.round(likelyMicros * (1 + spread)));

  return {
    lowMicros: low,
    likelyMicros,
    highMicros: high,
    // Cheap clicks buy more of them, so low bid = high volume.
    unitsAtLow: low > 0 ? Math.floor(budgetMicros / high) : 0,
    unitsAtHigh: high > 0 ? Math.floor(budgetMicros / low) : 0,
    note: hasMarketEvidence
      ? "Centred on what this account has actually paid. The auction still decides, so treat the ends as the realistic band rather than the middle as a promise."
      : "No cost-per-click evidence exists for this account, so this band is wide on purpose. Run a small campaign and the range narrows to something worth planning against — that first spend buys information, not orders.",
  };
}

/* ------------------------------------------------------------------ *
 * Should this client hire anyone at all?
 * ------------------------------------------------------------------ */

export type ServiceModel = {
  recommendation: "self_serve" | "managed";
  headline: string;
  reasoning: string;
  /** Management fee as a multiple of the media budget. */
  feeToMediaRatio: number | null;
};

/**
 * The uncomfortable arithmetic, stated rather than hidden.
 *
 * A retainer has to be justified by what it changes, not by a percentage of
 * spend — 10% of USD 50 is USD 5, which buys nobody's attention. But a USD
 * 1,200 retainer against USD 50 of media is 24x the thing being managed, and
 * no client accepts that framing however good the work is.
 *
 * So Qwick says it first. Below the threshold the product is the checklist and
 * the client runs it themselves; above it, management is arguable. Telling
 * someone not to hire you is the most credible thing a tool can do, and it is
 * also true.
 */
export function serviceModel(budgetMicros: number, monthlyFeeMicros: number): ServiceModel {
  const ratio = budgetMicros > 0 ? monthlyFeeMicros / budgetMicros : null;

  if (ratio === null || ratio > 1) {
    return {
      recommendation: "self_serve",
      headline: "Run this one yourself",
      reasoning:
        ratio === null
          ? "No budget has been set, so there is nothing to manage yet."
          : `Management would cost ${ratio.toFixed(1)}x the media budget. Paying more to manage a campaign than the campaign spends is not a service, it is an overhead. Everything needed to run this is on the checklist below — the campaign is small enough to do in an afternoon, and the point of a first campaign is information, not scale.`,
      feeToMediaRatio: ratio,
    };
  }

  if (ratio > 0.3) {
    return {
      recommendation: "self_serve",
      headline: "Still cheaper to run yourself",
      reasoning: `Management would take ${Math.round(ratio * 100)}% of total spend. At that share the fee, not the auction, decides your cost per click. Follow the checklist, get the campaign live, and revisit once the media budget is large enough that expertise moves more money than it costs.`,
      feeToMediaRatio: ratio,
    };
  }

  return {
    recommendation: "managed",
    headline: "Worth managing",
    reasoning: `Management is ${Math.round(ratio * 100)}% of spend, so a modest improvement in cost per acquisition pays for it. At this level the work that earns the fee is not uploading files — it is measuring where AI names you, writing against the gaps, fixing the pages that lose the clicks, and telling you when the spend is not working.`,
    feeToMediaRatio: ratio,
  };
}
