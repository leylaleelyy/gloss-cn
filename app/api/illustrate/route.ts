import { DEFAULT_MODEL, isModelKey } from "@/lib/ai";
import { draftIllustrationPrompt, generateExplanationImage, newImageId } from "@/lib/illustrate";
import { getProvider, providerConfigured } from "@/lib/provider";
import { needKey } from "@/lib/quota";
import { allow, clientId } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 120;

type Body = {
  apiKey?: string;
  model?: string;
  title?: unknown;
  quote?: unknown;
  question?: unknown;
  answer?: unknown;
  context?: unknown;
  prompt?: unknown;
  caption?: unknown;
  responseLanguage?: unknown;
};

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Generate an explanatory illustration for an existing Q&A turn. */
export async function POST(req: Request) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const title = text(body.title, 300);
  const quote = text(body.quote, 2000);
  const question = text(body.question, 1000);
  const answer = text(body.answer, 6000);
  const context = text(body.context, 4000);
  const explicitPrompt = text(body.prompt, 1400);
  const explicitCaption = text(body.caption, 200);

  if (!explicitPrompt && !answer && !quote && !question) {
    return Response.json({ error: "Provide an answer, quote, question, or prompt to illustrate." }, { status: 400 });
  }

  const headerKey = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  const apiKey = body.apiKey?.trim() || headerKey || undefined;
  if (!(await providerConfigured())) return needKey(null);
  const provider = await getProvider();
  if (!provider.imageModel) {
    return Response.json(
      { error: "请先在 AI 设置 → 高级设置中配置图片生成模型（Image model）。", code: "need_image_model" },
      { status: 400 }
    );
  }
  if (!allow(`image:${clientId(req)}`, 60, 86_400_000)) {
    return Response.json({ error: "图片生成过于频繁，请稍后再试。" }, { status: 429 });
  }

  let prompt = explicitPrompt;
  let caption = explicitCaption;
  if (!prompt) {
    const model = isModelKey(body.model) ? body.model : DEFAULT_MODEL;
    const drafted = await draftIllustrationPrompt({
      title,
      quote,
      question,
      answer,
      context,
      language: body.responseLanguage,
      model,
      apiKey,
      signal: req.signal,
    });
    if (!drafted.ok) {
      return Response.json({ error: drafted.error }, { status: 502 });
    }
    prompt = drafted.prompt;
    caption = caption || drafted.caption;
  }

  const img = await generateExplanationImage({ prompt, signal: req.signal });
  if (!img.ok) {
    return Response.json(
      { error: img.error, ...(img.needImageModel ? { code: "need_image_model" } : {}) },
      { status: img.needImageModel ? 400 : 502 }
    );
  }

  return Response.json({
    id: newImageId(),
    mime: img.mime,
    data: img.base64,
    caption: caption || undefined,
    prompt,
    model: img.model,
  });
}
