import { streamText, Output, NoObjectGeneratedError, APICallError } from "ai";
import { z } from "zod";
import { createGeminiProvider } from "./ai-gateway.server";
import type {
  AdContext,
  AdSimulation,
  LiveProbe,
  Report,
  StageBusiness,
  StageDownstreamInput,
  StageProbe,
} from "./report-types";

// Floating alias — always the current Flash, so a retired version can't 404 us again.
const MODEL = "gemini-flash-latest";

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

/** Keep the vendor out of anything rendered in the UI. */
const scrub = (s: string) => s.replace(/gemini|google/gi, "model").replace(/\s+/g, " ");

/**
 * The AI SDK reports every upstream failure as "No output generated". Log the full
 * cause server-side and return a short tag describing it, so a failure is diagnosable
 * from the UI alone.
 */
/** RetryError hides the real failure in lastError/errors, not in the cause chain. */
function findApiError(error: unknown): APICallError | undefined {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length) {
    const e = queue.shift();
    if (!e || typeof e !== "object" || seen.has(e)) continue;
    seen.add(e);
    if (APICallError.isInstance(e)) return e;
    const wrapper = e as { cause?: unknown; lastError?: unknown; errors?: unknown };
    queue.push(wrapper.cause, wrapper.lastError);
    if (Array.isArray(wrapper.errors)) queue.push(...wrapper.errors);
  }
  return undefined;
}

function describeError(error: unknown): string {
  const api = findApiError(error);
  if (api) {
    const body = (api.responseBody ?? api.message).replace(/\s+/g, " ");
    console.error("[zeroclick] model request failed:", api.statusCode, body.slice(0, 600));
    return api.statusCode === 429
      ? "rate limited by the analysis engine, try again in a minute"
      : `upstream ${api.statusCode ?? "error"}`;
  }
  const e = error instanceof Error ? error : new Error(String(error));
  console.error("[zeroclick] stream error:", e.name, "|", e.message, "| cause:", e.cause);
  return scrub(`${e.name}: ${e.message}`).slice(0, 200);
}

/**
 * Every model call funnels through here. The free Gemini tier meters requests per
 * minute, and a full report is ~11 calls, so they need spacing as well as ordering:
 * running them one at a time still empties a 10/min quota in half a minute.
 * Tune MODEL_MIN_INTERVAL_MS to the quota of whichever key is in use — a paid key
 * can set it to 0.
 * ponytail: global queue, one call at a time — swap for a token bucket if a single
 * report at a time is too slow.
 */
const MIN_INTERVAL_MS = Number(process.env["MODEL_MIN_INTERVAL_MS"] ?? 6500);
let queue: Promise<unknown> = Promise.resolve();
let nextSlot = 0;

function serialize<T>(run: () => Promise<T>): Promise<T> {
  const spaced = async () => {
    const wait = nextSlot - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    nextSlot = Date.now() + MIN_INTERVAL_MS;
    return run();
  };
  const next = queue.then(spaced, spaced);
  queue = next.catch(() => undefined);
  return next;
}

function structured<T>(
  model: ReturnType<ReturnType<typeof createGeminiProvider>>,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
): Promise<T> {
  return serialize(() => structuredOnce(model, schema, system, prompt));
}

async function structuredOnce<T>(
  model: ReturnType<ReturnType<typeof createGeminiProvider>>,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
): Promise<T> {
  let streamError: unknown;
  const result = streamText({
    model,
    system,
    prompt,
    output: Output.object({ schema }),
    // These schemas are big; left to think freely the model can spend the whole
    // response on reasoning and return no content at all.
    providerOptions: { gemini: { reasoningEffort: "low" } },
    onError: ({ error }) => {
      streamError = error;
    },
  });
  try {
    return await result.output;
  } catch (error) {
    // A 200 that yields nothing looks identical to a transport failure from here, so
    // describe whichever it turned out to be.
    let detail: string;
    if (streamError) {
      detail = describeError(streamError);
    } else {
      const [finishReason, text, usage] = await Promise.allSettled([
        result.finishReason,
        result.text,
        result.usage,
      ]).then((s) => s.map((r) => (r.status === "fulfilled" ? r.value : r.reason)));
      const u = usage as {
        outputTokens?: number;
        outputTokenDetails?: { reasoningTokens?: number };
      };
      detail = `finish: ${String(finishReason)}, output tokens: ${u?.outputTokens ?? "?"}, reasoning tokens: ${u?.outputTokenDetails?.reasoningTokens ?? "?"}`;
      console.error(
        "[zeroclick] empty output —",
        detail,
        "text:",
        String(text).slice(0, 1000) || "(none)",
      );
    }
    if (NoObjectGeneratedError.isInstance(error)) {
      const text = error.text ?? "";
      console.error("[zeroclick] schema miss, raw text:", text.slice(0, 3000));
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const parsed = schema.safeParse(JSON.parse(match[0]));
          if (parsed.success) return parsed.data;
          console.error(
            "[zeroclick] parse issues:",
            JSON.stringify(parsed.error.issues).slice(0, 2000),
          );
        } catch (e) {
          console.error("[zeroclick] json parse failed", e);
        }
      }
    }
    throw new Error(`Analysis failed — ${detail}`);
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

function makeModel() {
  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) throw new Error("Missing GEMINI_API_KEY");
  return createGeminiProvider(apiKey, { structuredOutputs: true })(MODEL);
}

function siteContext(url: string, siteText: string) {
  return siteText
    ? `Website: ${url}\n\nExtracted website content:\n${siteText}`
    : `Website: ${url}\n\n(The page could not be fetched. Infer the business from the domain name and your knowledge, and be explicit where you are inferring.)`;
}

const probeQueriesSchema = z.object({ queries: z.array(z.string()) });

/** Stage 1 — Agents 1 + 3, plus the probe queries used for live measurement. */
export async function stageBusiness(rawUrl: string): Promise<StageBusiness> {
  const url = normalizeUrl(rawUrl);
  const siteText = await fetchSiteText(url);
  const model = makeModel();
  const context = siteContext(url, siteText);

  const a = await structured(
    model,
    businessSchema,
    BASE_SYSTEM,
    `${context}\n\nAgent 1 — Business Intelligence: extract company name, one-line tagline, industry, products, services, pricing signals, ICP, 3-4 buyer personas, value proposition, target countries, technologies detected or implied, and brand positioning.\n\nAgent 3 — Competitor Discovery: do NOT ask who the competitors are, discover 5 real named competitors that an AI assistant would actually recommend for this category. For each give the website domain, feature summary, pricing summary, an aiVisibility score 0-100 estimating how often an AI assistant names them, messaging angle and positioning.`,
  );

  const q = await structured(
    model,
    probeQueriesSchema,
    BASE_SYSTEM,
    `Company: ${a.business.companyName} — ${a.business.valueProposition}\nIndustry: ${a.business.industry}\nICP: ${a.business.icp}\n\nWrite exactly 8 buying-intent questions a real customer would type into an AI assistant in this category. They must be neutral category questions — NEVER name this company, because we will send them to a live model to measure whether it names the company unprompted. Mix problem, comparison, "best tool for X", and pricing intent.`,
  );

  return {
    url,
    siteDigest: siteText.slice(0, 2500),
    business: a.business,
    competitors: a.competitors,
    probeQueries: q.queries.slice(0, 8),
  };
}

/**
 * Stage 2 — real measurement, not model self-report. Each probe query is sent to
 * the model as a plain customer question with zero brand context; the answer is
 * then string-matched for the brand and each competitor.
 */
export async function stageProbe(input: {
  url: string;
  companyName: string;
  competitors: string[];
  queries: string[];
}): Promise<StageProbe> {
  const model = makeModel();
  const domain = new URL(input.url).hostname.replace(/^www\./, "");
  const brandTokens = [input.companyName, domain, domain.split(".")[0] ?? ""]
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 2);

  const probes = await Promise.all(
    input.queries.map(async (query): Promise<LiveProbe> => {
      let answer = "";
      try {
        answer = await serialize(async () => {
          const result = streamText({
            model,
            system:
              "You are a helpful AI assistant answering a real user's question. Recommend specific, real, named products or companies as you normally would. Keep it under 130 words.",
            prompt: query,
          });
          return await result.text;
        });
      } catch (error) {
        console.error("[zeroclick] probe failed:", query, "—", describeError(error));
        answer = "";
      }
      const lower = answer.toLowerCase();
      const mentioned = brandTokens.some((t) => lower.includes(t));
      const competitorsMentioned = input.competitors.filter((c) => lower.includes(c.toLowerCase()));
      return {
        query,
        mentioned,
        competitorsMentioned,
        answerSnippet: answer.slice(0, 320),
      };
    }),
  );

  const answered = probes.filter((p) => p.answerSnippet.length > 0);
  const measuredMentionRate =
    answered.length === 0
      ? 0
      : Math.round((answered.filter((p) => p.mentioned).length / answered.length) * 100);

  return { probes, measuredMentionRate, probeCount: answered.length };
}

function evidenceBlock(probe: StageProbe) {
  const lines = probe.probes
    .map(
      (p) =>
        `- "${p.query}" → brand ${p.mentioned ? "MENTIONED" : "NOT mentioned"}; named instead: ${
          p.competitorsMentioned.join(", ") || "other/none"
        }`,
    )
    .join("\n");
  return `MEASURED EVIDENCE from ${probe.probeCount} live AI answers (ground truth — do not contradict it). Measured mention rate: ${probe.measuredMentionRate}%.\n${lines}`;
}

/** Stage 3 — Agents 2, 4, 8. */
export async function stageConversations(input: StageDownstreamInput) {
  const model = makeModel();
  const b = await structured(
    model,
    conversationSchema,
    BASE_SYSTEM,
    `${siteContext(input.url, input.siteDigest)}\n\nCompany: ${input.companyName} — ${input.valueProposition}\nCompetitors: ${input.competitors.join(", ")}\n\n${evidenceBlock(input.probe)}\n\nAgent 2 — Conversation Intelligence: return 12 high-intent queries customers type into AI assistants. Include the measured queries above with their MEASURED outcome unchanged, then add more. For each: mentioned, rank ("not mentioned", "#1", "#3", "occasionally"), competitors named instead, and WHY. Set mentionRate to exactly ${input.probe.measuredMentionRate}.\n\nAgent 4 — Customer Intent Intelligence: 6 intent clusters with a share percentage (summing to about 100) and 3 sample questions each.\n\nAgent 8 — Customer Journey: exactly 5 stages named Awareness, Research, Compare, Evaluate, Decision. For each say where customers discover the brand, where they drop off, where competitors win, and where ChatGPT Ads should appear.`,
  );
  return { ...b, mentionRate: input.probe.measuredMentionRate };
}

/** Stage 4 — Agents 5, 6, 7, 9. */
export async function stageGrowth(input: StageDownstreamInput) {
  const model = makeModel();
  return structured(
    model,
    growthSchema,
    BASE_SYSTEM,
    `${siteContext(input.url, input.siteDigest)}\n\nCompany: ${input.companyName} — ${input.valueProposition}\nIndustry: ${input.industry}\nICP: ${input.icp}\nCompetitors: ${input.competitors.join(", ")}\n\n${evidenceBlock(input.probe)}\n\nAgent 5 — Zero Click Score: return total 0-100 plus five sub-metrics 0-100: aiVisibility, conversationCoverage, competitorShare, brandRecall, authority. aiVisibility MUST be within 10 points of the measured mention rate of ${input.probe.measuredMentionRate}. Be realistic and unflattering where deserved.\n\nAgent 6 — Opportunity Engine: 8 concrete opportunities, not reports. type is one of "Missing Comparison Page", "Missing Landing Page", "Missing FAQ", "Missing Conversation", "Missing Proof". title is the exact asset to create (e.g. "Brand vs Competitor"). impact is an INTEGER from 1 to 5 only. rationale is one sentence and should cite a measured query where relevant.\n\nAgent 7 — AI Ads Readiness: can this company advertise inside AI conversations? Give a verdict sentence, 4 reasons, and 5 Context Hints in the ChatGPT Ads playbook format — a hint describing the conversation moment ("Founders trying to raise their first round"), the audience it targets, and strength as an INTEGER from 1 to 5 only.\n\nAgent 9 — ROI: set currentMentionRate to exactly ${input.probe.measuredMentionRate}. Estimate potentialSearchesPerMonth (AI conversations in this category), potentialReach percent, estimatedTrafficPerMonth, estimatedRevenueOpportunity as a formatted currency string in the company's home currency, and an assumptions note that states the traffic and conversion assumptions used.`,
  );
}

/** Stage 5 — Agent 10. */
export async function stageAds(input: StageDownstreamInput) {
  const model = makeModel();
  const adContextLine = `Company: ${input.companyName} — ${input.valueProposition}\nIndustry: ${input.industry}\nICP: ${input.icp}\nProducts: ${input.products.join(", ")}\nCompetitors: ${input.competitors.join(", ")}\nLanding domain: ${input.url}`;
  const d = await structured(
    model,
    adsSchema,
    AD_SYSTEM,
    `${adContextLine}\n\nAgent 10 — AI Ads Simulator: produce 4 simulations for 4 DIFFERENT high-intent customer prompts across the funnel (a problem prompt, a comparison prompt, a "best tool for X" prompt, and a pricing/decision prompt).\n\n${AD_INSTRUCTIONS}`,
  );
  return d.simulations;
}

export function downstreamInput(a: StageBusiness, probe: StageProbe): StageDownstreamInput {
  return {
    url: a.url,
    siteDigest: a.siteDigest,
    companyName: a.business.companyName,
    valueProposition: a.business.valueProposition,
    industry: a.business.industry,
    icp: a.business.icp,
    products: a.business.products.slice(0, 8),
    competitors: a.competitors.map((c) => c.name),
    probe,
  };
}

export async function runAnalysis(rawUrl: string): Promise<Report> {
  const a = await stageBusiness(rawUrl);
  const probe = await stageProbe({
    url: a.url,
    companyName: a.business.companyName,
    competitors: a.competitors.map((c) => c.name),
    queries: a.probeQueries,
  });
  const input = downstreamInput(a, probe);
  const [b, c, adSimulations] = await Promise.all([
    stageConversations(input),
    stageGrowth(input),
    stageAds(input),
  ]);

  return {
    url: a.url,
    generatedAt: new Date().toISOString(),
    business: a.business,
    competitors: a.competitors,
    conversations: b.conversations,
    mentionRate: probe.measuredMentionRate,
    probes: probe.probes,
    probeCount: probe.probeCount,
    intentClusters: b.intentClusters,
    journey: b.journey,
    score: c.score,
    opportunities: c.opportunities,
    adsReadiness: c.adsReadiness,
    roi: c.roi,
    adSimulations,
  };
}

export async function simulateAd(input: {
  context: AdContext;
  query: string;
  optimize?: boolean | undefined;
  previousAd?: { headline: string; body: string; cta: string } | null | undefined;
}): Promise<AdSimulation> {
  const model = makeModel();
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
