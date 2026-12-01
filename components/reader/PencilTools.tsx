"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Eraser, Highlighter, PenTool } from "lucide-react";
import { anchorToRange } from "@/lib/anchor";
import {
  anchorFromPoints,
  anchorsOverlap,
  caretPointAt,
  isStylusTouchEvent,
  notePencilActivity,
  notePencilStrokeEnd,
  usePencil,
  type PencilMode,
} from "@/lib/pencil";
import { MARKERS, type Marker } from "@/lib/settings";
import { uid, useStore, type Anchor, type Highlight, type Point } from "@/lib/store";
import { useI18n } from "@/lib/ui-lang";
import { useReader } from "./context";

const DRAG_THRESHOLD_PX = 6;

const MARKER_VAR: Record<Marker, string> = {
  yellow: "var(--mk-yellow)",
  green: "var(--mk-green)",
  blue: "var(--mk-blue)",
  pink: "var(--mk-pink)",
};

/**
 * Direct Apple Pencil interaction over `.prose-read`:
 * - Distinguishes `pointerType === "pen"` (Pencil) from `"touch"` (finger scrolling stays native)
 * - Cancels Safari stylus scroll via `touchType === "stylus"` on `touchmove`
 * - Renders a zero-rerender 60-120fps stroke preview over the text while dragging
 * - Commits Select (opens Lens beside the passage), Instant Highlight, or Erase on lift
 */
export function PencilStroke({
  rootEl,
  onSelect,
  onHighlighted,
  onErased,
}: {
  rootEl: HTMLElement | null;
  onSelect: (anchor: Anchor) => void;
  onHighlighted: (highlight: Highlight) => void;
  onErased: (removed: Highlight[]) => void;
}) {
  const { ix } = useReader();
  const layerRef = useRef<HTMLDivElement>(null);
  const callbacksRef = useRef({ onSelect, onHighlighted, onErased });
  callbacksRef.current = { onSelect, onHighlighted, onErased };

  // Detect Apple Pencil anywhere on the page (hover or touch) and update palm-rejection timestamps.
  useEffect(() => {
    const onPenEvent = (e: PointerEvent) => {
      if (e.pointerType !== "pen") return;
      if (e.type === "pointerdown") notePencilActivity(true);
      else if (e.type === "pointerup" || e.type === "pointercancel") notePencilActivity(false);
      else notePencilActivity();
    };
    window.addEventListener("pointerdown", onPenEvent, { passive: true, capture: true });
    window.addEventListener("pointermove", onPenEvent, { passive: true, capture: true });
    window.addEventListener("pointerup", onPenEvent, { passive: true, capture: true });
    window.addEventListener("pointercancel", onPenEvent, { passive: true, capture: true });
    return () => {
      window.removeEventListener("pointerdown", onPenEvent, { capture: true });
      window.removeEventListener("pointermove", onPenEvent, { capture: true });
      window.removeEventListener("pointerup", onPenEvent, { capture: true });
      window.removeEventListener("pointercancel", onPenEvent, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (!rootEl) return;
    let activePointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startPt: Point | null = null;
    let currentAnchor: Anchor | null = null;
    let dragged = false;
    let startTarget: Element | null = null;
    let raf = 0;
    let lastClientX = 0;
    let lastClientY = 0;
    let stylusTouchStart: { x: number; y: number } | null = null;
    let blurAfterStroke: HTMLElement | null = null;

    const clearPreview = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (layerRef.current) layerRef.current.replaceChildren();
    };

    const paintPreview = (anchor: Anchor | null, mode: PencilMode, marker: Marker) => {
      const layer = layerRef.current;
      if (!layer) return;
      if (!anchor) {
        layer.replaceChildren();
        return;
      }
      const range = anchorToRange(anchor);
      if (!range) return;
      // Measure relative to rootEl so preview rects stay pixel-locked to the text even
      // when iPadOS Safari shifts visualViewport while a keyboard / input is open.
      const base = rootEl.getBoundingClientRect();
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
      const frag = document.createDocumentFragment();
      const fill =
        mode === "highlight"
          ? `color-mix(in oklab, ${MARKER_VAR[marker]} var(--hl-a, 46%), transparent)`
          : mode === "erase"
            ? "color-mix(in oklab, var(--rubric) 22%, transparent)"
            : "var(--selection)";
      for (const r of rects) {
        const div = document.createElement("div");
        div.className = mode === "erase" ? "pencil-stroke-rect is-erase" : "pencil-stroke-rect";
        div.style.left = `${r.left - base.left}px`;
        div.style.top = `${r.top - base.top}px`;
        div.style.width = `${r.width}px`;
        div.style.height = `${r.height}px`;
        div.style.background = fill;
        frag.appendChild(div);
      }
      layer.replaceChildren(frag);
    };

    const activeInputOutsideProse = (): HTMLElement | null => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      if (rootEl.contains(el)) return null;
      return el.matches("input, textarea, [contenteditable]") ? el : null;
    };

    const reset = () => {
      activePointerId = null;
      startPt = null;
      currentAnchor = null;
      dragged = false;
      startTarget = null;
      stylusTouchStart = null;
      clearPreview();
      usePencil.getState().setDragging(false);
    };

    // Safari iPadOS: only prevent scroll for Apple Pencil (`touchType === "stylus"`).
    // Finger touches (`touchType === "direct"`) are never prevented so scrolling stays 100% native.
    // Also prevent default on stylus touchstart when an external input (Composer) is focused so
    // iPadOS does not collapse the keyboard and shift the page mid-stroke.
    const onTouchStart = (e: TouchEvent) => {
      if (!isStylusTouchEvent(e)) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest(".blk-text") || target.closest("a, button, input, textarea, [contenteditable]")) return;
      stylusTouchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (activeInputOutsideProse()) e.preventDefault();
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!stylusTouchStart || !isStylusTouchEvent(e)) return;
      const dx = e.touches[0].clientX - stylusTouchStart.x;
      const dy = e.touches[0].clientY - stylusTouchStart.y;
      if (Math.hypot(dx, dy) >= 3) {
        e.preventDefault();
      }
    };

    const onTouchEnd = () => {
      stylusTouchStart = null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "pen" || e.button > 0) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest(".blk-text") || target.closest("a, button, input, textarea, [contenteditable]")) return;
      // Keep an active bottom input from collapsing the keyboard mid-stroke (which shifts text under the Pencil).
      const focusedInput = activeInputOutsideProse();
      if (focusedInput) {
        e.preventDefault();
        blurAfterStroke = focusedInput;
      } else {
        blurAfterStroke = null;
      }
      const pt = caretPointAt(e.clientX, e.clientY, rootEl, ix.texts);
      if (!pt) return;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      startPt = pt;
      currentAnchor = null;
      dragged = false;
      startTarget = target;
      notePencilActivity(true);
    };

    const updateStroke = () => {
      raf = 0;
      if (activePointerId === null || !startPt) return;
      const pt = caretPointAt(lastClientX, lastClientY, rootEl, ix.texts);
      if (!pt) return;
      currentAnchor = anchorFromPoints(startPt, pt, ix.texts, ix.order);
      paintPreview(currentAnchor, usePencil.getState().mode, useStore.getState().settings.marker);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (activePointerId === null || e.pointerId !== activePointerId || e.pointerType !== "pen") return;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      if (!dragged) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragged = true;
        usePencil.getState().setDragging(true);
        // Prevent any stray native selection handles from fighting our Pencil stroke.
        window.getSelection()?.removeAllRanges();
      }
      if (!raf) raf = requestAnimationFrame(updateStroke);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      const mode = usePencil.getState().mode;
      const wasDragged = dragged;
      const targetEl = startTarget;
      let anchor = currentAnchor;
      if (wasDragged && startPt) {
        const endPt = caretPointAt(e.clientX, e.clientY, rootEl, ix.texts);
        if (endPt) anchor = anchorFromPoints(startPt, endPt, ix.texts, ix.order) ?? anchor;
      }
      const toBlur = blurAfterStroke;
      blurAfterStroke = null;
      reset();
      if (toBlur && toBlur.isConnected) toBlur.blur();

      if (!wasDragged) {
        // In Eraser mode, even a single tap on a highlight erases it cleanly.
        if (mode === "erase" && targetEl) {
          const hlEl = targetEl.closest<HTMLElement>("[data-h]");
          const hlId = hlEl?.dataset.h?.split(" ").pop();
          if (hlId) {
            const st = useStore.getState();
            const existing = (st.highlights[ix.article.id] ?? []).find((h) => h.id === hlId);
            if (existing) {
              notePencilStrokeEnd();
              st.removeHighlight(ix.article.id, existing.id);
              callbacksRef.current.onErased([existing]);
            }
          }
        }
        return;
      }

      notePencilStrokeEnd();
      window.getSelection()?.removeAllRanges();
      if (!anchor) return;

      if (mode === "select") {
        callbacksRef.current.onSelect(anchor);
      } else if (mode === "highlight") {
        const st = useStore.getState();
        const created: Highlight = {
          id: uid(),
          articleId: ix.article.id,
          anchor,
          createdAt: Date.now(),
          color: st.settings.marker,
        };
        st.addHighlight(created);
        callbacksRef.current.onHighlighted(created);
      } else if (mode === "erase") {
        const st = useStore.getState();
        const existing = st.highlights[ix.article.id] ?? [];
        const overlapping = existing.filter((h) => anchorsOverlap(anchor!, h.anchor, ix.order));
        if (overlapping.length) {
          for (const h of overlapping) st.removeHighlight(ix.article.id, h.id);
          callbacksRef.current.onErased(overlapping);
        }
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (activePointerId !== null && e.pointerId === activePointerId) {
        notePencilActivity(false);
        blurAfterStroke = null;
        reset();
      }
    };

    rootEl.addEventListener("touchstart", onTouchStart, { passive: false });
    rootEl.addEventListener("touchmove", onTouchMove, { passive: false });
    rootEl.addEventListener("touchend", onTouchEnd, { passive: true });
    rootEl.addEventListener("touchcancel", onTouchEnd, { passive: true });
    rootEl.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    return () => {
      rootEl.removeEventListener("touchstart", onTouchStart);
      rootEl.removeEventListener("touchmove", onTouchMove);
      rootEl.removeEventListener("touchend", onTouchEnd);
      rootEl.removeEventListener("touchcancel", onTouchEnd);
      rootEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      blurAfterStroke = null;
      reset();
    };
  }, [rootEl, ix]);

  if (!rootEl) return null;
  return createPortal(
    <div ref={layerRef} className="pencil-stroke-layer pointer-events-none absolute inset-0 z-[5]" aria-hidden />,
    rootEl
  );
}

/**
 * Floating Apple Pencil tool pill. Appears automatically once an Apple Pencil
 * is used on the page, keeping Select / Instant Highlighter / Eraser and marker
 * inks one tap away without cluttering desktop or finger-only sessions.
 */
export function PencilBar() {
  const { t } = useI18n();
  const detected = usePencil((s) => s.detected);
  const mode = usePencil((s) => s.mode);
  const collapsed = usePencil((s) => s.collapsed);
  const setMode = usePencil((s) => s.setMode);
  const setCollapsed = usePencil((s) => s.setCollapsed);
  const marker = useStore((s) => s.settings.marker);
  const setSettings = useStore((s) => s.setSettings);

  useEffect(() => {
    const root = document.documentElement;
    if (!detected) {
      delete root.dataset.pencilBar;
      return;
    }
    root.dataset.pencilBar = collapsed ? "mini" : "open";
    return () => {
      delete root.dataset.pencilBar;
    };
  }, [detected, collapsed]);

  if (!detected) return null;

  const markerColor = MARKERS.find((m) => m.key === marker)?.color ?? "#f2c438";
  const ModeIcon = mode === "highlight" ? Highlighter : mode === "erase" ? Eraser : PenTool;

  if (collapsed) {
    return (
      <div className="pencil-bar fixed bottom-[calc(env(safe-area-inset-bottom)+94px)] right-4 z-[35] sm:right-6">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label={t("pencil.expand")}
          data-tip={t("pencil.title")}
          className="relative grid size-11 place-items-center rounded-full border border-rule bg-raised/95 text-ink shadow-pop backdrop-blur-md transition-transform active:scale-95"
        >
          <ModeIcon size={18} strokeWidth={1.9} />
          {mode === "highlight" && (
            <span
              aria-hidden
              className="absolute bottom-2 right-2 size-2 rounded-full ring-2 ring-[var(--bg-raised)]"
              style={{ background: markerColor }}
            />
          )}
        </button>
      </div>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label={t("pencil.title")}
      className="pencil-bar fixed bottom-[calc(env(safe-area-inset-bottom)+94px)] left-1/2 z-[35] flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1 rounded-[16px] border border-rule bg-raised/95 p-1 shadow-pop backdrop-blur-md"
      style={{ animation: "rise 0.28s var(--ease-out) both" }}
    >
      <PencilBtn
        active={mode === "select"}
        label={t("pencil.select")}
        tip={t("pencil.selectHint")}
        onClick={() => setMode("select")}
      >
        <PenTool size={16} strokeWidth={1.9} aria-hidden />
        <span className="hidden sm:inline">{t("pencil.select")}</span>
      </PencilBtn>
      <PencilBtn
        active={mode === "highlight"}
        label={t("pencil.highlight")}
        tip={t("pencil.highlightHint")}
        onClick={() => setMode("highlight")}
      >
        <span className="relative inline-flex">
          <Highlighter size={16} strokeWidth={1.9} aria-hidden />
          <span
            aria-hidden
            className="absolute -bottom-[2px] -right-[2px] size-[7px] rounded-full ring-[1.5px] ring-[var(--bg-raised)]"
            style={{ background: markerColor }}
          />
        </span>
        <span className="hidden sm:inline">{t("pencil.highlight")}</span>
      </PencilBtn>
      <PencilBtn
        active={mode === "erase"}
        label={t("pencil.erase")}
        tip={t("pencil.eraseHint")}
        onClick={() => setMode("erase")}
      >
        <Eraser size={16} strokeWidth={1.9} aria-hidden />
        <span className="hidden sm:inline">{t("pencil.erase")}</span>
      </PencilBtn>

      {mode === "highlight" && (
        <>
          <span aria-hidden className="mx-0.5 h-5 w-px bg-rule" />
          <div className="flex items-center gap-1.5 px-1.5" role="radiogroup" aria-label={t("settings.highlighter")}>
            {MARKERS.map((m) => (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={marker === m.key}
                aria-label={t("lens.highlightIn", { color: m.label })}
                data-tip={m.label}
                onClick={() => setSettings({ marker: m.key })}
                className="grid size-8 place-items-center rounded-full transition-transform active:scale-90"
              >
                <span
                  className={`size-4 rounded-full transition-shadow ${
                    marker === m.key ? "shadow-[0_0_0_2px_var(--bg-raised),0_0_0_3.5px_var(--ink)]" : ""
                  }`}
                  style={{ background: m.color }}
                />
              </button>
            ))}
          </div>
        </>
      )}

      <span aria-hidden className="mx-0.5 h-5 w-px bg-rule" />
      <button
        type="button"
        aria-label={t("pencil.collapse")}
        data-tip={t("pencil.collapse")}
        onClick={() => setCollapsed(true)}
        className="grid size-9 place-items-center rounded-[10px] text-ink-3 transition-colors hover:bg-sunk hover:text-ink"
      >
        <ChevronDown size={15} />
      </button>
    </div>
  );
}

function PencilBtn({
  active,
  label,
  tip,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  tip: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      data-tip={label}
      data-tip-hint={tip}
      onClick={onClick}
      className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-[11px] px-2.5 text-[12.5px] font-medium transition-colors ${
        active ? "bg-rubric-wash text-rubric-text" : "text-ink-2 hover:bg-sunk hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
