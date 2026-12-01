"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowUpRight, Undo2, X } from "lucide-react";
import { blockEl, selectBlock, spanIn } from "@/lib/anchor";
import { displayArticle, isHeading, readingMinutes, titleClass, type Article } from "@/lib/article";
import { ARTICLE_QUESTIONS } from "@/lib/actions";
import { SAMPLE_QUESTIONS } from "@/lib/samples";
import { fetchBrief } from "@/lib/ask";
import { indexArticle } from "@/lib/doc";
import { fetchText } from "@/lib/sync";
import { flushStorePersistence, loadDoc, useGlosses, useHighlights, useStore, type Anchor, type Highlight } from "@/lib/store";
import { applySettings } from "@/lib/settings";
import { readingScrollBehavior } from "@/lib/reading-motion";
import { isClickSuppressedByPencil, isPalmTouch } from "@/lib/pencil";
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
  const [article, setArticle] = useState<Article | null>(initial);
  const [missing, setMissing] = useState(false);
  const hydrate = useStore((s) => s.hydrate);
  // A text renamed on the shelf keeps its new name here too.
  const renamed = useStore((s) => s.library.find((x) => x.id === id)?.title);
  const shown = useMemo(() => (article ? displayArticle(renamed && renamed !== article.title ? { ...article, title: renamed } : article) : null), [article, renamed]);

  useLayoutEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
  }, [hydrate, id]);

  const hasArticle = Boolean(article);
  useEffect(() => {
    let cancelled = false;
    const show = (a: Article) => { if (cancelled) return; setArticle(a); setMissing(false); };
    if (!initial && !hasArticle) {
      // A short text is synced, so this device can still read it. A long book is
      // not in the account and falls back to the synced cards and an upload.
      void loadDoc(id).then(async (a) => {
        if (a) { show(a); return; }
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
  if (!shown)
    return (
      <main aria-busy className="mx-auto max-w-[44rem] px-6 pt-[calc(var(--topbar-h)+64px)]" style={{ animation: "fade 0.4s 0.15s var(--ease-out) both" }}>
        <div className="shimmer h-12 w-[78%] rounded-[10px]" />
        <div className="shimmer mt-4 h-12 w-[46%] rounded-[10px]" />
        <div className="shimmer mt-8 h-4 w-[60%]" />
        <div className="mt-14 space-y-3">
          {[96, 92, 98, 88, 94, 60].map((w, i) => (
            <div key={i} className="shimmer h-4" style={{ width: `${w}%`, animationDelay: `${i * 0.06}s` }} />
          ))}
        </div>
      </main>
    );
  return <ReaderInner key={id} article={shown} />;
}

const GUTTER_WIDE = 32;
const GUTTER_MID = 24;

function ReaderInner({ article }: { article: Article }) {
  const { t } = useI18n();
  const ix = useMemo(() => indexArticle(article), [article]);
  const articleId = article.id;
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

  /* ---------------- navigation ---------------- */

  const jumpToBlock = useCallback((blockId: string, opts?: { flash?: boolean; remember?: boolean }) => {
    const el = blockEl(blockId);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const away = (rect.bottom < 80 || rect.top > window.innerHeight - 80) && Math.abs(rect.top - window.innerHeight * 0.28) > window.innerHeight * 0.8;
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
    const targetY = window.innerHeight * 0.28;
    const isLong = Boolean(el.closest(".prose-read.is-long"));
    const pre = el.getBoundingClientRect().top;
    const far = Math.abs(pre - targetY) > window.innerHeight * 3;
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
  }, [setUI]);

  const continueReading = () => {
    if (!readingReturn) return;
    const point = readingReturn;
    flushSync(() => {
      setReadingReturn(null);
      setUI({ activeGloss: point.gloss && useStore.getState().glosses[articleId]?.some(g => g.id === point.gloss) ? point.gloss : null, notebookOpen: false });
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
  // Cache the ordered elements once; a toolbar click must not measure a whole book.
  const paragraphElements = useMemo(() => articleEl
    ? Array.from(articleEl.querySelectorAll<HTMLElement>('[data-block]:not([data-type=h2]):not([data-type=h3])'))
    : [], [articleEl, article.blocks]);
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
      if (pendingProgress) { setProgress(articleId, pendingProgress); pendingProgress = null; }
    };
    const measure = () => {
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
      setPastTitle(articleEl.getBoundingClientRect().top < 120);
      if (id !== currentRef.current) {
        currentRef.current = id;
        setCurrent(id);
        if (useStore.getState().focusMode && id) setUI({ cursor: id });
      }
      if (id) {
        const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 40;
        const pct = window.scrollY < 160 ? 0 : atEnd ? 1 : ((ix.order.get(id) ?? 0) + 1) / article.blocks.length;
        pendingProgress = { block: id, pct, at: Date.now() };
        if (saveT) clearTimeout(saveT);
        saveT = setTimeout(save, 800);
      }
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    const flush = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      // Cleanup may run after navigation has detached the article: use the last measured position then.
      if (articleEl.isConnected) measure();
      save(); flushStorePersistence();
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    measure();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      if (raf) cancelAnimationFrame(raf);
      save(); flushStorePersistence();
      for (const el of all) delete el.dataset.read;
    };
  }, [articleEl, articleId, setProgress, setUI, ix, article.blocks.length, focusMode]);

  // Pick up where you left off, once, after hydration.
  const resumed = useRef(false);
  useLayoutEffect(() => {
    if (!hydrated || !articleEl || resumed.current) return;
    resumed.current = true;
    // Opened from a link to one highlight (the home page's daily one): go there, not to where you left off.
    const sourceBlock = new URLSearchParams(window.location.search).get("block");
    if (sourceBlock && ix.order.has(sourceBlock)) {
      const url = new URL(window.location.href); url.searchParams.delete("block"); window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      jumpToBlock(sourceBlock, { flash: false }); return;
    }
    const hlId = new URLSearchParams(window.location.search).get("hl");
    const hl = hlId ? (useStore.getState().highlights[articleId] ?? []).find((h) => h.id === hlId) : undefined;
    if (hlId) window.history.replaceState(null, "", window.location.pathname);
    if (hl) {
      jumpToBlock(hl.anchor.start.b, { flash: false });
      setUI({ activeHighlight: hl.id });
      return;
    }
    // The newest card is the most likely place a returning reader wants to be.
    const latestCard = [
      ...glosses.map((g) => ({ createdAt: g.createdAt, block: g.anchor?.start.b ?? g.at })),
      ...highlights.filter((h) => h.note).map((h) => ({ createdAt: h.createdAt, block: h.anchor.start.b })),
    ]
      .filter((card): card is { createdAt: number; block: string } => Boolean(card.block && ix.order.has(card.block)))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (latestCard) {
      jumpToBlock(latestCard.block, { flash: false });
      const n = ix.numbers.get(latestCard.block);
      if (n) setTimeout(() => setToast((toast) => toast ?? { kind: "latest", n }), 3000);
      return;
    }

    const p = useStore.getState().progress[articleId];
    const n = p ? ix.numbers.get(p.block) : undefined;
    if (p && n && n > 2 && p.pct < 0.98) {
      jumpToBlock(p.block, { flash: false });
      setToast({ kind: "resume", n });
    } else {
      try {
        // Wide screens already carry the hint in the empty margin.
        if (!localStorage.getItem("gloss:hinted") && !window.matchMedia("(min-width: 1080px)").matches)
          setTimeout(() => setToast((t) => t ?? { kind: "hint" }), 1400);
      } catch {}
    }
  }, [hydrated, articleEl, articleId, ix, jumpToBlock, setUI, glosses, highlights]);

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

  // Clicking empty paper puts the active gloss down. Ignore palm contacts while using Apple Pencil.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (isPalmTouch(e)) return;
      const t = e.target as HTMLElement;
      if (t.closest(".gloss, [data-g], .lens, .pop, header, aside, [role=dialog], .cite, .sheet, .reading-return, .pencil-bar")) return;
      if (useStore.getState().activeGloss) setUI({ activeGloss: null });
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

  const renderedBlocks = useMemo(() => (
    article.blocks.map((b) => (
      <Block key={b.id} block={b} n={ix.numbers.get(b.id)} first={b.id === firstPara}
        marks={marksByBlock.get(b.id) ?? EMPTY} activeGloss={activeGloss} hoverGloss={hoverGloss}
        activeHighlight={activeHighlight} fresh={enteringHighlight ?? enteringGloss}
        cursor={cursor === b.id} hasAt={atBlocks.has(b.id)} onAsk={onAskBlock} />
    ))
  ), [article.blocks, ix, firstPara, marksByBlock, activeGloss, hoverGloss, activeHighlight, enteringHighlight, enteringGloss, cursor, atBlocks, onAskBlock]);

  return (
    <ReaderContext.Provider value={api}>
      <title>{`${article.title}, glossed`}</title>
      <div className={`${focusMode ? "focus-mode" : ""} ${showNumbers ? "" : "hide-nums"} ${notebookOpen ? "nb-open" : ""}`}>
        <TopBar currentN={current ? ix.numbers.get(current) ?? null : null} pastTitle={pastTitle} listenFrom={askAnchor} />

        <main className="relative z-[1] px-4 pb-[calc(env(safe-area-inset-bottom)+8rem)] pt-[calc(var(--topbar-h)+64px)] sm:px-6 sm:pb-[calc(env(safe-area-inset-bottom)+9rem)]">
          <div className="reader-grid" data-left-collapsed={!showRail}>
            <div className="rg-rail relative z-30">
              <div className="sticky top-[calc(var(--topbar-h)+28px)] flex h-[calc(100dvh-var(--topbar-h)-64px)] flex-col gap-3">{withRail && showRail && <Contents align="left" />}{withRail && showRail && <div className="min-h-0 flex-1"><Rail articleEl={articleEl} /></div>}</div>
            </div>
            <div className="rg-numgap" aria-hidden />

            <div className="min-w-0">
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

              <div ref={setArticleEl} className={`prose-read${article.blocks.length > 400 ? " is-long" : ""}`} onClick={onTextClick} onPointerOver={onTextPointerOver} onPointerLeave={(e) => e.pointerType !== "touch" && setUI({ hoverGloss: null })}>
                {renderedBlocks}
              </div>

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
            </div>

            <div className="rg-gutter" aria-hidden />
            <div className="rg-margin min-w-0">{wide && <Margin glosses={glosses} notes={notes} articleEl={articleEl} gutter={gutter} onOpenNote={openNote} />}</div>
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
        <VocabularyHighlights root={articleEl} /><WordWise root={articleEl} />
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
                window.scrollTo({ top: 0, behavior: readingScrollBehavior() });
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
                window.scrollTo({ top: 0, behavior: readingScrollBehavior() });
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

/** Under 1080px there is no margin, so the active gloss rises as a sheet. */
function GlossSheet() {
  const { ix } = useReader();
  const { t } = useI18n();
  const glosses = useGlosses(ix.article.id);
  const active = useStore((s) => s.activeGloss);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);
  const g = glosses.find((x) => x.id === active);
  if (!g || notebookOpen) return null;
  return (
    <div
      className="sheet scroll-thin fixed inset-x-0 bottom-0 z-[52] mx-auto max-h-[64dvh] max-w-[680px] overflow-y-auto rounded-t-[20px] border border-b-0 border-rule bg-raised pb-[max(12px,env(safe-area-inset-bottom))] shadow-pop"
      style={{ animation: "sheet-up 0.38s var(--ease-out)" }}
    >
      <div className="sticky top-0 z-10 flex items-center justify-center bg-raised/95 pb-1 pt-2.5 backdrop-blur">
        <span className="h-1 w-9 rounded-full bg-rule-strong" aria-hidden />
        <button type="button" aria-label={t("reader.close")} onClick={() => setUI({ activeGloss: null })} className="absolute right-3 top-2 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunk">
          <X size={16} />
        </button>
      </div>
      <div className="px-3">
        <GlossCard gloss={g} variant="sheet" active hover={false} entering={false} onActivate={() => {}} />
      </div>
    </div>
  );
}

