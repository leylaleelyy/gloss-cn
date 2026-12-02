"use client";

import { Fragment, memo, useEffect, useState, type ReactNode } from "react";
import { useWiseHints } from "./WordWise";
import type { WiseHint } from "@/lib/word-wise";
import { startGloss } from "@/lib/ask";
import { googleAuthHeaders, useGoogleAuth } from "@/lib/google-auth";
import { useReader } from "./context";
import { t as translate, type UILanguage } from "@/lib/ui-lang";
import { MessageCirclePlus, ScanEye } from "lucide-react";
import type { Block as BlockT, Run } from "@/lib/article";

/** `note`: a highlight with the reader's note, set only in the block where it ends. */
export type Mark = { from: number; to: number; kind: "gloss" | "hl" | "pending"; id: string; color?: string; note?: boolean };

type Props = {
  block: BlockT;
  n?: number;
  first?: boolean;
  marks: Mark[];
  activeGloss: string | null;
  hoverGloss: string | null;
  activeHighlight: string | null;
  /** A gloss or highlight created a moment ago, whose mark is drawn on. */
  fresh: string | null;
  cursor: boolean;
  /** A whole-text question was asked from here. */
  hasAt: boolean;
  lang?: UILanguage;
  onAsk: (blockId: string) => void;
};

function wrapRun(run: Run, text: ReactNode, key: string): ReactNode {
  let node: ReactNode = text;
  if (run.code) node = <code>{node}</code>;
  if (run.strong) node = <strong>{node}</strong>;
  if (run.em) node = <em>{node}</em>;
  if (run.href)
    node = (
      <a href={run.href} target="_blank" rel="noopener noreferrer">
        {node}
      </a>
    );
  return <Fragment key={key}>{node}</Fragment>;
}

/**
 * Splits a block's runs at every mark boundary and wraps each piece in the
 * marks that cover it. Offsets are over the block's plain text, the same
 * coordinates anchors use, so highlights never drift.
 */
function segments(block: BlockT, marks: Mark[], activeGloss: string | null, hoverGloss: string | null, activeHighlight: string | null, fresh: string | null, hints: WiseHint[] = [], dropCap = false) {
  const runs = block.runs;
  if (!marks.length && !hints.length) return runs.map((r, i) => wrapRun(r, r.text, String(i)));

  const bounds: number[] = [];
  let acc = 0;
  for (const r of runs) {
    bounds.push(acc);
    acc += r.text.length;
  }
  const len = acc;
  const cuts = new Set<number>([0, len, ...bounds]);
  for (const m of [...marks, ...hints]) {
    cuts.add(Math.max(0, Math.min(len, m.from)));
    cuts.add(Math.max(0, Math.min(len, m.to)));
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const out: ReactNode[] = [];
  let ri = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    while (ri < runs.length - 1 && bounds[ri + 1] <= a) ri++;
    const run = runs[ri];
    const raw = run.text.slice(a - bounds[ri], b - bounds[ri]);
    const hint = !run.href ? hints.find(h => h.from <= a && h.to >= b) : undefined;
    const text = hint ? <span className="word-wise" role="button" tabIndex={a === hint.from ? 0 : -1} aria-label={`查看 ${block.runs.map(r => r.text).join("").slice(hint.from, hint.to)} 的释义`} data-wise-from={hint.from} data-wise-to={hint.to}>{raw}{hint.short && !(dropCap && hint.from === 0) && a === hint.from && b === hint.to && !/\s/.test(raw) && <span className="word-wise-short" data-short={hint.short} aria-hidden="true" />}</span> : raw;
    const covering = marks.filter((m) => m.from <= a && m.to >= b);
    const key = `${a}`;
    if (!covering.length) {
      out.push(wrapRun(run, text, key));
      continue;
    }
    const glossMarks = covering.filter(m => m.kind === "gloss");
    const g = glossMarks.map(m => m.id);
    const focusedMark = glossMarks.find(m => m.id === activeGloss) ?? glossMarks.find(m => m.id === hoverGloss);
    // The selected card owns the cursor even when another overlapping note is hovered.
    const penTone = (focusedMark ?? glossMarks[glossMarks.length - 1])?.color ?? "explain";
    const tones = [...new Set(glossMarks.map(m => m.color ?? "explain"))];
    const tone = focusedMark ? focusedMark.color ?? "explain" : tones.length === 1 ? tones[0] : undefined;
    const mixed = tones.length > 1;
    const colors = tones.map(t => t === "ask" ? "var(--ask-ink)" : t === "analysis" ? "var(--analysis-ink)" : t === "dictionary" ? "var(--dictionary-ink)" : "var(--rubric-line)");
    const mixedBackground = mixed && !focusedMark ? `linear-gradient(to right, ${colors.map((c, i) => `${c} ${i * 100 / colors.length}% ${(i + 1) * 100 / colors.length}%`).join(", ")})` : undefined;
    const hls = covering.filter((m) => m.kind === "hl");
    const h = hls.map((m) => m.id);
    const color = hls[hls.length - 1]?.color;
    const pending = covering.some((m) => m.kind === "pending");
    const cls = [
      h.length ? "m-hl" : "",
      h.length && activeHighlight && h.includes(activeHighlight) ? "is-active" : "",
      fresh && (g.includes(fresh) || h.includes(fresh)) ? "is-new" : "",
      g.length ? "m-gloss" : "",
      tone === "ask" ? "m-ask" : "",
      tone === "analysis" ? "m-analysis" : "",
      tone === "dictionary" ? "m-dictionary" : "",
      mixed && !focusedMark ? "m-mixed" : "",
      g.length && activeGloss && g.includes(activeGloss) ? "is-active" : "",
      g.length && hoverGloss && g.includes(hoverGloss) ? "is-hover" : "",
      pending ? "m-pending" : "",
    ]
      .filter(Boolean)
      .join(" ");
    out.push(
      <span key={key} className={cls} data-pen={g.length ? penTone : undefined} data-g={g.length ? g.join(" ") : undefined} style={mixedBackground ? { backgroundImage: mixedBackground } : undefined} title={mixed ? tones.map(t => t === "ask" ? "Ask" : t === "analysis" ? "Analyze" : t === "dictionary" ? "Dictionary" : "Explain").join(" · ") + " · Click to switch notes" : undefined} data-h={h.length ? h.join(" ") : undefined} data-c={color && color !== "yellow" ? color : undefined}>
        {wrapRun(run, text, "r")}
      </span>
    );
    // Empty and drawn by CSS, so it adds no characters and offsets stay true.
    const noted = hls.find((m) => m.note && m.to === b);
    if (noted) out.push(<span key={`${key}n`} className="note-dot" data-h={noted.id} aria-hidden />);
  }
  return out;
}

/** A picture from the source page, loaded from where it lives. One that fails to load folds away. */
/**
 * Texts imported before the srcset fix (2026-10-09) stored Substack images as
 * "https://site/p/fl_progressive:steep/https%3A%2F%2F...": the end of a CDN
 * URL that was cut at its commas. That end is the original image, URL-encoded,
 * so decoding it recovers a picture that loads. Older copies live in browsers
 * and in synced accounts, so they are repaired where they are shown.
 */
function repairSrc(src: string): string {
  const m = src.match(/\/[a-z_]+:[^/]*\/(https?%3A%2F%2F[^/?#\s]+)$/i);
  if (!m) return src;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return src;
  }
}

function Picture({ src, alt, blockId }: { src: string; alt?: string; blockId: string }) {
  const { ix } = useReader();
  const userSub = useGoogleAuth((s) => s.user?.sub ?? "");
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [asset, setAsset] = useState<string | null>(null);
  const marker = src.startsWith("gloss-asset:") ? src.slice("gloss-asset:".length).split(":") : null;
  useEffect(() => {
    if (!marker) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void fetch(`/api/assets/${encodeURIComponent(marker[0])}/${encodeURIComponent(marker.slice(1).join(":"))}`, { headers: googleAuthHeaders() })
      .then((response) => response.ok ? response.blob() : null)
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setAsset(objectUrl);
        setState("loading");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // Retry loading synced book pictures once sign-in session hydrates on another device.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, userSub]);
  if (state === "gone") return null;
  if (marker && !asset) return null;
  return (
    <div>
    <img
      src={marker ? asset! : repairSrc(src)}
      alt={alt ?? ""}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      className={`fig-img${state === "ok" ? " is-loaded" : ""}`}
      onLoad={(e) => (e.currentTarget.naturalWidth < 48 ? setState("gone") : setState("ok"))}
      onError={() => setState("gone")}
    />
    {state === "ok" && <button type="button" className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-rule px-3 text-sm text-ink-2 hover:bg-sunk"
      onClick={() => startGloss(ix, { at:blockId, imageBlock:blockId, action:"ask", question:"请分析并讲解这张图片，结合上下文说明重点。" })}>
      <ScanEye size={17} /> 分析图片
    </button>}
    </div>
  );
}

function Table({ rows, head, lang = "en" }: { rows: string[][]; head?: boolean; lang?: UILanguage }) {
  const body = head ? rows.slice(1) : rows;
  return (
    <div className="tbl scroll-thin" tabIndex={0} role="region" aria-label={translate(lang, "block.table")}>
      <table>
        {head && (
          <thead>
            <tr>
              {rows[0].map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockImpl({ block, n, first, marks, activeGloss, hoverGloss, activeHighlight, fresh, cursor, hasAt, lang = "en", onAsk }: Props) {
  const Tag = block.type === "h2" ? "h2" : block.type === "h3" ? "h3" : block.type === "figure" ? "figure" : "div";
  const hints = useWiseHints(block.id);
  const content = segments(block, marks, activeGloss, hoverGloss, activeHighlight, fresh, hints, first);
  return (
    <Tag
      className={`blk${first ? " is-first" : ""}${cursor ? " is-cursor" : ""}`}
      data-block={block.id}
      data-type={block.type}
      data-n={n}
      data-marked={marks.length || hasAt || cursor ? "" : undefined}
    >
      {n !== undefined && (
        <button
          type="button"
          className="pnum"
          onClick={() => onAsk(block.id)}
          aria-label={translate(lang, "block.askPara", { n: n ?? 0 })}
          data-tip={translate(lang, "block.askParaTip", { n: n ?? 0 })}
          data-tip-side="left"
        >
          {hasAt && <span className="pnum-dot" aria-hidden />}
          <span className="pnum-ask" aria-hidden>
            <MessageCirclePlus size={12} strokeWidth={2} />
          </span>
          {n}
        </button>
      )}
      {block.type === "figure" && block.src && <Picture src={block.src} alt={block.alt} blockId={block.id} />}
      {block.type === "table" && block.rows ? (
        <Table rows={block.rows} head={block.head} lang={lang} />
      ) : block.type === "figure" ? (
        block.runs.length > 0 && <figcaption className="blk-text">{content}</figcaption>
      ) : (
        <span className="blk-text">{content}</span>
      )}
    </Tag>
  );
}

export const Block = memo(BlockImpl, (a, b) => {
  if (a.block !== b.block || a.n !== b.n || a.first !== b.first || a.cursor !== b.cursor || a.hasAt !== b.hasAt || a.lang !== b.lang) return false;
  if (a.onAsk !== b.onAsk) return false;
  if (a.marks.length !== b.marks.length) return false;
  for (let i = 0; i < a.marks.length; i++) {
    const x = a.marks[i];
    const y = b.marks[i];
    if (x.from !== y.from || x.to !== y.to || x.id !== y.id || x.kind !== y.kind || x.color !== y.color || x.note !== y.note) return false;
  }
  if (!a.marks.length) return true;
  // Only re-render for active or hover changes that touch this block's marks.
  const ids = new Set(a.marks.map((m) => m.id));
  const touches = (p: string | null, q: string | null) => p !== q && ((p && ids.has(p)) || (q && ids.has(q)));
  return !(
    touches(a.activeGloss, b.activeGloss) ||
    touches(a.hoverGloss, b.hoverGloss) ||
    touches(a.activeHighlight, b.activeHighlight) ||
    touches(a.fresh, b.fresh)
  );
});
