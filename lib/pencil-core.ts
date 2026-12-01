import type { Anchor, Point } from "./store";

export type PencilMode = "select" | "highlight" | "erase";

const PALM_GEOMETRY_PX = 38;
const PALM_GRACE_MS = 380;

function cmpPoints(a: Point, b: Point, order: Map<string, number>): number {
  const d = (order.get(a.b) ?? 0) - (order.get(b.b) ?? 0);
  return d !== 0 ? d : a.o - b.o;
}

function quoteBetween(a: { start: Point; end: Point }, texts: Map<string, string>, order: Map<string, number>): string {
  const ids = [...order.keys()];
  const si = order.get(a.start.b) ?? 0;
  const ei = order.get(a.end.b) ?? si;
  const parts: string[] = [];
  for (let i = si; i <= ei; i++) {
    const id = ids[i];
    const t = texts.get(id) ?? "";
    const from = i === si ? a.start.o : 0;
    const to = i === ei ? a.end.o : t.length;
    parts.push(t.slice(from, to));
  }
  return parts.join("\n\n");
}

/**
 * Detect accidental palm contacts while writing or reading with Apple Pencil:
 * - Any touch contact while the Pencil is down/dragging
 * - Large touch contact geometry (side of hand / palm > 38px)
 * - Stray touch within 380ms of Pencil hover or stroke
 */
export function isPalmGeometryOrTiming(
  e: { pointerType?: string; width?: number; height?: number },
  now: number,
  penActive: boolean,
  lastPenAt: number
): boolean {
  if (e.pointerType !== "touch") return false;
  if (penActive) return true;
  if ((e.width ?? 0) > PALM_GEOMETRY_PX || (e.height ?? 0) > PALM_GEOMETRY_PX) return true;
  if (lastPenAt > 0 && now - lastPenAt < PALM_GRACE_MS) return true;
  return false;
}

/** Build a normalized, trimmed Anchor between any two character Points in reading order. */
export function anchorFromPoints(a: Point, b: Point, texts: Map<string, string>, order: Map<string, number>): Anchor | null {
  const [start, end] = cmpPoints(a, b, order) <= 0 ? [a, b] : [b, a];
  if (start.b === end.b && start.o === end.o) return null;
  const raw = quoteBetween({ start, end }, texts, order);
  if (!raw.trim()) return null;
  const sText = texts.get(start.b) ?? "";
  const eText = texts.get(end.b) ?? "";
  let so = start.o;
  let eo = end.o;
  while (so < sText.length && /\s/.test(sText[so]) && !(start.b === end.b && so >= eo)) so++;
  while (eo > 0 && /\s/.test(eText[eo - 1]) && !(start.b === end.b && eo <= so)) eo--;
  if (start.b === end.b && eo <= so) return null;
  return { start: { b: start.b, o: so }, end: { b: end.b, o: eo }, quote: raw.trim() };
}

/** True when two anchors overlap in reading order. */
export function anchorsOverlap(a: { start: Point; end: Point }, b: { start: Point; end: Point }, order: Map<string, number>): boolean {
  return cmpPoints(a.start, b.end, order) < 0 && cmpPoints(b.start, a.end, order) < 0;
}
