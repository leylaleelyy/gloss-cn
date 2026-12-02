"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useGlosses, useHighlights, useStore } from "@/lib/store";
import { useReader } from "./context";
import { readingScrollBehavior } from "@/lib/reading-motion";
import { useI18n } from "@/lib/ui-lang";

type Geo = {
  docTop: number;
  docH: number;
  blocks: { id: string; top: number; h: number; heading: boolean; fill: number }[];
  tops: Map<string, number>;
};

/**
 * A minimap of the whole text. Paragraphs are bars, your highlights are
 * yellow, glosses are vermilion dots, and the brief's sections are ticks.
 * Click or drag anywhere to travel.
 */
function RailImpl({ articleEl, windowed = false, currentBlock = null }: { articleEl: HTMLElement | null; windowed?: boolean; currentBlock?: string | null }) {
  const { ix, jumpToBlock } = useReader();
  const { t } = useI18n();
  const glosses = useGlosses(ix.article.id);
  const highlights = useHighlights(ix.article.id);
  const brief = useStore((s) => s.briefs[ix.article.id]);
  const size = useStore((s) => s.settings.size);
  const railRef = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [railH, setRailH] = useState(0);
  const viewportRef = useRef<HTMLSpanElement>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const drag = useRef(false);

  const measure = useCallback(() => {
    if (!railRef.current) return;
    if (windowed) {
      const total = ix.article.blocks.length;
      const stride = Math.max(1, Math.ceil(total / 240));
      const blocks: Geo["blocks"] = [];
      for (let i = 0; i < total; i += stride) {
        const b = ix.article.blocks[i];
        const len = (ix.texts.get(b.id) ?? "").length;
        blocks.push({
          id: b.id,
          top: i,
          h: Math.max(1, stride),
          heading: b.type === "h2" || b.type === "h3",
          fill: Math.min(1, 0.45 + len / 1400),
        });
      }
      setGeo({ docTop: 0, docH: Math.max(1, total), blocks, tops: new Map() });
      setRailH(railRef.current.clientHeight);
      return;
    }
    if (!articleEl) return;
    const r = articleEl.getBoundingClientRect();
    const docTop = r.top + window.scrollY;
    const all = Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
    // More bars than screen pixels add DOM/layout work without adding detail.
    const stride = Math.max(1, Math.ceil(all.length / 220));
    const tops = new Map<string, number>();
    const blocks: Geo["blocks"] = [];
    for (let index = 0; index < all.length; index++) {
      const el = all[index];
      const id = el.dataset.block!;
      const sampled = index % stride === 0 || index === all.length - 1;
      if (!sampled) continue;
      const br = el.getBoundingClientRect();
      const top = br.top - r.top;
      tops.set(id, top);
      const len = (ix.texts.get(id) ?? "").length;
      blocks.push({
        id,
        top,
        h: br.height,
        heading: el.dataset.type === "h2" || el.dataset.type === "h3",
        fill: Math.min(1, 0.45 + len / 1400),
      });
    }
    setGeo({ docTop, docH: r.height, blocks, tops });
    setRailH(railRef.current.clientHeight);
  }, [articleEl, windowed, ix]);

  useEffect(() => {
    let frame = 0, disposed = false;
    const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(() => { frame = 0; measure(); }); };
    schedule();
    const ro = new ResizeObserver(schedule);
    if (!windowed && articleEl) {
      ro.observe(articleEl);
    }
    if (railRef.current) ro.observe(railRef.current);
    document.fonts?.ready.then(schedule).catch(() => {});
    return () => { disposed = true; ro.disconnect(); cancelAnimationFrame(frame); };
  }, [measure, articleEl, size, windowed]);

  useEffect(() => {
    if (!geo) return;
    if (windowed) {
      const idx = currentBlock ? ix.order.get(currentBlock) ?? 0 : 0;
      const ratio = idx / Math.max(1, ix.article.blocks.length - 1);
      const y = Math.max(0, Math.min(railH - 18, ratio * Math.max(0, railH - 18)));
      if (viewportRef.current) {
        viewportRef.current.style.transform = `translateY(${y}px)`;
        viewportRef.current.style.height = "18px";
      }
      railRef.current?.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
      return;
    }
    let frame = 0;
    const paint = () => {
      frame = 0;
      const k = railH / geo.docH;
      const top = window.scrollY - geo.docTop;
      const y = Math.max(0, Math.min(railH - 14, top * k));
      if (viewportRef.current) {
        viewportRef.current.style.transform = `translateY(${y}px)`;
        viewportRef.current.style.height = `${Math.max(14, Math.min(railH - y, window.innerHeight * k))}px`;
      }
      railRef.current?.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(1, (top + window.innerHeight * 0.3) / geo.docH)) * 100)));
    };
    const on = () => { if (!frame) frame = requestAnimationFrame(paint); };
    paint();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, [geo, railH, windowed, currentBlock, ix]);

  if (!geo || geo.docH <= 0) return <div ref={railRef} className="h-full" />;
  const k = railH / geo.docH;
  const posOf = (blockId: string) => {
    if (windowed) {
      const idx = ix.order.get(blockId);
      return idx !== undefined ? idx * k : null;
    }
    const exact = geo.tops.get(blockId);
    if (exact !== undefined) return exact * k;
    const idx = ix.order.get(blockId);
    if (idx === undefined) return null;
    return (idx / Math.max(1, ix.article.blocks.length - 1)) * railH;
  };

  const travel = (clientY: number) => {
    const rr = railRef.current?.getBoundingClientRect();
    if (!rr) return;
    const y = Math.max(0, Math.min(railH, clientY - rr.top));
    if (windowed) {
      const idx = Math.max(0, Math.min(ix.article.blocks.length - 1, Math.floor((y / Math.max(1, railH)) * ix.article.blocks.length)));
      const target = ix.article.blocks[idx];
      if (target) jumpToBlock(target.id, { flash: false });
      return;
    }
    window.scrollTo({ top: geo.docTop + y / k - window.innerHeight * 0.3, behavior: drag.current ? "instant" : readingScrollBehavior() });
  };

  const sections = brief?.status === "ready" ? brief.data.sections : [];
  const hoverSection = (() => {
    if (hoverY === null || !sections.length) return null;
    let found: { title: string; start: number; y: number } | null = null;
    for (const s of sections) {
      const id = ix.byNumber.get(s.start);
      const y = id ? posOf(id) : null;
      if (y !== null && y <= hoverY + 2) found = { ...s, y };
    }
    return found;
  })();


  return (
    <div
      ref={railRef}
      role="slider"
      aria-label={t("rail.position")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      tabIndex={-1}
      className="group relative h-full cursor-pointer touch-none select-none"
      onPointerDown={(e) => {
        drag.current = false;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        travel(e.clientY);
        drag.current = true;
      }}
      onPointerMove={(e) => {
        const rr = railRef.current?.getBoundingClientRect();
        if (rr) setHoverY(e.clientY - rr.top);
        if (drag.current && e.buttons) travel(e.clientY);
      }}
      onPointerUp={() => (drag.current = false)}
      onPointerLeave={() => setHoverY(null)}
    >
      {geo.blocks.map((b) => (
        <span
          key={b.id}
          className="absolute left-[6px]"
          style={{
            top: b.top * k,
            height: Math.max(1, b.h * k - 2),
            width: b.heading ? 18 : 18 * b.fill,
            background: b.heading
              ? "var(--ink-2)"
              : "repeating-linear-gradient(to bottom, var(--ink-4) 0 1px, transparent 1px 3px)",
            opacity: b.heading ? 0.8 : 0.75,
          }}
        />
      ))}

      {sections.map((s) => {
        const id = ix.byNumber.get(s.start);
        const y = id ? posOf(id) : null;
        return y === null ? null : <span key={s.start} className="absolute left-0 h-px w-[5px] bg-ink-3" style={{ top: y }} />;
      })}

      {highlights.map((h) => {
        const y = posOf(h.anchor.start.b);
        return y === null ? null : <span key={h.id} className="absolute left-[4px] w-[22px] rounded-[1px] bg-[var(--hl-strong)]" style={{ top: y, height: 4 }} />;
      })}

      {glosses.map((g) => {
        const id = g.anchor?.start.b ?? g.at;
        const y = id ? posOf(id) : null;
        return y === null ? null : <span key={g.id} className="absolute left-[25px] size-[5px] rounded-full bg-[var(--rubric)]" style={{ top: y }} />;
      })}

      <span
        className="pointer-events-none absolute -left-[2px] w-[34px] rounded-[6px] border border-ink-3/35 bg-ink/[0.035] transition-[border-color] group-hover:border-ink-3/70"
        ref={viewportRef}
        style={{ top: 0 }}
        aria-hidden
      />

      {hoverSection && (
        <span
          className="pointer-events-none absolute left-[40px] z-10 whitespace-nowrap rounded-md bg-lens px-2 py-1 text-[11.5px] text-lens-fg shadow-pop"
          style={{ top: Math.max(0, hoverSection.y - 4), animation: "fade 0.15s" }}
        >
          {hoverSection.title}
          <span className="ml-2 text-[11px] tabular-nums text-lens-mute">¶{hoverSection.start}</span>
        </span>
      )}
    </div>
  );
}


// Reading-position updates do not change this surface. Keep scroll work out of its subtree.
export const Rail = memo(RailImpl);
