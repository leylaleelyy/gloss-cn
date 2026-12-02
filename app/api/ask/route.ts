import { getProvider, providerConfigured } from "@/lib/provider";
import { buildMessages, isLengthKey, webBlock, type DocPayload, type ThreadPayload } from "@/lib/prompts";
import { DEFAULT_MODEL, isModelKey, streamChat, type ChatMessage, type StreamEvent } from "@/lib/ai";
import { ACTIONS } from "@/lib/actions";
import { draftIllustrationPrompt, generateExplanationImage, ILLUSTRATE_TOOL, newImageId, type IllustrateMode } from "@/lib/illustrate";
import { needKey } from "@/lib/quota";
import { type Usage } from "@/lib/models";
import { allow, clientId } from "@/lib/ratelimit";
import { searchEnabled, searchQuery, WEB_TOOL, webSearch } from "@/lib/search";
import { estimateTokens } from "@/lib/tokens";

export const runtime = "nodejs";
export const maxDuration = 300;

/** About 150k tokens of text. Larger documents are windowed by the client. */
const MAX_DOC_TOKENS = 150_000;

type Body = {
  apiKey?: string;
  model?: string;
  length?: string;
  responseLanguage?: unknown;
  doc?: DocPayload;
  thread?: ThreadPayload;
  history?: { role: "user" | "assistant"; content: string }[];
  /** Let the model search the web (on unless the reader turned it off). Fact-check always searches. */
  search?: boolean;
  /** Visual illustration mode: "auto" (model decides), "force" (always illustrate), or "off". */
  illustrate?: IllustrateMode;
};

export async function POST(req: Request) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const { doc, thread } = body;
  if (!doc?.title || !Array.isArray(doc.paras) || !thread || !(thread.action in ACTIONS)) {
    return Response.json({ error: "doc and thread are required." }, { status: 400 });
  }
  const docChars = doc.paras.reduce((a, p) => a + estimateTokens(p.text ?? ""), 0);
  if (docChars > MAX_DOC_TOKENS) return Response.json({ error: "This text is too long to send in one piece." }, { status: 413 });
  if ((thread.quote?.length ?? 0) > 12_000 || (thread.question?.length ?? 0) > 4_000) {
    return Response.json({ error: "That selection or question is too long." }, { status: 413 });
  }
  const history = (body.history ?? [])
    .slice(-12)
    .filter((m) => m && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ ...m, content: m.content.slice(-16_000) }));

  const model = isModelKey(body.model) ? body.model : DEFAULT_MODEL;
  const headerKey = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  const apiKey = body.apiKey?.trim() || headerKey || undefined;
  if (!(await providerConfigured())) return needKey(null);
  const provider = await getProvider();

  // Fact-check looks things up first, always. Any other question offers the model a web_search tool,
  // unless the reader turned search off. Search retains its own request-rate guard.
  const canSearch = () => searchEnabled() && allow(`search:${clientId(req)}`, 150, 86_400_000);
  const forced = thread.action === "check" && canSearch();
  const offerWebTool = !forced && body.search !== false && canSearch();

  const latest = [...history].reverse().find((m) => m.role === "user")?.content;
  const activeQuestion = latest ?? thread.question ?? "";
  const explicitlyWantsImage =
    /画.{0,6}图|配.{0,3}图|图解|示意图|流程图|架构图|结构图|思维导图|关系图|插图|可视化|generate.{0,12}(image|diagram|picture|illustration)|draw.{0,12}(diagram|picture|image|chart)|illustrate|visuali[sz]e/i.test(
      activeQuestion
    );
  const illustrateMode: IllustrateMode =
    body.illustrate === "force" || body.illustrate === "off" || body.illustrate === "auto"
      ? body.illustrate
      : thread.action === "illustrate" && history.length === 0
        ? "force"
        : explicitlyWantsImage
          ? "force"
          : "auto";
  const hasImageModel = Boolean(provider.imageModel);
  const canIllustrate = () => hasImageModel && allow(`image:${clientId(req)}`, 60, 86_400_000);
  const offerImageTool = illustrateMode !== "off" && hasImageModel;

  const offeredTools: unknown[] = [];
  if (offerWebTool) offeredTools.push(WEB_TOOL);
  if (offerImageTool) offeredTools.push(ILLUSTRATE_TOOL);

  const length = isLengthKey(body.length) ? body.length : "normal";
  const maxTokens = body.length === "long" ? 1400 : 900;

  const encoder = new TextEncoder();
  const send = (e: StreamEvent) => encoder.encode(`data: ${JSON.stringify(e)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      let web: string | undefined;
      // Multiple model calls can make one answer, so their usage is added up into one receipt.
      let usage: Usage | null = null;
      let streamedText = "";
      let generatedImage = false;

      const add = (u: Usage) =>
        (usage = usage
          ? { promptTokens: usage.promptTokens + u.promptTokens, cachedTokens: usage.cachedTokens + u.cachedTokens, completionTokens: usage.completionTokens + u.completionTokens, costUsd: usage.costUsd === null || u.costUsd === null ? null : usage.costUsd + u.costUsd }
          : u);
      const search = async (query: string) => {
        controller.enqueue(send({ type: "searching" }));
        const found = await webSearch(query, req.signal);
        if (found) {
          controller.enqueue(send({ type: "sources", sources: found.sources }));
        }
        return found;
      };
      /** Streams one model call to the browser, keeping usage and done for the end; returns a tool call if it made one. */
      const relay = async (messages: ChatMessage[], toolChoice: "auto" | "none") => {
        let call: Extract<StreamEvent, { type: "tool" }> | null = null;
        for await (const ev of streamChat({
          messages,
          model,
          apiKey,
          maxTokens,
          signal: req.signal,
          ...(offeredTools.length ? { tools: offeredTools, toolChoice } : {}),
        })) {
          if (ev.type === "tool") call = ev;
          else if (ev.type === "usage") add(ev.usage);
          else if (ev.type === "content") {
            streamedText += ev.text;
            controller.enqueue(send(ev));
          } else if (ev.type !== "done") {
            controller.enqueue(send(ev));
          }
        }
        return call;
      };

      try {
        if (forced) {
          const found = await search(searchQuery(thread, latest));
          if (found) web = webBlock(found.sources, found.excerpts);
        }
        const messages = buildMessages(
          doc,
          thread,
          history,
          length,
          web,
          offerWebTool,
          body.responseLanguage,
          offerImageTool ? illustrateMode : "off"
        );

        let conv: ChatMessage[] = messages;
        const usedTools = new Set<string>();
        let needsFinalAnswer = false;

        for (let round = 0; round < 2; round++) {
          const allowMoreTools = offeredTools.length > 0 && usedTools.size < offeredTools.length;
          const call = await relay(conv, allowMoreTools ? "auto" : "none");
          if (!call) {
            needsFinalAnswer = false;
            break;
          }
          // Anything written before the call ("Let me look that up" / "Let me draw that") gives way to the real answer.
          controller.enqueue(send({ type: "reset" }));
          streamedText = "";
          conv = [
            ...conv,
            { role: "assistant", content: null, tool_calls: [{ id: call.id, type: "function", function: { name: call.name, arguments: call.args } }] },
          ];

          if (call.name === "web_search" && !usedTools.has("web_search")) {
            usedTools.add("web_search");
            let query = "";
            try {
              query = String((JSON.parse(call.args) as { query?: string }).query ?? "");
            } catch {}
            const found = query && canSearch() ? await search(query) : null;
            conv = [
              ...conv,
              {
                role: "tool",
                tool_call_id: call.id,
                content: found ? webBlock(found.sources, found.excerpts) : "The search found nothing useful. Answer from the text and what you know, and say what you could not check.",
              },
            ];
            needsFinalAnswer = true;
          } else if (call.name === "generate_image" && !usedTools.has("generate_image")) {
            usedTools.add("generate_image");
            let prompt = "";
            let caption = "";
            try {
              const parsed = JSON.parse(call.args) as { prompt?: string; caption?: string };
              prompt = String(parsed.prompt ?? "").trim();
              caption = String(parsed.caption ?? "").trim();
            } catch {}
            controller.enqueue(send({ type: "generating_image", caption: caption || undefined }));
            if (!prompt) {
              const drafted = await draftIllustrationPrompt({
                doc,
                thread,
                question: latest ?? thread.question,
                language: body.responseLanguage,
                model,
                apiKey,
                signal: req.signal,
              });
              if (drafted.ok) {
                prompt = drafted.prompt;
                caption = caption || drafted.caption;
              }
            }
            if (!prompt) {
              controller.enqueue(send({ type: "image_error", text: "未能生成有效的配图描述。" }));
              conv = [...conv, { role: "tool", tool_call_id: call.id, content: "Image prompt was empty. Explain clearly in text instead." }];
            } else if (!canIllustrate()) {
              const err = hasImageModel ? "图片生成过于频繁，请稍后再试。" : "请先在 AI 设置 → 高级设置中配置图片生成模型（Image model）。";
              controller.enqueue(send({ type: "image_error", text: err, needImageModel: !hasImageModel }));
              conv = [...conv, { role: "tool", tool_call_id: call.id, content: `Could not generate image (${err}). Explain clearly in text instead.` }];
            } else {
              const img = await generateExplanationImage({ prompt, signal: req.signal });
              if (img.ok) {
                generatedImage = true;
                controller.enqueue(send({ type: "image", id: newImageId(), mime: img.mime, data: img.base64, caption: caption || undefined, prompt, model: img.model }));
                conv = [
                  ...conv,
                  {
                    role: "tool",
                    tool_call_id: call.id,
                    content: `Illustration generated and displayed to the reader${caption ? ` with caption "${caption}"` : ""}. Now write your concise explanation referencing what the illustration shows.`,
                  },
                ];
              } else {
                controller.enqueue(send({ type: "image_error", text: img.error, needImageModel: img.needImageModel }));
                conv = [...conv, { role: "tool", tool_call_id: call.id, content: `Image generation failed (${img.error}). Explain clearly in text instead.` }];
              }
            }
            needsFinalAnswer = true;
          } else {
            conv = [...conv, { role: "tool", tool_call_id: call.id, content: "That tool is not available again. Write your final answer now." }];
            needsFinalAnswer = true;
          }
        }

        if (needsFinalAnswer) {
          await relay(conv, "none");
        }

        // If the reader explicitly requested an illustration and the chat model answered without calling generate_image
        // (for instance, a provider/model that does not support function calling), draft and paint the illustration now.
        if (illustrateMode === "force" && !generatedImage && !req.signal.aborted) {
          if (!hasImageModel) {
            controller.enqueue(send({ type: "image_error", text: "请先在 AI 设置 → 高级设置中配置图片生成模型（Image model）。", needImageModel: true }));
          } else if (!canIllustrate()) {
            controller.enqueue(send({ type: "image_error", text: "图片生成过于频繁，请稍后再试。" }));
          } else if (streamedText.trim() || thread.quote || latest || thread.question) {
            controller.enqueue(send({ type: "generating_image" }));
            const drafted = await draftIllustrationPrompt({
              doc,
              thread,
              question: latest ?? thread.question,
              answer: streamedText,
              language: body.responseLanguage,
              model,
              apiKey,
              signal: req.signal,
            });
            if (drafted.ok) {
              const img = await generateExplanationImage({ prompt: drafted.prompt, signal: req.signal });
              if (img.ok) {
                generatedImage = true;
                controller.enqueue(
                  send({
                    type: "image",
                    id: newImageId(),
                    mime: img.mime,
                    data: img.base64,
                    caption: drafted.caption,
                    prompt: drafted.prompt,
                    model: img.model,
                  })
                );
              } else {
                controller.enqueue(send({ type: "image_error", text: img.error, needImageModel: img.needImageModel }));
              }
            } else {
              controller.enqueue(send({ type: "image_error", text: drafted.error }));
            }
          }
        }

        if (usage) controller.enqueue(send({ type: "usage", usage }));
        controller.enqueue(send({ type: "done" }));
      } catch (e) {
        if (!req.signal.aborted) controller.enqueue(send({ type: "error", text: `Stream failed: ${String(e)}` }));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
