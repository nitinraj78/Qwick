import { describe, expect, it } from "vitest";
import { importOrders, reconcile, revenueByEntity } from "./orders";

/** What a Shopify export looks like once the capture step is installed. */
const SHOPIFY =
  "Name,Created at,Currency,Total,Refunded Amount,qk_campaign_id,qk_ad_group_id,qk_ad_id,oppref\r\n" +
  "#1001,2026-08-01,USD,49.90,0.00,cmpn_1,ag_decision,ad_1,opp_aaa\r\n" +
  "#1002,2026-08-01,USD,24.95,24.95,cmpn_1,ag_decision,ad_1,opp_bbb\r\n" +
  "#1003,2026-08-02,USD,19.99,0.00,cmpn_1,ag_awareness,ad_2,opp_ccc\r\n" +
  "#1004,2026-08-02,USD,74.85,0.00,,,,\r\n";

describe("importing an order export", () => {
  it("reads Shopify's own column names without instructions", () => {
    const r = importOrders(SHOPIFY);
    expect(r.orders).toHaveLength(4);
    expect(r.orders[0]!.orderId).toBe("#1001");
    expect(r.orders[0]!.totalMicros).toBe(49_900_000);
    expect(r.orders[0]!.externalAdGroupId).toBe("ag_decision");
    expect(r.problems).toEqual([]);
  });

  it("counts unattributed orders instead of spreading them across ad groups", () => {
    const r = importOrders(SHOPIFY);
    expect(r.unattributed).toBe(1);
    expect(r.notes.join(" ")).toMatch(/manufacture attribution/i);
  });

  it("says the file is not yet set up rather than that ads produced nothing", () => {
    const none = "Name,Currency,Total\r\n#1,USD,10.00\r\n";
    const r = importOrders(none);
    expect(r.problems.join(" ")).toMatch(/no ad identifier column/i);
    expect(r.problems.join(" ")).toMatch(/would invent attribution/i);
  });

  it("refuses to sum across currencies", () => {
    const mixed =
      "Name,Currency,Total,qk_ad_group_id\r\n#1,USD,10.00,ag_1\r\n#2,EUR,10.00,ag_1\r\n";
    expect(importOrders(mixed).problems.join(" ")).toMatch(/more than one currency/i);
  });

  it("says revenue is gross when the export carries no refunds", () => {
    const noRefund = "Name,Currency,Total,qk_ad_group_id\r\n#1,USD,10.00,ag_1\r\n";
    expect(importOrders(noRefund).notes.join(" ")).toMatch(/revenue below is gross/i);
  });

  it("notes that the platform never sees a refund", () => {
    expect(importOrders(SHOPIFY).notes.join(" ")).toMatch(/never sees a refund/i);
  });

  it("handles a currency symbol and thousands separator", () => {
    const r = importOrders('Name,Total,qk_ad_group_id\r\n#1,"$1,249.50",ag_1\r\n');
    expect(r.orders[0]!.totalMicros).toBe(1_249_500_000);
  });

  it("reports an empty file rather than throwing", () => {
    expect(importOrders("").problems.join(" ")).toMatch(/empty/i);
    expect(importOrders("Name,Total,qk_ad_group_id").problems.join(" ")).toMatch(/no rows/i);
  });
});

describe("revenue by ad group", () => {
  const rows = revenueByEntity(importOrders(SHOPIFY).orders);

  it("nets refunds out of revenue", () => {
    const d = rows.find((r) => r.externalAdGroupId === "ag_decision")!;
    expect(d.orders).toBe(2);
    expect(d.grossMicros).toBe(74_850_000);
    expect(d.refundedMicros).toBe(24_950_000);
    expect(d.netMicros).toBe(49_900_000);
  });

  it("computes average order value from what was actually ordered", () => {
    const d = rows.find((r) => r.externalAdGroupId === "ag_decision")!;
    expect(d.averageOrderValueMicros).toBe(37_425_000);
  });

  it("leaves unattributed orders out of every ad group", () => {
    const total = rows.reduce((a, r) => a + r.grossMicros, 0);
    expect(total).toBe(49_900_000 + 24_950_000 + 19_990_000);
  });

  it("rolls up to campaign level when that is all the order carried", () => {
    const campaignOnly = importOrders(
      "Name,Total,qk_campaign_id\r\n#1,10.00,cmpn_1\r\n#2,10.00,cmpn_1\r\n",
    );
    const r = revenueByEntity(campaignOnly.orders);
    expect(r).toHaveLength(1);
    expect(r[0]!.externalAdGroupId).toBeNull();
    expect(r[0]!.externalCampaignId).toBe("cmpn_1");
  });
});

describe("reconciling the platform against the shop", () => {
  const fromOrders = revenueByEntity(importOrders(SHOPIFY).orders);

  it("calls it a match when both agree", () => {
    const r = reconcile([{ externalAdGroupId: "ag_decision", conversions: 2 }], fromOrders);
    expect(r.find((x) => x.externalAdGroupId === "ag_decision")!.verdict).toBe("match");
  });

  it("blames double counting when the platform reports more", () => {
    const r = reconcile([{ externalAdGroupId: "ag_decision", conversions: 4 }], fromOrders);
    const d = r.find((x) => x.externalAdGroupId === "ag_decision")!;
    expect(d.verdict).toBe("platform_higher");
    expect(d.explanation).toMatch(/fires more than once|deduplication/i);
    expect(d.explanation).toMatch(/look better than it is/i);
  });

  it("blames blocked tracking when the shop recorded more", () => {
    const r = reconcile([{ externalAdGroupId: "ag_decision", conversions: 1 }], fromOrders);
    const d = r.find((x) => x.externalAdGroupId === "ag_decision")!;
    expect(d.verdict).toBe("orders_higher");
    expect(d.explanation).toMatch(/consent banners|ad blockers/i);
    expect(d.explanation).toMatch(/doing better than the platform/i);
  });

  it("says the pixel is broken when the platform saw nothing at all", () => {
    const r = reconcile([], fromOrders);
    const d = r.find((x) => x.externalAdGroupId === "ag_decision")!;
    expect(d.verdict).toBe("no_platform_data");
    expect(d.explanation).toMatch(/sales are real, the measurement is not/i);
  });

  it("never sums the two sources, because that double-counts every order", () => {
    const r = reconcile([{ externalAdGroupId: "ag_decision", conversions: 2 }], fromOrders);
    const d = r.find((x) => x.externalAdGroupId === "ag_decision")!;
    expect(d.platformConversions).toBe(2);
    expect(d.orderFileConversions).toBe(2);
    // Reported side by side, with a difference — not added together.
    expect(d.difference).toBe(0);
  });
});
