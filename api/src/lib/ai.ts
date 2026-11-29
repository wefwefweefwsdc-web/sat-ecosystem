/**
 * Where an AI request goes, and whether it can go at all.
 *
 * Nothing in the code names the provider. The deployment does, through four variables
 * (config.ts): AI_BASE_URL and AI_API_KEY for any OpenAI-compatible chat-completions API,
 * AI_MODEL for the chat, the assistant and the study-plan generator, and AI_TAGGER_MODEL for the
 * question tagger. Switching provider or model is a change in Railway, not in this repository.
 *
 * Each caller keeps its own fetch, timeout and error text — each reproduces a different Python
 * function and its failure wording — so what lives here is only what they have in common.
 */
import { settings } from "../config";

export type AiModelSetting = "ai_model" | "ai_tagger_model";

const VARIABLE: Record<AiModelSetting, string> = {
  ai_model: "AI_MODEL",
  ai_tagger_model: "AI_TAGGER_MODEL",
};

/**
 * AI_BASE_URL is the API root (`https://…/v1`); the endpoint is under it. A trailing slash, or
 * a base that was pasted with `/chat/completions` already on the end, lands on the same URL.
 */
export function chatCompletionsUrl(): string {
  const base = settings.ai_base_url.replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

/**
 * The first variable an AI call would be missing, or null when it has a key, a URL and a model.
 * A feature that gets a name back answers its 503 without sending anything, exactly as it did
 * when the only thing that could be missing was the key.
 */
export function aiMissing(model: AiModelSetting = "ai_model"): string | null {
  if (!settings.ai_api_key) return "AI_API_KEY";
  if (!settings.ai_base_url) return "AI_BASE_URL";
  if (!settings[model]) return VARIABLE[model];
  return null;
}

export const aiReady = (model: AiModelSetting = "ai_model"): boolean => aiMissing(model) === null;
