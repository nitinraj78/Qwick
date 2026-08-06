import type { LiveProbe, Report } from "@/lib/report-types";
import { compositeScore, summarizeProbes, valueOrNull, zeroClickSignals } from "./evidence-gate";

/**
 * The Zero Click Score, computed from measured probe evidence only.
 *
 * Lives here rather than in analyze.server.ts because the staged hook needs it
 * on the client, and *.server.ts must never enter the browser bundle.
 */
export function scoreFromProbes(probes: readonly LiveProbe[]): Report["score"] {
  const evidence = summarizeProbes(probes);
  const signals = zeroClickSignals(evidence);
  const composite = compositeScore(evidence);
  return {
    total: composite.measured ? composite.value.score : null,
    fromSignals: composite.measured ? composite.value.fromSignals : [],
    ofTotalSignals: composite.measured ? composite.value.ofTotalSignals : 5,
    basis: composite.measured ? composite.basis : composite.reason,
    aiVisibility: valueOrNull(signals.aiVisibility),
    competitorPresence: valueOrNull(signals.competitorPresence),
    conversationCoverage: null,
    brandRecall: null,
    authority: null,
  };
}
