import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Report } from "./report-types";

const inputSchema = z.object({ url: z.string().trim().min(3).max(300) });

export const analyzeWebsite = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => inputSchema.parse(input))
  .handler(async ({ data }): Promise<Report> => {
    const { runAnalysis } = await import("./analyze.server");
    return runAnalysis(data.url);
  });
