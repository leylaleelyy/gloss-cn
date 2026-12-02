"use client";

/**
 * Account sync for signed-in readers. The browser stays the source of truth
 * while you read; this mirrors it to the account and back.
 *
 * - Push: what changed since the last push, found by comparing each entity's
 *   stable JSON with a baseline of what the server already has. Deletions are
 *   entities in the baseline that are gone locally, sent as tombstones.
 * - Pull: rows changed since the last pull, merged in with applyRemote. The
 *   baseline then records them, so they are not pushed straight back.
 * - Texts travel with their shelf entry when they are small enough to move
 *   cheaply, and are fetched on another device only when opened there. A long
 *   book stays on the device that imported it.
 *
 * The baseline lives in localStorage per user, so a second account on the
 * same browser starts fresh and receives what is on this device.
 *
 * While a page watches the shelf (the library), it also pulls every few
 * seconds, so what an agent saves arrives while you look.
 */

import { flushDocMigrations, forgetDoc, loadDoc, saveDoc, useStore, type RemoteChanges } from "./store";
import type { Article } from "./article";
import { forgetCover } from "./covers";
import { uploadGlossImage } from "./gloss-images";
import { setSyncStatus } from "./sync-status";
import { applyRemoteLearning, hydrateLearning, useLearning } from "./learning-store";
import { expireGoogleCredential, googleAuthHeaders } from "./google-auth";
import { applyRemoteSettings, localSyncedSettings } from "./settings-sync";
import { clearArticleDeletions, pendingArticleDeletions } from "./sync-deletions";
import { confirmSyncDeletions } from "./sync-guard";
import { SYNCED_SETTING_KEYS } from "./settings";
import { gzipSync } from "fflate";

const COLLECTIONS = ["articles", "highlights", "glosses", "briefs", "progress", "vocabulary", "learning", "settings"] as const;
type Collection = (typeof COLLECTIONS)[number];

type Entity = { articleId: string; data: unknown; key: string };
type Snapshot = { entities: Record<Collection, Map<string, Entity>>; busy: Set<string> };
const BASELINE_VERSION = 7;
/** `doc` is 1 when this account has the text, 2 when it is too long to travel, 0 while undecided. */
type Baseline = { version: number; since: string | null; seen: Record<Collection, Record<string, [key: string, articleId: string, doc?: 0 | 1 | 2, docAt?: number]>> };
type OutRow = { id: string; articleId: string; data: unknown; deleted?: boolean; doc?: unknown };

/** A text at or below this packed size still travels to the reader's other devices. */
const MAX_SYNC_DOC = 700_000;
/** Don't ask the Worker to inflate a whole novel either. */
const MAX_SYNC_RAW = 4_000_000;

/** Pushes are split to stay well under the 4.5MB request cap. */
const BATCH_BYTES = 1_500_000;
const MAX_BODY = 15_000_000;
/** A stalled request must not leave the badge on "Syncing" forever. */
const PULL_TIMEOUT = 30_000;
const PUSH_TIMEOUT = 120_000;

/**
 * A text long enough to compress rides as gzipped base64 so it fits one D1 row.
 * Returns null when the text is too big to sync at all.
 */
function packDoc(doc: Article, docAt?: number): { doc: unknown; docAt: number } | null {
  const text = JSON.stringify(doc);
  if (text.length > MAX_SYNC_RAW) return null;
  const at = docAt ?? Date.now();
  if (text.length < MAX_SYNC_DOC) return { doc, docAt: at };
  const bytes = gzipSync(new TextEncoder().encode(text));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const packed = { __gz: btoa(binary) };
  return JSON.stringify(packed).length <= MAX_SYNC_DOC ? { doc: packed, docAt: at } : null;
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
/** Pulls overlap a little, so a write that landed while the last pull ran is not missed. Applying a row twice is harmless. */
const OVERLAP_MS = 2_000;

/** JSON with sorted keys, so the same object always compares equal, whatever order SQLite hands keys back in. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Store entities are immutable, so an entity's key can be reused between pushes. */
const stableCache = new WeakMap<object, string>();
function stableCached(v: unknown): string {
  if (v && typeof v === "object") {
    const hit = stableCache.get(v);
    if (hit !== undefined) return hit;
    const key = stable(v);
    stableCache.set(v, key);
    return key;
  }
  return stable(v);
}

function snapshot(): Snapshot {
  const st = useStore.getState();
  const entities = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map<string, Entity>()])) as Snapshot["entities"];
  const busy = new Set<string>();
  const put = (c: Collection, id: string, articleId: string, data: unknown) => entities[c].set(id, { articleId, data, key: stableCached(data) });

  for (const item of st.library) put("articles", item.id, item.id, item);
  for (const [aid, list] of Object.entries(st.highlights)) for (const h of list) put("highlights", h.id, aid, h);
  for (const [aid, list] of Object.entries(st.glosses))
    for (const g of list) {
      // An answer still being written is left alone until it settles.
      if (g.turns.some((t) => t.streaming || t.generatingImage)) busy.add(`glosses:${g.id}`);
      else put("glosses", g.id, aid, g);
    }
  for (const [aid, b] of Object.entries(st.briefs)) {
    if (b.status === "ready") put("briefs", aid, aid, b);
    else busy.add(`briefs:${aid}`);
  }
  for (const [aid, p] of Object.entries(st.progress)) put("progress", aid, aid, p);
  const learning = useLearning.getState();
  if (!learning.error) {
    for (const entry of learning.entries) put("vocabulary", entry.id, "vocabulary", entry);
    if (learning.ready) put("learning", "preferences", "learning", learning.preferences);
  }
  if (st.hydrated) put("settings", "preferences", "settings", localSyncedSettings());
  return { entities, busy };
}

/** Pages that want arrivals as they happen, and how to tell the running sync. */
let watchers = 0;
let poke: (() => void) | null = null;
const WATCH_MS = 8000;
const MAX_WATCH_MS = 20_000;

/** Pull now and every few seconds while the returned stop hasn't been called. */
export function watchShelf(): () => void {
  watchers++;
  poke?.();
  return () => {
    watchers--;
  };
}

/** Keep reading progress, highlights and glosses synced while reading a book. */
export function watchReading(): () => void {
  watchers++;
  poke?.();
  return () => {
    watchers--;
  };
}

const emptyBaseline = (): Baseline => ({ version: BASELINE_VERSION, since: null, seen: Object.fromEntries(COLLECTIONS.map((c) => [c, {}])) as Baseline["seen"] });

export function startSync(userId: string) {
  const storeKey = `gloss:sync:${userId}`;
  let base: Baseline = emptyBaseline();
  try {
    const raw = localStorage.getItem(storeKey);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Baseline>;
      if (saved.version === BASELINE_VERSION) {
        // A baseline from an older build may know fewer collections. Fill every
        // collection in, or the first push of a newly synced one reads undefined.
        const empty = emptyBaseline();
        base = {
          version: BASELINE_VERSION,
          since: saved.since ?? null,
          seen: Object.fromEntries(COLLECTIONS.map((c) => [c, saved.seen?.[c] ?? empty.seen[c]])) as Baseline["seen"],
        };
      }
    }
  } catch {}
  const save = () => {
    try {
      localStorage.setItem(storeKey, JSON.stringify(base));
    } catch {}
  };

  let stopped = false;
  // One operation at a time: a pull never lands in the middle of a push.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = (fn: () => Promise<void>) => (chain = chain.then(() => (stopped ? undefined : fn())).catch(() => {}));

  async function ensureGlossImagesUploaded() {
    const st = useStore.getState();
    for (const [aid, list] of Object.entries(st.glosses)) {
      for (const g of list) {
        if (g.turns.some((t) => t.streaming || t.generatingImage)) continue;
        const missing = g.turns.flatMap((t) => (t.images ?? []).filter((img) => !img.assetId));
        if (!missing.length) continue;
        const uploaded = new Map<string, string>();
        for (const img of missing) {
          const assetId = await uploadGlossImage(aid, img.id);
          if (assetId) uploaded.set(img.id, assetId);
        }
        if (!uploaded.size) continue;
        useStore.getState().updateGloss(aid, g.id, (cur) => ({
          ...cur,
          turns: cur.turns.map((t) =>
            t.images?.some((img) => uploaded.has(img.id))
              ? {
                  ...t,
                  images: t.images.map((img) => (uploaded.has(img.id) ? { ...img, assetId: uploaded.get(img.id) } : img)),
                }
              : t
          ),
        }));
      }
    }
  }

  async function push() {
    setSyncStatus("syncing");
    let deletionsApproved = false;
    try {
    await ensureGlossImagesUploaded();
    const { entities, busy } = snapshot();
    const learningUnavailable = Boolean(useLearning.getState().error);
    const pendingDeletes = pendingArticleDeletions();
    const rows: { c: Collection; row: OutRow; key: string | null; size: number; docState?: 0 | 1 | 2; docAt?: number }[] = [];
    for (const c of COLLECTIONS) {
      const seen = base.seen[c];
      for (const [id, e] of entities[c]) {
        const seenEntry = seen[id];
        const dataChanged = seenEntry?.[0] !== e.key;
        let row: OutRow | null = dataChanged ? { id, articleId: e.articleId, data: e.data } : null;
        let docState: 0 | 1 | 2 | undefined = c === "articles" ? seenEntry?.[2] ?? 0 : undefined;
        let docAt = c === "articles" ? seenEntry?.[3] : undefined;
        // Names, marks, notes, progress and preferences always travel. A text
        // also travels when it is small enough, so another device can read it;
        // a longer one stays here and the other device offers an upload instead.
        if (c === "articles" && (e.data as { origin?: string }).origin !== "sample") {
          const item = e.data as { docAt?: number };
          const textChanged = item.docAt !== seenEntry?.[3];
          // Open the text only once, or after it was replaced here.
          if (docState === 0 || textChanged) {
            const doc = await loadDoc(id);
            if (doc) {
              const packed = packDoc(doc, item.docAt);
              if (packed) {
                row ??= { id, articleId: e.articleId, data: e.data };
                row.data = { ...(e.data as Record<string, unknown>), docAt: packed.docAt };
                row.doc = packed.doc;
                docState = 1;
                docAt = packed.docAt;
              } else {
                docState = 2;
                docAt = item.docAt ?? seenEntry?.[3];
              }
            }
            // No local copy (a shelf entry pulled from another device): leave
            // the decision open; this device has nothing to upload.
          }
        }
        // A decision alone still needs a row, so the baseline remembers it and
        // a long book is not opened and measured on every push.
        if (!row && c === "articles" && docState !== (seenEntry?.[2] ?? 0)) row = { id, articleId: e.articleId, data: e.data };
        if (!row) continue;
        rows.push({ c, row, key: stableCached(row.data), size: JSON.stringify(row).length, docState, docAt });
      }
      for (const [id, [, articleId]] of Object.entries(seen)) {
        if (entities[c].has(id) || busy.has(`${c}:${id}`)) continue;
        // Never wipe cloud vocabulary when local IndexedDB failed to open.
        if ((c === "vocabulary" || c === "learning") && learningUnavailable) continue;
        // Only books the reader actually removed become tombstones. A shelf that
        // failed to load must never wipe the account's library.
        if (c === "articles" && !pendingDeletes.has(id)) continue;
        rows.push({ c, row: { id, articleId, data: {}, deleted: true }, key: null, size: id.length + articleId.length + 64 });
      }
    }
    if (!rows.length) {
      clearArticleDeletions([...pendingDeletes].filter((id) => !entities.articles.has(id)));
      setSyncStatus("synced");
      return;
    }

    const tombstones = rows.filter((row) => row.row.deleted);
    const articleDeletes = tombstones.filter((row) => row.c === "articles").length;
    if (!deletionsApproved && (articleDeletes > 5 || tombstones.length > 30)) {
      const ok = await confirmSyncDeletions(articleDeletes, tombstones.length);
      if (!ok) {
        setSyncStatus("error", "Sync paused: deletions were not confirmed.");
        return;
      }
      deletionsApproved = true;
    }

    // Too big for one request even alone: send the shelf entry without the text.
    for (const r of rows) {
      if (r.size > MAX_BODY && r.row.doc) {
        delete r.row.doc;
        r.size = JSON.stringify(r.row).length;
      }
    }

    let batch: typeof rows = [];
    let bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      const changes: Partial<Record<Collection, OutRow[]>> = {};
      for (const r of batch) (changes[r.c] ??= []).push(r.row);
      const payload = JSON.stringify({ changes, confirm: deletionsApproved });
      const keepalive = document.visibilityState === "hidden" && payload.length < 60_000;
      const res = await fetchWithTimeout("/api/sync", { method: "POST", headers: { "Content-Type": "application/json", ...googleAuthHeaders() }, body: payload, ...(keepalive ? { keepalive: true } : {}) }, PUSH_TIMEOUT);
      if (res.status === 401) expireGoogleCredential();
      if (!res.ok) throw new Error(`push ${res.status}`);
      for (const r of batch) {
        if (r.key === null) delete base.seen[r.c][r.row.id];
        else {
          base.seen[r.c][r.row.id] = [r.key, r.row.articleId, r.docState, r.docAt];
        }
        // The push stamped the shelf entry with a new `docAt`; keep this device's
        // copy in step so the next push sees the same key and sends no text twice.
        if (r.c === "articles" && r.docAt) {
          const item = useStore.getState().library.find((x) => x.id === r.row.id);
          if (item?.docAt !== r.docAt) useStore.getState().shelve(r.row.id, { docAt: r.docAt });
        }
      }
      clearArticleDeletions(batch.filter((r) => r.c === "articles" && r.row.deleted).map((r) => r.row.id));
      save();
      batch = [];
      bytes = 0;
    };
    for (const r of rows) {
      if (bytes + r.size > BATCH_BYTES) await flush();
      batch.push(r);
      bytes += r.size;
    }
    await flush();
    clearArticleDeletions(pendingDeletes);
    setSyncStatus("synced");
    } catch (error) {
      setSyncStatus("error", error instanceof Error ? error.message : "Sync failed");
      throw error;
    }
  }

  async function pull() {
    setSyncStatus("syncing");
    try {
    const q = base.since ? `?since=${encodeURIComponent(new Date(Date.parse(base.since) - OVERLAP_MS).toISOString())}` : "";
    const res = await fetchWithTimeout(`/api/sync${q}`, { headers: googleAuthHeaders() }, PULL_TIMEOUT);
    if (res.status === 401) expireGoogleCredential();
    if (!res.ok) throw new Error(`pull ${res.status}`);
    const { now, changes } = (await res.json()) as { now: string; changes: RemoteChanges };

    const { entities: localBefore } = snapshot();
    const skipped = new Set<string>();
    const filterRows = <T,>(c: Collection, rows: { id: string; articleId: string; data: T | null; deleted: boolean; hasDoc?: boolean }[] = []) => {
      if (!rows.length) return rows;
      return rows.filter((r) => {
        const seenEntry = base.seen[c][r.id];
        const local = localBefore[c].get(r.id);
        if (!r.deleted && seenEntry && !local) {
          // Locally deleted since the last sync and tombstone not pushed yet: never resurrect from overlap pull.
          skipped.add(`${c}:${r.id}`);
          return false;
        }
        if (!r.deleted && local && r.data !== null) {
          if (c === "progress") {
            const localAt = (local.data as { at?: number })?.at ?? 0;
            const remoteAt = (r.data as { at?: number })?.at ?? 0;
            if (localAt > remoteAt) {
              skipped.add(`${c}:${r.id}`);
              return false;
            }
          }
          if (seenEntry && local.key !== seenEntry[0] && stableCached(r.data) === seenEntry[0]) {
            // Server echoed the pre-edit baseline row (within OVERLAP_MS) while local has an unpushed edit.
            skipped.add(`${c}:${r.id}`);
            return false;
          }
        }
        return true;
      });
    };

    const filtered: RemoteChanges = {
      articles: filterRows("articles", changes.articles),
      highlights: filterRows("highlights", changes.highlights),
      glosses: filterRows("glosses", changes.glosses),
      briefs: filterRows("briefs", changes.briefs),
      progress: filterRows("progress", changes.progress),
      vocabulary: filterRows("vocabulary", changes.vocabulary),
      learning: filterRows("learning", changes.learning),
      settings: filterRows("settings", changes.settings),
    };

    // A text replaced on another device: drop this device's cached copy so the
    // new one is fetched when it is opened (or right away, if it is open).
    for (const r of filtered.articles ?? []) {
      if (r.deleted) continue;
      const remoteDocAt = (r.data as { docAt?: number } | null)?.docAt;
      const seenDocAt = base.seen.articles[r.id]?.[3];
      const localDocAt = useStore.getState().library.find((item) => item.id === r.id)?.docAt;
      if (remoteDocAt && seenDocAt !== undefined && remoteDocAt !== seenDocAt && remoteDocAt !== localDocAt) {
        await forgetDoc(r.id);
        window.dispatchEvent(new CustomEvent("gloss:doc-updated", { detail: r.id }));
      }
    }
    // Removed on another device: its painted cover goes from this one too.
    for (const r of filtered.articles ?? []) if (r.deleted) void forgetCover(r.id);
    const changedRows = COLLECTIONS.reduce((n, c) => n + (filtered[c]?.length ?? 0), 0);
    useStore.getState().applyRemote(filtered);
    await applyRemoteLearning(filtered.vocabulary ?? [], filtered.learning ?? []);
    applyRemoteSettings(filtered.settings ?? []);

    // Record what was pulled as what the server has, read back through the same snapshot as a push.
    // Never stamp skipped rows or busy entities into base.seen, or push() would miss unpushed local changes.
    const { entities, busy } = snapshot();
    for (const c of COLLECTIONS) {
      for (const r of filtered[c] ?? []) {
        if (skipped.has(`${c}:${r.id}`) || busy.has(`${c}:${r.id}`)) continue;
        const e = entities[c].get(r.id);
        if (r.deleted) delete base.seen[c][r.id];
        else if (!e) continue;
        else if (c === "articles") {
          const data = r.data as { docAt?: number; origin?: string } | null;
          // `hasDoc`: 1 when the account already holds the text; otherwise leave undecided (0)
          // so a device that imports the file later can still upload a short text.
          const prevDoc = base.seen.articles[r.id]?.[2];
          const doc = r.hasDoc ? 1 : prevDoc === 2 ? 2 : 0;
          base.seen[c][r.id] = [e.key, e.articleId, doc, data?.docAt];
        } else {
          base.seen[c][r.id] = [e.key, e.articleId];
        }
      }
    }
    base.since = now;
    save();
    quietPolls = changedRows ? 0 : Math.min(6, quietPolls + 1);
    interval = Math.min(MAX_WATCH_MS, WATCH_MS + quietPolls * 2000);
    setSyncStatus("synced");
    } catch (error) {
      setSyncStatus("error", error instanceof Error ? error.message : "Sync failed");
      throw error;
    }
  }

  const sync = () => serial(async () => {
    setSyncStatus("syncing");
    try {
      // Vocabulary lives in its own IndexedDB store; a push must not run before it is read.
      await hydrateLearning();
      await pull();
      // Fold texts that arrived under different ids on different devices and wait
      // for copied local documents to land before pushing the duplicate deletions.
      useStore.getState().dedupeLibrary();
      await flushDocMigrations();
      await push();
      setSyncStatus("synced");
    } catch (e) {
      setSyncStatus("error", e instanceof Error ? e.message : "Sync failed");
      throw e;
    }
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => serial(push), 2000);
  };
  const unsubscribe = useStore.subscribe((st, prev) => {
    if (!st.hydrated) return;
    const settingsChanged = SYNCED_SETTING_KEYS.some((key) => st.settings[key] !== prev.settings[key]);
    if (!settingsChanged && st.library === prev.library && st.highlights === prev.highlights && st.glosses === prev.glosses && st.briefs === prev.briefs && st.progress === prev.progress) return;
    schedule();
  });
  const unsubscribeLearning = useLearning.subscribe((st, prev) => {
    if (st.ready && (st.entries !== prev.entries || st.preferences !== prev.preferences)) schedule();
  });

  const retry = () => sync();
  window.addEventListener("gloss:sync-now", retry);

  let lastPull = 0;
  let quietPolls = 0;
  let interval = WATCH_MS;
  const pullIfStale = (ms: number) => {
    if (document.visibilityState === "hidden" || Date.now() - lastPull < ms) return;
    lastPull = Date.now();
    sync();
  };
  const onVisible = () => {
    if (document.visibilityState === "hidden") serial(push);
    else pullIfStale(watchers ? Math.min(interval, 4000) : 10_000);
  };
  const onFocus = () => pullIfStale(4000);
  const onOnline = () => sync();
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", onOnline);
  const ticker = setInterval(() => watchers && pullIfStale(interval), 2000);
  poke = () => pullIfStale(2500);

  lastPull = Date.now();
  sync();

  return {
    stop() {
      stopped = true;
      setSyncStatus("off");
      unsubscribe();
      unsubscribeLearning();
      if (timer) clearTimeout(timer);
      clearInterval(ticker);
      poke = null;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("gloss:sync-now", retry);
    },
  };
}

/**
 * Fetch a text this device does not have yet from the reader's account, and
 * keep it here. Long books are not in the account, so this returns null.
 */
export async function fetchText(id: string): Promise<Article | null> {
  try {
    const res = await fetchWithTimeout(`/api/articles/${encodeURIComponent(id)}`, { headers: googleAuthHeaders() }, PULL_TIMEOUT);
    if (!res.ok) return null;
    const { doc } = (await res.json()) as { doc: Article };
    await saveDoc(doc);
    return doc;
  } catch {
    return null;
  }
}
