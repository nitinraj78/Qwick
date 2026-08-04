import type { PartialReport } from "@/lib/report-types";
import { Chip, Field, Meter, Panel, Stars } from "./primitives";
import { AdSimulator } from "./AdSimulator";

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

export function ReportView({ report }: { report: PartialReport }) {
  const { business: b } = report;

  return (
    <div className="space-y-6">
      {/* Pipeline */}
      <div className="panel flex flex-wrap items-center gap-x-3 gap-y-2 p-4">
        {PIPELINE.map((step, i) => (
          <span key={step} className="flex items-center gap-3">
            <span className="label-mono text-foreground">{step}</span>
            {i < PIPELINE.length - 1 ? <span className="text-primary">→</span> : null}
          </span>
        ))}
      </div>

      {/* Score + ROI */}
      {!report.score || !report.roi ? (
        <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
          <Pending agent="Agent 5" title="Zero Click Score" />
          <Pending agent="Agent 9" title="ROI Engine" />
        </div>
      ) : (
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <Panel agent="Agent 5" title="Zero Click Score" subtitle="Your signature visibility metric">
          <div className="flex flex-col items-center gap-8 sm:flex-row">
            <ScoreDial total={report.score.total} />
            <div className="w-full flex-1 space-y-4">
              <Meter label="AI Visibility" value={report.score.aiVisibility} />
              <Meter label="Conversation Coverage" value={report.score.conversationCoverage} />
              <Meter label="Competitor Share" value={report.score.competitorShare} />
              <Meter label="Brand Recall" value={report.score.brandRecall} />
              <Meter label="Authority" value={report.score.authority} />
            </div>
          </div>
        </Panel>

        <Panel agent="Agent 9" title="ROI Engine" subtitle="The zero-click revenue opportunity">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border">
            {[
              [
                "Potential AI Searches",
                `${groupNumber(report.roi.potentialSearchesPerMonth)}/mo`,
              ],
              ["Current AI Mentions", `${report.roi.currentMentionRate}%`],
              ["Potential Reach", `${report.roi.potentialReach}%`],
              [
                "Estimated Traffic",
                `+${groupNumber(report.roi.estimatedTrafficPerMonth)}/mo`,
              ],
            ].map(([k, v]) => (
              <div key={k} className="bg-surface p-4">
                <div className="label-mono">{k}</div>
                <div className="mt-1 font-display text-xl font-semibold">{v}</div>
              </div>
            ))}
          </dl>
          <div className="mt-4 rounded-lg border border-primary/30 bg-primary/10 p-4">
            <div className="label-mono text-primary">Estimated Revenue Opportunity</div>
            <div className="mt-1 font-display text-3xl font-bold text-primary">
              {report.roi.estimatedRevenueOpportunity}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{report.roi.assumptions}</p>
          </div>
        </Panel>
      </div>
      )}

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
              <div key={p.name} className="rounded-lg border border-border bg-surface-2 p-4">
                <div className="font-display font-semibold">{p.name}</div>
                <div className="label-mono mt-1">{p.role}</div>
                <p className="mt-2 text-sm text-muted-foreground">{p.pains}</p>
              </div>
            ))}
          </div>
        </div>
      </Panel>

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
                  <td className="py-3 pr-4 font-mono text-xs text-muted-foreground">{c.rank}</td>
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
                <Meter label="AI Visibility" value={c.aiVisibility} />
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
            <div key={c.cluster} className="rounded-lg border border-border bg-surface-2 p-5">
              <div className="flex items-baseline justify-between">
                <div className="font-display text-base font-semibold">{c.cluster}</div>
                <div className="font-mono text-sm text-primary">{Math.round(c.share)}%</div>
              </div>
              <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-secondary">
                <div className="h-full bg-primary" style={{ width: `${c.share}%` }} />
              </div>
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

      {/* Agent 6 */}
      {!report.opportunities ? (
        <Pending agent="Agent 6" title="Opportunity Engine" />
      ) : (
      <Panel
        agent="Agent 6"
        title="Opportunity Engine"
        subtitle="Opportunities, not reports"
      >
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

      {/* Agent 10 */}
      {!report.adSimulations ? (
        <Pending agent="Agent 10" title="AI Ads Simulator" />
      ) : (
        <AdSimulator key={report.adSimulations.length} report={report} />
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
              <div key={s.stage} className="rounded-lg border border-border bg-surface-2 p-4">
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
  );
}
