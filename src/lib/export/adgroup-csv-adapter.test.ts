import { describe, expect, it } from "vitest";
import { parseCsvWithHeader } from "./csv";
import {
  AD_GROUP_CSV_HEADER,
  adGroupCsvTemplate,
  adapterReadiness,
  deserializeHints,
  exportAdGroupCsv,
  hintCollidesWithSeparator,
  serializeHints,
  type AdGroupExportInput,
} from "./adgroup-csv-adapter";

function adGroup(overrides: Partial<AdGroupExportInput> = {}): AdGroupExportInput {
  return {
    qwickAdGroupId: "qag_001",
    externalAdGroupId: "adgrp_abc123",
    externalCampaignId: "cmp_xyz789",
    campaignName: "Summer 2026",
    adGroupName: "Bike commuter messenger bags",
    maxBidMicros: 4_000_000,
    currency: "USD",
    contextHints: [
      "An adult buying their first cycling water bottle who is unsure about sizing",
      "Commuting by bike and needing water resistance without a sweaty back",
    ],
    ...overrides,
  };
}

const errorsOf = (issues: { severity: string; code: string }[]) =>
  issues.filter((i) => i.severity === "error").map((i) => i.code);

describe("template contract", () => {
  it("freezes the supplied header exactly and in order", () => {
    expect(AD_GROUP_CSV_HEADER.join(",")).toBe(
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints",
    );
  });

  it("reproduces the supplied header-only template byte for byte", () => {
    expect(adGroupCsvTemplate()).toBe(
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n",
    );
  });

  it("writes the header as the first line of every export", () => {
    const { csv } = exportAdGroupCsv([adGroup()], { mode: "update" });
    expect(csv.split("\r\n")[0]).toBe(AD_GROUP_CSV_HEADER.join(","));
  });
});

describe("honest readiness reporting", () => {
  it("never claims production readiness while the hint format is unverified", () => {
    const readiness = adapterReadiness("update");
    expect(readiness.productionReady).toBe(false);
    expect(readiness.reasons.join(" ")).toMatch(/unverified format/i);
  });

  it("adds a second caveat in create mode about blank IDs", () => {
    expect(adapterReadiness("create").reasons.length).toBeGreaterThan(
      adapterReadiness("update").reasons.length,
    );
  });
});

describe("hint serialization", () => {
  it("round-trips hints through every strategy that can carry them", () => {
    const hints = ["dry skin routines", "shower routines", "spa at home"];
    for (const strategy of ["newline", "comma", "semicolon", "json"] as const) {
      expect(deserializeHints(serializeHints(hints, strategy), strategy)).toEqual(hints);
    }
  });

  it("detects that a comma-bearing hint cannot survive comma serialization", () => {
    expect(hintCollidesWithSeparator("keratosis pilaris (KP), strawberry legs", "comma")).toBe(
      true,
    );
    expect(hintCollidesWithSeparator("keratosis pilaris (KP), strawberry legs", "newline")).toBe(
      false,
    );
    expect(hintCollidesWithSeparator("keratosis pilaris (KP), strawberry legs", "json")).toBe(
      false,
    );
  });

  it("returns an empty array for an empty cell rather than one blank hint", () => {
    expect(deserializeHints("", "newline")).toEqual([]);
    expect(deserializeHints("", "comma")).toEqual([]);
  });

  it("rejects a JSON cell that is not an array of strings", () => {
    expect(() => deserializeHints('{"a":1}', "json")).toThrow(TypeError);
    expect(() => deserializeHints("[1,2]", "json")).toThrow(TypeError);
  });
});

/* ------------------------------------------------------------------ *
 * Master Instructions §17 Scenario E — CSV edge cases
 * ------------------------------------------------------------------ */

describe("Scenario E — CSV edge cases", () => {
  it("carries multiple context hints and recovers them exactly", () => {
    const input = adGroup({
      contextHints: ["first hint", "second hint", "third hint", "fourth hint", "fifth hint"],
    });
    const result = exportAdGroupCsv([input], { mode: "update" });
    expect(result.downloadable).toBe(true);

    const { records } = parseCsvWithHeader(result.csv);
    expect(deserializeHints(records[0]!["context_hints"]!, result.hintSerialization)).toEqual(
      input.contextHints,
    );
  });

  it("survives commas inside every text field", () => {
    const input = adGroup({
      campaignName: "Summer 2026, Phase 2",
      adGroupName: "Bags, backpacks, and totes",
      contextHints: ["dry skin, flaky skin, rough texture"],
    });
    const result = exportAdGroupCsv([input], { mode: "update", hintSerialization: "newline" });
    expect(result.downloadable).toBe(true);

    const { records } = parseCsvWithHeader(result.csv);
    expect(records[0]!["campaign_name"]).toBe("Summer 2026, Phase 2");
    expect(records[0]!["adgroup_name"]).toBe("Bags, backpacks, and totes");
  });

  it("survives quotation marks", () => {
    const input = adGroup({
      adGroupName: 'The "everyday" glove',
      contextHints: ['shoppers asking for a "gentle" exfoliator'],
    });
    const result = exportAdGroupCsv([input], { mode: "update" });
    expect(result.downloadable).toBe(true);
    expect(result.csv).toContain('""everyday""');

    const { records } = parseCsvWithHeader(result.csv);
    expect(records[0]!["adgroup_name"]).toBe('The "everyday" glove');
  });

  it("survives embedded newlines inside a field", () => {
    const input = adGroup({
      contextHints: ["hint one", "hint two"],
    });
    const result = exportAdGroupCsv([input], { mode: "update", hintSerialization: "newline" });
    expect(result.downloadable).toBe(true);
    // The cell genuinely contains a newline, so it must be quoted.
    expect(result.csv).toContain('"hint one\nhint two"');
  });

  it("survives non-ASCII characters including astral-plane emoji", () => {
    const input = adGroup({
      campaignName: "Été 2026 · 護膚",
      adGroupName: "Крем для сухой кожи 💧",
      contextHints: ["ハマム式の角質ケア", "peaux sèches en hiver"],
    });
    const result = exportAdGroupCsv([input], { mode: "update" });
    expect(result.downloadable).toBe(true);

    const { records } = parseCsvWithHeader(result.csv);
    expect(records[0]!["campaign_name"]).toBe("Été 2026 · 護膚");
    expect(records[0]!["adgroup_name"]).toBe("Крем для сухой кожи 💧");
  });

  it("leaves IDs blank in create mode", () => {
    const result = exportAdGroupCsv([adGroup()], { mode: "create" });
    const { records } = parseCsvWithHeader(result.csv);
    expect(records[0]!["ad_group_id"]).toBe("");
    expect(records[0]!["campaign_id"]).toBe("");
    // The names still travel, so the row is identifiable to a human.
    expect(records[0]!["adgroup_name"]).toBe("Bike commuter messenger bags");
  });

  it("preserves real platform IDs in update mode", () => {
    const result = exportAdGroupCsv([adGroup()], { mode: "update" });
    const { records } = parseCsvWithHeader(result.csv);
    expect(records[0]!["ad_group_id"]).toBe("adgrp_abc123");
    expect(records[0]!["campaign_id"]).toBe("cmp_xyz789");
  });

  it("refuses to export in update mode without real platform IDs", () => {
    const result = exportAdGroupCsv(
      [adGroup({ externalAdGroupId: null, externalCampaignId: null })],
      { mode: "update" },
    );
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("missing_external_ad_group_id");
    expect(errorsOf(result.issues)).toContain("missing_external_campaign_id");
  });

  it("converts integer micros to the exact decimal the importer expects", () => {
    const cases: [number, string][] = [
      [4_000_000, "4.00"],
      [1_250_000, "1.25"],
      [60_000, "0.06"],
      [12_340_000, "12.34"],
      [1, "0.00"],
    ];
    for (const [micros, expected] of cases) {
      const result = exportAdGroupCsv([adGroup({ maxBidMicros: micros })], { mode: "update" });
      const { records } = parseCsvWithHeader(result.csv);
      expect(records[0]!["max_bid"]).toBe(expected);
    }
  });

  it("warns rather than silently rounding a bid finer than the export precision", () => {
    const result = exportAdGroupCsv([adGroup({ maxBidMicros: 4_004_000 })], { mode: "update" });
    expect(result.issues.map((i) => i.code)).toContain("bid_precision_loss");
    expect(result.downloadable).toBe(true);
  });

  it("blocks a duplicate platform ad group ID", () => {
    const result = exportAdGroupCsv(
      [adGroup({ qwickAdGroupId: "qag_1" }), adGroup({ qwickAdGroupId: "qag_2" })],
      { mode: "update" },
    );
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("duplicate_external_ad_group_id");
  });

  it("warns about duplicate name pairs without blocking, since names are labels", () => {
    const result = exportAdGroupCsv(
      [
        adGroup({ qwickAdGroupId: "qag_1", externalAdGroupId: "adgrp_1" }),
        adGroup({ qwickAdGroupId: "qag_2", externalAdGroupId: "adgrp_2" }),
      ],
      { mode: "update" },
    );
    expect(result.downloadable).toBe(true);
    expect(result.issues.map((i) => i.code)).toContain("duplicate_name_pair");
  });
});

describe("validation", () => {
  it("blocks a name shorter than the platform minimum", () => {
    const result = exportAdGroupCsv([adGroup({ adGroupName: "ab" })], { mode: "update" });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("name_length");
  });

  it("blocks a whitespace-only name", () => {
    const result = exportAdGroupCsv([adGroup({ adGroupName: "     " })], { mode: "update" });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("name_blank");
  });

  it("blocks a bid below the platform minimum", () => {
    const result = exportAdGroupCsv([adGroup({ maxBidMicros: 0 })], { mode: "update" });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("bid_below_minimum");
  });

  it("blocks a non-integer bid rather than coercing it", () => {
    const result = exportAdGroupCsv([adGroup({ maxBidMicros: 4_000_000.5 })], { mode: "update" });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("bid_not_integer");
  });

  it("blocks a bid with no currency", () => {
    const result = exportAdGroupCsv([adGroup({ currency: "" })], { mode: "update" });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("currency_missing");
  });

  it("blocks a hint that would be destroyed by the chosen separator", () => {
    const result = exportAdGroupCsv([adGroup({ contextHints: ["dry skin, flaky skin"] })], {
      mode: "update",
      hintSerialization: "comma",
    });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("hint_separator_collision");
  });

  it("allows the same hint under newline serialization", () => {
    const result = exportAdGroupCsv([adGroup({ contextHints: ["dry skin, flaky skin"] })], {
      mode: "update",
      hintSerialization: "newline",
    });
    expect(result.downloadable).toBe(true);
  });

  it("warns about an ad group with no hints at all", () => {
    const result = exportAdGroupCsv([adGroup({ contextHints: [] })], { mode: "update" });
    expect(result.issues.map((i) => i.code)).toContain("no_context_hints");
    expect(result.downloadable).toBe(true);
  });

  it("blocks a blank hint", () => {
    const result = exportAdGroupCsv([adGroup({ contextHints: ["good hint", "   "] })], {
      mode: "update",
    });
    expect(result.downloadable).toBe(false);
    expect(errorsOf(result.issues)).toContain("hint_blank");
  });
});

describe("round-trip verification", () => {
  it("reports the row count it actually wrote", () => {
    const inputs = [1, 2, 3].map((n) =>
      adGroup({ qwickAdGroupId: `qag_${n}`, externalAdGroupId: `adgrp_${n}` }),
    );
    const result = exportAdGroupCsv(inputs, { mode: "update" });
    expect(result.rowCount).toBe(3);
    expect(parseCsvWithHeader(result.csv).records).toHaveLength(3);
  });

  it("produces a byte-identical file for identical input", () => {
    const inputs = [adGroup()];
    const a = exportAdGroupCsv(inputs, { mode: "update" });
    const b = exportAdGroupCsv(inputs, { mode: "update" });
    expect(a.csv).toBe(b.csv);
  });

  it("stamps the schema version so an importer can tell adapters apart", () => {
    expect(exportAdGroupCsv([adGroup()], { mode: "update" }).schemaVersion).toBe("adgroup-csv-v1");
  });

  it("exports an empty set as a header-only file", () => {
    const result = exportAdGroupCsv([], { mode: "update" });
    expect(result.csv).toBe(adGroupCsvTemplate());
    expect(result.rowCount).toBe(0);
    expect(result.downloadable).toBe(true);
  });
});
