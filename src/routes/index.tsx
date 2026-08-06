import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AGENTS } from "@/lib/report-types";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "qwick.ai — Chatgpt Customer Intelligence Platform" },
      {
        name: "description",
        content:
          "Paste one URL. qwick.ai reveals how your business performs inside AI conversations — visibility, competitors, intent, ads readiness and ROI.",
      },
      { property: "og:title", content: "qwick.ai — Chatgpt Customer Intelligence Platform" },
      {
        property: "og:description",
        content:
          "One URL in. Business intelligence, competitor discovery, Zero Click Score, ChatGPT Ads context hints and ROI out.",
      },
    ],
  }),
  component: Landing,
});

const VISION = [
  "Paste Website",
  "AI Understands Business",
  "Finds Competitors",
  "Finds Customer Intent",
  "Maps AI Conversations",
  "Measures Zero-Click Visibility",
  "Generates Context Hints",
  "Builds AI Ad Campaigns",
  "Creates Missing Content",
  "Tracks Growth",
  "Improves Continuously",
];

function Landing() {
  const navigate = useNavigate();
  const [url, setUrl] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = url.trim();
    if (!value) return;
    navigate({ to: "/report", search: { url: value, refresh: false } });
  };

  return (
    <main className="relative min-h-screen overflow-hidden">
      <div className="pointer-events-none absolute inset-0 grid-backdrop opacity-70" />
      <div className="pointer-events-none absolute -top-40 left-1/2 size-[720px] -translate-x-1/2 glow-orb" />

      <div className="relative mx-auto max-w-6xl px-4 pb-24 sm:px-6">
        <nav className="flex items-center justify-between py-8">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-md bg-primary font-display text-sm font-bold text-primary-foreground">
              Q
            </span>
            <span className="font-display text-lg font-semibold">qwick.ai</span>
          </div>
          <span className="label-mono hidden sm:block">Chatgpt Customer Intelligence Platform</span>
        </nav>

        {/* Hero */}
        <section className="pt-10 text-center sm:pt-14 md:pt-24">
          <span className="label-mono rounded-full border border-border bg-surface px-3 py-1.5">
            10 Agents · One URL
          </span>
          <h1 className="mx-auto mt-6 max-w-4xl text-3xl font-bold leading-[1.1] text-primary sm:text-4xl sm:leading-[1.05] md:text-6xl">
            We tell you how you perform inside AI conversations.
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base text-muted-foreground md:text-lg">
            Paste a website. qwick.ai learns the business, discovers the competitors, sends real
            buyer questions to AI assistants with no brand context, and measures what they actually
            say.
          </p>

          <form onSubmit={submit} className="mx-auto mt-10 max-w-2xl">
            <div className="label-mono mb-2 text-left">Website URL</div>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                id="url-input"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="google.com"
                aria-label="Website URL"
                className="h-14 flex-1 rounded-xl border border-input bg-surface px-4 font-mono text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-ring"
              />
              <button
                type="submit"
                className="h-14 rounded-xl bg-primary px-8 font-display text-base font-semibold text-primary-foreground transition-transform hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-ring"
              >
                Analyze
              </button>
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
              <span>No signup forms.</span>
              <span>No manual configuration.</span>
              <span>No keyword research.</span>
            </div>
          </form>
        </section>

        {/* Agents */}
        <section className="mt-16 sm:mt-28">
          <div className="label-mono">What happens after clicking Analyze</div>
          <h2 className="mt-3 text-3xl font-bold md:text-4xl">Ten agents run on one URL</h2>
          <div className="mt-8 grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
            {AGENTS.map((a) => (
              <div key={a.id} className="bg-surface p-6 transition-colors hover:bg-surface-2">
                <div className="font-mono text-xs text-primary">
                  Agent {String(a.id).padStart(2, "0")}
                </div>
                <div className="mt-2 font-display text-lg font-semibold">{a.name}</div>
                <p className="mt-1.5 text-sm text-muted-foreground">{a.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Signature metric */}
        <section className="mt-16 grid gap-6 sm:mt-24 lg:grid-cols-2">
          <div className="panel p-8">
            <div className="label-mono text-primary">The signature metric</div>
            <h3 className="mt-4 font-display text-3xl font-bold">Zero Click Score</h3>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground">
              Your score is computed from live probes: neutral category questions sent to an AI
              assistant with no brand context, then matched for your brand and your competitors.
              Signals we cannot measure are shown as not measured — we do not fill them in.
            </p>
            <p className="mt-4 text-sm text-muted-foreground">
              There is no sample score here on purpose. A number on this page would not be about
              your business.
            </p>
          </div>
          <div className="panel p-8">
            <div className="label-mono text-accent">Context Hints · ChatGPT Ads playbook</div>
            <p className="mt-4 text-lg leading-relaxed">
              The buyer&apos;s question — not their persona, not their cookie — is the targeting
              signal. qwick.ai turns discovered intent into context hints, each traced back to the
              customer questions that produced it.
            </p>
            <p className="mt-4 text-sm text-muted-foreground">
              Hints are recommendations, and are labelled as such. Run the analysis to see the ones
              derived from your own site and your own measured conversations.
            </p>
          </div>
        </section>

        {/* Vision */}
        <section className="mt-16 sm:mt-24">
          <div className="label-mono">The long-term vision</div>
          <h2 className="mt-3 max-w-3xl text-3xl font-bold md:text-4xl">
            An AI Customer Intelligence Operating System
          </h2>
          <ol className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-3">
            {VISION.map((step, i) => (
              <li key={step} className="flex items-center gap-3">
                <span className="rounded-lg border border-border bg-surface px-3.5 py-2 text-sm">
                  {step}
                </span>
                {i < VISION.length - 1 ? <span className="text-primary">→</span> : null}
              </li>
            ))}
          </ol>
        </section>

        {/* CTA -*/}
        <section className="mt-16 rounded-2xl sm:mt-24 border border-primary/30 bg-primary/10 p-6 text-center sm:p-10">
          <h2 className="text-3xl font-bold md:text-4xl">One URL → Complete AI Intelligence</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted-foreground">
            Find out whether AI recommends you, your competitor, or nobody at all.
          </p>
          <button
            onClick={() =>
              url.trim()
                ? navigate({ to: "/report", search: { url: url.trim(), refresh: false } })
                : document.getElementById("url-input")?.focus()
            }
            className="mt-8 h-14 w-full rounded-xl bg-primary px-10 font-display text-base font-semibold text-primary-foreground transition-transform hover:-translate-y-0.5 sm:w-auto"
          >
            Run the analysis
          </button>
        </section>

        <footer className="mt-20 border-t border-border pt-8 text-sm text-muted-foreground">
          qwick.ai · Customer Intelligence for the conversational web
        </footer>
      </div>
    </main>
  );
}
