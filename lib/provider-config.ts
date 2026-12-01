export type ProviderConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  visionModel: string;
  visionBaseUrl: string;
  visionApiKey: string;
  speechModel: string;
  speechVoice: string;
  imageModel: string;
  imageBaseUrl: string;
  imageApiKey: string;
};

export const EMPTY_PROVIDER: ProviderConfig = { baseUrl: "", apiKey: "", model: "", visionModel: "", visionBaseUrl: "", visionApiKey: "", speechModel: "", speechVoice: "", imageModel: "", imageBaseUrl: "", imageApiKey: "" };
export const PROVIDER_STORAGE = "gloss:ai-provider";

export function normalizeProvider(value: unknown): ProviderConfig {
  if (!value || typeof value !== "object") throw new Error("Enter your AI provider settings.");
  const raw = value as Record<string, unknown>;
  const config = { ...EMPTY_PROVIDER };
  for (const key of Object.keys(config) as (keyof ProviderConfig)[]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") throw new Error(`Invalid ${key}.`);
    config[key] = (raw[key] as string | undefined)?.trim() ?? "";
    if (config[key].length > 2048) throw new Error(`${key} is too long.`);
  }
  if (!config.baseUrl || !config.model) throw new Error("Base URL and chat model are required.");
  const url = new URL(config.baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Use an HTTP(S) API base URL without credentials, query parameters, or fragments.");
  config.baseUrl = url.href.replace(/\/+$/, "");
  if (config.visionBaseUrl) {
    const visionUrl = new URL(config.visionBaseUrl);
    if (!["http:", "https:"].includes(visionUrl.protocol) || visionUrl.username || visionUrl.password || visionUrl.search || visionUrl.hash) throw new Error("Use a valid vision API base URL.");
    config.visionBaseUrl = visionUrl.href.replace(/\/+$/, "");
    if (!config.visionModel) throw new Error("Choose a vision model for the separate vision provider.");
  }
  if (config.imageBaseUrl) {
    const imageUrl = new URL(config.imageBaseUrl);
    if (!["http:", "https:"].includes(imageUrl.protocol) || imageUrl.username || imageUrl.password || imageUrl.search || imageUrl.hash) throw new Error("Use a valid image API base URL.");
    config.imageBaseUrl = imageUrl.href.replace(/\/+$/, "");
    if (!config.imageModel) throw new Error("Choose an image model for the separate image provider.");
  }
  return config;
}

export function readProvider(): ProviderConfig {
  try { return normalizeProvider(JSON.parse(localStorage.getItem(PROVIDER_STORAGE) || "null")); }
  catch { return { ...EMPTY_PROVIDER }; }
}

/** An explicit configuration never borrows a key from another provider. */
export function providerHeaders(): Record<string, string> {
  const config = readProvider();
  return config.baseUrl ? { "X-Gloss-Provider": encodeURIComponent(JSON.stringify(config)) } : {};
}
