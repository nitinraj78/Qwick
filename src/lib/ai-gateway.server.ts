import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

/** Gemini via its OpenAI-compatible endpoint — same provider package, no new dependency. */
export function createGeminiProvider(
  apiKey: string,
  options?: { structuredOutputs?: boolean },
) {
  return createOpenAICompatible({
    name: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey,
    supportsStructuredOutputs: options?.structuredOutputs ?? false,
  });
}
