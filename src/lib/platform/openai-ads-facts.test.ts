import { describe, expect, it } from "vitest";
import {
  AD_BODY_LENGTH,
  AD_TITLE_LENGTH,
  BILLING_EVENT_TYPES,
  BIDDING_TYPES,
  CAMPAIGN_AND_AD_CSV_TEMPLATES_EXIST,
  CONTEXT_HINT_CSV_SERIALIZATION,
  BLANK_ID_MEANS_CREATE,
  LIFETIME_BUDGET_MIN_MICROS,
  MICROS_PER_UNIT,
  NAME_LENGTH,
  RESOURCE_STATUSES,
  REVIEW_STATUSES,
  billingEventForBiddingType,
  checkLength,
  decimalStringToMicros,
  hasNonSpaceCharacter,
  microsToDecimalString,
  unknownQueryParamTemplates,
} from "./openai-ads-facts";

describe("verified enums", () => {
  it("matches the documented resource statuses", () => {
    expect(RESOURCE_STATUSES).toEqual(["active", "paused", "archived"]);
  });

  it("matches the documented bidding types", () => {
    expect(BIDDING_TYPES).toEqual(["impressions", "clicks", "conversions"]);
  });

  it("matches the documented billing events", () => {
    expect(BILLING_EVENT_TYPES).toEqual(["impression", "click"]);
  });

  it("matches the documented review statuses", () => {
    expect(REVIEW_STATUSES).toEqual(["in_review", "rejected", "approved"]);
  });
});

describe("billingEventForBiddingType", () => {
  it("bills impression campaigns per impression", () => {
    expect(billingEventForBiddingType("impressions")).toBe("impression");
  });

  it("bills click campaigns per click", () => {
    expect(billingEventForBiddingType("clicks")).toBe("click");
  });

  it("bills conversion campaigns per click, not per conversion", () => {
    // oCPC optimises toward conversions but is still charged on valid clicks.
    expect(billingEventForBiddingType("conversions")).toBe("click");
  });
});

describe("documented limits", () => {
  it("keeps ad title at 3-50 and body at <=100", () => {
    expect(AD_TITLE_LENGTH.value).toEqual({ min: 3, max: 50 });
    expect(AD_BODY_LENGTH.value.max).toBe(100);
  });

  it("keeps names at 3-1000 across all resource types", () => {
    expect(NAME_LENGTH.value).toEqual({ min: 3, max: 1000 });
  });

  it("keeps the lifetime budget floor at one whole currency unit", () => {
    expect(LIFETIME_BUDGET_MIN_MICROS.value).toBe(MICROS_PER_UNIT.value);
  });
});

describe("unverified facts are flagged as such", () => {
  it("does not claim the context hint CSV serialization is verified", () => {
    expect(CONTEXT_HINT_CSV_SERIALIZATION.verified).toBe(false);
    expect(CONTEXT_HINT_CSV_SERIALIZATION.tier).toBe("unverified");
  });

  it("does not claim blank-id create semantics are known", () => {
    expect(BLANK_ID_MEANS_CREATE.verified).toBe(false);
    expect(BLANK_ID_MEANS_CREATE.value).toBeNull();
  });

  it("records that no campaign or ad CSV template exists", () => {
    expect(CAMPAIGN_AND_AD_CSV_TEMPLATES_EXIST.value).toBe(false);
  });
});

describe("checkLength", () => {
  it("passes a title inside bounds", () => {
    expect(checkLength("title", "We Do Exfoliation Better", AD_TITLE_LENGTH.value)).toBeNull();
  });

  it("reports a title over the limit", () => {
    const violation = checkLength("title", "x".repeat(51), AD_TITLE_LENGTH.value);
    expect(violation).toEqual({ field: "title", actual: 51, min: 3, max: 50 });
  });

  it("reports a title under the minimum", () => {
    expect(checkLength("title", "ab", AD_TITLE_LENGTH.value)?.actual).toBe(2);
  });

  it("counts astral-plane characters once, not twice", () => {
    // "👍" is two UTF-16 code units; a naive .length would report 2.
    expect(checkLength("title", "👍👍👍", AD_TITLE_LENGTH.value)).toBeNull();
    expect(checkLength("body", "👍".repeat(101), AD_BODY_LENGTH.value)?.actual).toBe(101);
  });
});

describe("hasNonSpaceCharacter", () => {
  it("rejects whitespace-only names", () => {
    expect(hasNonSpaceCharacter("   ")).toBe(false);
    expect(hasNonSpaceCharacter("\t\n")).toBe(false);
  });

  it("accepts a real name", () => {
    expect(hasNonSpaceCharacter(" Summer 2026 ")).toBe(true);
  });
});

describe("microsToDecimalString", () => {
  it("formats whole currency units", () => {
    expect(microsToDecimalString(4_000_000)).toBe("4.00");
  });

  it("formats the screenshot bid of $4.00 exactly", () => {
    expect(microsToDecimalString(4_000_000, 2)).toBe("4.00");
  });

  it("formats sub-unit amounts", () => {
    expect(microsToDecimalString(60_000, 2)).toBe("0.06");
    expect(microsToDecimalString(1_250_000, 2)).toBe("1.25");
  });

  it("avoids float drift that plain division introduces", () => {
    // 4_100_000 / 1e6 is 4.1 but 4.1.toFixed(16) shows the drift; integer
    // arithmetic must not reproduce it.
    expect(microsToDecimalString(4_100_000, 2)).toBe("4.10");
    expect(microsToDecimalString(2_675_000, 2)).toBe("2.68");
  });

  it("rounds half up at the requested precision", () => {
    expect(microsToDecimalString(1_005_000, 2)).toBe("1.01");
    expect(microsToDecimalString(1_004_999, 2)).toBe("1.00");
  });

  it("supports micro precision without loss", () => {
    expect(microsToDecimalString(1_234_567, 6)).toBe("1.234567");
  });

  it("rejects non-integer micros", () => {
    expect(() => microsToDecimalString(1.5)).toThrow(RangeError);
  });

  it("rejects impossible precision", () => {
    expect(() => microsToDecimalString(1_000_000, 7)).toThrow(RangeError);
  });
});

describe("decimalStringToMicros", () => {
  it("round-trips every representable bid", () => {
    for (const micros of [1, 60_000, 1_000_000, 4_000_000, 1_234_567, 999_999_999]) {
      expect(decimalStringToMicros(microsToDecimalString(micros, 6))).toBe(micros);
    }
  });

  it("parses a two-decimal string", () => {
    expect(decimalStringToMicros("4.00")).toBe(4_000_000);
    expect(decimalStringToMicros("0.06")).toBe(60_000);
  });

  it("parses an integer string", () => {
    expect(decimalStringToMicros("4")).toBe(4_000_000);
  });

  it("rejects currency symbols and thousands separators", () => {
    expect(() => decimalStringToMicros("$4.00")).toThrow(RangeError);
    expect(() => decimalStringToMicros("1,000.00")).toThrow(RangeError);
  });

  it("rejects precision finer than micros", () => {
    expect(() => decimalStringToMicros("1.0000001")).toThrow(RangeError);
  });
});

describe("unknownQueryParamTemplates", () => {
  it("accepts the documented template values", () => {
    expect(
      unknownQueryParamTemplates("campaign_id={campaign_id}&ad_id={ad_id}&acct={ad_account_id}"),
    ).toEqual([]);
  });

  it("flags an invented template value", () => {
    expect(unknownQueryParamTemplates("utm_source={ad_group_id}&x={keyword}")).toEqual(["keyword"]);
  });

  it("deduplicates repeated unknowns", () => {
    expect(unknownQueryParamTemplates("a={foo}&b={foo}")).toEqual(["foo"]);
  });

  it("ignores a parameter string with no templates", () => {
    expect(unknownQueryParamTemplates("utm_source=chatgpt&utm_medium=cpc")).toEqual([]);
  });
});
