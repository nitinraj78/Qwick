import { useMemo, useState } from "react";
import { contentChecksum, importCsv, type ImportResult } from "@/lib/results/import";
import {
  diagnose,
  hasConversionColumn,
  type Confidence,
  type DiagnosisReport,
  type EntityMetrics,
  type Severity,
} from "@/lib/results/diagnose";
import { changesCsv, reviseAdGroupCsv, whatCanBeProduced } from "@/lib/results/revise";
import { optimize } from "@/lib/results/optimize";
import { buildPack, type AdGroupSeed } from "@/lib/results/pack";
import { SalesAttribution } from "./SalesAttribution";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import { parseCsvWithHeader } from "@/lib/export/csv";
import { Panel } from "./primitives";
import type { Measured } from "@/lib/report/evidence-gate";
import type { PartialReport } from "@/lib/report-types";

/**
 * "Did it work" — the screen that gives the product a memory.
 *
 * Everything here runs in the browser on a file the user chose, which is the
 * point: no API key, no connected account, no permission to spend. The three
 * Ads Manager exports are the only integration ChatGPT Ads reliably offers
 * today, so they are the integration.
 *
 * The screen deliberately shows its refusals as prominently as its findings.
 * A tool that says "12 clicks is not enough to judge anything" is worth more
 * than one that ranks three ad groups off 12 clicks, and it is the only claim
 * here that a good prompt cannot reproduce.
 */

const M = 1_000_000;

const CONFIDENCE_COPY: Record<Confidence, { label: string; className: string; blurb: string }> = {
  insufficient_data: {
    label: "Not enough data",
    className: "border-border text-muted-foreground",
    blurb:
      "Below the sample size where this would mean anything. Shown so you know it was checked.",
  },
  signal_emerging: {
    label: "Signal emerging",
    className: "border-accent text-accent",
    blurb: "Enough to be worth watching, not enough to be worth acting on alone.",
  },
  actionable: {
    label: "Actionable",
    className: "border-primary text-primary",
    blurb: "Enough data behind this to act on it.",
  },
};

const SEVERITY_COPY: Record<Severity, string> = {
  blocking: "Stops everything else from being answerable",
  costly: "Costing money right now",
  opportunity: "Working — and being under-used",
  watch: "Worth knowing, not worth acting on yet",
};

function Rate({
  label,
  m,
  format,
}: {
  label: string;
  m: Measured<number>;
  format: (v: number) => string;
}) {
  return (
    <div className="border-t border-border py-2.5 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-4">
        <span className="label-mono">{label}</span>
        <span
          className={`font-mono text-sm ${m.measured ? "text-foreground" : "text-muted-foreground"}`}
        >
          {m.measured ? format(m.value) : "Not measured"}
        </span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {m.measured ? m.basis : m.reason}
      </p>
    </div>
  );
}

function EntityCard({ e }: { e: EntityMetrics }) {
  return (
    <div className="rounded-lg border border-border bg-surface-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-display text-sm font-semibold">{e.entity.label ?? e.entity.id}</div>
        <span className="label-mono text-[10px] text-muted-foreground">{e.entity.id}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-xs sm:grid-cols-4">
        <div>
          <span className="text-muted-foreground">impr </span>
          {e.impressions.toLocaleString()}
        </div>
        <div>
          <span className="text-muted-foreground">clicks </span>
          {e.clicks.toLocaleString()}
        </div>
        <div>
          <span className="text-muted-foreground">spend </span>
          {microsToDecimalString(e.spendMicros)}
        </div>
        <div>
          <span className="text-muted-foreground">conv </span>
          {e.conversionsUnmeasured ? "—" : e.conversions.toLocaleString()}
        </div>
      </div>
      <div className="mt-3">
        <Rate label="Click-through rate" m={e.ctr} format={(v) => `${(v * 100).toFixed(2)}%`} />
        <Rate label="Cost per click" m={e.cpcMicros} format={(v) => microsToDecimalString(v)} />
        <Rate
          label="Conversion rate"
          m={e.conversionRate}
          format={(v) => `${(v * 100).toFixed(2)}%`}
        />
        <Rate
          label="Cost per conversion"
          m={e.cpaMicros}
          format={(v) => microsToDecimalString(v)}
        />
      </div>
    </div>
  );
}

const field =
  "mt-1 h-10 w-full rounded-md border border-input bg-surface px-2 font-mono text-xs outline-none focus:border-primary";

function downloadBytes(name: string, bytes: Uint8Array) {
  // Copy into a plain ArrayBuffer: a Uint8Array over a possibly-shared buffer
  // is not a valid BlobPart under the strict DOM types.
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  const url = URL.createObjectURL(new Blob([buf], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Ad groups read straight out of an Export for edit.
 *
 * Their names and hints are the client's own, so the pack can reprice them
 * without inventing anything.
 */
function forEditSeeds(csv: string): AdGroupSeed[] {
  try {
    const parsed = parseCsvWithHeader(csv, { stripBom: true });
    return parsed.records.map((r) => ({
      externalAdGroupId: r["ad_group_id"] ?? "",
      adGroupName: r["adgroup_name"] ?? "",
      hints: (r["context_hints"] ?? "").split(/\r?\n/).filter((h) => h.trim() !== ""),
    }));
  } catch {
    return [];
  }
}

function download(name: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const button =
  "rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90";

export function ResultsImport({
  adGroups,
  report: source,
}: { adGroups?: readonly AdGroupSeed[]; report?: PartialReport } = {}) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [forEdit, setForEdit] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [aov, setAov] = useState("");
  const [margin, setMargin] = useState("");
  const [cvr, setCvr] = useState("");
  // Bumped on every export, so files and rollbacks stay orderable.
  const [version, setVersion] = useState(1);

  const parsed = useMemo<ImportResult | null>(() => {
    if (!file) return null;
    try {
      return importCsv(file.text);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That file could not be read as CSV.");
      return null;
    }
  }, [file]);

  const report = useMemo<DiagnosisReport | null>(() => {
    if (!file || !parsed || parsed.rows.length === 0) return null;
    const headers = file.text.split(/\r?\n/)[0]?.split(",") ?? [];
    const economics =
      aov.trim() === "" || margin.trim() === "" || cvr.trim() === ""
        ? undefined
        : {
            averageOrderValueMicros: Math.round(Number(aov) * M),
            grossMarginBps: Math.round(Number(margin) * 100),
            conversionRate: Number(cvr) / 100,
          };
    return diagnose({
      rows: parsed.rows,
      granularity: parsed.granularity,
      hasConversionColumn: hasConversionColumn(headers),
      economics,
    });
  }, [file, parsed, aov, margin, cvr]);

  const producible = useMemo(
    () => (report && parsed ? whatCanBeProduced(report, parsed.kind) : null),
    [report, parsed],
  );

  const plan = useMemo(() => {
    if (!report) return null;
    const economics =
      aov.trim() === "" || margin.trim() === "" || cvr.trim() === ""
        ? undefined
        : {
            averageOrderValueMicros: Math.round(Number(aov) * M),
            grossMarginBps: Math.round(Number(margin) * 100),
            conversionRate: Number(cvr) / 100,
          };
    return optimize({ entities: report.entities, economics, version });
  }, [report, aov, margin, cvr, version]);

  const pack = useMemo(() => {
    if (!report || !plan || !parsed) return null;
    const first = parsed.rows[0];
    const campaignId = first?.externalCampaignId ?? "";
    // Ad groups come from an Export for edit when one was supplied, otherwise
    // from the approved clusters. Qwick writes none of its own.
    const seeds: AdGroupSeed[] = forEdit ? forEditSeeds(forEdit.text) : [...(adGroups ?? [])];
    return buildPack({
      version,
      report,
      plan,
      externalCampaignId: campaignId,
      campaignName: first?.observedName ?? "Campaign",
      adGroups: seeds,
      attribution: { landingUrl: source?.url ?? undefined },
      currency: "USD",
      business: source?.business?.companyName ?? undefined,
      website: source?.url ?? undefined,
      objective: "Clicks",
      adCopy: (source?.adSimulations ?? []).map((s) => ({
        prompt: s.query,
        title: s.ad.headline,
        body: s.ad.body,
        cta: s.ad.cta,
        destination: s.ad.landingPage,
      })),
    });
  }, [report, plan, parsed, forEdit, adGroups, version, source]);

  const revision = useMemo(
    () => (report && forEdit ? reviseAdGroupCsv(forEdit.text, report, plan ?? undefined) : null),
    [report, forEdit, plan],
  );

  async function onPickForEdit(f: File | null | undefined) {
    if (!f) return;
    setForEdit({ name: f.name, text: await f.text() });
  }

  async function onPick(f: File | null | undefined) {
    if (!f) return;
    setError(null);
    const text = await f.text();
    const sum = contentChecksum(text);
    if (seen[sum] && seen[sum] !== f.name) {
      setError(
        `This is the same file you already imported as "${seen[sum]}". Importing it twice would double-count every row.`,
      );
      return;
    }
    if (seen[sum]) {
      setError("This exact file has already been imported. Nothing was counted twice.");
    }
    setSeen((s) => ({ ...s, [sum]: f.name }));
    setFile({ name: f.name, text });
  }

  return (
    <Panel
      agent="Results"
      title="Did it work?"
      subtitle="Export from Ads Manager and drop the file here. Nothing is uploaded to us and no account access is needed — the file is read in your browser."
    >
      <div className="space-y-6">
        <label className="block cursor-pointer rounded-lg border border-dashed border-border bg-surface-2 p-6 text-center transition-colors hover:border-primary">
          <input
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            aria-label="Ads Manager export"
            onChange={(e) => void onPick(e.target.files?.[0])}
          />
          <div className="font-display text-sm font-semibold">
            {file ? file.name : "Choose an Ads Manager export"}
          </div>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-muted-foreground">
            In Ads Manager: <span className="font-mono">Export cumulative values</span>,{" "}
            <span className="font-mono">Export daily values</span>, or{" "}
            <span className="font-mono">Export for edit</span>. All three are recognised, and they
            are not treated as the same thing.
          </p>
        </label>

        {error ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground">
            {error}
          </p>
        ) : null}

        {parsed ? (
          <div className="rounded-lg border border-border bg-surface-2 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="label-mono rounded-md border border-primary px-2 py-1 text-primary">
                {parsed.kind.replace(/_/g, " ")}
              </span>
              <span className="label-mono rounded-md border border-border px-2 py-1">
                {parsed.granularity.replace(/_/g, " ")} level
              </span>
              <span className="label-mono text-muted-foreground">{parsed.rows.length} rows</span>
            </div>
            {parsed.notes.map((n) => (
              <p key={n} className="mt-3 text-xs leading-relaxed text-muted-foreground">
                {n}
              </p>
            ))}
            {parsed.problems.map((p) => (
              <p key={p} className="mt-3 text-sm leading-relaxed text-foreground">
                {p}
              </p>
            ))}
          </div>
        ) : null}

        {report ? (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">{report.scopeNote}</p>

            <div className="rounded-lg border border-border bg-surface-2 p-4">
              <div className="label-mono">What a click is worth to you</div>
              <p className="mt-1 text-xs text-muted-foreground">
                Optional, and the most useful three numbers on this page. Without them we can say
                what a click cost; with them we can say whether it was worth paying.
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2">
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
                      className={field}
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

            {plan && plan.bids.length > 0 ? (
              <div className="rounded-lg border border-border bg-surface-2 p-5">
                <h3 className="font-display text-base font-semibold">
                  What to bid, by where in the funnel it sits
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  One bid for every ad group is the flat-bid mistake. A shopper asking where to buy
                  is worth more than one asking what the problem is, so each group is priced from
                  the strongest evidence available to it — its own conversions first, its funnel
                  stage second, a declared assumption last, and the tier is always shown.
                </p>
                <table className="mt-4 w-full text-left font-mono text-xs">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="py-1 pr-3 font-normal">group</th>
                      <th className="py-1 pr-3 font-normal">stage</th>
                      <th className="py-1 pr-3 font-normal">cost now</th>
                      <th className="py-1 pr-3 font-normal">bid</th>
                      <th className="py-1 font-normal">basis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.bids.map((b) => (
                      <tr key={b.entity.id} className="border-t border-border align-top">
                        <td className="py-1.5 pr-3">
                          {b.entity.label ?? b.entity.id}
                          <div className="mt-1 max-w-lg font-sans text-[11px] leading-relaxed text-muted-foreground">
                            {b.reason}
                          </div>
                        </td>
                        <td className="py-1.5 pr-3">{b.purpose ?? "—"}</td>
                        <td className="py-1.5 pr-3 text-muted-foreground">
                          {b.observedCpcMicros === null
                            ? "—"
                            : microsToDecimalString(b.observedCpcMicros)}
                        </td>
                        <td className="py-1.5 pr-3 text-primary">
                          {b.proposedBidMicros === 0
                            ? "—"
                            : microsToDecimalString(b.proposedBidMicros)}
                        </td>
                        <td className="py-1.5">{b.basis.replace(/_/g, " ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {plan.stages.length > 0 ? (
                  <div className="mt-6">
                    <div className="label-mono">Where the budget should sit</div>
                    <table className="mt-2 w-full text-left font-mono text-xs">
                      <thead>
                        <tr className="text-muted-foreground">
                          <th className="py-1 pr-3 font-normal">stage</th>
                          <th className="py-1 pr-3 font-normal">now</th>
                          <th className="py-1 font-normal">proposed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plan.stages.map((st) => (
                          <tr key={st.purpose} className="border-t border-border align-top">
                            <td className="py-1.5 pr-3">
                              {st.purpose}
                              <div className="mt-1 max-w-lg font-sans text-[11px] leading-relaxed text-muted-foreground">
                                {st.reason}
                              </div>
                            </td>
                            <td className="py-1.5 pr-3 text-muted-foreground">
                              {st.currentSharePct}%
                            </td>
                            <td className="py-1.5 text-primary">{st.proposedSharePct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {plan.experiments.length > 0 ? (
                  <div className="mt-6">
                    <div className="label-mono">Test one thing at a time</div>
                    <div className="mt-2 space-y-3">
                      {plan.experiments.map((x) => (
                        <div key={x.id} className="rounded-md border border-border p-3">
                          <div className="text-sm font-semibold">{x.hypothesis}</div>
                          <dl className="mt-2 space-y-1 text-xs leading-relaxed text-muted-foreground">
                            <div>
                              <span className="label-mono">Variable</span>{" "}
                              <span className="font-mono">{x.variable}</span> — {x.change}
                            </div>
                            <div>
                              <span className="label-mono">Success</span> {x.successMetric}
                            </div>
                            <div>
                              <span className="label-mono">Stop rule</span> {x.stopRule}
                            </div>
                          </dl>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {plan.needsInput.map((n) => (
                  <p key={n} className="mt-3 text-sm leading-relaxed text-foreground">
                    {n}
                  </p>
                ))}
                {plan.notes.map((n) => (
                  <p key={n} className="mt-3 text-xs leading-relaxed text-muted-foreground">
                    {n}
                  </p>
                ))}
              </div>
            ) : null}

            {producible && producible.changes ? (
              <div className="rounded-lg border border-primary/40 bg-surface-2 p-5">
                <h3 className="font-display text-base font-semibold">Now take it to the account</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {producible.note}
                </p>

                <div className="mt-4 flex flex-wrap gap-3">
                  {pack && pack.problems.length === 0 ? (
                    <button
                      type="button"
                      className={button}
                      onClick={() => {
                        downloadBytes(pack.filename, pack.bytes);
                        setVersion((v) => v + 1);
                      }}
                    >
                      Download deployment pack v{version}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={button}
                    onClick={() => download("qwick-changes.csv", changesCsv(report))}
                  >
                    Download the change list only
                  </button>
                  {revision?.downloadable ? (
                    <button
                      type="button"
                      className={button}
                      onClick={() => {
                        download(`ad-groups-v${version}.csv`, revision.csv);
                        setVersion((v) => v + 1);
                      }}
                    >
                      Download ad-groups-v{version}.csv
                    </button>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  The pack is a zip containing the measurement setup to install first, the
                  upload-shaped ad-group CSV, the change list for everything that is not a field in
                  that template, and a README with the upload order and what is verified. The change
                  list on its own carries every proposed value with its before, after, evidence and
                  two blank approval columns — Qwick cannot approve its own change.
                </p>
                {pack && pack.problems.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {pack.problems.map((p) => (
                      <p key={p} className="text-sm leading-relaxed text-foreground">
                        {p}
                      </p>
                    ))}
                  </div>
                ) : null}
                {pack && pack.problems.length === 0 && pack.warnings.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {pack.warnings.map((w) => (
                      <p key={w} className="text-xs leading-relaxed text-muted-foreground">
                        {w}
                      </p>
                    ))}
                  </div>
                ) : null}

                {producible.adGroupFile === "needs_for_edit_file" ? (
                  <div className="mt-5 border-t border-border pt-4">
                    <div className="label-mono">To get an upload-ready file</div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      In Ads Manager choose <span className="font-mono">Export for edit</span> at ad
                      group level and drop it here. Qwick rewrites that exact file — same six
                      columns, same rows, new bids, every other cell untouched — and checks its own
                      output cell by cell before letting you download it.
                    </p>
                    <label className="mt-3 block cursor-pointer rounded-lg border border-dashed border-border p-4 text-center transition-colors hover:border-primary">
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="sr-only"
                        aria-label="Export for edit"
                        onChange={(e) => void onPickForEdit(e.target.files?.[0])}
                      />
                      <span className="text-sm font-semibold">
                        {forEdit ? forEdit.name : "Choose your Export for edit"}
                      </span>
                    </label>
                  </div>
                ) : null}

                {revision ? (
                  <div className="mt-4">
                    {revision.problems.map((p) => (
                      <p key={p} className="mt-2 text-sm leading-relaxed text-foreground">
                        {p}
                      </p>
                    ))}
                    {revision.changed.length > 0 ? (
                      <table className="mt-3 w-full text-left font-mono text-xs">
                        <thead>
                          <tr className="text-muted-foreground">
                            <th className="py-1 pr-3 font-normal">ad group</th>
                            <th className="py-1 pr-3 font-normal">field</th>
                            <th className="py-1 pr-3 font-normal">stage</th>
                            <th className="py-1 pr-3 font-normal">before</th>
                            <th className="py-1 font-normal">after</th>
                          </tr>
                        </thead>
                        <tbody>
                          {revision.changed.map((c) => (
                            <tr key={c.adGroupId} className="border-t border-border align-top">
                              <td className="py-1.5 pr-3">
                                {c.adGroupName || c.adGroupId}
                                {c.reason ? (
                                  <div className="mt-1 max-w-md font-sans text-[11px] leading-relaxed text-muted-foreground">
                                    {c.reason}
                                  </div>
                                ) : null}
                              </td>
                              <td className="py-1.5 pr-3">{c.purpose ?? "unlabelled"}</td>
                              <td className="py-1.5 pr-3 text-muted-foreground line-through">
                                {c.before}
                              </td>
                              <td className="py-1.5 text-primary">{c.after}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                    {revision.unchangedRows > 0 ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        {revision.unchangedRows} row
                        {revision.unchangedRows === 1 ? "" : "s"} left exactly as they were.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div>
              <h3 className="font-display text-base font-semibold">
                {report.diagnoses.length === 0
                  ? "Nothing to flag"
                  : `${report.diagnoses.length} finding${report.diagnoses.length === 1 ? "" : "s"}`}
              </h3>
              {report.periodDays ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Over {report.periodDays} days of data.
                </p>
              ) : null}
              {report.diagnoses.length === 0 ? (
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Every check ran and none of them fired. That is a real result, not an empty state.
                </p>
              ) : null}

              <div className="mt-4 space-y-4">
                {report.diagnoses.map((d) => {
                  const rec = report.recommendations.find((r) => r.diagnosisId === d.id);
                  const c = CONFIDENCE_COPY[d.confidence];
                  return (
                    <article
                      key={d.id}
                      className="rounded-lg border border-border bg-surface-2 p-5"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`label-mono rounded-md border px-2 py-1 ${c.className}`}>
                          {c.label}
                        </span>
                        <span className="label-mono text-muted-foreground">
                          {SEVERITY_COPY[d.severity]}
                        </span>
                      </div>
                      <h4 className="mt-3 font-display text-sm font-semibold">{d.symptom}</h4>
                      <dl className="mt-3 space-y-3 text-sm leading-relaxed">
                        <div>
                          <dt className="label-mono">Evidence</dt>
                          <dd className="mt-1 text-muted-foreground">{d.evidence}</dd>
                        </div>
                        <div>
                          <dt className="label-mono">Likely cause — a hypothesis, not a finding</dt>
                          <dd className="mt-1 text-muted-foreground">{d.likelyMechanism}</dd>
                        </div>
                        <div>
                          <dt className="label-mono">How to check</dt>
                          <dd className="mt-1 text-muted-foreground">{d.howToVerify}</dd>
                        </div>
                        {rec ? (
                          <>
                            <div className="border-t border-border pt-3">
                              <dt className="label-mono text-primary">What we recommend</dt>
                              <dd className="mt-1 text-foreground">{rec.action}</dd>
                            </div>
                            {rec.affects.length > 0 ? (
                              <div>
                                <dt className="label-mono">Fields this would change</dt>
                                <dd className="mt-1 font-mono text-xs text-muted-foreground">
                                  {rec.affects.join(", ")}
                                </dd>
                              </div>
                            ) : null}
                            <div>
                              <dt className="label-mono">Expected direction</dt>
                              <dd className="mt-1 text-muted-foreground">
                                {rec.expectedDirection}
                              </dd>
                            </div>
                            <div>
                              <dt className="label-mono">Risk</dt>
                              <dd className="mt-1 text-muted-foreground">{rec.risk}</dd>
                            </div>
                            <div>
                              <dt className="label-mono">Rollback</dt>
                              <dd className="mt-1 text-muted-foreground">{rec.rollback}</dd>
                            </div>
                            <div className="border-t border-border pt-3 text-xs text-muted-foreground">
                              Qwick will not apply this. Nothing on this page changes a live
                              campaign — you make the change in Ads Manager, or export the next
                              version once you approve it.
                            </div>
                          </>
                        ) : null}
                      </dl>
                    </article>
                  );
                })}
              </div>
            </div>

            <SalesAttribution
              platformConversions={report.entities.map((e) => ({
                externalAdGroupId: e.entity.level === "ad_group" ? e.entity.id : null,
                conversions: e.conversionsUnmeasured ? 0 : e.conversions,
              }))}
            />

            <div>
              <h3 className="font-display text-base font-semibold">The numbers behind it</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Raw counts as imported, with every rate showing the denominator it came from. A rate
                with too small a denominator says so rather than rounding to something confident.
              </p>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {report.entities.map((e) => (
                  <EntityCard key={e.entity.id} e={e} />
                ))}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </Panel>
  );
}
