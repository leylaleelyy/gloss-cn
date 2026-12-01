"use client";

import { create } from "zustand";
import { anchorFromPoints, anchorsOverlap, isPalmGeometryOrTiming, type PencilMode } from "./pencil-core";
import type { Point } from "./store";

export { anchorFromPoints, anchorsOverlap, type PencilMode };

const MODE_KEY = "gloss:pencil-mode";

function readSavedMode(): PencilMode {
  if (typeof window === "undefined") return "select";
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === "select" || v === "highlight" || v === "erase") return v;
  } catch {}
  return "select";
}

type PencilState = {
  /** Becomes true as soon as an Apple Pencil / stylus pointer event is observed. */
  detected: boolean;
  mode: PencilMode;
  collapsed: boolean;
  /** True while a Pencil stroke is actively dragging across the page. */
  dragging: boolean;
  setDetected: () => void;
  setMode: (mode: PencilMode) => void;
  setCollapsed: (collapsed: boolean) => void;
  setDragging: (dragging: boolean) => void;
};

export const usePencil = create<PencilState>((set) => ({
  detected: false,
  mode: "select",
  collapsed: false,
  dragging: false,
  setDetected: () =>
    set((st) => {
      if (st.detected) return st;
      if (typeof document !== "undefined") document.documentElement.dataset.pencil = "true";
      return { detected: true, mode: readSavedMode() };
    }),
  setMode: (mode) => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {}
    set({ mode });
  },
  setCollapsed: (collapsed) => set({ collapsed }),
  setDragging: (dragging) => set({ dragging }),
}));

/** Track recent Pencil activity for palm rejection without forcing React re-renders. */
let lastPenAt = 0;
let penDown = false;
let suppressClickUntil = 0;

export function notePencilActivity(active?: boolean, now = Date.now()) {
  lastPenAt = now;
  if (active !== undefined) penDown = active;
  if (!usePencil.getState().detected) usePencil.getState().setDetected();
}

export function notePencilStrokeEnd(now = Date.now()) {
  lastPenAt = now;
  penDown = false;
  suppressClickUntil = now + 260;
}

export function isClickSuppressedByPencil(now = Date.now()): boolean {
  return now < suppressClickUntil;
}

export function isPalmTouch(
  e: { pointerType?: string; width?: number; height?: number },
  now = Date.now(),
  opts?: { penActive?: boolean; lastPen?: number }
): boolean {
  return isPalmGeometryOrTiming(e, now, opts?.penActive ?? penDown, opts?.lastPen ?? lastPenAt);
}

/** Check whether a WebKit TouchEvent comes from Apple Pencil (`touchType === "stylus"`). */
export function isStylusTouchEvent(e: TouchEvent): boolean {
  if (e.touches.length !== 1) return false;
  return (e.touches[0] as Touch & { touchType?: string }).touchType === "stylus";
}

function offsetWithin(el: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.selectNodeContents(el);
  try {
    r.setEnd(node, offset);
  } catch {
    return 0;
  }
  return r.toString().length;
}

type CaretPosition = { offsetNode: Node; offset: number };
type DocWithCaret = Document & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

function rawCaretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as DocWithCaret;
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

function caretDistanceY(hit: { node: Node; offset: number }, y: number): number {
  try {
    const r = document.createRange();
    const len = hit.node.nodeType === 3 ? (hit.node.textContent?.length ?? 0) : hit.node.childNodes.length;
    const o = Math.max(0, Math.min(len, hit.offset));
    r.setStart(hit.node, o);
    r.setEnd(hit.node, Math.min(len, o + (hit.node.nodeType === 3 ? 1 : 0)));
    const rect = r.getBoundingClientRect();
    if (rect.height > 0) {
      if (y >= rect.top - 4 && y <= rect.bottom + 4) return 0;
      return Math.min(Math.abs(y - rect.top), Math.abs(y - rect.bottom));
    }
  } catch {}
  return Infinity;
}

function resolveHitToPoint(hit: { node: Node; offset: number } | null, x: number, root: HTMLElement, texts: Map<string, string>): Point | null {
  if (!hit) return null;
  const el = hit.node.nodeType === 1 ? (hit.node as Element) : hit.node.parentElement;
  const blk = el?.closest<HTMLElement>("[data-block]");
  if (!blk || !root.contains(blk)) return null;
  const id = blk.dataset.block;
  const textWrap = blk.querySelector<HTMLElement>(".blk-text");
  if (!id || !textWrap) return null;
  if (textWrap.contains(hit.node)) {
    return { b: id, o: offsetWithin(textWrap, hit.node, hit.offset) };
  }
  const rect = textWrap.getBoundingClientRect();
  const len = texts.get(id)?.length ?? (textWrap.textContent ?? "").length;
  return { b: id, o: x <= rect.left + rect.width / 2 ? 0 : len };
}

/** Resolve screen coordinates (x, y) to a character Point inside `.prose-read`, resilient to iPadOS visualViewport keyboard offsets. */
export function caretPointAt(x: number, y: number, root: HTMLElement, texts: Map<string, string>): Point | null {
  let bestHit = rawCaretAt(x, y);
  let bestDist = bestHit ? caretDistanceY(bestHit, y) : Infinity;

  // On iPadOS Safari when a keyboard/input is active, visualViewport.offsetTop/Left may be non-zero.
  // Verify the hit's actual glyph rect against y and probe shifted coordinates if misaligned.
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  if (bestDist > 24 && vv && (Math.abs(vv.offsetTop) > 1 || Math.abs(vv.offsetLeft) > 1)) {
    for (const [cx, cy] of [
      [x - vv.offsetLeft, y - vv.offsetTop],
      [x + vv.offsetLeft, y + vv.offsetTop],
    ]) {
      const candidate = rawCaretAt(cx, cy);
      if (!candidate) continue;
      const dist = caretDistanceY(candidate, y);
      if (dist < bestDist) {
        bestHit = candidate;
        bestDist = dist;
      }
    }
  }

  const direct = resolveHitToPoint(bestHit, x, root, texts);
  if (direct) return direct;

  // If the Pencil drifts slightly left/right into the margin beside a line, probe inward once.
  const rootRect = root.getBoundingClientRect();
  if (y >= rootRect.top && y <= rootRect.bottom && (x < rootRect.left || x > rootRect.right)) {
    const clampedX = Math.max(rootRect.left + 8, Math.min(rootRect.right - 8, x));
    if (Math.abs(clampedX - x) <= 48) {
      const retry = rawCaretAt(clampedX, y);
      const pt = resolveHitToPoint(retry, clampedX, root, texts);
      if (pt) return pt;
    }
  }
  return null;
}
