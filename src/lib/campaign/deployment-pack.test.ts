import { describe, expect, it } from "vitest";
import { buildDeploymentPack, campaignsInPack, adGroupsFromReport } from "./deployment-pack";
import { planCampaign } from "./budget-planner";
import type { PartialReport } from "@/lib/report-types";

const M = 1_000_000;

/** The five hints from the pack the client rejected. */
const HINTS = [
  {
    hint: "Consumers asking how to prep skin for streak-free self-tanner application",
    audience: "Self-Tanning Enthusiasts",
    strength: 5,
  },
  {
    hint: "Users looking for non-chemical treatments to smooth strawberry legs or keratosis pilaris",
    audience: "Body Care Reform Seekers",
    strength: 5,
  },
  {
    hint: "Shoppers looking to replicate Korean spa or Turkish bath exfoliations at home",
    audience: "At-Home Spa Enthusiasts",
    strength: 4,
  },
  {
    hint: "People asking how to quickly remove peeling skin after a sunburn",
    audience: "Sun Care Recovery Shoppers",
    strength: 4,
  },
  {
    hint: "Consumers looking for eco-friendly reusable alternatives to disposable loofahs",
    audience: "Sustainable Beauty Shoppers",
    strength: 3,
  },
];

const report = {
  url: "https://www.dermasuri.com/",
  generatedAt: "2026-08-06T00:00:00.000Z",
  business: { companyName: "Dermasuri" },
  competitors: [],
  mentionRate: 63,
  probeCount: 8,
  probes: [],
  adsReadiness: { ready: true, verdict: "", reasons: [], contextHints: HINTS },
} as unknown as PartialReport;

const verdict = planCampaign({
  budgetMicros: 50 * M,
  currency: "USD",
  maxBidMicros: null,
  hasActiveStandardConversionEvent: false,
  history: [],
  historyAnswered: false,
  measuredMentionRate: 63,
  probeCount: 8,
});

const pack = buildDeploymentPack({ report, verdict, budgetMicros: 50 * M, currency: "USD" });
const groups = adGroupsFromReport({ report, verdict, budgetMicros: 50 * M, currency: "USD" });

describe("the defects the client rejected", () => {
  it("no longer puts every funnel stage inside one campaign", () => {
    // Before: campaign was "Dermasuri | Research | Clicks | v1" and contained
    // Awareness, Research, Compare, Evaluate and Decision ad groups.
    for (const g of groups) {
      const campaignStage = g.campaignName.split("|")[1]?.trim();
      const adGroupStage = g.adGroupName.split("|")[0]?.trim();
      expect(adGroupStage).toBe(campaignStage);
    }
  });

  it("splits into one campaign per stage rather than one campaign for all", () => {
    expect(campaignsInPack(groups).length).toBeGreaterThan(0);
    expect(new Set(groups.map((g) => g.campaignName)).size).toBe(
      new Set(groups.map((g) => g.adGroupName.split("|")[0]!.trim())).size,
    );
  });

  it("does not label the eco-friendly hint Decision just for being fifth", () => {
    const fifth = groups[4]!;
    expect(fifth.adGroupName.startsWith("Decision")).toBe(false);
  });

  it("blocks the plan when campaign history was never answered", () => {
    expect(verdict.warnings.some((w) => w.code === "history_unanswered")).toBe(true);
    expect(pack.planCsv).toMatch(/history has not been provided|UNKNOWN campaign history/i);
  });

  it("never leaves the open-questions section blank", () => {
    expect(pack.planCsv).toMatch(/Open questions before launch/);
    const after = pack.planCsv.split("Open questions before launch")[1] ?? "";
    expect(after.trimStart().slice(0, 40)).not.toMatch(/^\r?\n\r?\n/);
  });

  it("names the missing ad copy instead of staying silent about it", () => {
    expect(pack.planCsv).toMatch(/Ads must be written before this campaign can run/);
  });

  it("still produces a downloadable, validated ad-group CSV", () => {
    expect(pack.exportable).toBe(true);
    expect(pack.adGroupCsv.split("\r\n")[0]).toBe(
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints",
    );
  });
});
