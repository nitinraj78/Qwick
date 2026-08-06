import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  getCachedReport,
  persistReport,
  runStageAds,
  runStageBusiness,
  runStageConversations,
  runStageGrowth,
  runStageProbe,
} from "@/lib/analyze.functions";
import type { PartialReport, Report, StageBusiness, StageProbe } from "@/lib/report-types";
import { scoreFromProbes } from "@/lib/report/score";

export type StagedState = {
  phase: "idle" | "cache" | "business" | "probe" | "agents" | "done" | "error";
  status: string;
  partial: PartialReport | null;
  slug: string | null;
  cached: boolean;
  error: string | null;
};

const INITIAL: StagedState = {
  phase: "idle",
  status: "",
  partial: null,
  slug: null,
  cached: false,
  error: null,
};

function downstream(a: StageBusiness, probe: StageProbe) {
  return {
    url: a.url,
    siteDigest: a.siteDigest,
    companyName: a.business.companyName,
    valueProposition: a.business.valueProposition,
    industry: a.business.industry,
    icp: a.business.icp,
    products: a.business.products.slice(0, 8),
    competitors: a.competitors.map((c) => c.name),
    probe,
  };
}

/**
 * Runs the pipeline stage by stage so the report paints as each agent lands,
 * and serves a stored report instantly when one exists for this URL.
 */
export function useStagedReport(url: string, forceRefresh: boolean) {
  const [state, setState] = useState<StagedState>(INITIAL);
  const runId = useRef(0);

  const cacheFn = useServerFn(getCachedReport);
  const businessFn = useServerFn(runStageBusiness);
  const probeFn = useServerFn(runStageProbe);
  const conversationsFn = useServerFn(runStageConversations);
  const growthFn = useServerFn(runStageGrowth);
  const adsFn = useServerFn(runStageAds);
  const persistFn = useServerFn(persistReport);

  const run = useCallback(
    async (targetUrl: string, skipCache: boolean) => {
      const id = ++runId.current;
      const alive = () => runId.current === id;
      const patch = (p: Partial<StagedState>) => setState((s) => (alive() ? { ...s, ...p } : s));

      setState({ ...INITIAL, phase: "cache", status: "Looking for a saved report" });

      try {
        if (!skipCache) {
          const hit = await cacheFn({ data: { url: targetUrl } });
          if (!alive()) return;
          if (hit) {
            patch({
              phase: "done",
              partial: hit.report,
              slug: hit.slug,
              cached: true,
              status: "",
            });
            return;
          }
        }

        patch({ phase: "business", status: "Agent 1 & 3 — reading the site and the market" });
        const a = await businessFn({ data: { url: targetUrl } });
        if (!alive()) return;

        patch({
          phase: "probe",
          status: `Sending ${a.probeQueries.length} live questions to an AI model`,
        });
        const probe = await probeFn({
          data: {
            url: a.url,
            companyName: a.business.companyName,
            competitors: a.competitors.map((c) => c.name),
            queries: a.probeQueries,
          },
        });
        if (!alive()) return;

        const base: PartialReport = {
          url: a.url,
          generatedAt: new Date().toISOString(),
          business: a.business,
          competitors: a.competitors,
          mentionRate: probe.measuredMentionRate,
          probes: probe.probes,
          probeCount: probe.probeCount,
        };
        patch({ phase: "agents", partial: base, status: "Agents 2, 4–10 running in parallel" });

        const input = downstream(a, probe);
        let merged: PartialReport = base;
        const apply = (next: Partial<PartialReport>) => {
          merged = { ...merged, ...next };
          patch({ partial: merged });
        };

        const jobs = [
          conversationsFn({ data: input }).then((b) =>
            apply({
              conversations: b.conversations,
              intentClusters: b.intentClusters,
              journey: b.journey,
            }),
          ),
          growthFn({ data: input }).then((c) =>
            apply({
              // The score is computed from probe evidence, not returned by the
              // model, and there is no roi to apply.
              score: scoreFromProbes(probe.probes),
              opportunities: c.opportunities,
              adsReadiness: c.adsReadiness,
            }),
          ),
          adsFn({ data: input }).then((sims) => apply({ adSimulations: sims })),
        ];

        await Promise.all(jobs);
        if (!alive()) return;

        patch({ phase: "done", status: "" });

        const complete = merged as Report;
        try {
          const saved = await persistFn({ data: { report: complete } });
          if (alive()) patch({ slug: saved.slug });
        } catch {
          /* a failed save must never break the report on screen */
        }
      } catch (err) {
        if (!alive()) return;
        patch({
          phase: "error",
          error: err instanceof Error ? err.message : "The analysis failed.",
        });
      }
    },
    [cacheFn, businessFn, probeFn, conversationsFn, growthFn, adsFn, persistFn],
  );

  useEffect(() => {
    if (url.trim().length < 3) {
      setState(INITIAL);
      return;
    }
    void run(url, forceRefresh);
    return () => {
      runId.current++;
    };
  }, [url, forceRefresh, run]);

  const rerun = useCallback(() => void run(url, true), [run, url]);

  return { ...state, rerun };
}
