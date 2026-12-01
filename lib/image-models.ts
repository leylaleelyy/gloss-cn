import type { ProviderConfig } from "./provider-config";

export type ImageModelOption = {
  id: string;
  label: string;
  hint: string;
  recommended?: boolean;
};

export type ImageProviderPreset = {
  id: string;
  label: string;
  baseUrl: string;
  hint: string;
  models: ImageModelOption[];
};

// OpenAI-compatible image generation APIs (/images/generations).
export const IMAGE_PROVIDERS: ImageProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    hint: "综合质量与指令理解最强，适合概念示意图与复杂结构讲解。",
    models: [
      { id: "gpt-image-1", label: "GPT Image 1（推荐）", hint: "图文理解与示意图结构最准确，支持清晰文字标注。", recommended: true },
      { id: "gpt-image-1-mini", label: "GPT Image 1 Mini", hint: "速度更快、成本更低，适合日常高频配图讲解。" },
      { id: "dall-e-3", label: "DALL·E 3", hint: "插画风格表现力强，适合场景与隐喻可视化。" },
    ],
  },
  {
    id: "siliconflow",
    label: "硅基流动 · SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    hint: "国内直连稳定，支持多种开源生图模型与中文渲染。",
    models: [
      { id: "Qwen/Qwen-Image", label: "Qwen Image（中文推荐）", hint: "中文理解与中文字体渲染出色，适合中文书籍配图讲解。", recommended: true },
      { id: "Kwai-Kolors/Kolors", label: "Kolors 可图", hint: "中文语境与艺术插画表现好，适合人文社科配图。" },
      { id: "black-forest-labs/FLUX.1-schnell", label: "FLUX.1 Schnell（快速）", hint: "生成速度极快、成本低，适合快速概念草图。" },
    ],
  },
  {
    id: "google",
    label: "Google · Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    hint: "使用 Gemini API 的 OpenAI 兼容生图端点。",
    models: [
      { id: "imagen-3.0-generate-002", label: "Imagen 3（推荐）", hint: "画面细腻、构图干净，适合百科插图与科普讲解。", recommended: true },
    ],
  },
];

export const CUSTOM_IMAGE_MODEL_HINTS: ImageModelOption[] = [
  { id: "gpt-image-1", label: "gpt-image-1", hint: "OpenAI / 中转站通用，示意图精准" },
  { id: "gpt-image-1-mini", label: "gpt-image-1-mini", hint: "轻量快速、性价比高" },
  { id: "dall-e-3", label: "dall-e-3", hint: "OpenAI 兼容网关最常见模型" },
  { id: "Qwen/Qwen-Image", label: "Qwen/Qwen-Image", hint: "硅基流动 / 通义千问中文生图" },
  { id: "black-forest-labs/FLUX.1-schnell", label: "FLUX.1-schnell", hint: "开源极速生图模型" },
  { id: "imagen-3.0-generate-002", label: "imagen-3.0-generate-002", hint: "Google Imagen 3" },
];

export function isKnownNonImageChatProvider(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "api.deepseek.com";
  } catch {
    return false;
  }
}

export function findImageModelOption(modelId: string): ImageModelOption | undefined {
  for (const p of IMAGE_PROVIDERS) {
    const hit = p.models.find((m) => m.id === modelId);
    if (hit) return hit;
  }
  return CUSTOM_IMAGE_MODEL_HINTS.find((m) => m.id === modelId);
}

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
