/**
 * Campaign deployment pack.
 *
 * Three artifacts, because they have three different readers:
 *   1. campaign-plan.csv  — the client. What will run, and the evidence behind
 *      each ad group, so they can question it before money moves.
 *   2. ad-groups.csv      — Ads Manager. The supplied template, exactly.
 *   3. upload-checklist.md— the operator. Everything the CSV cannot carry,
 *      in the order Ads Manager asks for it, ending with measurement.
 *
 * The pack is deliberately honest about its own limits: the supplied template
 * is ad groups only, so the checklist is not a nicety, it is the other half of
 * the campaign.
 */

import type { PartialReport } from "@/lib/report-types";
import { exportAdGroupCsv, type AdGroupExportInput } from "@/lib/export/adgroup-csv-adapter";
import { serializeCsv } from "@/lib/export/csv";
import { checkAdCopy } from "./ad-copy-check";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";
import { bidRange, serviceModel, type Verdict } from "./budget-planner";
import {
  adGroupName,
  campaignName,
  inferPurposeFromHint,
  purposeForObjective,
  type Purpose,
} from "./naming";

export type PackInput = {
  report: PartialReport;
  verdict: Verdict;
  budgetMicros: number;
  currency: string;
};

export type DeploymentPack = {
  adGroupCount: number;
  exportable: boolean;
  blockedReason: string | null;
  planCsv: string;
  planFileName: string;
  adGroupCsv: string;
  adGroupFileName: string;
  checklist: string;
  checklistFileName: string;
};

const slug = (s: string) =>
  s
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 40) || "campaign";

/**
 * One ad group per approved context hint cluster. The hint carries the
 * situation; the audience label names the shopper job. This is the B2C deck's
 * rule — one ad group, one shopper job — applied to what the report measured.
 */
export function adGroupsFromReport(input: PackInput): AdGroupExportInput[] {
  const hints = input.report.adsReadiness?.contextHints ?? [];
  const brand = input.report.business?.companyName ?? "Campaign";
  const fallback = purposeForObjective(input.verdict.objective);

  return hints.map((h, i) => {
    // The stage comes from what the hint says. Assigning it by position
    // produced a "Research" campaign containing one ad group of every stage,
    // and a Decision label on a hint that was merely fifth in the list.
    const purpose = inferPurposeFromHint(h.hint) ?? fallback;

    return {
      qwickAdGroupId: `qag_${i + 1}`,
      externalAdGroupId: null,
      externalCampaignId: null,
      // One campaign per decision stage, per the B2C playbook. Ad groups in
      // different stages belong in different campaigns, because they are
      // budgeted and judged against different outcomes.
      campaignName: campaignName({
        brand,
        purpose,
        objective: input.verdict.objective,
        version: 1,
      }),
      adGroupName: adGroupName({
        purpose,
        shopperJob: h.audience?.trim() || h.hint.slice(0, 60),
      }),
      maxBidMicros: input.verdict.bid.maxBidMicros,
      currency: input.currency,
      contextHints: [h.hint],
    };
  });
}

/** Distinct campaigns the pack will create, in funnel order. */
export function campaignsInPack(adGroups: readonly AdGroupExportInput[]): string[] {
  return [...new Set(adGroups.map((g) => g.campaignName))];
}

export function buildDeploymentPack(input: PackInput): DeploymentPack {
  const adGroups = adGroupsFromReport(input);
  const name = slug(input.report.business?.companyName ?? "campaign");

  const csv = exportAdGroupCsv(adGroups, { mode: "create" });
  const errors = csv.issues.filter((i) => i.severity === "error");

  let blockedReason: string | null = null;
  if (adGroups.length === 0) {
    blockedReason =
      "No approved context hints yet, so there are no ad groups to build. Run the analysis and approve the hints first.";
  } else if (errors.length > 0) {
    blockedReason = `The export did not validate: ${errors[0]!.message}`;
  }

  return {
    adGroupCount: adGroups.length,
    exportable: blockedReason === null && csv.downloadable,
    blockedReason,
    planCsv: buildPlanCsv(input, adGroups),
    planFileName: `${name}-campaign-plan.csv`,
    adGroupCsv: csv.csv,
    adGroupFileName: `${name}-ad-groups.csv`,
    checklist: buildChecklist(input, adGroups),
    checklistFileName: `${name}-upload-checklist.md`,
  };
}

/** The client-facing sheet. Opens in Excel or Sheets. */
function buildPlanCsv(input: PackInput, adGroups: AdGroupExportInput[]): string {
  const { report, verdict, currency, budgetMicros } = input;
  const objective =
    verdict.objective === "impressions"
      ? "Reach"
      : verdict.objective === "clicks"
        ? "Clicks"
        : "Conversions";

  const rows: string[][] = [
    ["Qwick campaign plan"],
    ["Business", report.business?.companyName ?? ""],
    ["Website", report.url ?? ""],
    ["Objective", objective],
    ["Lifetime budget", `${currency} ${microsToDecimalString(budgetMicros, 2)}`],
    ["Max bid", `${currency} ${microsToDecimalString(verdict.bid.maxBidMicros, 2)}`],
    ...(() => {
      const r = bidRange(
        budgetMicros,
        verdict.bid.maxBidMicros,
        verdict.bid.recommendedByQwick === false,
      );
      return [
        [
          "Likely cost per click",
          `${currency} ${microsToDecimalString(r.lowMicros, 2)} to ${currency} ${microsToDecimalString(r.highMicros, 2)} — the auction decides, not us.`,
        ],
        [
          "Likely volume",
          `roughly ${r.unitsAtLow}-${r.unitsAtHigh} ${verdict.bid.unit}. A band, not a forecast; below the clearing price delivery can be zero.`,
        ],
        ["Range basis", r.note],
      ];
    })(),
    ["Bid basis", verdict.bid.rationale],
    ["Recommendation basis", verdict.basis],
    [
      "Measured mention rate",
      report.probeCount
        ? `${report.mentionRate}% across ${report.probeCount} live probes`
        : "not measured",
    ],
    [],
    ["Why this objective"],
    ...verdict.reasoning.map((r) => ["", r]),
    [],
    ["Ruled out"],
    ...verdict.ruledOut.map((r) => [
      r.objective === "impressions" ? "Reach" : "Conversions",
      r.reason,
    ]),
    [],
    ["Open questions before launch"],
    ...(verdict.warnings.length > 0
      ? verdict.warnings.map((w) => [w.severity, w.message])
      : [["none", "No blocking issues were found for this budget and bid."]]),
    [],
    ["Campaigns"],
    ["Campaign name"],
    ...campaignsInPack(adGroups).map((c) => [c]),
    [],
    ["Ad groups"],
    ["#", "Campaign", "Ad group", "Context hint", "Max bid"],
    ...adGroups.map((g, i) => [
      String(i + 1),
      g.campaignName,
      g.adGroupName,
      g.contextHints.join(" | "),
      `${currency} ${microsToDecimalString(g.maxBidMicros, 2)}`,
    ]),
    [],
    ["Ad copy"],
    ...(adCopyRows(report).length > 0
      ? [
          [
            "Prompt",
            "Title",
            "Title chars",
            "Title status",
            "Body",
            "Body chars",
            "Body status",
            "Can run as written",
            "CTA",
            "Destination",
          ],
          ...adCopyRows(report),
        ]
      : [
          [
            "No ad copy",
            "The Ads Simulator has not produced copy for this report. Ads must be written before this campaign can run.",
          ],
        ]),
    [],
    ...(adCopyProblemRows(report).length > 0
      ? [
          ["Ads that cannot run as written"],
          ["Title", "Field", "Problem", "Severity", "What to do"],
          ...adCopyProblemRows(report),
          [],
          [
            `${adCopyProblemRows(report).length} issue(s) must be resolved before these ads can run. Qwick does not rewrite ad copy — it checks it against the platform limits and refuses to call unrunnable copy ready.`,
          ],
          [],
        ]
      : []),
    ["This plan describes what would be uploaded. Nothing has been uploaded or activated."],
  ];

  return serializeCsv(rows);
}

function buildChecklist(input: PackInput, adGroups: AdGroupExportInput[]): string {
  const { verdict, currency, budgetMicros, report } = input;
  const objective =
    verdict.objective === "impressions"
      ? "Reach"
      : verdict.objective === "clicks"
        ? "Clicks"
        : "Conversions";
  const bid = `${currency} ${microsToDecimalString(verdict.bid.maxBidMicros, 2)}`;

  return `# Upload checklist — ${report.business?.companyName ?? "campaign"}

Downloading is not uploading. Uploading is not activation. Work down this list
in Ads Manager, then confirm in Qwick that it is live.

## 1. Create the campaign (Ads Manager → Create → Create campaign)

The supplied ad-group CSV carries no campaign fields, so these are typed once by hand.

- [ ] Campaign name — at least 3 characters
- [ ] Campaign type — Standard
- [ ] Objective — **${objective}**
- [ ] Lifetime budget — **${currency} ${microsToDecimalString(budgetMicros, 2)}**
- [ ] Start and end date
- [ ] Locations
${verdict.objective === "conversions" ? "- [ ] Conversion event — exactly one active standard event\n" : ""}
## 2. Upload the ad groups (Create → Upload bulk)

- [ ] Upload \`ad-groups.csv\` — ${adGroups.length} row${adGroups.length === 1 ? "" : "s"}
- [ ] Confirm every row imported; the file is not proof that it applied
- [ ] Set **Manual: Max CPC** to ${bid} if the import did not carry it
- [ ] Check the context hints landed as separate hints, not one run-on string

## 3. Create the ads (Create → Create ad)

Also not in the CSV. One ad per ad group.

- [ ] Ad name — organisational only, never shown to a shopper
- [ ] Title — 3 to 50 characters
- [ ] Description — 100 characters maximum; the form warns copy may be truncated
- [ ] Link — resolves, and matches the promise in the title
- [ ] Image — the actual product
- [ ] Landing page query parameters — only \`{campaign_id}\`, \`{ad_group_id}\`, \`{ad_id}\`, \`{ad_account_id}\`, \`{oppref}\`
- [ ] Every price, award and claim in the copy is evidenced on the site

## 4. Measurement — do this before you unpause

A campaign you cannot measure is a campaign you cannot learn from, and at this
budget learning is the entire return.

- [ ] Ads Manager → Tools → Conversions → create a data source
- [ ] Create a conversion event
- [ ] Implement and log the event, then confirm it fires on a real order
- [ ] Link the event to the campaign
- [ ] If browser and server events both fire, confirm they deduplicate
- [ ] Agree the UTM or query-parameter scheme so clicks are attributable
${verdict.objective !== "conversions" ? "\n> Conversions is unavailable until this section is done. Once the event is firing, re-run this planner and the objective may change.\n" : ""}
## 5. Onboarding — access and tracking

Modelled on the SEM onboarding checklist: item, why, when.

| Item | Why | When |
| --- | --- | --- |
| Ads Manager access | MCC-equivalent access for the whole team, not one login | Setup |
| Billing confirmed | Payment method valid and threshold understood | Setup |
| Currency and timezone | Every report and bid is denominated by these | Setup |
| Analytics access | To see what the clicks did after the click | Setup |
| Conversion data source | Ads Manager cannot measure anything without one | Setup |
| Conversion event | Created, implemented, logged, and linked to the campaign | Setup |
| Event validated | Fired on a real order, not just in a test harness | Setup |
| Landing page platform | Named, and someone can publish a new page this week | Setup |
| Product feed | Only if running a product-feed campaign; SFTP, not the API | Setup |
| UTM scheme agreed | So clicks are attributable outside Ads Manager | Setup |
| Reporting cadence | Who reads what, how often, and what decision it drives | Weekly |

## 6. Before you unpause

- [ ] Billing is current — Ads Manager → Billing
- [ ] Currency and timezone match this plan (${currency})
- [ ] Every object is still **paused**
- [ ] The client has seen \`campaign-plan.csv\` and their questions are answered

## 7. After it runs

- [ ] Export cumulative values, daily values, and export for edit
- [ ] Import them into Qwick to reconcile what actually applied
${verdict.warnings.length > 0 ? `\n## Open warnings\n\n${verdict.warnings.map((w) => `- **${w.severity}** — ${w.message}`).join("\n")}\n` : ""}`;
}

/**
 * Ad copy the report already produced, so the client sees the actual ads
 * rather than a promise that someone will write them. Titles and bodies are
 * reported at their real length, because the platform limits are 3-50 and 100
 * and a client should see which ones will need trimming.
 */
function adCopyRows(report: PartialReport): string[][] {
  return (report.adSimulations ?? []).map((s) => {
    const c = checkAdCopy(s.ad.headline, s.ad.body);
    return [
      s.query,
      // The copy, and ONLY the copy. A previous version appended "(33 chars)"
      // into this cell; the annotation then counted toward the length and
      // would have appeared in the live ad.
      c.title,
      String(c.titleChars),
      c.titleStatus,
      c.body,
      String(c.bodyChars),
      c.bodyStatus,
      c.runnable ? "yes" : "NO",
      s.ad.cta,
      s.ad.landingPage,
    ];
  });
}

/** Every reason an ad cannot run as written, listed so none is missed. */
function adCopyProblemRows(report: PartialReport): string[][] {
  const rows: string[][] = [];
  for (const s of report.adSimulations ?? []) {
    const c = checkAdCopy(s.ad.headline, s.ad.body);
    for (const i of c.issues) {
      rows.push([c.title, i.field, i.kind, i.blocking ? "blocking" : "review", i.message]);
    }
  }
  return rows;
}
