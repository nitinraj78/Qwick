import { describe, expect, it } from "vitest";
import {
  diagnose,
  hasConversionColumn,
  confidenceFromClicks,
  type DiagnoseInput,
} from "./diagnose";
import type { ImportedRow } from "./import";

const blank: ImportedRow = {
  externalCampaignId: "c_1",
  externalAdGroupId: null,
  externalAdId: null,
  observedName: null,
  date: null,
  impressions: null,
  clicks: null,
  spendMicros: null,
  conversions: null,
  revenueMicros: null,
  platformStatus: null,
};

function row(p: Partial<ImportedRow>): ImportedRow {
  return { ...blank, ...p };
}

function run(rows: ImportedRow[], extra: Partial<DiagnoseInput> = {}) {
  return diagnose({ rows, granularity: "ad_group", hasConversionColumn: true, ...extra });
}

const ids = (r: ReturnType<typeof run>) => r.diagnoses.map((d) => d.id);

/** Dermasuri's real numbers: $20 order, 40% margin, 3% site conversion. */
const DERMASURI = {
  averageOrderValueMicros: 20_000_000,
  grossMarginBps: 4_000,
  conversionRate: 0.03,
};

describe("confidence", () => {
  it("refuses to judge below thirty clicks", () => {
    expect(confidenceFromClicks(12)).toBe("insufficient_data");
    expect(confidenceFromClicks(29)).toBe("insufficient_data");
  });

  it("calls thirty to ninety-nine an emerging signal", () => {
    expect(confidenceFromClicks(30)).toBe("signal_emerging");
    expect(confidenceFromClicks(99)).toBe("signal_emerging");
  });

  it("only acts at a hundred", () => {
    expect(confidenceFromClicks(100)).toBe("actionable");
  });
});

describe("scope", () => {
  it("says an ad-group file cannot name a winning context hint", () => {
    const r = run([row({ externalAdGroupId: "ag_1", impressions: 100, clicks: 2 })]);
    expect(r.scopeNote).toMatch(/context hint/i);
    expect(r.scopeNote).toMatch(/cannot/i);
  });

  it("says a campaign file cannot name an ad group", () => {
    const r = run([row({ impressions: 100, clicks: 2 })], { granularity: "campaign" });
    expect(r.scopeNote).toMatch(/campaign level/i);
  });

  it("attributes nothing when the file has no IDs", () => {
    const r = diagnose({
      rows: [row({ externalCampaignId: null, impressions: 100, clicks: 2 })],
      granularity: "unknown",
      hasConversionColumn: true,
    });
    expect(r.entities).toEqual([]);
  });
});

describe("insufficient data", () => {
  it("tells the user to change nothing at twelve clicks", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 900, clicks: 12, spendMicros: 48_000_000 }),
    ]);
    expect(ids(r)).toContain("insufficient_data");
    const rec = r.recommendations.find((x) => x.diagnosisId === "insufficient_data")!;
    expect(rec.action).toMatch(/change nothing/i);
    expect(rec.confidence).toBe("insufficient_data");
  });

  it("does not rank ad groups against each other on a tiny sample", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 10 }),
      row({ externalAdGroupId: "ag_2", impressions: 5000, clicks: 1 }),
      row({ externalAdGroupId: "ag_3", impressions: 5000, clicks: 9 }),
    ]);
    expect(ids(r).some((i) => i.startsWith("below_account_ctr"))).toBe(false);
  });

  it("withholds a conversion rate below thirty clicks", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 900, clicks: 12, conversions: 1 }),
    ]);
    expect(r.entities[0]!.conversionRate.measured).toBe(false);
  });

  it("still reports cost per click, because spend over clicks is observed not estimated", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 900, clicks: 12, spendMicros: 48_000_000 }),
    ]);
    const cpc = r.entities[0]!.cpcMicros;
    expect(cpc.measured).toBe(true);
    if (cpc.measured) expect(cpc.value).toBe(4_000_000);
  });
});

describe("measurement", () => {
  it("distinguishes 'no conversions' from 'conversions were never measured'", () => {
    const r = run(
      [row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 60, spendMicros: 60_000_000 })],
      {
        hasConversionColumn: false,
      },
    );
    expect(ids(r)).toContain("conversions_not_measured");
    expect(ids(r).some((i) => i.startsWith("no_conversions"))).toBe(false);
    expect(r.entities[0]!.conversionRate.measured).toBe(false);
  });

  it("blocks on missing measurement rather than merely noting it", () => {
    const r = run([row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 60 })], {
      hasConversionColumn: false,
    });
    expect(r.diagnoses.find((d) => d.id === "conversions_not_measured")!.severity).toBe("blocking");
  });

  it("reads the conversion column from headers, not from values", () => {
    expect(hasConversionColumn(["date", "clicks", "conversions"])).toBe(true);
    expect(hasConversionColumn(["Date", "Clicks", " Conversions "])).toBe(true);
    expect(hasConversionColumn(["date", "clicks"])).toBe(false);
  });
});

describe("no delivery", () => {
  it("lists possible causes as hypotheses and refuses to pick one", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 0, clicks: 0, platformStatus: "not_serving" }),
    ]);
    const d = r.diagnoses.find((x) => x.id === "no_delivery")!;
    expect(d.likelyMechanism).toMatch(/none confirmed/i);
    expect(d.evidence).toMatch(/not_serving/);
    expect(d.severity).toBe("blocking");
  });

  it("does not invent a reason when the export carries no status", () => {
    const r = run([row({ externalAdGroupId: "ag_1", impressions: 0, clicks: 0 })]);
    expect(r.diagnoses.find((x) => x.id === "no_delivery")!.evidence).toMatch(
      /no delivery status/i,
    );
  });

  it("recommends looking at Ads Manager rather than raising the bid", () => {
    const r = run([row({ externalAdGroupId: "ag_1", impressions: 0, clicks: 0 })]);
    const rec = r.recommendations.find((x) => x.diagnosisId === "no_delivery")!;
    expect(rec.risk).toMatch(/raising the bid/i);
  });
});

describe("impressions without clicks", () => {
  it("names the group and does not name a hint", () => {
    const r = run([
      row({
        externalAdGroupId: "ag_1",
        observedName: "Awareness|KP on arms",
        impressions: 3000,
        clicks: 0,
      }),
    ]);
    const d = r.diagnoses.find((x) => x.id === "no_clicks_ag_1")!;
    expect(d.symptom).toMatch(/Awareness\|KP on arms/);
    expect(d.likelyMechanism).toMatch(/hypothes/i);
  });

  it("stays quiet below five hundred impressions", () => {
    const r = run([row({ externalAdGroupId: "ag_1", impressions: 200, clicks: 0 })]);
    expect(ids(r).some((i) => i.startsWith("no_clicks"))).toBe(false);
  });
});

describe("break-even", () => {
  it("catches the four dollar click against a twenty-four cent break-even", () => {
    const r = run(
      [row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 50, spendMicros: 200_000_000 })],
      {
        economics: DERMASURI,
      },
    );
    const d = r.diagnoses.find((x) => x.id === "cpc_above_break_even_ag_1")!;
    expect(d.evidence).toMatch(/4\.00 per click/);
    expect(d.evidence).toMatch(/0\.24/);
    expect(d.evidence).toMatch(/16\.7x/);
  });

  it("tells the client not to raise the bid, because bidding cannot close that gap", () => {
    const r = run(
      [row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 50, spendMicros: 200_000_000 })],
      {
        economics: DERMASURI,
      },
    );
    const rec = r.recommendations.find((x) => x.diagnosisId === "cpc_above_break_even_ag_1")!;
    expect(rec.action).toMatch(/do not raise the bid/i);
    expect(rec.action).toMatch(/order value/i);
  });

  it("says nothing about break-even when the client has not supplied the economics", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 50, spendMicros: 200_000_000 }),
    ]);
    expect(ids(r).some((i) => i.startsWith("cpc_above_break_even"))).toBe(false);
  });

  it("stays silent when the click costs less than it is worth", () => {
    const r = run(
      [row({ externalAdGroupId: "ag_1", impressions: 5000, clicks: 50, spendMicros: 5_000_000 })],
      {
        economics: DERMASURI,
      },
    );
    expect(ids(r).some((i) => i.startsWith("cpc_above_break_even"))).toBe(false);
  });
});

describe("when the economics fail everywhere", () => {
  const allExpensive = [
    row({ externalAdGroupId: "ag_1", impressions: 10_000, clicks: 200, spendMicros: 800_000_000 }),
    row({ externalAdGroupId: "ag_2", impressions: 10_000, clicks: 180, spendMicros: 700_000_000 }),
    row({ externalAdGroupId: "ag_3", impressions: 10_000, clicks: 10, spendMicros: 40_000_000 }),
  ];

  it("reports it once at account level instead of once per ad group", () => {
    const r = run(allExpensive, { economics: DERMASURI });
    expect(ids(r)).toContain("cpc_above_break_even_account");
    expect(ids(r).filter((i) => i.startsWith("cpc_above_break_even_ag_")).length).toBe(0);
  });

  it("calls it an economics problem, not an ad group problem", () => {
    const d = run(allExpensive, { economics: DERMASURI }).diagnoses.find(
      (x) => x.id === "cpc_above_break_even_account",
    )!;
    expect(d.symptom).toMatch(/not an ad group problem/i);
    expect(d.severity).toBe("blocking");
  });

  it("says restructuring cannot fix it", () => {
    const rec = run(allExpensive, { economics: DERMASURI }).recommendations.find(
      (x) => x.diagnosisId === "cpc_above_break_even_account",
    )!;
    expect(rec.action).toMatch(/stop optimising/i);
    expect(rec.expectedDirection).toMatch(/no bid, hint or creative change/i);
  });

  it("stays per-group when only some groups are above break-even", () => {
    const mixed = [
      allExpensive[0]!,
      row({ externalAdGroupId: "ag_2", impressions: 10_000, clicks: 200, spendMicros: 2_000_000 }),
    ];
    const r = run(mixed, { economics: DERMASURI });
    expect(ids(r)).toContain("cpc_above_break_even_ag_1");
    expect(ids(r)).not.toContain("cpc_above_break_even_account");
  });
});

describe("cost per conversion against contribution", () => {
  // 180 clicks, $700 spent, 4 orders => $175 per order, against $8 of
  // contribution on a $20 order at 40% margin.
  const converting = [
    row({
      externalAdGroupId: "ag_2",
      observedName: "Consideration|Compare",
      impressions: 10_000,
      clicks: 180,
      spendMicros: 700_000_000,
      conversions: 4,
    }),
  ];

  it("catches an order that costs more than it contributes", () => {
    const d = run(converting, { economics: DERMASURI }).diagnoses.find(
      (x) => x.id === "cpa_above_contribution_ag_2",
    )!;
    expect(d.evidence).toMatch(/175\.00/);
    expect(d.evidence).toMatch(/8\.00/);
    expect(d.likelyMechanism).toMatch(/^observed/i);
  });

  it("names lifetime value as the thing that could overturn it", () => {
    const d = run(converting, { economics: DERMASURI }).diagnoses.find(
      (x) => x.id === "cpa_above_contribution_ag_2",
    )!;
    expect(d.howToVerify).toMatch(/repeat/i);
    expect(d.howToVerify).toMatch(/may not hold/i);
  });

  it("says nothing without the client's economics", () => {
    expect(ids(run(converting)).some((i) => i.startsWith("cpa_above_contribution"))).toBe(false);
  });

  it("stays quiet when the order pays for itself", () => {
    const profitable = [
      row({
        externalAdGroupId: "ag_2",
        impressions: 10_000,
        clicks: 180,
        spendMicros: 20_000_000,
        conversions: 4,
      }),
    ];
    expect(
      ids(run(profitable, { economics: DERMASURI })).some((i) =>
        i.startsWith("cpa_above_contribution"),
      ),
    ).toBe(false);
  });
});

describe("in-account comparison", () => {
  const spread = [
    row({ externalAdGroupId: "ag_1", impressions: 10_000, clicks: 200 }),
    row({ externalAdGroupId: "ag_2", impressions: 10_000, clicks: 180 }),
    row({ externalAdGroupId: "ag_3", impressions: 10_000, clicks: 10 }),
  ];

  it("compares a group against the account's own median, never an invented benchmark", () => {
    const r = run(spread);
    const d = r.diagnoses.find((x) => x.id === "below_account_ctr_ag_3")!;
    expect(d.evidence).toMatch(/inside your account/i);
    expect(d.evidence).toMatch(/no published benchmark/i);
  });

  it("needs at least three comparable groups", () => {
    const r = run(spread.slice(0, 2));
    expect(ids(r).some((i) => i.startsWith("below_account_ctr"))).toBe(false);
  });

  it("asks for one change at a time so the result stays readable", () => {
    const rec = run(spread).recommendations.find(
      (x) => x.diagnosisId === "below_account_ctr_ag_3",
    )!;
    expect(rec.action).toMatch(/one, not both/i);
    expect(rec.risk).toMatch(/uninterpretable/i);
  });
});

describe("clicks without conversions", () => {
  it("fires once the sample is large enough and carries its rollback", () => {
    const r = run([
      row({
        externalAdGroupId: "ag_1",
        impressions: 8000,
        clicks: 120,
        spendMicros: 120_000_000,
        conversions: 0,
      }),
    ]);
    const d = r.diagnoses.find((x) => x.id === "no_conversions_ag_1")!;
    expect(d.confidence).toBe("actionable");
    const rec = r.recommendations.find((x) => x.diagnosisId === "no_conversions_ag_1")!;
    expect(rec.rollback).toMatch(/reversible/i);
  });

  it("does not fire on a sample too small to mean anything", () => {
    const r = run([
      row({ externalAdGroupId: "ag_1", impressions: 900, clicks: 12, conversions: 0 }),
    ]);
    expect(ids(r).some((i) => i.startsWith("no_conversions"))).toBe(false);
  });
});

describe("every recommendation", () => {
  const r = run(
    [
      row({
        externalAdGroupId: "ag_1",
        impressions: 10_000,
        clicks: 200,
        spendMicros: 800_000_000,
        conversions: 0,
      }),
      row({
        externalAdGroupId: "ag_2",
        impressions: 10_000,
        clicks: 180,
        spendMicros: 700_000_000,
        conversions: 4,
      }),
      row({
        externalAdGroupId: "ag_3",
        impressions: 10_000,
        clicks: 10,
        spendMicros: 40_000_000,
        conversions: 0,
      }),
      row({ externalAdGroupId: "ag_4", impressions: 3000, clicks: 0 }),
    ],
    { economics: DERMASURI },
  );

  it("requires approval — Qwick never applies a change", () => {
    expect(r.recommendations.every((x) => x.requiresApproval === true)).toBe(true);
  });

  it("names the fields it would change", () => {
    for (const rec of r.recommendations) {
      expect(Array.isArray(rec.affects)).toBe(true);
    }
  });

  it("carries a rollback and a risk", () => {
    for (const rec of r.recommendations) {
      expect(rec.rollback.length).toBeGreaterThan(0);
      expect(rec.risk.length).toBeGreaterThan(0);
    }
  });

  it("promises a direction, never an uplift", () => {
    for (const rec of r.recommendations) {
      expect(rec.expectedDirection).not.toMatch(/\d+\s*%\s*(increase|uplift|more)/i);
      expect(rec.expectedDirection).not.toMatch(/guarantee/i);
    }
  });

  it("traces back to a diagnosis that has evidence", () => {
    for (const rec of r.recommendations) {
      const d = r.diagnoses.find((x) => x.id === rec.diagnosisId)!;
      expect(d).toBeTruthy();
      expect(d.evidence.length).toBeGreaterThan(0);
    }
  });

  it("never proposes archiving, because archive is irreversible", () => {
    for (const rec of r.recommendations) {
      expect(rec.action).not.toMatch(/\barchiv/i);
    }
  });
});

describe("totals", () => {
  it("sums across days rather than treating each day as an entity", () => {
    const r = run([
      row({
        externalAdGroupId: "ag_1",
        date: "2026-08-01",
        impressions: 1200,
        clicks: 14,
        spendMicros: 12_600_000,
      }),
      row({
        externalAdGroupId: "ag_1",
        date: "2026-08-02",
        impressions: 980,
        clicks: 9,
        spendMicros: 8_100_000,
      }),
    ]);
    expect(r.entities).toHaveLength(1);
    expect(r.entities[0]!.impressions).toBe(2180);
    expect(r.entities[0]!.clicks).toBe(23);
    expect(r.periodDays).toBe(2);
  });

  it("reports no period when the export has no dates", () => {
    expect(
      run([row({ externalAdGroupId: "ag_1", impressions: 10, clicks: 1 })]).periodDays,
    ).toBeNull();
  });
});
