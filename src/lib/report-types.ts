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
  aiVisibility: number;
  messaging: string;
  positioning: string;
};

export type ConversationProbe = {
  query: string;
  mentioned: boolean;
  rank: string;
  competitorsMentioned: string[];
  why: string;
};

export type IntentCluster = {
  cluster: string;
  share: number;
  sampleQuestions: string[];
};

export type ZeroClickScore = {
  total: number;
  aiVisibility: number;
  conversationCoverage: number;
  competitorShare: number;
  brandRecall: number;
  authority: number;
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

export type RoiEstimate = {
  potentialSearchesPerMonth: number;
  currentMentionRate: number;
  potentialReach: number;
  estimatedTrafficPerMonth: number;
  estimatedRevenueOpportunity: string;
  assumptions: string;
};

export type Report = {
  url: string;
  generatedAt: string;
  business: BusinessIntel;
  competitors: Competitor[];
  conversations: ConversationProbe[];
  mentionRate: number;
  intentClusters: IntentCluster[];
  score: ZeroClickScore;
  opportunities: Opportunity[];
  adsReadiness: AdsReadiness;
  journey: JourneyStage[];
  roi: RoiEstimate;
};

export const AGENTS = [
  { id: 1, name: "Business Intelligence", desc: "Learning the business from the website" },
  { id: 2, name: "Conversation Intelligence", desc: "Running hundreds of AI conversations" },
  { id: 3, name: "Competitor Discovery", desc: "Discovering the real competitive set" },
  { id: 4, name: "Customer Intent Intelligence", desc: "Clustering what buyers actually ask" },
  { id: 5, name: "Zero Click Score", desc: "Scoring visibility inside AI answers" },
  { id: 6, name: "Opportunity Engine", desc: "Turning gaps into actions" },
  { id: 7, name: "AI Ads Readiness", desc: "Building context hints for ChatGPT Ads" },
  { id: 8, name: "Customer Journey", desc: "Mapping conversations across the journey" },
  { id: 9, name: "ROI Engine", desc: "Sizing the zero-click revenue opportunity" },
] as const;
