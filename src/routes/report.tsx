import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AGENTS } from "@/lib/report-types";
import { ReportView } from "@/components/report/ReportView";
import { useStagedReport } from "@/components/report/useStagedReport";
import { ShareBar } from "@/components/report/ShareBar";

type ReportSearch = { url: string; refresh: boolean };

export const Route = createFileRoute("/report")({
  validateSearch: (search: Record<string, unknown>): ReportSearch => ({
    url: typeof search["url"] === "string" ? search["url"] : "",
    refresh: search["refresh"] === true || search["refresh"] === "true",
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
        content: "How your business performs inside AI conversations, measured by ten agents.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ReportPage,
});

const PHASE_STEP: Record<string, number> = {
  cache: 0,
  business: 0,
  probe: 1,
  agents: 3,
};

function AgentProgress({ phase, status }: { phase: string; status: string }) {
  const step = PHASE_STEP[phase] ?? 0;

  return (
    <div className="panel p-6 md:p-8">
      <div className="label-mono text-primary">Analysis running</div>
      <h2 className="mt-2 text-2xl font-bold">Ten agents are reading the market</h2>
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
      <p className="mt-6 text-sm text-muted-foreground">{status}</p>
    </div>
  );
}

function ReportPage() {
  const { url, refresh } = Route.useSearch();
  const navigate = useNavigate();
  const [input, setInput] = useState(url);
  const state = useStagedReport(url, refresh);

  const showReport = state.partial !== null;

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
              if (input.trim())
                navigate({ to: "/report", search: { url: input.trim(), refresh: false } });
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
        ) : state.phase === "error" ? (
          <div className="panel p-8">
            <h2 className="text-xl font-semibold text-destructive">Analysis failed</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {state.error || "Something went wrong while running the agents."}
            </p>
            <button
              onClick={state.rerun}
              className="mt-6 h-11 rounded-lg bg-primary px-6 font-display text-sm font-semibold text-primary-foreground"
            >
              Try again
            </button>
          </div>
        ) : showReport ? (
          <div className="space-y-6">
            <ShareBar
              slug={state.slug}
              cached={state.cached}
              generatedAt={state.partial?.generatedAt ?? null}
              running={state.phase !== "done"}
              status={state.status}
              onRerun={state.rerun}
            />
            <ReportView report={state.partial!} />
          </div>
        ) : (
          <AgentProgress phase={state.phase} status={state.status} />
        )}
      </div>
    </main>
  );
}
