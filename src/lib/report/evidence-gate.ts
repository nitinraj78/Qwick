/**
 * Evidence gate.
 *
 * One rule, enforced in one place: a number reaches the screen only if
 * something measured it. Everything else renders as "not enough data" with the
 * reason attached.
 *
 * This exists because the opposite rule was load-bearing in the original
 * pipeline. `BASE_SYSTEM` ended with "Never leave arrays empty", and the Zod
 * schemas made every field required, so the model had no legal way to say "I
 * don't know". It answered with invented precision instead: competitor
 * visibility scores nobody measured, intent-cluster percentages summing to
 * 100, monthly search volumes, and a revenue figure.
 *
 * The only genuine measurement in the system is the live probe: N neutral
 * category questions sent to a model with no brand context, whose answers are
 * then string-matched for the brand and each competitor. Everything derivable
 * from that is real. Everything else is not, and says so.
 */

import type { LiveProbe } from "@/lib/report-types";

/** Why a value is absent. Rendered to the user verbatim. */
export type NotMeasuredReason = string;

export type Measured<T> =
  { measured: true; value: T; basis: string } | { measured: false; reason: NotMeasuredReason };

export function measured<T>(value: T, basis: string): Measured<T> {
  return { measured: true, value, basis };
}

export function notMeasured<T>(reason: NotMeasuredReason): Measured<T> {
  return { measured: false, reason };
}

export function valueOrNull<T>(m: Measured<T>): T | null {
  return m.measured ? m.value : null;
}

/**
 * Below this many usable probe answers, a rate is noise dressed as a
 * percentage. Master Instructions §11.2: do not declare a winner from a tiny
 * sample.
 */
export const MIN_PROBES_FOR_A_RATE = 5;

export type ProbeEvidence = {
  /** Probes that actually returned text. A failed probe is not a data point. */
  answered: LiveProbe[];
  total: number;
};

export function summarizeProbes(probes: readonly LiveProbe[]): ProbeEvidence {
  return {
    answered: probes.filter((p) => p.answerSnippet.trim().length > 0),
    total: probes.length,
  };
}

function insufficient(evidence: ProbeEvidence): NotMeasuredReason | null {
  if (evidence.answered.length === 0) {
    return "No probe returned an answer, so nothing was measured.";
  }
  if (evidence.answered.length < MIN_PROBES_FOR_A_RATE) {
    return `Only ${evidence.answered.length} probe${
      evidence.answered.length === 1 ? "" : "s"
    } returned an answer. A rate from fewer than ${MIN_PROBES_FOR_A_RATE} is noise, not a measurement.`;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * What the probes genuinely support
 * ------------------------------------------------------------------ */

/** Share of answered probes in which the brand was named. Real measurement. */
export function aiVisibility(evidence: ProbeEvidence): Measured<number> {
  const blocked = insufficient(evidence);
  if (blocked) return notMeasured(blocked);
  const hits = evidence.answered.filter((p) => p.mentioned).length;
  const pct = Math.round((hits / evidence.answered.length) * 100);
  return measured(
    pct,
    `Brand named in ${hits} of ${evidence.answered.length} live answers to neutral category questions.`,
  );
}

/**
 * Share of answered probes in which at least one known competitor was named.
 * Also a real measurement — the same answers, matched against the competitor
 * list rather than the brand.
 */
export function competitorPresence(evidence: ProbeEvidence): Measured<number> {
  const blocked = insufficient(evidence);
  if (blocked) return notMeasured(blocked);
  const hits = evidence.answered.filter((p) => p.competitorsMentioned.length > 0).length;
  const pct = Math.round((hits / evidence.answered.length) * 100);
  return measured(
    pct,
    `A named competitor appeared in ${hits} of ${evidence.answered.length} live answers.`,
  );
}

/**
 * Every sub-metric the original Zero Click Score claimed, with an explicit
 * verdict on each. The three that cannot be derived from a probe are the three
 * the model was previously inventing.
 */
export function zeroClickSignals(evidence: ProbeEvidence): {
  aiVisibility: Measured<number>;
  competitorPresence: Measured<number>;
  conversationCoverage: Measured<number>;
  brandRecall: Measured<number>;
  authority: Measured<number>;
} {
  return {
    aiVisibility: aiVisibility(evidence),
    competitorPresence: competitorPresence(evidence),
    conversationCoverage: notMeasured(
      "Coverage needs a defined universe of category conversations to measure against. Qwick samples questions; it does not observe the population.",
    ),
    brandRecall: notMeasured(
      "Recall needs unprompted brand mentions tracked over time. A single point-in-time probe cannot distinguish recall from a lucky answer.",
    ),
    authority: notMeasured(
      "Authority needs citation or link evidence Qwick does not collect. There is no measurement behind this number.",
    ),
  };
}

export type CompositeScore = Measured<{
  score: number;
  fromSignals: string[];
  ofTotalSignals: number;
}>;

/**
 * A composite built only from measured signals, always carrying how many of
 * the five it actually used. A score that silently averages three invented
 * numbers with two real ones is worse than no score, because it looks like the
 * same kind of thing.
 */
export function compositeScore(evidence: ProbeEvidence): CompositeScore {
  const signals = zeroClickSignals(evidence);
  const entries = Object.entries(signals) as [string, Measured<number>][];
  const usable = entries.filter(([, m]) => m.measured) as [
    string,
    { measured: true; value: number; basis: string },
  ][];

  if (usable.length === 0) {
    return notMeasured(
      "No signal in this score has a measurement behind it, so there is no score to show.",
    );
  }

  // Competitor presence is inverted: competitors dominating the answers is bad
  // for this brand, so a high presence must lower the score, not raise it.
  const contributions = usable.map(([key, m]) =>
    key === "competitorPresence" ? 100 - m.value : m.value,
  );
  const score = Math.round(contributions.reduce((a, b) => a + b, 0) / contributions.length);

  return measured(
    { score, fromSignals: usable.map(([key]) => key), ofTotalSignals: entries.length },
    `Computed from ${usable.length} of ${entries.length} signals that have a measurement behind them. The other ${
      entries.length - usable.length
    } are not shown rather than guessed.`,
  );
}

/* ------------------------------------------------------------------ *
 * Things nothing in the system measures
 * ------------------------------------------------------------------ */

/**
 * Named so it is obvious at the call site why a panel is dark. Each reason is
 * user-facing copy, and each names the input that would actually unlock it —
 * a blocked panel should teach the user what to go and get.
 */
export const UNMEASURABLE = {
  roi: "Qwick has no measurement of category search volume, click-through rate, conversion rate or average order value for this business. Every number in a projection built on those would be invented. Connect analytics and order data to unlock this.",
  competitorAiVisibility:
    "Probes measure this brand's presence, not each competitor's. Scoring a competitor would require running a separate probe set per competitor, which has not been run.",
  intentClusterShare:
    "Cluster share needs observed question volume. Qwick clusters the questions it has; it does not know how often each is asked.",
  conversationRank:
    "A probe records whether the brand was named, not where it placed. Rank is not measured.",
  adPerformanceScore:
    "No delivery, impression or click data exists for an ad that has never run. A score here would be a prediction, and Qwick does not predict auction outcomes.",
  competitorAdCreative:
    "Qwick has not observed any competitor's actual ad. Writing one and attributing it to a named company would be fabrication.",
  unprobedQuestion:
    "This question was proposed by the model but never sent to a live probe, so there is no measurement behind it.",
} as const;

export type UnmeasurableKey = keyof typeof UNMEASURABLE;

/* ------------------------------------------------------------------ *
 * Agent-level gating
 * ------------------------------------------------------------------ */

export type AgentId =
  | "business"
  | "conversations"
  | "competitors"
  | "intent"
  | "score"
  | "opportunities"
  | "adsReadiness"
  | "journey"
  | "roi"
  | "adSimulator";

export type AgentGate = { run: true } | { run: false; reason: string };

/**
 * Whether an agent's panel should render at all. `roi` is permanently gated
 * off until the platform actually ingests the inputs it needs; the rest depend
 * on whether their stage produced anything and whether the probes support it.
 */
export function gateAgent(
  agent: AgentId,
  ctx: { evidence: ProbeEvidence; stageProduced: boolean },
): AgentGate {
  if (agent === "roi") {
    return { run: false, reason: UNMEASURABLE.roi };
  }
  if (!ctx.stageProduced) {
    return { run: false, reason: "This agent did not return a result for this run." };
  }
  if (agent === "score") {
    const composite = compositeScore(ctx.evidence);
    if (!composite.measured) return { run: false, reason: composite.reason };
  }
  if (agent === "conversations" || agent === "adsReadiness") {
    const blocked = insufficient(ctx.evidence);
    if (blocked) return { run: false, reason: blocked };
  }
  return { run: true };
}

/**
 * Keep only questions that were actually probed. The original pipeline asked
 * the model for twelve "conversations" while eight were probed, and rendered
 * all twelve identically — so four assertions were indistinguishable from
 * measurements.
 */
export function probedQuestionsOnly<T extends { query: string }>(
  rows: readonly T[],
  probes: readonly LiveProbe[],
): { kept: T[]; droppedCount: number } {
  const probed = new Set(probes.map((p) => p.query.trim().toLowerCase()));
  const kept = rows.filter((r) => probed.has(r.query.trim().toLowerCase()));
  return { kept, droppedCount: rows.length - kept.length };
}
