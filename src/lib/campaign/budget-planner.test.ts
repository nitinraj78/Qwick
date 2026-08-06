import { describe, expect, it } from "vitest";
import {
  MIN_CLICKS_TO_LEARN,
  hasRunAnything,
  observedConversionRate,
  observedCpcMicros,
  planCampaign,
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
