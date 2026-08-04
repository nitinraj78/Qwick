import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type {
  AdSimulation,
  Report,
  StageBusiness,
  StageDownstreamInput,
  StageProbe,
} from "./report-types";

const urlInput = z.object({ url: z.string().trim().min(3).max(300) });

export type SavedReport = { slug: string; report: Report; createdAt: string };

/** Cache lookup — returns a stored report for this URL if one was generated recently. */
export const getCachedReport = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => urlInput.parse(input))
  .handler(async ({ data }): Promise<SavedReport | null> => {
    const { findFreshReport } = await import("./report-store.server");
    return findFreshReport(data.url);
  });

const slugInput = z.object({ slug: z.string().trim().min(3).max(120) });

export const getSharedReport = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => slugInput.parse(input))
  .handler(async ({ data }): Promise<SavedReport | null> => {
    const { getReportBySlug } = await import("./report-store.server");
    return getReportBySlug(data.slug);
  });

export const persistReport = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ report: z.any() }).parse(input))
  .handler(async ({ data }): Promise<{ slug: string }> => {
    const { saveReport } = await import("./report-store.server");
    return saveReport(data.report as Report);
  });

/* ---------------- staged pipeline (streams into the UI stage by stage) --------------- */

export const runStageBusiness = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => urlInput.parse(input))
  .handler(async ({ data }): Promise<StageBusiness> => {
    const { stageBusiness } = await import("./analyze.server");
    return stageBusiness(data.url);
  });

const probeInput = z.object({
  url: z.string().max(300),
  companyName: z.string().max(200),
  competitors: z.array(z.string().max(200)).max(10),
  queries: z.array(z.string().max(300)).max(10),
});

export const runStageProbe = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => probeInput.parse(input))
  .handler(async ({ data }): Promise<StageProbe> => {
    const { stageProbe } = await import("./analyze.server");
    return stageProbe(data);
  });

const downstreamInputSchema = z.object({
  url: z.string().max(300),
  siteDigest: z.string().max(4000),
  companyName: z.string().max(200),
  valueProposition: z.string().max(1000),
  industry: z.string().max(200),
  icp: z.string().max(1000),
  products: z.array(z.string().max(200)).max(10),
  competitors: z.array(z.string().max(200)).max(10),
  probe: z.object({
    probes: z
      .array(
        z.object({
          query: z.string().max(300),
          mentioned: z.boolean(),
          competitorsMentioned: z.array(z.string().max(200)),
          answerSnippet: z.string().max(1000),
        }),
      )
      .max(12),
    measuredMentionRate: z.number(),
    probeCount: z.number(),
  }),
});

export const runStageConversations = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => downstreamInputSchema.parse(input))
  .handler(async ({ data }) => {
    const { stageConversations } = await import("./analyze.server");
    return stageConversations(data as StageDownstreamInput);
  });

export const runStageGrowth = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => downstreamInputSchema.parse(input))
  .handler(async ({ data }) => {
    const { stageGrowth } = await import("./analyze.server");
    return stageGrowth(data as StageDownstreamInput);
  });

export const runStageAds = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => downstreamInputSchema.parse(input))
  .handler(async ({ data }): Promise<AdSimulation[]> => {
    const { stageAds } = await import("./analyze.server");
    return stageAds(data as StageDownstreamInput);
  });

/* ---------------- ad simulator ---------------- */

const simulateSchema = z.object({
  context: z.object({
    url: z.string().max(300),
    companyName: z.string().max(200),
    valueProposition: z.string().max(1000),
    industry: z.string().max(200),
    icp: z.string().max(1000),
    products: z.array(z.string().max(200)).max(10),
    competitors: z.array(z.string().max(200)).max(10),
  }),
  query: z.string().trim().min(3).max(300),
  optimize: z.boolean().optional(),
  previousAd: z
    .object({ headline: z.string().max(300), body: z.string().max(600), cta: z.string().max(120) })
    .nullable()
    .optional(),
});

export const simulateAdPlacement = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => simulateSchema.parse(input))
  .handler(async ({ data }): Promise<AdSimulation> => {
    const { simulateAd } = await import("./analyze.server");
    return simulateAd(data);
  });
