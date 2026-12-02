"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, BadgeCheck, BookA, Check, Copy, Ellipsis, Eraser, Feather, Highlighter, ImagePlus, Lightbulb, PenLine, Scale, Waypoints, type LucideIcon } from "lucide-react";
import { ACTIONS, isShortSelection, type Action } from "@/lib/actions";
import { MARKERS, type Marker } from "@/lib/settings";
import { anchorToRange, selectionToAnchor } from "@/lib/anchor";
import { startGloss } from "@/lib/ask";
import { uid, useStore, type Anchor } from "@/lib/store";
import { actionHint, actionLabel, useI18n } from "@/lib/ui-lang";
import { useMedia, useReader } from "./context";
import { IllustrateSwitch } from "./IllustrateSwitch";
import { WebSwitch } from "./WebSwitch";

type LensState = {
  anchor: Anchor;
  mode: "actions" | "ask" | "note";
  highlightId?: string;
  initial?: string;
  /** Opened by direct Apple Pencil drag (no native iOS callout to avoid). */
  fromPencil?: boolean;
};

const ICONS: Partial<Record<Action, LucideIcon>> = {
  explain: Lightbulb,
  define: BookA,
  simplify: Feather,
  illustrate: ImagePlus,
  check: BadgeCheck,
  connect: Waypoints,
  counter: Scale,
};

/** Questions people reach for, offered while the box is still empty. */
const STARTERS = {
  en: {
    word: ["Why this word here?", "Where does it come from?", "Use it in a sentence"],
    passage: ["Give me an example", "Why does it matter?", "What is the evidence?"],
  },
  zh: {
    word: ["为什么这里用这个词？", "它从哪里来？", "造一个句子"],
    passage: ["给我一个例子", "它为何重要？", "证据是什么？"],
  },
};

/**
 * The selection lens. Select text and it appears; start typing and it becomes
 * a question box; pick an action and the answer is written in the margin.
 */
export type OpenHighlight = { id: string; anchor: Anchor; at: number; note?: boolean };
export type PencilSelection = { anchor: Anchor; at: number };

export function Lens({
  rootEl,
  openHighlight,
  pencilSelection,
}: {
  rootEl: HTMLElement | null;
  openHighlight: OpenHighlight | null;
  pencilSelection?: PencilSelection | null;
}) {
  const { ix } = useReader();
  const wideToolbar = useMedia("(min-width: 720px)", true);
  const { lang, t } = useI18n();
  const [lens, setLens] = useState<LensState | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean; arrow: number; docked: boolean } | null>(null);
  const [draft, setDraft] = useState("");
  const [illustrate, setIllustrate] = useState(false);
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const marker = useStore((s) => s.settings.marker);
  const setSettings = useStore((s) => s.setSettings);
  const updateHighlight = useStore((s) => s.updateHighlight);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef("");
  draftRef.current = draft;
  const dragging = useRef(false);
  const lensRef = useRef<LensState | null>(null);
  lensRef.current = lens;
  const setUI = useStore((s) => s.setUI);
  const addHighlight = useStore((s) => s.addHighlight);
  const removeHighlight = useStore((s) => s.removeHighlight);

  /** Keeps what was written in note mode: on a highlight, or as a new one. An emptied note is removed. */
  const saveNote = useCallback(() => {
    const l = lensRef.current;
    if (!l || l.mode !== "note") return;
    const note = draftRef.current.trim() || undefined;
    const st = useStore.getState();
    const existing = l.highlightId ? st.highlights[ix.article.id]?.find((h) => h.id === l.highlightId) : undefined;
    if (existing) {
      if ((existing.note ?? undefined) !== note) st.updateHighlight(ix.article.id, existing.id, { note });
    } else if (note) {
      st.addHighlight({ id: uid(), articleId: ix.article.id, anchor: l.anchor, createdAt: Date.now(), color: st.settings.marker, note });
    }
  }, [ix]);

  const close = useCallback(
    (clearSelection = true) => {
      setLens(null);
      setPos(null);
      setDraft("");
      setIllustrate(false);
      setMenu(false);
      setUI({ pending: null, activeHighlight: null });
      if (clearSelection) window.getSelection()?.removeAllRanges();
    },
    [setUI]
  );

  // Read the selection after a drag ends or the keyboard changes it.
  useEffect(() => {
    if (!rootEl) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const evaluate = () => {
      if (lensRef.current?.mode === "ask" || lensRef.current?.mode === "note") return;
      const a = selectionToAnchor(window.getSelection(), rootEl, ix.texts, ix.order);
      if (a) {
        setLens({ anchor: a, mode: "actions" });
        setUI({ activeHighlight: null });
      } else if (lensRef.current && !lensRef.current.highlightId && !lensRef.current.fromPencil) {
        setLens(null);
        setPos(null);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (boxRef.current?.contains(e.target as Node)) return;
      if (e.pointerType === "touch" && ((e.width ?? 0) > 38 || (e.height ?? 0) > 38)) return;
      // iOS may cancel the pointer when native selection handles take over.
      // Keep listening to selectionchange during touch selection.
      dragging.current = e.pointerType === "mouse" && rootEl.contains(e.target as Node);
      // Clicking away from a note keeps it, the way paper would.
      if (lensRef.current?.mode === "note") saveNote();
      if (lensRef.current?.mode === "ask" || lensRef.current?.mode === "note" || lensRef.current?.highlightId || lensRef.current?.fromPencil) close(false);
    };
    const onUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      if (t) clearTimeout(t);
      t = setTimeout(evaluate, 10);
    };
    const onSel = () => {
      if (dragging.current) return;
      if (t) clearTimeout(t);
      t = setTimeout(evaluate, 140);
    };
    const onCancel = () => { dragging.current = false; onSel(); };
    const onContext = (event: MouseEvent) => {
      if (!window.matchMedia("(any-pointer: coarse)").matches) return;
      // Only reader prose; links, images and editable fields keep their own menus.
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".blk-text") || target.closest("a,input,textarea,[contenteditable]")) return;
      event.preventDefault();
      dragging.current = false;
      onSel();
    };
    rootEl.addEventListener("contextmenu", onContext);
    document.addEventListener("pointercancel", onCancel, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("selectionchange", onSel);
    return () => {
      rootEl.removeEventListener("contextmenu", onContext);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("selectionchange", onSel);
      if (t) clearTimeout(t);
    };
  }, [rootEl, ix, close, saveNote, setUI]);

  // Clicking an existing highlight opens the lens on it.
  useEffect(() => {
    if (!openHighlight) return;
    window.getSelection()?.removeAllRanges();
    setLens({ anchor: openHighlight.anchor, mode: openHighlight.note ? "note" : "actions", highlightId: openHighlight.id });
    if (openHighlight.note) setDraft(useStore.getState().highlights[ix.article.id]?.find((h) => h.id === openHighlight.id)?.note ?? "");
    setUI({ activeHighlight: openHighlight.id });
  }, [openHighlight, setUI, ix]);

  // Direct Apple Pencil drag selection opens the lens right beside the passage.
  useEffect(() => {
    if (!pencilSelection) return;
    window.getSelection()?.removeAllRanges();
    setLens({ anchor: pencilSelection.anchor, mode: "actions", fromPencil: true });
    setMenu(false);
    setUI({ pending: pencilSelection.anchor, activeHighlight: null });
  }, [pencilSelection, setUI]);

  // Follow the anchor while the page scrolls.
  // keepX: the box only changed size (colour dots, starters), so it stays put sideways.
  const lastX = useRef<number | null>(null);
  const place = useCallback((keepX = false) => {
    const l = lensRef.current;
    const box = boxRef.current;
    if (!l || !box) return;
    const sel = window.getSelection();
    const range = l.mode === "actions" && !l.highlightId && !l.fromPencil && sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : anchorToRange(l.anchor);
    const rects = range ? Array.from(range.getClientRects()).filter((r) => r.width > 0) : [];
    if (!rects.length) return;
    const first = rects[0];
    const lastR = rects[rects.length - 1];
    const vw = window.innerWidth;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const centerX = rects.length > 1 ? (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2 : (first.left + first.right) / 2;
    const anchorX = rects.length > 1 ? first.left + Math.min(40, first.width / 2) : centerX;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    // On touch, dock live selections at the foot of the visual viewport (avoiding the OS callout),
    // and keep ask/note dialogs above the virtual keyboard instead of behind it.
    // Direct Apple Pencil selections trigger no OS callout, so float right beside the passage.
    if (coarse && ((l.mode === "actions" && !l.highlightId && !l.fromPencil) || l.mode === "ask" || l.mode === "note")) {
      const vv = window.visualViewport;
      const x = Math.max(12, (vw - w) / 2);
      const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      setPos({ x, y: Math.max(12, bottom - h - 20), below: false, arrow: 0, docked: true });
      return;
    }
    let below = (coarse && !l.fromPencil) || first.top - h - 12 < 64;
    let y = below ? lastR.bottom + 12 : first.top - h - 12;
    if (below && y + h > window.innerHeight - 8) {
      below = false;
      y = first.top - h - 12;
    }
    y = Math.max(64, Math.min(window.innerHeight - h - 12, y));
    const ideal = keepX && lastX.current !== null ? lastX.current : (rects.length > 1 ? centerX : anchorX) - w / 2;
    const x = Math.max(12, Math.min(vw - w - 12, ideal));
    lastX.current = ideal;
    const arrowAt = below ? (lastR.left + lastR.right) / 2 : anchorX;
    setPos({ x, y, below, arrow: Math.max(16, Math.min(w - 16, arrowAt - x)), docked: false });
  }, []);

  useLayoutEffect(() => {
    if (!lens) return;
    place();
    const ro = new ResizeObserver(() => place(true));
    if (boxRef.current) ro.observe(boxRef.current);
    let frame = 0;
    const on = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(true); }); };
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    window.visualViewport?.addEventListener("resize", on);
    window.visualViewport?.addEventListener("scroll", on);
    return () => {
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      window.visualViewport?.removeEventListener("resize", on);
      window.visualViewport?.removeEventListener("scroll", on);
    };
  }, [lens, place]);

  // Docked, the lens takes the place of the composer, which steps aside until it closes.
  const docked = !!pos?.docked;
  useEffect(() => {
    if (!docked) return;
    const root = document.documentElement;
    root.dataset.lensDocked = "";
    return () => {
      delete root.dataset.lensDocked;
    };
  }, [docked]);

  const toAsk = useCallback(
    (initial = "") => {
      const l = lensRef.current;
      if (!l) return;
      setDraft(initial);
      setLens({ ...l, mode: "ask" });
      setMenu(false);
      if (!l.highlightId) setUI({ pending: l.anchor });
      window.getSelection()?.removeAllRanges();
    },
    [setUI]
  );

  const toNote = useCallback(() => {
    const l = lensRef.current;
    if (!l) return;
    const existing = l.highlightId ? useStore.getState().highlights[ix.article.id]?.find((h) => h.id === l.highlightId) : undefined;
    setDraft(existing?.note ?? "");
    setLens({ ...l, mode: "note" });
    setMenu(false);
    if (!l.highlightId) setUI({ pending: l.anchor });
    window.getSelection()?.removeAllRanges();
  }, [ix, setUI]);

  const asking = lens?.mode === "ask";
  const noting = lens?.mode === "note";
  useLayoutEffect(() => {
    const el = asking ? inputRef.current : noting ? noteRef.current : null;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [asking, noting]);

  // The note box grows with what is written, up to a few lines.
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [draft, noting]);

  // Typing anything while text is selected starts a question.
  useEffect(() => {
    if (!lens || lens.mode !== "actions") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tgt = e.target as HTMLElement;
      if (tgt.closest("input, textarea, [contenteditable]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (menu) setMenu(false);
        else close();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        toAsk("");
        return;
      }
      if (e.key.length === 1 && e.key !== " ") {
        e.preventDefault();
        e.stopPropagation();
        toAsk(e.key);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lens, menu, close, toAsk]);

  if (!lens) return null;

  const run = (action: Action, question?: string) => {
    startGloss(ix, {
      anchor: lens.anchor,
      action,
      question,
      ...(illustrate || action === "illustrate" ? { illustrate: "force" as const } : {}),
    });
    close();
  };

  const short = isShortSelection(lens.anchor.quote);
  const primary: Action[] = ["explain", "define", "simplify"];
  const more: Action[] = ["illustrate", "check", "connect", "counter"];
  const shownActions: Action[] = wideToolbar ? [...primary, ...more] : primary;
  const existing = lens.highlightId ? useStore.getState().highlights[ix.article.id]?.find((h) => h.id === lens.highlightId) : undefined;
  const markerColor = MARKERS.find((m) => m.key === marker)?.color;

  // Captions open on the side away from the text, so they never cover what was selected.
  const tipProps = (label: string, hint?: string) => ({
    "data-tip": label,
    "data-tip-hint": hint,
    "data-tip-side": pos?.below ? "bottom" : "top",
  });

  const highlight = (color: Marker) => {
    if (color !== marker) setSettings({ marker: color });
    if (existing) {
      updateHighlight(ix.article.id, existing.id, { color });
    } else {
      addHighlight({ id: uid(), articleId: ix.article.id, anchor: lens.anchor, createdAt: Date.now(), color });
    }
    close();
  };

  const copy = async () => {
    const n = ix.numbers.get(lens.anchor.start.b);
    try {
      await navigator.clipboard.writeText(`\u201c${lens.anchor.quote}\u201d (${ix.article.title}${n ? `, \u00b6${n}` : ""})`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  };

  const style = pos ? { left: pos.x, top: pos.y } : { left: -9999, top: -9999 };
  const outside = pos?.below ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]";
  const starters = STARTERS[lang][short ? "word" : "passage"];

  return (
    <div
      ref={boxRef}
      role={lens.mode === "actions" ? "toolbar" : "dialog"}
      aria-label={lens.mode === "ask" ? t("lens.askAria") : lens.mode === "note" ? t("lens.noteAria") : t("lens.actionsAria")}
      className="lens fixed z-50"
      data-tip-tone="paper"
      style={{ ...style, ["--origin" as string]: pos?.below ? "top center" : "bottom center" }}
      onMouseDown={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") e.preventDefault();
      }}
    >
      <div className="relative rounded-[14px] border border-[var(--lens-border)] bg-lens p-1 text-lens-fg shadow-pop">
        {lens.mode === "actions" && existing?.note && (
          <button
            type="button"
            onClick={toNote}
            className="mb-1 block w-full max-w-[min(420px,calc(100vw-32px))] rounded-[10px] px-3 pb-2 pt-1.5 text-left font-serif text-[14.5px] leading-[1.45] text-lens-fg/90 transition-colors hover:bg-lens-hover"
          >
            <span className="line-clamp-3 whitespace-pre-line">{existing.note}</span>
          </button>
        )}
        {lens.mode === "note" ? (
          <form
            className="lens-morph w-[min(420px,calc(100vw-24px))]"
            onSubmit={(e) => {
              e.preventDefault();
              saveNote();
              close();
            }}
          >
            <textarea
              ref={noteRef}
              value={draft}
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  saveNote();
                  close();
                }
              }}
              placeholder={existing ? t("lens.noteEdit") : t("lens.noteNew")}
              aria-label={t("lens.noteInputAria")}
              className="block max-h-[168px] min-h-8 w-full resize-none bg-transparent px-3 pt-[7px] font-serif text-[15px] leading-[1.45] text-lens-fg outline-none focus-visible:outline-none placeholder:text-lens-mute"
            />
            <div className="flex items-center justify-between gap-3 pb-0.5 pl-3 pr-0.5 pt-1">
              <span className="text-[11.5px] text-lens-mute">
                {t("lens.enterKeep")} <span className="opacity-60">{"\u00b7"}</span> {t("lens.shiftNewline")}
              </span>
              <button
                type="submit"
                aria-label={t("lens.keepNote")}
                data-tip={t("lens.keep")}
                data-tip-kbd={"\u21b5"}
                className="grid size-7 shrink-0 place-items-center rounded-[9px] bg-[var(--rubric)] text-white transition-transform active:scale-90"
              >
                <Check size={15} strokeWidth={2.4} />
              </button>
            </div>
          </form>
        ) : lens.mode === "actions" ? (
          <div className="selection-actions flex max-w-[min(780px,calc(100vw-24px))] flex-wrap items-center justify-center gap-0.5">
            <button
              type="button"
              onClick={() => toAsk("")}
              {...tipProps(t("lens.ask"), t("lens.askTip"))}
              className="lens-btn group gap-2 pl-3 pr-2.5 font-medium"
            >
              {t("lens.ask")}
              <span className="lens-caret" aria-hidden />
            </button>
            <span className="mx-[3px] h-4 w-px shrink-0 bg-lens-mute/30" aria-hidden />
            {shownActions.map((a) => {
              const Icon = ICONS[a]!;
              return (
                <button key={a} type="button" onClick={() => run(a)} {...tipProps(actionLabel(lang, a), actionHint(lang, a))} className="lens-btn group gap-1.5 px-2.5">
                  <Icon size={15} strokeWidth={1.9} className="text-lens-mute transition-colors group-hover:text-lens-fg" aria-hidden />
                  {actionLabel(lang, a)}
                </button>
              );
            })}
            {!wideToolbar && (
              <button
                type="button"
                aria-label={t("lens.moreAria")}
                aria-expanded={menu}
                onClick={() => setMenu((v) => !v)}
                {...tipProps(t("lens.more"), existing ? t("lens.moreExisting") : t("lens.moreNew"))}
                className={`lens-btn w-8 justify-center ${menu ? "bg-lens-hover" : ""}`}
              >
                <Ellipsis size={16} />
              </button>
            )}
            <span className="mx-[3px] h-4 w-px shrink-0 bg-lens-mute/30" aria-hidden />

            {existing ? (
              <>
                <div className="flex items-center gap-2 px-2" role="radiogroup" aria-label={t("lens.highlight")}>
                  {MARKERS.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      role="radio"
                      aria-checked={(existing.color ?? "yellow") === m.key}
                      aria-label={`${m.label} highlight`}
                      onClick={() => highlight(m.key)}
                      {...tipProps(m.label)}
                      className={`lens-dot ${(existing.color ?? "yellow") === m.key ? "is-on" : ""}`}
                      style={{ background: m.color }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={toNote}
                  {...tipProps(existing.note ? t("lens.editNote") : t("lens.addNote"), existing.note ? undefined : t("lens.inOwnWords"))}
                  className="lens-btn group gap-1.5 px-2.5"
                >
                  <PenLine size={15} strokeWidth={1.9} className="text-lens-mute transition-colors group-hover:text-lens-fg" aria-hidden />
                  {existing.note ? t("lens.editNote") : t("note.label")}
                </button>
                <LensIcon
                  label={t("lens.removeHighlight")}
                  tip={tipProps(t("lens.removeHighlight"))}
                  onClick={() => {
                    removeHighlight(ix.article.id, lens.highlightId!);
                    close();
                  }}
                >
                  <Eraser size={15} />
                </LensIcon>
              </>
            ) : (
              <>
                <div className="group/hl flex items-center">
                  <LensIcon label={t("lens.highlight")} tip={tipProps(t("lens.highlight"), t("lens.hoverColors"))} onClick={() => highlight(marker)}>
                    <span className="relative">
                      <Highlighter size={15} />
                      <span aria-hidden className="absolute -bottom-[3px] -right-[3px] size-[7px] rounded-full ring-2 ring-[var(--lens-bg)]" style={{ background: markerColor }} />
                    </span>
                  </LensIcon>
                  {/* The rings need room: on touch show them inline so colours are reachable without hover. */}
                  <div className="h-8 w-[94px] overflow-hidden transition-[width] duration-300 ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:w-0 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/hl:w-[94px] [@media(hover:hover)_and_(pointer:fine)]:group-hover/hl:w-[94px]">
                    <div className="flex h-full w-[94px] items-center gap-2 px-2">
                    {MARKERS.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        aria-label={t("lens.highlightIn", { color: m.label })}
                        onClick={() => highlight(m.key)}
                        {...tipProps(m.label)}
                        className={`lens-dot ${m.key === marker ? "is-on" : ""}`}
                        style={{ background: m.color }}
                      />
                    ))}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={toNote}
                  {...tipProps(t("lens.addNote"), t("lens.inOwnWords"))}
                  className="lens-btn group gap-1.5 px-2.5"
                >
                  <PenLine size={15} strokeWidth={1.9} className="text-lens-mute transition-colors group-hover:text-lens-fg" aria-hidden />
                  {t("note.label")}
                </button>
              </>
            )}
            {wideToolbar && (
              <LensIcon
                label={copied ? t("lens.copied") : t("lens.copyQuote")}
                tip={tipProps(copied ? t("lens.copied") : t("lens.copyQuote"), t("lens.copyHint"))}
                onClick={() => void copy()}
              >
                {copied ? <Check size={15} className="text-[var(--rubric)]" /> : <Copy size={15} />}
              </LensIcon>
            )}
          </div>
        ) : (
          <form
            className="lens-morph w-[min(500px,calc(100vw-24px))]"
            onSubmit={(e) => {
              e.preventDefault();
              const q = draft.trim();
              if (q) run("ask", q);
            }}
          >
            <div className="flex items-center gap-1.5 pl-3">
              <input
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                  }
                }}
                placeholder={short ? t("lens.askWord") : t("lens.askPassage")}
                aria-label={t("lens.askInputAria")}
                enterKeyHint="send"
                className="h-8 min-w-0 flex-1 bg-transparent text-[14px] text-lens-fg outline-none focus-visible:outline-none placeholder:text-lens-mute"
              />
              <IllustrateSwitch tone="lens" on={illustrate} onChange={setIllustrate} />
              <WebSwitch tone="lens" />
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label={t("lens.ask")}
                data-tip={t("lens.ask")}
                data-tip-kbd={"\u21b5"}
                className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-[var(--rubric)] text-white transition-[opacity,transform] active:scale-90 disabled:opacity-30"
              >
                <ArrowUp size={16} strokeWidth={2.4} />
              </button>
            </div>
            {!draft && (
              <div className="mt-1 flex flex-wrap gap-1 border-t border-lens-mute/15 px-1 pb-0.5 pt-1.5">
                {starters.map((q, i) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => run("ask", q)}
                    className="lens-starter"
                    style={{ animationDelay: `${60 + i * 40}ms` }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </form>
        )}
        {pos && !pos.docked && (
          <span
            aria-hidden
            className={`absolute size-2.5 rotate-45 bg-lens ${
              pos.below
                ? "border-l border-t border-[var(--lens-border)]"
                : "border-b border-r border-[var(--lens-border)]"
            }`}
            style={{ left: pos.arrow - 5, ...(pos.below ? { top: -5.5 } : { bottom: -5.5 }) }}
          />
        )}

        {!wideToolbar && menu && lens.mode === "actions" && (
          <div role="menu" aria-label={t("lens.moreAria")} className={`lens-menu absolute right-0 ${outside} w-[264px] rounded-[14px] border border-[var(--lens-border)] bg-lens p-1 text-lens-fg shadow-pop`}>
            {more.map((a, i) => {
              const Icon = ICONS[a]!;
              return (
                <button
                  key={a}
                  type="button"
                  role="menuitem"
                  onClick={() => run(a)}
                  className="lens-item group flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-lens-hover"
                  style={{ animationDelay: `${i * 30}ms` }}
                >
                  <Icon size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-lens-mute transition-colors group-hover:text-[var(--rubric)]" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium leading-tight">{actionLabel(lang, a)}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-lens-mute">{actionHint(lang, a)}</span>
                  </span>
                </button>
              );
            })}
            <span className="mx-2.5 my-1 block h-px bg-lens-mute/15" aria-hidden />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void copy();
                setTimeout(() => setMenu(false), 700);
              }}
              className="lens-item group flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-lens-hover"
              style={{ animationDelay: `${more.length * 30}ms` }}
            >
              {copied ? (
                <Check size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-[var(--rubric)]" aria-hidden />
              ) : (
                <Copy size={16} strokeWidth={1.9} className="mt-[1px] shrink-0 text-lens-mute transition-colors group-hover:text-[var(--rubric)]" aria-hidden />
              )}
              <span className="min-w-0">
                <span className="block text-[13px] font-medium leading-tight">{copied ? t("lens.copied") : t("lens.copyQuote")}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-lens-mute">{t("lens.copyHint")}</span>
              </span>
            </button>
          </div>
        )}

      </div>
    </div>
  );
}

function LensIcon({
  label,
  onClick,
  tip,
  children,
}: {
  label: string;
  onClick: () => void;
  tip?: Record<string, string | undefined>;
  children: React.ReactNode;
}) {
  return (
    <button type="button" aria-label={label} onClick={onClick} {...tip} className="lens-btn w-8 justify-center text-lens-fg/85 hover:text-lens-fg">
      {children}
    </button>
  );
}
