import { describe, expect, it } from "vitest";
import { normalizeStoredReport } from "./normalize";
import { scoreFromProbes } from "./score";

/** A report exactly as production stored it before the evidence gate. */
const LEGACY = {
  url: "https://www.dermasuri.com/",
  generatedAt: "2026-08-05T00:00:00.000Z",
  business: { companyName: "Dermasuri" },
  competitors: [{ name: "Wildpier Beauty", aiVisibility: 65 }],
  mentionRate: 63,
  probeCount: 8,
  probes: Array.from({ length: 8 }, (_, i) => ({
    query: `q${i}`,
    mentioned: i < 5,
    competitorsMentioned: i < 4 ? ["Wildpier Beauty"] : [],
    answerSnippet: "an answer",
  })),
  conversations: [{ query: "q0", mentioned: true, rank: "#3", competitorsMentioned: [], why: "x" }],
  intentClusters: [{ cluster: "Tanning prep", share: 30, sampleQuestions: [] }],
  score: {
    total: 61,
    aiVisibility: 63,
    conversationCoverage: 58,
    competitorShare: 52,
    brandRecall: 65,
    authority: 67,
  },
  roi: { potentialSearchesPerMonth: 145000, estimatedRevenueOpportunity: "$41,500" },
  adSimulations: [{ query: "q", scores: { visibility: 90 }, competitorAds: [{ competitor: "X" }] }],
} as unknown;

describe("legacy reports", () => {
  it("gives a legacy score the fields the current view reads", () => {
    const r = normalizeStoredReport(LEGACY);
    // The production crash was exactly this: fromSignals was undefined.
    expect(Array.isArray(r.score.fromSignals)).toBe(true);
    expect(typeof r.score.basis).toBe("string");
    expect(r.score).toHaveProperty("competitorPresence");
  });

  it("recomputes the score from the stored probes rather than trusting the old number", () => {
    const r = normalizeStoredReport(LEGACY);
    expect(r.score).toEqual(scoreFromProbes((LEGACY as { probes: never[] }).probes));
    // The stored 61 was partly built from invented signals; the recomputed
    // score comes only from measured ones.
    expect(r.score.total).not.toBe(61);
  });

  it("nulls the three signals nothing ever measured", () => {
    const r = normalizeStoredReport(LEGACY);
    expect(r.score.conversationCoverage).toBeNull();
    expect(r.score.brandRecall).toBeNull();
    expect(r.score.authority).toBeNull();
  });

  it("preserves the rest of the stored report untouched", () => {
    const r = normalizeStoredReport(LEGACY) as unknown as Record<string, unknown>;
    expect(r["url"]).toBe("https://www.dermasuri.com/");
    expect(r["mentionRate"]).toBe(63);
    // Stored history is a record of what was shown; we do not rewrite it.
    expect(r["roi"]).toBeDefined();
  });

  it("survives a report with no probes at all", () => {
    const r = normalizeStoredReport({ ...(LEGACY as object), probes: [] });
    expect(r.score.total).toBeNull();
    expect(r.score.fromSignals).toEqual([]);
  });

  it("survives a report missing probes entirely", () => {
    const { probes: _drop, ...noProbes } = LEGACY as { probes: unknown };
    expect(() => normalizeStoredReport(noProbes)).not.toThrow();
  });

  it("survives a report with no score object", () => {
    const { score: _drop, ...noScore } = LEGACY as { score: unknown };
    expect(normalizeStoredReport(noScore).score.fromSignals).toBeDefined();
  });
});

describe("current reports", () => {
  it("passes a post-gate report through unchanged", () => {
    const current = {
      probes: [],
      score: scoreFromProbes([]),
    } as unknown;
    expect(normalizeStoredReport(current)).toBe(current);
  });
});
