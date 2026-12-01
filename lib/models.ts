/**
 * The model allow-list and wire types. Safe to import on the client: no keys,
 * no fetches. lib/ai.ts does the network side.
 */

export type ModelEntry = {
  id: string;
  label: string;
  short: string;
  blurb: string;
  inPerM: number;
  cachedPerM: number;
  outPerM: number;
};

/** The stable settings key is retained for existing libraries. The provider owns model IDs and pricing. */
export const MODELS = {
  flash: { id: "configured", label: "Configured AI model", short: "AI", blurb: "Uses your AI provider settings.", inPerM: 0, cachedPerM: 0, outPerM: 0 },
} as const satisfies Record<string, ModelEntry>;

export type ModelKey = keyof typeof MODELS;
export const DEFAULT_MODEL: ModelKey = "flash";

export function isModelKey(v: unknown): v is ModelKey {
  return typeof v === "string" && v in MODELS;
}

/** A model key that is still on the list: a saved "pro" from before Deep was dropped becomes Flash. */
export const modelOf = (v: unknown): ModelKey => (isModelKey(v) ? v : DEFAULT_MODEL);

export type Usage = {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  costUsd: number | null;
};

/** Dollars for a run. Cached prompt tokens bill at the cached rate. */
export function costFor(key: ModelKey, prompt: number, cached: number, completion: number): number {
  const m: ModelEntry = MODELS[key];
  const fresh = Math.max(0, prompt - cached);
  return (fresh * m.inPerM + cached * m.cachedPerM + completion * m.outPerM) / 1_000_000;
}

/** A web result an answer can cite as [n]. */
export type Source = { n: number; title: string; url: string; site: string; date?: string };

/** An explanatory illustration generated for a Q&A turn. Bytes live in IndexedDB / /api/assets. */
export type GlossImage = {
  id: string;
  caption?: string;
  prompt: string;
  model?: string;
  assetId?: string;
};

export type StreamEvent =
  | { type: "meta"; model: string }
  | { type: "searching" }
  | { type: "generating_image"; caption?: string }
  /** The model asked for a tool; the route runs it and asks again. Never sent to the browser. */
  | { type: "tool"; id: string; name: string; args: string }
  /** Drop what was written so far: a line before a tool call ("I'll look that up") that the real answer replaces. */
  | { type: "reset" }
  | { type: "sources"; sources: Source[] }
  | { type: "image"; id: string; mime: string; data: string; caption?: string; prompt: string; model?: string }
  | { type: "image_error"; text: string; needImageModel?: boolean }
  | { type: "content"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "done" }
  | { type: "error"; text: string };
