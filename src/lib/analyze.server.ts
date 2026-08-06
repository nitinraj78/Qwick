import { streamText, Output, NoObjectGeneratedError, APICallError } from "ai";
import { z } from "zod";
import { createGeminiProvider } from "./ai-gateway.server";
import { probedQuestionsOnly } from "./report/evidence-gate";
import { scoreFromProbes } from "./report/score";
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
      headers: { "User-Agent": "Mozilla/5.0 (compatible; qwick.ai/1.0)" },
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
      // aiVisibility removed. Probes measure THIS brand's presence, not each
      // competitor's — scoring a competitor would need a separate probe set
      // per competitor, which is never run. The field existed only because the
      // schema demanded a number, so the model supplied one.
      messaging: z.string(),
      positioning: z.string(),
    }),
  ),
});

const conversationSchema = z.object({
  conversations: z.array(
    z.object({
      query: z.string(),
      mentioned: z.boolean(),
      // `rank` removed: a probe records whether the brand was named, never
      // where it placed. Every "#1" and "#3" in the old output was invented.
      competitorsMentioned: z.array(z.string()),
      why: z.string(),
    }),
  ),
  intentClusters: z.array(
    z.object({
      cluster: z.string(),
      // `share` removed: cluster share needs observed question volume, which
      // Qwick does not have. The old percentages were instructed to "sum to
      // about 100", which is a tell that they were allocated, not measured.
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

// The Zero Click Score is no longer asked of the model at all. It is computed
// from probe evidence in src/lib/report/evidence-gate.ts, from the signals
// that have a measurement behind them, and the ones that do not are shown as
// not measured rather than filled in.
const growthSchema = z.object({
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
  // The ROI engine is gone. Qwick has no measurement of category search
  // volume, click-through rate, conversion rate or average order value, so
  // every number it produced was invented — and on the live Dermasuri report
  // its own stated $60 average order value contradicted the $11.99–$29.99
  // catalogue the same report had just extracted. It is now rendered as a
  // blocked panel naming the inputs that would unlock it.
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
  // `scores` removed: an ad that has never run has no delivery, impression or
  // click data. Six 0-100 numbers were a prediction of auction outcome, which
  // Qwick must not make.
  //
  // `competitorAds` removed: Qwick has never observed a competitor's actual
  // ad. Writing headlines and CTAs and attributing them to named real
  // companies is fabrication about a third party.
  verdict: z.string(),
  missedOpportunities: z.array(z.string()),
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
  "You are qwick.ai, a customer-intelligence engine that measures how a business performs inside AI assistant conversations (ChatGPT, Gemini, Perplexity) rather than Google search. You reason like an analyst: concrete, specific, no filler, no marketing fluff. Every field must be grounded in the supplied website content or in measured evidence provided to you. " +
  // The previous version of this line ended with "Never leave arrays empty",
  // which left the model no legal way to say "I don't know" — so it answered
  // with invented precision instead. Absence is now an allowed answer.
  "If the supplied evidence does not support a claim, return fewer items or omit the field. An empty array is a correct answer when there is nothing evidenced to put in it. Never invent a statistic, a volume, a rate, a price, a review count, an award, or a competitor's behaviour. Estimating is inventing.";

const AD_SYSTEM =
  "You are qwick.ai's AI-Ads Simulator. You write and grade sponsored placements that appear INSIDE AI assistant answers (ChatGPT Ads format): short, contextual, useful, never shouty. The question is the targeting signal — an ad only works if it is the natural next step of that exact conversation moment. You grade honestly and are willing to give low scores.";

const AD_INSTRUCTIONS = `For each simulation return:
- query: the exact customer prompt.
- intent: the buying intent behind it in 4-8 words.
- aiAnswer: how ChatGPT would realistically answer that prompt in 2-3 sentences, naming real competitors where it would.
- ad: the sponsored placement for THIS brand — title (3-50 chars, specific, no exclamation marks), body (max 100 chars), cta (2-4 words, verb first), landingPage (the exact URL path on the brand's domain this should point to, e.g. https://domain.com/comparison), offer (the concrete hook). Only state an offer, a price or a proof point that appears in the supplied website content. If the site does not evidence a discount, do not invent one.
- verdict: one honest sentence on whether this ad is the natural next step of that exact conversation. Do NOT predict clicks, delivery, ranking or approval.
- missedOpportunities: up to 3 specific things this ad or the landing page fails to do for this prompt. Return fewer, or none, if there is nothing substantive to say.`;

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
    `${context}\n\nAgent 1 — Business Intelligence: extract company name, one-line tagline, industry, products, services, pricing signals, ICP, 3-4 buyer personas, value proposition, target countries, technologies detected or implied, and brand positioning.\n\nAgent 3 — Competitor Discovery: do NOT ask who the competitors are, discover 5 real named competitors that an AI assistant would actually recommend for this category. For each give the website domain, feature summary, pricing summary, messaging angle and positioning. Do NOT score how visible each competitor is — that is not measured, and a number here would be invented.`,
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
    `${siteContext(input.url, input.siteDigest)}\n\nCompany: ${input.companyName} — ${input.valueProposition}\nCompetitors: ${input.competitors.join(", ")}\n\n${evidenceBlock(input.probe)}\n\nAgent 2 — Conversation Intelligence: return ONLY the measured queries listed above, with their MEASURED outcome unchanged. Do not add queries that were not probed — an unprobed query has no measurement behind it and must not appear beside one that does. For each: mentioned (exactly as measured), the competitors named instead (exactly as measured), and WHY you believe that outcome occurred, clearly phrased as your interpretation.\n\nAgent 4 — Customer Intent Intelligence: up to 6 intent clusters, each with 3 sample questions. Do NOT assign a share percentage — question volume is not observed, so a share would be allocated rather than measured.\n\nAgent 8 — Customer Journey: exactly 5 stages named Awareness, Research, Compare, Evaluate, Decision. For each say where customers discover the brand, where they drop off, where competitors win, and where ChatGPT Ads should appear.`,
  );
  // Keep only rows that were actually probed. The model is instructed not to
  // add unprobed queries, but an instruction is not an enforcement.
  const { kept, droppedCount } = probedQuestionsOnly(b.conversations, input.probe.probes);
  if (droppedCount > 0) {
    console.warn(`[qwick] dropped ${droppedCount} unprobed conversation rows`);
  }
  return { ...b, conversations: kept, mentionRate: input.probe.measuredMentionRate };
}

/** Stage 4 — Agents 5, 6, 7, 9. */
export async function stageGrowth(input: StageDownstreamInput) {
  const model = makeModel();
  return structured(
    model,
    growthSchema,
    BASE_SYSTEM,
    `${siteContext(input.url, input.siteDigest)}\n\nCompany: ${input.companyName} — ${input.valueProposition}\nIndustry: ${input.industry}\nICP: ${input.icp}\nCompetitors: ${input.competitors.join(", ")}\n\n${evidenceBlock(input.probe)}\n\nAgent 6 — Opportunity Engine: up to 8 concrete opportunities, not reports. type is one of "Missing Comparison Page", "Missing Landing Page", "Missing FAQ", "Missing Conversation", "Missing Proof". title is the exact asset to create (e.g. "Brand vs Competitor"). impact is an INTEGER from 1 to 5 expressing YOUR RECOMMENDED PRIORITY — it is not a measurement and must not be described as one. rationale is one sentence and must cite one of the measured queries above; if no measured query supports an opportunity, leave it out.\n\nAgent 7 — AI Ads Readiness: can this company advertise inside AI conversations? Give a verdict sentence, up to 4 reasons drawn only from the measured evidence above or the website content, and up to 5 Context Hints. A hint describes a conversation moment ("Founders trying to raise their first round") plus the audience it targets; strength is an INTEGER 1-5 expressing YOUR RECOMMENDED PRIORITY, not a measurement.\n\nDo NOT return a Zero Click Score and do NOT return any ROI, traffic, search-volume or revenue estimate. Those are computed from measured evidence elsewhere, or shown as not measured. Any number you invent here will be discarded.`,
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
    score: scoreFromProbes(probe.probes),
    opportunities: c.opportunities,
    adsReadiness: c.adsReadiness,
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
