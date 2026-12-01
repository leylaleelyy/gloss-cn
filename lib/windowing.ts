/**
 * On-demand bidirectional block windowing for thick books.
 * Short/medium articles (<= LONG_BOOK_THRESHOLD blocks) mount completely.
 * Thick books mount only a window around the current reading position and
 * expand seamlessly as the reader scrolls or jumps via Contents / citations.
 */

export type BlockWindow = { start: number; end: number };

export const LONG_BOOK_THRESHOLD = 240;
export const WINDOW_BEFORE = 40;
export const WINDOW_AFTER = 120;
export const WINDOW_STEP = 100;
export const MAX_WINDOW = 680;

export function isWindowedBook(total: number): boolean {
  return total > LONG_BOOK_THRESHOLD;
}

export function initialWindow(total: number, targetIndex = 0): BlockWindow {
  if (total <= 0) return { start: 0, end: 0 };
  if (!isWindowedBook(total)) return { start: 0, end: total };
  const clamped = Math.max(0, Math.min(total - 1, targetIndex));
  const start = Math.max(0, clamped - WINDOW_BEFORE);
  const end = Math.min(total, Math.max(start + WINDOW_BEFORE + WINDOW_AFTER, clamped + WINDOW_AFTER));
  return { start, end };
}

export function recenterWindow(total: number, targetIndex: number): BlockWindow {
  return initialWindow(total, targetIndex);
}

export function expandWindowDown(win: BlockWindow, total: number): BlockWindow {
  if (win.end >= total) return win;
  const end = Math.min(total, win.end + WINDOW_STEP);
  const start = end - win.start > MAX_WINDOW ? Math.max(0, end - MAX_WINDOW) : win.start;
  return { start, end };
}

export function expandWindowUp(win: BlockWindow, total: number): BlockWindow {
  if (win.start <= 0) return win;
  const start = Math.max(0, win.start - WINDOW_STEP);
  const end = win.end - start > MAX_WINDOW ? Math.min(total, start + MAX_WINDOW) : win.end;
  return { start, end };
}
