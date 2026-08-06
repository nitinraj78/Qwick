import { describe, expect, it } from "vitest";
import {
  MIN_CLICKS_TO_LEARN,
  hasRunAnything,
  observedConversionRate,
  observedCpcMicros,
  bidRange,
  breakEvenCpcMicros,
  deliveryRisk,
  planCampaign,
  serviceModel,
  weightedBidMicros,
  summarize,
  type CampaignHistory,
  type PlannerInput,
} from "./budget-planner";

const M = 1_000_000;

function input(over: Partial<PlannerInput> = {}): PlannerInput {
  return {
    budgetMicros: 50 * M,
    currency: "USD",
    maxBidMicros: null,
    hasActiveStandardConversionEvent: false,
    history: [],
    historyAnswered: true,
    measuredMentionRate: null,
    probeCount: 0,
    ...over,
  };
}

/** Dermasuri, as actually observed: 63% mention rate, no conversion source. */
const DERMASURI = input({
  measuredMentionRate: 63,
  probeCount: 8,
  hasActiveStandardConversionEvent: false,
  history: [
    {
      label: "Campaign 1 Test",
      objective: "clicks",
      spendMicros: 4655e4,
      impressions: null,
      clicks: 12,
      conversions: null,
    },
    {
      label: "Campaign 1 Test",
      objective: "clicks",
      spendMicros: 5369e4,
      impressions: null,
      clicks: 13,
      conversions: null,
    },
  ],
});

describe("conversions is a platform gate, not a preference", () => {
  it("rules out conversions with no active standard event", () => {
    const v = planCampaign(input({ hasActiveStandardConversionEvent: false }));
    expect(v.objective).not.toBe("conversions");
    expect(v.ruledOut.find((r) => r.objective === "conversions")?.reason).toMatch(
      /nothing for the campaign to optimise toward/,
    );
  });

  it("only picks conversions once an event exists AND past data shows a rate", () => {
    const withEvent = input({
      hasActiveStandardConversionEvent: true,
      measuredMentionRate: 63,
      probeCount: 8,
      history: [
        {
          label: "past",
          objective: "clicks",
          spendMicros: 200 * M,
          impressions: null,
          clicks: 100,
          conversions: 3,
        },
      ],
    });
    expect(planCampaign(withEvent).objective).toBe("conversions");
  });

  it("does not pick conversions on an event with no conversion history", () => {
    const v = planCampaign(
      input({ hasActiveStandardConversionEvent: true, measuredMentionRate: 63, probeCount: 8 }),
    );
    expect(v.objective).toBe("clicks");
  });

  it("warns that a conversion bid is a CPA bid, not a CPC one", () => {
    const v = planCampaign(
      input({
        hasActiveStandardConversionEvent: true,
        measuredMentionRate: 63,
        probeCount: 8,
        history: [
          {
            label: "p",
            objective: "clicks",
            spendMicros: 200 * M,
            impressions: null,
            clicks: 100,
            conversions: 3,
          },
        ],
      }),
    );
    expect(v.warnings.map((w) => w.code)).toContain("cpa_bid_semantics");
  });
});

describe("no history starts with awareness", () => {
  it("recommends reach when nothing has run and nothing is measured", () => {
    const v = planCampaign(input());
    expect(v.objective).toBe("impressions");
    expect(v.reasoning.join(" ")).toMatch(/honest starting point/);
  });

  it("recommends reach when nothing has run and the brand is barely named", () => {
    const v = planCampaign(input({ measuredMentionRate: 12, probeCount: 8 }));
    expect(v.objective).toBe("impressions");
  });

  it("skips awareness when the brand is already named often", () => {
    const v = planCampaign(input({ measuredMentionRate: 63, probeCount: 8 }));
    expect(v.objective).toBe("clicks");
    expect(v.ruledOut.find((r) => r.objective === "impressions")?.reason).toMatch(/63%/);
  });
});

describe("the Dermasuri case", () => {
  const v = planCampaign(DERMASURI);

  it("recommends clicks", () => {
    expect(v.objective).toBe("clicks");
  });

  it("rules out reach because the brand is already named", () => {
    expect(v.ruledOut.some((r) => r.objective === "impressions")).toBe(true);
  });

  it("rules out conversions because no event is configured", () => {
    expect(v.ruledOut.some((r) => r.objective === "conversions")).toBe(true);
  });

  it("sets the bid from the account's own observed cost per click", () => {
    // 46.55 + 53.69 = 100.24 over 25 clicks = 4.0096
    expect(v.bid.maxBidMicros).toBe(observedCpcMicros(DERMASURI.history));
    expect(v.bid.recommendedByQwick).toBe(true);
    expect(v.bid.rationale).toMatch(/Measured, not benchmarked/);
  });

  it("says plainly that $50 at that bid buys about 12 clicks", () => {
    expect(v.bid.estimatedUnits).toBe(12);
  });

  it("warns the budget is too small to learn anything", () => {
    const w = v.warnings.find((x) => x.code === "budget_too_small_to_learn");
    expect(w?.severity).toBe("high");
    expect(w?.message).toMatch(/cannot show which hint pulled/);
  });

  it("states its basis and disclaims benchmarks", () => {
    expect(v.basis).toMatch(/No industry benchmarks are used/);
  });
});

describe("bid sizing", () => {
  it("sizes a first bid backwards from the budget so the campaign can learn", () => {
    const v = planCampaign(input({ measuredMentionRate: 63, probeCount: 8 }));
    expect(v.bid.estimatedUnits).toBeGreaterThanOrEqual(MIN_CLICKS_TO_LEARN);
  });

  it("never recommends a bid above the learning default", () => {
    const v = planCampaign(
      input({ budgetMicros: 10_000 * M, measuredMentionRate: 63, probeCount: 8 }),
    );
    expect(v.bid.maxBidMicros).toBeLessThanOrEqual(1 * M);
  });

  it("respects a bid the user set rather than overruling it", () => {
    const v = planCampaign(input({ maxBidMicros: 4 * M, measuredMentionRate: 63, probeCount: 8 }));
    expect(v.bid.maxBidMicros).toBe(4 * M);
    expect(v.bid.recommendedByQwick).toBe(false);
    expect(v.bid.estimatedUnits).toBe(12);
  });

  it("flags a user bid far above what the account has actually paid", () => {
    const v = planCampaign({ ...DERMASURI, maxBidMicros: 12 * M });
    expect(v.warnings.map((w) => w.code)).toContain("bid_far_above_observed_cpc");
  });

  it("never divides by a zero bid", () => {
    const v = planCampaign(input({ maxBidMicros: 0 }));
    expect(v.bid.estimatedUnits).toBe(0);
  });
});

describe("reading the account's own history", () => {
  const h: CampaignHistory[] = [
    {
      label: "a",
      objective: "clicks",
      spendMicros: 100 * M,
      impressions: null,
      clicks: 50,
      conversions: 2,
    },
    {
      label: "b",
      objective: "clicks",
      spendMicros: 100 * M,
      impressions: null,
      clicks: 50,
      conversions: 0,
    },
  ];

  it("computes cost per click across campaigns, not per campaign", () => {
    expect(observedCpcMicros(h)).toBe(2 * M);
  });

  it("computes conversion rate across campaigns", () => {
    expect(observedConversionRate(h)).toBeCloseTo(0.02);
  });

  it("returns null rather than zero when there is nothing to read", () => {
    expect(observedCpcMicros([])).toBeNull();
    expect(observedConversionRate([])).toBeNull();
  });

  it("ignores campaigns that never spent", () => {
    expect(
      hasRunAnything([
        {
          label: "draft",
          objective: "clicks",
          spendMicros: 0,
          impressions: null,
          clicks: null,
          conversions: null,
        },
      ]),
    ).toBe(false);
  });
});

describe("thin measurement is disclosed", () => {
  it("warns when the mention rate rests on very few probes", () => {
    const v = planCampaign(input({ measuredMentionRate: 50, probeCount: 2 }));
    expect(v.warnings.map((w) => w.code)).toContain("thin_measurement");
  });
});

describe("summary line", () => {
  it("reads as a media buyer would write it", () => {
    expect(summarize(planCampaign(DERMASURI), "USD", 50 * M)).toMatch(
      /^Clicks · USD 50\.00 lifetime · max bid USD 4\.0[01] · approximately 12 clicks$/,
    );
  });
});

describe("an unanswered history question is not a 'no'", () => {
  it("blocks with a warning when history was never answered", () => {
    const v = planCampaign(
      input({ historyAnswered: false, measuredMentionRate: 63, probeCount: 8 }),
    );
    const w = v.warnings.find((x) => x.code === "history_unanswered");
    expect(w?.severity).toBe("blocking");
    expect(w?.message).toMatch(/read the max CPC on an existing ad group/);
  });

  it("says plainly that the bid is not based on the account", () => {
    const v = planCampaign(
      input({ historyAnswered: false, measuredMentionRate: 63, probeCount: 8 }),
    );
    expect(v.bid.rationale).toMatch(/NOT based on what this account pays/);
  });

  it("marks the basis as unknown rather than implying none", () => {
    const v = planCampaign(input({ historyAnswered: false }));
    expect(v.basis).toMatch(/UNKNOWN campaign history/);
  });

  it("does not warn once the question is answered", () => {
    const v = planCampaign(
      input({ historyAnswered: true, measuredMentionRate: 63, probeCount: 8 }),
    );
    expect(v.warnings.map((w) => w.code)).not.toContain("history_unanswered");
  });
});

describe("bidding on value, not on budget", () => {
  const M2 = 1_000_000;

  it("computes break-even from AOV, margin and conversion rate", () => {
    // $20 order, 40% margin, 3% conversion = $20 * 0.4 * 0.03 = $0.24
    expect(
      breakEvenCpcMicros({
        averageOrderValueMicros: 20 * M2,
        grossMarginBps: 4000,
        conversionRate: 0.03,
      }),
    ).toBe(240_000);
  });

  it("refuses to compute one from a missing input rather than guessing", () => {
    expect(
      breakEvenCpcMicros({
        averageOrderValueMicros: 20 * M2,
        grossMarginBps: 4000,
        conversionRate: null,
      }),
    ).toBeNull();
    expect(
      breakEvenCpcMicros({
        averageOrderValueMicros: null,
        grossMarginBps: 4000,
        conversionRate: 0.03,
      }),
    ).toBeNull();
  });

  it("blocks a bid that loses money on every order", () => {
    const v = planCampaign(
      input({
        maxBidMicros: 4 * M2,
        measuredMentionRate: 63,
        probeCount: 8,
        economics: { averageOrderValueMicros: 20 * M2, grossMarginBps: 4000, conversionRate: 0.03 },
      }),
    );
    const w = v.warnings.find((x) => x.code === "bid_above_break_even");
    expect(w?.severity).toBe("blocking");
    expect(w?.message).toMatch(/loses money/);
  });

  it("says plainly when no value-based bid is possible", () => {
    const v = planCampaign(input({ measuredMentionRate: 63, probeCount: 8 }));
    expect(v.warnings.map((w) => w.code)).toContain("no_value_based_bid");
  });

  it("blocks a bid far below what the category is known to cost", () => {
    // The exact defect: $1.00 proposed against a live $4.00 max CPC.
    const v = planCampaign(
      input({
        maxBidMicros: 1 * M2,
        knownMarketBidMicros: 4 * M2,
        measuredMentionRate: 63,
        probeCount: 8,
      }),
    );
    const w = v.warnings.find((x) => x.code === "bid_may_not_serve");
    expect(w?.severity).toBe("blocking");
    expect(w?.message).toMatch(/no impressions at all/);
  });

  it("does not cry wolf when the bid is competitive", () => {
    const v = planCampaign(
      input({
        maxBidMicros: 3 * M2,
        knownMarketBidMicros: 4 * M2,
        measuredMentionRate: 63,
        probeCount: 8,
      }),
    );
    expect(v.warnings.map((w) => w.code)).not.toContain("bid_may_not_serve");
  });

  it("stays silent on delivery when nothing is known about the market", () => {
    expect(deliveryRisk(1 * M2, null)).toBe("unknown");
    const v = planCampaign(input({ maxBidMicros: 1 * M2, measuredMentionRate: 63, probeCount: 8 }));
    expect(v.warnings.map((w) => w.code)).not.toContain("bid_may_not_serve");
  });

  it("always flags a flat bid across stages", () => {
    expect(planCampaign(input()).warnings.map((w) => w.code)).toContain("flat_bid_across_stages");
  });

  it("weights bottom-of-funnel higher than top", () => {
    expect(weightedBidMicros(2 * M2, "Decision")).toBeGreaterThan(
      weightedBidMicros(2 * M2, "Awareness"),
    );
    expect(weightedBidMicros(2 * M2, "Compare")).toBe(2 * M2);
  });

  it("never weights a bid below the platform minimum", () => {
    expect(weightedBidMicros(1, "Awareness")).toBeGreaterThanOrEqual(1);
  });

  it("treats an unknown stage as neutral rather than throwing", () => {
    expect(weightedBidMicros(2 * M2, "Retention")).toBe(2 * M2);
  });
});

describe("a bid is a range, not a number", () => {
  const M3 = 1_000_000;

  it("widens the band when the account has no cost-per-click evidence", () => {
    const withEvidence = bidRange(50 * M3, 2 * M3, true);
    const without = bidRange(50 * M3, 2 * M3, false);
    const spreadWith = withEvidence.highMicros - withEvidence.lowMicros;
    const spreadWithout = without.highMicros - without.lowMicros;
    expect(spreadWithout).toBeGreaterThan(spreadWith);
  });

  it("says why the band is wide rather than hiding it", () => {
    expect(bidRange(50 * M3, 2 * M3, false).note).toMatch(/wide on purpose/);
    expect(bidRange(50 * M3, 2 * M3, false).note).toMatch(/buys information, not orders/);
  });

  it("gives fewer clicks at the expensive end, more at the cheap end", () => {
    const r = bidRange(50 * M3, 2 * M3, true);
    expect(r.unitsAtLow).toBeLessThan(r.unitsAtHigh);
  });

  it("brackets the likely bid", () => {
    const r = bidRange(50 * M3, 2 * M3, true);
    expect(r.lowMicros).toBeLessThan(r.likelyMicros);
    expect(r.highMicros).toBeGreaterThan(r.likelyMicros);
  });

  it("never proposes a bid below the platform minimum", () => {
    expect(bidRange(50 * M3, 1, false).lowMicros).toBeGreaterThanOrEqual(1);
  });

  it("shows the Dermasuri case honestly", () => {
    // $50 at a $4 centre: roughly 8 to 20 clicks, not "about 50".
    const r = bidRange(50 * M3, 4 * M3, true);
    expect(r.unitsAtLow).toBeLessThanOrEqual(10);
    expect(r.unitsAtHigh).toBeLessThanOrEqual(25);
  });
});

describe("telling a client not to hire you", () => {
  const M3 = 1_000_000;
  const FEE = 1200 * M3;

  it("refuses the retainer when it costs more than the media", () => {
    const s = serviceModel(50 * M3, FEE);
    expect(s.recommendation).toBe("self_serve");
    expect(s.reasoning).toMatch(/24\.0x the media budget/);
    expect(s.reasoning).toMatch(/not a service, it is an overhead/);
  });

  it("still says self-serve when the fee is a large share of spend", () => {
    const s = serviceModel(2000 * M3, FEE);
    expect(s.recommendation).toBe("self_serve");
    expect(s.reasoning).toMatch(/60% of total spend/);
  });

  it("recommends management once the fee is a modest share", () => {
    const s = serviceModel(10000 * M3, FEE);
    expect(s.recommendation).toBe("managed");
    expect(s.reasoning).toMatch(/12% of spend/);
    expect(s.reasoning).toMatch(/not uploading files/);
  });

  it("handles a zero budget without dividing by it", () => {
    const s = serviceModel(0, FEE);
    expect(s.feeToMediaRatio).toBeNull();
    expect(s.recommendation).toBe("self_serve");
  });

  it("reports the ratio so the client can check the arithmetic", () => {
    expect(serviceModel(100 * M3, FEE).feeToMediaRatio).toBe(12);
  });
});
