import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { normalizeProvider } from "../lib/provider-config.ts";
import {
  IMAGE_PROVIDERS,
  geminiGenerateContentPayload,
  geminiImageEndpointUrl,
  geminiPredictPayload,
  imageGenerationPayload,
  imageProvider,
  isGeminiImageApi,
  matchImageProviderPreset,
} from "../lib/image-models.ts";

// 1. Unit tests for image provider config & key isolation.
const chat = normalizeProvider({ baseUrl: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "chat-secret" });
assert.equal(imageProvider(chat).baseUrl, "https://api.deepseek.com");
assert.equal(imageProvider(chat).apiKey, "chat-secret");
assert.equal(imageProvider(chat).imageModel, "");

for (const preset of IMAGE_PROVIDERS) {
  const cfg = normalizeProvider({
    ...chat,
    imageBaseUrl: preset.baseUrl,
    imageApiKey: "img-secret",
    imageModel: preset.models[0].id,
  });
  const resolved = imageProvider(cfg);
  assert.equal(resolved.baseUrl, preset.baseUrl);
  assert.equal(resolved.imageModel, preset.models[0].id);
  assert.equal(resolved.apiKey, "img-secret");
  assert.equal(imageProvider({ ...cfg, imageApiKey: "" }).apiKey, "", "Independent image provider must never inherit chat key");
}
assert.throws(() => normalizeProvider({ ...chat, imageBaseUrl: "file:///etc", imageModel: "x" }));
assert.throws(() => normalizeProvider({ ...chat, imageBaseUrl: "https://user:pass@example.com/v1", imageModel: "x" }));
assert.throws(() => normalizeProvider({ ...chat, imageBaseUrl: "https://example.com/v1" }));

assert.equal("response_format" in imageGenerationPayload("gpt-image-1", "test"), false);
assert.equal(imageGenerationPayload("dall-e-3", "test").response_format, "b64_json");

// Gemini native API detection, endpoint normalization, and payload helpers.
assert.equal(isGeminiImageApi("https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash-image"), true);
assert.equal(isGeminiImageApi("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.1-flash-image-preview"), true);
assert.equal(isGeminiImageApi("https://proxy.example/v1beta", "gemini-3-pro-image"), true);
assert.equal(isGeminiImageApi("https://proxy.example/v1beta", "imagen-4.0-generate-001"), true);
assert.equal(isGeminiImageApi("https://api.openai.com/v1", "gpt-image-1"), false);
assert.equal(isGeminiImageApi("https://openrouter.ai/api/v1", "gemini-2.5-flash-image"), false);

assert.equal(
  geminiImageEndpointUrl("https://generativelanguage.googleapis.com/v1beta/openai", "models/gemini-2.5-flash-image"),
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent"
);
assert.equal(
  geminiImageEndpointUrl("https://generativelanguage.googleapis.com", "gemini-3.1-flash-image-preview"),
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent"
);
assert.equal(
  geminiImageEndpointUrl("https://generativelanguage.googleapis.com/v1beta", "imagen-4.0-generate-001"),
  "https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict"
);
assert.equal(matchImageProviderPreset("https://generativelanguage.googleapis.com/v1beta")?.id, "google");
assert.equal(matchImageProviderPreset("https://generativelanguage.googleapis.com/v1beta/openai")?.id, "google");
assert.deepEqual(geminiGenerateContentPayload("test").generationConfig.responseModalities, ["TEXT", "IMAGE"]);
assert.equal(geminiGenerateContentPayload("test", { includeImageConfig: false }).generationConfig.imageConfig, undefined);
assert.equal(geminiPredictPayload("test").instances[0].prompt, "test");
assert.ok(IMAGE_PROVIDERS.find((p) => p.id === "google").models.length >= 6, "Google Gemini offers multiple active image models");

// 2. End-to-end integration tests for /api/ask (tool call + force fallback + missing model) and /api/illustrate.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
const PNG_B64 = PNG_BYTES.toString("base64");
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const JPEG_B64 = JPEG_BYTES.toString("base64");

const chatRequests = [];
const imageRequests = [];
const geminiRequests = [];
let rejectFormatOnce = false;
let rejectGeminiImageConfigOnce = false;
let geminiUseSnakeCase = false;
let rejectToolsOnce = false;
let failJsonDraftOnce = false;

const chatMock = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  chatRequests.push({ path: req.url, auth: req.headers.authorization, body });

  if (req.url.endsWith("/images/generations")) {
    return res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
  }

  // Draft illustration prompt JSON completion.
  if (!body.stream && body.response_format?.type === "json_object") {
    if (failJsonDraftOnce) {
      failJsonDraftOnce = false;
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: "response_format json_object unsupported" } }));
    }
    return res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                prompt: "A clean schematic showing chalk layers formed from ancient marine shells.",
                caption: "白垩层由远古海洋生物外壳沉积形成的示意图",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 20 },
      })
    );
  }
  if (!body.stream) {
    // Retry without response_format returns non-JSON text to test fallbackDraft resilience.
    return res.end(JSON.stringify({ choices: [{ message: { content: "Not valid JSON at all" } }] }));
  }

  // Streaming /chat/completions.
  if (rejectToolsOnce && body.tools?.length) {
    rejectToolsOnce = false;
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: { message: "tools is not supported by this model" } }));
  }
  res.setHeader("Content-Type", "text/event-stream");
  const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
  const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");

  // Case A: Chat model decides to call generate_image tool.
  if (!hasToolResult && typeof lastUser === "string" && lastUser.includes("画一张图") && body.tools?.some((t) => t.function?.name === "generate_image")) {
    const args = JSON.stringify({
      prompt: "Editorial diagram showing sedimentation of globigerina ooze into chalk cliffs.",
      caption: "海底软泥沉积形成白垩岩的过程",
    });
    const frames = [
      { choices: [{ delta: { content: "好的，我先画一张图。" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_img_1", function: { name: "generate_image", arguments: args.slice(0, 30) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(30) } }] } }] },
      { choices: [], usage: { prompt_tokens: 30, completion_tokens: 15 } },
    ];
    return res.end(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n");
  }

  // Case B: Answer after tool result or direct text answer (no tool call).
  const answerText = hasToolResult
    ? "==如图所示，白垩是由远古微小海洋生物的钙质外壳沉积而成。=="
    : "==白垩记录了海底长期沉积的历史。== 这段文字用粉笔引出地质演化。";
  return res.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: answerText } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 18 } })}\n\n` +
      `data: [DONE]\n\n`
  );
});

const imageMock = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  imageRequests.push({ path: req.url, auth: req.headers.authorization, body });

  if (rejectFormatOnce && "response_format" in body) {
    rejectFormatOnce = false;
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: { message: "Unknown parameter: response_format" } }));
  }

  return res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
});

const geminiMock = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  geminiRequests.push({
    path: req.url,
    googKey: req.headers["x-goog-api-key"],
    auth: req.headers.authorization,
    body,
  });

  if (req.url.endsWith(":predict")) {
    return res.end(JSON.stringify({ predictions: [{ bytesBase64Encoded: JPEG_B64, mimeType: "image/jpeg" }] }));
  }
  if (req.url.endsWith(":generateContent")) {
    if (rejectGeminiImageConfigOnce && body.generationConfig?.imageConfig) {
      rejectGeminiImageConfigOnce = false;
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload: Unknown name "imageConfig"' } }));
    }
    if (geminiUseSnakeCase) {
      geminiUseSnakeCase = false;
      return res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inline_data: { mime_type: "image/jpeg", data: JPEG_B64 } }],
              },
            },
          ],
        })
      );
    }
    return res.end(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, inlineData: { mimeType: "image/jpeg", data: JPEG_B64 } },
                { text: "Here is the requested diagram." },
                { inlineData: { mimeType: "image/png", data: PNG_B64 } },
              ],
            },
          },
        ],
      })
    );
  }
  res.statusCode = 404;
  return res.end(JSON.stringify({ error: { code: 404, message: `Not found: ${req.url}` } }));
});

chatMock.listen(0, "127.0.0.1");
imageMock.listen(0, "127.0.0.1");
geminiMock.listen(0, "127.0.0.1");
await Promise.all([once(chatMock, "listening"), once(imageMock, "listening"), once(geminiMock, "listening")]);

const chatUrl = `http://127.0.0.1:${chatMock.address().port}/v1`;
const imageUrl = `http://127.0.0.1:${imageMock.address().port}/v1`;
const geminiUrl = `http://127.0.0.1:${geminiMock.address().port}/v1beta`;

const separatedConfig = normalizeProvider({
  baseUrl: chatUrl,
  model: "mock-chat",
  apiKey: "chat-only-key",
  imageBaseUrl: imageUrl,
  imageApiKey: "image-only-key",
  imageModel: "dall-e-3",
});

const noImageConfig = normalizeProvider({
  baseUrl: chatUrl,
  model: "mock-chat",
  apiKey: "chat-only-key",
});

let output = "";
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3104"], {
  env: { ...process.env, NEXT_PUBLIC_DESKTOP_LOCAL: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
app.stdout.on("data", (c) => (output += c));
app.stderr.on("data", (c) => (output += c));

const origin = "http://127.0.0.1:3104";
const post = (path, body, cfg = separatedConfig) =>
  fetch(origin + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gloss-Provider": encodeURIComponent(JSON.stringify(cfg)) },
    body: JSON.stringify(body),
  });

const parseSSE = (raw) =>
  raw
    .split("\n\n")
    .filter((f) => f.startsWith("data:"))
    .map((f) => JSON.parse(f.slice(5).trim()));

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (app.exitCode !== null) throw new Error(output);
    try {
      ready = (await fetch(origin + "/api/desktop-health")).ok;
    } catch {}
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(ready, output);

  const doc = { title: "On a Piece of Chalk", paras: [{ n: 1, text: "Chalk is made of ancient microscopic marine shells." }] };

  // Test 1: /api/ask tool-call flow (model invokes generate_image -> image streamed -> explanation streamed).
  const res1 = await post("/api/ask", { doc, thread: { action: "ask", question: "请画一张图解释白垩是如何形成的" }, search: false });
  assert.equal(res1.status, 200);
  const ev1 = parseSSE(await res1.text());
  assert.ok(ev1.some((e) => e.type === "reset"), "Preamble before tool call is cleared");
  assert.ok(ev1.some((e) => e.type === "generating_image"), "Streams generating_image status");
  const imgEv1 = ev1.find((e) => e.type === "image");
  assert.ok(imgEv1, "Streams generated image event");
  assert.equal(imgEv1.mime, "image/png");
  assert.equal(imgEv1.data, PNG_B64);
  assert.equal(imgEv1.model, "dall-e-3");
  assert.match(imgEv1.caption, /白垩岩/);
  assert.ok(ev1.some((e) => e.type === "content" && e.text.includes("如图所示")), "Streams post-tool text explanation");
  assert.equal(ev1.at(-1).type, "done");
  assert.equal(imageRequests.at(-1).auth, "Bearer image-only-key", "Image request uses separate image API key");
  assert.equal(chatRequests.at(-1).auth, "Bearer chat-only-key", "Chat request uses chat API key");

  // Test 2: /api/ask force fallback when chat model does NOT invoke generate_image tool.
  const imgCountBefore = imageRequests.length;
  const res2 = await post("/api/ask", {
    doc,
    thread: { action: "illustrate", quote: "Chalk is made of ancient microscopic marine shells." },
    search: false,
  });
  assert.equal(res2.status, 200);
  const ev2 = parseSSE(await res2.text());
  const imgEv2 = ev2.find((e) => e.type === "image");
  assert.ok(imgEv2, "Force mode falls back to drafting + generating illustration when model skips tool call");
  assert.equal(imageRequests.length, imgCountBefore + 1);
  assert.match(imgEv2.caption, /白垩层/);

  // Test 3: /api/ask force mode with NO image model configured still answers in text + emits needImageModel.
  const res3 = await post(
    "/api/ask",
    { doc, thread: { action: "ask", question: "讲讲这段" }, search: false, illustrate: "force" },
    noImageConfig
  );
  assert.equal(res3.status, 200);
  const ev3 = parseSSE(await res3.text());
  assert.ok(ev3.some((e) => e.type === "content" && e.text.includes("白垩")), "Text answer still succeeds");
  const errEv3 = ev3.find((e) => e.type === "image_error");
  assert.ok(errEv3?.needImageModel === true, "Reports needImageModel so UI can prompt settings");

  // Test 4: Standalone /api/illustrate + 400 retry when provider rejects response_format.
  rejectFormatOnce = true;
  const res4 = await post("/api/illustrate", {
    title: doc.title,
    quote: doc.paras[0].text,
    question: "白垩怎么形成的？",
    answer: "由海洋生物外壳沉积形成。",
    responseLanguage: "zh-CN",
  });
  assert.equal(res4.status, 200);
  const j4 = await res4.json();
  assert.equal(j4.mime, "image/png");
  assert.equal(j4.data, PNG_B64);
  assert.ok(j4.id.startsWith("img_"));
  assert.equal("response_format" in imageRequests.at(-1).body, false, "Retried cleanly without response_format");

  // Test 5: /api/illustrate validation & missing image model & keyless isolation.
  assert.equal((await post("/api/illustrate", {})).status, 400);
  const resMissing = await post("/api/illustrate", { answer: "test" }, noImageConfig);
  assert.equal(resMissing.status, 400);
  assert.equal((await resMissing.json()).code, "need_image_model");

  const keylessImgCfg = normalizeProvider({ ...separatedConfig, imageApiKey: "" });
  const resKeyless = await post("/api/illustrate", { prompt: "Simple chalk diagram", caption: "示意图" }, keylessImgCfg);
  assert.equal(resKeyless.status, 200);
  assert.equal(imageRequests.at(-1).auth, undefined, "Keyless independent image provider never leaks chat key");

  // Test 6: Google Gemini native :generateContent (skips thought image, uses x-goog-api-key, retries without imageConfig).
  const geminiCfg = normalizeProvider({
    baseUrl: chatUrl,
    model: "mock-chat",
    apiKey: "chat-only-key",
    imageBaseUrl: geminiUrl,
    imageApiKey: "gemini-only-key",
    imageModel: "gemini-3.1-flash-image-preview",
  });
  rejectGeminiImageConfigOnce = true;
  const resGem1 = await post("/api/illustrate", { prompt: "Diagram of chalk sedimentation", caption: "白垩沉积示意图" }, geminiCfg);
  assert.equal(resGem1.status, 200);
  const jGem1 = await resGem1.json();
  assert.equal(jGem1.mime, "image/png", "Picks final non-thought PNG image over intermediate thought JPEG");
  assert.equal(jGem1.data, PNG_B64);
  assert.equal(jGem1.model, "gemini-3.1-flash-image-preview");
  assert.equal(geminiRequests.length, 2, "Retried once after imageConfig 400");
  assert.equal(geminiRequests[0].path, "/v1beta/models/gemini-3.1-flash-image-preview:generateContent");
  assert.equal(geminiRequests[0].googKey, "gemini-only-key", "Uses x-goog-api-key header");
  assert.equal(geminiRequests[0].auth, undefined, "Does not send OpenAI Bearer header to native Gemini endpoint");
  assert.deepEqual(geminiRequests[1].body.generationConfig, { responseModalities: ["TEXT", "IMAGE"] });

  // Test 7: Gemini snake_case inline_data response + keyless isolation.
  geminiUseSnakeCase = true;
  const keylessGeminiCfg = normalizeProvider({ ...geminiCfg, imageApiKey: "" });
  const resGem2 = await post("/api/illustrate", { prompt: "Geological timeline", caption: "地质年表" }, keylessGeminiCfg);
  assert.equal(resGem2.status, 200);
  const jGem2 = await resGem2.json();
  assert.equal(jGem2.mime, "image/jpeg");
  assert.equal(jGem2.data, JPEG_B64);
  assert.equal(geminiRequests.at(-1).googKey, undefined, "Keyless Gemini provider must never leak chat key");

  // Test 8: Gemini Imagen 4 native :predict endpoint.
  const imagenCfg = normalizeProvider({ ...geminiCfg, imageModel: "imagen-4.0-generate-001" });
  const resImagen = await post("/api/illustrate", { prompt: "White cliffs of Dover", caption: "多佛白崖" }, imagenCfg);
  assert.equal(resImagen.status, 200);
  const jImagen = await resImagen.json();
  assert.equal(jImagen.mime, "image/jpeg");
  assert.equal(jImagen.data, JPEG_B64);
  assert.equal(geminiRequests.at(-1).path, "/v1beta/models/imagen-4.0-generate-001:predict");
  assert.equal(geminiRequests.at(-1).body.parameters.sampleCount, 1);

  // Test 9: Cover painting (/api/covers) also works via Gemini native :generateContent.
  const resCover = await post("/api/covers", { id: "gem-cover", scene: "White chalk cliffs above calm sea", topic: "science" }, geminiCfg);
  assert.equal(resCover.status, 200);
  assert.equal(geminiRequests.at(-1).path, "/v1beta/models/gemini-3.1-flash-image-preview:generateContent");

  // Test 10: Follow-up after explain/ask requesting an illustration + chat model rejecting tools -> retries cleanly without tools & still paints image!
  rejectToolsOnce = true;
  const resFollowUp = await post(
    "/api/ask",
    {
      doc,
      thread: { action: "explain", quote: "Chalk is made of ancient microscopic marine shells." },
      history: [
        { role: "assistant", content: "白垩由远古海洋微生物的钙质外壳沉积形成。" },
        { role: "user", content: "帮我画张流程图进一步解释一下" },
      ],
      search: false,
    },
    geminiCfg
  );
  assert.equal(resFollowUp.status, 200);
  const evFollowUp = parseSSE(await resFollowUp.text());
  assert.ok(evFollowUp.some((e) => e.type === "content" && e.text.includes("白垩")), "Follow-up retried without tools and streamed text");
  assert.ok(evFollowUp.some((e) => e.type === "image" && e.data === PNG_B64), "Follow-up requesting a diagram auto-generates image even when model rejects tools");

  // Test 11: /api/illustrate still succeeds even if chat model rejects response_format and returns non-JSON!
  failJsonDraftOnce = true;
  const resFallbackDraft = await post(
    "/api/illustrate",
    {
      title: doc.title,
      quote: doc.paras[0].text,
      answer: "白垩层是数百万年沉积的结果。",
    },
    geminiCfg
  );
  assert.equal(resFallbackDraft.status, 200);
  assert.equal((await resFallbackDraft.json()).data, PNG_B64);

  console.log("PASS: Q&A image generation (OpenAI + Gemini native generateContent/predict, follow-up, tool-less fallback, draft resilience, /api/illustrate, /api/covers, key isolation, retries).");
} finally {
  app.kill("SIGTERM");
  if (app.exitCode !== null) {
    /* already exited */
  } else {
    await once(app, "exit");
  }
  chatMock.closeAllConnections();
  imageMock.closeAllConnections();
  geminiMock.closeAllConnections();
  await Promise.all([
    new Promise((r) => chatMock.close(r)),
    new Promise((r) => imageMock.close(r)),
    new Promise((r) => geminiMock.close(r)),
  ]);
}
