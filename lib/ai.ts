/** OpenAI-compatible chat client. Server-side only. */
import { getProvider, aiHeaders } from "./provider";
export const APP_UA = "Gloss/0.1";

import { type ModelKey, type StreamEvent, type Usage } from "./models";

export { MODELS, DEFAULT_MODEL, isModelKey, costFor } from "./models";
export type { ModelKey, StreamEvent, Usage } from "./models";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

type Chunk = {
  choices?: { delta?: { content?: string; reasoning_content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
};

function errorMessage(status: number, body: string): string {
  let msg = body.slice(0, 280);
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (typeof j.error === "string") msg = j.error;
    else if (j.error?.message) msg = j.error.message;
    else if (j.message) msg = j.message;
  } catch {
    /* not JSON */
  }
  if (status === 401) return "The AI provider rejected that API key. Check it and try again.";
  if (status === 429) return "The AI provider is rate limiting this key. Wait a moment, or use your own key.";
  return `The AI provider API ${status}: ${msg}`;
}

export async function* streamChat(req: {
  messages: ChatMessage[];
  model: ModelKey;
  apiKey?: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Tools the model may call; a call ends the stream with a "tool" event instead of an answer. */
  tools?: readonly unknown[];
  /** "none" sends the tools (a conversation that already used one needs them) but asks for an answer. */
  toolChoice?: "auto" | "none";
}): AsyncGenerator<StreamEvent> {
  const provider = await getProvider();
  const effective = req.apiKey && !provider.apiKey ? { ...provider, apiKey: req.apiKey } : provider;
  const model = { id: effective.model, label: effective.model };
  if (!effective.baseUrl || !effective.model) {
    yield { type: "error", text: "Configure an AI base URL and model in AI settings." };
    return;
  }

  yield { type: "meta", model: model.label };

  const buildBody = (opts: { includeTools: boolean; includeToolChoice: boolean; includeStreamOptions: boolean }) =>
    JSON.stringify({
      model: model.id,
      stream: true,
      ...(opts.includeStreamOptions ? { stream_options: { include_usage: true } } : {}),
      temperature: req.temperature ?? 0.4,
      max_tokens: req.maxTokens ?? 900,
      messages: req.messages,
      ...(opts.includeTools && req.tools
        ? { tools: req.tools, ...(opts.includeToolChoice ? { tool_choice: req.toolChoice ?? "auto" } : {}) }
        : {}),
    });

  const postStream = (opts: { includeTools: boolean; includeToolChoice: boolean; includeStreamOptions: boolean }) =>
    fetch(`${effective.baseUrl}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: aiHeaders(effective),
      body: buildBody(opts),
    });

  let res: Response;
  try {
    const hasTools = Boolean(req.tools?.length);
    const hasToolHistory = req.messages.some((m) => m.role === "tool" || (m.role === "assistant" && Boolean(m.tool_calls?.length)));
    res = await postStream({ includeTools: hasTools, includeToolChoice: hasTools, includeStreamOptions: true });
    if (res.status === 400) {
      const errText = (await res.clone().text().catch(() => "")).toLowerCase();
      if (hasTools && req.toolChoice === "none" && (errText.includes("tool_choice") || errText.includes("tool"))) {
        res = await postStream({ includeTools: hasTools, includeToolChoice: false, includeStreamOptions: true });
      } else if (hasTools && !hasToolHistory && (errText.includes("tool") || errText.includes("function") || errText.includes("unsupported"))) {
        res = await postStream({ includeTools: false, includeToolChoice: false, includeStreamOptions: true });
      } else if (errText.includes("stream_options")) {
        res = await postStream({ includeTools: hasTools, includeToolChoice: hasTools, includeStreamOptions: false });
      }
    }
  } catch (e) {
    if (req.signal?.aborted) return;
    yield { type: "error", text: `Could not reach the AI provider: ${String(e)}` };
    return;
  }

  if (!res.ok || !res.body) {
    yield { type: "error", text: errorMessage(res.status, await res.text().catch(() => "")) };
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawContent = false;
  let sawReasoning = false;
  // A tool call arrives in pieces, by index: its id and name once, its arguments in fragments.
  const calls: { id: string; name: string; args: string }[] = [];

  const finish = (): StreamEvent => {
    const firstCall = calls.find((c) => c?.name);
    if (firstCall?.name) return { type: "tool", id: firstCall.id || "call_0", name: firstCall.name, args: firstCall.args };
    return !sawContent && sawReasoning ? { type: "error", text: `${model.label} answered only in its reasoning. Try again.` } : { type: "done" };
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const dataLines: string[] = [];
      for (const rawLine of frame.split(/\r?\n/)) {
        if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      const payload = dataLines.join("\n").trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        yield finish();
        return;
      }
      let chunk: Chunk;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.reasoning_content) sawReasoning = true;
      for (const tc of delta?.tool_calls ?? []) {
        const c = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      if (delta?.content) {
        sawContent = true;
        yield { type: "content", text: delta.content };
      }
      if (chunk.usage && typeof chunk.usage.completion_tokens === "number") {
        const pt = chunk.usage.prompt_tokens ?? 0;
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        const ct = chunk.usage.completion_tokens ?? 0;
        yield {
          type: "usage",
          usage: { promptTokens: pt, cachedTokens: cached, completionTokens: ct, costUsd: null },
        };
      }
    }
  }
  yield finish();
}

/** Non-streaming JSON completion, for structured output like the brief. */
export async function completeJSON<T>(req: {
  messages: ChatMessage[];
  model: ModelKey;
  apiKey?: string;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Let the model reason before it answers, for checking a text against itself. Its thinking spends from maxTokens. */
  thinking?: boolean;
}): Promise<{ ok: true; data: T; usage: Usage } | { ok: false; error: string }> {
  const provider = await getProvider();
  const effective = req.apiKey && !provider.apiKey ? { ...provider, apiKey: req.apiKey } : provider;
  const model = { id: effective.model, label: effective.model };
  if (!effective.baseUrl || !effective.model) return { ok: false, error: "Configure an AI base URL and model in AI settings." };

  const postJson = (includeFormat: boolean) =>
    fetch(`${effective.baseUrl}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: aiHeaders(effective),
      body: JSON.stringify({
        model: model.id,
        temperature: 0.3,
        max_tokens: req.maxTokens ?? 1400,
        ...(req.thinking !== undefined && new URL(effective.baseUrl).hostname === "api.deepseek.com" ? { thinking: { type: req.thinking ? "enabled" : "disabled" } } : {}),
        ...(includeFormat ? { response_format: { type: "json_object" } } : {}),
        messages: req.messages,
      }),
    });

  let res: Response;
  try {
    res = await postJson(true);
    if (res.status === 400) {
      const errText = (await res.clone().text().catch(() => "")).toLowerCase();
      if (errText.includes("response_format") || errText.includes("json_object")) {
        res = await postJson(false);
      }
    }
  } catch (e) {
    return { ok: false, error: `Could not reach the AI provider: ${String(e)}` };
  }
  const body = await res.text();
  if (!res.ok) return { ok: false, error: errorMessage(res.status, body) };

  try {
    const j = JSON.parse(body) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    const raw = j.choices?.[0]?.message?.content ?? "";
    const jsonText = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const data = JSON.parse(jsonText) as T;
    const pt = j.usage?.prompt_tokens ?? 0;
    const cached = j.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const ct = j.usage?.completion_tokens ?? 0;
    return { ok: true, data, usage: { promptTokens: pt, cachedTokens: cached, completionTokens: ct, costUsd: null } };
  } catch {
    return { ok: false, error: "The model returned something that was not valid JSON. Try again." };
  }
}
