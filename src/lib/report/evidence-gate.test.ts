import { describe, expect, it } from "vitest";
import type { LiveProbe } from "@/lib/report-types";
import {
  MIN_PROBES_FOR_A_RATE,
  UNMEASURABLE,
  aiVisibility,
  competitorPresence,
  compositeScore,
  gateAgent,
  probedQuestionsOnly,
  summarizeProbes,
  valueOrNull,
  zeroClickSignals,
} from "./evidence-gate";

function probe(over: Partial<LiveProbe> = {}): LiveProbe {
  return {
    query: "best exfoliating mitt",
    mentioned: false,
    competitorsMentioned: [],
    answerSnippet: "some answer text",
    ...over,
  };
}

/** n probes, the first `hits` of which mention the brand. */
function probes(n: number, hits = 0, competitorHits = 0): LiveProbe[] {
  return Array.from({ length: n }, (_, i) =>
    probe({
      query: `q${i}`,
      mentioned: i < hits,
      competitorsMentioned: i < competitorHits ? ["Wildpier Beauty"] : [],
    }),
  );
}

describe("what the probes genuinely support", () => {
  it("measures AI visibility as brand hits over answered probes", () => {
    const m = aiVisibility(summarizeProbes(probes(8, 5)));
    expect(m.measured).toBe(true);
    expect(valueOrNull(m)).toBe(63);
  });

  it("states the basis in terms a user can check", () => {
    const m = aiVisibility(summarizeProbes(probes(8, 5)));
    expect(m.measured && m.basis).toMatch(/named in 5 of 8 live answers/);
  });

  it("ignores probes that returned nothing, rather than scoring them as misses", () => {
    const mixed = [...probes(6, 3), probe({ answerSnippet: "" }), probe({ answerSnippet: "  " })];
    const evidence = summarizeProbes(mixed);
    expect(evidence.answered).toHaveLength(6);
    // 3 of 6, not 3 of 8.
    expect(valueOrNull(aiVisibility(evidence))).toBe(50);
  });

  it("measures competitor presence from the same answers", () => {
    expect(valueOrNull(competitorPresence(summarizeProbes(probes(8, 2, 6))))).toBe(75);
  });
});

describe("small samples are refused, not rounded", () => {
  it("refuses a rate below the minimum sample", () => {
    const m = aiVisibility(summarizeProbes(probes(MIN_PROBES_FOR_A_RATE - 1, 1)));
    expect(m.measured).toBe(false);
    expect(m.measured === false && m.reason).toMatch(/noise, not a measurement/);
  });

  it("accepts a rate at exactly the minimum", () => {
    expect(aiVisibility(summarizeProbes(probes(MIN_PROBES_FOR_A_RATE, 1))).measured).toBe(true);
  });

  it("refuses when every probe failed", () => {
    const dead = Array.from({ length: 8 }, () => probe({ answerSnippet: "" }));
    const m = aiVisibility(summarizeProbes(dead));
    expect(m.measured).toBe(false);
    expect(m.measured === false && m.reason).toMatch(/No probe returned an answer/);
  });

  it("does not report 0% when the truth is 'unknown'", () => {
    // The old pipeline computed 0 for an empty sample, which reads as a
    // measured zero rather than an absence of measurement.
    expect(valueOrNull(aiVisibility(summarizeProbes([])))).toBeNull();
  });
});

describe("signals nothing measures", () => {
  const signals = zeroClickSignals(summarizeProbes(probes(8, 5, 4)));

  it("keeps the two that are derivable from probes", () => {
    expect(signals.aiVisibility.measured).toBe(true);
    expect(signals.competitorPresence.measured).toBe(true);
  });

  it.each(["conversationCoverage", "brandRecall", "authority"] as const)(
    "refuses %s and says why",
    (key) => {
      const s = signals[key];
      expect(s.measured).toBe(false);
      expect(s.measured === false && s.reason.length).toBeGreaterThan(30);
    },
  );
});

describe("composite score", () => {
  it("is built only from measured signals and says how many", () => {
    const c = compositeScore(summarizeProbes(probes(8, 5, 4)));
    expect(c.measured).toBe(true);
    if (!c.measured) return;
    expect(c.value.fromSignals).toEqual(["aiVisibility", "competitorPresence"]);
    expect(c.value.ofTotalSignals).toBe(5);
    expect(c.basis).toMatch(/2 of 5 signals/);
  });

  it("treats competitors dominating the answers as bad, not good", () => {
    const brandStrong = compositeScore(summarizeProbes(probes(8, 8, 0)));
    const brandWeak = compositeScore(summarizeProbes(probes(8, 0, 8)));
    expect(valueOrNull(brandStrong)?.score).toBeGreaterThan(valueOrNull(brandWeak)!.score);
  });

  it("computes the arithmetic it claims", () => {
    // 5/8 mentioned = 63; competitors in 4/8 = 50, inverted to 50.
    const c = compositeScore(summarizeProbes(probes(8, 5, 4)));
    expect(valueOrNull(c)?.score).toBe(Math.round((63 + 50) / 2));
  });

  it("refuses entirely when nothing was measured", () => {
    const c = compositeScore(summarizeProbes([]));
    expect(c.measured).toBe(false);
    expect(c.measured === false && c.reason).toMatch(/no score to show/);
  });
});

describe("agent gating", () => {
  const good = { evidence: summarizeProbes(probes(8, 5, 4)), stageProduced: true };

  it("permanently blocks the ROI engine", () => {
    const gate = gateAgent("roi", good);
    expect(gate.run).toBe(false);
    expect(gate.run === false && gate.reason).toBe(UNMEASURABLE.roi);
  });

  it("blocks ROI even when everything else is healthy", () => {
    // The point of the rule: ROI is not gated on probe count, it is gated on
    // Qwick never having measured volume, CTR, conversion rate or AOV.
    expect(gateAgent("roi", { ...good, stageProduced: true }).run).toBe(false);
  });

  it("tells the user which input would unlock ROI", () => {
    const gate = gateAgent("roi", good);
    expect(gate.run === false && gate.reason).toMatch(/Connect analytics and order data/);
  });

  it("runs agents whose stage produced a result", () => {
    expect(gateAgent("business", good).run).toBe(true);
    expect(gateAgent("opportunities", good).run).toBe(true);
  });

  it("blocks any agent whose stage produced nothing", () => {
    const gate = gateAgent("business", { ...good, stageProduced: false });
    expect(gate.run).toBe(false);
    expect(gate.run === false && gate.reason).toMatch(/did not return a result/);
  });

  it("blocks the score when no signal is measurable", () => {
    expect(gateAgent("score", { evidence: summarizeProbes([]), stageProduced: true }).run).toBe(
      false,
    );
  });

  it("blocks conversation and ads-readiness on a thin sample", () => {
    const thin = { evidence: summarizeProbes(probes(2, 1)), stageProduced: true };
    expect(gateAgent("conversations", thin).run).toBe(false);
    expect(gateAgent("adsReadiness", thin).run).toBe(false);
  });
});

describe("unprobed questions are dropped, not rendered as measurements", () => {
  const live = [probe({ query: "asked one" }), probe({ query: "asked two" })];

  it("keeps only rows that were actually probed", () => {
    const rows = [
      { query: "asked one" },
      { query: "asked two" },
      { query: "never asked" },
      { query: "also never asked" },
    ];
    const { kept, droppedCount } = probedQuestionsOnly(rows, live);
    expect(kept.map((k) => k.query)).toEqual(["asked one", "asked two"]);
    expect(droppedCount).toBe(2);
  });

  it("matches case- and whitespace-insensitively", () => {
    const { kept } = probedQuestionsOnly([{ query: "  ASKED ONE " }], live);
    expect(kept).toHaveLength(1);
  });

  it("drops everything when nothing was probed", () => {
    const { kept, droppedCount } = probedQuestionsOnly([{ query: "a" }, { query: "b" }], []);
    expect(kept).toEqual([]);
    expect(droppedCount).toBe(2);
  });

  it("reproduces the production defect it exists to prevent", () => {
    // Live report showed 12 conversation rows against 8 probes, all styled
    // identically. Four were pure assertion.
    const twelve = Array.from({ length: 12 }, (_, i) => ({ query: `q${i}` }));
    const eight = probes(8).map((p, i) => ({ ...p, query: `q${i}` }));
    const { kept, droppedCount } = probedQuestionsOnly(twelve, eight);
    expect(kept).toHaveLength(8);
    expect(droppedCount).toBe(4);
  });
});

describe("every refusal reason is user-facing copy", () => {
  it.each(Object.entries(UNMEASURABLE))("%s reads as an explanation", (_key, reason) => {
    expect(reason.length).toBeGreaterThan(40);
    expect(reason.trim()).toBe(reason);
    expect(reason).toMatch(/[.]$/);
  });
});
