import { describe, expect, it } from "vitest";
import { adGroupCsv, buildPack, type PackInput } from "./pack";
import { diagnose } from "./diagnose";
import { optimize } from "./optimize";
import { importCsv } from "./import";
import { parseCsvWithHeader } from "@/lib/export/csv";
import { crc32, zip } from "@/lib/export/zip";

const DERMASURI = {
  averageOrderValueMicros: 20_000_000,
  grossMarginBps: 4_000,
  conversionRate: 0.03,
};

const REAL_CAMPAIGN_EXPORT =
  "campaign_id,campaign_name,campaign_status,impressions,clicks,conversions,spend,ctr,cpc,cpm,budget_amount,budget_type,start_time,end_time,created_at\r\n" +
  '"cmpn_6a69472b9e3c8195bd10d58055f170d1","Campaign 1 Test","paused","5703","58","0","210.86","0.0102","3.64","36.97","50.00","daily","2026-07-29T00:14:11Z","","2026-07-29T00:19:55Z"\r\n';

function packInput(over: Partial<PackInput> = {}): PackInput {
  const imported = importCsv(REAL_CAMPAIGN_EXPORT);
  const report = diagnose({
    rows: imported.rows,
    granularity: imported.granularity,
    hasConversionColumn: true,
    economics: DERMASURI,
  });
  return {
    version: 1,
    report,
    plan: optimize({ entities: report.entities, economics: DERMASURI, version: 1 }),
    externalCampaignId: "cmpn_6a69472b9e3c8195bd10d58055f170d1",
    campaignName: "Campaign 1 Test",
    adGroups: [
      {
        externalAdGroupId: "",
        adGroupName: "Awareness | Rough bumpy skin",
        hints: ["what causes bumps on my arms"],
      },
      {
        externalAdGroupId: "",
        adGroupName: "Research | How to treat KP",
        hints: ["how do i smooth rough arms"],
      },
      {
        externalAdGroupId: "",
        adGroupName: "Decision | Where to buy",
        hints: ["where can i buy a keratosis mitt"],
      },
    ],
    attribution: {
      pixelId: "px_1",
      landingUrl: "https://dermasuri.com/p/mitt",
      platform: "shopify",
    },
    currency: "USD",
    ...over,
  };
}

describe("the ad-group file", () => {
  it("keeps the six columns exactly", () => {
    const { csv } = adGroupCsv(packInput());
    expect(csv.split("\r\n")[0]).toBe(
      "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints",
    );
  });

  it("uses the real campaign id from the export, never an invented one", () => {
    const rows = parseCsvWithHeader(adGroupCsv(packInput()).csv).records;
    for (const r of rows) {
      expect(r["campaign_id"]).toBe("cmpn_6a69472b9e3c8195bd10d58055f170d1");
    }
  });

  it("prices each row by its funnel stage", () => {
    const rows = parseCsvWithHeader(adGroupCsv(packInput()).csv).records;
    expect(rows[0]!["max_bid"]).toBe("0.12"); // Awareness
    expect(rows[1]!["max_bid"]).toBe("0.18"); // Research
    expect(rows[2]!["max_bid"]).toBe("0.36"); // Decision
  });

  it("writes the client's own hints and does not invent any", () => {
    const rows = parseCsvWithHeader(adGroupCsv(packInput()).csv).records;
    expect(rows[0]!["context_hints"]).toBe("what causes bumps on my arms");
  });

  it("flags that blank-id create behaviour is unverified", () => {
    expect(adGroupCsv(packInput()).warnings.join(" ")).toMatch(/blank ad_group_id/i);
    expect(adGroupCsv(packInput()).warnings.join(" ")).toMatch(/upload one row first/i);
  });

  it("omits a row rather than writing a guessed bid", () => {
    const noEconomics = (() => {
      const imported = importCsv(REAL_CAMPAIGN_EXPORT);
      const report = diagnose({
        rows: imported.rows,
        granularity: imported.granularity,
        hasConversionColumn: true,
      });
      return packInput({
        report,
        plan: optimize({ entities: report.entities, version: 1 }),
      });
    })();
    const { csv, warnings } = adGroupCsv(noEconomics);
    expect(parseCsvWithHeader(csv).records).toHaveLength(0);
    expect(warnings.join(" ")).toMatch(/left out rather than written with a guessed number/i);
  });
});

describe("the pack", () => {
  const pack = buildPack(packInput());

  it("leads with the plan and the upload file, and demotes the change list", () => {
    expect(pack.files.map((f) => f.name)).toEqual([
      "README.txt",
      "1-measurement-setup.txt",
      "2-campaign-plan-v1.csv",
      "3-ad-groups-v1.csv",
      "4-changes-by-hand.csv",
    ]);
  });

  it("shows the next campaign in the format the client already reads", () => {
    const plan = pack.files.find((f) => f.name === "2-campaign-plan-v1.csv")!.content;
    expect(plan).toMatch(/Qwick campaign plan — version 1/);
    expect(plan).toMatch(/What changed since the previous version/);
    expect(plan).toMatch(/Bids in this version/);
    expect(plan).toMatch(/Nothing has been uploaded or activated/);
  });

  it("carries the measurement setup inside the download, not just on a screen", () => {
    const m = pack.files.find((f) => f.name === "1-measurement-setup.txt")!.content;
    expect(m).toMatch(/bzrcdn\.openai\.com\/sdk\/oaiq\.min\.js/);
    expect(m).toMatch(/order_created/);
    expect(m).toMatch(/HOW TO PROVE IT WORKED/);
    expect(m).toMatch(/HOW IT FAILS WITHOUT TELLING YOU/);
  });

  it("defaults the measurement steps to Google Tag Manager", () => {
    const m = pack.files.find((f) => f.name === "1-measurement-setup.txt")!.content;
    expect(m).toMatch(/Google Tag Manager/);
    expect(m).toMatch(/Publish the container/);
  });

  it("says plainly what the pack cannot contain and why", () => {
    const r = pack.files.find((f) => f.name === "README.txt")!.content;
    expect(r).toMatch(/does not contain/i);
    expect(r).toMatch(/will not invent a file format/i);
    expect(r).toMatch(/rollback/i);
  });

  it("separates the uploadable file from the work order", () => {
    const r = pack.files.find((f) => f.name === "README.txt")!.content;
    expect(r).toMatch(/only file here shaped for upload/i);
    expect(r).toMatch(/done by hand in Ads Manager/i);
  });

  it("refuses to build ad groups it was not given", () => {
    const empty = buildPack(packInput({ adGroups: [] }));
    expect(empty.problems.join(" ")).toMatch(/will not invent ad groups/i);
  });

  it("refuses to write rows against a campaign id it does not have", () => {
    const noId = buildPack(packInput({ externalCampaignId: "" }));
    expect(noId.problems.join(" ")).toMatch(/no campaign id/i);
  });

  it("produces a versioned archive", () => {
    expect(pack.filename).toBe("qwick-deployment-pack-v1.zip");
    expect(buildPack(packInput({ version: 4 })).filename).toContain("v4");
  });
});

describe("the archive itself", () => {
  it("starts with the ZIP local file header signature", () => {
    const b = zip([{ name: "a.txt", content: "hello" }]);
    expect([b[0], b[1], b[2], b[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("ends with the end-of-central-directory signature", () => {
    const b = zip([{ name: "a.txt", content: "hello" }]);
    const tail = b.slice(b.length - 22, b.length - 18);
    expect([...tail]).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  it("computes the CRC the format requires", () => {
    // Known value for "123456789" — the standard CRC-32 check vector.
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("is byte-identical for identical input, so a checksum of a pack means something", () => {
    const a = zip([{ name: "a.txt", content: "x" }]);
    const b = zip([{ name: "a.txt", content: "x" }]);
    expect([...a]).toEqual([...b]);
  });

  it("changes when any file changes", () => {
    const a = zip([{ name: "a.txt", content: "x" }]);
    const b = zip([{ name: "a.txt", content: "y" }]);
    expect([...a]).not.toEqual([...b]);
  });
});
