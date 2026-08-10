import { describe, expect, it } from "vitest";
import { checkAdCopy } from "./ad-copy-check";

/**
 * The four ads from a real generated plan, byte for byte. Every one of them
 * shipped with the character count inside the field, and one body was over
 * the limit with its own label saying so.
 */
const REAL = [
  {
    title: "Deep Exfoliating Body Scrub Glove (33 chars)",
    body: "Instantly peel away visible dead skin with our traditional Turkish-inspired weave. Uses only water. (99 chars)",
  },
  {
    title: "Dermasuri vs Wildpier: See The Difference (41 chars)",
    body: "Discover why 500,000+ customers trust Dermasuri's original hammam weave for deeper, longer-lasting exfoliation. (111 chars)",
  },
  {
    title: "Erase Fake Tan in Minutes (25 chars)",
    body: "Effortlessly scrub away old self-tanner streaks using just warm water and our reusable exfoliator. (98 chars)",
  },
  {
    title: "Official Dermasuri Sale: Get 20% Off (36 chars)",
    body: "Buy direct for guaranteed authentic exfoliating mitts. Save 20% on all exfoliating sets today. (94 chars)",
  },
];

describe("the character count that leaked into the copy", () => {
  it("catches it on every one of the four real ads", () => {
    for (const ad of REAL) {
      const c = checkAdCopy(ad.title, ad.body);
      expect(c.issues.some((i) => i.kind === "annotation_leak")).toBe(true);
    }
  });

  it("strips it so the real length is what gets checked", () => {
    const c = checkAdCopy(REAL[0]!.title, REAL[0]!.body);
    expect(c.title).toBe("Deep Exfoliating Body Scrub Glove");
    expect(c.titleChars).toBe(33);
    expect(c.bodyChars).toBe(99);
  });

  it("explains that the words would have appeared in the live ad", () => {
    const c = checkAdCopy(REAL[0]!.title, REAL[0]!.body);
    const leak = c.issues.find((i) => i.kind === "annotation_leak")!;
    expect(leak.message).toMatch(/would appear in the live ad/i);
  });

  it("leaves clean copy untouched", () => {
    const c = checkAdCopy("Deep Exfoliating Body Scrub Glove", "Peels away dead skin. Water only.");
    expect(c.issues.some((i) => i.kind === "annotation_leak")).toBe(false);
    expect(c.title).toBe("Deep Exfoliating Body Scrub Glove");
  });
});

describe("length, actually checked rather than merely printed", () => {
  it("blocks the body that was 111 characters against a 100 limit", () => {
    const c = checkAdCopy(REAL[1]!.title, REAL[1]!.body);
    // The plan's own label said 111 and the limit is 100. It measured this
    // correctly and shipped it anyway.
    expect(c.bodyChars).toBe(111);
    expect(c.bodyStatus).toBe("over");
    expect(c.issues.some((i) => i.kind === "too_long" && i.field === "body")).toBe(true);
    expect(c.runnable).toBe(false);
  });

  it("says how many characters to cut", () => {
    const c = checkAdCopy("ok title", "x".repeat(115));
    const over = c.issues.find((i) => i.kind === "too_long")!;
    expect(over.message).toMatch(/trim 15 characters/i);
  });

  it("passes copy that is inside both limits", () => {
    const c = checkAdCopy(
      "Erase Fake Tan in Minutes",
      "Scrub away old self-tanner with warm water.",
    );
    expect(c.titleStatus).toBe("ok");
    expect(c.bodyStatus).toBe("ok");
    expect(c.issues.filter((i) => i.kind === "too_long")).toHaveLength(0);
  });

  it("counts by code point, so an emoji is one character not two", () => {
    expect(checkAdCopy("ab😀", "body").titleChars).toBe(3);
  });

  it("rejects a title under the minimum", () => {
    expect(checkAdCopy("ab", "body").titleStatus).toBe("under");
  });
});

describe("claims that need a source", () => {
  it("stops the review count nobody verified", () => {
    const c = checkAdCopy(REAL[1]!.title, REAL[1]!.body);
    const claim = c.issues.find((i) => i.kind === "needs_proof")!;
    expect(claim.message).toMatch(/500,000\+ customers/);
    expect(claim.message).toMatch(/will not vouch for it/i);
    expect(c.runnable).toBe(false);
  });

  it("stops the discount and the guarantee in the sale ad", () => {
    const c = checkAdCopy(REAL[3]!.title, REAL[3]!.body);
    const msgs = c.issues.filter((i) => i.kind === "needs_proof").map((i) => i.message);
    expect(msgs.join(" ")).toMatch(/percentage or discount/i);
    expect(msgs.join(" ")).toMatch(/a guarantee/i);
    expect(c.runnable).toBe(false);
  });

  it("stops superlatives, endorsements, awards and shipping promises", () => {
    for (const [copy, what] of [
      ["The best exfoliating mitt", /superlative/i],
      ["Dermatologist recommended care", /clinical or professional/i],
      ["Award-winning body scrub", /award, certification or patent/i],
      ["Free shipping on every order", /shipping promise/i],
    ] as const) {
      const c = checkAdCopy("A fine title", copy);
      expect(c.issues.find((i) => i.kind === "needs_proof")?.message).toMatch(what);
    }
  });

  it("leaves a plain factual description alone", () => {
    const c = checkAdCopy(
      "Deep Exfoliating Body Scrub Glove",
      "A traditional hammam weave that lifts dead skin using only warm water.",
    );
    expect(c.issues).toHaveLength(0);
    expect(c.runnable).toBe(true);
  });
});

describe("the verdict on the real plan", () => {
  it("says not one of the four ads could run as written", () => {
    const runnable = REAL.map((a) => checkAdCopy(a.title, a.body)).filter((c) => c.runnable);
    expect(runnable).toHaveLength(0);
  });

  it("finds every fault in the worst one", () => {
    const c = checkAdCopy(REAL[1]!.title, REAL[1]!.body);
    const kinds = new Set(c.issues.map((i) => i.kind));
    expect(kinds.has("annotation_leak")).toBe(true);
    expect(kinds.has("too_long")).toBe(true);
    expect(kinds.has("needs_proof")).toBe(true);
  });
});
