import { describe, expect, it } from "vitest";
import {
  PURPOSES,
  SEPARATOR,
  adGroupName,
  adName,
  campaignName,
  parseName,
  purposeForObjective,
  inferPurposeFromHint,
  purposeFromStage,
  sanitizeSegment,
  validateName,
} from "./naming";

describe("purpose comes first", () => {
  it("leads an ad group name with its purpose, not its audience", () => {
    const n = adGroupName({ purpose: "Decision", shopperJob: "Self-tanning prep" });
    expect(n.startsWith("Decision")).toBe(true);
    // The old naming produced just the audience, which cannot be grouped.
    expect(n).not.toBe("Self-tanning prep");
  });

  it("puts purpose in a campaign name so the tab sorts by intent", () => {
    const n = campaignName({
      brand: "Dermasuri",
      purpose: "Research",
      objective: "clicks",
      geo: "US",
      version: 1,
    });
    expect(n).toBe("Dermasuri | Research | Clicks | US | v1");
  });

  it("names ads organisationally, since the name is never shown to a shopper", () => {
    expect(adName({ purpose: "Compare", promise: "Rolls off dead skin" })).toBe(
      "Compare | Rolls off dead skin | A",
    );
  });
});

describe("objective maps to purpose", () => {
  it.each([
    ["impressions", "Awareness"],
    ["clicks", "Research"],
    ["conversions", "Decision"],
  ] as const)("%s buys %s", (objective, purpose) => {
    expect(purposeForObjective(objective)).toBe(purpose);
  });
});

describe("journey stages map onto the canonical purposes", () => {
  it.each([
    ["Awareness", "Awareness"],
    ["Research", "Research"],
    ["Compare", "Compare"],
    ["Evaluate", "Evaluate"],
    ["Decision", "Decision"],
    ["consideration", "Research"],
    ["Purchase", "Decision"],
    ["comparison", "Compare"],
  ])("%s -> %s", (stage, expected) => {
    expect(purposeFromStage(stage)).toBe(expected);
  });

  it("returns null rather than guessing at an unknown stage", () => {
    expect(purposeFromStage("Retention")).toBeNull();
  });
});

describe("names stay parseable", () => {
  it("round-trips segments", () => {
    const n = campaignName({
      brand: "Dermasuri",
      purpose: "Research",
      objective: "clicks",
      geo: "US",
    });
    expect(parseName(n)).toEqual(["Dermasuri", "Research", "Clicks", "US"]);
  });

  it("replaces a separator inside a segment so the name cannot be mis-split", () => {
    expect(sanitizeSegment("Bags | totes")).toBe("Bags / totes");
    const n = adGroupName({ purpose: "Compare", shopperJob: "Bags | totes" });
    expect(parseName(n)).toEqual(["Compare", "Bags / totes"]);
  });

  it("collapses whitespace", () => {
    expect(sanitizeSegment("  rough   skin  ")).toBe("rough skin");
  });

  it("omits empty segments rather than leaving a dangling separator", () => {
    const n = campaignName({ brand: "Dermasuri", purpose: "Research", objective: "clicks" });
    expect(n).toBe("Dermasuri | Research | Clicks");
    expect(n).not.toContain(`${SEPARATOR}${SEPARATOR}`);
  });

  it("truncates the last segment only, preserving purpose", () => {
    const n = adGroupName({ purpose: "Awareness", shopperJob: "x".repeat(1200) });
    expect(n.length).toBeLessThanOrEqual(1000);
    expect(n.startsWith("Awareness | ")).toBe(true);
  });
});

describe("validation", () => {
  it("accepts a well-formed name", () => {
    expect(validateName("Awareness | Dry skin routines", "ad group")).toEqual([]);
  });

  it("rejects a name with no purpose", () => {
    const issues = validateName("Self-tanning enthusiasts | US", "ad group");
    expect(issues.map((i) => i.code)).toContain("no_purpose");
    expect(issues.find((i) => i.code === "no_purpose")?.message).toMatch(
      /cannot be placed in a funnel/,
    );
  });

  it("rejects a name with no structure at all", () => {
    const issues = validateName("Summer 2026", "campaign");
    expect(issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["no_structure", "no_purpose"]),
    );
  });

  it("rejects a blank name and stops there", () => {
    expect(validateName("   ", "ad")).toEqual([
      { code: "blank", message: "The ad name is empty." },
    ]);
  });

  it("rejects a name over the platform maximum", () => {
    expect(
      validateName(`Awareness | ${"x".repeat(1200)}`, "ad group").map((i) => i.code),
    ).toContain("length");
  });

  it("accepts purpose anywhere in a campaign name, since brand leads there", () => {
    expect(validateName("Dermasuri | Awareness | Reach | US", "campaign")).toEqual([]);
  });

  it("every generated name passes its own validation", () => {
    for (const p of PURPOSES) {
      expect(
        validateName(campaignName({ brand: "B", purpose: p, objective: "clicks" }), "campaign"),
      ).toEqual([]);
      expect(validateName(adGroupName({ purpose: p, shopperJob: "job" }), "ad group")).toEqual([]);
      expect(validateName(adName({ purpose: p, promise: "promise" }), "ad")).toEqual([]);
    }
  });
});

describe("stage is inferred from the hint, not its position", () => {
  it.each([
    ["Consumers asking how to prep skin for streak-free self-tanner application", "Research"],
    ["Users looking for non-chemical treatments to smooth strawberry legs", "Research"],
    ["Shoppers comparing Korean spa mitts vs Turkish hammam gloves", "Compare"],
    ["Which exfoliating glove is best for sensitive skin", "Compare"],
    ["How much do high-quality exfoliation mitts cost", "Decision"],
    ["Where can I buy authentic Turkish exfoliation gloves with fast shipping", "Decision"],
    ["Are reusable exfoliating mitts hygienic to use long term", "Evaluate"],
    ["How often should you replace a plant-based body scrub glove", "Evaluate"],
  ])("%s -> %s", (hint, expected) => {
    expect(inferPurposeFromHint(hint)).toBe(expected);
  });

  it("returns null rather than guessing when nothing matches", () => {
    expect(inferPurposeFromHint("zzzz qqqq")).toBeNull();
  });

  it("does not label a hint Decision just because it came fifth", () => {
    // The exact production defect: this was rendered as "Decision | Sustainable
    // Beauty Shoppers" purely because of its index.
    const hint = "Consumers looking for eco-friendly reusable alternatives to disposable loofahs";
    expect(inferPurposeFromHint(hint)).not.toBe("Decision");
  });
});
