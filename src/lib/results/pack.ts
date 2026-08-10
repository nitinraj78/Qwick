/**
 * The deployment pack: one download that is actually actionable.
 *
 * Two complaints drove this, both fair. The change list and the performance
 * export "are not compatible" — true, because a change list is a work order,
 * not an upload file, and nothing in the download could be uploaded anywhere.
 * And the measurement setup lived on a screen while the download knew nothing
 * about it, so the one thing that has to happen before any of this measures
 * anything was the one thing you could not take away with you.
 *
 * So the pack contains, in the order they are done:
 *
 *   README.txt                  upload order, and what is verified vs assumed
 *   1-measurement-setup.txt     what to install, where, and how to prove it
 *   2-campaign-plan-v{n}.csv    the next campaign, in the format already read
 *   3-ad-groups-v{n}.csv        the six-column template, upload-shaped
 *   4-changes-by-hand.csv       the fields no upload template carries
 *
 * The ad-group CSV is the only file here Qwick will call upload-shaped, and
 * only because that template came from the account itself. Everything else is
 * explicitly a work order or a reference.
 */

import { serializeCsv, parseCsvWithHeader } from "@/lib/export/csv";
import { AD_GROUP_CSV_HEADER, serializeHints } from "@/lib/export/adgroup-csv-adapter";
import {
  BLANK_ID_MEANS_CREATE,
  CONTEXT_HINT_CSV_SERIALIZATION,
  microsToDecimalString,
} from "@/lib/platform/openai-ads-facts";
import { attributionPlan, type AttributionInput } from "@/lib/measurement/attribution";
import { bidForAdGroupRow, type OptimizationPlan } from "./optimize";
import { changesCsv } from "./revise";
import type { DiagnosisReport } from "./diagnose";
import { zip, type ZipEntry } from "@/lib/export/zip";
import { nextCampaignPlanCsv, type AdCopyDraft, type PriorAdGroup } from "./next-campaign";
import { adGroupName, inferPurposeFromHint } from "@/lib/campaign/naming";
import type { PartialReport } from "@/lib/report-types";

export type AdGroupSeed = {
  /** Blank for a new group. Preserved for an existing one. */
  externalAdGroupId: string;
  adGroupName: string;
  hints: string[];
  /** What it is bid at today, when an Export for edit supplied it. */
  currentBidMicros?: number | null;
};

export type PackBuild = {
  files: ZipEntry[];
  bytes: Uint8Array;
  filename: string;
  problems: string[];
  warnings: string[];
};

export type PackInput = {
  version: number;
  report: DiagnosisReport;
  plan: OptimizationPlan;
  /** Real campaign ID from the imported export. Never invented. */
  externalCampaignId: string;
  campaignName: string;
  /** Ad groups to write. Empty means the file cannot be produced. */
  adGroups: readonly AdGroupSeed[];
  attribution?: AttributionInput | undefined;
  currency?: string | undefined;
  /** Shown in the plan so the client reads a familiar document. */
  business?: string | undefined;
  website?: string | undefined;
  objective?: string | undefined;
  budgetMicros?: number | null | undefined;
  adCopy?: readonly AdCopyDraft[] | undefined;
};

/**
 * The ad-group file, priced per funnel stage.
 *
 * Every row's bid comes from `bidForAdGroupRow`, so a group named for its
 * stage gets that stage's price and a group that is not named gets unweighted
 * break-even and is told why. No row is written without a bid.
 */
export function adGroupCsv(input: PackInput): { csv: string; warnings: string[] } {
  const warnings: string[] = [];
  const rows: string[][] = [[...AD_GROUP_CSV_HEADER]];

  const creating = input.adGroups.some((g) => g.externalAdGroupId.trim() === "");
  if (creating && BLANK_ID_MEANS_CREATE.verified === false) {
    warnings.push(
      "Some rows have a blank ad_group_id, which is how a new ad group is normally created — but that behaviour has not been confirmed against a real import of this template. Upload one row first and check what happens before uploading the rest.",
    );
  }
  if (CONTEXT_HINT_CSV_SERIALIZATION.verified === false) {
    warnings.push(
      "How multiple context hints should be separated in one cell is still unverified. Any group below with more than one hint uses Qwick's current best guess. One real Export for edit from your account settles this permanently.",
    );
  }

  for (const g of input.adGroups) {
    const priced = bidForAdGroupRow({
      adGroupId: g.externalAdGroupId,
      adGroupName: g.adGroupName,
      currentBidMicros: null,
      plan: input.plan,
    });
    if (!priced) {
      warnings.push(
        `"${g.adGroupName}" has no bid, because a click's value is unknown until order value, margin and conversion rate are supplied. The row is left out rather than written with a guessed number.`,
      );
      continue;
    }
    rows.push([
      g.externalAdGroupId,
      input.externalCampaignId,
      input.campaignName,
      g.adGroupName,
      microsToDecimalString(priced.proposedBidMicros),
      serializeHints(g.hints, "newline"),
    ]);
  }

  return { csv: serializeCsv(rows), warnings };
}

function measurementText(input: PackInput): string {
  const plan = attributionPlan({ currency: input.currency ?? "USD", ...(input.attribution ?? {}) });
  const lines: string[] = [
    "SALES ATTRIBUTION SETUP",
    "=======================",
    "",
    "Do this first. Until it is done, every number in the rest of this pack is",
    "an assumption: a bid cannot be priced from what a click returned, and cost",
    "per order cannot be compared to what an order is worth.",
    "",
  ];

  plan.steps.forEach((s, i) => {
    lines.push(
      `${"-".repeat(72)}`,
      `STEP ${i + 1}. ${s.title}${s.blocking ? "  [REQUIRED]" : "  [recommended]"}`,
      "",
      s.whereToPaste ? `WHERE: ${s.whereToPaste}` : "",
      "",
      `WHY: ${s.why}`,
      "",
    );
    if (s.code) lines.push("CODE:", "", s.code, "");
    lines.push(
      `HOW TO PROVE IT WORKED: ${s.verify}`,
      "",
      `HOW IT FAILS WITHOUT TELLING YOU: ${s.failsSilentlyWhen}`,
      "",
      `SOURCE: ${s.source}`,
      "",
    );
  });

  lines.push(
    "=".repeat(72),
    "WHAT QWICK WILL NOT TELL YOU",
    "",
    ...plan.caveats.map((c) => `- ${c}`),
    "",
  );

  return lines.filter((l) => l !== undefined).join("\n");
}

function readme(input: PackInput, adGroupWarnings: string[], rowCount: number): string {
  return [
    `QWICK DEPLOYMENT PACK — version ${input.version}`,
    "=".repeat(72),
    "",
    `Campaign: ${input.campaignName} (${input.externalCampaignId})`,
    `Ad group rows: ${rowCount}`,
    "",
    "ORDER OF WORK",
    "",
    "1. 1-measurement-setup.txt — install and verify tracking. Do this before",
    "   spending anything further. Nothing else in this pack can be judged",
    "   without it.",
    "2. 2-campaign-plan-v" + input.version + ".csv — read this. It is the same",
    "   plan you had before launch, one version later, with a section showing",
    "   exactly what changed since the last version and which measurement",
    "   caused each change.",
    "3. 3-ad-groups-v" + input.version + ".csv — upload into ChatGPT Ads Manager.",
    "   This is the only file here shaped for upload, and only because the",
    "   template came from your own account. It applies the plan above.",
    "4. 4-changes-by-hand.csv — everything that is NOT a field in that template.",
    "   Done by hand in Ads Manager. The last two columns are blank on purpose:",
    "   they are your approval record.",
    "",
    "WHAT IS VERIFIED, AND WHAT IS NOT",
    "",
    "Verified against your own account or published documentation:",
    "  - the six ad-group columns and their order",
    "  - every measurement snippet, endpoint and event name",
    "  - the bid arithmetic, from the economics you supplied",
    "",
    "Not verified, and flagged wherever it matters:",
    ...(adGroupWarnings.length > 0 ? adGroupWarnings.map((w) => `  - ${w}`) : ["  - (nothing)"]),
    "",
    "WHAT THIS PACK DOES NOT CONTAIN",
    "",
    "Campaign budget, objective, schedule, geography, conversion goal, ad",
    "titles, ad bodies, destination URLs and images. The supplied ad-group",
    "template carries none of those columns, and no verified template for them",
    "exists. Qwick will not invent a file format for a system that spends",
    "money — those fields are set in Ads Manager, and 3-changes.csv lists the",
    "ones it has an opinion about.",
    "",
    "ROLLBACK",
    "",
    "Keep the previous version of this pack. Every file is versioned, and the",
    "ad-group file can be re-uploaded with the earlier bids to undo a change.",
    "",
  ].join("\n");
}

export function buildPack(input: PackInput): PackBuild {
  const problems: string[] = [];

  if (input.externalCampaignId.trim() === "") {
    problems.push(
      "No campaign ID. The ad-group file cannot be written without it — a row that points at no campaign would be rejected, or worse, land somewhere unintended.",
    );
  }
  if (input.adGroups.length === 0) {
    problems.push(
      "No ad groups to write. Either upload an Export for edit so existing groups can be repriced, or approve the opportunity clusters so new ones can be created from real customer questions. Qwick will not invent ad groups or the hints inside them.",
    );
  }

  const { csv, warnings } = adGroupCsv(input);
  const rowCount = Math.max(0, parseCsvWithHeader(csv).records.length);

  const planCsv = nextCampaignPlanCsv({
    version: input.version,
    business: input.business ?? input.campaignName,
    website: input.website ?? "",
    currency: input.currency ?? "USD",
    objective: input.objective ?? "Clicks",
    budgetMicros: input.budgetMicros ?? null,
    externalCampaignId: input.externalCampaignId,
    campaignName: input.campaignName,
    report: input.report,
    plan: input.plan,
    adGroups: input.adGroups.map<PriorAdGroup>((g) => ({
      ...g,
      currentBidMicros: g.currentBidMicros ?? null,
    })),
    adCopy: input.adCopy,
  });

  const files: ZipEntry[] = [
    { name: "README.txt", content: readme(input, warnings, rowCount) },
    { name: "1-measurement-setup.txt", content: measurementText(input) },
    // The two files the client already knows how to read, one version later.
    { name: `2-campaign-plan-v${input.version}.csv`, content: planCsv },
    { name: `3-ad-groups-v${input.version}.csv`, content: csv },
    // Demoted: the fields no upload template carries. A supporting file, which
    // is what it always was -- leading with it told the client what Qwick had
    // decided without showing them the campaign that decision produces.
    { name: "4-changes-by-hand.csv", content: changesCsv(input.report) },
  ];

  return {
    files,
    bytes: zip(files),
    filename: `qwick-deployment-pack-v${input.version}.zip`,
    problems,
    warnings,
  };
}

/**
 * Ad groups from the research Qwick already did.
 *
 * The results screen was shipping "No ad groups to write" on an account that
 * had a full opportunity map sitting one screen away. From the client's side
 * that reads as the product forgetting its own work: they uploaded a campaign
 * export, which of course only describes the campaign, and were told to go
 * find ad groups Qwick itself had produced.
 *
 * These are the same groups the pre-launch pack was built from — the same
 * names, the same hints, the client's own approved research — so the file
 * after results is the file before results with new bids. Nothing is invented
 * here: a group exists only where a real context hint exists.
 */
export function adGroupSeedsFromReport(report: PartialReport): AdGroupSeed[] {
  const hints = report.adsReadiness?.contextHints ?? [];
  return hints.map((h) => ({
    externalAdGroupId: "",
    adGroupName: adGroupName({
      purpose: inferPurposeFromHint(h.hint) ?? "Research",
      shopperJob: h.audience || h.hint,
    }),
    hints: [h.hint],
    currentBidMicros: null,
  }));
}
