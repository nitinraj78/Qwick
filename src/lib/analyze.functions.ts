import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AdSimulation, Report } from "./report-types";

const inputSchema = z.object({ url: z.string().trim().min(3).max(300) });

export const analyzeWebsite = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => inputSchema.parse(input))
  .handler(async ({ data }): Promise<Report> => {
    const { runAnalysis } = await import("./analyze.server");
    return runAnalysis(data.url);
  });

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
