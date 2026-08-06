import type { Report } from "@/lib/report-types";
import { scoreFromProbes } from "./score";

/**
 * Upgrade a stored report to the current shape.
 *
 * Reports saved before the evidence gate carry the old score object
 * (`{total, aiVisibility, conversationCoverage, competitorShare, brandRecall,
 * authority}`) and no `fromSignals` or `basis`. The current view reads
 * `score.fromSignals.length`, so rendering one unguarded throws into the root
 * error boundary — which is exactly what a cached report did in production.
 *
 * Rather than patch the missing keys with defaults, the score is RECOMPUTED
 * from the probes the report already stores. Those probes are the original
 * measurement, so the upgraded score is derived from evidence rather than
 * inherited from a number the model once invented.
 *
 * Legacy `roi`, `conversations[].rank`, `intentClusters[].share`,
 * `competitors[].aiVisibility` and `adSimulations[].scores` are left in the
 * stored JSON untouched. Nothing reads them, and rewriting stored history to
 * match current code would destroy the record of what was actually shown.
 */
export function normalizeStoredReport(raw: unknown): Report {
  const report = raw as Report & { score?: Partial<Report["score"]> };
  const probes = Array.isArray(report?.probes) ? report.probes : [];

  // `fromSignals` is the marker: it only exists on post-gate reports.
  const needsUpgrade =
    !report?.score || !Array.isArray((report.score as Partial<Report["score"]>).fromSignals);

  if (!needsUpgrade) return report as Report;

  return { ...(report as Report), score: scoreFromProbes(probes) };
}
