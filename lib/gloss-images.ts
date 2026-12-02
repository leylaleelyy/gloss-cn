"use client";

/**
 * Generated Q&A illustrations in the browser: stored as Blobs in their own
 * IndexedDB store (keeping localStorage tiny), with automatic sync via
 * /api/assets when the reader is signed in.
 */

import { expireGoogleCredential, googleAuthHeaders, initGoogleAuth, useGoogleAuth } from "./google-auth";

const DB = "gloss-images";
const STORE = "images";
const MAX_DIMENSION = 1280;
const MAX_UPLOAD_BASE64 = 1_700_000;

let opening: Promise<IDBDatabase> | null = null;

function idb(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const conn = req.result;
      conn.onclose = () => { opening = null; };
      conn.onversionchange = () => { conn.close(); opening = null; };
      resolve(conn);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  }));
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, retry = true): Promise<T | null> {
  try {
    const db = await idb();
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } catch (err) {
    if (retry && err instanceof DOMException && err.name === "InvalidStateError") {
      opening = null;
      return tx(mode, fn, false);
    }
    return null;
  }
}

const MAX_CACHED_URLS = 80;
const urls = new Map<string, string>();
const mimes = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
const uploading = new Map<string, Promise<string | null>>();

function rememberUrl(id: string, url: string, mime?: string) {
  const prev = urls.get(id);
  if (prev && prev !== url) URL.revokeObjectURL(prev);
  urls.delete(id);
  urls.set(id, url);
  if (mime) mimes.set(id, mime);
  while (urls.size > MAX_CACHED_URLS) {
    const oldest = urls.keys().next().value;
    if (!oldest) break;
    const oldUrl = urls.get(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    urls.delete(oldest);
    mimes.delete(oldest);
  }
}

export const cachedGlossImageUrl = (id: string): string | null => {
  const hit = urls.get(id);
  if (!hit) return null;
  // Touch LRU so visible images stay pinned while old images from other books evict cleanly.
  urls.delete(id);
  urls.set(id, hit);
  return hit;
};
export const cachedGlossImageMime = (id: string): string | null => mimes.get(id) ?? null;
export const glossAssetIdFor = (id: string): string => `gloss-${id}`;

export function extensionForMime(mime?: string | null): string {
  const clean = (mime || "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpeg") return "jpg";
  if (clean === "image/webp") return "webp";
  if (clean === "image/gif") return "gif";
  return "png";
}

function base64ToBlob(mime: string, base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Shrink large images progressively so IndexedDB and /api/assets stay lean and always sync. */
async function compactImage(blob: Blob, mime: string, base64: string): Promise<{ blob: Blob; mime: string; base64: string }> {
  if (typeof document === "undefined" || (blob.size <= 360_000 && base64.length <= MAX_UPLOAD_BASE64)) {
    return { blob, mime, base64 };
  }
  const passes: { maxDim: number; type: string; quality: number }[] = [
    { maxDim: MAX_DIMENSION, type: "image/webp", quality: 0.88 },
    { maxDim: MAX_DIMENSION, type: "image/jpeg", quality: 0.84 },
    { maxDim: 1024, type: "image/jpeg", quality: 0.76 },
    { maxDim: 840, type: "image/jpeg", quality: 0.68 },
  ];
  try {
    const bitmap = await createImageBitmap(blob);
    let best = { blob, mime, base64 };
    try {
      for (const pass of passes) {
        const scale = Math.min(1, pass.maxDim / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        let outBlob: Blob | null = null;
        try {
          const ctx = canvas.getContext("2d");
          if (!ctx) break;
          ctx.drawImage(bitmap, 0, 0, width, height);
          outBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, pass.type, pass.quality));
        } finally {
          // Explicitly drop backing store so Safari/WebKit releases GPU surface immediately.
          canvas.width = 0;
          canvas.height = 0;
        }
        if (!outBlob) continue;
        if (outBlob.size < best.blob.size || best.base64.length > MAX_UPLOAD_BASE64) {
          const outBase64 = await blobToBase64(outBlob);
          if (outBase64.length < best.base64.length) {
            best = { blob: outBlob, mime: outBlob.type || pass.type, base64: outBase64 };
          }
        }
        if (best.blob.size <= 360_000 && best.base64.length <= MAX_UPLOAD_BASE64) break;
        if (best.base64.length <= MAX_UPLOAD_BASE64 && pass.maxDim === MAX_DIMENSION) break;
      }
    } finally {
      bitmap.close();
    }
    return best;
  } catch {
    return { blob, mime, base64 };
  }
}

async function postAsset(articleId: string, id: string, mime: string, base64: string): Promise<string | null> {
  if (!articleId || !id || !base64 || base64.length > MAX_UPLOAD_BASE64) return null;
  if (!useGoogleAuth.getState().loaded) initGoogleAuth();
  const authState = useGoogleAuth.getState();
  if (!authState.user && !authState.credential) return null;
  const candidateId = glossAssetIdFor(id);
  const normalizedMime = /^image\/(png|jpeg|webp|gif)$/.test(mime) ? mime : "image/png";
  try {
    const res = await fetch("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...googleAuthHeaders() },
      body: JSON.stringify({ articleId, id: candidateId, mime: normalizedMime, data: base64 }),
    });
    if (res.status === 401) {
      if (useGoogleAuth.getState().user || useGoogleAuth.getState().credential) expireGoogleCredential();
      return null;
    }
    return res.ok ? candidateId : null;
  } catch {
    return null;
  }
}

/**
 * Upload an existing locally-saved illustration to /api/assets so other devices
 * receive it. Used by account sync when an image was generated offline or before sign-in.
 */
export async function uploadGlossImage(articleId: string, id: string): Promise<string | null> {
  const key = `${articleId}:${id}`;
  const pending = uploading.get(key);
  if (pending) return pending;

  const task = (async () => {
    const blob = (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
    if (!blob) return null;
    const rawMime = blob.type || mimes.get(id) || "image/png";
    const rawBase64 = await blobToBase64(blob);
    const compacted = await compactImage(blob, rawMime, rawBase64);
    if (compacted.blob !== blob) {
      await tx("readwrite", (s) => s.put(compacted.blob, id));
      mimes.set(id, compacted.mime);
    }
    return postAsset(articleId, id, compacted.mime, compacted.base64);
  })().finally(() => uploading.delete(key));

  uploading.set(key, task);
  return task;
}

/**
 * Persist a generated illustration locally (immediately available via ObjectURL)
 * and upload it to /api/assets when signed in so other devices can display it too.
 */
export async function saveGlossImage(
  articleId: string,
  id: string,
  mime: string,
  base64: string
): Promise<{ url: string; assetId?: string }> {
  const rawBlob = base64ToBlob(mime, base64);
  const compacted = await compactImage(rawBlob, mime, base64);
  await tx("readwrite", (s) => s.put(compacted.blob, id));

  const url = URL.createObjectURL(compacted.blob);
  rememberUrl(id, url, compacted.mime);

  const uploaded = await postAsset(articleId, id, compacted.mime, compacted.base64);
  return { url, ...(uploaded ? { assetId: uploaded } : {}) };
}

/** Read the stored Blob for downloading/sharing with its real MIME type. */
export async function getGlossImageBlob(articleId: string, id: string, assetId?: string): Promise<Blob | null> {
  const local = (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
  if (local) return local;
  const resolved = await loadGlossImage(articleId, id, assetId);
  if (!resolved) return null;
  return (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
}

/** Resolve an illustration's ObjectURL: memory cache, then IndexedDB, then /api/assets. */
export async function loadGlossImage(articleId: string, id: string, assetId?: string): Promise<string | null> {
  const hit = urls.get(id);
  if (hit) return hit;
  const pending = inflight.get(id);
  if (pending) return pending;

  const task = (async () => {
    let blob = (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
    if (!blob && articleId) {
      const targetAsset = assetId || glossAssetIdFor(id);
      try {
        const res = await fetch(`/api/assets/${encodeURIComponent(articleId)}/${encodeURIComponent(targetAsset)}`, {
          headers: googleAuthHeaders(),
        });
        if (res.ok) {
          blob = await res.blob();
          await tx("readwrite", (s) => s.put(blob, id));
        }
      } catch {}
    }
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    rememberUrl(id, url, blob.type || undefined);
    return url;
  })().finally(() => inflight.delete(id));

  inflight.set(id, task);
  return task;
}

export function forgetGlossImages(ids: string[]) {
  for (const id of ids) {
    const old = urls.get(id);
    if (old) {
      URL.revokeObjectURL(old);
      urls.delete(id);
    }
    mimes.delete(id);
    void tx("readwrite", (s) => s.delete(id));
  }
}
