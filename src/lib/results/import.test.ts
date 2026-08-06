import { describe, expect, it } from "vitest";
import { contentChecksum, detectGranularity, detectKind, importCsv } from "./import";

/**
 * The three Ads Manager export kinds, written the way they appear in the
 * owner's own screenshots. They are kept apart because mistaking one for
 * another is the single most expensive error this module can make: appending
 * a cumulative snapshot to daily facts double-counts every row.
 */
const DAILY = [
  "date,campaign_id,campaign_name,ad_group_id,adgroup_name,impressions,clicks,spend,conversions",
  "2026-08-01,c_1,Dermasuri|Awareness,ag_1,Awareness|KP on arms,1200,14,12.60,0",
  "2026-08-02,c_1,Dermasuri|Awareness,ag_1,Awareness|KP on arms,980,9,8.10,1",
].join("\r\n");

const CUMULATIVE = [
  "campaign_id,campaign_name,ad_group_id,adgroup_name,impressions,clicks,spend,conversions,revenue",
  "c_1,Dermasuri|Awareness,ag_1,Awareness|KP on arms,2180,23,20.70,1,19.99",
].join("\r\n");

const FOR_EDIT = [
  "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints",
  'ag_1,c_1,Dermasuri|Awareness,Awareness|KP on arms,4.00,"bumps on the back of my arms"',
].join("\r\n");

describe("detectKind", () => {
  it("calls a file with performance and a date column daily facts", () => {
    expect(detectKind(DAILY.split("\r\n")[0]!.split(","))).toBe("daily_values");
  });

  it("calls performance without a date a cumulative snapshot", () => {
    expect(detectKind(CUMULATIVE.split("\r\n")[0]!.split(","))).toBe("cumulative_values");
  });

  it("calls a file with IDs but no performance a configuration export", () => {
    expect(detectKind(FOR_EDIT.split("\r\n")[0]!.split(","))).toBe("for_edit");
  });

  it("refuses to guess at an unrelated file", () => {
    expect(detectKind(["first_name", "email", "signed_up_at"])).toBe("unknown");
  });

  it("is insensitive to header casing and separators", () => {
    expect(detectKind(["Date", "Ad Group ID", "Impressions", "Clicks", "Spend"])).toBe(
      "daily_values",
    );
  });
});

describe("detectGranularity", () => {
  it("takes the most granular ID present", () => {
    expect(detectGranularity(["campaign_id", "ad_group_id", "ad_id", "clicks"])).toBe("ad");
    expect(detectGranularity(["campaign_id", "ad_group_id", "clicks"])).toBe("ad_group");
    expect(detectGranularity(["campaign_id", "clicks"])).toBe("campaign");
  });

  it("reports unknown rather than falling back to names", () => {
    expect(detectGranularity(["campaign_name", "clicks"])).toBe("unknown");
  });
});

describe("importCsv", () => {
  it("reads daily rows with money as integer micros", () => {
    const r = importCsv(DAILY);
    expect(r.kind).toBe("daily_values");
    expect(r.granularity).toBe("ad_group");
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]!.spendMicros).toBe(12_600_000);
    expect(r.rows[0]!.clicks).toBe(14);
    expect(r.rows[0]!.date).toBe("2026-08-01");
    expect(r.rows[0]!.externalAdGroupId).toBe("ag_1");
    expect(r.problems).toEqual([]);
  });

  it("warns that a cumulative export is a snapshot, not daily facts", () => {
    const r = importCsv(CUMULATIVE);
    expect(r.kind).toBe("cumulative_values");
    expect(r.notes.join(" ")).toMatch(/snapshot/i);
    expect(r.notes.join(" ")).toMatch(/double-count/i);
    expect(r.rows[0]!.revenueMicros).toBe(19_990_000);
  });

  it("says a configuration export carries no performance", () => {
    const r = importCsv(FOR_EDIT);
    expect(r.kind).toBe("for_edit");
    expect(r.notes.join(" ")).toMatch(/no impressions, clicks or spend/i);
    expect(r.rows[0]!.clicks).toBeNull();
  });

  it("blocks a file whose rows cannot be joined to anything", () => {
    const r = importCsv("campaign_name,clicks,spend\r\nAwareness,14,12.60");
    expect(r.problems.join(" ")).toMatch(/names are not reliable keys/i);
  });

  it("does not treat a name column as an identifier", () => {
    const r = importCsv(CUMULATIVE);
    expect(r.rows[0]!.observedName).not.toBeNull();
    // The name is carried as a label; the join key is the ID.
    expect(r.rows[0]!.externalAdGroupId).toBe("ag_1");
  });

  it("survives a currency symbol and thousands separators", () => {
    const r = importCsv('ad_group_id,clicks,spend\r\nag_1,"1,204","$1,250.75"');
    expect(r.rows[0]!.clicks).toBe(1204);
    expect(r.rows[0]!.spendMicros).toBe(1_250_750_000);
  });

  it("reads a header-only file as empty rather than as zero performance", () => {
    const r = importCsv("date,ad_group_id,clicks,spend");
    expect(r.rows).toEqual([]);
    expect(r.problems.join(" ")).toMatch(/no rows/i);
  });

  it("reports an empty file instead of throwing", () => {
    expect(importCsv("").problems.join(" ")).toMatch(/empty/i);
  });

  it("keeps a blank metric null instead of coercing it to zero", () => {
    const r = importCsv("date,ad_group_id,clicks,conversions\r\n2026-08-01,ag_1,14,");
    expect(r.rows[0]!.conversions).toBeNull();
    expect(r.rows[0]!.clicks).toBe(14);
  });

  it("tolerates a BOM and LF-only line endings", () => {
    const r = importCsv("﻿date,ad_group_id,clicks\n2026-08-01,ag_1,14");
    expect(r.kind).toBe("daily_values");
    expect(r.rows[0]!.externalAdGroupId).toBe("ag_1");
  });
});

describe("contentChecksum", () => {
  it("is stable for identical content", () => {
    expect(contentChecksum(DAILY)).toBe(contentChecksum(DAILY));
  });

  it("changes when a single digit changes", () => {
    expect(contentChecksum(DAILY)).not.toBe(contentChecksum(DAILY.replace("1200", "1201")));
  });

  it("distinguishes files of the same length with transposed characters", () => {
    expect(contentChecksum("ab")).not.toBe(contentChecksum("ba"));
  });
});
