"use client";

import { providerHeaders } from "@/lib/provider-config";

import { analysis, analysisText, definition, definitionText } from "./learning";
import { hydrateLearning, useLearning } from "./learning-store";
import type { Action } from "./actions";
import type { BriefData } from "./article";
import { docPayload, type DocIndex } from "./doc";
import { saveGlossImage } from "./gloss-images";
import { uid, useStore, type Anchor, type Gloss, type Turn } from "./store";
import type { GlossImage, ModelKey, StreamEvent, Usage } from "./models";
import { MODELS, modelOf } from "./models";

import { readProvider } from "./provider-config";
import { googleAuthHeaders } from "./google-auth";
import { shrinkImageForVision } from "./vision-image";

export function readApiKey(): string { return readProvider().apiKey; }

const controllers = new Map<string, AbortController>();

export function stopGloss(id: string) {
  controllers.get(id)?.abort();
}

function lastAssistant(g: Gloss, fn: (t: Turn) => Turn): Gloss {
  const turns = g.turns.slice();
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "assistant") {
      turns[i] = fn(turns[i]);
      break;
    }
  }
  return { ...g, turns };
}

/** Streams the newest assistant turn of a gloss from /api/ask. */
async function stream(ix: DocIndex, glossId: string, modelKey: ModelKey, illustrate?: "auto" | "force" | "off") {
  const st = useStore.getState();
  const articleId = ix.article.id;
  const g = (st.glosses[articleId] ?? []).find((x) => x.id === glossId);
  if (!g) return;
  if (g.imageBlock) { await explainImage(ix, g); return; }

  if ((g.action === "simplify" || g.action === "define") && g.anchor && g.turns.length === 1) {
    await learnSelection(ix, g); return;
  }

  // History after the first user turn (which prompts.ts builds via firstTurn(thread)):
  // g.turns[0] is ALWAYS the first assistant reply, followed by alternating user/assistant turns.
  // Keep strict assistant/user alternation so follow-ups after ask/explain/related never send
  // consecutive user messages (which strict providers reject or break tool calling on).
  const rawHistory = g.turns
    .slice(0, -1)
    .filter((t) => !t.error && (t.content.trim() || t.analysis || t.definition))
    .map((t) => ({
      role: t.role,
      content:
        t.content.trim() ||
        (t.analysis ? analysisText(t.analysis) : t.definition ? definitionText(t.definition) : ""),
    }))
    .filter((m) => m.content);
  const history: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of rawHistory) {
    // firstTurn(thread) is role="user", so history must begin with role="assistant" and alternate cleanly.
    const expected = history.length === 0 ? "assistant" : history[history.length - 1].role === "assistant" ? "user" : "assistant";
    if (m.role === expected) history.push(m);
    else if (history.length > 0 && m.role === history[history.length - 1].role) {
      history[history.length - 1] = { role: m.role, content: `${history[history.length - 1].content}\n\n${m.content}` };
    }
  }

  const from = g.anchor ? ix.numbers.get(g.anchor.start.b) : undefined;
  const to = g.anchor ? ix.numbers.get(g.anchor.end.b) : undefined;
  const at = g.at ? ix.numbers.get(g.at) : undefined;

  const ctrl = new AbortController();
  controllers.get(glossId)?.abort();
  controllers.set(glossId, ctrl);
  const update = (fn: (t: Turn) => Turn) => { if (controllers.get(glossId) === ctrl) useStore.getState().updateGloss(articleId, glossId, (x) => lastAssistant(x, fn)); };

  const imageSaves: Promise<void>[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders() },
      signal: ctrl.signal,
      body: JSON.stringify({
        apiKey: apiKey || undefined,
        model: modelKey,
        length: st.settings.length,
        responseLanguage: st.settings.responseLanguage,
        doc: docPayload(ix, g.anchor?.start.b ?? g.at),
        thread: { action: g.action, quote: g.anchor?.quote, from, to, at, question: g.question },
        history,
        search: st.settings.search,
        ...(illustrate ? { illustrate } : {}),
      }),
    });
    noteFree(res);
    if (!res.ok || !res.body) {
      const { error, needKey } = await failure(res);
      update((t) => ({ ...t, streaming: false, generatingImage: false, error, needKey }));
      return;
    }
    reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let pending = "";
    const flush = () => {
      timer = null;
      if (!pending) return;
      const chunk = pending;
      pending = "";
      update((t) => ({ ...t, content: t.content + chunk }));
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) {
        if (!f.startsWith("data:")) continue;
        let e: StreamEvent;
        try {
          e = JSON.parse(f.slice(5).trim());
        } catch {
          continue;
        }
        if (e.type === "content") {
          // Batch tokens for ~20fps: faster models stop re-parsing the whole answer every frame.
          pending += e.text;
          if (!timer) timer = setTimeout(flush, 50);
        } else if (e.type === "meta") update((t) => ({ ...t, model: e.model }));
        else if (e.type === "reset") {
          // A line written before a tool call ("Let me look that up") gives way to the answer.
          pending = "";
          update((t) => ({ ...t, content: "" }));
        } else if (e.type === "searching") update((t) => ({ ...t, searching: true }));
        else if (e.type === "generating_image") update((t) => ({ ...t, generatingImage: true, imageError: undefined, needImageModel: undefined }));
        else if (e.type === "image") {
          const ev = e;
          const save = saveGlossImage(articleId, ev.id, ev.mime, ev.data)
            .then(({ assetId }) => {
              const entry: GlossImage = {
                id: ev.id,
                caption: ev.caption,
                prompt: ev.prompt,
                model: ev.model,
                ...(assetId ? { assetId } : {}),
              };
              update((t) => ({
                ...t,
                generatingImage: false,
                imageError: undefined,
                needImageModel: undefined,
                images: [...(t.images ?? []).filter((img) => img.id !== entry.id), entry],
              }));
            })
            .catch(() => {
              update((t) => ({ ...t, generatingImage: false, imageError: "无法在本地保存生成的图片。" }));
            });
          imageSaves.push(save);
        } else if (e.type === "image_error") {
          update((t) => ({ ...t, generatingImage: false, imageError: e.text, needImageModel: e.needImageModel }));
        } else if (e.type === "sources") update((t) => ({ ...t, searching: false, sources: e.sources }));
        else if (e.type === "usage") update((t) => ({ ...t, usage: e.usage }));
        else if (e.type === "error") {
          flush();
          update((t) => ({ ...t, streaming: false, generatingImage: false, error: e.text }));
        }
      }
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    flush();
    if (imageSaves.length) await Promise.all(imageSaves);
  } catch (err) {
    void reader?.cancel().catch(() => {});
    if (ctrl.signal.aborted) update((t) => ({ ...t, streaming: false, generatingImage: false, error: t.content ? undefined : "Stopped." }));
    else update((t) => ({ ...t, streaming: false, generatingImage: false, error: `Connection lost: ${String(err)}` }));
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    update((t) => ({ ...t, streaming: false, searching: false, generatingImage: false }));
    if (controllers.get(glossId) === ctrl) controllers.delete(glossId);
  }
}

/** Structured learning uses the same persistent card lifecycle as Explain. */
async function learnSelection(ix: DocIndex, g: Gloss) {
  const ctrl = new AbortController();
  controllers.set(g.id, ctrl);
  const update = (fn: (t: Turn) => Turn) => {
    if (controllers.get(g.id) === ctrl) useStore.getState().updateGloss(g.articleId, g.id, x => lastAssistant(x, fn));
  };
  try {
    await hydrateLearning();
    if (ctrl.signal.aborted) return;
    const anchor = g.anchor!;
    const text = ix.texts.get(anchor.start.b) ?? anchor.quote;
    const response = await fetch("/api/learn", {
      method: "POST", headers: { "Content-Type": "application/json", ...providerHeaders() },
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(120000)]),
      body: JSON.stringify({ mode: g.action === "define" ? "dictionary" : "sentence", text: anchor.quote, context: text.slice(Math.max(0, anchor.start.o - 3000), anchor.start.o + 8000), preferences: useLearning.getState().preferences, language: useStore.getState().settings.responseLanguage }),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error || "Could not read the selection.");
    const answer = g.action === "define"
      ? (() => { const data = definition(result.data); return { definition: data, content: definitionText(data) }; })()
      : (() => { const data = analysis(result.data); return { analysis: data, content: analysisText(data) }; })();
    update(t => ({ ...t, ...answer, streaming: false, model: readProvider().model || "Reading tutor" }));
  } catch (e) {
    update(t => ({ ...t, streaming: false, error: ctrl.signal.aborted ? "Stopped." : e instanceof Error ? e.message : "Could not read the selection." }));
  } finally {
    update(t => ({ ...t, streaming: false }));
    if (controllers.get(g.id) === ctrl) controllers.delete(g.id);
  }
}

/** Reuse the other interpretation of this exact anchor, or create it independently. */
export function openRelatedGloss(ix: DocIndex, gloss: Gloss, action: "explain" | "simplify" | "define" | "illustrate") {
  if (!gloss.anchor) return;
  const a = gloss.anchor;
  const existing = (useStore.getState().glosses[ix.article.id] ?? []).find(g => g.action === action && g.anchor?.start.b === a.start.b && g.anchor.start.o === a.start.o && g.anchor.end.b === a.end.b && g.anchor.end.o === a.end.o && g.anchor.quote === a.quote);
  if (existing) useStore.getState().setUI({ activeGloss: existing.id, activeHighlight: null, focusMode: false });
  else startGloss(ix, { anchor: a, action, ...(action === "illustrate" ? { illustrate: "force" as const } : {}) });
}

export function startGloss(
  ix: DocIndex,
  opts: { anchor?: Anchor; at?: string; imageBlock?: string; action: Action; question?: string; modelKey?: ModelKey; illustrate?: "auto" | "force" | "off" }
): string {
  const st = useStore.getState();
  if (opts.imageBlock) {
    const existing = st.glosses[ix.article.id]?.find(g => g.imageBlock === opts.imageBlock);
    if (existing) { st.setUI({ activeGloss: existing.id, focusMode: false }); return existing.id; }
  }
  const modelKey = modelOf(opts.modelKey ?? st.settings.model);
  // The answer is written in the margin, which focus mode hides: step out of it.
  if (st.focusMode) st.setUI({ focusMode: false });
  const g: Gloss = {
    id: uid(),
    articleId: ix.article.id,
    anchor: opts.anchor,
    at: opts.at,
    imageBlock: opts.imageBlock,
    action: opts.action,
    question: opts.question,
    createdAt: Date.now(),
    turns: [{ role: "assistant", content: "", streaming: true, modelKey, model: MODELS[modelKey].label }],
  };
  st.addGloss(g);
  void stream(ix, g.id, modelKey, opts.illustrate);
  return g.id;
}

export function followUp(ix: DocIndex, glossId: string, question: string, modelKey?: ModelKey, illustrate?: "auto" | "force" | "off") {
  const st = useStore.getState();
  const mk = modelOf(modelKey ?? st.settings.model);
  st.updateGloss(ix.article.id, glossId, (g) => ({
    ...g,
    turns: [
      ...g.turns,
      { role: "user", content: question },
      { role: "assistant", content: "", streaming: true, modelKey: mk, model: MODELS[mk].label },
    ],
  }));
  void stream(ix, glossId, mk, illustrate);
}

/** Re-runs the latest answer, optionally on a different model. */
export function retry(ix: DocIndex, glossId: string, modelKey?: ModelKey) {
  const st = useStore.getState();
  const mk = modelOf(modelKey ?? st.settings.model);
  const current = (st.glosses[ix.article.id] ?? []).find((x) => x.id === glossId);
  const wasIllustrate = Boolean(current && (current.action === "illustrate" && current.turns.length <= 1));
  st.updateGloss(ix.article.id, glossId, (g) =>
    lastAssistant(g, () => ({ role: "assistant", content: "", streaming: true, modelKey: mk, model: MODELS[mk].label }))
  );
  void stream(ix, glossId, mk, wasIllustrate ? "force" : undefined);
}

/** Generate an explanatory illustration for the latest assistant turn of an existing gloss. */
export async function illustrateGloss(ix: DocIndex, glossId: string) {
  const st = useStore.getState();
  const articleId = ix.article.id;
  const g = (st.glosses[articleId] ?? []).find((x) => x.id === glossId);
  if (!g) return;
  const turn = [...g.turns].reverse().find((t) => t.role === "assistant");
  if (!turn || turn.streaming || turn.generatingImage) return;

  const lastUser = [...g.turns].reverse().find((t) => t.role === "user")?.content;
  const ctrl = new AbortController();
  controllers.get(glossId)?.abort();
  controllers.set(glossId, ctrl);
  const update = (fn: (t: Turn) => Turn) => {
    if (controllers.get(glossId) === ctrl) useStore.getState().updateGloss(articleId, glossId, (x) => lastAssistant(x, fn));
  };

  update((t) => ({ ...t, generatingImage: true, imageError: undefined, needImageModel: undefined }));
  try {
    const blockId = g.anchor?.start.b ?? g.at;
    const context = blockId ? ix.texts.get(blockId)?.slice(0, 3000) : undefined;
    const answerText =
      turn.content.trim() ||
      (turn.analysis ? analysisText(turn.analysis) : turn.definition ? definitionText(turn.definition) : "") ||
      g.turns
        .filter((t) => t.role === "assistant" && !t.error)
        .map((t) => t.content.trim())
        .filter(Boolean)
        .join("\n")
        .slice(0, 3000);
    const res = await fetch("/api/illustrate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders() },
      signal: ctrl.signal,
      body: JSON.stringify({
        apiKey: readApiKey() || undefined,
        model: modelOf(st.settings.model),
        title: ix.article.title,
        quote: g.anchor?.quote,
        question: lastUser ?? g.question,
        answer: answerText,
        context,
        responseLanguage: st.settings.responseLanguage,
      }),
    });
    const j = (await res.json().catch(() => ({}))) as {
      id?: string;
      mime?: string;
      data?: string;
      caption?: string;
      prompt?: string;
      model?: string;
      error?: string;
      code?: string;
    };
    if (!res.ok || !j.id || !j.mime || !j.data || !j.prompt) {
      update((t) => ({
        ...t,
        generatingImage: false,
        imageError: j.error ?? `图片生成失败（${res.status}）。`,
        needImageModel: j.code === "need_image_model",
      }));
      return;
    }
    const { assetId } = await saveGlossImage(articleId, j.id, j.mime, j.data);
    const entry: GlossImage = {
      id: j.id,
      caption: j.caption,
      prompt: j.prompt,
      model: j.model,
      ...(assetId ? { assetId } : {}),
    };
    update((t) => ({
      ...t,
      generatingImage: false,
      imageError: undefined,
      needImageModel: undefined,
      images: [...(t.images ?? []), entry],
    }));
  } catch (err) {
    if (ctrl.signal.aborted) update((t) => ({ ...t, generatingImage: false }));
    else update((t) => ({ ...t, generatingImage: false, imageError: err instanceof Error ? err.message : "图片生成失败。" }));
  } finally {
    if (controllers.get(glossId) === ctrl) controllers.delete(glossId);
  }
}

export async function fetchBrief(ix: DocIndex) {
  const st = useStore.getState();
  const id = ix.article.id;
  const modelKey = modelOf(st.settings.model);
  st.setBrief(id, { status: "loading" });
  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders() },
      body: JSON.stringify({ apiKey: apiKey || undefined, model: modelKey, responseLanguage: useStore.getState().settings.responseLanguage, doc: docPayload(ix) }),
    });
    noteFree(res);
    const j = (await res.json()) as { brief?: BriefData; usage?: Usage; error?: string; code?: string };
    if (j.brief) useStore.getState().setBrief(id, { status: "ready", data: j.brief, usage: j.usage, modelKey, at: Date.now() });
    else useStore.getState().setBrief(id, { status: "error", error: j.error ?? "Could not write the gloss.", needKey: j.code === "need_key" });
  } catch (e) {
    useStore.getState().setBrief(id, { status: "error", error: `Connection lost: ${String(e)}` });
  }
}

/** Tell the key menu how many free answers are left today, when the server says. */
function noteFree(res: Response) {
  const left = res.headers.get("X-Free-Left");
  if (left !== null) window.dispatchEvent(new CustomEvent("gloss:free", { detail: Number(left) }));
}

/** A failed request's message, and whether the fix is the reader's own key. */
async function failure(res: Response): Promise<{ error: string; needKey: boolean }> {
  try {
    const j = (await res.json()) as { error?: string; code?: string };
    return { error: j.error ?? `Request failed (${res.status}).`, needKey: j.code === "need_key" };
  } catch {
    return { error: `Request failed (${res.status}).`, needKey: false };
  }
}

/** Open the key menu in the top bar, optionally focusing a subsection (e.g. "image"). */
export function openKeyMenu(section?: unknown) {
  const target = section === "image" || section === "vision" ? section : undefined;
  window.dispatchEvent(new CustomEvent("gloss:key", { detail: target ? { section: target } : undefined }));
}

export async function validateKey(key: string): Promise<boolean> {
  try {
    const provider = readProvider();
    const res = await fetch("/api/key", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders() },
      body: JSON.stringify({ ...provider, apiKey: key }),
    });
    return ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/**
 * A one-off streamed answer outside the reader (the landing page's try-it).
 * Calls back with the growing text; resolves when the stream ends.
 */
export async function streamAsk(
  body: Record<string, unknown>,
  on: { text: (full: string) => void; error?: (msg: string) => void },
  signal?: AbortSignal
) {
  let full = "";
  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders() },
      signal,
      body: JSON.stringify({ ...body, responseLanguage: useStore.getState().settings.responseLanguage, apiKey: apiKey || undefined, model: modelOf(useStore.getState().settings.model) }),
    });
    noteFree(res);
    if (!res.ok || !res.body) {
      on.error?.((await failure(res)).error);
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) {
        if (!f.startsWith("data:")) continue;
        const e = JSON.parse(f.slice(5).trim()) as StreamEvent;
        if (e.type === "content") {
          full += e.text;
          on.text(full);
        } else if (e.type === "error") on.error?.(e.text);
      }
    }
  } catch (e) {
    if (!signal?.aborted) on.error?.(`Connection lost: ${String(e)}`);
  }
}

async function resolveBlockImageSrc(src: string, signal: AbortSignal): Promise<string> {
  if (!src.startsWith("gloss-asset:")) return src;
  const parts = src.slice("gloss-asset:".length).split(":");
  if (parts.length < 2) throw new Error("图片已不可用，请重新打开文章。");
  const res = await fetch(`/api/assets/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts.slice(1).join(":"))}`, {
    headers: googleAuthHeaders(),
    signal,
  });
  if (!res.ok) throw new Error("无法读取同步的书中图片，请确认已登录。");
  const blob = await res.blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

/** Visual answers use the same persistent card, stop, retry and follow-up controls. */
async function explainImage(ix: DocIndex, gloss: Gloss) {
  const controller = new AbortController();
  controllers.get(gloss.id)?.abort();
  controllers.set(gloss.id, controller);
  const update = (patch: Partial<Turn>) => useStore.getState().updateGloss(ix.article.id, gloss.id,
    g => lastAssistant(g, turn => ({ ...turn, ...patch })));
  try {
    const index = ix.article.blocks.findIndex(b => b.id === gloss.imageBlock);
    const block = ix.article.blocks[index];
    if (!block?.src) throw new Error("图片已不可用，请重新打开文章。");
    const context = ix.article.blocks.slice(Math.max(0,index-2),index+3).map(b => b.runs.map(r=>r.text).join("")).join("\n").slice(0,5000);
    const resolvedSrc = await resolveBlockImageSrc(block.src, controller.signal);
    const image = await shrinkImageForVision(resolvedSrc);
    const response = await fetch("/api/image-explain", {
      method:"POST", signal:controller.signal,
      headers:{"Content-Type":"application/json",...providerHeaders()},
      body:JSON.stringify({image, caption:block.alt, context, title:ix.article.title,
        language:useStore.getState().settings.responseLanguage,
        question:gloss.question, history:gloss.turns.filter(t=>!t.streaming && !t.error).slice(-8).map(t=>({role:t.role,content:t.content}))})
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "图片分析失败，请检查视觉模型设置。");
    if (controllers.get(gloss.id) === controller) update({content:result.content,model:result.model,truncated:result.truncated === true,streaming:false,error:undefined});
  } catch (error) {
    if (controllers.get(gloss.id) === controller) update({streaming:false,error:controller.signal.aborted ? "已停止图片分析。" : error instanceof Error ? error.message : "图片分析失败。"});
  } finally { if (controllers.get(gloss.id) === controller) controllers.delete(gloss.id); }
}
