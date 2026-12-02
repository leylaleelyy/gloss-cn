"use client";

import { providerHeaders } from "@/lib/provider-config";

/**
 * Painted covers in the browser: kept in their own IndexedDB store, fetched
 * from the account when they were painted on another device, and painted on
 * request when the reader has turned painted covers on (off by default; each
 * one is a call to an image model).
 */

import { readApiKey } from "./ask";
import { isTopic } from "./library";
import { useStore, type LibraryItem } from "./store";
import { googleAuthHeaders } from "./google-auth";

const DB = "gloss-covers";
const STORE = "covers";

let opening: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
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

const MAX_COVER_URLS = 120;
const urls = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

function rememberCoverUrl(id: string, url: string) {
  const prev = urls.get(id);
  if (prev && prev !== url) URL.revokeObjectURL(prev);
  urls.delete(id);
  urls.set(id, url);
  while (urls.size > MAX_COVER_URLS) {
    const oldest = urls.keys().next().value;
    if (!oldest) break;
    const oldUrl = urls.get(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    urls.delete(oldest);
  }
}

export const cachedPaintedUrl = (id: string): string | null => {
  const hit = urls.get(id);
  if (!hit) return null;
  urls.delete(id);
  urls.set(id, hit);
  return hit;
};

/** A painted cover's picture, as an object URL: this device first, then the account. */
export async function paintedUrl(id: string): Promise<string | null> {
  const hit = cachedPaintedUrl(id);
  if (hit) return hit;
  const pending = inflight.get(id);
  if (pending) return pending;

  const task = (async () => {
    let blob = (await tx<Blob>("readonly", (s) => s.get(id))) ?? null;
    if (!blob) {
      try {
        const res = await fetch(`/api/covers/${encodeURIComponent(id)}`, { headers: googleAuthHeaders() });
        if (res.ok) {
          blob = await res.blob();
          await tx("readwrite", (s) => s.put(blob, id));
        }
      } catch {}
    }
    if (!blob) return null;
    const existing = urls.get(id);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    rememberCoverUrl(id, url);
    return url;
  })().finally(() => inflight.delete(id));

  inflight.set(id, task);
  return task;
}

function revokeCoverUrl(id: string) {
  const old = urls.get(id);
  if (old) {
    URL.revokeObjectURL(old);
    urls.delete(id);
  }
}

export const forgetCover = (id: string) => {
  revokeCoverUrl(id);
  return tx("readwrite", (s) => s.delete(id));
};

/** Paint one text's cover. "rest" means the free allowance is spent, so the queue should stop. */
export async function paint(item: LibraryItem): Promise<"ok" | "rest" | "error"> {
  if (!item.scene || !isTopic(item.topic)) return "error";
  try {
    const res = await fetch("/api/covers", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...providerHeaders(), ...googleAuthHeaders() },
      body: JSON.stringify({ id: item.id, scene: item.scene, topic: item.topic, apiKey: readApiKey() || undefined }),
    });
    if (res.status === 429 || res.status === 401) return "rest";
    if (!res.ok) return "error";
    const blob = await res.blob();
    await tx("readwrite", (s) => s.put(blob, item.id));
    revokeCoverUrl(item.id);
    useStore.getState().shelve(item.id, { cover: "painted" });
    return "ok";
  } catch {
    return "error";
  }
}

let painting = false;

/** Paint every sorted text that has no cover yet, until the allowance runs out. */
export async function paintAll(items: LibraryItem[]): Promise<void> {
  if (painting) return;
  painting = true;
  try {
    // Two at a time: a picture can take from a few seconds to most of a minute.
    const taken = new Set<string>();
    let rest = false;
    const worker = async () => {
      for (;;) {
        const next = useStore.getState().library.find((x) => !x.cover && x.scene && !taken.has(x.id) && items.some((i) => i.id === x.id));
        if (!next || rest) return;
        taken.add(next.id);
        if ((await paint(next)) === "rest") rest = true;
      }
    };
    await Promise.all([worker(), worker()]);
  } finally {
    painting = false;
  }
}
