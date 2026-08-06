/**
 * Diagnosis and next-best-action, from imported results only.
 *
 * Three rules govern everything below, and they are the reason this is worth
 * paying for:
 *
 * 1. **Nothing is diagnosed below the granularity of the file.** An ad-group
 *    export cannot name a winning context hint, because several hints share
 *    the ad group and the file cannot tell them apart. Saying so is correct;
 *    guessing is what every other tool does.
 * 2. **There are no external benchmarks.** "Your CTR is below average" needs
 *    an average nobody has published for ChatGPT Ads. Comparisons here are
 *    against the account's own entities over the same period, or against the
 *    client's own break-even economics, or they are not made.
 * 3. **Small samples produce `insufficient_data`, not a verdict.** At 12
 *    clicks the honest output is "keep collecting", and the product working
 *    correctly looks like restraint.
 *
 * Nothing here applies a change. Every output is a proposal carrying its
 * evidence, its mechanism labelled as a hypothesis, and a rollback.
 */

import { measured, notMeasured, type Measured } from "@/lib/report/evidence-gate";
import {
  breakEvenCpcMicros,
  MIN_CLICKS_TO_LEARN,
  type Economics,
} from "@/lib/campaign/budget-planner";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import type { Granularity, ImportedRow } from "./import";

/**
 * How much the data is allowed to claim.
 *
 * The click thresholds are declared judgement, not platform facts: below
 * `MIN_CLICKS_TO_LEARN` a conversion rate is dominated by noise, and a rate
 * only becomes worth acting on once a single extra conversion stops moving it
 * materially. Both are surfaced to the user as Qwick's opinion.
 */
export type Confidence = "insufficient_data" | "signal_emerging" | "actionable";

/** A rate needs a denominator this large before it is even displayed. */
export const MIN_IMPRESSIONS_FOR_CTR = 500;
/** Above this many clicks, a conversion rate stops swinging on one order. */
export const MIN_CLICKS_FOR_A_VERDICT = 100;
/** Fewer entities than this and an in-account comparison is meaningless. */
export const MIN_ENTITIES_TO_COMPARE = 3;
/**
 * Zero conversions only means something once enough orders were *expected*.
 * Below three expected orders, seeing none is ordinary variance, not a fault:
 * at a 3% site rate that is roughly a one-in-six outcome with nothing wrong.
 */
export const MIN_EXPECTED_CONVERSIONS = 3;

export function confidenceFromClicks(clicks: number): Confidence {
  if (clicks < MIN_CLICKS_TO_LEARN) return "insufficient_data";
  if (clicks < MIN_CLICKS_FOR_A_VERDICT) return "signal_emerging";
  return "actionable";
}

export type EntityKey = {
  /** Never more granular than the file. */
  level: Granularity;
  id: string;
  /** A time-varying label, carried for display only. */
  label: string | null;
};

export type EntityMetrics = {
  entity: EntityKey;
  impressions: number;
  clicks: number;
  spendMicros: number;
  conversions: number;
  revenueMicros: number;
  /** True when the export carried no conversion column at all. */
  conversionsUnmeasured: boolean;
  platformStatuses: string[];
  ctr: Measured<number>;
  cpcMicros: Measured<number>;
  conversionRate: Measured<number>;
  cpaMicros: Measured<number>;
  roas: Measured<number>;
  confidence: Confidence;
};

export type Severity = "blocking" | "costly" | "opportunity" | "watch";

export type Diagnosis = {
  id: string;
  entity: EntityKey;
  /** What was observed. Always a fact from the file. */
  symptom: string;
  /** The numbers behind it, quoted so the user can check them. */
  evidence: string;
  /** Why it might be happening. Always a hypothesis until verified. */
  likelyMechanism: string;
  /** What would confirm or kill the hypothesis. */
  howToVerify: string;
  severity: Severity;
  confidence: Confidence;
};

/** Where a proposed value can legitimately be applied. */
export type ApplyTarget =
  /** The verified six-column ad-group template Qwick can rewrite and hand back. */
  | "ad_group_csv"
  /** No verified upload template carries this field. The user changes it by hand. */
  | "ads_manager";

export type ProposedField = {
  /** Canonical field path, e.g. `ad_group.max_bid`. */
  field: string;
  /** Null when the source export does not carry the field at all. */
  current: string | null;
  /** Why `current` is null, so a blank never reads as "currently empty". */
  currentNote?: string;
  proposed: string;
  appliesIn: ApplyTarget;
};

export type Recommendation = {
  id: string;
  diagnosisId: string;
  entity: EntityKey;
  /**
   * Concrete before/after values, present only where a number can actually be
   * computed. A recommendation to rewrite ad copy has none, because Qwick does
   * not write ads — and inventing a target value to fill the column would be
   * exactly the fabrication this system exists to refuse.
   */
  proposedFields?: ProposedField[];
  /** The exact change, specific enough to carry out. */
  action: string;
  /** Objects and fields that would change. */
  affects: string[];
  /** Direction only. Never a promised uplift. */
  expectedDirection: string;
  risk: string;
  rollback: string;
  confidence: Confidence;
  /** Always true. Qwick never applies a change. */
  requiresApproval: true;
};

export type DiagnosisReport = {
  granularity: Granularity;
  /** What this file can and cannot speak to. Shown next to every finding. */
  scopeNote: string;
  periodDays: number | null;
  totals: EntityMetrics;
  entities: EntityMetrics[];
  diagnoses: Diagnosis[];
  recommendations: Recommendation[];
};

const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);

function keyFor(row: ImportedRow, level: Granularity): string | null {
  if (level === "ad") return row.externalAdId;
  if (level === "ad_group") return row.externalAdGroupId;
  if (level === "campaign") return row.externalCampaignId;
  return null;
}

const SCOPE: Record<Granularity, string> = {
  ad: "This export is ad-level, so findings name individual ads. Context hints still cannot be separated — they are an ad-group setting and share every ad below them.",
  ad_group:
    "This export is ad-group level. Findings name ad groups. It cannot say which context hint or which ad inside a group performed, because the file does not break those out.",
  campaign:
    "This export is campaign level. Findings name campaigns only. Which ad group, hint or ad drove the numbers is not in this file.",
  unknown:
    "This export carries no entity IDs, so nothing can be attributed to a specific campaign, ad group or ad.",
};

function metricsFor(
  entity: EntityKey,
  rows: ImportedRow[],
  conversionsUnmeasured: boolean,
): EntityMetrics {
  const impressions = sum(rows.map((r) => r.impressions));
  const clicks = sum(rows.map((r) => r.clicks));
  const spendMicros = sum(rows.map((r) => r.spendMicros));
  const conversions = sum(rows.map((r) => r.conversions));
  const revenueMicros = sum(rows.map((r) => r.revenueMicros));

  const ctr =
    impressions >= MIN_IMPRESSIONS_FOR_CTR
      ? measured(clicks / impressions, `${clicks} clicks over ${impressions} impressions`)
      : notMeasured<number>(
          `Only ${impressions} impressions. A click-through rate needs at least ${MIN_IMPRESSIONS_FOR_CTR} before it means anything.`,
        );

  // Cost per click is an observation, not an estimate: it is the spend that
  // actually occurred divided by the clicks that actually occurred. It is
  // reported at any click count, with the count attached.
  const cpcMicros =
    clicks > 0
      ? measured(
          Math.round(spendMicros / clicks),
          `${microsToDecimalString(spendMicros)} spent over ${clicks} clicks`,
        )
      : notMeasured<number>("No clicks, so there is no cost per click.");

  const conversionRate = conversionsUnmeasured
    ? notMeasured<number>(
        "This export carries no conversion column, so conversions were not measured — not zero.",
      )
    : clicks >= MIN_CLICKS_TO_LEARN
      ? measured(conversions / clicks, `${conversions} conversions over ${clicks} clicks`)
      : notMeasured<number>(
          `Only ${clicks} clicks. A conversion rate below ${MIN_CLICKS_TO_LEARN} clicks moves on a single order.`,
        );

  const cpaMicros =
    !conversionsUnmeasured && conversions > 0
      ? measured(
          Math.round(spendMicros / conversions),
          `${microsToDecimalString(spendMicros)} spent over ${conversions} conversions`,
        )
      : notMeasured<number>(
          conversionsUnmeasured
            ? "Conversions were not measured, so cost per conversion cannot be calculated."
            : "No conversions recorded, so there is no cost per conversion.",
        );

  const roas =
    revenueMicros > 0 && spendMicros > 0
      ? measured(
          revenueMicros / spendMicros,
          `${microsToDecimalString(revenueMicros)} revenue against ${microsToDecimalString(spendMicros)} spend`,
        )
      : notMeasured<number>(
          "No revenue column in this export, so return on spend cannot be calculated.",
        );

  return {
    entity,
    impressions,
    clicks,
    spendMicros,
    conversions,
    revenueMicros,
    conversionsUnmeasured,
    platformStatuses: [
      ...new Set(rows.map((r) => r.platformStatus).filter((s): s is string => !!s)),
    ],
    ctr,
    cpcMicros,
    conversionRate,
    cpaMicros,
    roas,
    confidence: confidenceFromClicks(clicks),
  };
}

function distinctDates(rows: readonly ImportedRow[]): number | null {
  const d = new Set(rows.map((r) => r.date).filter((x): x is string => !!x));
  return d.size > 0 ? d.size : null;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] ?? 0;
  const lo = s[mid - 1] ?? hi;
  return s.length % 2 === 1 ? hi : (lo + hi) / 2;
}

export type DiagnoseInput = {
  rows: readonly ImportedRow[];
  granularity: Granularity;
  /** Whether the source file carried a conversion column at all. */
  hasConversionColumn: boolean;
  /** Client-supplied commercial inputs. Absent is normal and handled. */
  economics?: Economics | undefined;
  currency?: string | undefined;
};

export function diagnose(input: DiagnoseInput): DiagnosisReport {
  const { rows, granularity, hasConversionColumn } = input;
  const unmeasured = !hasConversionColumn;

  const grouped = new Map<string, ImportedRow[]>();
  for (const r of rows) {
    const k = keyFor(r, granularity);
    if (k === null) continue;
    const list = grouped.get(k);
    if (list) list.push(r);
    else grouped.set(k, [r]);
  }

  const entities = [...grouped.entries()].map(([id, rs]) =>
    metricsFor(
      { level: granularity, id, label: rs.find((r) => r.observedName)?.observedName ?? null },
      rs,
      unmeasured,
    ),
  );

  const totals = metricsFor(
    { level: granularity, id: "__all__", label: "All imported rows" },
    [...rows],
    unmeasured,
  );

  const diagnoses: Diagnosis[] = [];
  const recommendations: Recommendation[] = [];
  const push = (
    d: Diagnosis,
    r: Omit<Recommendation, "id" | "diagnosisId" | "entity" | "requiresApproval">,
  ) => {
    diagnoses.push(d);
    recommendations.push({
      id: `rec_${d.id}`,
      diagnosisId: d.id,
      entity: d.entity,
      requiresApproval: true,
      ...r,
    });
  };

  const name = (e: EntityKey) => e.label ?? e.id;
  const breakEven = input.economics ? breakEvenCpcMicros(input.economics) : null;

  // --- Account-wide findings first. They change what the per-entity ones mean.

  if (unmeasured && totals.clicks > 0) {
    push(
      {
        id: "conversions_not_measured",
        entity: totals.entity,
        symptom: "This export contains no conversion column.",
        evidence: `${totals.clicks} clicks and ${microsToDecimalString(totals.spendMicros)} of spend imported, with nothing to attribute an outcome to.`,
        likelyMechanism:
          "Likely cause: the measurement pixel or conversion event is not configured, or the export was taken without conversion columns selected.",
        howToVerify:
          "Check the conversion event in Ads Manager and re-export including conversion columns. If the event exists but shows no data, fire a test conversion.",
        severity: "blocking",
        confidence: "actionable",
      },
      {
        action:
          "Configure the conversion event before spending further, or re-export with conversion columns included if it is already configured.",
        affects: ["conversion_events", "campaign.conversion_goal"],
        expectedDirection:
          "Does not change performance. It makes performance visible — every recommendation below stays a guess until it is.",
        risk: "None. Nothing about the running campaign changes.",
        rollback: "Not applicable.",
        confidence: "actionable",
      },
    );
  }

  if (totals.impressions === 0 && rows.length > 0) {
    const statuses = totals.platformStatuses;
    push(
      {
        id: "no_delivery",
        entity: totals.entity,
        symptom: "Nothing was delivered. Zero impressions across every imported row.",
        evidence:
          statuses.length > 0
            ? `Platform status reported as: ${statuses.join(", ")}.`
            : "The export carried no delivery status, so the platform's own reason is not in this file.",
        likelyMechanism:
          "Possible causes, none confirmed by this file: the campaign is paused, the bid is below what the auction is clearing, the ad is in or failed review, the schedule has not started, or the geography excludes the audience.",
        howToVerify:
          "Open the campaign in Ads Manager and read the delivery status and review status directly. That screen states the reason; this export does not.",
        severity: "blocking",
        confidence: "actionable",
      },
      {
        action:
          "Confirm status, review state, schedule and bid in Ads Manager before changing anything in Qwick.",
        affects: ["campaign.status", "ad.review_status", "ad_group.max_bid"],
        expectedDirection:
          "Unknown until the cause is identified. Changing the bid blindly may spend without fixing it.",
        risk: "Raising the bid to fix a paused campaign wastes money once it unpauses.",
        rollback: "No change made yet.",
        confidence: "actionable",
      },
    );
  }

  if (totals.clicks > 0 && totals.clicks < MIN_CLICKS_TO_LEARN) {
    push(
      {
        id: "insufficient_data",
        entity: totals.entity,
        symptom: `Too little data to judge anything. ${totals.clicks} clicks so far.`,
        evidence: `${totals.impressions} impressions, ${totals.clicks} clicks, ${microsToDecimalString(totals.spendMicros)} spent${
          distinctDates(rows) ? ` over ${distinctDates(rows)} days` : ""
        }.`,
        likelyMechanism:
          "Not a fault. Below roughly 30 clicks, a conversion rate moves on a single order and any ranking of ad groups is mostly noise.",
        howToVerify: `Re-import once total clicks pass ${MIN_CLICKS_TO_LEARN}. Qwick will then rank ad groups; before that it will not.`,
        severity: "watch",
        confidence: "insufficient_data",
      },
      {
        action: "Change nothing yet. Keep the campaign running and re-import in a few days.",
        affects: [],
        expectedDirection:
          "Acting on this sample would most likely make things worse by removing a group that has not had a fair test.",
        risk: "Waiting costs the remaining budget at the current rate.",
        rollback: "Not applicable.",
        confidence: "insufficient_data",
      },
    );
  }

  // --- Economics that apply to everything below.

  /** What one order actually contributes: order value x margin. */
  const contribution =
    input.economics &&
    input.economics.averageOrderValueMicros !== null &&
    input.economics.grossMarginBps !== null
      ? Math.round(
          (input.economics.averageOrderValueMicros * input.economics.grossMarginBps) / 10_000,
        )
      : null;

  const withCpc = entities.filter((e) => e.cpcMicros.measured);
  const overBreakEven =
    breakEven === null
      ? []
      : withCpc.filter((e) => e.cpcMicros.measured && e.cpcMicros.value > breakEven);

  /**
   * When every group is above break-even, the problem is not any group. It is
   * the economics of the whole account, and repeating the identical paragraph
   * per ad group buries that under noise that looks like five findings.
   */
  const breakEvenIsAccountWide =
    breakEven !== null && overBreakEven.length >= 2 && overBreakEven.length === withCpc.length;

  if (breakEvenIsAccountWide && breakEven !== null) {
    const cheapest = Math.min(
      ...overBreakEven.map((e) => (e.cpcMicros.measured ? e.cpcMicros.value : 0)),
    );
    push(
      {
        id: "cpc_above_break_even_account",
        entity: totals.entity,
        symptom: `Every one of your ${overBreakEven.length} groups pays more for a click than a click can be worth. This is an economics problem, not an ad group problem.`,
        evidence: `Break-even is ${microsToDecimalString(breakEven)} — your order value x margin x conversion rate, all three supplied by you. Your cheapest click costs ${microsToDecimalString(cheapest)}, which is ${(cheapest / breakEven).toFixed(1)}x that. Groups affected: ${overBreakEven.map((e) => name(e.entity)).join(", ")}.`,
        likelyMechanism:
          "Observed, not hypothesised. When no group clears break-even, restructuring, rewriting or rebidding cannot fix it — the gap is between what a customer is worth and what the auction charges.",
        howToVerify:
          "Re-check the three inputs first; a mistyped conversion rate produces exactly this. If they are right, the arithmetic is right, and paid clicks do not work at this basket size until one of the three changes.",
        severity: "blocking",
        confidence: totals.clicks >= 10 ? "actionable" : "signal_emerging",
      },
      {
        proposedFields: [
          {
            field: "ad_group.max_bid",
            current: null,
            currentNote: `This export reports what a click cost, not what you bid. The cheapest observed cost per click was ${microsToDecimalString(cheapest)}.`,
            proposed: microsToDecimalString(breakEven),
            appliesIn: "ad_group_csv",
          },
        ],
        action:
          "Stop optimising the campaign and change the economics: raise average order value (bundle, larger size, subscription), improve the site conversion rate, or switch to a reach objective and stop paying per click at all. If you want to test rather than assume, set the bid to break-even and see whether it delivers at all \u2014 if it will not, that is the answer.",
        affects: ["campaign.bidding_type", "landing_destination", "ad.price_text"],
        expectedDirection:
          "No bid, hint or creative change closes a gap this size. The lever is on the business side of the click.",
        risk: "Continuing spends the remaining budget with no path to breaking even on a first order.",
        rollback: "No change made yet.",
        confidence: totals.clicks >= 10 ? "actionable" : "signal_emerging",
      },
    );
  }

  // --- Per-entity findings.

  const comparable = entities.filter(
    (e) => e.impressions >= MIN_IMPRESSIONS_FOR_CTR && e.ctr.measured,
  );
  const medianCtr =
    comparable.length >= MIN_ENTITIES_TO_COMPARE
      ? median(comparable.map((e) => (e.ctr.measured ? e.ctr.value : 0)))
      : null;

  for (const e of entities) {
    // Impressions but no clicks at all.
    if (e.impressions >= MIN_IMPRESSIONS_FOR_CTR && e.clicks === 0) {
      push(
        {
          id: `no_clicks_${e.entity.id}`,
          entity: e.entity,
          symptom: `${name(e.entity)} was shown ${e.impressions} times and never clicked.`,
          evidence: `${e.impressions} impressions, 0 clicks, ${microsToDecimalString(e.spendMicros)} spent.`,
          likelyMechanism:
            "Likely cause: the card is appearing beside conversations it does not answer, or the title and body do not make a promise worth clicking. Both are hypotheses this file cannot separate.",
          howToVerify:
            "Read the context hints against the ad copy. If the hints describe a moment the product genuinely fits, the copy is the suspect; if not, the hints are.",
          severity: "costly",
          confidence: "actionable",
        },
        {
          action: `Rewrite the title and body of the ads in ${name(e.entity)} to answer the situation in its context hints, then re-import after the same number of impressions.`,
          affects: ["ad.title", "ad.body", "ad_group.context_hints"],
          expectedDirection:
            "A closer match between hint and promise usually raises click-through. The size of any change is unknown.",
          risk: "New copy must be re-reviewed and starts its own learning period.",
          rollback:
            "The previous title and body are kept in this campaign version and can be restored.",
          confidence: "actionable",
        },
      );
      continue;
    }

    // Clicked, but nothing happened after the click.
    //
    // The trap here is treating zero conversions as proof of a broken page.
    // At a 3% site conversion rate, 58 clicks are expected to produce fewer
    // than two orders, and seeing none happens roughly one time in six with
    // nothing wrong at all. So when the client's own conversion rate is known
    // and the expected count is small, this is reported as a sample too thin
    // to conclude from — not as a fault.
    if (!unmeasured && e.clicks >= MIN_CLICKS_TO_LEARN && e.conversions === 0) {
      const siteRate = input.economics?.conversionRate ?? null;
      const expected = siteRate === null ? null : e.clicks * siteRate;
      const chanceOfNone = siteRate === null ? null : Math.pow(1 - siteRate, e.clicks);
      const thin = expected !== null && expected < MIN_EXPECTED_CONVERSIONS;

      push(
        {
          id: `no_conversions_${e.entity.id}`,
          entity: e.entity,
          symptom: thin
            ? `${name(e.entity)} has no conversions yet — and that is not yet evidence of anything.`
            : `${name(e.entity)} bought ${e.clicks} clicks and produced no conversions.`,
          evidence: thin
            ? `${e.clicks} clicks, ${microsToDecimalString(e.spendMicros)} spent, 0 conversions. At your own ${(siteRate! * 100).toFixed(1)}% site conversion rate those clicks were only expected to produce ${expected!.toFixed(1)} orders, and getting none has about a ${Math.round(chanceOfNone! * 100)}% chance even if every part of this is working. Roughly ${Math.ceil(MIN_EXPECTED_CONVERSIONS / siteRate!)} clicks are needed before zero means something.`
            : `${e.clicks} clicks, ${microsToDecimalString(e.spendMicros)} spent, 0 conversions.`,
          likelyMechanism: thin
            ? "No mechanism claimed. The sample is too small to distinguish a broken landing page, a broken conversion event, and ordinary bad luck — and pretending otherwise would send you fixing something that may not be wrong."
            : "Likely cause: what the card promised is not what the landing page delivers, the price or shipping surprises on arrival, or the conversion event is firing on the wrong page. This file cannot tell them apart.",
          howToVerify: thin
            ? "One check is worth doing now regardless, because it is cheap and it is the only one this sample cannot rule out: place a test order and confirm the conversion event actually fires. Otherwise you cannot tell 'no sales' from 'not measured'."
            : "Click the ad's own destination URL and compare the headline, price and product against the card. Then check the conversion event fires on that path.",
          severity: thin ? "watch" : "costly",
          confidence: thin ? "insufficient_data" : confidenceFromClicks(e.clicks),
        },
        {
          action: thin
            ? `Do not rewrite the landing page on this evidence. Fire one test conversion to prove the event works, then judge ${name(e.entity)} once it has enough clicks for zero to mean something.`
            : `Send ${name(e.entity)} to a page that matches its promise, or pause it while the destination is fixed.`,
          affects: thin ? ["conversion_events"] : ["ad.target_url", "ad_group.status"],
          expectedDirection: thin
            ? "Proving the event works costs nothing and removes the one explanation more clicks will never rule out."
            : "Removing the mismatch is the only change here that can convert traffic already being paid for.",
          risk: thin
            ? "Rebuilding a page that was never broken costs time and resets what little has been learned."
            : "Pausing stops learning as well as spend.",
          rollback: thin
            ? "Not applicable — nothing is changed."
            : "Pause is reversible; the previous URL is stored in this version.",
          confidence: thin ? "insufficient_data" : confidenceFromClicks(e.clicks),
        },
      );
    }

    // Realised cost per conversion against the contribution a conversion
    // actually produces. Stronger evidence than the cost-per-click finding
    // above, because nothing here is modelled: both numbers happened.
    if (contribution !== null && e.cpaMicros.measured && e.cpaMicros.value > contribution) {
      const cpa = e.cpaMicros.value;
      push(
        {
          id: `cpa_above_contribution_${e.entity.id}`,
          entity: e.entity,
          symptom: `${name(e.entity)} converts, and each conversion loses money.`,
          evidence: `${microsToDecimalString(cpa)} to acquire an order that contributes ${microsToDecimalString(contribution)} — a loss of about ${microsToDecimalString(cpa - contribution)} per order. Contribution is your order value x margin, both supplied by you. Neither number here is modelled: ${e.conversions} conversions and ${microsToDecimalString(e.spendMicros)} of spend both happened.`,
          likelyMechanism:
            "Observed. The traffic converts but the basket is too small to carry the acquisition cost. Either the order value has to rise, the click has to cost less, or these orders have to be worth more than the first purchase — a subscription or a repeat rate would change the arithmetic.",
          howToVerify:
            "Check whether these buyers return. If repeat purchase is real and measurable, the correct comparison is lifetime contribution, not first-order contribution, and this finding may not hold.",
          severity: "costly",
          confidence: confidenceFromClicks(e.clicks),
        },
        {
          action: `Raise average order value for ${name(e.entity)} (bundle, larger size, subscription) or lower what the click costs. If repeat purchase is real, measure it and re-run this against lifetime value instead.`,
          affects: ["landing_destination", "ad_group.max_bid", "ad.price_text"],
          expectedDirection:
            "Each order currently costs more than it returns. Only a larger basket, a cheaper click, or a measured repeat rate closes that.",
          risk: "Cutting the bid to close the gap may stop delivery entirely at this order value.",
          rollback: "No change made yet.",
          confidence: confidenceFromClicks(e.clicks),
        },
      );
    }

    // Paying more per click than a click can possibly be worth. Skipped when
    // it is true of every group — that is one account-level finding, reported
    // once above, not the same paragraph repeated per ad group.
    if (
      !breakEvenIsAccountWide &&
      breakEven !== null &&
      e.cpcMicros.measured &&
      e.cpcMicros.value > breakEven
    ) {
      const cpc = e.cpcMicros.value;
      const multiple = (cpc / breakEven).toFixed(1);
      push(
        {
          id: `cpc_above_break_even_${e.entity.id}`,
          entity: e.entity,
          symptom: `${name(e.entity)} is paying more for a click than a click can be worth.`,
          evidence: `Observed ${microsToDecimalString(cpc)} per click against a break-even of ${microsToDecimalString(breakEven)} — ${multiple}x. Break-even is your order value x margin x conversion rate, all three supplied by you.`,
          likelyMechanism:
            "Observed, not hypothesised: at these economics the arithmetic does not close. Either the order value, the margin or the site conversion rate has to rise, or clicks at this price cannot pay for themselves.",
          howToVerify:
            "Re-check the three inputs. If they are right, the gap is real and no bid change fixes it — only a higher order value or a better-converting page does.",
          severity: "costly",
          confidence: e.clicks >= 10 ? "actionable" : "signal_emerging",
        },
        {
          proposedFields: [
            {
              field: "ad_group.max_bid",
              current: null,
              currentNote: `This export reports what a click cost, not what you bid. Observed cost per click was ${microsToDecimalString(cpc)}.`,
              proposed: microsToDecimalString(breakEven),
              appliesIn: "ad_group_csv",
            },
          ],
          action:
            "Do not raise the bid. Either raise average order value (bundle, larger size, subscription), improve the landing page conversion rate, or accept this traffic as awareness spend with a different objective. Setting the bid to break-even turns this into a test: if it stops delivering at a price that can pay for itself, that is the answer.",
          affects: ["ad_group.max_bid", "campaign.bidding_type", "landing_destination"],
          expectedDirection:
            "Closing an arithmetic gap this size by bidding is not possible. The lever is on the business side.",
          risk: "Continuing at this cost per click spends the budget with no path to breaking even.",
          rollback: "No change made yet.",
          confidence: e.clicks >= 10 ? "actionable" : "signal_emerging",
        },
      );
    }

    // Below the account's own middle, on enough impressions to say so.
    if (
      medianCtr !== null &&
      e.ctr.measured &&
      e.clicks > 0 &&
      e.ctr.value < medianCtr / 2 &&
      totals.clicks >= MIN_CLICKS_TO_LEARN
    ) {
      push(
        {
          id: `below_account_ctr_${e.entity.id}`,
          entity: e.entity,
          symptom: `${name(e.entity)} is clicked less than half as often as the middle of your own account.`,
          evidence: `${(e.ctr.value * 100).toFixed(2)}% against an account median of ${(medianCtr * 100).toFixed(2)}% across ${comparable.length} groups over the same period. This is a comparison inside your account, not against an industry benchmark — no published benchmark exists for ChatGPT Ads.`,
          likelyMechanism:
            "Likely cause: this group's hints describe a moment the product fits less well than the others, or its copy is weaker. Same-period comparison rules out seasonality but not either of those.",
          howToVerify:
            "Compare its hints and copy against the best-performing group's, and change one of the two.",
          severity: "watch",
          confidence: confidenceFromClicks(e.clicks),
        },
        {
          action: `Rewrite the copy in ${name(e.entity)}, or narrow its context hints to the situation the product genuinely answers. Change one, not both, so the result is readable.`,
          affects: ["ad.title", "ad.body", "ad_group.context_hints"],
          expectedDirection:
            "Direction unknown. This is an experiment, and its purpose is to learn which of the two is responsible.",
          risk: "Changing both at once makes the result uninterpretable.",
          rollback: "Previous copy and hints are stored in this campaign version.",
          confidence: confidenceFromClicks(e.clicks),
        },
      );
    }

    // Working, and starved.
    if (
      !unmeasured &&
      e.conversions > 0 &&
      e.cpaMicros.measured &&
      breakEven !== null &&
      e.clicks >= MIN_CLICKS_TO_LEARN &&
      e.impressions < Math.max(...entities.map((x) => x.impressions))
    ) {
      push(
        {
          id: `working_but_limited_${e.entity.id}`,
          entity: e.entity,
          symptom: `${name(e.entity)} converts but is shown less than other groups.`,
          evidence: `${e.conversions} conversions from ${e.clicks} clicks at ${microsToDecimalString(e.cpaMicros.value)} each, on ${e.impressions} impressions.`,
          likelyMechanism:
            "Likely cause: the hints describe a narrower moment, so there is less inventory. Narrow and working is the best problem to have.",
          howToVerify:
            "Add one adjacent hint describing a neighbouring situation and watch whether impressions rise without cost per conversion rising.",
          severity: "opportunity",
          confidence: confidenceFromClicks(e.clicks),
        },
        {
          action: `Add one adjacent context hint to ${name(e.entity)}, or clone it into a new group so the proven one stays clean.`,
          affects: ["ad_group.context_hints"],
          expectedDirection:
            "More reach on a working promise. Whether the new hint converts as well is unknown until measured.",
          risk: "A broader hint can dilute a working group. Cloning avoids that at the cost of a second learning period.",
          rollback: "Remove the added hint; the original list is stored in this version.",
          confidence: confidenceFromClicks(e.clicks),
        },
      );
    }
  }

  return {
    granularity,
    scopeNote: SCOPE[granularity],
    periodDays: distinctDates(rows),
    totals,
    entities,
    diagnoses,
    recommendations,
  };
}

/**
 * Whether the file carried a conversion column at all.
 *
 * "No conversions" and "conversions were never measured" look identical in a
 * summed total and mean opposite things, so the distinction is made from the
 * headers rather than from the values.
 */
export function hasConversionColumn(headers: readonly string[]): boolean {
  const norm = headers.map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "_"),
  );
  return norm.includes("conversions") || norm.includes("conv");
}
