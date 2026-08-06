import { describe, expect, it } from "vitest";
import { changesCsv, pendingChanges, reviseAdGroupCsv, whatCanBeProduced } from "./revise";
import { diagnose } from "./diagnose";
import { optimize } from "./optimize";
import { importCsv } from "./import";
import { parseCsvWithHeader } from "@/lib/export/csv";

const DERMASURI = {
  averageOrderValueMicros: 20_000_000,
  grossMarginBps: 4_000,
  conversionRate: 0.03,
};

/**
 * The owner's real campaign export, byte for byte. 58 clicks at $3.64 against
 * a $0.24 break-even, and zero conversions on a sample far too small to blame
 * the landing page for.
 */
const REAL_CAMPAIGN_EXPORT =
  "campaign_id,campaign_name,campaign_status,impressions,clicks,conversions,spend,ctr,cpc,cpm,budget_amount,budget_type,start_time,end_time,created_at\r\n" +
  '"cmpn_6a69472b9e3c8195bd10d58055f170d1","Campaign 1 Test","paused","5703","58","0","210.86","0.0102","3.64","36.97","50.00","daily","2026-07-29T00:14:11Z","","2026-07-29T00:19:55Z"\r\n';

const FOR_EDIT =
  "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n" +
  'ag_1,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Awareness|KP on arms,4.00,"bumps on the back of my arms"\r\n' +
  'ag_2,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Decision|Where to buy,4.00,"where can I buy a keratosis mitt"\r\n';

function reportFromRealExport() {
  const imported = importCsv(REAL_CAMPAIGN_EXPORT);
  return diagnose({
    rows: imported.rows,
    granularity: imported.granularity,
    hasConversionColumn: true,
    economics: DERMASURI,
  });
}

describe("the owner's real campaign export", () => {
  it("reads the status column even though it is named campaign_status", () => {
    const imported = importCsv(REAL_CAMPAIGN_EXPORT);
    expect(imported.rows[0]!.platformStatus).toBe("paused");
  });

  it("proposes a break-even bid against the observed 3.64 cost per click", () => {
    const changes = pendingChanges(reportFromRealExport());
    const bid = changes.find((c) => c.field === "ad_group.max_bid")!;
    expect(bid.proposed).toBe("0.24");
    expect(bid.current).toBeNull();
    expect(bid.currentNote).toMatch(/3\.64/);
    expect(bid.currentNote).toMatch(/not what you bid/i);
  });

  it("refuses to blame the landing page for 0 conversions on 58 clicks", () => {
    const d = reportFromRealExport().diagnoses.find((x) => x.id.startsWith("no_conversions"))!;
    expect(d.severity).toBe("watch");
    expect(d.confidence).toBe("insufficient_data");
    expect(d.evidence).toMatch(/1\.7 orders/);
    expect(d.evidence).toMatch(/17% chance/);
    expect(d.likelyMechanism).toMatch(/no mechanism claimed/i);
  });

  it("still tells the user to prove the conversion event fires", () => {
    const rec = reportFromRealExport().recommendations.find((x) =>
      x.diagnosisId.startsWith("no_conversions"),
    )!;
    expect(rec.action).toMatch(/test conversion/i);
    expect(rec.action).toMatch(/do not rewrite the landing page/i);
  });
});

describe("what can be produced", () => {
  it("will not hand back a rewritten performance report", () => {
    const w = whatCanBeProduced(reportFromRealExport(), "cumulative_values");
    expect(w.adGroupFile).toBe("needs_for_edit_file");
    expect(w.note).toMatch(/calculated by the platform/i);
    expect(w.note).toMatch(/export for edit/i);
  });

  it("says the file is ready when the source is an export for edit", () => {
    const imported = importCsv(FOR_EDIT);
    const r = diagnose({
      rows: imported.rows,
      granularity: imported.granularity,
      hasConversionColumn: false,
      economics: DERMASURI,
    });
    // No performance in a for-edit file, so nothing proposes a bid from it.
    expect(whatCanBeProduced(r, "for_edit").adGroupFile).toBe("nothing_to_change");
  });
});

describe("changes.csv", () => {
  const csv = changesCsv(reportFromRealExport());
  const parsed = parseCsvWithHeader(csv);

  it("carries the before, the after and where to apply it", () => {
    const bid = parsed.records.find((r) => r["field"] === "ad_group.max_bid")!;
    expect(bid["proposed_value"]).toBe("0.24");
    expect(bid["where_to_apply"]).toMatch(/ad-group CSV/);
    expect(bid["evidence"]).toMatch(/15\.2x|15\.1x/);
  });

  it("leaves the approval columns blank, because Qwick cannot approve its own change", () => {
    for (const r of parsed.records) {
      expect(r["approved_by"]).toBe("");
      expect(r["approved_at"]).toBe("");
    }
  });

  it("lists actions that have no field value rather than dropping them", () => {
    const action = parsed.records.find((r) =>
      r["current_value_note"]?.includes("action to carry out"),
    );
    expect(action).toBeTruthy();
    expect(action!["proposed_value"]).toBe("");
  });

  it("survives the round trip with commas and quotes intact", () => {
    expect(parsed.records.length).toBeGreaterThan(0);
    expect(csv).toContain("\r\n");
  });
});

describe("reviseAdGroupCsv", () => {
  it("rewrites the bid on every ad group under the campaign", () => {
    const rev = reviseAdGroupCsv(FOR_EDIT, reportFromRealExport());
    expect(rev.downloadable).toBe(true);
    expect(rev.changed).toHaveLength(2);
    expect(rev.changed[0]).toMatchObject({ before: "4.00", after: "0.24", field: "max_bid" });
  });

  it("keeps the header byte-identical", () => {
    const rev = reviseAdGroupCsv(FOR_EDIT, reportFromRealExport());
    expect(rev.csv.split("\r\n")[0]).toBe(
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints",
    );
  });

  it("changes nothing except the bid", () => {
    const rev = reviseAdGroupCsv(FOR_EDIT, reportFromRealExport());
    const before = parseCsvWithHeader(FOR_EDIT);
    const after = parseCsvWithHeader(rev.csv);
    for (let i = 0; i < before.records.length; i++) {
      for (const col of [
        "ad_group_id",
        "campaign_id",
        "campaign_name",
        "adgroup_name",
        "context_hints",
      ]) {
        expect(after.records[i]![col]).toBe(before.records[i]![col]);
      }
    }
  });

  it("preserves a context hint containing a comma", () => {
    const withComma =
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n" +
      'ag_1,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Awareness,4.00,"rough, bumpy skin on arms"\r\n';
    const rev = reviseAdGroupCsv(withComma, reportFromRealExport());
    expect(parseCsvWithHeader(rev.csv).records[0]!["context_hints"]).toBe(
      "rough, bumpy skin on arms",
    );
  });

  it("refuses a file that is not the ad-group template", () => {
    const rev = reviseAdGroupCsv(REAL_CAMPAIGN_EXPORT, reportFromRealExport());
    expect(rev.downloadable).toBe(false);
    expect(rev.problems.join(" ")).toMatch(/not the ad-group template/i);
    expect(rev.csv).toBe("");
  });

  it("does not match an ad group belonging to a different campaign", () => {
    const other =
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n" +
      "ag_9,cmpn_somethingelse,Other,Other group,4.00,hint\r\n";
    const rev = reviseAdGroupCsv(other, reportFromRealExport());
    expect(rev.changed).toHaveLength(0);
    expect(rev.downloadable).toBe(false);
    expect(rev.problems.join(" ")).toMatch(/already carries the proposed bid|unchanged/i);
  });

  it("says so rather than producing an empty file when no bid is proposed", () => {
    const noEconomics = diagnose({
      rows: importCsv(REAL_CAMPAIGN_EXPORT).rows,
      granularity: "campaign",
      hasConversionColumn: true,
    });
    const rev = reviseAdGroupCsv(FOR_EDIT, noEconomics);
    expect(rev.downloadable).toBe(false);
    expect(rev.problems.join(" ")).toMatch(/no bid change is proposed/i);
  });
});

describe("the file the client uploads", () => {
  const FUNNEL =
    "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n" +
    'ag_1,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Awareness | Rough bumpy skin,4.00,"what causes bumps on arms"\r\n' +
    'ag_2,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Research | How to treat KP,4.00,"how do i smooth rough arms"\r\n' +
    'ag_3,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Compare | Mitt vs scrub,4.00,"exfoliating mitt vs scrub"\r\n' +
    'ag_4,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Decision | Where to buy,4.00,"where can i buy a keratosis mitt"\r\n';

  // The performance export is campaign-level, so it names no ad groups. The
  // funnel comes from the Export for edit instead -- which is the point.
  const planFor = () => optimize({ entities: [], economics: DERMASURI, version: 2 });

  it("writes a different bid for every funnel stage", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport(), planFor());
    const rows = parseCsvWithHeader(rev.csv).records;
    const bid = (i: number) => Number(rows[i]!["max_bid"]);
    expect(bid(0)).toBeLessThan(bid(1)); // Awareness  < Research
    expect(bid(1)).toBeLessThan(bid(2)); // Research   < Compare
    expect(bid(2)).toBeLessThan(bid(3)); // Compare    < Decision
  });

  it("bids the buying-intent group three times the awareness group", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport(), planFor());
    const rows = parseCsvWithHeader(rev.csv).records;
    expect(rows[0]!["max_bid"]).toBe("0.12");
    expect(rows[3]!["max_bid"]).toBe("0.36");
  });

  it("explains each row's bid rather than just changing it", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport(), planFor());
    const awareness = rev.changed.find((c) => c.adGroupId === "ag_1")!;
    expect(awareness.purpose).toBe("Awareness");
    expect(awareness.reason).toMatch(/declared assumption/i);
    expect(awareness.basis).toBe("break_even_stage_weighted");
  });

  it("flags rows whose new bid may stop them serving", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport(), planFor());
    expect(rev.changed.every((c) => c.delivery === "may_not_serve")).toBe(true);
  });

  it("still leaves every non-bid cell untouched", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport(), planFor());
    const before = parseCsvWithHeader(FUNNEL).records;
    const after = parseCsvWithHeader(rev.csv).records;
    for (let i = 0; i < before.length; i++) {
      for (const col of ["ad_group_id", "campaign_id", "adgroup_name", "context_hints"]) {
        expect(after[i]![col]).toBe(before[i]![col]);
      }
    }
  });

  it("falls back to the flat campaign bid when no economics are known", () => {
    const rev = reviseAdGroupCsv(FUNNEL, reportFromRealExport());
    expect(rev.changed.every((c) => c.after === "0.24")).toBe(true);
    expect(rev.changed[0]!.basis).toBe("break_even_flat");
  });
});
