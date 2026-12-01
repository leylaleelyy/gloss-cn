/**
 * A painted cover for one text, on the server: the scene the classifier
 * wrote, as a two-colour risograph print in its topic's inks. The title is
 * never in the prompt, or the model letters it onto the picture.
 */

import { TOPIC, type TopicKey } from "./library";
import { imageProvider } from "./image-models";
import { requestImageFromProvider } from "./illustrate";
import { getProvider } from "./provider";

export async function paintCover(req: { scene: string; topic: TopicKey; apiKey?: string; signal?: AbortSignal }): Promise<{ ok: true; jpeg: Uint8Array } | { ok: false; error: string }> {
  const provider = imageProvider(await getProvider());
  if (!provider.imageModel) return { ok: false, error: "Set an image model in AI settings to paint covers." };
  if (!provider.baseUrl) return { ok: false, error: "Set an image base URL in AI settings to paint covers." };
  const prompt = `Editorial risograph print. ${req.scene.replace(/\.?$/, ".")} Two-colour palette of ${TOPIC[req.topic].inks} ink on warm cream paper filling the whole image, grain and halftone texture, mid-century book-cover illustration, wordless, no lettering, no border.`;
  const result = await requestImageFromProvider(provider, prompt, req.signal);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, jpeg: Uint8Array.from(Buffer.from(result.base64, "base64")) };
}
