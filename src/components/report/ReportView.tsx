import { useState } from "react";
import type { PartialReport } from "@/lib/report-types";
import { Chip, Field, Meter, NotEnoughData, NotMeasured, Panel, Stars } from "./primitives";
import { UNMEASURABLE } from "@/lib/report/evidence-gate";
import { AdSimulator } from "./AdSimulator";
import { CampaignPlanner } from "./CampaignPlanner";

// Locale-independent grouping so SSR and client markup always match.
function groupNumber(n: number) {
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const PIPELINE = [
  "Website",
  "Business Intelligence",
  "Customer Intelligence",
  "Competitor Intelligence",
  "Conversation Intelligence",
  "AI Visibility",
  "Zero Click Score",
  "AI Ads Readiness",
  "Opportunities",
  "ROI",
  "AI Ads Simulator",
];

function ScoreDial({ total }: { total: number }) {
  const pct = Math.max(0, Math.min(100, Math.round(total)));
  return (
    <div className="relative grid size-44 place-items-center">
      <div
        className="absolute inset-0 rounded-full"
        style={{
          background: `conic-gradient(var(--signal) ${pct * 3.6}deg, oklch(1 0 0 / 0.08) 0deg)`,
        }}
      />
      <div className="absolute inset-[10px] rounded-full bg-surface" />
      <div className="relative text-center">
        <div className="font-display text-5xl font-bold leading-none text-primary">{pct}</div>
        <div className="label-mono mt-1">/ 100</div>
      </div>
    </div>
  );
}

function Pending({ agent, title }: { agent: string; title: string }) {
  return (
    <div className="panel p-6">
      <div className="flex items-center gap-3">
        <span className="label-mono text-primary">{agent}</span>
        <span className="font-display text-base font-semibold text-muted-foreground">{title}</span>
        <span className="label-mono ml-auto animate-pulse text-accent">running…</span>
      </div>
      <div className="mt-5 space-y-2">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-3 animate-pulse rounded bg-secondary"
            style={{ width: `${90 - i * 22}%` }}
          />
        ))}
      </div>
    </div>
  );
}

const SIGNAL_REASONS = {
  aiVisibility: "Too few probes returned an answer to compute a rate.",
  competitorPresence: "Too few probes returned an answer to compute a rate.",
  conversationCoverage:
    "Coverage needs a defined universe of category conversations. Qwick samples questions; it does not observe the population.",
  brandRecall:
    "Recall needs unprompted brand mentions tracked over time. One point-in-time probe cannot separate recall from a lucky answer.",
  authority: "Authority needs citation or link evidence Qwick does not collect.",
} as const;

/**
 * Three screens, because a client asks three questions.
 *
 * The report used to render eleven panels in pipeline order, which showed the
 * customer a taxonomy of our agents when they wanted an outcome. The order now
 * follows what someone actually needs to know:
 *
 *   1. What did you measure?  — the live probes. The only thing here nobody
 *      else can produce, previously buried sixth on the page.
 *   2. What should I do?      — the plan, the ad groups, the checklist.
 *   3. Did it work?           — unbuilt, and named as unbuilt rather than
 *      quietly omitted.
 *
 * The remaining agent panels became evidence you can open under screen 1,
 * rather than sections you must scroll past. Nothing was deleted; the
 * information architecture was the problem, not the information.
 */
const SCREENS = [
  { id: "measured", label: "What we measured", question: "What did you actually find out?" },
  { id: "do", label: "What to do", question: "What should I run, and what will it cost?" },
  { id: "results", label: "Did it work", question: "What changed after it ran?" },
] as const;

type ScreenId = (typeof SCREENS)[number]["id"];

export function ReportView({ report }: { report: PartialReport }) {
  const { business: b } = report;
  const [screen, setScreen] = useState<ScreenId>("measured");
  const [showEvidence, setShowEvidence] = useState(false);

  return (
    <div className="space-y-6">
      <nav className="panel flex flex-col gap-3 p-2 sm:flex-row">
        {SCREENS.map((s) => (
          <button
            key={s.id}
            onClick={() => setScreen(s.id)}
            aria-current={screen === s.id}
            className={`flex-1 rounded-lg px-4 py-3 text-left transition-colors ${
              screen === s.id ? "bg-primary text-primary-foreground" : "hover:bg-surface-2"
            }`}
          >
            <div className="font-display text-base font-semibold">{s.label}</div>
            <div
              className={`mt-0.5 text-xs ${
                screen === s.id ? "text-primary-foreground/80" : "text-muted-foreground"
              }`}
            >
              {s.question}
            </div>
          </button>
        ))}
      </nav>

      {screen === "measured" ? (
        <div className="space-y-6">
          {/* Live probe evidence */}
          <Panel
            agent="Evidence"
            title="Live AI probes"
            subtitle={`${report.probeCount} neutral category questions were sent to a live model with no brand context. Every score below is anchored to what it actually said.`}
          >
            <div className="grid gap-3 md:grid-cols-2">
              {report.probes.map((p) => (
                <div key={p.query} className="rounded-lg border border-border bg-surface-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="font-medium">“{p.query}”</div>
                    <span
                      className={`label-mono shrink-0 rounded px-2 py-0.5 ${
                        p.mentioned
                          ? "bg-primary/15 text-primary"
                          : "bg-destructive/15 text-destructive"
                      }`}
                    >
                      {p.mentioned ? "mentioned" : "absent"}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">{p.answerSnippet}</p>
                  {p.competitorsMentioned.length > 0 ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="label-mono">Named instead</span>
                      {p.competitorsMentioned.map((c) => (
                        <Chip key={c}>{c}</Chip>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </Panel>

          {/* Score + ROI */}
          <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
            {!report.score ? (
              <Pending agent="Agent 5" title="Zero Click Score" />
            ) : report.score.total === null ? (
              <NotEnoughData
                agent="Agent 5"
                title="Zero Click Score"
                reason={report.score.basis}
                unlocks="Run the analysis again once the live probes return answers. The score is computed from them, never estimated."
              />
            ) : (
              <Panel
                agent="Agent 5"
                title="Zero Click Score"
                subtitle={`Computed from ${report.score.fromSignals.length} of ${report.score.ofTotalSignals} signals that have a measurement behind them`}
              >
                <div className="flex flex-col items-center gap-8 sm:flex-row">
                  <ScoreDial total={report.score.total} />
                  <div className="w-full flex-1 space-y-4">
                    {report.score.aiVisibility === null ? (
                      <NotMeasured label="AI Visibility" reason={SIGNAL_REASONS.aiVisibility} />
                    ) : (
                      <Meter label="AI Visibility" value={report.score.aiVisibility} />
                    )}
                    {report.score.competitorPresence === null ? (
                      <NotMeasured
                        label="Competitor Presence"
                        reason={SIGNAL_REASONS.competitorPresence}
                      />
                    ) : (
                      <Meter label="Competitor Presence" value={report.score.competitorPresence} />
                    )}
                    <NotMeasured
                      label="Conversation Coverage"
                      reason={SIGNAL_REASONS.conversationCoverage}
                    />
                    <NotMeasured label="Brand Recall" reason={SIGNAL_REASONS.brandRecall} />
                    <NotMeasured label="Authority" reason={SIGNAL_REASONS.authority} />
                  </div>
                </div>
                <p className="mt-6 border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
                  {report.score.basis}
                </p>
              </Panel>
            )}

            <NotEnoughData
              agent="Agent 9"
              title="ROI Engine"
              reason={UNMEASURABLE.roi}
              unlocks="Connect an analytics source and an order export. Qwick will then compute revenue opportunity from your real traffic, conversion rate and average order value instead of projecting it."
            />
          </div>

          {/* Agent 2 */}
          {!report.conversations ? (
            <Pending agent="Agent 2" title="Conversation Intelligence" />
          ) : (
            <Panel
              agent="Agent 2"
              title="Conversation Intelligence"
              subtitle={`Mentioned in ${Math.round(report.mentionRate)}% of high-intent AI conversations`}
            >
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      {["Question asked to AI", "Mentioned", "Rank", "Who wins instead", "Why"].map(
                        (h) => (
                          <th key={h} className="label-mono py-3 pr-4 font-normal">
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {report.conversations.map((c) => (
                      <tr key={c.query} className="border-b border-border/60 align-top">
                        <td className="py-3 pr-4 font-medium">{c.query}</td>
                        <td className="py-3 pr-4">
                          <span className={c.mentioned ? "text-primary" : "text-destructive"}>
                            {c.mentioned ? "YES" : "NO"}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-muted-foreground">
                          {c.competitorsMentioned.join(", ")}
                        </td>
                        <td className="py-3 pr-4 text-muted-foreground">{c.why}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}

          <button
            onClick={() => setShowEvidence((v) => !v)}
            aria-expanded={showEvidence}
            className="panel w-full p-4 text-left hover:border-primary"
          >
            <div className="font-display text-base font-semibold">
              {showEvidence ? "Hide the underlying research" : "Show the underlying research"}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              The business, the competitive set, the intent clusters and the customer journey. Open
              it when you want to check our work.
            </div>
          </button>

          {showEvidence ? (
            <div className="space-y-6">
              {/* Agent 1 */}
              <Panel
                agent="Agent 1"
                title="Business Intelligence"
                subtitle="Everything learned from the website"
              >
                <div className="grid gap-8 md:grid-cols-2">
                  <div>
                    <Field label="Company" value={b.companyName} />
                    <Field label="Tagline" value={b.tagline} />
                    <Field label="Industry" value={b.industry} />
                    <Field
                      label="Products"
                      value={
                        <div className="flex flex-wrap gap-2">
                          {b.products.map((p) => (
                            <Chip key={p}>{p}</Chip>
                          ))}
                        </div>
                      }
                    />
                    <Field
                      label="Services"
                      value={
                        <div className="flex flex-wrap gap-2">
                          {b.services.map((p) => (
                            <Chip key={p}>{p}</Chip>
                          ))}
                        </div>
                      }
                    />
                    <Field
                      label="Pricing"
                      value={
                        <ul className="space-y-1">
                          {b.pricing.map((p) => (
                            <li key={p}>· {p}</li>
                          ))}
                        </ul>
                      }
                    />
                  </div>
                  <div>
                    <Field label="ICP" value={b.icp} />
                    <Field label="Value Proposition" value={b.valueProposition} />
                    <Field label="Brand Positioning" value={b.brandPositioning} />
                    <Field
                      label="Countries"
                      value={
                        <div className="flex flex-wrap gap-2">
                          {b.countries.map((p) => (
                            <Chip key={p}>{p}</Chip>
                          ))}
                        </div>
                      }
                    />
                    <Field
                      label="Technologies"
                      value={
                        <div className="flex flex-wrap gap-2">
                          {b.technologies.map((p) => (
                            <Chip key={p}>{p}</Chip>
                          ))}
                        </div>
                      }
                    />
                  </div>
                </div>
                <div className="mt-6">
                  <div className="label-mono mb-3">Buyer Personas</div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {b.personas.map((p) => (
                      <div
                        key={p.name}
                        className="rounded-lg border border-border bg-surface-2 p-4"
                      >
                        <div className="font-display font-semibold">{p.name}</div>
                        <div className="label-mono mt-1">{p.role}</div>
                        <p className="mt-2 text-sm text-muted-foreground">{p.pains}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </Panel>

              {/* Agent 3 */}
              <Panel
                agent="Agent 3"
                title="Competitor Discovery"
                subtitle="Discovered by AI — not entered by you"
              >
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {report.competitors.map((c) => (
                    <div key={c.name} className="rounded-lg border border-border bg-surface-2 p-5">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="font-display text-lg font-semibold">{c.name}</div>
                        <div className="font-mono text-xs text-muted-foreground">{c.url}</div>
                      </div>
                      <div className="mt-4">
                        <NotMeasured
                          label="AI Visibility"
                          reason={UNMEASURABLE.competitorAiVisibility}
                        />
                      </div>
                      <dl className="mt-4 space-y-3 text-sm">
                        <div>
                          <div className="label-mono">Features</div>
                          <p className="text-muted-foreground">{c.features}</p>
                        </div>
                        <div>
                          <div className="label-mono">Pricing</div>
                          <p className="text-muted-foreground">{c.pricing}</p>
                        </div>
                        <div>
                          <div className="label-mono">Messaging</div>
                          <p className="text-muted-foreground">{c.messaging}</p>
                        </div>
                        <div>
                          <div className="label-mono">Positioning</div>
                          <p className="text-muted-foreground">{c.positioning}</p>
                        </div>
                      </dl>
                    </div>
                  ))}
                </div>
              </Panel>

              {/* Agent 4 */}
              {!report.intentClusters ? (
                <Pending agent="Agent 4" title="Customer Intent Intelligence" />
              ) : (
                <Panel
                  agent="Agent 4"
                  title="Customer Intent Intelligence"
                  subtitle="The question is the targeting signal"
                >
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {report.intentClusters.map((c) => (
                      <div
                        key={c.cluster}
                        className="rounded-lg border border-border bg-surface-2 p-5"
                      >
                        <div className="font-display text-base font-semibold">{c.cluster}</div>
                        <ul className="mt-4 space-y-1.5 text-sm text-muted-foreground">
                          {c.sampleQuestions.map((q) => (
                            <li key={q}>“{q}”</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {/* Agent 8 */}
              {!report.journey ? (
                <Pending agent="Agent 8" title="Customer Journey" />
              ) : (
                <Panel
                  agent="Agent 8"
                  title="Customer Journey"
                  subtitle="Where conversations happen, and where they are lost"
                >
                  <div className="overflow-x-auto">
                    <div className="grid min-w-[900px] grid-cols-5 gap-3">
                      {report.journey.map((s, i) => (
                        <div
                          key={s.stage}
                          className="rounded-lg border border-border bg-surface-2 p-4"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-primary">0{i + 1}</span>
                            <span className="font-display font-semibold">{s.stage}</span>
                          </div>
                          <dl className="mt-4 space-y-3 text-sm">
                            <div>
                              <div className="label-mono">Discovery</div>
                              <p className="text-muted-foreground">{s.discovery}</p>
                            </div>
                            <div>
                              <div className="label-mono">Drop-off</div>
                              <p className="text-muted-foreground">{s.dropOff}</p>
                            </div>
                            <div>
                              <div className="label-mono">Competitors win</div>
                              <p className="text-muted-foreground">{s.competitorWin}</p>
                            </div>
                            <div>
                              <div className="label-mono text-accent">ChatGPT Ads</div>
                              <p className="text-muted-foreground">{s.adPlacement}</p>
                            </div>
                          </dl>
                        </div>
                      ))}
                    </div>
                  </div>
                </Panel>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {screen === "do" ? (
        <div className="space-y-6">
          <CampaignPlanner report={report} />
          {/* Agent 7 */}
          {!report.adsReadiness ? (
            <Pending agent="Agent 7" title="AI Ads Readiness" />
          ) : (
            <Panel
              agent="Agent 7"
              title="AI Ads Readiness"
              subtitle="Can your company advertise inside AI conversations?"
            >
              <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
                <div className="rounded-lg border border-primary/30 bg-primary/10 p-6">
                  <div className="label-mono text-primary">Verdict</div>
                  <div className="mt-2 font-display text-5xl font-bold text-primary">
                    {report.adsReadiness.ready ? "YES" : "NOT YET"}
                  </div>
                  <p className="mt-3 text-sm text-foreground">{report.adsReadiness.verdict}</p>
                  <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                    {report.adsReadiness.reasons.map((r) => (
                      <li key={r}>· {r}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="label-mono mb-3">Context Hints</div>
                  <div className="space-y-3">
                    {report.adsReadiness.contextHints.map((h) => (
                      <div
                        key={h.hint}
                        className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-2 p-4"
                      >
                        <div>
                          <div className="font-medium">{h.hint}</div>
                          <div className="label-mono mt-1">{h.audience}</div>
                        </div>
                        <Stars value={h.strength} className="shrink-0" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Panel>
          )}

          {/* Agent 6 */}
          {!report.opportunities ? (
            <Pending agent="Agent 6" title="Opportunity Engine" />
          ) : (
            <Panel agent="Agent 6" title="Opportunity Engine" subtitle="Opportunities, not reports">
              <div className="grid gap-3 md:grid-cols-2">
                {report.opportunities.map((o) => (
                  <div
                    key={o.title}
                    className="flex items-start justify-between gap-4 rounded-lg border border-border bg-surface-2 p-5"
                  >
                    <div>
                      <div className="label-mono text-accent">{o.type}</div>
                      <div className="mt-1 font-display text-base font-semibold">{o.title}</div>
                      <p className="mt-1.5 text-sm text-muted-foreground">{o.rationale}</p>
                    </div>
                    <Stars value={o.impact} className="shrink-0" />
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {/* Agent 10 */}
          {!report.adSimulations ? (
            <Pending agent="Agent 10" title="AI Ads Simulator" />
          ) : (
            <AdSimulator key={report.adSimulations.length} report={report} />
          )}
        </div>
      ) : null}

      {screen === "results" ? (
        <NotEnoughData
          title="Did it work"
          reason="This campaign has not run yet, so there is nothing to report. Once it has, import the Ads Manager exports — cumulative values, daily values and export for edit — and this screen shows what the spend actually bought, reconciled against the platform rather than against our own file."
          unlocks="Upload the campaign, confirm it is live, then bring the exports back here."
        />
      ) : null}
    </div>
  );
}
