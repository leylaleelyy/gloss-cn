/**
 * Visual explanations for Q&A: lets the chat model call `generate_image`,
 * or drafts a visual prompt from an existing answer and paints it via the
 * configured OpenAI-compatible image provider. Server-side only.
 */

import { completeJSON, type ModelKey } from "./ai";
import { imageGenerationPayload, imageProvider } from "./image-models";
import { type DocPayload, type ThreadPayload } from "./prompts";
import { aiHeaders, getProvider } from "./provider";
import { languageInstruction } from "./response-language";

export type IllustrateMode = "auto" | "force" | "off";

export const ILLUSTRATE_TOOL = {
  type: "function",
  function: {
    name: "generate_image",
    description:
      "Generate an explanatory illustration or conceptual diagram to help the reader visually understand a mechanism, structure, process, comparison, historical scene, or abstract idea from the text. Call this when the reader asks for a picture, diagram, chart, or visual explanation, or when an illustration genuinely clarifies the explanation.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "A clear, detailed visual description in English for an image generation model: clean editorial textbook illustration or conceptual diagram on a warm off-white paper background, clear visual hierarchy, high clarity, minimal or no embedded text labels.",
        },
        caption: {
          type: "string",
          description:
            "A concise caption in the reader's response language (under 25 words) describing what the illustration shows.",
        },
      },
      required: ["prompt", "caption"],
    },
  },
} as const;

export function newImageId(): string {
  return "img_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/** Detect PNG / JPEG / WebP / GIF from the leading bytes of a base64 payload. */
export function detectImageMime(base64: string): string {
  const head = Buffer.from(base64.slice(0, 24), "base64");
  if (head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return "image/png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 12 && head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (head.length >= 4 && head.subarray(0, 4).toString("ascii") === "GIF8") return "image/gif";
  return "image/png";
}

function isSafeRemoteImageUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(url.hostname)
    );
  } catch {
    return false;
  }
}

function cleanPrompt(raw: string): string {
  const trimmed = raw.trim().slice(0, 1400);
  if (!trimmed) return "";
  return `Clean editorial educational illustration on a warm light cream paper background. ${trimmed.replace(/\.?$/, ".")} Clear visual structure, crisp lines, balanced composition, no watermark, avoid cluttered or unreadable text.`;
}

type ImageApiBody = {
  data?: { b64_json?: string; url?: string }[];
  images?: { b64_json?: string; url?: string }[];
  error?: { message?: string } | string;
  message?: string;
};

function apiError(status: number, body: ImageApiBody): string {
  const msg = typeof body.error === "string" ? body.error : body.error?.message || body.message;
  if (status === 401) return "图片生成模型鉴权失败，请检查生图 API Key。";
  if (status === 429) return "图片生成服务限流，请稍后重试。";
  return msg ? `图片生成失败（${status}）：${msg.slice(0, 220)}` : `图片生成失败（HTTP ${status}）。`;
}

export async function generateExplanationImage(req: {
  prompt: string;
  signal?: AbortSignal;
}): Promise<{ ok: true; mime: string; base64: string; model: string } | { ok: false; error: string; needImageModel?: boolean }> {
  const provider = imageProvider(await getProvider());
  if (!provider.imageModel) {
    return { ok: false, error: "请先在 AI 设置 → 高级设置中配置图片生成模型（Image model）。", needImageModel: true };
  }
  if (!provider.baseUrl) {
    return { ok: false, error: "请先配置图片生成服务地址。", needImageModel: true };
  }
  const styled = cleanPrompt(req.prompt);
  if (!styled) return { ok: false, error: "缺少用于生成图片的画面描述。" };

  const request = async (payload: Record<string, unknown>) =>
    fetch(`${provider.baseUrl}/images/generations`, {
      method: "POST",
      signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
      headers: aiHeaders(provider),
      body: JSON.stringify(payload),
    });

  let res: Response;
  try {
    const primary = imageGenerationPayload(provider.imageModel, styled);
    res = await request(primary);
    // Some OpenAI-compatible gateways reject response_format or size; retry once with minimal payload.
    if (res.status === 400 && ("response_format" in primary || "size" in primary)) {
      const firstErr = (await res.clone().text().catch(() => "")).toLowerCase();
      if (firstErr.includes("response_format") || firstErr.includes("size") || firstErr.includes("unknown parameter")) {
        res = await request({ model: provider.imageModel, prompt: styled, n: 1 });
      }
    }
  } catch (e) {
    if (req.signal?.aborted) return { ok: false, error: "已停止生成图片。" };
    return { ok: false, error: `无法连接图片生成服务：${String(e)}` };
  }

  const j = (await res.json().catch(() => ({}))) as ImageApiBody;
  if (!res.ok) return { ok: false, error: apiError(res.status, j) };

  const item = j.data?.[0] ?? j.images?.[0];
  if (item?.b64_json) {
    const base64 = item.b64_json.replace(/\s+/g, "");
    return { ok: true, mime: detectImageMime(base64), base64, model: provider.imageModel };
  }
  if (item?.url) {
    if (!isSafeRemoteImageUrl(item.url)) {
      return { ok: false, error: "图片生成服务返回了不安全的图片地址。" };
    }
    try {
      const imgRes = await fetch(item.url, {
        signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
        redirect: "follow",
      });
      if (!imgRes.ok) return { ok: false, error: `无法下载生成的图片（HTTP ${imgRes.status}）。` };
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (!buf.length || buf.length > 8_000_000) return { ok: false, error: "生成的图片体积异常。" };
      const base64 = buf.toString("base64");
      const contentType = imgRes.headers.get("content-type")?.split(";")[0]?.trim() || "";
      const mime = /^image\/(png|jpeg|webp|gif)$/.test(contentType) ? contentType : detectImageMime(base64);
      return { ok: true, mime, base64, model: provider.imageModel };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: "已停止生成图片。" };
      return { ok: false, error: `下载生成的图片失败：${String(e)}` };
    }
  }
  return { ok: false, error: "图片生成服务未返回图片数据。" };
}

/**
 * Use the chat model to design a concise visual prompt + caption from a passage and Q&A.
 * Used by /api/illustrate and as a fallback in /api/ask when force-illustrating on models without tool calling.
 */
export async function draftIllustrationPrompt(req: {
  title?: string;
  quote?: string;
  question?: string;
  answer?: string;
  context?: string;
  doc?: DocPayload;
  thread?: ThreadPayload;
  language?: unknown;
  model: ModelKey;
  apiKey?: string;
  signal?: AbortSignal;
}): Promise<{ ok: true; prompt: string; caption: string } | { ok: false; error: string }> {
  const title = req.title ?? req.doc?.title ?? "";
  const quote = req.quote ?? req.thread?.quote ?? "";
  const question = req.question ?? req.thread?.question ?? "";
  const context =
    req.context ??
    (req.doc?.paras
      ? req.doc.paras
          .slice(0, 12)
          .map((p) => `[¶${p.n}] ${p.text}`)
          .join("\n\n")
          .slice(0, 4000)
      : "");

  const pieces = [
    title ? `Title: ${title.slice(0, 300)}` : "",
    quote ? `Selected passage: "${quote.slice(0, 1500)}"` : "",
    question ? `Reader's question: ${question.slice(0, 1000)}` : "",
    req.answer ? `Explanation to illustrate:\n${req.answer.slice(0, 3000)}` : "",
    context ? `Surrounding context:\n${context.slice(0, 3000)}` : "",
  ].filter(Boolean);

  const res = await completeJSON<{ prompt?: string; caption?: string }>({
    model: req.model,
    apiKey: req.apiKey,
    maxTokens: 450,
    signal: req.signal,
    messages: [
      {
        role: "system",
        content: `You are an editorial illustrator for a reading companion app. Given a passage, question, and explanation, design ONE clear visual illustration or schematic diagram that helps the reader grasp the idea visually.
Return JSON only:
{
  "prompt": "Detailed visual description in English for an image generation model (40-100 words). Focus on concrete visual metaphors, spatial layout, objects, arrows/flow, or scene composition. Clean editorial textbook style on warm light paper. Avoid relying on long text labels inside the image.",
  "caption": "Short caption (under 25 words) explaining what the illustration shows."
}
For the caption field: ${languageInstruction(req.language)}`,
      },
      { role: "user", content: pieces.join("\n\n") || "Explain this concept visually." },
    ],
  });

  if (!res.ok) return { ok: false, error: res.error };
  const prompt = typeof res.data.prompt === "string" ? res.data.prompt.trim() : "";
  const caption = typeof res.data.caption === "string" ? res.data.caption.trim() : "";
  if (!prompt) {
    const fallback = (req.answer || quote || question || title).slice(0, 400).trim();
    if (!fallback) return { ok: false, error: "无法生成配图描述。" };
    return { ok: true, prompt: `Educational editorial diagram illustrating: ${fallback}`, caption: caption || question || "讲解配图" };
  }
  return { ok: true, prompt, caption: caption || question.slice(0, 60) || "讲解配图" };
}
