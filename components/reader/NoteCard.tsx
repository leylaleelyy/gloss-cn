"use client";

import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronsDownUp, Trash2 } from "lucide-react";
import { MARKERS, type Marker } from "@/lib/settings";
import { useStore, type Highlight } from "@/lib/store";
import { useI18n } from "@/lib/ui-lang";
import { useReader } from "./context";
import { marginStyle } from "./GlossCard";

type Props = {
  note: Highlight;
  active: boolean;
  entering: boolean;
  /** A margin card's first placement: it appears in its place instead of gliding there from the top. */
  fresh?: boolean;
  /** Where a margin card stands; unknown until the margin is laid out, and hidden till then. */
  top?: number;
  onActivate: () => void;
  onEdit: () => void;
};

/**
 * The reader's own note, as a card in the margin. Quiet until opened, then
 * supports direct inline editing and highlighter color switching right in place.
 */
export const NoteCard = forwardRef<HTMLElement, Props>(function NoteCard(
  { note, active, entering, fresh = false, top, onActivate },
  ref
) {
  const { ix, jumpToBlock } = useReader();
  const { t } = useI18n();
  const updateHighlight = useStore((s) => s.updateHighlight);
  const setSettings = useStore((s) => s.setSettings);
  const setUI = useStore((s) => s.setUI);
  const [draft, setDraft] = useState(note.note ?? "");
  const [saved, setSaved] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(note.note ?? "");
  }, [note.id, note.note]);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el || !active) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(56, Math.min(el.scrollHeight, 240))}px`;
  }, [draft, active]);

  const n = ix.numbers.get(note.anchor.start.b);
  const where = n !== undefined ? `\u00b6${n}` : null;
  const color = MARKERS.find((m) => m.key === (note.color ?? "yellow"))?.color ?? "var(--rubric)";
  const style = { ...marginStyle(top, fresh), ["--note-c" as string]: color };
  const text = note.note ?? "";
  const dirty = draft.trim() !== text.trim();

  const commit = (closeAfter = false) => {
    const next = draft.trim() || undefined;
    if (next !== (note.note ?? undefined)) {
      updateHighlight(note.articleId, note.id, { note: next });
      setSaved(true);
      setTimeout(() => setSaved(false), 1200);
    }
    if (closeAfter || !next) setUI({ activeHighlight: null });
  };

  const setColor = (c: Marker) => {
    setSettings({ marker: c });
    updateHighlight(note.articleId, note.id, { color: c });
  };

  if (!active) {
    return (
      <article
        ref={ref}
        data-note={note.id}
        aria-label={t("note.openAria", { para: n ? ` (${n})` : "" })}
        role="button"
        tabIndex={0}
        className={["gloss is-collapsed note-card", entering ? "is-entering" : ""].join(" ")}
        style={style}
        onClick={onActivate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onActivate();
          }
        }}
      >
        <div className="flex items-baseline gap-2">
          <span className="shrink-0 text-[13.5px] font-medium leading-[1.4] text-ink">{t("note.label")}</span>
          <span className="note-swatch" aria-hidden />
          {where && <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-4">{where}</span>}
        </div>
        <p className="note-text mt-1 line-clamp-3">{text}</p>
      </article>
    );
  }

  return (
    <article
      ref={ref}
      data-note={note.id}
      aria-label={t("note.aria", { para: n ? ` (${n})` : "" })}
      className={["gloss gloss-margin note-card is-active", entering ? "is-entering" : ""].join(" ")}
      style={style}
      onClick={(e) => e.stopPropagation()}
    >
      <header className="mb-2 flex h-5 items-center gap-2 text-[12px] leading-none">
        <span className="font-semibold text-rubric-text">{t("note.label")}</span>
        <span className="note-swatch" aria-hidden />
        {where && (
          <button
            type="button"
            className="cite !text-[11px]"
            onClick={(e) => {
              e.stopPropagation();
              jumpToBlock(note.anchor.start.b, { remember: true });
            }}
            aria-label={t("note.goToPara", { n: n ?? 0 })}
            data-tip={t("note.showInText")}
          >
            {where}
          </button>
        )}
        <button
          type="button"
          aria-label={t("note.delete")}
          data-tip={t("note.delete")}
          onClick={(e) => {
            e.stopPropagation();
            updateHighlight(note.articleId, note.id, { note: undefined });
            setUI({ activeHighlight: null });
          }}
          className="ml-auto -mr-1 grid size-6 place-items-center rounded-md text-ink-4 transition-colors hover:bg-sunk hover:text-ink"
        >
          <Trash2 size={14} />
        </button>
        <button
          type="button"
          aria-label={t("note.collapse")}
          data-tip={t("note.collapseShort")}
          data-tip-kbd="Esc"
          onClick={(e) => {
            e.stopPropagation();
            commit(true);
          }}
          className="-mr-1.5 grid size-6 place-items-center rounded-md text-ink-4 transition-colors hover:bg-sunk hover:text-ink"
        >
          <ChevronsDownUp size={14} />
        </button>
      </header>

      <p className="mb-2.5 line-clamp-2 border-l-2 border-[var(--note-c)] pl-2.5 font-serif text-[15px] leading-snug text-ink-3">
        {note.anchor.quote}
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit(false);
        }}
      >
        <textarea
          ref={areaRef}
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (dirty) commit(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              commit(true);
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commit(false);
            }
          }}
          placeholder={t("lens.noteEdit")}
          aria-label={t("lens.noteInputAria")}
          className="note-text block max-h-[240px] min-h-[56px] w-full resize-none rounded-[10px] border border-rule bg-bg px-2.5 py-2 text-ink outline-none transition-colors focus:border-rule-strong placeholder:text-ink-4"
        />
        <footer className="mt-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("lens.highlight")}>
            {MARKERS.map((m) => (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={(note.color ?? "yellow") === m.key}
                aria-label={t("lens.highlightIn", { color: m.label })}
                data-tip={m.label}
                onClick={() => setColor(m.key)}
                className="grid size-6 place-items-center rounded-full transition-transform active:scale-90"
              >
                <span
                  className={`size-3 rounded-full ${
                    (note.color ?? "yellow") === m.key ? "shadow-[0_0_0_2px_var(--bg-raised),0_0_0_3.5px_var(--ink-3)]" : ""
                  }`}
                  style={{ background: m.color }}
                />
              </button>
            ))}
          </div>
          <button
            type="submit"
            aria-label={t("lens.keepNote")}
            className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium transition-colors ${
              dirty
                ? "bg-ink text-bg"
                : saved
                  ? "bg-sunk text-good"
                  : "border border-rule text-ink-3 hover:border-rule-strong hover:text-ink"
            }`}
          >
            <Check size={13} strokeWidth={2.3} aria-hidden />
            {saved ? t("learning.saved") : t("lens.keep")}
          </button>
        </footer>
      </form>
    </article>
  );
});
