import { streamText, Output, NoObjectGeneratedError } from "ai";
import { z } from "zod";
import { createLovableAiGatewayProvider } from "./ai-gateway.server";
import type { AdContext, AdSimulation, Report } from "./report-types";

const MODEL = "google/gemini-3.6-flash";

function normalizeUrl(raw: string) {
  const trimmed = raw.trim();
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return new URL(withProtocol).toString();
}

async function fetchSiteText(url: string) {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ZeroClickAI/1.0)" },
      signal: AbortSignal.timeout(20000),
    });
    const html = await res.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.slice(0, 14000);
  } catch {
    return "";
  }
}

const businessSchema = z.object({
  business: z.object({
    companyName: z.string(),
    tagline: z.string(),
    industry: z.string(),
    products: z.array(z.string()),
    services: z.array(z.string()),
    pricing: z.array(z.string()),
    icp: z.string(),
    personas: z.array(z.object({ name: z.string(), role: z.string(), pains: z.string() })),
    valueProposition: z.string(),
    countries: z.array(z.string()),
    technologies: z.array(z.string()),
    brandPositioning: z.string(),
  }),
  competitors: z.array(
    z.object({
      name: z.string(),
      url: z.string(),
      features: z.string(),
      pricing: z.string(),
      aiVisibility: z.number(),
      messaging: z.string(),
      positioning: z.string(),
    }),
  ),
});

const conversationSchema = z.object({
  mentionRate: z.number(),
  conversations: z.array(
    z.object({
      query: z.string(),
      mentioned: z.boolean(),
      rank: z.string(),
      competitorsMentioned: z.array(z.string()),
      why: z.string(),
    }),
  ),
  intentClusters: z.array(
    z.object({
      cluster: z.string(),
      share: z.number(),
      sampleQuestions: z.array(z.string()),
    }),
  ),
  journey: z.array(
    z.object({
      stage: z.string(),
      discovery: z.string(),
      dropOff: z.string(),
      competitorWin: z.string(),
      adPlacement: z.string(),
    }),
  ),
});

const growthSchema = z.object({
  score: z.object({
    total: z.number(),
    aiVisibility: z.number(),
    conversationCoverage: z.number(),
    competitorShare: z.number(),
    brandRecall: z.number(),
    authority: z.number(),
  }),
  opportunities: z.array(
    z.object({
      type: z.string(),
      title: z.string(),
      impact: z.number(),
      rationale: z.string(),
    }),
  ),
  adsReadiness: z.object({
    ready: z.boolean(),
    verdict: z.string(),
    reasons: z.array(z.string()),
    contextHints: z.array(
      z.object({ hint: z.string(), audience: z.string(), strength: z.number() }),
    ),
  }),
  roi: z.object({
    potentialSearchesPerMonth: z.number(),
    currentMentionRate: z.number(),
    potentialReach: z.number(),
    estimatedTrafficPerMonth: z.number(),
    estimatedRevenueOpportunity: z.string(),
    assumptions: z.string(),
  }),
});

const adCreativeSchema = z.object({
  headline: z.string(),
  body: z.string(),
  cta: z.string(),
  landingPage: z.string(),
  offer: z.string(),
});

const adSimulationSchema = z.object({
  query: z.string(),
  intent: z.string(),
  aiAnswer: z.string(),
  ad: adCreativeSchema,
  scores: z.object({
    relevance: z.number(),
    contextMatch: z.number(),
    headlineStrength: z.number(),
    ctaStrength: z.number(),
    landingPageAlignment: z.number(),
    visibility: z.number(),
  }),
  verdict: z.string(),
  missedOpportunities: z.array(z.string()),
  competitorAds: z.array(
    z.object({
      competitor: z.string(),
      headline: z.string(),
      cta: z.string(),
      whyItWins: z.string(),
    }),
  ),
});

const adsSchema = z.object({ simulations: z.array(adSimulationSchema) });


async function structured<T>(
  model: ReturnType<ReturnType<typeof createLovableAiGatewayProvider>>,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
): Promise<T> {
  try {
    const result = streamText({
      model,
      system,
      prompt,
      output: Output.object({ schema }),
    });
    return await result.output;
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) {
      const text = error.text ?? "";
      console.error("[zeroclick] schema miss, raw text:", text.slice(0, 3000));
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const parsed = schema.safeParse(JSON.parse(match[0]));
          if (parsed.success) return parsed.data;
          console.error("[zeroclick] parse issues:", JSON.stringify(parsed.error.issues).slice(0, 2000));
        } catch (e) {
          console.error("[zeroclick] json parse failed", e);
        }
      }
    }
    throw error;
  }

}

const BASE_SYSTEM =
  "You are ZeroClick AI, a customer-intelligence engine that measures how a business performs inside AI assistant conversations (ChatGPT, Gemini, Perplexity) rather than Google search. You reason like an analyst: concrete, specific, no filler, no marketing fluff. Every field must be grounded in the supplied website content and your knowledge of the market. Never leave arrays empty.";

const AD_SYSTEM =
  "You are ZeroClick AI's AI-Ads Simulator. You write and grade sponsored placements that appear INSIDE AI assistant answers (ChatGPT Ads format): short, contextual, useful, never shouty. The question is the targeting signal — an ad only works if it is the natural next step of that exact conversation moment. You grade honestly and are willing to give low scores.";

const AD_INSTRUCTIONS = `For each simulation return:
- query: the exact customer prompt.
- intent: the buying intent behind it in 4-8 words.
- aiAnswer: how ChatGPT would realistically answer that prompt in 2-3 sentences, naming real competitors where it would.
- ad: the sponsored placement for THIS brand — headline (max 60 chars, specific, no exclamation marks), body (max 150 chars, one concrete proof or number), cta (2-4 words, verb first), landingPage (the exact URL path on the brand's domain this should point to, e.g. https://domain.com/comparison), offer (the concrete hook, e.g. "Free score for your first deck").
- scores: relevance, contextMatch, headlineStrength, ctaStrength, landingPageAlignment, visibility — each an INTEGER 0-100. Be strict: 90+ only for placements that are unmistakably the right answer to the prompt.
- verdict: one honest sentence on whether this ad would earn the click in this conversation.
- missedOpportunities: 3 specific things this ad or the landing page fails to do for this prompt.
- competitorAds: 2 competitor ads that would compete for the same prompt — competitor name, their likely headline, their cta, and whyItWins in one sentence.`;


export async function runAnalysis(rawUrl: string): Promise<Report> {
  const apiKey = process.env["LOVABLE_API_KEY"];
  if (!apiKey) throw new Error("Missing LOVABLE_API_KEY");

  const url = normalizeUrl(rawUrl);
  const siteText = await fetchSiteText(url);

  const gateway = createLovableAiGatewayProvider(apiKey, undefined, {
    structuredOutputs: true,
  });

  const model = gateway(MODEL);

  const context = siteText
    ? `Website: ${url}\n\nExtracted website content:\n${siteText}`
    : `Website: ${url}\n\n(The page could not be fetched. Infer the business from the domain name and your knowledge, and be explicit where you are inferring.)`;

  const a = await structured(
    model,
    businessSchema,
    BASE_SYSTEM,
    `${context}\n\nAgent 1 — Business Intelligence: extract company name, one-line tagline, industry, products, services, pricing signals, ICP, 3-4 buyer personas, value proposition, target countries, technologies detected or implied, and brand positioning.\n\nAgent 3 — Competitor Discovery: do NOT ask who the competitors are, discover 5 real named competitors that an AI assistant would actually recommend for this category. For each give the website domain, feature summary, pricing summary, an aiVisibility score 0-100 estimating how often an AI assistant names them, messaging angle and positioning.`,
  );

  const adContextLine = `Company: ${a.business.companyName} — ${a.business.valueProposition}\nIndustry: ${a.business.industry}\nICP: ${a.business.icp}\nProducts: ${a.business.products.join(", ")}\nCompetitors: ${a.competitors.map((x) => x.name).join(", ")}\nLanding domain: ${url}`;

  const [b, c, d] = await Promise.all([
    structured(
      model,
      conversationSchema,
      BASE_SYSTEM,
      `${context}\n\nCompany: ${a.business.companyName} — ${a.business.valueProposition}\nCompetitors: ${a.competitors.map((x) => x.name).join(", ")}\n\nAgent 2 — Conversation Intelligence: simulate the buying-intent questions real customers type into AI assistants for this category. Return 12 high-intent queries. For each: is this brand mentioned in a typical AI answer, its rank ("not mentioned", "#1", "#3", "occasionally"), which competitors get named instead, and WHY. Also return the overall mentionRate as a percentage number 0-100.\n\nAgent 4 — Customer Intent Intelligence: 6 intent clusters with a share percentage (summing to about 100) and 3 sample questions each.\n\nAgent 8 — Customer Journey: exactly 5 stages named Awareness, Research, Compare, Evaluate, Decision. For each say where customers discover the brand, where they drop off, where competitors win, and where ChatGPT Ads should appear.`,
    ),
    structured(
      model,
      growthSchema,
      BASE_SYSTEM,
      `${context}\n\nCompany: ${a.business.companyName} — ${a.business.valueProposition}\nIndustry: ${a.business.industry}\nICP: ${a.business.icp}\nCompetitors: ${a.competitors.map((x) => `${x.name} (AI visibility ${x.aiVisibility})`).join(", ")}\n\nAgent 5 — Zero Click Score: return total 0-100 plus five sub-metrics 0-100: aiVisibility, conversationCoverage, competitorShare, brandRecall, authority. Be realistic and unflattering where deserved.\n\nAgent 6 — Opportunity Engine: 8 concrete opportunities, not reports. type is one of "Missing Comparison Page", "Missing Landing Page", "Missing FAQ", "Missing Conversation", "Missing Proof". title is the exact asset to create (e.g. "Brand vs Competitor"). impact is an INTEGER from 1 to 5 only. rationale is one sentence.\n\nAgent 7 — AI Ads Readiness: can this company advertise inside AI conversations? Give a verdict sentence, 4 reasons, and 5 Context Hints in the ChatGPT Ads playbook format — a hint describing the conversation moment ("Founders trying to raise their first round"), the audience it targets, and strength as an INTEGER from 1 to 5 only.\n\nAgent 9 — ROI: estimate potentialSearchesPerMonth (AI conversations in this category), currentMentionRate percent, potentialReach percent, estimatedTrafficPerMonth, estimatedRevenueOpportunity as a formatted currency string in the company's home currency, and a one-line assumptions note.`,
    ),
    structured(
      model,
      adsSchema,
      AD_SYSTEM,
      `${adContextLine}\n\nAgent 10 — AI Ads Simulator: produce 4 simulations for 4 DIFFERENT high-intent customer prompts across the funnel (a problem prompt, a comparison prompt, a "best tool for X" prompt, and a pricing/decision prompt).\n\n${AD_INSTRUCTIONS}`,
    ),
  ]);

  return {
    url,
    generatedAt: new Date().toISOString(),
    business: a.business,
    competitors: a.competitors,
    conversations: b.conversations,
    mentionRate: b.mentionRate,
    intentClusters: b.intentClusters,
    journey: b.journey,
    score: c.score,
    opportunities: c.opportunities,
    adsReadiness: c.adsReadiness,
    roi: c.roi,
    adSimulations: d.simulations,
  };
}

export async function simulateAd(input: {
  context: AdContext;
  query: string;
  optimize?: boolean | undefined;
  previousAd?: { headline: string; body: string; cta: string } | null | undefined;
}): Promise<AdSimulation> {
  const apiKey = process.env["LOVABLE_API_KEY"];
  if (!apiKey) throw new Error("Missing LOVABLE_API_KEY");

  const gateway = createLovableAiGatewayProvider(apiKey, undefined, {
    structuredOutputs: true,
  });
  const model = gateway(MODEL);
  const ctx = input.context;

  const contextLine = `Company: ${ctx.companyName} — ${ctx.valueProposition}\nIndustry: ${ctx.industry}\nICP: ${ctx.icp}\nProducts: ${ctx.products.join(", ")}\nCompetitors: ${ctx.competitors.join(", ")}\nLanding domain: ${ctx.url}`;

  const optimizeLine =
    input.optimize && input.previousAd
      ? `\n\nThis is an OPTIMIZED VARIATION. The previous ad scored poorly:\nHeadline: "${input.previousAd.headline}"\nBody: "${input.previousAd.body}"\nCTA: "${input.previousAd.cta}"\nWrite a materially different, sharper ad that fixes the weaknesses (specificity, context match, proof, CTA verb) and score it honestly — it should score higher, but only where genuinely better.`
      : "";

  const result = await structured(
    model,
    adSimulationSchema,
    AD_SYSTEM,
    `${contextLine}\n\nCustomer prompt typed into the AI assistant: "${input.query}"${optimizeLine}\n\n${AD_INSTRUCTIONS}`,
  );

  return result;
}

