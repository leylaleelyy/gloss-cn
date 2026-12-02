"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore, type Anchor, type Gloss, type Highlight } from "@/lib/store";
import { GlossCard } from "./GlossCard";
import { NoteCard } from "./NoteCard";
import { useI18n } from "@/lib/ui-lang";

import { placeMargin, type MarginItem } from "@/lib/margin-layout";

/** Fast anchor top measurement using a prebuilt block map (0 document.querySelector calls per card). */
function measureAnchorRect(a: Anchor, blockMap: Map<string, HTMLElement>): DOMRect | null {
  const startBlk = blockMap.get(a.start.b);
  if (!startBlk) return null;
  if (a.start.o === 0) return startBlk.getBoundingClientRect();
  const textNodeRoot = startBlk.querySelector<HTMLElement>(".blk-text");
  if (!textNodeRoot) return startBlk.getBoundingClientRect();
  const walker = document.createTreeWalker(textNodeRoot, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let startNode: Node | null = null;
  let startOff = 0;
  let last: Node | null = null;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    const len = n.textContent?.length ?? 0;
    if (seen + len >= a.start.o) {
      startNode = n;
      startOff = a.start.o - seen;
      break;
    }
    seen += len;
    last = n;
  }
  if (!startNode) {
    if (!last) return startBlk.getBoundingClientRect();
    startNode = last;
    startOff = last.textContent?.length ?? 0;
  }
  try {
    const r = document.createRange();
    r.setStart(startNode, startOff);
    const maxLen = startNode.textContent?.length ?? 0;
    r.setEnd(startNode, Math.min(maxLen, startOff + 1));
    const rects = r.getClientRects();
    if (rects.length && rects[0].height > 0) return rects[0];
  } catch {}
  return startBlk.getBoundingClientRect();
}

const CROWD = 88;
type Layout = { tops: Record<string, number>; anchors: Record<string, number>; mini: Record<string, boolean>; height: number; hintTop: number };
const anchorGroup = (g: Gloss) => g.anchor
  ? JSON.stringify([g.anchor.start.b, g.anchor.start.o, g.anchor.end.b, g.anchor.end.o])
  : g.id;

/**
 * Glosses and the reader's own notes share the margin and one layout, so
 * neither ever covers the other.
 */
function MarginImpl({
  glosses,
  notes,
  articleEl,
  gutter,
  onOpenNote,
  windowRange,
  blockOrder,
}: {
  glosses: Gloss[];
  notes: Highlight[];
  articleEl: HTMLElement | null;
  gutter: number;
  onOpenNote: (h: Highlight) => void;
  windowRange?: { start: number; end: number };
  blockOrder?: Map<string, number>;
}) {
  const shownGlosses = useMemo(() => {
    if (!windowRange || !blockOrder) return glosses;
    return glosses.filter((g) => {
      const bid = g.anchor?.start.b ?? g.at;
      const idx = bid ? blockOrder.get(bid) : undefined;
      return idx !== undefined && idx >= windowRange.start && idx < windowRange.end;
    });
  }, [glosses, windowRange, blockOrder]);

  const shownNotes = useMemo(() => {
    if (!windowRange || !blockOrder) return notes;
    return notes.filter((h) => {
      const idx = blockOrder.get(h.anchor.start.b);
      return idx !== undefined && idx >= windowRange.start && idx < windowRange.end;
    });
  }, [notes, windowRange, blockOrder]);

  const colRef = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const activeGloss = useStore((s) => s.activeGloss);
  const activeHighlight = useStore((s) => s.activeHighlight);
  const active = activeGloss ?? (activeHighlight && shownNotes.some((h) => h.id === activeHighlight) ? activeHighlight : null);
  const hover = useStore((s) => s.hoverGloss);
  const entering = useStore((s) => s.enteringGloss);
  const enteringNote = useStore((s) => s.enteringHighlight);
  const setUI = useStore((s) => s.setUI);
  const size = useStore((s) => s.settings.size);
  const [layout, setLayout] = useState<Layout>({ tops: {}, anchors: {}, mini: {}, height: 0, hintTop: 0 });
  const raf = useRef(0);
  // Cards already shown in their place. Until then a card has no transition,
  // so on load it appears beside its passage instead of sliding down from the top.
  const placed = useRef(new Set<string>());
  useLayoutEffect(() => {
    for (const id of Object.keys(layout.tops)) placed.current.add(id);
  }, [layout]);

  const compute = useCallback(() => {
    const col = colRef.current;
    if (!col) return;
    const base = col.getBoundingClientRect().top;
    const items: MarginItem[] = [];
    const blockMap = new Map<string, HTMLElement>();
    if (articleEl && (shownGlosses.length || shownNotes.length)) {
      articleEl.querySelectorAll<HTMLElement>("[data-block]").forEach((el) => {
        if (el.dataset.block) blockMap.set(el.dataset.block, el);
      });
    }
    for (const g of shownGlosses) {
      let desired = 0;
      let anchorY = 0;
      if (g.anchor) {
        const r = measureAnchorRect(g.anchor, blockMap);
        if (!r) continue;
        desired = r.top - base - 6;
        anchorY = r.top - base + r.height / 2;
      } else if (g.at) {
        const r = blockMap.get(g.at)?.getBoundingClientRect();
        if (!r) continue;
        desired = r.top - base;
        anchorY = r.top - base + 14;
      }
      items.push({ id: g.id, desired, anchorY, h: cards.current.get(g.id)?.offsetHeight ?? 64, created: g.createdAt, mini: false, group: anchorGroup(g) });
    }
    for (const h of shownNotes) {
      const r = measureAnchorRect(h.anchor, blockMap);
      if (!r) continue;
      items.push({ id: h.id, desired: r.top - base - 6, anchorY: r.top - base + r.height / 2, h: cards.current.get(h.id)?.offsetHeight ?? 48, created: h.createdAt, mini: false, group: h.id });
    }
    items.sort((a, b) => a.desired - b.desired || a.created - b.created);
    // Crowding is read from where the passages are, not from card sizes, so it never oscillates.
    const mini: Record<string, boolean> = {};
    const isNote = new Set(shownNotes.map((h) => h.id));
    items.forEach((it, i) => {
      const near = (j: number) => j >= 0 && j < items.length && Math.abs(items[j].desired - it.desired) < CROWD;
      it.mini = it.id !== active && !isNote.has(it.id) && (near(i - 1) || near(i + 1));
      mini[it.id] = it.mini;
    });
    const tops = placeMargin(items, active);
    const anchors: Record<string, number> = {};
    let height = 0;
    for (const it of items) {
      anchors[it.id] = it.anchorY;
      height = Math.max(height, tops[it.id] + it.h);
    }
    const firstPara = articleEl?.querySelector("[data-n]")?.getBoundingClientRect();
    const hintTop = firstPara ? Math.max(0, firstPara.top - base) : 0;
    setLayout((prev) => {
      const same =
        prev.height === height &&
        Math.abs(prev.hintTop - hintTop) < 0.5 &&
        Object.keys(tops).length === Object.keys(prev.tops).length &&
        Object.entries(tops).every(([k, v]) => Math.abs((prev.tops[k] ?? -1e9) - v) < 0.5 && Math.abs((prev.anchors[k] ?? -1e9) - anchors[k]) < 0.5);
      const sameMini = Object.keys(mini).length === Object.keys(prev.mini).length && Object.entries(mini).every(([k, v]) => prev.mini[k] === v);
      return same && sameMini ? prev : { tops, anchors, mini, height, hintTop };
    });
  }, [shownGlosses, shownNotes, active, articleEl, windowRange?.start, windowRange?.end]);

  const schedule = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(compute);
  }, [compute]);

  const scheduleRef = useRef(schedule);
  scheduleRef.current = schedule;
  const roRef = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    compute();
  }, [compute, size, layout.mini]);

  // Keep a single ResizeObserver across streaming token flushes instead of tearing down and re-observing every card at 20fps.
  useEffect(() => {
    let disposed = false;
    const onResize = () => {
      if (!disposed) scheduleRef.current();
    };
    const ro = new ResizeObserver(onResize);
    roRef.current = ro;
    if (articleEl) {
      ro.observe(articleEl);
    }
    for (const el of cards.current.values()) ro.observe(el);
    window.addEventListener("resize", onResize);
    document.fonts?.ready.then(onResize).catch(() => {});
    return () => {
      disposed = true;
      ro.disconnect();
      roRef.current = null;
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(raf.current);
    };
  }, [articleEl]);

  const bindCard = useCallback((id: string) => (el: HTMLElement | null) => {
    const prev = cards.current.get(id);
    if (prev === el) return;
    if (prev) roRef.current?.unobserve(prev);
    if (el) {
      cards.current.set(id, el);
      roRef.current?.observe(el);
    } else {
      cards.current.delete(id);
    }
  }, []);

  const lead = [active, hover && hover !== active ? hover : null].filter((x): x is string => Boolean(x && layout.tops[x] !== undefined));

  return (
    <div ref={colRef} className="relative" style={{ minHeight: layout.height + 40 }}>
      {glosses.length === 0 && notes.length === 0 && <EmptyMargin top={layout.hintTop} />}

      <svg className="pointer-events-none absolute top-0 overflow-visible" style={{ left: -gutter, width: gutter, height: Math.max(1, layout.height) }} aria-hidden>
        {lead.map((id) => {
          const y0 = layout.anchors[id];
          const y1 = layout.tops[id] + 17;
          const x0 = 10;
          const x1 = gutter - 1;
          const d = `M ${x0} ${y0} C ${x0 + gutter * 0.5} ${y0}, ${x1 - gutter * 0.5} ${y1}, ${x1} ${y1}`;
          return (
            <g data-action={glosses.find(g => g.id === id)?.action} key={`${id}:${Math.round(y0)}:${Math.round(y1)}`} opacity={id === active ? 1 : 0.6}>
              <path d={d} className="leader" />
              <circle cx={x0} cy={y0} r={2.4} fill="var(--rubric)" />
            </g>
          );
        })}
      </svg>

      {shownGlosses.map((g) => (
        <GlossCard
          key={g.id}
          ref={bindCard(g.id)}
          gloss={g}
          variant="margin"
          top={layout.tops[g.id]}
          fresh={!placed.current.has(g.id)}
          active={active === g.id}
          mini={layout.mini[g.id] ?? false}
          hover={hover === g.id}
          entering={entering === g.id}
          onActivate={() => setUI({ activeGloss: g.id, activeHighlight: null })}
        />
      ))}

      {shownNotes.map((h) => (
        <NoteCard
          key={h.id}
          ref={bindCard(h.id)}
          note={h}
          top={layout.tops[h.id]}
          fresh={!placed.current.has(h.id)}
          active={active === h.id}
          entering={enteringNote === h.id}
          onActivate={() => setUI({ activeGloss: null, activeHighlight: h.id })}
          onEdit={() => onOpenNote(h)}
        />
      ))}
    </div>
  );
}

function EmptyMargin({ top }: { top: number }) {
  const { t } = useI18n();
  return (
    <div
      className="rise absolute inset-x-0 border-l-[1.5px] border-rule-strong py-1 pl-[15px] text-[13px] leading-relaxed text-ink-3"
      style={{ top, animationDelay: "500ms" }}
    >
      <p className="font-medium text-ink-2">{t("margin.emptyTitle")}</p>
      <p className="mt-1">{t("margin.emptyBody")}</p>
    </div>
  );
}

// Reading-position updates do not change this surface. Keep scroll work out of its subtree.
export const Margin = memo(MarginImpl);
