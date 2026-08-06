import { useMemo, useState } from "react";
import type { PartialReport } from "@/lib/report-types";
import {
  bidRange,
  planCampaign,
  serviceModel,
  summarize,
  type CampaignHistory,
} from "@/lib/campaign/budget-planner";
import { buildDeploymentPack } from "@/lib/campaign/deployment-pack";
import { Panel } from "./primitives";
import { LaunchChecklist } from "./LaunchChecklist";

const M = 1_000_000;

function toMicros(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * M) : 0;
}

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const field =
  "h-11 w-full rounded-lg border border-input bg-surface px-3 font-mono text-sm outline-none focus:border-primary";

export function CampaignPlanner({ report }: { report: PartialReport }) {
  const [budget, setBudget] = useState("50");
  const [currency, setCurrency] = useState("USD");
  const [bid, setBid] = useState("");
  const [hasEvent, setHasEvent] = useState(false);
  const [aov, setAov] = useState("");
  const [margin, setMargin] = useState("");
  const [cvr, setCvr] = useState("");
  const [marketBid, setMarketBid] = useState("");
  const [fee, setFee] = useState("1200");
  const [ranBefore, setRanBefore] = useState<"unanswered" | "yes" | "no">("unanswered");
  const [history, setHistory] = useState<{ spend: string; clicks: string; conversions: string }[]>([
    { spend: "", clicks: "", conversions: "" },
  ]);

  const verdict = useMemo(() => {
    const parsed: CampaignHistory[] =
      ranBefore === "yes"
        ? history
            .filter((h) => h.spend.trim() !== "")
            .map((h, i) => ({
              label: `Past campaign ${i + 1}`,
              objective: "clicks" as const,
              spendMicros: toMicros(h.spend),
              impressions: null,
              clicks: h.clicks.trim() === "" ? null : Number(h.clicks),
              conversions: h.conversions.trim() === "" ? null : Number(h.conversions),
            }))
        : [];

    return planCampaign({
      budgetMicros: toMicros(budget),
      currency: currency.toUpperCase().slice(0, 3) || "USD",
      maxBidMicros: bid.trim() === "" ? null : toMicros(bid),
      hasActiveStandardConversionEvent: hasEvent,
      history: parsed,
      historyAnswered: ranBefore !== "unanswered",
      economics: {
        averageOrderValueMicros: aov.trim() === "" ? null : toMicros(aov),
        grossMarginBps: margin.trim() === "" ? null : Math.round(Number(margin) * 100),
        conversionRate: cvr.trim() === "" ? null : Number(cvr) / 100,
      },
      knownMarketBidMicros: marketBid.trim() === "" ? null : toMicros(marketBid),
      measuredMentionRate: report.mentionRate ?? null,
      probeCount: report.probeCount ?? 0,
    });
  }, [budget, currency, bid, hasEvent, ranBefore, history, report, aov, margin, cvr, marketBid]);

  const pack = useMemo(
    () =>
      buildDeploymentPack({
        report,
        verdict,
        budgetMicros: toMicros(budget),
        currency: currency.toUpperCase().slice(0, 3) || "USD",
      }),
    [report, verdict, budget, currency],
  );

  const cur = currency.toUpperCase().slice(0, 3) || "USD";
  const range = bidRange(
    toMicros(budget),
    verdict.bid.maxBidMicros,
    marketBid.trim() !== "" || ranBefore === "yes",
  );
  const service = serviceModel(toMicros(budget), toMicros(fee));
  const fmt = (m: number) => `${cur} ${(m / M).toFixed(2)}`;

  const objectiveLabel =
    verdict.objective === "impressions"
      ? "Reach"
      : verdict.objective === "clicks"
        ? "Clicks"
        : "Conversions";

  return (
    <Panel
      agent="Campaign planner"
      title="What should this budget buy?"
      subtitle="Enter your budget and anything you have run before. The recommendation is computed from your own numbers and the measured probes — no industry benchmarks."
    >
      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        {/* ---------------- inputs ---------------- */}
        <div className="space-y-5">
          <div className="grid grid-cols-[1fr_90px] gap-3">
            <label className="block">
              <span className="label-mono">Lifetime budget</span>
              <input
                className={`${field} mt-2`}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                inputMode="decimal"
                aria-label="Lifetime budget"
              />
            </label>
            <label className="block">
              <span className="label-mono">Currency</span>
              <input
                className={`${field} mt-2`}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                aria-label="Currency"
              />
            </label>
          </div>

          <label className="block">
            <span className="label-mono">Max bid — leave blank and we size it</span>
            <input
              className={`${field} mt-2`}
              value={bid}
              onChange={(e) => setBid(e.target.value)}
              placeholder="auto"
              inputMode="decimal"
              aria-label="Max bid"
            />
          </label>

          <div className="space-y-3 rounded-lg border border-border bg-surface-2 p-4">
            <div className="label-mono">What a click is worth</div>
            <p className="text-xs text-muted-foreground">
              A media buyer bids on value, not on budget. Break-even cost per click is order value
              &times; margin &times; conversion rate. Leave these blank and the bid is only sized
              from what you can afford, which is a different question.
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["Avg order value", aov, setAov, "20"],
                  ["Gross margin %", margin, setMargin, "40"],
                  ["Site conv. rate %", cvr, setCvr, "3"],
                ] as const
              ).map(([label, value, set, ph]) => (
                <label key={label} className="block">
                  <span className="label-mono text-[10px]">{label}</span>
                  <input
                    className="mt-1 h-10 w-full rounded-md border border-input bg-surface px-2 font-mono text-xs outline-none focus:border-primary"
                    value={value}
                    placeholder={ph}
                    aria-label={label}
                    inputMode="decimal"
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
              ))}
            </div>
          </div>

          <label className="block">
            <span className="label-mono">Max CPC already set in Ads Manager</span>
            <input
              className={`${field} mt-2`}
              value={marketBid}
              onChange={(e) => setMarketBid(e.target.value)}
              placeholder="what this category costs you"
              inputMode="decimal"
              aria-label="Known market bid"
            />
            <span className="mt-1 block text-xs text-muted-foreground">
              Bidding far below this risks a campaign that never serves.
            </span>
          </label>

          <label className="flex items-start gap-3 rounded-lg border border-border bg-surface-2 p-4">
            <input
              type="checkbox"
              checked={hasEvent}
              onChange={(e) => setHasEvent(e.target.checked)}
              className="mt-1 size-4 accent-[var(--color-primary)]"
            />
            <span className="text-sm">
              A conversion event is active and firing
              <span className="mt-1 block text-xs text-muted-foreground">
                Ads Manager → Tools → Conversions. Without one, a conversion campaign cannot be
                created.
              </span>
            </span>
          </label>

          <div
            className={`rounded-lg border p-4 ${
              ranBefore === "unanswered"
                ? "border-accent/50 bg-accent/10"
                : "border-border bg-surface-2"
            }`}
          >
            <div className="label-mono">Has this account run campaigns before?</div>
            <p className="mt-1 text-xs text-muted-foreground">
              We size the bid from what you actually pay per click. Leaving this unanswered is not a
              &ldquo;no&rdquo; — it blocks the bid estimate.
            </p>
            <div className="mt-3 flex gap-2">
              {(["yes", "no"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setRanBefore(v)}
                  className={`h-9 rounded-lg px-4 font-display text-xs font-semibold ${
                    ranBefore === v
                      ? "bg-primary text-primary-foreground"
                      : "border border-border hover:border-primary hover:text-primary"
                  }`}
                >
                  {v === "yes" ? "Yes" : "No, this is the first"}
                </button>
              ))}
            </div>
          </div>

          {ranBefore === "yes" ? (
            <div className="space-y-3 rounded-lg border border-border bg-surface-2 p-4">
              <div className="label-mono">Past campaigns</div>
              {history.map((h, i) => (
                <div key={i} className="grid grid-cols-3 gap-2">
                  {(["spend", "clicks", "conversions"] as const).map((k) => (
                    <input
                      key={k}
                      className="h-10 rounded-md border border-input bg-surface px-2 font-mono text-xs outline-none focus:border-primary"
                      placeholder={k}
                      aria-label={`Past campaign ${i + 1} ${k}`}
                      value={h[k]}
                      onChange={(e) =>
                        setHistory((rows) =>
                          rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)),
                        )
                      }
                    />
                  ))}
                </div>
              ))}
              <button
                onClick={() =>
                  setHistory((r) => [...r, { spend: "", clicks: "", conversions: "" }])
                }
                className="h-9 rounded-lg border border-border px-4 font-display text-xs font-semibold hover:border-primary hover:text-primary"
              >
                Add a campaign
              </button>
            </div>
          ) : null}
        </div>

        {/* ---------------- verdict ---------------- */}
        <div className="space-y-4">
          <div className="rounded-xl border border-primary/30 bg-primary/10 p-5">
            <div className="label-mono text-primary">Recommended objective</div>
            <div className="mt-1 font-display text-3xl font-bold text-primary">
              {objectiveLabel}
            </div>
            <p className="mt-2 font-mono text-sm">{summarize(verdict, cur, toMicros(budget))}</p>

            <div className="mt-4 rounded-lg border border-border bg-surface p-4">
              <div className="label-mono">What a click is likely to cost</div>
              <div className="mt-2 flex items-baseline gap-2 font-display text-2xl font-bold">
                <span>{fmt(range.lowMicros)}</span>
                <span className="text-base text-muted-foreground">to</span>
                <span>{fmt(range.highMicros)}</span>
              </div>
              <p className="mt-1 font-mono text-sm text-muted-foreground">
                roughly {range.unitsAtLow}–{range.unitsAtHigh} {verdict.bid.unit} for{" "}
                {fmt(toMicros(budget))}
              </p>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{range.note}</p>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{verdict.bid.rationale}</p>
          </div>

          <div
            className={`rounded-xl border p-5 ${
              service.recommendation === "managed"
                ? "border-primary/30 bg-primary/10"
                : "border-border bg-surface-2"
            }`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div className="label-mono">Who should run this</div>
              <label className="flex items-center gap-2">
                <span className="label-mono text-[10px]">Monthly fee</span>
                <input
                  className="h-8 w-24 rounded-md border border-input bg-surface px-2 font-mono text-xs outline-none focus:border-primary"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  inputMode="decimal"
                  aria-label="Monthly management fee"
                />
              </label>
            </div>
            <div className="mt-2 font-display text-xl font-semibold">{service.headline}</div>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {service.reasoning}
            </p>
          </div>

          {verdict.reasoning.length > 0 ? (
            <div className="rounded-xl border border-border bg-surface-2 p-5">
              <div className="label-mono">Why</div>
              <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
                {verdict.reasoning.map((r) => (
                  <li key={r}>· {r}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {verdict.ruledOut.length > 0 ? (
            <div className="rounded-xl border border-border bg-surface-2 p-5">
              <div className="label-mono">Ruled out</div>
              <ul className="mt-3 space-y-3 text-sm text-muted-foreground">
                {verdict.ruledOut.map((r) => (
                  <li key={r.objective}>
                    <span className="font-display font-semibold text-foreground">
                      {r.objective === "impressions" ? "Reach" : "Conversions"}
                    </span>
                    <br />
                    {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {verdict.warnings.map((w) => (
            <div
              key={w.code}
              className={`rounded-xl border p-5 ${
                w.severity === "blocking" || w.severity === "high"
                  ? "border-accent/40 bg-accent/10"
                  : "border-border bg-surface-2"
              }`}
            >
              <div className="label-mono text-accent">
                {w.severity} · {w.code}
              </div>
              <p className="mt-2 text-sm">{w.message}</p>
            </div>
          ))}

          <p className="text-xs leading-relaxed text-muted-foreground">{verdict.basis}</p>

          {/* ---------------- download ---------------- */}
          <div className="rounded-xl border border-border bg-surface p-5">
            <div className="label-mono text-primary">Campaign deployment pack</div>
            <p className="mt-2 text-sm text-muted-foreground">
              {pack.adGroupCount} ad group{pack.adGroupCount === 1 ? "" : "s"} built from your
              approved clusters. Send the plan to your client, then upload the CSV in Ads Manager
              and work down the checklist.
            </p>

            {!pack.exportable ? (
              <p className="mt-3 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs">
                {pack.blockedReason}
              </p>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                disabled={!pack.exportable}
                onClick={() => download(pack.planFileName, pack.planCsv, "text/csv;charset=utf-8")}
                className="h-10 rounded-lg bg-primary px-4 font-display text-sm font-semibold text-primary-foreground disabled:opacity-40"
              >
                Download campaign plan
              </button>
              <button
                disabled={!pack.exportable}
                onClick={() =>
                  download(pack.adGroupFileName, pack.adGroupCsv, "text/csv;charset=utf-8")
                }
                className="h-10 rounded-lg border border-border px-4 font-display text-sm font-semibold hover:border-primary hover:text-primary disabled:opacity-40"
              >
                Download ad-group CSV
              </button>
            </div>

            <p className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
              The ad-group CSV carries ad groups only — the supplied template has no campaign
              budget, objective, schedule or geography, and no ad title, body, URL or image. Those
              are on the checklist below as manual steps. Downloading is not uploading, and
              uploading is not activation.
            </p>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5">
            <div className="label-mono text-primary">Launch checklist</div>
            <p className="mt-2 text-sm text-muted-foreground">
              Tick as you go. Open any row to see the question a client asks about it, and the
              answer.
            </p>
            <div className="mt-4">
              <LaunchChecklist
                verdict={verdict}
                currency={currency.toUpperCase().slice(0, 3) || "USD"}
                budgetLabel={`${currency.toUpperCase().slice(0, 3) || "USD"} ${budget}`}
                bidLabel={`${currency.toUpperCase().slice(0, 3) || "USD"} ${(verdict.bid.maxBidMicros / M).toFixed(2)}`}
                adGroupCount={pack.adGroupCount}
                hasConversionEvent={hasEvent}
                mentionRate={report.mentionRate ?? null}
                probeCount={report.probeCount ?? 0}
              />
            </div>
          </div>
        </div>
      </div>
    </Panel>
  );
}
