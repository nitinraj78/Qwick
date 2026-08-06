import { describe, expect, it } from "vitest";
import {
  ApprovalRequiredError,
  ConfirmationRequiredError,
  IllegalTransitionError,
  INITIAL_STATE,
  PROJECT_STATES,
  STATES_WITH_AN_EXPORT,
  TRANSITIONS,
  availableTransitions,
  canTransition,
  findTransition,
  isProjectState,
  nextStates,
  transition,
  type ProjectState,
} from "./state";

describe("state inventory", () => {
  it("declares exactly the fifteen states from the contract", () => {
    expect(PROJECT_STATES).toEqual([
      "researching",
      "needs_input",
      "readiness_review",
      "intelligence_approved",
      "campaign_draft",
      "campaign_review",
      "campaign_approved",
      "export_ready",
      "exported",
      "uploaded_unverified",
      "active",
      "results_received",
      "changes_proposed",
      "revision_approved",
      "re_exported",
    ]);
  });

  it("starts a project in research", () => {
    expect(INITIAL_STATE).toBe("researching");
  });

  it("has no transition referencing an unknown state", () => {
    for (const rule of TRANSITIONS) {
      expect(isProjectState(rule.from)).toBe(true);
      expect(isProjectState(rule.to)).toBe(true);
    }
  });

  it("declares no duplicate edges", () => {
    const keys = TRANSITIONS.map((t) => `${t.from}→${t.to}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("has no self-transitions", () => {
    expect(TRANSITIONS.filter((t) => t.from === t.to)).toEqual([]);
  });

  it("leaves every state reachable from the initial state", () => {
    const seen = new Set<ProjectState>([INITIAL_STATE]);
    const queue: ProjectState[] = [INITIAL_STATE];
    while (queue.length > 0) {
      for (const next of nextStates(queue.shift() as ProjectState)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    expect([...PROJECT_STATES].filter((s) => !seen.has(s))).toEqual([]);
  });

  it("gives every state except the terminal loop an onward move", () => {
    for (const state of PROJECT_STATES) {
      expect(nextStates(state).length, `${state} is a dead end`).toBeGreaterThan(0);
    }
  });
});

describe("legal transitions", () => {
  it("walks the happy path from research to an uploaded, live campaign", () => {
    let state: ProjectState = INITIAL_STATE;
    state = transition(state, "readiness_review");
    state = transition(state, "intelligence_approved", { approvalSatisfied: true });
    state = transition(state, "campaign_draft");
    state = transition(state, "campaign_review");
    state = transition(state, "campaign_approved", { approvalSatisfied: true });
    state = transition(state, "export_ready", { approvalSatisfied: true });
    state = transition(state, "exported");
    state = transition(state, "uploaded_unverified", { userConfirmed: true });
    state = transition(state, "active", { userConfirmed: true });
    expect(state).toBe("active");
  });

  it("walks the learning loop back around to a re-export", () => {
    let state: ProjectState = "active";
    state = transition(state, "results_received");
    state = transition(state, "changes_proposed");
    state = transition(state, "revision_approved", { approvalSatisfied: true });
    state = transition(state, "re_exported");
    state = transition(state, "uploaded_unverified", { userConfirmed: true });
    expect(state).toBe("uploaded_unverified");
  });

  it("allows a project to fall back for missing evidence", () => {
    expect(transition("readiness_review", "needs_input")).toBe("needs_input");
    expect(transition("needs_input", "researching")).toBe("researching");
  });
});

describe("illegal transitions", () => {
  const illegal: [ProjectState, ProjectState][] = [
    ["researching", "active"],
    ["researching", "exported"],
    ["campaign_draft", "exported"],
    ["export_ready", "active"],
    ["exported", "active"],
    ["intelligence_approved", "export_ready"],
    ["active", "researching"],
    ["results_received", "re_exported"],
    ["needs_input", "campaign_approved"],
  ];

  for (const [from, to] of illegal) {
    it(`rejects ${from} → ${to}`, () => {
      expect(canTransition(from, to)).toBe(false);
      expect(() => transition(from, to, { userConfirmed: true, approvalSatisfied: true })).toThrow(
        IllegalTransitionError,
      );
    });
  }

  it("names the legal alternatives in the error", () => {
    try {
      transition("researching", "active");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as Error).message).toContain("needs_input");
      expect((error as Error).message).toContain("readiness_review");
    }
  });
});

describe("upload and activation can never be inferred", () => {
  it("refuses to mark a pack uploaded without explicit confirmation", () => {
    expect(() => transition("exported", "uploaded_unverified")).toThrow(ConfirmationRequiredError);
  });

  it("refuses to mark a campaign live without explicit confirmation", () => {
    expect(() => transition("uploaded_unverified", "active")).toThrow(ConfirmationRequiredError);
  });

  it("refuses to mark a revision uploaded without explicit confirmation", () => {
    expect(() => transition("re_exported", "uploaded_unverified")).toThrow(
      ConfirmationRequiredError,
    );
  });

  it("marks exactly the three platform-boundary crossings as user-confirmed", () => {
    const confirmed = TRANSITIONS.filter((t) => t.requiresUserConfirmation).map(
      (t) => `${t.from}→${t.to}`,
    );
    expect(confirmed.sort()).toEqual(
      [
        "exported→uploaded_unverified",
        "re_exported→uploaded_unverified",
        "uploaded_unverified→active",
      ].sort(),
    );
  });

  it("lets a user withdraw an upload confirmation", () => {
    expect(transition("uploaded_unverified", "exported")).toBe("exported");
  });
});

describe("approval-gated transitions", () => {
  const gated: [ProjectState, ProjectState][] = [
    ["readiness_review", "intelligence_approved"],
    ["campaign_review", "campaign_approved"],
    ["campaign_approved", "export_ready"],
    ["changes_proposed", "revision_approved"],
  ];

  for (const [from, to] of gated) {
    it(`blocks ${from} → ${to} without a satisfied approval`, () => {
      expect(() => transition(from, to)).toThrow(ApprovalRequiredError);
      expect(transition(from, to, { approvalSatisfied: true })).toBe(to);
    });
  }

  it("does not gate a regression, so a project can always be reopened", () => {
    for (const rule of TRANSITIONS.filter((t) => t.isRegression)) {
      expect(rule.requiresApproval, `${rule.from}→${rule.to}`).not.toBe(true);
    }
  });
});

describe("helpers", () => {
  it("exposes each transition's action label for the UI", () => {
    const rule = findTransition("campaign_approved", "export_ready");
    expect(rule?.action).toBe("Lock version and prepare export");
  });

  it("lists available transitions with their metadata", () => {
    const options = availableTransitions("exported");
    expect(options.map((o) => o.to)).toEqual(["uploaded_unverified", "export_ready"]);
    expect(options[0]?.requiresUserConfirmation).toBe(true);
  });

  it("knows which states have a downloadable export behind them", () => {
    expect(STATES_WITH_AN_EXPORT.has("exported")).toBe(true);
    expect(STATES_WITH_AN_EXPORT.has("active")).toBe(true);
    expect(STATES_WITH_AN_EXPORT.has("export_ready")).toBe(false);
    expect(STATES_WITH_AN_EXPORT.has("researching")).toBe(false);
  });

  it("rejects unknown values as project states", () => {
    expect(isProjectState("uploaded")).toBe(false);
    expect(isProjectState(null)).toBe(false);
  });
});
