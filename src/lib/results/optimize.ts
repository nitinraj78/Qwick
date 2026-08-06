/**
 * Funnel-aware bid and budget optimisation.
 *
 * The first version of this proposed one break-even bid for every ad group,
 * which is the flat-bid mistake this codebase already names elsewhere: a
 * shopper asking "where can I buy a keratosis mitt" is worth several times one
 * asking "what is keratosis pilaris", and paying both the same underpays the
 * bottom of the funnel while overpaying the top.
 *
 * The fix is not to assert a multiplier. It is a three-tier basis, strongest
 * first, and the tier is always shown:
 *
 * 1. `measured_here` — the group converted. Value per click is
 *    (its own conversion rate x order value x margin). No weight is applied,
 *    because the data already contains the intent. This is the only tier that
 *    is a measurement.
 * 2. `measured_at_stage` — this group is too thin, but its funnel stage has
 *    data across other groups. Borrow the stage's value per click and say it
 *    was borrowed.
 * 3. `break_even_stage_weighted` — nothing has converted anywhere. Fall back
 *    to break-even scaled by a declared stage weight, labelled an assumption.
 *
 * Two safeguards, both Qwick's own policy rather than platform rules, and both
 * stated as such. Raises are capped at `MAX_STEP_CHANGE_PCT` per step, because
 * bidding more spends money immediately. Deep cuts are not capped — see
 * `clampStep` for why stepping a 16x overpay downward is worse than cutting it.
 * Either way, a bid far below what the account has actually paid is flagged as
 * possibly stopping delivery, because a campaign that silently serves nothing
 * is worse than an expensive one: it just looks like nothing happened.
 */

import {
  DEFAULT_STAGE_BID_WEIGHTS,
  breakEvenCpcMicros,
  deliveryRisk,
  MIN_CLICKS_TO_LEARN,
  type Economics,
} from "@/lib/campaign/budget-planner";
import { PURPOSES, inferPurposeFromHint, type Purpose } from "@/lib/campaign/naming";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import {
  confidenceFromClicks,
  type Confidence,
  type EntityKey,
  type EntityMetrics,
} from "./diagnose";

/** Qwick's own step limit, not a platform rule. Large jumps destroy the learning. */
export const MAX_STEP_CHANGE_PCT = 35;
/** Below this share, a stage stops producing information as well as orders. */
export const MIN_STAGE_BUDGET_SHARE_PCT = 10;
/** The playbook's recommendation, surfaced when a group is thin on hints. */
export const RECOMMENDED_HINTS_PER_AD_GROUP = { min: 3, max: 5 } as const;

export type BidBasis =
  "measured_here" | "measured_at_stage" | "break_even_stage_weighted" | "no_basis";

export type BidProposal = {
  entity: EntityKey;
  purpose: Purpose | null;
  /** What a click has actually cost. Never the bid — an export does not carry the bid. */
  observedCpcMicros: number | null;
  proposedBidMicros: number;
  basis: BidBasis;
  reason: string;
  direction: "up" | "down" | "hold";
  /** True when the step limit clipped a larger move. */
  stepLimited: boolean;
  delivery: "unknown" | "likely_serves" | "may_not_serve";
  confidence: Confidence;
};

export type StageRollup = {
  purpose: Purpose | "unknown";
  clicks: number;
  spendMicros: number;
  conversions: number;
  /** Contribution earned per click at this stage. Null when nothing converted. */
  valuePerClickMicros: number | null;
  currentSharePct: number;
  proposedSharePct: number;
  reason: string;
};

export type Experiment = {
  id: string;
  hypothesis: string;
  /** Exactly one. Two variables and the result is uninterpretable. */
  variable: string;
  controlEntityId: string;
  controlName: string;
  variantName: string;
  change: string;
  successMetric: string;
  minimumClicks: number;
  stopRule: string;
};

export type OptimizationPlan = {
  version: number;
  breakEvenCpcMicros: number | null;
  contributionMicros: number | null;
  bids: BidProposal[];
  stages: StageRollup[];
  experiments: Experiment[];
  /** Things Qwick will not invent, named so the gap is visible. */
  needsInput: string[];
  notes: string[];
};

/* ------------------------------------------------------------------ *
 * Stage inference
 * ------------------------------------------------------------------ */

/**
 * The funnel stage of an ad group, from its name.
 *
 * Qwick's own naming convention puts the purpose first (`Decision | Where to
 * buy`), so that is checked before falling back to reading the whole name as
 * if it were a hint. Returns null rather than guessing — an unlabelled group
 * gets the neutral treatment and says why.
 */
export function purposeOfAdGroup(name: string | null): Purpose | null {
  if (!name) return null;
  const head = name.split(/[|/>-]/)[0]?.trim() ?? "";
  const exact = PURPOSES.find((p) => p.toLowerCase() === head.toLowerCase());
  if (exact) return exact;
  return inferPurposeFromHint(name);
}

/** Contribution one order produces: order value x margin. */
export function contributionMicros(e: Economics | undefined): number | null {
  if (!e || e.averageOrderValueMicros === null || e.grossMarginBps === null) return null;
  return Math.round((e.averageOrderValueMicros * e.grossMarginBps) / 10_000);
}

/**
 * What a click at this entity was actually worth, from its own results.
 *
 * conversion rate x contribution. Requires real conversions and a sample big
 * enough that one order does not define the rate.
 */
function measuredValuePerClick(m: EntityMetrics, contribution: number | null): number | null {
  if (contribution === null) return null;
  if (m.conversionsUnmeasured || m.conversions <= 0) return null;
  if (m.clicks < MIN_CLICKS_TO_LEARN) return null;
  return Math.round((m.conversions / m.clicks) * contribution);
}

/**
 * Cuts and raises are not symmetric, and treating them as one rule was a bug.
 *
 * A first version clamped every move to 35%. With an observed cost of 4.00 and
 * targets of 0.12 for awareness and 0.36 for buying intent, both clamped to the
 * same 2.60 — the step limit flattened the exact funnel differentiation it sat
 * next to, and every group got an identical, still loss-making bid.
 *
 * The asymmetry that fixes it is also the one a media buyer actually uses:
 *
 * - **Raises stay capped.** Bidding more costs money immediately and
 *   irreversibly, so approach a higher number in steps.
 * - **Deep cuts go straight to the target.** Walking a 4.00 bid down to 0.24 in
 *   35% steps takes seven imports and burns budget the whole way on clicks
 *   already known to be worth a fraction of that. The downside of cutting too
 *   far is that it stops serving — which costs nothing, is instantly
 *   reversible, and is itself the answer to whether this can work at all.
 *
 * Small cuts still step, because near the right answer the risk flips back to
 * losing delivery for no reason.
 */
export const DEEP_CUT_MULTIPLE = 3;

function clampStep(
  fromMicros: number | null,
  toMicros: number,
): { value: number; limited: boolean; decisive: boolean } {
  if (fromMicros === null || fromMicros <= 0) {
    return { value: toMicros, limited: false, decisive: false };
  }
  if (toMicros < fromMicros && fromMicros >= toMicros * DEEP_CUT_MULTIPLE) {
    return { value: Math.max(1, toMicros), limited: false, decisive: true };
  }
  const maxUp = Math.round(fromMicros * (1 + MAX_STEP_CHANGE_PCT / 100));
  const maxDown = Math.round(fromMicros * (1 - MAX_STEP_CHANGE_PCT / 100));
  if (toMicros > maxUp) return { value: maxUp, limited: true, decisive: false };
  if (toMicros < maxDown) return { value: Math.max(1, maxDown), limited: true, decisive: false };
  return { value: toMicros, limited: false, decisive: false };
}

export type OptimizeInput = {
  entities: readonly EntityMetrics[];
  economics?: Economics | undefined;
  /** Hints currently on each ad group, when an Export for edit is available. */
  hintCounts?: Record<string, number> | undefined;
  /** Increments per exported revision, so files and rollbacks stay orderable. */
  version?: number | undefined;
};

export function optimize(input: OptimizeInput): OptimizationPlan {
  const { entities } = input;
  const contribution = contributionMicros(input.economics);
  const breakEven = input.economics ? breakEvenCpcMicros(input.economics) : null;
  const needsInput: string[] = [];
  const notes: string[] = [];

  if (contribution === null) {
    needsInput.push(
      "Average order value and gross margin. Without them a click has no value, so every bid below is a guess dressed as a number.",
    );
  }
  if (breakEven === null) {
    needsInput.push(
      "Your site conversion rate. It sets the ceiling on what a click can be worth before it has converted anything.",
    );
  }

  // Value per click, measured per stage, so a thin group can borrow from its
  // own funnel position rather than from the account average — the whole point
  // of separating awareness from buying intent.
  const stageValue = new Map<string, { clicks: number; conversions: number }>();
  for (const e of entities) {
    const p = purposeOfAdGroup(e.entity.label) ?? "unknown";
    const acc = stageValue.get(p) ?? { clicks: 0, conversions: 0 };
    acc.clicks += e.clicks;
    acc.conversions += e.conversionsUnmeasured ? 0 : e.conversions;
    stageValue.set(p, acc);
  }
  const stageValuePerClick = (p: string): number | null => {
    const acc = stageValue.get(p);
    if (!acc || contribution === null) return null;
    if (acc.conversions <= 0 || acc.clicks < MIN_CLICKS_TO_LEARN) return null;
    return Math.round((acc.conversions / acc.clicks) * contribution);
  };

  /* ---------------- bids ---------------- */

  const bids: BidProposal[] = entities.map((e) => {
    const purpose = purposeOfAdGroup(e.entity.label);
    const observed = e.cpcMicros.measured ? e.cpcMicros.value : null;

    const own = measuredValuePerClick(e, contribution);
    const borrowed = purpose ? stageValuePerClick(purpose) : null;

    let target: number | null = null;
    let basis: BidBasis = "no_basis";
    let reason = "";

    if (own !== null) {
      target = own;
      basis = "measured_here";
      reason = `${e.conversions} conversions from ${e.clicks} clicks means a click here has actually returned ${microsToDecimalString(own)} of contribution. No stage assumption is needed — this group's own results already contain its intent.`;
    } else if (borrowed !== null) {
      target = borrowed;
      basis = "measured_at_stage";
      reason = `This group is too thin to price on its own, but ${purpose} groups in this account have returned ${microsToDecimalString(borrowed)} per click. Borrowed from the stage, not measured here.`;
    } else if (breakEven !== null) {
      const weight = purpose ? (DEFAULT_STAGE_BID_WEIGHTS[purpose] ?? 1) : 1;
      target = Math.max(1, Math.round(breakEven * weight));
      basis = "break_even_stage_weighted";
      reason = purpose
        ? `Nothing has converted yet, so this falls back to break-even ${microsToDecimalString(breakEven)} scaled by the ${purpose} weight of ${weight}x. That weight is Qwick's declared assumption — a buying-intent click should be worth more than a research click — not a measurement. It is replaced the moment this group converts anything.`
        : `Nothing has converted yet and this group's name does not say where in the funnel it sits, so it gets unweighted break-even ${microsToDecimalString(breakEven)}. Name it with a purpose (Awareness, Research, Compare, Evaluate, Decision) and the weighting applies.`;
    } else {
      reason =
        "No bid can be proposed: a click's value is unknown until order value, margin and conversion rate are supplied.";
    }

    if (target === null) {
      return {
        entity: e.entity,
        purpose,
        observedCpcMicros: observed,
        proposedBidMicros: 0,
        basis,
        reason,
        direction: "hold",
        stepLimited: false,
        delivery: "unknown",
        confidence: "insufficient_data",
      };
    }

    const { value, limited, decisive } = clampStep(observed, target);
    const direction =
      observed === null || value === observed ? "hold" : value > observed ? "up" : "down";

    return {
      entity: e.entity,
      purpose,
      observedCpcMicros: observed,
      proposedBidMicros: value,
      basis,
      reason:
        reason +
        (limited
          ? ` Capped at a ${MAX_STEP_CHANGE_PCT}% step from what this group has been paying: approaching a higher bid gradually costs less than overshooting it. Qwick's own limit, not a platform rule — re-import and step again.`
          : "") +
        (decisive
          ? ` This is a cut of more than ${DEEP_CUT_MULTIPLE}x, so it goes straight to the target rather than stepping. Walking ${microsToDecimalString(observed ?? 0)} down to ${microsToDecimalString(value)} in ${MAX_STEP_CHANGE_PCT}% steps would take several rounds and spend the whole way on clicks already known to be worth a fraction of that. If it stops serving at this price, that is the answer arriving cheaply — and it is reversible.`
          : ""),
      direction,
      stepLimited: limited,
      delivery: deliveryRisk(value, observed),
      confidence: basis === "measured_here" ? confidenceFromClicks(e.clicks) : "signal_emerging",
    };
  });

  if (bids.some((b) => b.delivery === "may_not_serve")) {
    notes.push(
      "At least one proposed bid is less than half what that group has been paying, which may stop it serving altogether. A campaign that quietly delivers nothing looks identical to one nobody noticed — check impressions on the next import before concluding anything.",
    );
  }

  /* ---------------- budget across the funnel ---------------- */

  const totalSpend = entities.reduce((a, e) => a + e.spendMicros, 0);
  const stageKeys = [...stageValue.keys()];
  const stages: StageRollup[] = stageKeys.map((p) => {
    const members = entities.filter((e) => (purposeOfAdGroup(e.entity.label) ?? "unknown") === p);
    const spend = members.reduce((a, e) => a + e.spendMicros, 0);
    const clicks = members.reduce((a, e) => a + e.clicks, 0);
    const conversions = members.reduce(
      (a, e) => a + (e.conversionsUnmeasured ? 0 : e.conversions),
      0,
    );
    return {
      purpose: p as Purpose | "unknown",
      clicks,
      spendMicros: spend,
      conversions,
      valuePerClickMicros: stageValuePerClick(p),
      currentSharePct: totalSpend > 0 ? Math.round((spend / totalSpend) * 100) : 0,
      proposedSharePct: 0,
      reason: "",
    };
  });

  const earned = stages.map((s) => (s.valuePerClickMicros ?? 0) * s.clicks);
  const totalEarned = earned.reduce((a, b) => a + b, 0);

  if (totalEarned > 0) {
    // Money follows money. Every stage keeps a floor so the ones that have not
    // converted yet still generate information rather than being switched off
    // on a sample that never got the chance to speak.
    let remaining = 100 - MIN_STAGE_BUDGET_SHARE_PCT * stages.length;
    if (remaining < 0) remaining = 0;
    stages.forEach((s, i) => {
      const share = MIN_STAGE_BUDGET_SHARE_PCT + Math.round((earned[i]! / totalEarned) * remaining);
      s.proposedSharePct = share;
      s.reason =
        (earned[i] ?? 0) > 0
          ? `${s.conversions} conversions from ${s.clicks} clicks at this stage returned ${microsToDecimalString(s.valuePerClickMicros ?? 0)} per click. Budget follows what returned money, with a ${MIN_STAGE_BUDGET_SHARE_PCT}% floor kept everywhere so no stage is switched off before it has been given a fair test.`
          : `Nothing has converted at this stage. It keeps the ${MIN_STAGE_BUDGET_SHARE_PCT}% floor to stay informative rather than being cut on a sample that never had the chance to speak.`;
    });
  } else {
    // Nothing has converted anywhere. The efficient thing is not "spend evenly"
    // — it is to buy the information fastest, and buying intent converts on the
    // fewest clicks, so it answers the question soonest.
    const order: Record<string, number> = {
      Decision: 4,
      Evaluate: 3,
      Compare: 2,
      Research: 1,
      Awareness: 0.5,
      unknown: 1,
    };
    const weights = stages.map((s) => order[s.purpose] ?? 1);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    stages.forEach((s, i) => {
      s.proposedSharePct = Math.round((weights[i]! / totalWeight) * 100);
      s.reason =
        "Nothing has converted anywhere yet, so this split is not about returns — it is about learning fastest. Buying-intent clicks convert on the fewest clicks, so weighting toward them answers 'does this work at all' sooner and cheaper. Replace this the moment any stage converts.";
    });
    notes.push(
      "The budget split below is a learning plan, not a performance plan. It has no results behind it and says so.",
    );
  }

  /* ---------------- hint coverage ---------------- */

  if (input.hintCounts) {
    const thin = Object.entries(input.hintCounts).filter(
      ([, n]) => n < RECOMMENDED_HINTS_PER_AD_GROUP.min,
    );
    if (thin.length > 0) {
      needsInput.push(
        `${thin.length} ad group${thin.length === 1 ? " has" : "s have"} fewer than ${RECOMMENDED_HINTS_PER_AD_GROUP.min} context hints. Qwick will not invent the missing ones — a hint has to come from a real customer question, and a made-up situation is exactly the kind of thing that spends money on conversations nobody is having. Add the questions and it will write them.`,
      );
    }
  }

  /* ---------------- experiments ---------------- */

  const experiments: Experiment[] = [];
  for (const b of bids) {
    if (b.basis === "no_basis" || b.direction === "hold") continue;
    const clicksNeeded = Math.max(MIN_CLICKS_TO_LEARN, 100);
    experiments.push({
      id: `exp_bid_${b.entity.id}`,
      hypothesis:
        b.direction === "down"
          ? `Lowering the bid on ${b.entity.label ?? b.entity.id} to ${microsToDecimalString(b.proposedBidMicros)} keeps enough delivery to stay useful while bringing the cost of a click within what one is worth.`
          : `Raising the bid on ${b.entity.label ?? b.entity.id} to ${microsToDecimalString(b.proposedBidMicros)} buys more of the traffic that has already converted here.`,
      variable: "max_bid",
      controlEntityId: b.entity.id,
      controlName: b.entity.label ?? b.entity.id,
      variantName: `${b.entity.label ?? b.entity.id} (bid test)`,
      change: `max_bid ${b.observedCpcMicros !== null ? microsToDecimalString(b.observedCpcMicros) + " observed" : "current"} -> ${microsToDecimalString(b.proposedBidMicros)}`,
      successMetric:
        b.direction === "down"
          ? "Cost per click falls and impressions do not collapse. Watch impressions first — delivery is the thing a lower bid actually risks."
          : "Conversions rise faster than spend, so cost per conversion does not get worse.",
      minimumClicks: clicksNeeded,
      stopRule: `Change nothing else in this group while the test runs. Stop at ${clicksNeeded} clicks, or immediately if impressions fall to zero — that is the answer arriving early, not a failure.`,
    });
  }

  if (experiments.length > 1) {
    notes.push(
      "Run these one at a time per ad group. Changing the bid, the hints and the copy together makes the result uninterpretable, which is the most common way an optimisation programme learns nothing over six months of activity.",
    );
  }

  return {
    version: input.version ?? 1,
    breakEvenCpcMicros: breakEven,
    contributionMicros: contribution,
    bids,
    stages,
    experiments,
    needsInput,
    notes,
  };
}

/* ------------------------------------------------------------------ *
 * Applying a plan to an Export for edit
 * ------------------------------------------------------------------ */

export type RowBid = {
  proposedBidMicros: number;
  basis: BidBasis;
  purpose: Purpose | null;
  reason: string;
  direction: "up" | "down" | "hold";
  delivery: "unknown" | "likely_serves" | "may_not_serve";
};

/**
 * The bid for one row of an Export for edit.
 *
 * This is where the funnel finally reaches the file. A performance export is
 * often campaign-level — the owner's own is — so it cannot tell one ad group
 * from another. The Export for edit can: it carries every ad group's name and
 * its current bid. So the stage comes from the name in this file, the value of
 * a click comes from the economics behind the performance file, and the step
 * logic runs against the bid that is actually set rather than against what a
 * click happened to cost.
 *
 * Matching a group that has its own measured value takes precedence over
 * anything derived from a name, because results beat labels.
 */
export function bidForAdGroupRow(args: {
  adGroupId: string;
  adGroupName: string;
  currentBidMicros: number | null;
  plan: OptimizationPlan;
}): RowBid | null {
  const { adGroupId, adGroupName, currentBidMicros, plan } = args;

  const measuredHere = plan.bids.find(
    (b) => b.entity.id === adGroupId && b.basis === "measured_here",
  );
  const purpose = purposeOfAdGroup(adGroupName);

  let target: number | null = null;
  let basis: BidBasis = "no_basis";
  let reason = "";

  if (measuredHere) {
    target = measuredHere.proposedBidMicros;
    basis = "measured_here";
    reason = measuredHere.reason;
  } else if (plan.breakEvenCpcMicros !== null) {
    const weight = purpose ? (DEFAULT_STAGE_BID_WEIGHTS[purpose] ?? 1) : 1;
    target = Math.max(1, Math.round(plan.breakEvenCpcMicros * weight));
    basis = "break_even_stage_weighted";
    reason = purpose
      ? `"${adGroupName}" reads as ${purpose}, so it gets break-even ${microsToDecimalString(plan.breakEvenCpcMicros)} x ${weight}. The weight is a declared assumption that buying intent is worth more than research, not a measurement — it is replaced as soon as this group converts anything.`
      : `"${adGroupName}" does not say where in the funnel it sits, so it gets unweighted break-even ${microsToDecimalString(plan.breakEvenCpcMicros)}. Rename it with a purpose (Awareness, Research, Compare, Evaluate, Decision) and the weighting applies.`;
  }

  if (target === null) return null;

  const { value, limited, decisive } = clampStep(currentBidMicros, target);
  return {
    proposedBidMicros: value,
    basis,
    purpose,
    reason:
      reason +
      (limited ? ` Capped at a ${MAX_STEP_CHANGE_PCT}% step from the bid currently set.` : "") +
      (decisive
        ? ` Cut straight to target rather than stepped: the current bid is more than ${DEEP_CUT_MULTIPLE}x what a click here can be worth.`
        : ""),
    direction:
      currentBidMicros === null || value === currentBidMicros
        ? "hold"
        : value > currentBidMicros
          ? "up"
          : "down",
    delivery: deliveryRisk(value, currentBidMicros),
  };
}
