/**
 * The next campaign, in the format the client already reads.
 *
 * The change list was the wrong primary artifact. A row saying
 * `field=ad.target_url, proposed_value=(blank)` is a note to a developer, not
 * a recommendation to an advertiser — it tells you a decision was made without
 * showing you the thing that decision produces.
 *
 * What an advertiser wants after a campaign has run is the same two files they
 * got before it ran, one version later, with the results folded in: a plan
 * they can read and a CSV they can upload. So this emits exactly that shape,
 * plus one section the first version could not have — what changed since v1,
 * and which measurement caused each change.
 *
 * The change list still exists. It is demoted to a supporting file for the
 * fields no template carries, which is what it always was.
 */

import { serializeCsv } from "@/lib/export/csv";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import { checkAdCopy } from "@/lib/campaign/ad-copy-check";
import { purposeOfAdGroup, type OptimizationPlan } from "./optimize";
import { bidForAdGroupRow } from "./optimize";
import type { DiagnosisReport } from "./diagnose";
import type { AdGroupSeed } from "./pack";

export type PriorAdGroup = AdGroupSeed & {
  /** What this group is bid at today, from the Export for edit. */
  currentBidMicros: number | null;
};

export type AdCopyDraft = {
  prompt: string;
  title: string;
  body: string;
  cta: string;
  destination: string;
};

export type NextCampaignInput = {
  version: number;
  business: string;
  website: string;
  currency: string;
  objective: string;
  budgetMicros: number | null;
  externalCampaignId: string;
  campaignName: string;
  report: DiagnosisReport;
  plan: OptimizationPlan;
  adGroups: readonly PriorAdGroup[];
  adCopy?: readonly AdCopyDraft[] | undefined;
};

export type BidChange = {
  adGroupName: string;
  purpose: string;
  beforeMicros: number | null;
  afterMicros: number;
  reason: string;
};

/** Every bid the next version proposes, against what is set today. */
export function bidChanges(input: NextCampaignInput): BidChange[] {
  const out: BidChange[] = [];
  for (const g of input.adGroups) {
    const priced = bidForAdGroupRow({
      adGroupId: g.externalAdGroupId,
      adGroupName: g.adGroupName,
      currentBidMicros: g.currentBidMicros,
      plan: input.plan,
    });
    if (!priced) continue;
    out.push({
      adGroupName: g.adGroupName,
      purpose: purposeOfAdGroup(g.adGroupName) ?? "unlabelled",
      beforeMicros: g.currentBidMicros,
      afterMicros: priced.proposedBidMicros,
      reason: priced.reason,
    });
  }
  return out;
}

const money = (currency: string, micros: number | null) =>
  micros === null ? "not set" : `${currency} ${microsToDecimalString(micros)}`;

/**
 * The plan, in the same layout as the pre-launch one so it reads as the next
 * version of a familiar document rather than a new kind of report.
 */
export function nextCampaignPlanCsv(input: NextCampaignInput): string {
  const { currency, version, report, plan } = input;
  const changes = bidChanges(input);
  const changed = changes.filter((c) => c.beforeMicros !== c.afterMicros);
  const t = report.totals;

  const rows: (string[] | [])[] = [
    [`Qwick campaign plan — version ${version}`],
    ["Business", input.business],
    ["Website", input.website],
    ["Campaign", `${input.campaignName} (${input.externalCampaignId})`],
    ["Objective", input.objective],
    ["Lifetime budget", money(currency, input.budgetMicros)],
    [
      "Bid",
      changed.length > 0
        ? `Per ad group — no longer one number for every group. See "Bids in this version" below.`
        : "Unchanged from the previous version.",
    ],
    [
      "Break-even cost per click",
      plan.breakEvenCpcMicros === null
        ? "Unknown — order value, margin and site conversion rate have not been supplied, so no bid here can be justified by what a click is worth."
        : `${money(currency, plan.breakEvenCpcMicros)} — your order value x margin x conversion rate. Any bid above it loses money on a first order.`,
    ],
    [
      "This version is based on",
      `${t.impressions} impressions, ${t.clicks} clicks, ${money(currency, t.spendMicros)} spent${
        t.conversionsUnmeasured ? ", conversions NOT measured" : `, ${t.conversions} conversions`
      }${report.periodDays ? ` over ${report.periodDays} days` : ""}. No industry benchmarks are used.`,
    ],
    [],
  ];

  // --- what changed, and why. The section the first version could not have.
  rows.push(["What changed since the previous version"]);
  if (changed.length === 0) {
    rows.push([
      "Nothing",
      "The results do not justify a change yet. Re-import once there is more data — acting on this sample would be guessing with extra steps.",
    ]);
  } else {
    rows.push(["Ad group", "Stage", "Bid before", "Bid now", "Why"]);
    for (const c of changed) {
      rows.push([
        c.adGroupName,
        c.purpose,
        money(currency, c.beforeMicros),
        money(currency, c.afterMicros),
        c.reason,
      ]);
    }
  }
  rows.push([]);

  // --- what the results said, so the changes are traceable.
  rows.push(["What the results showed"]);
  for (const d of report.diagnoses) {
    rows.push([d.severity, d.symptom, d.evidence, d.likelyMechanism]);
  }
  if (report.diagnoses.length === 0) {
    rows.push(["none", "Every check ran and none of them fired."]);
  }
  rows.push([]);

  // --- budget across the funnel.
  if (plan.stages.length > 0) {
    rows.push(["Budget across the funnel"]);
    rows.push(["Stage", "Share now", "Proposed share", "Why"]);
    for (const s of plan.stages) {
      rows.push([s.purpose, `${s.currentSharePct}%`, `${s.proposedSharePct}%`, s.reason]);
    }
    rows.push([]);
  }

  // --- the ad groups as they will be uploaded.
  rows.push(["Bids in this version"]);
  rows.push(["#", "Ad group", "Stage", "Max bid", "Context hints"]);
  changes.forEach((c, i) => {
    const g = input.adGroups.find((x) => x.adGroupName === c.adGroupName);
    rows.push([
      String(i + 1),
      c.adGroupName,
      c.purpose,
      money(currency, c.afterMicros),
      (g?.hints ?? []).join(" | "),
    ]);
  });
  rows.push([]);

  // --- ad copy, checked rather than merely measured.
  if (input.adCopy && input.adCopy.length > 0) {
    rows.push(["Ad copy"]);
    rows.push([
      "Prompt",
      "Title",
      "Title chars",
      "Body",
      "Body chars",
      "Can run as written",
      "CTA",
      "Destination",
    ]);
    const problems: string[][] = [];
    for (const a of input.adCopy) {
      const c = checkAdCopy(a.title, a.body);
      rows.push([
        a.prompt,
        c.title,
        String(c.titleChars),
        c.body,
        String(c.bodyChars),
        c.runnable ? "yes" : "NO",
        a.cta,
        a.destination,
      ]);
      for (const i of c.issues) problems.push([c.title, i.field, i.kind, i.message]);
    }
    rows.push([]);
    if (problems.length > 0) {
      rows.push(["Ads that cannot run as written"]);
      rows.push(["Title", "Field", "Problem", "What to do"]);
      rows.push(...problems);
      rows.push([]);
    }
  }

  if (plan.experiments.length > 0) {
    rows.push(["Test one thing at a time"]);
    rows.push(["Hypothesis", "Variable", "Change", "Success", "Stop rule"]);
    for (const x of plan.experiments) {
      rows.push([x.hypothesis, x.variable, x.change, x.successMetric, x.stopRule]);
    }
    rows.push([]);
  }

  rows.push([
    `This plan describes version ${version}. Nothing has been uploaded or activated. Upload the ad-group CSV beside this file to apply it.`,
  ]);

  return serializeCsv(rows as string[][]);
}
