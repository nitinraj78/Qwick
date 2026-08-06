export type Persona = { name: string; role: string; pains: string };

export type BusinessIntel = {
  companyName: string;
  tagline: string;
  industry: string;
  products: string[];
  services: string[];
  pricing: string[];
  icp: string;
  personas: Persona[];
  valueProposition: string;
  countries: string[];
  technologies: string[];
  brandPositioning: string;
};

export type Competitor = {
  name: string;
  url: string;
  features: string;
  pricing: string;
  /**
   * No aiVisibility. Probes measure this brand's presence, not each
   * competitor's; scoring a competitor needs a separate probe set per
   * competitor, which is never run.
   */
  messaging: string;
  positioning: string;
};

export type ConversationProbe = {
  query: string;
  /** Measured by the live probe. */
  mentioned: boolean;
  /** Measured by the live probe. */
  competitorsMentioned: string[];
  /** The model's interpretation of the measured outcome, not a measurement. */
  why: string;
};

export type IntentCluster = {
  cluster: string;
  /** No share. Question volume is not observed, so a share would be allocated. */
  sampleQuestions: string[];
};

/**
 * Computed from probe evidence in lib/report/evidence-gate.ts, never asked of
 * the model. `null` means the signal has no measurement behind it and must be
 * rendered as not measured rather than filled in.
 */
export type ZeroClickScore = {
  total: number | null;
  fromSignals: string[];
  ofTotalSignals: number;
  basis: string;
  aiVisibility: number | null;
  competitorPresence: number | null;
  conversationCoverage: null;
  brandRecall: null;
  authority: null;
};

export type Opportunity = {
  type: string;
  title: string;
  impact: number;
  rationale: string;
};

export type ContextHint = {
  hint: string;
  audience: string;
  strength: number;
};

export type AdsReadiness = {
  ready: boolean;
  verdict: string;
  reasons: string[];
  contextHints: ContextHint[];
};

export type JourneyStage = {
  stage: string;
  discovery: string;
  dropOff: string;
  competitorWin: string;
  adPlacement: string;
};

export type AdCreative = {
  headline: string;
  body: string;
  cta: string;
  landingPage: string;
  offer: string;
};

export type AdSimulation = {
  query: string;
  intent: string;
  aiAnswer: string;
  ad: AdCreative;
  /**
   * No scores and no competitorAds. An ad that has never run has no delivery
   * data to score, and Qwick has never observed a competitor's actual ad.
   */
  verdict: string;
  missedOpportunities: string[];
};

export type AdContext = {
  url: string;
  companyName: string;
  valueProposition: string;
  industry: string;
  icp: string;
  products: string[];
  competitors: string[];
};

export type LiveProbe = {
  query: string;
  mentioned: boolean;
  competitorsMentioned: string[];
  answerSnippet: string;
};

export type StageBusiness = {
  url: string;
  siteDigest: string;
  business: BusinessIntel;
  competitors: Competitor[];
  probeQueries: string[];
};

export type StageProbe = {
  probes: LiveProbe[];
  measuredMentionRate: number;
  probeCount: number;
};

export type StageDownstreamInput = {
  url: string;
  siteDigest: string;
  companyName: string;
  valueProposition: string;
  industry: string;
  icp: string;
  products: string[];
  competitors: string[];
  probe: StageProbe;
};

export type Report = {
  url: string;
  generatedAt: string;
  business: BusinessIntel;
  competitors: Competitor[];
  conversations: ConversationProbe[];
  mentionRate: number;
  probes: LiveProbe[];
  probeCount: number;
  intentClusters: IntentCluster[];
  score: ZeroClickScore;
  opportunities: Opportunity[];
  adsReadiness: AdsReadiness;
  journey: JourneyStage[];
  /** No roi. See lib/report/evidence-gate.ts UNMEASURABLE.roi. */
  adSimulations: AdSimulation[];
};

/** A report that is still being assembled stage by stage. */
export type PartialReport = Pick<
  Report,
  "url" | "generatedAt" | "business" | "competitors" | "mentionRate" | "probes" | "probeCount"
> &
  Partial<
    Pick<
      Report,
      | "conversations"
      | "intentClusters"
      | "journey"
      | "score"
      | "opportunities"
      | "adsReadiness"
      | "adSimulations"
    >
  >;

export function adContextFromReport(report: PartialReport): AdContext {
  return {
    url: report.url,
    companyName: report.business.companyName,
    valueProposition: report.business.valueProposition,
    industry: report.business.industry,
    icp: report.business.icp,
    products: report.business.products.slice(0, 6),
    competitors: report.competitors.map((c) => c.name).slice(0, 5),
  };
}

export const AGENTS = [
  { id: 1, name: "Business Intelligence", desc: "Learning the business from the website" },
  {
    id: 2,
    name: "Conversation Intelligence",
    desc: "Probing live AI answers with no brand context",
  },
  { id: 3, name: "Competitor Discovery", desc: "Discovering the real competitive set" },
  { id: 4, name: "Customer Intent Intelligence", desc: "Clustering what buyers actually ask" },
  { id: 5, name: "Zero Click Score", desc: "Scoring visibility inside AI answers" },
  { id: 6, name: "Opportunity Engine", desc: "Turning gaps into actions" },
  { id: 7, name: "AI Ads Readiness", desc: "Building context hints for ChatGPT Ads" },
  { id: 8, name: "Customer Journey", desc: "Mapping conversations across the journey" },
  { id: 9, name: "ROI Engine", desc: "Blocked — needs analytics and order data" },
  { id: 10, name: "AI Ads Simulator", desc: "Previewing your sponsored ad inside AI answers" },
] as const;
