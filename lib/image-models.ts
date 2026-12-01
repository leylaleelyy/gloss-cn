import type { ProviderConfig } from "./provider-config";

// OpenAI-compatible image generation APIs (/images/generations).
export const IMAGE_PROVIDERS = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: [
      { id: "gpt-image-1", label: "GPT Image 1" },
      { id: "gpt-image-1-mini", label: "GPT Image 1 Mini" },
      { id: "dall-e-3", label: "DALL·E 3" },
    ],
  },
  {
    id: "siliconflow",
    label: "硅基流动 · SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: [
      { id: "Qwen/Qwen-Image", label: "Qwen Image" },
      { id: "Kwai-Kolors/Kolors", label: "Kolors" },
      { id: "black-forest-labs/FLUX.1-schnell", label: "FLUX.1 Schnell" },
    ],
  },
  {
    id: "google",
    label: "Google · Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: [
      { id: "imagen-3.0-generate-002", label: "Imagen 3" },
    ],
  },
];

export function imageProvider(config: ProviderConfig): ProviderConfig {
  return {
    ...config,
    model: config.imageModel,
    baseUrl: config.imageBaseUrl || config.baseUrl,
    // An independent endpoint must never inherit the chat provider's key.
    apiKey: config.imageBaseUrl ? config.imageApiKey : config.apiKey,
  };
}

/** OpenAI gpt-image-* models return base64 by default and reject response_format. */
export function imageGenerationPayload(model: string, prompt: string, opts: { size?: string; includeFormat?: boolean } = {}) {
  const isGptImage = /^gpt-image-/i.test(model);
  const size = opts.size ?? "1024x1024";
  const includeFormat = opts.includeFormat ?? !isGptImage;
  return {
    model,
    prompt,
    size,
    n: 1,
    ...(includeFormat ? { response_format: "b64_json" } : {}),
  };
}
