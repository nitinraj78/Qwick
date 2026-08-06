/**
 * The revision compiler: findings in, a file out.
 *
 * Diagnosis without a deliverable is a lecture. This turns approved findings
 * into two artifacts:
 *
 * 1. `changes.csv` — every proposed field change with its before, after,
 *    reason, evidence and where it can be applied. Always producible, from
 *    any export, and applyable by hand in Ads Manager in minutes.
 * 2. A rewritten **ad-group CSV** in the exact six-column template, with the
 *    new bids in place and every other cell byte-identical to what came in.
 *    This is the only file Qwick will call upload-shaped, because it is the
 *    only import template that has been seen.
 *
 * What it deliberately will NOT do is take a *reporting* export — one with
 * impressions, clicks, ctr and cpc in it — change a number and hand it back as
 * an upload file. Those columns are computed by the platform and are not
 * writable, so a file like that is not an import format, and calling it one
 * would be inventing a schema. The Master Instructions forbid exactly that,
 * and it is also the failure mode most likely to cost the user real money.
 */

import { CRLF, parseCsvWithHeader, serializeCsv } from "@/lib/export/csv";
import { AD_GROUP_CSV_HEADER } from "@/lib/export/adgroup-csv-adapter";
import type { DiagnosisReport, ProposedField, Recommendation } from "./diagnose";
import { bidForAdGroupRow, type OptimizationPlan } from "./optimize";
import { decimalStringToMicros, microsToDecimalString } from "@/lib/platform/openai-ads-facts";

export type PendingChange = ProposedField & {
  recommendationId: string;
  diagnosisId: string;
  /** Which entity the change applies to, at the granularity of the source file. */
  entityLevel: string;
  entityId: string;
  entityName: string | null;
  why: string;
  evidence: string;
  confidence: string;
  risk: string;
  rollback: string;
};

/** Every concrete before/after the report proposes, flattened for export. */
export function pendingChanges(report: DiagnosisReport): PendingChange[] {
  const out: PendingChange[] = [];
  for (const rec of report.recommendations) {
    const d = report.diagnoses.find((x) => x.id === rec.diagnosisId);
    for (const f of rec.proposedFields ?? []) {
      out.push({
        ...f,
        recommendationId: rec.id,
        diagnosisId: rec.diagnosisId,
        entityLevel: rec.entity.level,
        entityId: rec.entity.id,
        entityName: rec.entity.label,
        why: rec.action,
        evidence: d?.evidence ?? "",
        confidence: rec.confidence,
        risk: rec.risk,
        rollback: rec.rollback,
      });
    }
  }
  return out;
}

/**
 * Recommendations Qwick cannot express as a field value.
 *
 * Surfaced separately and by name, because a change list that silently omits
 * "your conversion event may not be firing" reads as though nothing else
 * needed doing.
 */
export function manualActions(report: DiagnosisReport): Recommendation[] {
  return report.recommendations.filter((r) => (r.proposedFields ?? []).length === 0);
}

const CHANGES_HEADER = [
  "entity_level",
  "entity_id",
  "entity_name",
  "field",
  "current_value",
  "current_value_note",
  "proposed_value",
  "where_to_apply",
  "why",
  "evidence",
  "confidence",
  "risk",
  "rollback",
  "approved_by",
  "approved_at",
] as const;

const WHERE: Record<ProposedField["appliesIn"], string> = {
  ad_group_csv: "ad-group CSV (Qwick can write this file)",
  ads_manager: "Ads Manager, by hand (no verified upload template carries this field)",
};

/**
 * The change list, as a file.
 *
 * The last two columns are blank on purpose: this doubles as the approval
 * record, and an approval Qwick filled in itself would not be one.
 */
export function changesCsv(report: DiagnosisReport): string {
  const rows: string[][] = [[...CHANGES_HEADER]];
  for (const c of pendingChanges(report)) {
    rows.push([
      c.entityLevel,
      c.entityId,
      c.entityName ?? "",
      c.field,
      c.current ?? "",
      c.currentNote ?? "",
      c.proposed,
      WHERE[c.appliesIn],
      c.why,
      c.evidence,
      c.confidence,
      c.risk,
      c.rollback,
      "",
      "",
    ]);
  }
  for (const r of manualActions(report)) {
    const d = report.diagnoses.find((x) => x.id === r.diagnosisId);
    rows.push([
      r.entity.level,
      r.entity.id,
      r.entity.label ?? "",
      r.affects.join(" ") || "(no field — an action, not a value)",
      "",
      "Qwick has no value to propose for this. It is an action to carry out, not a field to overwrite.",
      "",
      WHERE.ads_manager,
      r.action,
      d?.evidence ?? "",
      r.confidence,
      r.risk,
      r.rollback,
      "",
      "",
    ]);
  }
  return serializeCsv(rows);
}

export type RowDiff = {
  adGroupId: string;
  adGroupName: string;
  field: string;
  before: string;
  after: string;
  /** Why this row got this value, and how strong the basis was. */
  reason?: string;
  purpose?: string | null;
  basis?: string;
  delivery?: string;
};

export type Revision = {
  /** The rewritten file. Empty string when nothing could safely be produced. */
  csv: string;
  changed: RowDiff[];
  unchangedRows: number;
  problems: string[];
  /** False blocks the download. */
  downloadable: boolean;
};

const EMPTY: Revision = {
  csv: "",
  changed: [],
  unchangedRows: 0,
  problems: [],
  downloadable: false,
};

/**
 * Rewrite an **Export for edit** ad-group file with the proposed bids.
 *
 * Matching is by external ID and nothing else. A campaign-level or
 * account-level finding applies to every ad group under it, which is correct:
 * a break-even bid derived from the client's economics is a property of the
 * business, not of one group.
 *
 * The output is verified before it is offered: it is reparsed and compared
 * cell by cell against the input, and any cell that changed without being an
 * approved change blocks the download.
 */
export function reviseAdGroupCsv(
  forEditCsv: string,
  report: DiagnosisReport,
  plan?: OptimizationPlan,
): Revision {
  const problems: string[] = [];
  let parsed;
  try {
    parsed = parseCsvWithHeader(forEditCsv, { stripBom: true });
  } catch (e) {
    return { ...EMPTY, problems: [e instanceof Error ? e.message : "That file is not valid CSV."] };
  }

  const header = parsed.header;
  const expected: readonly string[] = AD_GROUP_CSV_HEADER;
  if (header.length !== expected.length || header.some((h, i) => h.trim() !== expected[i])) {
    return {
      ...EMPTY,
      problems: [
        `This is not the ad-group template. Expected exactly: ${expected.join(",")}. Got: ${header.join(",")}. Qwick will not guess at a different layout, because the file it produces is uploaded into a system that spends money.`,
      ],
    };
  }

  const bidChanges = pendingChanges(report).filter(
    (c) => c.field === "ad_group.max_bid" && c.appliesIn === "ad_group_csv",
  );
  const planCanPrice = plan !== undefined && plan.breakEvenCpcMicros !== null;
  if (bidChanges.length === 0 && !planCanPrice) {
    return {
      ...EMPTY,
      problems: ["No bid change is proposed, so there is nothing to rewrite in this file."],
    };
  }

  const changed: RowDiff[] = [];
  let unchangedRows = 0;

  const out: string[][] = [[...expected]];
  for (const record of parsed.records) {
    const row = expected.map((col) => record[col] ?? "");
    const adGroupId = record["ad_group_id"] ?? "";
    const campaignId = record["campaign_id"] ?? "";

    const bidIndex = expected.indexOf("max_bid");
    const before = row[bidIndex] ?? "";
    const adGroupName = record["adgroup_name"] ?? "";

    // The plan prices each row by its own funnel stage and its own current
    // bid. It takes precedence over the flat campaign-wide change, which is
    // the fallback for when no economics were supplied: one number for every
    // group is the flat-bid mistake, and it is only acceptable as a last
    // resort with its basis shown.
    let after: string | null = null;
    let detail: Partial<RowDiff> = {};

    if (planCanPrice) {
      const priced = bidForAdGroupRow({
        adGroupId,
        adGroupName,
        currentBidMicros: before.trim() === "" ? null : decimalStringToMicros(before),
        plan: plan!,
      });
      if (priced) {
        after = microsToDecimalString(priced.proposedBidMicros);
        detail = {
          reason: priced.reason,
          purpose: priced.purpose,
          basis: priced.basis,
          delivery: priced.delivery,
        };
      }
    }

    if (after === null) {
      const hit = bidChanges.find(
        (c) =>
          (c.entityLevel === "ad_group" && c.entityId === adGroupId) ||
          (c.entityLevel === "campaign" && c.entityId === campaignId) ||
          c.entityId === "__all__",
      );
      if (hit) {
        after = hit.proposed;
        detail = { reason: hit.why, basis: "break_even_flat" };
      }
    }

    if (after !== null && after !== before) {
      row[bidIndex] = after;
      changed.push({
        adGroupId,
        adGroupName,
        field: "max_bid",
        before,
        after,
        ...detail,
      });
    } else {
      unchangedRows++;
    }
    out.push(row);
  }

  const csv = serializeCsv(out);

  // Verify: reparse our own output and confirm every cell is either identical
  // to the input or an approved change. A silent corruption in a file the user
  // uploads is the worst thing this module could ship.
  const reparsed = parseCsvWithHeader(csv, { stripBom: true });
  if (reparsed.records.length !== parsed.records.length) {
    problems.push("The rewritten file does not have the same number of rows as the input.");
  } else {
    for (let i = 0; i < reparsed.records.length; i++) {
      for (const col of expected) {
        const a = parsed.records[i]?.[col] ?? "";
        const b = reparsed.records[i]?.[col] ?? "";
        if (a === b) continue;
        const approved =
          col === "max_bid" &&
          changed.some((c) => c.adGroupId === (reparsed.records[i]?.["ad_group_id"] ?? ""));
        if (!approved) {
          problems.push(
            `Row ${i + 1}: ${col} changed from "${a}" to "${b}" without an approved change.`,
          );
        }
      }
    }
  }

  if (changed.length === 0) {
    problems.push("Every ad group already carries the proposed bid, so the file is unchanged.");
  }

  return {
    csv: problems.length === 0 ? csv : "",
    changed,
    unchangedRows,
    problems,
    downloadable: problems.length === 0,
  };
}

/**
 * Plain-language summary of what a user can and cannot get from the export
 * they actually uploaded. Shown above the download buttons so nobody has to
 * infer why one is missing.
 */
export function whatCanBeProduced(
  report: DiagnosisReport,
  sourceKind: string,
): {
  changes: boolean;
  adGroupFile: "ready" | "needs_for_edit_file" | "nothing_to_change";
  note: string;
} {
  const changes = pendingChanges(report).length > 0 || manualActions(report).length > 0;
  const hasBid = pendingChanges(report).some((c) => c.field === "ad_group.max_bid");

  if (!hasBid) {
    return {
      changes,
      adGroupFile: "nothing_to_change",
      note: "Nothing here changes a field in the ad-group template, so there is no upload file to produce — the recommendations are actions, and the change list has them.",
    };
  }
  if (sourceKind === "for_edit" && report.granularity === "ad_group") {
    return {
      changes,
      adGroupFile: "ready",
      note: "This is an export for edit, so Qwick can rewrite it: same six columns, same rows, new bids, everything else untouched.",
    };
  }
  return {
    changes,
    adGroupFile: "needs_for_edit_file",
    note: "The file you uploaded is a performance report. Its columns — impressions, clicks, cost per click — are calculated by the platform and cannot be uploaded back, so rewriting one and calling it an upload file would be a guess. Export for edit at ad-group level and drop that here, and Qwick will hand back the same file with the new bids in it.",
  };
}
