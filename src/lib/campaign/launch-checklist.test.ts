import { describe, expect, it } from "vitest";
import { GROUP_ORDER, buildChecklist, progressOf } from "./launch-checklist";
import { planCampaign } from "./budget-planner";

const M = 1_000_000;

const verdict = planCampaign({
  budgetMicros: 50 * M,
  currency: "USD",
  maxBidMicros: 4 * M,
  hasActiveStandardConversionEvent: false,
  history: [],
  historyAnswered: true,
  measuredMentionRate: 63,
  probeCount: 8,
});

const ctx = {
  verdict,
  currency: "USD",
  budgetLabel: "USD 50.00",
  bidLabel: "USD 4.00",
  adGroupCount: 5,
  hasConversionEvent: false,
  mentionRate: 63,
  probeCount: 8,
};

const items = buildChecklist(ctx);

describe("the checklist answers the client, not just the operator", () => {
  it("gives every item a client question and an answer", () => {
    for (const i of items) {
      expect(i.clientQuestion.length, i.id).toBeGreaterThan(10);
      expect(i.answer.length, i.id).toBeGreaterThan(40);
    }
  });

  it("covers the four things a client always asks about", () => {
    const groups = new Set(items.map((i) => i.group));
    expect(groups.has("Traffic we bought")).toBe(true);
    expect(groups.has("Measurement and tracking")).toBe(true);
    expect(groups.has("The ads")).toBe(true);
    expect(groups.has("After it runs")).toBe(true);
  });

  it("answers 'will this charge me unexpectedly' with the actual mechanism", () => {
    const billing = items.find((i) => i.id === "billing")!;
    expect(billing.answer).toMatch(/Nothing spends until you unpause it yourself/);
  });

  it("answers 'what does this budget buy' as a ceiling, not a forecast", () => {
    expect(items.find((i) => i.id === "budget")!.answer).toMatch(/ceiling, not a forecast/);
  });

  it("answers 'who writes the ads' honestly", () => {
    expect(items.find((i) => i.id === "adcopy")!.answer).toMatch(/You or your agency/);
  });

  it("answers 'what do I get for the retainer' with a decision, not activity", () => {
    const review = items.find((i) => i.id === "review")!;
    expect(review.answer).toMatch(/63% across 8 live probes/);
    expect(review.answer).toMatch(/tell you the spend is not working/);
  });

  it("uses only groups it declares in GROUP_ORDER", () => {
    for (const i of items) expect(GROUP_ORDER).toContain(i.group);
  });
});

describe("blocking state reflects reality", () => {
  it("marks the conversion data source blocked when no event exists", () => {
    const ds = items.find((i) => i.id === "datasource")!;
    expect(ds.status).toBe("blocked");
    expect(ds.blocking).toBe(true);
  });

  it("marks it done once the user confirms an event", () => {
    const withEvent = buildChecklist({ ...ctx, hasConversionEvent: true });
    expect(withEvent.find((i) => i.id === "datasource")!.status).toBe("done");
  });

  it("counts an already-done item toward progress without a tick", () => {
    const withEvent = buildChecklist({ ...ctx, hasConversionEvent: true });
    expect(progressOf(withEvent, new Set()).done).toBe(1);
  });
});

describe("progress", () => {
  it("refuses go-live while any blocker is outstanding", () => {
    expect(progressOf(items, new Set()).canGoLive).toBe(false);
    expect(progressOf(items, new Set()).blockersRemaining).toBeGreaterThan(0);
  });

  it("allows go-live once every blocker is ticked, ignoring optional ones", () => {
    const blockers = new Set(items.filter((i) => i.blocking).map((i) => i.id));
    const p = progressOf(items, blockers);
    expect(p.canGoLive).toBe(true);
    expect(p.blockersRemaining).toBe(0);
    expect(p.done).toBeLessThan(p.total);
  });

  it("never reports more done than total", () => {
    const all = new Set(items.map((i) => i.id));
    const p = progressOf(items, all);
    expect(p.done).toBe(p.total);
  });
});
