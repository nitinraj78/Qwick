/**
 * Project lifecycle state machine (Master Instructions §4).
 *
 * The system must always know exactly where a project is, and it must never
 * infer that an exported campaign was uploaded or activated. Both of those
 * facts live here as data: the two transitions that cross from "Qwick produced
 * a file" to "the platform has it" are marked `requiresUserConfirmation`, and
 * nothing in the codebase may take them automatically.
 */

export const PROJECT_STATES = [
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
] as const;

export type ProjectState = (typeof PROJECT_STATES)[number];

export type TransitionRule = {
  from: ProjectState;
  to: ProjectState;
  /** Short, user-facing name for the action that causes this transition. */
  action: string;
  /**
   * True when only a human may assert this. Used for the two claims Qwick
   * cannot observe on its own: that a file was uploaded, and that the campaign
   * is live. An authorised platform read connection may also satisfy these.
   */
  requiresUserConfirmation?: boolean;
  /** True when an explicit approval gate must be satisfied first. */
  requiresApproval?: boolean;
  /** True when this walks the project backwards, e.g. because inputs changed. */
  isRegression?: boolean;
};

/**
 * Every legal edge. Anything not listed here is illegal by construction —
 * there is no wildcard and no fallthrough.
 */
export const TRANSITIONS: readonly TransitionRule[] = [
  // Phase A — research
  { from: "researching", to: "needs_input", action: "Request missing evidence" },
  { from: "researching", to: "readiness_review", action: "Complete research" },
  { from: "needs_input", to: "researching", action: "Resume research with new evidence" },
  { from: "needs_input", to: "readiness_review", action: "Proceed without the missing evidence" },

  // Phase C — readiness
  {
    from: "readiness_review",
    to: "intelligence_approved",
    action: "Approve intelligence",
    requiresApproval: true,
  },
  {
    from: "readiness_review",
    to: "needs_input",
    action: "Request more evidence",
    isRegression: true,
  },
  { from: "readiness_review", to: "researching", action: "Re-run research", isRegression: true },

  // Phase E — compile
  { from: "intelligence_approved", to: "campaign_draft", action: "Build campaign" },
  {
    from: "intelligence_approved",
    to: "readiness_review",
    action: "Reopen readiness after an upstream change",
    isRegression: true,
  },
  { from: "campaign_draft", to: "campaign_review", action: "Submit campaign for review" },
  {
    from: "campaign_draft",
    to: "intelligence_approved",
    action: "Discard campaign draft",
    isRegression: true,
  },
  {
    from: "campaign_review",
    to: "campaign_approved",
    action: "Approve campaign",
    requiresApproval: true,
  },
  {
    from: "campaign_review",
    to: "campaign_draft",
    action: "Send back for edits",
    isRegression: true,
  },

  // Phase F — export
  {
    from: "campaign_approved",
    to: "export_ready",
    action: "Lock version and prepare export",
    requiresApproval: true,
  },
  {
    from: "campaign_approved",
    to: "campaign_review",
    action: "Reopen review after an upstream change",
    isRegression: true,
  },
  { from: "export_ready", to: "exported", action: "Generate deployment pack" },
  {
    from: "export_ready",
    to: "campaign_draft",
    action: "Unlock and edit the campaign",
    isRegression: true,
  },

  // The boundary Qwick cannot observe on its own.
  {
    from: "exported",
    to: "uploaded_unverified",
    action: "Confirm the pack was uploaded",
    requiresUserConfirmation: true,
  },
  { from: "exported", to: "export_ready", action: "Regenerate the pack", isRegression: true },
  {
    from: "uploaded_unverified",
    to: "active",
    action: "Confirm the campaign is live",
    requiresUserConfirmation: true,
  },
  {
    from: "uploaded_unverified",
    to: "exported",
    action: "Withdraw the upload confirmation",
    isRegression: true,
  },

  // Phase G — learning
  { from: "active", to: "results_received", action: "Import results" },
  { from: "results_received", to: "changes_proposed", action: "Propose changes" },
  { from: "results_received", to: "active", action: "Keep collecting data" },
  {
    from: "changes_proposed",
    to: "revision_approved",
    action: "Approve changes",
    requiresApproval: true,
  },
  {
    from: "changes_proposed",
    to: "results_received",
    action: "Reject the proposed changes",
    isRegression: true,
  },
  { from: "revision_approved", to: "re_exported", action: "Export the revision" },
  {
    from: "re_exported",
    to: "uploaded_unverified",
    action: "Confirm the revision was uploaded",
    requiresUserConfirmation: true,
  },
  {
    from: "re_exported",
    to: "revision_approved",
    action: "Regenerate the revision",
    isRegression: true,
  },
] as const;

export const INITIAL_STATE: ProjectState = "researching";

/**
 * States from which Qwick has produced a file the user may act on. Used to
 * decide whether the Export Centre has anything to show.
 */
export const STATES_WITH_AN_EXPORT: ReadonlySet<ProjectState> = new Set([
  "exported",
  "uploaded_unverified",
  "active",
  "results_received",
  "changes_proposed",
  "revision_approved",
  "re_exported",
]);

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: ProjectState,
    readonly to: ProjectState,
  ) {
    super(
      `Illegal project transition ${from} → ${to}. Legal next states: ${
        nextStates(from).join(", ") || "(none)"
      }`,
    );
    this.name = "IllegalTransitionError";
  }
}

export class ConfirmationRequiredError extends Error {
  constructor(readonly rule: TransitionRule) {
    super(
      `${rule.from} → ${rule.to} ("${rule.action}") asserts something Qwick cannot observe. ` +
        "It requires explicit user confirmation or an authorised platform read.",
    );
    this.name = "ConfirmationRequiredError";
  }
}

export class ApprovalRequiredError extends Error {
  constructor(readonly rule: TransitionRule) {
    super(`${rule.from} → ${rule.to} ("${rule.action}") requires an explicit approval first.`);
    this.name = "ApprovalRequiredError";
  }
}

export function findTransition(from: ProjectState, to: ProjectState): TransitionRule | undefined {
  return TRANSITIONS.find((t) => t.from === from && t.to === to);
}

export function canTransition(from: ProjectState, to: ProjectState): boolean {
  return findTransition(from, to) !== undefined;
}

/** Every state reachable in one step, in declaration order. */
export function nextStates(from: ProjectState): ProjectState[] {
  return TRANSITIONS.filter((t) => t.from === from).map((t) => t.to);
}

/** Every transition available from a state, with its metadata, for the UI. */
export function availableTransitions(from: ProjectState): TransitionRule[] {
  return TRANSITIONS.filter((t) => t.from === from);
}

export type TransitionContext = {
  /** The user explicitly confirmed the claim this transition asserts. */
  userConfirmed?: boolean;
  /** The required approval gate is satisfied and not stale. */
  approvalSatisfied?: boolean;
};

/**
 * Apply a transition or throw. Returns the new state so callers read as
 * `state = transition(state, "exported", { userConfirmed: true })`.
 */
export function transition(
  from: ProjectState,
  to: ProjectState,
  context: TransitionContext = {},
): ProjectState {
  const rule = findTransition(from, to);
  if (!rule) throw new IllegalTransitionError(from, to);
  if (rule.requiresUserConfirmation && context.userConfirmed !== true) {
    throw new ConfirmationRequiredError(rule);
  }
  if (rule.requiresApproval && context.approvalSatisfied !== true) {
    throw new ApprovalRequiredError(rule);
  }
  return to;
}

export function isProjectState(value: unknown): value is ProjectState {
  return typeof value === "string" && (PROJECT_STATES as readonly string[]).includes(value);
}
