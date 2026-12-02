"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowUpRight, ChevronDown, ChevronUp, Undo2, X } from "lucide-react";
import { GlossMark } from "@/components/brand/Gloss";
import { blockEl, selectBlock, spanIn } from "@/lib/anchor";
import { displayArticle, readingMinutes, titleClass, type Article } from "@/lib/article";
import { ARTICLE_QUESTIONS } from "@/lib/actions";
import { SAMPLE_QUESTIONS } from "@/lib/samples";
import { fetchBrief } from "@/lib/ask";
import { indexArticle } from "@/lib/doc";
import { fetchText, watchReading } from "@/lib/sync";
import { flushStorePersistence, loadDoc, peekDoc, useGlosses, useHighlights, useStore, type Anchor, type Highlight } from "@/lib/store";
import { applySettings } from "@/lib/settings";
import { readingScrollBehavior } from "@/lib/reading-motion";
import { isClickSuppressedByPencil, isPalmTouch } from "@/lib/pencil";
import { expandWindowDown, expandWindowUp, initialWindow, isWindowedBook, recenterWindow, type BlockWindow } from "@/lib/windowing";
import { Block, type Mark } from "./Block";
import { Brief } from "./Brief";
import { CarefulRead } from "./CarefulRead";
import { Composer, type ComposerHandle } from "./Composer";
import { ReaderContext, useMedia, useReader, type ReaderApi } from "./context";
import { GlossCard } from "./GlossCard";
import { Lens, type OpenHighlight, type PencilSelection } from "./Lens";
import { ListenBar } from "./Listen";
import { PencilBar, PencilStroke } from "./PencilTools";
import { SignInNudge } from "@/components/account/SignInNudge";
import { Margin } from "./Margin";
import { Notebook } from "./Notebook";
import { Peek, Shortcuts, Toast } from "./Overlays";
import { Rail } from "./Rail";
import { Contents } from "./Contents";
import { TopBar } from "./TopBar";
import { WordWise } from "./WordWise";
import { VocabularyHighlights } from "./VocabularyHighlights";
import { RemoteCards } from "./RemoteCards";
import { useI18n } from "@/lib/ui-lang";

export function Reader({ id, initial }: { id: string; initial: Article | null }) {
  const { t } = useI18n();
  const [article, setArticle] = useState<Article | null>(() => initial ?? peekDoc(id));
  const [missing, setMissing] = useState(false);
  const [loadPhase, setLoadPhase] = useState<"local" | "remote">("local");
  const hydrate = useStore((s) => s.hydrate);
  const libraryItem = useStore((s) => s.library.find((x) => x.id === id));
  // A text renamed on the shelf keeps its new name here too.
  const renamed = libraryItem?.title;
  const shown = useMemo(() => (article ? displayArticle(renamed && renamed !== article.title ? { ...article, title: renamed } : article) : null), [article, renamed]);

  useLayoutEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
  }, [hydrate, id]);

  useEffect(() => watchReading(), []);

  const hasArticle = Boolean(article);
  useEffect(() => {
    let cancelled = false;
    const show = (a: Article) => { if (cancelled) return; setArticle(a); setMissing(false); };
    if (!initial && !hasArticle) {
      setLoadPhase("local");
      // A short text is synced, so this device can still read it. A long book is
      // not in the account and falls back to the synced cards and an upload.
      void loadDoc(id).then(async (a) => {
        if (a) { show(a); return; }
        if (!cancelled) setLoadPhase("remote");
        const remote = await fetchText(id);
        if (remote) show(remote);
        else if (!cancelled) setMissing(true);
      });
    }
    // A text that arrived, or was replaced, on another device while this page is open.
    const onUpdated = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) return;
      void fetchText(id).then((a) => { if (a) show(a); });
    };
    window.addEventListener("gloss:doc-updated", onUpdated);
    return () => { cancelled = true; window.removeEventListener("gloss:doc-updated", onUpdated); };
  }, [id, initial, hasArticle]);

  // The text was read again (more carefully, or a page in the background): show the new reading in
  // place. Scroll anchoring alone did not hold when a page above the reader was swapped, so the
  // first block on screen that survives the swap is kept exactly where it was.
  const keep = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const replaced = (e: Event) => {
      const next = (e as CustomEvent<Article>).detail;
      if (next?.id !== id) return;
      const survives = new Set(next.blocks.map((b) => b.id));
      const el = Array.from(document.querySelectorAll<HTMLElement>(".prose-read [data-block]")).find(
        (x) => x.getBoundingClientRect().bottom > 0 && survives.has(x.dataset.block ?? "")
      );
      keep.current = el ? { id: el.dataset.block!, top: el.getBoundingClientRect().top } : null;
      setArticle(next);
    };
    window.addEventListener("gloss:text-replaced", replaced);
    return () => window.removeEventListener("gloss:text-replaced", replaced);
  }, [id]);
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (!k) return;
    const el = document.querySelector<HTMLElement>(`.prose-read [data-block="${CSS.escape(k.id)}"]`);
    if (el) window.scrollBy({ top: el.getBoundingClientRect().top - k.top, behavior: "instant" });
  }, [article]);

  if (missing) return <RemoteCards id={id} />;
  if (!shown) {
    return (
      <main aria-busy className="relative mx-auto max-w-[44rem] px-6 pt-[calc(var(--topbar-h)+56px)]" style={{ animation: "fade 0.25s var(--ease-out) both" }}>
        <div className="reader-load-bar fixed inset-x-0 top-0 z-50 h-[2.5px] overflow-hidden bg-rule/50" aria-hidden>
          <span className="reader-load-bar-fill block h-full w-[42%] rounded-full bg-[var(--rubric)]" />
        </div>
        <div className="flex items-center gap-2.5 text-[12.5px] font-medium text-ink-3">
          <GlossMark className="size-4 animate-pulse text-[var(--rubric)]" />
          <span role="status">{loadPhase === "remote" ? t("reader.loadingRemote") : t("reader.loadingBook")}</span>
        </div>
        {libraryItem?.title ? (
          <div className="mt-5">
            <h1 className={`font-serif font-[380] tracking-[-0.022em] text-ink text-balance ${titleClass(libraryItem.title)}`}>
              {libraryItem.title}
            </h1>
            {(libraryItem.author || libraryItem.words > 0) && (
              <p className="mt-3 text-[13.5px] text-ink-3">
                {libraryItem.author && <span className="font-medium text-ink-2">{libraryItem.author}</span>}
                {libraryItem.author && libraryItem.words > 0 && <span className="mx-2 text-ink-4">{"\u00b7"}</span>}
                {libraryItem.words > 0 && t("reader.minRead", { count: readingMinutes(libraryItem.words) })}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="shimmer mt-5 h-12 w-[78%] rounded-[10px]" />
            <div className="shimmer mt-3 h-12 w-[46%] rounded-[10px]" />
            <div className="shimmer mt-6 h-4 w-[52%]" />
          </>
        )}
        <div className="mt-12 space-y-3.5 border-t border-rule pt-8">
          {[96, 92, 98, 86, 94, 62, 95, 89, 74].map((w, i) => (
            <div key={i} className="shimmer h-4" style={{ width: `${w}%`, animationDelay: `${i * 0.05}s` }} />
          ))}
        </div>
      </main>
    );
  }
  return <ReaderInner key={id} article={shown} knownWords={libraryItem?.words} />;
}

const GUTTER_WIDE = 32;
const GUTTER_MID = 24;

function initialResumeBlock(article: Article, order: Map<string, number>, articleId: string): string | null {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const sourceBlock = params.get("block");
    if (sourceBlock && order.has(sourceBlock)) return sourceBlock;
    const hlId = params.get("hl");
    if (hlId) {
      const hl = (useStore.getState().highlights[articleId] ?? []).find((h) => h.id === hlId);
      if (hl && order.has(hl.anchor.start.b)) return hl.anchor.start.b;
    }
  }
  const st = useStore.getState();
  const glosses = st.glosses[articleId] ?? [];
  const highlights = st.highlights[articleId] ?? [];
  const p = st.progress[articleId];
  const validProgress = p && order.has(p.block) && p.pct < 0.98 ? p : null;
  const latestCard = [
    ...glosses.map((g) => ({ createdAt: g.createdAt, block: g.anchor?.start.b ?? g.at })),
    ...highlights.filter((h) => h.note).map((h) => ({ createdAt: h.createdAt, block: h.anchor.start.b })),
  ]
    .filter((card): card is { createdAt: number; block: string } => Boolean(card.block && order.has(card.block)))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (validProgress && (!latestCard || validProgress.at >= latestCard.createdAt)) return validProgress.block;
  if (latestCard) return latestCard.block;
  return article.blocks[0]?.id ?? null;
}

function ReaderInner({ article, knownWords }: { article: Article; knownWords?: number }) {
  const { lang, t } = useI18n();
  const ix = useMemo(() => indexArticle(article, knownWords), [article, knownWords]);
  const articleId = article.id;
  const totalBlocks = article.blocks.length;
  const windowed = isWindowedBook(totalBlocks);
  const [win, setWin] = useState<BlockWindow>(() => {
    if (!windowed) return { start: 0, end: totalBlocks };
    const targetBlock = initialResumeBlock(article, ix.order, articleId);
    const targetIdx = targetBlock ? ix.order.get(targetBlock) ?? 0 : 0;
    return initialWindow(totalBlocks, targetIdx);
  });
  const winRef = useRef(win);
  winRef.current = win;
  const anchorKeepRef = useRef<{ id: string; top: number } | null>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  const [articleEl, setArticleEl] = useState<HTMLDivElement | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const [readingReturn, setReadingReturn] = useState<{
    blockId?: string; offset: number; scrollY: number; gloss: string | null;
  } | null>(null);
  const [peek, setPeekState] = useState<{ n: number; rect: DOMRect } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [pastTitle, setPastTitle] = useState(false);
  const [openHl, setOpenHl] = useState<OpenHighlight | null>(null);
  const [pencilSel, setPencilSel] = useState<PencilSelection | null>(null);
  const [toast, setToast] = useState<
    | null
    | { kind: "resume" | "latest"; n: number }
    | { kind: "hint" }
    | { kind: "pencil-hl"; highlight: Highlight }
    | { kind: "pencil-erase"; removed: Highlight[] }
  >(null);

  const glosses = useGlosses(articleId);
  const highlights = useHighlights(articleId);
  const remoteProgress = useStore((s) => s.progress[articleId]);
  const userScrolledRef = useRef(false);
  const suppressProgressUntilRef = useRef(0);
  const lastProgressAtRef = useRef<number>(useStore.getState().progress[articleId]?.at ?? 0);
  const activeGloss = useStore((s) => s.activeGloss);
  const hoverGloss = useStore((s) => s.hoverGloss);
  const activeHighlight = useStore((s) => s.activeHighlight);
  const enteringGloss = useStore((s) => s.enteringGloss);
  const enteringHighlight = useStore((s) => s.enteringHighlight);
  const pending = useStore((s) => s.pending);
  const cursor = useStore((s) => s.cursor);
  const focusMode = useStore((s) => s.focusMode);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const showNumbers = useStore((s) => s.settings.numbers);
  const showRail = useStore((s) => s.settings.rail);
  const hydrated = useStore((s) => s.hydrated);
  const setUI = useStore((s) => s.setUI);
  const setProgress = useStore((s) => s.setProgress);

  const wide = useMedia("(min-width: 960px) and (orientation: landscape)", true);
  const withRail = useMedia("(min-width: 1260px) and (orientation: landscape)", true);

  // Reset per-article UI when the article changes.
  useEffect(() => {
    setUI({ activeGloss: null, hoverGloss: null, activeHighlight: null, pending: null, cursor: null, notebookOpen: false });
  }, [articleId, setUI]);

  /* ---------------- on-demand windowing for thick books ---------------- */

  const captureVisibleAnchor = useCallback(() => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(".prose-read [data-block]")).find(
      (node) => node.getBoundingClientRect().bottom > 80
    );
    if (el?.dataset.block) {
      anchorKeepRef.current = { id: el.dataset.block, top: el.getBoundingClientRect().top };
    }
  }, []);

  const loadEarlier = useCallback(() => {
    if (!windowed || winRef.current.start <= 0) return;
    captureVisibleAnchor();
    setWin((prev) => expandWindowUp(prev, totalBlocks));
  }, [windowed, totalBlocks, captureVisibleAnchor]);

  const loadMore = useCallback(() => {
    if (!windowed || winRef.current.end >= totalBlocks) return;
    const next = expandWindowDown(winRef.current, totalBlocks);
    if (next.start !== winRef.current.start) captureVisibleAnchor();
    setWin(next);
  }, [windowed, totalBlocks, captureVisibleAnchor]);

  // Preserve the exact screen position of the current reading line when prepending or trimming blocks above.
  useLayoutEffect(() => {
    const keep = anchorKeepRef.current;
    anchorKeepRef.current = null;
    if (!keep) return;
    const el = blockEl(keep.id);
    if (el) {
      const delta = el.getBoundingClientRect().top - keep.top;
      if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: "instant" });
    }
  }, [win.start, win.end]);

  // Seamlessly load the next or previous chunk as the reader scrolls near either edge of the mounted window.
  // Never expand both edges at once (prevents oscillation on short-paragraph EPUBs near MAX_WINDOW).
  useEffect(() => {
    if (!windowed) return;
    const topEl = topSentinelRef.current;
    const bottomEl = bottomSentinelRef.current;
    if (!topEl && !bottomEl) return;
    const io = new IntersectionObserver(
      (entries) => {
        let hitTop = false;
        let hitBottom = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === bottomEl) hitBottom = true;
          else if (entry.target === topEl) hitTop = true;
        }
        if (hitTop && hitBottom) return;
        if (hitBottom) loadMore();
        else if (hitTop) loadEarlier();
      },
      { rootMargin: "800px 0px" }
    );
    if (topEl) io.observe(topEl);
    if (bottomEl) io.observe(bottomEl);
    return () => io.disconnect();
  }, [windowed, win.start, win.end, loadMore, loadEarlier]);

  /* ---------------- navigation ---------------- */

  const jumpToBlock = useCallback((blockId: string, opts?: { flash?: boolean; remember?: boolean; silentProgress?: boolean }) => {
    if (opts?.silentProgress) suppressProgressUntilRef.current = Date.now() + 900;
    const idx = ix.order.get(blockId);
    const outsideWindow = windowed && idx !== undefined && (idx < winRef.current.start || idx >= winRef.current.end);
    let el = blockEl(blockId);
    if (!el && !outsideWindow) return;
    const rect = el ? el.getBoundingClientRect() : null;
    const away = outsideWindow || (rect !== null && (rect.bottom < 80 || rect.top > window.innerHeight - 80) && Math.abs(rect.top - window.innerHeight * 0.28) > window.innerHeight * 0.8);
    if (opts?.remember && away) {
      const origin = Array.from(document.querySelectorAll<HTMLElement>(".prose-read [data-block]")).find(block => block.getBoundingClientRect().bottom > 100);
      const point = { blockId: origin?.dataset.block, offset: origin?.getBoundingClientRect().top ?? 0, scrollY: window.scrollY, gloss: useStore.getState().activeGloss };
      // Keep the original reading position across a chain of citation jumps.
      // Close overlays before measuring the destination, including the touch sheet.
      flushSync(() => {
        setReadingReturn(previous => previous ?? point);
        setUI({ activeGloss: null, notebookOpen: false });
        setPeekState(null);
      });
    }
    if (outsideWindow && idx !== undefined) {
      flushSync(() => {
        setWin(recenterWindow(totalBlocks, idx));
      });
      el = blockEl(blockId);
    }
    if (!el) return;
    const targetY = window.innerHeight * 0.28;
    const isLong = Boolean(el.closest(".prose-read.is-long"));
    const pre = el.getBoundingClientRect().top;
    const far = outsideWindow || Math.abs(pre - targetY) > window.innerHeight * 3;
    // Measure the neighbourhood around the destination before jumping, so distant
    // blocks in a long book already have their real heights on the first scroll.
    const pinned: HTMLElement[] = [];
    if (far && isLong) {
      let cur: Element | null = el;
      for (let i = 0; i < 18 && cur; i++, cur = cur.previousElementSibling) pinned.push(cur as HTMLElement);
      cur = el.nextElementSibling;
      for (let i = 0; i < 18 && cur; i++, cur = cur.nextElementSibling) pinned.push(cur as HTMLElement);
      for (const node of pinned) node.style.contentVisibility = "visible";
    }
    const top = el.getBoundingClientRect().top + window.scrollY - targetY;
    window.scrollTo({ top: Math.max(0, top), behavior: far ? "instant" : readingScrollBehavior() });
    if (pinned.length) {
      requestAnimationFrame(() => {
        if (!el.isConnected) return;
        const delta = el.getBoundingClientRect().top - targetY;
        if (Math.abs(delta) > 1) window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: "instant" });
        setTimeout(() => { for (const node of pinned) node.style.removeProperty("content-visibility"); }, 400);
      });
    }
    if (opts?.flash !== false) {
      el.classList.remove("is-flash");
      void el.offsetWidth;
      el.classList.add("is-flash");
      setTimeout(() => el.classList.remove("is-flash"), 1900);
    }
  }, [ix.order, setUI, totalBlocks, windowed]);

  const jumpToStart = useCallback(() => {
    if (windowed && winRef.current.start > 0) {
      flushSync(() => setWin(initialWindow(totalBlocks, 0)));
    }
    window.scrollTo({ top: 0, behavior: readingScrollBehavior() });
  }, [totalBlocks, windowed]);

  const continueReading = () => {
    if (!readingReturn) return;
    const point = readingReturn;
    const idx = point.blockId ? ix.order.get(point.blockId) : undefined;
    flushSync(() => {
      setReadingReturn(null);
      setUI({ activeGloss: point.gloss && useStore.getState().glosses[articleId]?.some(g => g.id === point.gloss) ? point.gloss : null, notebookOpen: false });
      if (windowed && idx !== undefined && (idx < winRef.current.start || idx >= winRef.current.end)) {
        setWin(recenterWindow(totalBlocks, idx));
      }
    });
    const origin = point.blockId ? blockEl(point.blockId) : null;
    const top = origin ? origin.getBoundingClientRect().top + window.scrollY - point.offset : point.scrollY;
    window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    const target = point.gloss ? Array.from(document.querySelectorAll<HTMLElement>("[data-gloss]")).find(el => el.dataset.gloss === point.gloss) : origin;
    if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
  };

  const api = useMemo<ReaderApi>(
    () => ({
      ix,
      jumpToBlock,
      jumpTo: (n, opts) => {
        const id = ix.byNumber.get(n);
        if (id) jumpToBlock(id, opts);
      },
      peek: (n, rect) => {
        if (peekTimer.current) clearTimeout(peekTimer.current);
        if (n === null || !rect) {
          setPeekState(null);
          return;
        }
        peekTimer.current = setTimeout(() => setPeekState({ n, rect }), 220);
      },
    }),
    [ix, jumpToBlock]
  );
  useEffect(() => () => { if (peekTimer.current) clearTimeout(peekTimer.current); }, []);

  /* ---------------- marks per block ---------------- */

  // Streaming answer text updates `glosses` at 20fps without changing any anchor.
  // Keep a structural key so long books do not re-render thousands of blocks on every token.
  const glossMarkKey = useMemo(
    () => glosses.map((g) => `${g.id}:${g.action}:${g.at ?? ""}:${g.anchor ? `${g.anchor.start.b}.${g.anchor.start.o}-${g.anchor.end.b}.${g.anchor.end.o}` : ""}`).join("|"),
    [glosses]
  );
  const glossRef = useRef(glosses);
  glossRef.current = glosses;

  const marksByBlock = useMemo(() => {
    const map = new Map<string, Mark[]>();
    const add = (blockId: string, m: Mark) => {
      const list = map.get(blockId) ?? [];
      list.push(m);
      map.set(blockId, list);
    };
    const place = (a: Anchor, kind: Mark["kind"], id: string, color?: string, note?: boolean) => {
      const si = ix.order.get(a.start.b) ?? 0;
      const ei = ix.order.get(a.end.b) ?? si;
      for (let i = si; i <= ei; i++) {
        const b = article.blocks[i];
        const span = spanIn(a, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
        if (span) add(b.id, { from: span[0], to: span[1], kind, id, color, ...(note && b.id === a.end.b ? { note } : {}) });
      }
    };
    for (const h of highlights) place(h.anchor, "hl", h.id, h.color, Boolean(h.note));
    for (const g of glossRef.current) if (g.anchor) place(g.anchor, "gloss", g.id, g.action === "simplify" ? "analysis" : g.action === "define" ? "dictionary" : g.action === "ask" ? "ask" : undefined);
    if (pending) place(pending, "pending", "pending");
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glossMarkKey, highlights, pending, ix, article.blocks]);

  const notes = useMemo(() => highlights.filter((h) => h.note), [highlights]);
  const openNote = useCallback((h: { id: string; anchor: Anchor }) => setOpenHl({ id: h.id, anchor: h.anchor, at: Date.now(), note: true }), []);
  const atBlocks = useMemo(() => new Set(glossRef.current.filter((g) => !g.anchor && g.at).map((g) => g.at!)), [glossMarkKey]);
  // The drop cap goes on the first real paragraph, not a one-line caption or credit.
  const firstPara = useMemo(() => article.blocks.find((b) => b.type === "p" && (ix.texts.get(b.id)?.length ?? 0) >= 180)?.id, [article.blocks, ix]);

  const onAskBlock = useCallback(
    (blockId: string) => {
      setUI({ cursor: blockId });
      selectBlock(blockId);
    },
    [setUI]
  );

  /* ---------------- reading position ---------------- */

  const currentRef = useRef<string | null>(null);
  // Cache the ordered elements for the currently mounted window.
  const paragraphElements = useMemo(() => articleEl
    ? Array.from(articleEl.querySelectorAll<HTMLElement>('[data-block]:not([data-type=h2]):not([data-type=h3])'))
    : [], [articleEl, article.blocks, win.start, win.end]);
  const askAnchor = useCallback(() => {
    let low = 0, high = paragraphElements.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (paragraphElements[mid].getBoundingClientRect().top < 72) low = mid + 1;
      else high = mid;
    }
    const el = paragraphElements[low];
    return el && el.getBoundingClientRect().top < window.innerHeight * .7 ? el.dataset.block ?? null : currentRef.current;
  }, [paragraphElements]);

  useEffect(() => {
    if (!articleEl) return;
    let raf = 0;
    let saveT: ReturnType<typeof setTimeout> | null = null;
    const all = Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
    let readCount = 0;
    let pendingProgress: { block: string; pct: number; at: number } | null = null;
    const save = () => {
      if (saveT) clearTimeout(saveT);
      saveT = null;
      if (pendingProgress) {
        lastProgressAtRef.current = pendingProgress.at;
        setProgress(articleId, pendingProgress);
        pendingProgress = null;
      }
    };
    const measure = (recordProgress: boolean) => {
      raf = 0;
      const line = window.innerHeight * 0.32;
      // Focus mode keeps the whole screen in full ink and lets a paragraph recede once it is
      // read: once its last line has scrolled up into the top fifth of the window.
      const readLine = focusMode ? window.innerHeight * 0.2 : -Infinity;
      // Blocks follow document order. Locate the reading line without measuring
      // every preceding paragraph on each scroll frame (important for full books).
      const before = (boundary: number, bottom = false) => {
        let low = 0, high = all.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          const rect = all[mid].getBoundingClientRect();
          if ((bottom ? rect.bottom : rect.top) < boundary) low = mid + 1;
          else high = mid;
        }
        return low;
      };
      const cur = all[Math.max(0, before(line) - 1)];
      const nextRead = focusMode ? before(readLine, true) : 0;
      for (let i = Math.min(readCount, nextRead); i < Math.max(readCount, nextRead); i++) {
        if (i < nextRead) all[i].dataset.read = "";
        else delete all[i].dataset.read;
      }
      readCount = nextRead;
      const id = (cur ?? all[0])?.dataset.block ?? null;
      setPastTitle(winRef.current.start > 0 || articleEl.getBoundingClientRect().top < 120);
      if (id !== currentRef.current) {
        currentRef.current = id;
        setCurrent(id);
        if (useStore.getState().focusMode && id) setUI({ cursor: id });
      }
      // Only record reading progress on genuine user scroll, never on passive mount/layout
      // or during programmatic resume jumps (otherwise opening a book resets synced progress to 0%).
      if (recordProgress && id && Date.now() >= suppressProgressUntilRef.current) {
        userScrolledRef.current = true;
        const atEnd = winRef.current.end >= article.blocks.length && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 40;
        const atStart = winRef.current.start === 0 && window.scrollY < 160;
        const pct = atStart ? 0 : atEnd ? 1 : ((ix.order.get(id) ?? 0) + 1) / article.blocks.length;
        pendingProgress = { block: id, pct, at: Date.now() };
        if (saveT) clearTimeout(saveT);
        saveT = setTimeout(save, 800);
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(() => measure(true));
    };
    const onResize = () => {
      if (!raf) raf = requestAnimationFrame(() => measure(false));
    };
    const flush = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      // Only measure before saving if the reader actually scrolled in this session.
      if (userScrolledRef.current && articleEl.isConnected) measure(true);
      save(); flushStorePersistence();
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    measure(false);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      if (raf) cancelAnimationFrame(raf);
      save(); flushStorePersistence();
      for (const el of all) delete el.dataset.read;
    };
  }, [articleEl, articleId, setProgress, setUI, ix, article.blocks.length, focusMode, win.start, win.end]);

  // Pick up where you left off, once, after hydration.
  const resumed = useRef(false);
  useLayoutEffect(() => {
    if (!hydrated || !articleEl || resumed.current) return;
    resumed.current = true;
    const resumeJump = (blockId: string) => {
      const idx = ix.order.get(blockId);
      const outside = windowed && idx !== undefined && (idx < winRef.current.start || idx >= winRef.current.end);
      if (outside) queueMicrotask(() => jumpToBlock(blockId, { flash: false, silentProgress: true }));
      else jumpToBlock(blockId, { flash: false, silentProgress: true });
    };
    // Opened from a link to one highlight (the home page's daily one): go there, not to where you left off.
    const sourceBlock = new URLSearchParams(window.location.search).get("block");
    if (sourceBlock && ix.order.has(sourceBlock)) {
      const url = new URL(window.location.href); url.searchParams.delete("block"); window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      resumeJump(sourceBlock); return;
    }
    const hlId = new URLSearchParams(window.location.search).get("hl");
    const hl = hlId ? (useStore.getState().highlights[articleId] ?? []).find((h) => h.id === hlId) : undefined;
    if (hlId) window.history.replaceState(null, "", window.location.pathname);
    if (hl) {
      resumeJump(hl.anchor.start.b);
      setUI({ activeHighlight: hl.id });
      return;
    }
    const p = useStore.getState().progress[articleId];
    if (p) lastProgressAtRef.current = Math.max(lastProgressAtRef.current, p.at);
    const validProgress = p && ix.order.has(p.block) && p.pct < 0.98 ? p : null;
    // Resume to whichever is newer: the latest reading position or the newest card.
    const latestCard = [
      ...glosses.map((g) => ({ createdAt: g.createdAt, block: g.anchor?.start.b ?? g.at })),
      ...highlights.filter((h) => h.note).map((h) => ({ createdAt: h.createdAt, block: h.anchor.start.b })),
    ]
      .filter((card): card is { createdAt: number; block: string } => Boolean(card.block && ix.order.has(card.block)))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (latestCard && (!validProgress || latestCard.createdAt > validProgress.at)) {
      resumeJump(latestCard.block);
      const n = ix.numbers.get(latestCard.block);
      if (n) setTimeout(() => setToast((toast) => toast ?? { kind: "latest", n }), 3000);
      return;
    }

    const n = validProgress ? ix.numbers.get(validProgress.block) : undefined;
    if (validProgress && n && n > 2) {
      resumeJump(validProgress.block);
      setToast({ kind: "resume", n });
    } else {
      try {
        // Wide screens already carry the hint in the empty margin.
        if (!localStorage.getItem("gloss:hinted") && !window.matchMedia("(min-width: 1080px)").matches)
          setTimeout(() => setToast((t) => t ?? { kind: "hint" }), 1400);
      } catch {}
    }
  }, [hydrated, articleEl, articleId, ix, jumpToBlock, setUI, glosses, highlights, windowed]);

  // If newer synced reading progress arrives from another device before the reader scrolls here,
  // jump cleanly to the synced position without stamping a new local timestamp back.
  useEffect(() => {
    if (!hydrated || !articleEl || !resumed.current || !remoteProgress) return;
    if (remoteProgress.at <= lastProgressAtRef.current) return;
    lastProgressAtRef.current = remoteProgress.at;
    if (userScrolledRef.current) return;
    if (!ix.order.has(remoteProgress.block) || remoteProgress.pct >= 0.98) return;
    if (remoteProgress.block === currentRef.current) return;
    jumpToBlock(remoteProgress.block, { flash: false, silentProgress: true });
    const n = ix.numbers.get(remoteProgress.block);
    if (n && n > 2) setToast({ kind: "resume", n });
  }, [hydrated, articleEl, remoteProgress, ix, jumpToBlock]);

  useEffect(() => {
    if (!toast) return;
    const ms = toast.kind === "pencil-hl" || toast.kind === "pencil-erase" ? 4200 : toast.kind === "hint" || toast.kind === "latest" ? 9000 : 6000;
    const t = setTimeout(() => setToast(null), ms);
    return () => clearTimeout(t);
  }, [toast]);

  const dismissHint = () => {
    try {
      localStorage.setItem("gloss:hinted", "1");
    } catch {}
    setToast(null);
  };

  /* ---------------- pointer: marks in the text ---------------- */

  const onTextClick = (e: React.MouseEvent) => {
    if (isClickSuppressedByPencil()) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const t = e.target as HTMLElement;
    const g = t.closest<HTMLElement>("[data-g]");
    if (g?.dataset.g) {
      const ids = g.dataset.g.split(" ");
      const next = ids.includes(activeGloss ?? "") && ids.length > 1 ? ids[(ids.indexOf(activeGloss!) + 1) % ids.length] : ids[ids.length - 1];
      setUI({ activeGloss: next, activeHighlight: null });
      return;
    }
    const h = t.closest<HTMLElement>("[data-h]");
    if (h?.dataset.h) {
      const id = h.dataset.h.split(" ").pop()!;
      const hl = highlights.find((x) => x.id === id);
      if (hl) setOpenHl({ id, anchor: hl.anchor, at: Date.now() });
    }
  };

  const onTextPointerOver = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") return;
    const g = (e.target as HTMLElement).closest<HTMLElement>("[data-g]");
    const id = g?.dataset.g?.split(" ").pop() ?? null;
    if (id !== useStore.getState().hoverGloss) setUI({ hoverGloss: id });
  };

  // Clicking empty paper puts the active gloss or note down. Ignore palm contacts while using Apple Pencil.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (isPalmTouch(e)) return;
      const t = e.target as HTMLElement;
      if (t.closest(".gloss, [data-g], [data-h], .lens, .pop, header, aside, [role=dialog], .cite, .sheet, .reading-return, .pencil-bar")) return;
      const st = useStore.getState();
      if (st.activeGloss || st.activeHighlight) setUI({ activeGloss: null, activeHighlight: null });
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [setUI]);

  /* ---------------- keyboard ---------------- */

  useEffect(() => {
    const paraIds = article.blocks.filter((b) => ix.numbers.has(b.id)).map((b) => b.id);
    const orderedGlosses = () =>
      [...useStore.getState().glosses[articleId] ?? []].sort((a, b) => {
        const pa = ix.order.get(a.anchor?.start.b ?? a.at ?? "") ?? 0;
        const pb = ix.order.get(b.anchor?.start.b ?? b.at ?? "") ?? 0;
        return pa - pb || (a.anchor?.start.o ?? 0) - (b.anchor?.start.o ?? 0);
      });

    const moveCursor = (dir: 1 | -1) => {
      const st = useStore.getState();
      const from = st.cursor ?? currentRef.current;
      let i = from ? paraIds.indexOf(from) : -1;
      if (i < 0) i = dir === 1 ? -1 : paraIds.length;
      const next = paraIds[Math.max(0, Math.min(paraIds.length - 1, i + dir))];
      setUI({ cursor: next });
      const el = blockEl(next);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.top < 90 || r.bottom > window.innerHeight - 110) jumpToBlock(next, { flash: false });
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          composerRef.current?.focus();
        }
        return;
      }
      const t = e.target;
      if (t instanceof Element && t.closest("input, textarea, select, [contenteditable]")) return;
      const sel = window.getSelection();
      const hasSel = sel && !sel.isCollapsed;
      const st = useStore.getState();
      switch (e.key) {
        case "j":
          e.preventDefault();
          moveCursor(1);
          break;
        case "k":
          e.preventDefault();
          moveCursor(-1);
          break;
        case "Enter":
          if (!hasSel && st.cursor) {
            e.preventDefault();
            selectBlock(st.cursor);
          }
          break;
        case "/":
          e.preventDefault();
          composerRef.current?.focus();
          break;
        case "b":
        case "B": {
          const b = st.briefs[articleId];
          if (!b || b.status === "error") fetchBrief(ix);
          else setUI({ briefOpen: !st.briefOpen });
          if (window.scrollY > 400) window.scrollTo({ top: 0, behavior: readingScrollBehavior() });
          break;
        }
        case "n":
          setUI({ notebookOpen: !st.notebookOpen });
          break;
        case "f":
          setUI({ focusMode: !st.focusMode, cursor: st.cursor ?? currentRef.current });
          break;
        case "?":
          setUI({ shortcutsOpen: true });
          break;
        case "[":
        case "]": {
          const list = orderedGlosses();
          if (!list.length) break;
          const i = list.findIndex((g) => g.id === st.activeGloss);
          const next = e.key === "]" ? list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)] : list[i < 0 ? list.length - 1 : Math.max(0, i - 1)];
          setUI({ activeGloss: next.id });
          const bid = next.anchor?.start.b ?? next.at;
          if (bid) jumpToBlock(bid, { flash: false });
          break;
        }
        case "Escape":
          if (st.shortcutsOpen) setUI({ shortcutsOpen: false });
          else if (st.activeGloss) setUI({ activeGloss: null });
          else if (st.activeHighlight) setUI({ activeHighlight: null });
          else if (st.notebookOpen) setUI({ notebookOpen: false });
          else if (st.focusMode) setUI({ focusMode: false });
          else if (st.cursor) setUI({ cursor: null });
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article.blocks, articleId, ix, jumpToBlock, setUI]);

  /* ---------------- layout ---------------- */

  const gutter = withRail ? GUTTER_WIDE : GUTTER_MID;

  const paraCount = ix.byNumber.size;
  // A short line above the title: where this came from.
  const kicker = article.source ? article.source.split(/,|\(/)[0].trim() : article.origin === "paste" ? "Pasted text" : undefined;

  const visibleBlocks = useMemo(
    () => (windowed ? article.blocks.slice(win.start, win.end) : article.blocks),
    [article.blocks, windowed, win.start, win.end]
  );

  const renderedBlocks = useMemo(() => (
    visibleBlocks.map((b) => (
      <Block key={b.id} block={b} n={ix.numbers.get(b.id)} first={b.id === firstPara}
        marks={marksByBlock.get(b.id) ?? EMPTY} activeGloss={activeGloss} hoverGloss={hoverGloss}
        activeHighlight={activeHighlight} fresh={enteringHighlight ?? enteringGloss}
        cursor={cursor === b.id} hasAt={atBlocks.has(b.id)} lang={lang} onAsk={onAskBlock} />
    ))
  ), [visibleBlocks, ix, firstPara, marksByBlock, activeGloss, hoverGloss, activeHighlight, enteringHighlight, enteringGloss, cursor, atBlocks, lang, onAskBlock]);

  const bookPct = windowed && current ? ((ix.order.get(current) ?? 0) + 1) / Math.max(1, totalBlocks) : null;
  const windowKey = `${win.start}:${win.end}`;
  const remainingAbove = win.start;
  const remainingBelow = Math.max(0, totalBlocks - win.end);

  return (
    <ReaderContext.Provider value={api}>
      <title>{`${article.title}, glossed`}</title>
      <div className={`${focusMode ? "focus-mode" : ""} ${showNumbers ? "" : "hide-nums"} ${notebookOpen ? "nb-open" : ""}`}>
        <TopBar currentN={current ? ix.numbers.get(current) ?? null : null} pastTitle={pastTitle} listenFrom={askAnchor} bookPct={bookPct} onTop={jumpToStart} />

        <main className="relative z-[1] px-4 pb-[calc(env(safe-area-inset-bottom)+8rem)] pt-[calc(var(--topbar-h)+64px)] sm:px-6 sm:pb-[calc(env(safe-area-inset-bottom)+9rem)]">
          <div className="reader-grid" data-left-collapsed={!showRail}>
            <div className="rg-rail relative z-30">
              <div className="sticky top-[calc(var(--topbar-h)+28px)] flex h-[calc(100dvh-var(--topbar-h)-64px)] flex-col gap-3">{withRail && showRail && <Contents align="left" />}{withRail && showRail && <div className="min-h-0 flex-1"><Rail articleEl={articleEl} windowed={windowed} currentBlock={current} /></div>}</div>
            </div>
            <div className="rg-numgap" aria-hidden />

            <div className="min-w-0">
              {win.start === 0 ? (
                <header className="mb-14">
                  {kicker && (
                    <p className="focus-hide mb-6 flex items-center gap-2 text-[13px] font-medium text-ink-3">
                      <span aria-hidden className="size-1.5 rounded-full bg-[var(--rubric)]" />
                      <span className="truncate">{kicker}</span>
                    </p>
                  )}
                  <h1 className={`font-serif font-[380] tracking-[-0.022em] text-ink text-balance [font-variation-settings:'opsz'_72] ${titleClass(article.title)}`} style={{ animationDelay: "40ms" }}>
                    {article.title}
                  </h1>
                  {article.dek && (
                    <p className="focus-hide mt-5 max-w-[38rem] text-[clamp(1.05rem,1.7vw,1.19rem)] leading-[1.55] text-ink-2 text-pretty" style={{ animationDelay: "90ms" }}>
                      {article.dek}
                    </p>
                  )}

                  {/* Byline: who and when on one line, how long underneath, the original on the right. */}
                  <div className="focus-hide mt-8 flex items-center gap-4 border-t border-rule pt-5" style={{ animationDelay: "140ms" }}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14.5px] leading-snug text-ink">
                        {article.author ? <span className="font-medium">{article.author}</span> : <span className="font-medium">{kicker ?? "Untitled source"}</span>}
                        {article.published && <span className="text-ink-3">{`  \u00b7  ${article.published}`}</span>}
                      </p>
                      <p className="mt-1 text-[13px] leading-snug text-ink-3">
                        {t("reader.minRead", { count: readingMinutes(ix.words) })} <span className="text-ink-4">{"\u00b7"}</span> {t("reader.paragraphs", { count: paraCount })}
                      </p>
                    </div>
                    {article.sourceUrl && (
                      <a
                        href={article.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-rule px-3.5 text-[13px] font-medium text-ink-2 transition-[border-color,color,transform] hover:border-rule-strong hover:text-ink active:scale-[0.97]"
                      >
                        {t("reader.original")} <ArrowUpRight size={14} strokeWidth={2} />
                      </a>
                    )}
                  </div>
                  <CarefulRead article={article} />
                  <div className="focus-hide" style={{ animationDelay: "200ms" }}>
                    <Brief />
                  </div>
                </header>
              ) : (
                <div ref={topSentinelRef} className="mb-8 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rule bg-raised/70 px-4 py-2.5 text-[12.5px] text-ink-3">
                  <button
                    type="button"
                    onClick={loadEarlier}
                    className="inline-flex min-h-9 items-center gap-1.5 font-medium text-ink-2 transition-colors hover:text-ink"
                  >
                    <ChevronUp size={15} aria-hidden />
                    {t("reader.loadEarlier", { count: remainingAbove })}
                  </button>
                  <button
                    type="button"
                    onClick={jumpToStart}
                    className="min-h-9 text-ink-3 underline decoration-rule-strong underline-offset-4 transition-colors hover:text-ink"
                  >
                    {t("reader.jumpStart")}
                  </button>
                </div>
              )}

              <div ref={setArticleEl} className={`prose-read relative${totalBlocks > 400 ? " is-long" : ""}`} onClick={onTextClick} onPointerOver={onTextPointerOver} onPointerLeave={(e) => e.pointerType !== "touch" && setUI({ hoverGloss: null })}>
                {renderedBlocks}
              </div>

              {remainingBelow > 0 ? (
                <div ref={bottomSentinelRef} className="mt-10 flex flex-col items-center gap-2 rounded-xl border border-rule bg-raised/60 px-4 py-4 text-center">
                  <button
                    type="button"
                    onClick={loadMore}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-rule bg-bg px-4 text-[13px] font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
                  >
                    <ChevronDown size={15} aria-hidden />
                    {t("reader.loadMore", { count: remainingBelow })}
                  </button>
                </div>
              ) : (
                <footer className="focus-hide mt-16 border-t border-rule pt-10 text-[13.5px] leading-relaxed text-ink-3">
                  <p aria-hidden className="mb-8 text-center font-serif text-[26px] leading-none text-[var(--rubric)]">
                    ❦
                  </p>
                  {article.source && <p>From {article.source}.</p>}
                  <p className="mt-1">
                    AI answers use the provider and model you choose in AI settings.
                  </p>
                  <div className="mt-6 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setUI({ notebookOpen: true })} className="h-9 rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink">
                      Open your notebook
                    </button>
                    <Link href="/library" className="inline-flex h-9 items-center rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink">
                      {t("reader.backToLibrary")}
                    </Link>
                  </div>
                </footer>
              )}
            </div>

            <div className="rg-gutter" aria-hidden />
            <div className="rg-margin min-w-0">{wide && <Margin glosses={glosses} notes={notes} articleEl={articleEl} gutter={gutter} onOpenNote={openNote} windowRange={windowed ? win : undefined} blockOrder={ix.order} />}</div>
          </div>
        </main>

        <Composer ref={composerRef} currentBlock={askAnchor} suggestions={SAMPLE_QUESTIONS[article.id] ?? ARTICLE_QUESTIONS} />

        {focusMode && (
          <p
            role="status"
            className="focus-hint pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom)+32px)] left-1/2 z-40 whitespace-nowrap rounded-full bg-lens px-4 py-2 text-[13px] text-lens-fg shadow-pop"
          >
            {window.matchMedia("(pointer: coarse)").matches ? "Focus mode. Scroll up for the menu." : "Focus mode. Press F or Esc to leave."}
          </p>
        )}

        <Lens rootEl={articleEl} openHighlight={openHl} pencilSelection={pencilSel} />
        <PencilStroke
          rootEl={articleEl}
          onSelect={(anchor) => setPencilSel({ anchor, at: Date.now() })}
          onHighlighted={(highlight) => setToast({ kind: "pencil-hl", highlight })}
          onErased={(removed) => setToast({ kind: "pencil-erase", removed })}
        />
        <PencilBar />
        <VocabularyHighlights root={articleEl} windowKey={windowKey} /><WordWise root={articleEl} windowKey={windowKey} />
        <ListenBar />
        <SignInNudge />
        <Notebook />
        <Peek peek={peek} />
        <Shortcuts />
        {!wide && <GlossSheet />}

        {readingReturn && <div className="reading-return fixed bottom-[calc(env(safe-area-inset-bottom)+88px)] left-1/2 z-[70] flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1 rounded-full border border-rule bg-raised p-1 shadow-pop" aria-label={t("reader.readingReturn")}>
          <button type="button" onClick={continueReading} className="inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-full px-4 text-[13px] font-medium text-ink hover:bg-sunk">
            <Undo2 size={16} aria-hidden />{t("reader.returnReading")}
          </button>
          <button type="button" aria-label={t("reader.dismissReturn")} onClick={() => setReadingReturn(null)} className="grid size-10 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunk"><X size={15} aria-hidden /></button>
        </div>}

        {toast?.kind === "resume" && (
          <Toast onClose={() => setToast(null)}>
            <span>{t("reader.resumed", { n: toast.n })}</span>
            <button
              type="button"
              onClick={() => {
                jumpToStart();
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("reader.startOver")}
            </button>
          </Toast>
        )}
        {toast?.kind === "latest" && (
          <Toast onClose={() => setToast(null)}>
            <span>{t("reader.latestCard", { n: toast.n })}</span>
            <button
              type="button"
              onClick={() => {
                jumpToStart();
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("reader.jumpStart")}
            </button>
          </Toast>
        )}
        {toast?.kind === "hint" && (
          <Toast onClose={dismissHint}>
            {window.matchMedia("(pointer: coarse)").matches ? (
              <span>{t("reader.selectHint")}</span>
            ) : (
              <span>{t("reader.selectHintDesktop")}</span>
            )}
          </Toast>
        )}
        {toast?.kind === "pencil-hl" && (
          <Toast onClose={() => setToast(null)}>
            <span>{t("pencil.highlighted")}</span>
            <button
              type="button"
              onClick={() => {
                setOpenHl({ id: toast.highlight.id, anchor: toast.highlight.anchor, at: Date.now(), note: true });
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("lens.addNote")}
            </button>
            <button
              type="button"
              onClick={() => {
                useStore.getState().removeHighlight(articleId, toast.highlight.id);
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("pencil.undo")}
            </button>
          </Toast>
        )}
        {toast?.kind === "pencil-erase" && (
          <Toast onClose={() => setToast(null)}>
            <span>{t("pencil.erased")}</span>
            <button
              type="button"
              onClick={() => {
                const add = useStore.getState().addHighlight;
                for (const h of toast.removed) add(h);
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("pencil.undo")}
            </button>
          </Toast>
        )}
      </div>
    </ReaderContext.Provider>
  );
}

const EMPTY: Mark[] = [];

/** Under 960px (or portrait tablets) there is no margin, so the active gloss rises as a sheet. */
function GlossSheet() {
  const { ix } = useReader();
  const { t } = useI18n();
  const glosses = useGlosses(ix.article.id);
  const active = useStore((s) => s.activeGloss);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);
  const [dragY, setDragY] = useState(0);
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ id: number; y: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const g = glosses.find((x) => x.id === active);
  const open = Boolean(g && !notebookOpen);
  const close = () => {
    setDragY(0);
    setUI({ activeGloss: null });
  };

  useEffect(() => {
    setDragY(0);
    dragStartRef.current = null;
    suppressClickRef.current = false;
  }, [active]);

  // Keep PencilBar / Composer tucked while the portrait sheet is open, and lift the sheet
  // above the virtual keyboard when typing a follow-up on iPad/mobile Safari.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.dataset.sheetOpen = "true";
    const viewport = window.visualViewport;
    const fit = () => {
      const sheet = sheetRef.current;
      if (!sheet || !viewport) return;
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      if (inset > 60) {
        sheet.style.bottom = `${inset}px`;
        sheet.style.maxHeight = `${Math.max(220, Math.floor(viewport.height - 56))}px`;
      } else {
        sheet.style.removeProperty("bottom");
        sheet.style.removeProperty("max-height");
      }
    };
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    window.addEventListener("resize", fit);
    return () => {
      delete root.dataset.sheetOpen;
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, [open]);

  if (!g || notebookOpen) return null;
  return (
    <>
      <div
        aria-hidden
        onClick={close}
        className="sheet-backdrop fixed inset-0 z-[51] bg-ink/15 transition-opacity"
        style={{ animation: "fade 0.2s var(--ease-out)" }}
      />
      <div
        ref={sheetRef}
        className="sheet scroll-thin fixed inset-x-0 bottom-0 z-[52] mx-auto max-h-[76dvh] max-w-[680px] overflow-y-auto rounded-t-[20px] border border-b-0 border-rule bg-raised pb-[max(12px,env(safe-area-inset-bottom))] shadow-pop"
        style={{
          animation: dragY ? "none" : "sheet-up 0.34s var(--ease-out)",
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: dragStartRef.current ? "none" : "transform 0.2s var(--ease-out)",
        }}
      >
        <div
          role="button"
          tabIndex={0}
          aria-label={t("gloss.collapseAria")}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            close();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragStartRef.current = { id: e.pointerId, y: e.clientY, moved: false };
          }}
          onPointerMove={(e) => {
            const d = dragStartRef.current;
            if (!d || d.id !== e.pointerId) return;
            const dy = Math.max(0, e.clientY - d.y);
            if (dy > 6) d.moved = true;
            setDragY(dy);
          }}
          onPointerUp={(e) => {
            const d = dragStartRef.current;
            if (!d || d.id !== e.pointerId) return;
            const dy = e.clientY - d.y;
            dragStartRef.current = null;
            if (d.moved) {
              suppressClickRef.current = true;
              if (dy > 44) close();
              else setDragY(0);
            } else {
              suppressClickRef.current = true;
              close();
            }
          }}
          onPointerCancel={() => {
            dragStartRef.current = null;
            setDragY(0);
          }}
          className="sheet-handle sticky top-0 z-10 flex min-h-[40px] cursor-pointer touch-none items-center justify-center bg-raised/95 px-12 pb-1.5 pt-2.5 backdrop-blur transition-colors hover:bg-sunk/40 active:bg-sunk/60"
        >
          <span className="h-1.5 w-11 rounded-full bg-rule-strong" aria-hidden />
          <button
            type="button"
            aria-label={t("reader.close")}
            onClick={(e) => {
              e.stopPropagation();
              close();
            }}
            className="absolute right-2.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-ink-3 hover:bg-sunk hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-3">
          <GlossCard gloss={g} variant="sheet" active hover={false} entering={false} onActivate={() => {}} />
        </div>
      </div>
    </>
  );
}

