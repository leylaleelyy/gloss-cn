"use client";

/**
 * Generated Q&A illustrations in the browser: stored as Blobs in their own
 * IndexedDB store (keeping localStorage tiny), with automatic sync via
 * /api/assets when the reader is signed in.
 */

import { googleAuthHeaders } from "./google-auth";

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

const urls = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

export const cachedGlossImageUrl = (id: string): string | null => urls.get(id) ?? null;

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

/** Shrink large PNGs to crisp WebP/JPEG so IndexedDB and /api/assets stay lean. */
async function compactImage(blob: Blob, mime: string, base64: string): Promise<{ blob: Blob; mime: string; base64: string }> {
  if (typeof document === "undefined" || (blob.size <= 360_000 && base64.length <= MAX_UPLOAD_BASE64)) {
    return { blob, mime, base64 };
  }
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return { blob, mime, base64 };
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const outBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => (b ? resolve(b) : canvas.toBlob(resolve, "image/jpeg", 0.88)), "image/webp", 0.88);
    });
    if (!outBlob || outBlob.size >= blob.size) return { blob, mime, base64 };
    const outBase64 = await blobToBase64(outBlob);
    return { blob: outBlob, mime: outBlob.type || "image/jpeg", base64: outBase64 };
  } catch {
    return { blob, mime, base64 };
  }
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

  const old = urls.get(id);
  if (old) URL.revokeObjectURL(old);
  const url = URL.createObjectURL(compacted.blob);
  urls.set(id, url);

  let assetId: string | undefined;
  if (compacted.base64.length <= MAX_UPLOAD_BASE64) {
    const candidateId = `gloss-${id}`;
    try {
      const res = await fetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...googleAuthHeaders() },
        body: JSON.stringify({ articleId, id: candidateId, mime: compacted.mime, data: compacted.base64 }),
      });
      if (res.ok) assetId = candidateId;
    } catch {}
  }

  return { url, assetId };
}

/** Resolve an illustration's ObjectURL: memory cache, then IndexedDB, then /api/assets. */
export async function loadGlossImage(articleId: string, id: string, assetId?: string): Promise<string | null> {
  const hit = urls.get(id);
  if (hit) return hit;
  const pending = inflight.get(id);
  if (pending) return pending;

  const task = (async () => {
    let blob = (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
    if (!blob && assetId) {
      try {
        const res = await fetch(`/api/assets/${encodeURIComponent(articleId)}/${encodeURIComponent(assetId)}`, {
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
    urls.set(id, url);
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
    void tx("readwrite", (s) => s.delete(id));
  }
}
