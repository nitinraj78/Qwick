import { describe, expect, it } from "vitest";
import {
  MAX_STEP_CHANGE_PCT,
  MIN_STAGE_BUDGET_SHARE_PCT,
  optimize,
  purposeOfAdGroup,
} from "./optimize";
import { measured, notMeasured } from "@/lib/report/evidence-gate";
import type { EntityMetrics } from "./diagnose";

const DERMASURI = {
  averageOrderValueMicros: 20_000_000,
  grossMarginBps: 4_000,
  conversionRate: 0.03,
};

/** Contribution per order at those economics: $8.00. Break-even click: $0.24. */

function entity(p: {
  id: string;
  label: string;
  clicks: number;
  impressions?: number;
  spendMicros: number;
  conversions?: number;
  unmeasured?: boolean;
}): EntityMetrics {
  const clicks = p.clicks;
  const conversions = p.conversions ?? 0;
  return {
    entity: { level: "ad_group", id: p.id, label: p.label },
    impressions: p.impressions ?? 10_000,
    clicks,
    spendMicros: p.spendMicros,
    conversions,
    revenueMicros: 0,
    conversionsUnmeasured: p.unmeasured ?? false,
    platformStatuses: [],
    ctr: measured(clicks / (p.impressions ?? 10_000), "test"),
    cpcMicros:
      clicks > 0 ? measured(Math.round(p.spendMicros / clicks), "test") : notMeasured("no clicks"),
    conversionRate: measured(conversions / Math.max(1, clicks), "test"),
    cpaMicros:
      conversions > 0
        ? measured(Math.round(p.spendMicros / conversions), "test")
        : notMeasured("none"),
    roas: notMeasured("no revenue column"),
    confidence: "actionable",
  };
}

describe("purposeOfAdGroup", () => {
  it("reads Qwick's own naming convention", () => {
    expect(purposeOfAdGroup("Decision | Where to buy")).toBe("Decision");
    expect(purposeOfAdGroup("Awareness|KP on arms")).toBe("Awareness");
  });

  it("falls back to reading the name as a customer question", () => {
    expect(purposeOfAdGroup("where can I buy a keratosis mitt")).toBe("Decision");
    expect(purposeOfAdGroup("mitt vs scrub")).toBe("Compare");
  });

  it("returns null rather than guessing at an unlabelled group", () => {
    expect(purposeOfAdGroup("Group 1")).toBeNull();
    expect(purposeOfAdGroup(null)).toBeNull();
  });
});

describe("the bid a group has earned", () => {
  it("prices a converting group from its own results, with no stage weight", () => {
    // 200 clicks, 10 conversions = 5% x $8 contribution = $0.40 a click.
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 80_000_000,
          conversions: 10,
        }),
      ],
      economics: DERMASURI,
    });
    const b = plan.bids[0]!;
    expect(b.basis).toBe("measured_here");
    expect(b.reason).toMatch(/no stage assumption is needed/i);
    // $0.40 target, but capped 35% down from the observed $0.40 cost... observed
    // is exactly 0.40 here, so no step limit applies.
    expect(b.proposedBidMicros).toBe(400_000);
  });

  it("lets a thin group borrow its own stage, and says it borrowed", () => {
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 80_000_000,
          conversions: 10,
        }),
        entity({
          id: "ag_2",
          label: "Decision | In stock near me",
          clicks: 8,
          spendMicros: 32_000_000,
        }),
      ],
      economics: DERMASURI,
    });
    const thin = plan.bids.find((b) => b.entity.id === "ag_2")!;
    expect(thin.basis).toBe("measured_at_stage");
    expect(thin.reason).toMatch(/borrowed from the stage, not measured here/i);
  });

  it("does not let an awareness group borrow a decision group's value", () => {
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 80_000_000,
          conversions: 10,
        }),
        entity({ id: "ag_2", label: "Awareness | Rough skin", clicks: 8, spendMicros: 32_000_000 }),
      ],
      economics: DERMASURI,
    });
    expect(plan.bids.find((b) => b.entity.id === "ag_2")!.basis).toBe("break_even_stage_weighted");
  });
});

describe("funnel weighting when nothing has converted", () => {
  const plan = optimize({
    entities: [
      entity({ id: "ag_1", label: "Awareness | Rough skin", clicks: 40, spendMicros: 160_000_000 }),
      entity({
        id: "ag_2",
        label: "Decision | Where to buy",
        clicks: 40,
        spendMicros: 160_000_000,
      }),
    ],
    economics: DERMASURI,
  });

  it("bids less on awareness than on buying intent", () => {
    const aware = plan.bids.find((b) => b.entity.id === "ag_1")!.proposedBidMicros;
    const decide = plan.bids.find((b) => b.entity.id === "ag_2")!.proposedBidMicros;
    expect(aware).toBeLessThan(decide);
  });

  it("calls the weighting an assumption, not a measurement", () => {
    const b = plan.bids.find((b) => b.entity.id === "ag_1")!;
    expect(b.reason).toMatch(/declared assumption/i);
    expect(b.reason).toMatch(/not a measurement/i);
    expect(b.reason).toMatch(/replaced the moment this group converts/i);
  });

  it("gives an unlabelled group unweighted break-even and asks for a name", () => {
    const p = optimize({
      entities: [entity({ id: "ag_x", label: "Group 1", clicks: 40, spendMicros: 160_000_000 })],
      economics: DERMASURI,
    });
    expect(p.bids[0]!.reason).toMatch(/does not say where in the funnel/i);
  });
});

describe("safeguards", () => {
  const overpaying = optimize({
    entities: [
      entity({ id: "ag_1", label: "Awareness | Rough skin", clicks: 58, spendMicros: 232_000_000 }),
      entity({
        id: "ag_2",
        label: "Decision | Where to buy",
        clicks: 58,
        spendMicros: 232_000_000,
      }),
    ],
    economics: DERMASURI,
  });

  it("cuts straight to the target when the overpay is more than threefold", () => {
    // Observed 4.00 against an awareness target of 0.12 -- a 33x overpay.
    // Stepping 35% at a time would take seven rounds and spend the whole way.
    const b = overpaying.bids.find((x) => x.entity.id === "ag_1")!;
    expect(b.stepLimited).toBe(false);
    expect(b.proposedBidMicros).toBe(120_000);
    expect(b.reason).toMatch(/goes straight to the target rather than stepping/i);
    expect(b.reason).toMatch(/reversible/i);
  });

  it("keeps the funnel ordering that the old flat step limit destroyed", () => {
    const aware = overpaying.bids.find((x) => x.entity.id === "ag_1")!.proposedBidMicros;
    const decide = overpaying.bids.find((x) => x.entity.id === "ag_2")!.proposedBidMicros;
    expect(aware).toBe(120_000);
    expect(decide).toBe(360_000);
    expect(aware).toBeLessThan(decide);
  });

  it("warns that a cut this deep may stop delivery altogether", () => {
    expect(overpaying.bids[0]!.delivery).toBe("may_not_serve");
    expect(overpaying.notes.join(" ")).toMatch(/may stop it serving/i);
  });

  it("still caps a raise, because bidding more spends money immediately", () => {
    // 200 clicks at 0.05 with 20 conversions: worth 0.80 a click, currently
    // paying 0.05. A 16x raise is capped to +35%.
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 10_000_000,
          conversions: 20,
        }),
      ],
      economics: DERMASURI,
    });
    const b = plan.bids[0]!;
    expect(b.direction).toBe("up");
    expect(b.stepLimited).toBe(true);
    expect(b.proposedBidMicros).toBe(Math.round(50_000 * (1 + MAX_STEP_CHANGE_PCT / 100)));
    expect(b.reason).toMatch(/qwick's own limit, not a platform rule/i);
  });

  it("steps a shallow cut rather than jumping", () => {
    // 200 clicks, 5 conversions => 2.5% x 8.00 = 0.20 a click, paying 0.25.
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 50_000_000,
          conversions: 5,
        }),
      ],
      economics: DERMASURI,
    });
    const b = plan.bids[0]!;
    expect(b.direction).toBe("down");
    expect(b.proposedBidMicros).toBe(200_000);
    expect(b.reason).not.toMatch(/goes straight to the target/i);
  });

  it("refuses to propose any bid without the client's economics", () => {
    const plan = optimize({
      entities: [
        entity({ id: "ag_1", label: "Decision | Buy", clicks: 100, spendMicros: 100_000_000 }),
      ],
    });
    expect(plan.bids[0]!.basis).toBe("no_basis");
    expect(plan.bids[0]!.proposedBidMicros).toBe(0);
    expect(plan.needsInput.join(" ")).toMatch(/average order value/i);
  });
});

describe("budget across the funnel", () => {
  it("moves money toward the stage that returned money", () => {
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Awareness | Rough skin",
          clicks: 200,
          spendMicros: 400_000_000,
        }),
        entity({
          id: "ag_2",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 400_000_000,
          conversions: 12,
        }),
      ],
      economics: DERMASURI,
    });
    const aware = plan.stages.find((s) => s.purpose === "Awareness")!;
    const decide = plan.stages.find((s) => s.purpose === "Decision")!;
    expect(aware.currentSharePct).toBe(50);
    expect(decide.proposedSharePct).toBeGreaterThan(aware.proposedSharePct);
  });

  it("never cuts a stage to zero, so it keeps producing information", () => {
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Awareness | Rough skin",
          clicks: 200,
          spendMicros: 400_000_000,
        }),
        entity({
          id: "ag_2",
          label: "Decision | Where to buy",
          clicks: 200,
          spendMicros: 400_000_000,
          conversions: 12,
        }),
      ],
      economics: DERMASURI,
    });
    for (const s of plan.stages) {
      expect(s.proposedSharePct).toBeGreaterThanOrEqual(MIN_STAGE_BUDGET_SHARE_PCT);
    }
  });

  it("calls a split with no conversions behind it a learning plan", () => {
    const plan = optimize({
      entities: [
        entity({
          id: "ag_1",
          label: "Awareness | Rough skin",
          clicks: 40,
          spendMicros: 160_000_000,
        }),
        entity({
          id: "ag_2",
          label: "Decision | Where to buy",
          clicks: 40,
          spendMicros: 160_000_000,
        }),
      ],
      economics: DERMASURI,
    });
    expect(plan.notes.join(" ")).toMatch(/learning plan, not a performance plan/i);
    expect(plan.stages.find((s) => s.purpose === "Decision")!.proposedSharePct).toBeGreaterThan(
      plan.stages.find((s) => s.purpose === "Awareness")!.proposedSharePct,
    );
  });
});

describe("experiments", () => {
  const plan = optimize({
    entities: [
      entity({ id: "ag_1", label: "Awareness | Rough skin", clicks: 58, spendMicros: 232_000_000 }),
      entity({
        id: "ag_2",
        label: "Decision | Where to buy",
        clicks: 58,
        spendMicros: 232_000_000,
      }),
    ],
    economics: DERMASURI,
  });

  it("changes exactly one variable", () => {
    for (const e of plan.experiments) expect(e.variable).toBe("max_bid");
  });

  it("carries a stop rule and a minimum sample", () => {
    for (const e of plan.experiments) {
      expect(e.minimumClicks).toBeGreaterThanOrEqual(30);
      expect(e.stopRule).toMatch(/change nothing else/i);
    }
  });

  it("says to watch delivery first when the bid goes down", () => {
    const down = plan.experiments.find((e) => e.change.includes("->"))!;
    expect(down.successMetric).toMatch(/impressions/i);
  });

  it("warns against running everything at once", () => {
    expect(plan.notes.join(" ")).toMatch(/one at a time/i);
  });
});

describe("hints", () => {
  it("flags thin hint coverage without inventing the missing hints", () => {
    const plan = optimize({
      entities: [
        entity({ id: "ag_1", label: "Decision | Buy", clicks: 100, spendMicros: 100_000_000 }),
      ],
      economics: DERMASURI,
      hintCounts: { ag_1: 1 },
    });
    const msg = plan.needsInput.join(" ");
    expect(msg).toMatch(/fewer than 3 context hints/i);
    expect(msg).toMatch(/will not invent/i);
  });

  it("says nothing when coverage is adequate", () => {
    const plan = optimize({
      entities: [
        entity({ id: "ag_1", label: "Decision | Buy", clicks: 100, spendMicros: 100_000_000 }),
      ],
      economics: DERMASURI,
      hintCounts: { ag_1: 4 },
    });
    expect(plan.needsInput.join(" ")).not.toMatch(/context hints/i);
  });
});
