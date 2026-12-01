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

// Supported image generation providers:
// - OpenAI-compatible (/images/generations): OpenAI, SiliconFlow, custom gateways
// - Google Gemini native REST API (https://ai.google.dev/gemini-api/docs/image-generation):
//   POST /v1beta/models/{model}:generateContent (Gemini Nano Banana models)
//   POST /v1beta/models/{model}:predict (Imagen 4 models)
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
    id: "google",
    label: "Google · Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    hint: "使用 Google Gemini 官方原生生图接口（generateContent / Imagen predict），支持 Nano Banana 全系列与 Imagen 4。",
    models: [
      { id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image · Nano Banana（推荐）", hint: "稳定通用、延迟低，免费与付费档位广泛可用，适合日常问答配图。", recommended: true },
      { id: "gemini-3.1-flash-image-preview", label: "Gemini 3.1 Flash Image Preview · Nano Banana 2", hint: "新一代高性价比生图预览版，中英文文字标注与构图理解更强。" },
      { id: "gemini-3.1-flash-image", label: "Gemini 3.1 Flash Image · Nano Banana 2", hint: "Nano Banana 2 正式通道，兼顾生成速度与高分辨率细节。" },
      { id: "gemini-3-pro-image-preview", label: "Gemini 3 Pro Image Preview · Nano Banana Pro", hint: "旗舰推理生图预览版，擅长复杂原理示意图与精细排版。" },
      { id: "gemini-3-pro-image", label: "Gemini 3 Pro Image · Nano Banana Pro", hint: "旗舰高保真生图正式版，适合结构图、信息图与精准文字渲染。" },
      { id: "gemini-3.1-flash-lite-image", label: "Gemini 3.1 Flash-Lite Image", hint: "轻量极速生图模型，响应最快、成本最低。" },
      { id: "imagen-4.0-generate-001", label: "Imagen 4", hint: "Google 专用插画模型（predict 接口），画面细腻、适合科普百科配图。" },
      { id: "imagen-4.0-fast-generate-001", label: "Imagen 4 Fast", hint: "Imagen 4 快速版，适合快速生成场景插画。" },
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
];

export const CUSTOM_IMAGE_MODEL_HINTS: ImageModelOption[] = [
  { id: "gemini-2.5-flash-image", label: "gemini-2.5-flash-image", hint: "Google Nano Banana（原生 generateContent）" },
  { id: "gemini-3.1-flash-image-preview", label: "gemini-3.1-flash-image-preview", hint: "Google Nano Banana 2 预览版" },
  { id: "gemini-3-pro-image-preview", label: "gemini-3-pro-image-preview", hint: "Google Nano Banana Pro 预览版" },
  { id: "imagen-4.0-generate-001", label: "imagen-4.0-generate-001", hint: "Google Imagen 4（原生 predict）" },
  { id: "gpt-image-1", label: "gpt-image-1", hint: "OpenAI / 中转站通用，示意图精准" },
  { id: "gpt-image-1-mini", label: "gpt-image-1-mini", hint: "轻量快速、性价比高" },
  { id: "dall-e-3", label: "dall-e-3", hint: "OpenAI 兼容网关最常见模型" },
  { id: "Qwen/Qwen-Image", label: "Qwen/Qwen-Image", hint: "硅基流动 / 通义千问中文生图" },
  { id: "black-forest-labs/FLUX.1-schnell", label: "FLUX.1-schnell", hint: "开源极速生图模型" },
];

export function matchImageProviderPreset(baseUrl: string): ImageProviderPreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  if (!normalized) return undefined;
  const exact = IMAGE_PROVIDERS.find((p) => p.baseUrl === normalized);
  if (exact) return exact;
  try {
    const url = new URL(normalized);
    if (url.hostname.toLowerCase() === "generativelanguage.googleapis.com") {
      return IMAGE_PROVIDERS.find((p) => p.id === "google");
    }
  } catch {
    /* ignore invalid URL */
  }
  return undefined;
}

export function cleanGeminiModelId(model: string): string {
  return model.trim().replace(/^models\//i, "");
}

/**
 * Detect whether image generation should use Google Gemini's native REST API
 * (:generateContent or :predict) instead of OpenAI's /images/generations.
 */
export function isGeminiImageApi(baseUrl: string, model: string): boolean {
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    if (host === "generativelanguage.googleapis.com") return true;
    const path = url.pathname.replace(/\/+$/, "").toLowerCase();
    const cleanModel = cleanGeminiModelId(model);
    if ((path.endsWith("/v1beta") || path.endsWith("/v1beta/models")) && /^(gemini-|imagen-)/i.test(cleanModel)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function geminiImageMethod(model: string): "predict" | "generateContent" {
  return /^imagen-/i.test(cleanGeminiModelId(model)) ? "predict" : "generateContent";
}

export function geminiNativeBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  let path = url.pathname.replace(/\/+$/, "");
  path = path.replace(/\/openai$/i, "");
  path = path.replace(/\/models$/i, "");
  if (url.hostname.toLowerCase() === "generativelanguage.googleapis.com" && !/^\/v1(?:beta)?(?:\/|$)/i.test(path)) {
    path = `${path}/v1beta`;
  }
  return `${url.origin}${path}`.replace(/\/+$/, "");
}

export function geminiImageEndpointUrl(baseUrl: string, model: string): string {
  const cleanModel = cleanGeminiModelId(model);
  const method = geminiImageMethod(cleanModel);
  return `${geminiNativeBaseUrl(baseUrl)}/models/${encodeURIComponent(cleanModel)}:${method}`;
}

export function geminiImageHeaders(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "User-Agent": "Gloss/0.1",
    ...(apiKey ? { "x-goog-api-key": apiKey } : {}),
  };
}

export function geminiGenerateContentPayload(prompt: string, opts: { aspectRatio?: string; includeImageConfig?: boolean } = {}) {
  const includeImageConfig = opts.includeImageConfig ?? true;
  return {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      ...(includeImageConfig ? { imageConfig: { aspectRatio: opts.aspectRatio ?? "1:1" } } : {}),
    },
  };
}

export function geminiPredictPayload(prompt: string, opts: { aspectRatio?: string } = {}) {
  return {
    instances: [{ prompt }],
    parameters: {
      sampleCount: 1,
      aspectRatio: opts.aspectRatio ?? "1:1",
    },
  };
}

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
