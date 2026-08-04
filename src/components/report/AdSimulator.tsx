import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { simulateAdPlacement } from "@/lib/analyze.functions";
import { adContextFromReport, type AdSimulation, type PartialReport } from "@/lib/report-types";
import { Meter, Panel } from "./primitives";

function ScorePill({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const tone = v >= 75 ? "text-primary" : v >= 50 ? "text-accent" : "text-destructive";
  return (
    <div className="text-right">
      <div className={`font-display text-4xl font-bold leading-none ${tone}`}>{v}</div>
      <div className="label-mono mt-1">visibility</div>
    </div>
  );
}

function AdCard({ sim, label }: { sim: AdSimulation; label: string }) {
  return (
    <div className="rounded-xl border border-primary/40 bg-primary/5 p-5">
      <div className="flex items-center justify-between gap-3">
        <span className="label-mono rounded bg-primary/15 px-2 py-0.5 text-primary">
          Sponsored · {label}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">{sim.ad.offer}</span>
      </div>
      <div className="mt-3 font-display text-lg font-semibold">{sim.ad.headline}</div>
      <p className="mt-1.5 text-sm text-muted-foreground">{sim.ad.body}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <span className="inline-flex h-9 items-center rounded-lg bg-primary px-4 font-display text-sm font-semibold text-primary-foreground">
          {sim.ad.cta}
        </span>
        <span className="break-all font-mono text-[11px] text-muted-foreground">
          {sim.ad.landingPage}
        </span>
      </div>
    </div>
  );
}

function SimulationBody({
  sim,
  onOptimize,
  optimizing,
  optimized,
}: {
  sim: AdSimulation;
  onOptimize: () => void;
  optimizing: boolean;
  optimized: AdSimulation | null;
}) {
  const delta = optimized
    ? Math.round(optimized.scores.visibility) - Math.round(sim.scores.visibility)
    : 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[1.15fr_1fr]">
      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-surface-2 p-5">
          <div className="label-mono">Customer prompt</div>
          <p className="mt-1.5 font-display text-base font-semibold">“{sim.query}”</p>
          <div className="label-mono mt-4 text-accent">{sim.intent}</div>
          <div className="mt-4 border-t border-border pt-4">
            <div className="label-mono">AI assistant answer</div>
            <p className="mt-1.5 text-sm text-muted-foreground">{sim.aiAnswer}</p>
          </div>
        </div>

        <AdCard sim={sim} label="your ad" />

        {optimized ? (
          <div className="space-y-2">
            <div className="label-mono text-primary">
              Optimized variation {delta >= 0 ? `+${delta}` : delta} visibility
            </div>
            <AdCard sim={optimized} label="optimized" />
          </div>
        ) : null}

        <button
          onClick={onOptimize}
          disabled={optimizing}
          className="h-11 w-full rounded-lg border border-primary/50 bg-primary/10 px-6 font-display text-sm font-semibold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
        >
          {optimizing ? "Rewriting the placement…" : "Generate optimized variation"}
        </button>
      </div>

      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-surface-2 p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="label-mono">Ad scorecard</div>
              <p className="mt-1.5 text-sm text-muted-foreground">{(optimized ?? sim).verdict}</p>
            </div>
            <ScorePill value={(optimized ?? sim).scores.visibility} />
          </div>
          <div className="mt-5 space-y-3.5">
            <Meter label="Relevance" value={(optimized ?? sim).scores.relevance} />
            <Meter label="Context Match" value={(optimized ?? sim).scores.contextMatch} />
            <Meter label="Headline" value={(optimized ?? sim).scores.headlineStrength} />
            <Meter label="CTA" value={(optimized ?? sim).scores.ctaStrength} />
            <Meter
              label="Landing Page Alignment"
              value={(optimized ?? sim).scores.landingPageAlignment}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface-2 p-5">
          <div className="label-mono text-destructive">Missed opportunities</div>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            {sim.missedOpportunities.map((m) => (
              <li key={m}>· {m}</li>
            ))}
          </ul>
        </div>

        <div className="rounded-xl border border-border bg-surface-2 p-5">
          <div className="label-mono">Competing for this prompt</div>
          <div className="mt-3 space-y-3">
            {sim.competitorAds.map((c) => (
              <div key={c.competitor} className="rounded-lg border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-display text-sm font-semibold">{c.competitor}</span>
                  <span className="label-mono">{c.cta}</span>
                </div>
                <p className="mt-1.5 text-sm">{c.headline}</p>
                <p className="mt-1 text-xs text-muted-foreground">{c.whyItWins}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdSimulator({ report }: { report: PartialReport }) {
  const context = useMemo(() => adContextFromReport(report), [report]);
  const [sims, setSims] = useState<AdSimulation[]>(report.adSimulations ?? []);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const [optimized, setOptimized] = useState<Record<number, AdSimulation>>({});

  const run = useServerFn(simulateAdPlacement);

  const testQuery = useMutation({
    mutationFn: (q: string) => run({ data: { context, query: q } }),
    onSuccess: (sim) => {
      setSims((prev) => {
        setActive(prev.length);
        return [...prev, sim];
      });
      setQuery("");
    },
  });

  const optimize = useMutation({
    mutationFn: (index: number) => {
      const sim = sims[index]!;
      return run({
        data: {
          context,
          query: sim.query,
          optimize: true,
          previousAd: { headline: sim.ad.headline, body: sim.ad.body, cta: sim.ad.cta },
        },
      }).then((res) => ({ index, res }));
    },
    onSuccess: ({ index, res }) => setOptimized((prev) => ({ ...prev, [index]: res })),
  });

  const current = sims[active];

  return (
    <Panel
      agent="Agent 10"
      title="AI Ads Simulator"
      subtitle="Preview your sponsored placement inside an AI answer — before you spend a rupee"
    >
      <div className="flex flex-wrap gap-2">
        {sims.map((s, i) => (
          <button
            key={`${s.query}-${i}`}
            onClick={() => setActive(i)}
            className={`max-w-[320px] truncate rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
              i === active
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-surface-2 text-muted-foreground hover:text-foreground"
            }`}
          >
            {s.query}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const q = query.trim();
          if (q.length > 2 && !testQuery.isPending) testQuery.mutate(q);
        }}
        className="mt-4 flex flex-col gap-2 sm:flex-row"
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Test any customer prompt — “best AI tool to review my pitch deck”"
          aria-label="Customer prompt to simulate"
          className="h-11 flex-1 rounded-lg border border-input bg-surface px-4 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
        />
        <button
          type="submit"
          disabled={testQuery.isPending}
          className="h-11 rounded-lg bg-primary px-6 font-display text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {testQuery.isPending ? "Simulating…" : "Simulate ad"}
        </button>
      </form>

      {testQuery.isError ? (
        <p className="mt-3 text-sm text-destructive">
          That simulation failed. Try a shorter, more specific prompt.
        </p>
      ) : null}

      <div className="mt-6">
        {current ? (
          <SimulationBody
            sim={current}
            optimized={optimized[active] ?? null}
            optimizing={optimize.isPending && optimize.variables === active}
            onOptimize={() => optimize.mutate(active)}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            No simulations yet — type a customer prompt above.
          </p>
        )}
      </div>
    </Panel>
  );
}
