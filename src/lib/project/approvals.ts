/**
 * Approval gates and staleness propagation (Master Instructions §8).
 *
 * Eleven gates, each approved explicitly by a named person. The important
 * behaviour is not the approving — it is the *un*-approving: changing anything
 * upstream must mark every dependent approval stale, transitively, so the
 * system can never present a downstream sign-off that was given against
 * different facts.
 */

export const APPROVAL_GATES = [
  "company_product_truth",
  "customer_questions",
  "opportunity_clusters",
  "product_offer_mapping",
  "campaign_architecture",
  "context_hints",
  "ads_creative_claims",
  "landing_destinations",
  "measurement_plan",
  "budget_bids_dates_geo",
  "final_deployment_package",
] as const;

export type ApprovalGate = (typeof APPROVAL_GATES)[number];

export const GATE_LABELS: Readonly<Record<ApprovalGate, string>> = {
  company_product_truth: "Company and product understanding",
  customer_questions: "Customer-question inventory",
  opportunity_clusters: "Opportunity clusters",
  product_offer_mapping: "Product and offer mapping",
  campaign_architecture: "Campaign architecture",
  context_hints: "Context hints",
  ads_creative_claims: "Ads, images and claims",
  landing_destinations: "Landing destinations",
  measurement_plan: "Measurement plan",
  budget_bids_dates_geo: "Budget, bids, dates and geography",
  final_deployment_package: "Final deployment package",
};

/**
 * Direct dependencies: `GATE_DEPENDENCIES[g]` lists the gates whose subject
 * matter `g` is built on. Approving `g` is only meaningful while all of these
 * hold, so a change to any of them makes `g` stale.
 */
export const GATE_DEPENDENCIES: Readonly<Record<ApprovalGate, readonly ApprovalGate[]>> = {
  company_product_truth: [],
  customer_questions: ["company_product_truth"],
  opportunity_clusters: ["customer_questions"],
  product_offer_mapping: ["company_product_truth", "opportunity_clusters"],
  landing_destinations: ["company_product_truth", "product_offer_mapping"],
  campaign_architecture: ["opportunity_clusters", "product_offer_mapping"],
  context_hints: ["opportunity_clusters", "campaign_architecture"],
  ads_creative_claims: ["product_offer_mapping", "landing_destinations"],
  measurement_plan: ["landing_destinations", "campaign_architecture"],
  budget_bids_dates_geo: ["campaign_architecture"],
  final_deployment_package: [
    "context_hints",
    "ads_creative_claims",
    "measurement_plan",
    "budget_bids_dates_geo",
  ],
};

export type ApprovalDecision = "approved" | "rejected" | "deferred";

export type ApprovalRecord = {
  gate: ApprovalGate;
  decision: ApprovalDecision;
  /** Identity of the person who decided. Never a system actor. */
  approverId: string;
  approverName: string;
  decidedAt: string;
  /** Required for `rejected`; recorded for overrides so the reason survives. */
  reason?: string;
  /**
   * Becomes true when something this gate depends on changed after the
   * decision. A stale approval is not an approval.
   */
  stale: boolean;
  /** Which upstream gate's change invalidated this, for an honest explanation. */
  staleBecauseOf?: ApprovalGate;
};

export type ApprovalLedger = Partial<Record<ApprovalGate, ApprovalRecord>>;

/* ------------------------------------------------------------------ *
 * Graph
 * ------------------------------------------------------------------ */

/** Gates that directly depend on `gate`. */
export function directDependents(gate: ApprovalGate): ApprovalGate[] {
  return APPROVAL_GATES.filter((candidate) => GATE_DEPENDENCIES[candidate].includes(gate));
}

/**
 * Every gate that transitively depends on `gate`. Breadth-first with a visited
 * set, so a diamond in the graph is visited once and a hypothetical cycle
 * terminates rather than hanging.
 */
export function transitiveDependents(gate: ApprovalGate): ApprovalGate[] {
  const seen = new Set<ApprovalGate>();
  const queue = [...directDependents(gate)];
  while (queue.length > 0) {
    const next = queue.shift() as ApprovalGate;
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...directDependents(next));
  }
  return APPROVAL_GATES.filter((g) => seen.has(g));
}

/** The dependency graph must be acyclic or staleness has no fixed point. */
export function findDependencyCycle(): ApprovalGate[] | null {
  const state = new Map<ApprovalGate, "visiting" | "done">();
  const path: ApprovalGate[] = [];

  const visit = (gate: ApprovalGate): ApprovalGate[] | null => {
    const current = state.get(gate);
    if (current === "done") return null;
    if (current === "visiting") return [...path.slice(path.indexOf(gate)), gate];

    state.set(gate, "visiting");
    path.push(gate);
    for (const dependency of GATE_DEPENDENCIES[gate]) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(gate, "done");
    return null;
  };

  for (const gate of APPROVAL_GATES) {
    const cycle = visit(gate);
    if (cycle) return cycle;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Ledger operations
 * ------------------------------------------------------------------ */

export function approve(
  ledger: ApprovalLedger,
  gate: ApprovalGate,
  approver: { id: string; name: string },
  decidedAt: string,
): ApprovalLedger {
  const blockers = unsatisfiedDependencies(ledger, gate);
  if (blockers.length > 0) {
    throw new Error(
      `Cannot approve "${GATE_LABELS[gate]}" while these are unapproved or stale: ${blockers
        .map((g) => GATE_LABELS[g])
        .join(", ")}.`,
    );
  }
  return {
    ...ledger,
    [gate]: {
      gate,
      decision: "approved",
      approverId: approver.id,
      approverName: approver.name,
      decidedAt,
      stale: false,
    },
  };
}

export function reject(
  ledger: ApprovalLedger,
  gate: ApprovalGate,
  approver: { id: string; name: string },
  decidedAt: string,
  reason: string,
): ApprovalLedger {
  if (!reason.trim()) {
    throw new Error("A rejection must record why, so the decision survives the person.");
  }
  return {
    ...ledger,
    [gate]: {
      gate,
      decision: "rejected",
      approverId: approver.id,
      approverName: approver.name,
      decidedAt,
      reason,
      stale: false,
    },
  };
}

/**
 * Record that the subject matter behind `gate` changed. Every transitively
 * dependent approval becomes stale; the changed gate's own approval is
 * cleared, because the thing it approved no longer exists in that form.
 */
export function invalidateFrom(ledger: ApprovalLedger, gate: ApprovalGate): ApprovalLedger {
  const next: ApprovalLedger = { ...ledger };
  delete next[gate];
  for (const dependent of transitiveDependents(gate)) {
    const record = next[dependent];
    if (record && !record.stale) {
      next[dependent] = { ...record, stale: true, staleBecauseOf: gate };
    }
  }
  return next;
}

export function isSatisfied(ledger: ApprovalLedger, gate: ApprovalGate): boolean {
  const record = ledger[gate];
  return record?.decision === "approved" && !record.stale;
}

/** Dependencies of `gate` that are missing, rejected, deferred or stale. */
export function unsatisfiedDependencies(
  ledger: ApprovalLedger,
  gate: ApprovalGate,
): ApprovalGate[] {
  return GATE_DEPENDENCIES[gate].filter((dependency) => !isSatisfied(ledger, dependency));
}

/**
 * The "Approve Intelligence" milestone: everything research- and
 * strategy-side is signed off, which is what unlocks "Build Campaign".
 */
export const INTELLIGENCE_GATES: readonly ApprovalGate[] = [
  "company_product_truth",
  "customer_questions",
  "opportunity_clusters",
  "product_offer_mapping",
  "landing_destinations",
];

export function intelligenceApproved(ledger: ApprovalLedger): boolean {
  return INTELLIGENCE_GATES.every((gate) => isSatisfied(ledger, gate));
}

/** Every gate must be satisfied before a version can be locked and exported. */
export function readyToLockAndExport(ledger: ApprovalLedger): boolean {
  return APPROVAL_GATES.every((gate) => isSatisfied(ledger, gate));
}

/** What is still standing between the project and an export, in gate order. */
export function outstandingGates(ledger: ApprovalLedger): ApprovalGate[] {
  return APPROVAL_GATES.filter((gate) => !isSatisfied(ledger, gate));
}
