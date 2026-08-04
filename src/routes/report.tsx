import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { analyzeWebsite } from "@/lib/analyze.functions";
import { AGENTS } from "@/lib/report-types";
import { ReportView } from "@/components/report/ReportView";

type ReportSearch = { url: string };

export const Route = createFileRoute("/report")({
  validateSearch: (search: Record<string, unknown>): ReportSearch => ({
    url: typeof search["url"] === "string" ? search["url"] : "",
  }),
  head: () => ({
    meta: [
      { title: "AI Intelligence Report — ZeroClick AI" },
      {
        name: "description",
        content:
          "Live AI customer intelligence report: business intelligence, competitor discovery, Zero Click Score, ads readiness and ROI for any website.",
      },
      { property: "og:title", content: "AI Intelligence Report — ZeroClick AI" },
      {
        property: "og:description",
        content: "How your business performs inside AI conversations, measured by nine agents.",
      },
    ],
  }),
  component: ReportPage,
});

function AgentProgress() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((s) => Math.min(s + 1, AGENTS.length - 1)), 4200);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="panel p-6 md:p-8">
      <div className="label-mono text-primary">Analysis running</div>
      <h2 className="mt-2 text-2xl font-bold">Nine agents are reading the market</h2>
      <div className="scanline mt-6 h-1 w-full rounded-full bg-secondary">
        <div className="scanline-bar" />
      </div>
      <ul className="mt-6 space-y-3">
        {AGENTS.map((a, i) => (
          <li key={a.id} className="flex items-center gap-3 text-sm">
            <span
              className={`grid size-6 shrink-0 place-items-center rounded-md font-mono text-xs ${
                i < step
                  ? "bg-primary text-primary-foreground"
                  : i === step
                    ? "border border-primary text-primary"
                    : "border border-border text-muted-foreground"
              }`}
            >
              {i < step ? "✓" : a.id}
            </span>
            <span className={i <= step ? "text-foreground" : "text-muted-foreground"}>
              {a.name}
            </span>
            <span className="text-muted-foreground">— {a.desc}</span>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-sm text-muted-foreground">
        This takes 40–90 seconds. Real conversations are being simulated, not cached.
      </p>
    </div>
  );
}

function ReportPage() {
  const { url } = Route.useSearch();
  const navigate = useNavigate();
  const [input, setInput] = useState(url);
  const analyze = useServerFn(analyzeWebsite);

  const query = useQuery({
    queryKey: ["report", url],
    queryFn: () => analyze({ data: { url } }),
    enabled: url.length > 2,
    retry: false,
    staleTime: Infinity,
  });

  return (
    <main className="relative min-h-screen">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-80 grid-backdrop opacity-60" />
      <div className="relative mx-auto max-w-7xl px-6 pb-24">
        <nav className="flex flex-wrap items-center justify-between gap-4 py-8">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-md bg-primary font-display text-sm font-bold text-primary-foreground">
              0
            </span>
            <span className="font-display text-lg font-semibold">ZeroClick AI</span>
          </Link>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (input.trim()) navigate({ to: "/report", search: { url: input.trim() } });
            }}
            className="flex gap-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="Website URL"
              className="h-10 w-64 rounded-lg border border-input bg-surface px-3 font-mono text-xs outline-none focus:border-primary"
            />
            <button
              type="submit"
              className="h-10 rounded-lg bg-primary px-5 font-display text-sm font-semibold text-primary-foreground"
            >
              Analyze
            </button>
          </form>
        </nav>

        <header className="mb-8">
          <div className="label-mono">Intelligence report</div>
          <h1 className="mt-2 break-all text-3xl font-bold md:text-4xl">{url || "No URL"}</h1>
        </header>

        {!url ? (
          <div className="panel p-8 text-muted-foreground">
            Add a website URL above to run the analysis.
          </div>
        ) : query.isPending ? (
          <AgentProgress />
        ) : query.isError ? (
          <div className="panel p-8">
            <h2 className="text-xl font-semibold text-destructive">Analysis failed</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {(query.error as Error).message ||
                "Something went wrong while running the agents."}
            </p>
            <button
              onClick={() => query.refetch()}
              className="mt-6 h-11 rounded-lg bg-primary px-6 font-display text-sm font-semibold text-primary-foreground"
            >
              Try again
            </button>
          </div>
        ) : (
          <ReportView report={query.data} />
        )}
      </div>
    </main>
  );
}
