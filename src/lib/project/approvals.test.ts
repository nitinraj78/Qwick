import { describe, expect, it } from "vitest";
import {
  APPROVAL_GATES,
  GATE_DEPENDENCIES,
  GATE_LABELS,
  INTELLIGENCE_GATES,
  approve,
  directDependents,
  findDependencyCycle,
  intelligenceApproved,
  invalidateFrom,
  isSatisfied,
  outstandingGates,
  readyToLockAndExport,
  reject,
  transitiveDependents,
  unsatisfiedDependencies,
  type ApprovalGate,
  type ApprovalLedger,
} from "./approvals";

const ALICE = { id: "u_alice", name: "Alice" };
const T0 = "2026-08-06T10:00:00.000Z";

/** Approve every gate in dependency order. */
function fullyApproved(): ApprovalLedger {
  let ledger: ApprovalLedger = {};
  for (const gate of orderedByDependency()) {
    ledger = approve(ledger, gate, ALICE, T0);
  }
  return ledger;
}

/** Topological order over the gate graph. */
function orderedByDependency(): ApprovalGate[] {
  const ordered: ApprovalGate[] = [];
  const placed = new Set<ApprovalGate>();
  while (ordered.length < APPROVAL_GATES.length) {
    const before = ordered.length;
    for (const gate of APPROVAL_GATES) {
      if (placed.has(gate)) continue;
      if (GATE_DEPENDENCIES[gate].every((d) => placed.has(d))) {
        ordered.push(gate);
        placed.add(gate);
      }
    }
    if (ordered.length === before) throw new Error("gate graph is not orderable");
  }
  return ordered;
}

describe("gate inventory", () => {
  it("declares exactly the eleven gates from the contract", () => {
    expect(APPROVAL_GATES).toHaveLength(11);
    expect(APPROVAL_GATES).toContain("company_product_truth");
    expect(APPROVAL_GATES).toContain("final_deployment_package");
  });

  it("labels every gate for the UI", () => {
    for (const gate of APPROVAL_GATES) {
      expect(GATE_LABELS[gate]?.length).toBeGreaterThan(0);
    }
  });

  it("declares dependencies for every gate", () => {
    for (const gate of APPROVAL_GATES) {
      expect(GATE_DEPENDENCIES[gate]).toBeDefined();
    }
  });

  it("references only known gates as dependencies", () => {
    for (const gate of APPROVAL_GATES) {
      for (const dependency of GATE_DEPENDENCIES[gate]) {
        expect(APPROVAL_GATES).toContain(dependency);
      }
    }
  });

  it("has an acyclic dependency graph", () => {
    expect(findDependencyCycle()).toBeNull();
  });

  it("roots the graph at company and product truth", () => {
    expect(GATE_DEPENDENCIES.company_product_truth).toEqual([]);
    const roots = APPROVAL_GATES.filter((g) => GATE_DEPENDENCIES[g].length === 0);
    expect(roots).toEqual(["company_product_truth"]);
  });

  it("makes every gate an ancestor of the final package", () => {
    for (const gate of APPROVAL_GATES) {
      if (gate === "final_deployment_package") continue;
      expect(transitiveDependents(gate), `${gate} does not reach the final package`).toContain(
        "final_deployment_package",
      );
    }
  });
});

describe("approving", () => {
  it("records who approved and when", () => {
    const ledger = approve({}, "company_product_truth", ALICE, T0);
    expect(ledger.company_product_truth).toMatchObject({
      decision: "approved",
      approverId: "u_alice",
      approverName: "Alice",
      decidedAt: T0,
      stale: false,
    });
  });

  it("refuses to approve a gate whose dependencies are unapproved", () => {
    expect(() => approve({}, "customer_questions", ALICE, T0)).toThrow(
      /Company and product understanding/,
    );
  });

  it("allows approval once dependencies hold", () => {
    let ledger = approve({}, "company_product_truth", ALICE, T0);
    ledger = approve(ledger, "customer_questions", ALICE, T0);
    expect(isSatisfied(ledger, "customer_questions")).toBe(true);
  });

  it("can approve all eleven gates in dependency order", () => {
    expect(readyToLockAndExport(fullyApproved())).toBe(true);
    expect(outstandingGates(fullyApproved())).toEqual([]);
  });
});

describe("rejecting", () => {
  it("requires a reason", () => {
    expect(() => reject({}, "company_product_truth", ALICE, T0, "   ")).toThrow(/why/);
  });

  it("records the reason and does not count as satisfied", () => {
    const ledger = reject({}, "company_product_truth", ALICE, T0, "Pricing is wrong on two SKUs");
    expect(ledger.company_product_truth?.reason).toBe("Pricing is wrong on two SKUs");
    expect(isSatisfied(ledger, "company_product_truth")).toBe(false);
  });

  it("blocks downstream approval while a dependency is rejected", () => {
    const ledger = reject({}, "company_product_truth", ALICE, T0, "wrong prices");
    expect(unsatisfiedDependencies(ledger, "customer_questions")).toEqual([
      "company_product_truth",
    ]);
  });
});

describe("staleness propagation", () => {
  it("clears the changed gate's own approval", () => {
    const ledger = invalidateFrom(fullyApproved(), "company_product_truth");
    expect(ledger.company_product_truth).toBeUndefined();
  });

  it("marks every downstream approval stale when the root changes", () => {
    const ledger = invalidateFrom(fullyApproved(), "company_product_truth");
    for (const gate of APPROVAL_GATES) {
      if (gate === "company_product_truth") continue;
      expect(ledger[gate]?.stale, `${gate} should be stale`).toBe(true);
    }
    expect(readyToLockAndExport(ledger)).toBe(false);
  });

  it("propagates transitively, not just one hop", () => {
    // customer_questions → opportunity_clusters → campaign_architecture →
    // budget_bids_dates_geo is three hops from the changed gate.
    const ledger = invalidateFrom(fullyApproved(), "customer_questions");
    expect(ledger.budget_bids_dates_geo?.stale).toBe(true);
    expect(ledger.final_deployment_package?.stale).toBe(true);
  });

  it("leaves gates that do not depend on the change alone", () => {
    const ledger = invalidateFrom(fullyApproved(), "budget_bids_dates_geo");
    expect(ledger.company_product_truth?.stale).toBe(false);
    expect(ledger.customer_questions?.stale).toBe(false);
    expect(ledger.context_hints?.stale).toBe(false);
    // But the package that includes budgets is stale.
    expect(ledger.final_deployment_package?.stale).toBe(true);
  });

  it("explains which upstream change caused the staleness", () => {
    const ledger = invalidateFrom(fullyApproved(), "landing_destinations");
    expect(ledger.ads_creative_claims?.staleBecauseOf).toBe("landing_destinations");
  });

  it("does not overwrite the original cause when a second change lands", () => {
    let ledger = invalidateFrom(fullyApproved(), "landing_destinations");
    ledger = invalidateFrom(ledger, "product_offer_mapping");
    expect(ledger.ads_creative_claims?.staleBecauseOf).toBe("landing_destinations");
  });

  it("requires re-approval after staleness, and re-approval clears it", () => {
    let ledger = invalidateFrom(fullyApproved(), "company_product_truth");
    expect(isSatisfied(ledger, "customer_questions")).toBe(false);

    ledger = approve(ledger, "company_product_truth", ALICE, T0);
    // Still stale until explicitly re-approved — approving the parent does not
    // silently re-bless the child.
    expect(isSatisfied(ledger, "customer_questions")).toBe(false);

    ledger = approve(ledger, "customer_questions", ALICE, T0);
    expect(isSatisfied(ledger, "customer_questions")).toBe(true);
  });

  it("is a no-op on an empty ledger", () => {
    expect(invalidateFrom({}, "company_product_truth")).toEqual({});
  });
});

describe("dependents", () => {
  it("finds direct dependents", () => {
    expect(directDependents("customer_questions")).toEqual(["opportunity_clusters"]);
  });

  it("returns transitive dependents in canonical gate order", () => {
    const dependents = transitiveDependents("opportunity_clusters");
    const indices = dependents.map((g) => APPROVAL_GATES.indexOf(g));
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it("returns nothing for the leaf gate", () => {
    expect(transitiveDependents("final_deployment_package")).toEqual([]);
  });
});

describe("intelligence milestone", () => {
  it("is not reached before the research gates are signed off", () => {
    expect(intelligenceApproved({})).toBe(false);
  });

  it("is reached once every intelligence gate holds", () => {
    let ledger: ApprovalLedger = {};
    for (const gate of orderedByDependency()) {
      if (!INTELLIGENCE_GATES.includes(gate)) continue;
      ledger = approve(ledger, gate, ALICE, T0);
    }
    expect(intelligenceApproved(ledger)).toBe(true);
  });

  it("is lost again when upstream evidence changes", () => {
    const ledger = invalidateFrom(fullyApproved(), "company_product_truth");
    expect(intelligenceApproved(ledger)).toBe(false);
  });
});
