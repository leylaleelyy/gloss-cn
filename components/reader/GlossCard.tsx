"use client";

import { Show, SignInButton } from "@/components/account/Auth";
import { forwardRef, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowUp, Check, ChevronsDownUp, Copy, CornerDownRight, ImageIcon, ImagePlus, RotateCcw, Square, Trash2 } from "lucide-react";
import { ACTIONS } from "@/lib/actions";
import { actionLabel, useI18n } from "@/lib/ui-lang";
import { followUp, illustrateGloss, openKeyMenu, openRelatedGloss, retry, stopGloss } from "@/lib/ask";
import { MODELS } from "@/lib/models";
import { useStore, type Gloss, type Turn } from "@/lib/store";
import { undash } from "@/lib/article";
import { Answer, keyLine, Sources, unmark } from "./Answer";
import { GlossImages, GlossImageThumbs } from "./GlossImages";
import { IllustrateSwitch } from "./IllustrateSwitch";
import { AnalysisContent, WordCard } from "./LearningContent";
import { useLearning } from "@/lib/learning-store";
import { learningSource } from "@/lib/learning-source";
import { Writing } from "./Writing";
import { fmtCost, fmtTokens, useReader } from "./context";

type Props = {
  gloss: Gloss;
  active: boolean;
  hover: boolean;
  entering: boolean;
  /** In a crowded stretch of margin, single-turn notes show just their question; learning and multi-turn notes retain summaries. */
  mini?: boolean;
  /** "margin" cards are absolutely placed; "sheet" and "list" flow normally. */
  variant: "margin" | "sheet" | "list";
  /** Where a margin card stands; unknown until the margin is laid out, and hidden till then. */
  top?: number;
  /** A margin card's first placement: it appears in its place instead of gliding there from the top. */
  fresh?: boolean;
  onActivate: () => void;
};

function Receipt({ t }: { t: Turn }) {
  if (!t.usage) return <span>{t.model}</span>;
  const u = t.usage;
  return (
    <span data-tip={`${u.promptTokens.toLocaleString()} prompt tokens, ${u.cachedTokens.toLocaleString()} cached, ${u.completionTokens} written`}>
      {t.model}
      <span className="mx-1.5 text-ink-4/70">/</span>
      {fmtTokens(u.promptTokens)} in{u.cachedTokens > 0 ? ` (${Math.round((u.cachedTokens / Math.max(1, u.promptTokens)) * 100)}% cached)` : ""}, {u.completionTokens} out
      <span className="mx-1.5 text-ink-4/70">/</span>
      {fmtCost(u.costUsd)}
    </span>
  );
}


/** Free answers are spent: the way to keep going is the reader's own key, or, signed out, signing in for more. */
function KeyButton() {
  return (
    <span className="mt-2.5 flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={openKeyMenu}
        className="inline-flex h-8 items-center rounded-full bg-ink px-3.5 text-[12.5px] font-medium text-bg transition-transform active:scale-[0.97]"
      >
        Add your AI provider settings
      </button>
      <Show when="signed-out">
        <SignInButton mode="modal">
          <button type="button" className="inline-flex h-8 items-center rounded-full border border-rule px-3.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink">
            Sign in
          </button>
        </SignInButton>
      </Show>
    </span>
  );
}

/**
 * Place cards atomically with their measured heights, so expanding content
 * never crosses siblings while their positions catch up.
 */
export function marginStyle(top: number | undefined, fresh: boolean): CSSProperties {
  return {
    transform: `translateY(${Math.round(top ?? 0)}px)`,
    ...(top === undefined ? { visibility: "hidden" } : null),
    ...(fresh ? { transition: "none" } : null),
  };
}

function TurnBody({ t: turn, articleId }: { t: Turn; articleId: string }) {
  const { t } = useI18n();
  if (turn.error && !turn.content && !turn.images?.length)
    return (
      <>
        <p className="text-[13.5px] text-rubric-text">{turn.error}</p>
        {turn.needKey && <KeyButton />}
      </>
    );
  if (turn.streaming && !turn.content && !turn.images?.length)
    return (
      <>
        {turn.searching && <p className="mb-2 text-[12.5px] text-ink-3">{t("gloss.searching")}</p>}
        {turn.generatingImage ? (
          <GlossImages articleId={articleId} generating />
        ) : (
          <Writing />
        )}
      </>
    );
  return (
    <>
      <GlossImages
        articleId={articleId}
        images={turn.images}
        generating={turn.generatingImage}
        error={turn.imageError}
        needImageModel={turn.needImageModel}
      />
      {turn.content ? <Answer text={turn.content} streaming={turn.streaming} sources={turn.sources} /> : turn.streaming && !turn.generatingImage ? <Writing /> : null}
      {turn.truncated && <p className="mt-2 text-[12.5px] text-rubric-text">{t("gloss.truncated")}</p>}
      {turn.error && <p className="mt-2 text-[12.5px] text-rubric-text">{turn.error}</p>}
      {!turn.streaming && turn.sources?.length ? <Sources sources={turn.sources} /> : null}
    </>
  );
}

export const GlossCard = forwardRef<HTMLElement, Props>(function GlossCard({ gloss, active, hover, entering, mini = false, variant, top, fresh = false, onActivate }, ref) {
  const { ix, jumpToBlock } = useReader();
  const { lang, t } = useI18n();
  const removeGloss = useStore((s) => s.removeGloss);
  const setUI = useStore((s) => s.setUI);
  const [draft, setDraft] = useState("");
  const [illustrate, setIllustrate] = useState(false);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const definitionDisplay = useLearning(s => s.preferences.display);
  const first = gloss.turns[0];
  const meaning = first.definition;
  const definitionLines = meaning ? [...new Set((definitionDisplay === "english" ? [meaning.english] : definitionDisplay === "native" ? [meaning.native || meaning.english] : [meaning.native, meaning.english]).filter(Boolean))] : [];
  const last = gloss.turns[gloss.turns.length - 1];
  const busy = gloss.turns.some((t) => t.streaming || t.generatingImage);
  const allImages = useMemo(() => gloss.turns.flatMap((t) => t.images ?? []), [gloss.turns]);
  const hasImages = allImages.length > 0;
  const collapsed = variant === "margin" && !active;
  const blockId = gloss.anchor?.start.b ?? gloss.at;
  const n = blockId ? ix.numbers.get(blockId) : undefined;
  const nEnd = gloss.anchor ? ix.numbers.get(gloss.anchor.end.b) : undefined;
  const label = gloss.imageBlock ? "图片讲解" : gloss.anchor ? actionLabel(lang, gloss.action) : t("gloss.wholeText");

  useEffect(() => {
    if (entering) {
      const t = setTimeout(() => setUI({ enteringGloss: null }), 600);
      return () => clearTimeout(t);
    }
  }, [entering, setUI]);

  const submit = () => {
    const q = draft.trim();
    if (!q || busy) return;
    followUp(ix, gloss.id, q, undefined, illustrate ? "force" : undefined);
    setDraft("");
    setIllustrate(false);
  };

  const copy = async () => {
    const text = gloss.turns
      .filter((t) => t.content)
      .map((t) => (t.role === "user" ? `Q: ${t.content}` : undash(unmark(t.content))))
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(gloss.anchor ? `“${gloss.anchor.quote}”\n\n${text}` : text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {}
  };

  const style = variant === "margin" ? marginStyle(top, fresh) : undefined;
  const follow = Math.floor((gloss.turns.length - 1) / 2);
  const where = n !== undefined ? `\u00b6${n}${nEnd && nEnd !== n ? `-${nEnd}` : ""}` : null;

  // Closed: the question, and under it the one line that answers it.
  if (collapsed) {
    return (
      <article
        ref={ref}
        data-gloss={gloss.id}
        data-action={gloss.action}
        aria-label={t("gloss.openAria", { label: gloss.question ?? label, n: n ? `, ¶${n}` : "" })}
        role="button"
        tabIndex={0}
        className={["gloss is-collapsed", mini ? "is-mini" : "", hover ? "is-hover" : "", entering ? "is-entering" : ""].join(" ")}
        style={style}
        onClick={onActivate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onActivate();
          }
        }}
        onMouseEnter={() => setUI({ hoverGloss: gloss.id })}
        onMouseLeave={() => setUI({ hoverGloss: null })}
      >
        <div className="flex items-baseline gap-2">
          <p className={`min-w-0 flex-1 ${gloss.action === "ask" ? "line-clamp-2 text-rubric-text" : "truncate text-ink"} text-[13.5px] font-medium leading-[1.4]`}>
            {gloss.action === "define" ? <span className="text-[12px] font-normal text-ink-3">{meaning?.word || gloss.anchor?.quote || label}</span> : gloss.question ?? (
              <>
                <span className="text-rubric-text">{label}</span>
                {gloss.anchor && <span className="font-normal text-ink-2">{` \u201c${gloss.anchor.quote}\u201d`}</span>}
              </>
            )}
          </p>
          {hasImages && (
            <span className="shrink-0 text-rubric-text/80" data-tip={t("gloss.hasImage")} aria-label={t("gloss.hasImage")}>
              <ImageIcon size={12} aria-hidden />
            </span>
          )}
          {follow > 0 && (
            <span className="shrink-0 text-[11px] tabular-nums text-ink-4" data-tip={t(follow > 1 ? "gloss.followUpsPlural" : "gloss.followUps", { count: follow })}>
              +{follow}
            </span>
          )}
          {where && <span className="shrink-0 text-[11px] tabular-nums text-ink-4">{where}</span>}
        </div>
        {gloss.action === "define" ? (
          definitionLines.length ? <div className="dictionary-preview mt-1">
            {definitionLines.map((line, i) => <p key={i} className={`line-clamp-3 text-[13.5px] leading-[1.5] ${i ? 'mt-1 text-ink-3' : 'text-ink'}`}>{line}</p>)}
          </div> : <Gist t={first} />
        ) : (follow > 0 || !mini || gloss.action === "ask" || gloss.action === "explain" || gloss.action === "simplify" || gloss.action === "illustrate") && <Gist t={first} prominent={gloss.action === "explain" || gloss.action === "simplify"} />}
        {hasImages ? (
          <GlossImageThumbs articleId={gloss.articleId} images={allImages} />
        ) : gloss.turns.some((t) => t.generatingImage) ? (
          <div className="gloss-figure gloss-figure-loading mt-2 px-2.5 py-2 text-[11.5px] text-ink-3">
            {t("gloss.generatingImage")}
          </div>
        ) : null}
        {gloss.turns.slice(1).map((turn, index) => {
          if (turn.role !== "user") return null;
          const answer = gloss.turns[index + 2];
          return <div key={index} className="follow-up-summary mt-2 border-t border-rule pt-2">
            <p className="line-clamp-2 text-[12.5px] font-medium leading-[1.45] text-ink-2">{turn.content}</p>
            {answer?.role === "assistant" ? <Gist t={answer} /> : <p className="mt-1 text-[12px] text-ink-3">等待回答…</p>}
          </div>;
        })}
      </article>
    );
  }

  return (
    <article
      ref={ref}
      data-gloss={gloss.id}
      data-action={gloss.action}
      aria-label={t("gloss.openAria", { label, n: n ? `, ¶${n}` : "" })}
      className={[
        variant === "margin" ? "gloss gloss-margin" : "gloss !relative !transform-none",
        active ? "is-active" : "",
        hover ? "is-hover" : "",
        entering ? "is-entering" : "",
      ].join(" ")}
      style={style}
      onMouseEnter={() => setUI({ hoverGloss: gloss.id })}
      onMouseLeave={() => setUI({ hoverGloss: null })}
    >
      <header className="mb-2 flex h-5 items-center gap-2 text-[12px] leading-none">
        <span className="font-semibold text-rubric-text">{label}</span>
        {where && (
          <button
            type="button"
            className="cite !text-[11px]"
            onClick={(e) => {
              e.stopPropagation();
              if (blockId) jumpToBlock(blockId, { remember: true });
            }}
            aria-label={t("gloss.goToPara", { n: n ?? 0 })}
            data-tip={t("gloss.showInText")}
          >
            {where}
          </button>
        )}
        {follow > 0 && <span className="text-ink-4">{t(follow > 1 ? "gloss.followUpsPlural" : "gloss.followUps", { count: follow })}</span>}
        {variant === "margin" && (
          <button
            type="button"
            aria-label={t("gloss.collapseAria")}
            data-tip={t("gloss.collapse")}
            data-tip-kbd="Esc"
            onClick={(e) => {
              e.stopPropagation();
              setUI({ activeGloss: null });
            }}
            className="-mr-1.5 ml-auto grid size-6 place-items-center rounded-md text-ink-4 transition-colors hover:bg-sunk hover:text-ink"
          >
            <ChevronsDownUp size={14} />
          </button>
        )}
      </header>

      {gloss.anchor && gloss.action !== "ask" && (
        <p className="mb-2.5 line-clamp-2 border-l-2 border-[var(--rubric-line)] pl-2.5 font-serif text-[15px] leading-snug text-ink-3">{gloss.anchor.quote}</p>
      )}
      {gloss.question && <p className="mb-1.5 text-[14px] font-medium leading-snug text-ink">{gloss.question}</p>}

      <div className="gloss-body">
        {first.definition && gloss.anchor ? (
          <>
            <GlossImages articleId={gloss.articleId} images={first.images} generating={first.generatingImage} error={first.imageError} needImageModel={first.needImageModel} />
            <div className="study-inline dictionary-content">
              <WordCard word={first.definition} source={learningSource(ix, gloss.anchor)} surface={gloss.anchor.quote.length <= 120 ? gloss.anchor.quote : first.definition.word} />
            </div>
          </>
        ) : first.analysis && gloss.anchor ? (
          <>
            <GlossImages articleId={gloss.articleId} images={first.images} generating={first.generatingImage} error={first.imageError} needImageModel={first.needImageModel} />
            <AnalysisContent analysis={first.analysis} source={learningSource(ix, gloss.anchor)} />
          </>
        ) : (
          <TurnBody t={first} articleId={gloss.articleId} />
        )}
      </div>

      {gloss.turns.slice(1).map((t, i) =>
        t.role === "user" ? (
          <p key={i} className="mt-3.5 flex gap-1.5 border-t border-rule pt-3 text-[13.5px] font-medium leading-snug text-ink">
            <CornerDownRight size={14} className="mt-[2px] shrink-0 text-ink-4" aria-hidden />
            {t.content}
          </p>
        ) : (
          <div key={i} className="gloss-body mt-1.5">
            <TurnBody t={t} articleId={gloss.articleId} />
          </div>
        )
      )}

      {active && variant !== "list" && (
        <>
          {gloss.anchor && ["explain", "simplify", "define", "illustrate"].includes(gloss.action) && <div className="related-reading-actions">
            {(["explain", "define", "simplify", "illustrate"] as const).filter(action => action !== gloss.action).map(action => <button key={action} type="button" className="related-reading-action" onClick={() => openRelatedGloss(ix, gloss, action)}>
              {actionLabel(lang, action)} ↗
            </button>)}
          </div>}
          <footer className="mt-3 flex items-center gap-0.5 text-ink-3">
            <span className="min-w-0 flex-1 truncate text-[11.5px] tabular-nums text-ink-4">
              <Receipt t={last.role === "assistant" ? last : first} />
            </span>
            {busy ? (
              <IconBtn label={t("gloss.stop")} onClick={() => stopGloss(gloss.id)}>
                <Square size={12} fill="currentColor" />
              </IconBtn>
            ) : (
              <>
                {!gloss.imageBlock && (
                  <IconBtn
                    label={hasImages ? t("gloss.illustrateMore") : t("gloss.illustrate")}
                    onClick={() => void illustrateGloss(ix, gloss.id)}
                  >
                    <ImagePlus size={14} />
                  </IconBtn>
                )}
                <IconBtn label={t("gloss.retry")} onClick={() => retry(ix, gloss.id)}>
                  <RotateCcw size={14} />
                </IconBtn>
                <IconBtn label={copied ? t("gloss.copied") : t("gloss.copy")} onClick={copy}>
                  {copied ? <Check size={14} className="text-good" /> : <Copy size={14} />}
                </IconBtn>
                <IconBtn
                  label={t("gloss.delete")}
                  onClick={() => {
                    stopGloss(gloss.id);
                    removeGloss(gloss.articleId, gloss.id);
                  }}
                >
                  <Trash2 size={14} />
                </IconBtn>
              </>
            )}
          </footer>
          <form
            className="mt-2.5 flex items-center gap-1.5 rounded-[10px] border border-rule bg-bg px-2.5 transition-colors focus-within:border-rule-strong"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  inputRef.current?.blur();
                }
              }}
              placeholder={t("gloss.followUp")}
              aria-label={t("gloss.followUpAria")}
              enterKeyHint="send"
              className="h-9 min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none focus-visible:outline-none placeholder:text-ink-4"
            />
            {!gloss.imageBlock && <IllustrateSwitch compact on={illustrate} onChange={setIllustrate} />}
            <button
              type="submit"
              disabled={!draft.trim() || busy}
              aria-label={t("gloss.sendFollowUp")}
              data-tip={t("gloss.sendFollowUp")}
              data-tip-kbd={"\u21b5"}
              className="grid size-6 place-items-center rounded-md bg-ink text-bg transition-opacity disabled:opacity-20"
            >
              <ArrowUp size={14} strokeWidth={2.4} />
            </button>
          </form>
        </>
      )}
    </article>
  );
});

/** The closed note's second line: the key answer, or the pen still writing. */
function Gist({ t, prominent = false }: { t: Turn; prominent?: boolean }) {
  const line = useMemo(() => t.analysis?.simplified?.trim() || t.analysis?.translation?.trim() || t.analysis?.backbone?.trim() || keyLine(t.content), [t.analysis, t.content]);
  if (t.error && !t.content && !t.analysis) return <p className="mt-1 line-clamp-1 text-[13px] leading-[1.45] text-rubric-text">{t.error}</p>;
  if (t.streaming && !t.content && !t.analysis) return <span className="writing-line mt-2 block" aria-label="Writing" role="status" />;
  return line ? <p className={`note-summary mt-1 ${prominent ? "line-clamp-3 text-[13.5px] leading-[1.5] text-ink" : "line-clamp-2 text-[13px] leading-[1.45] text-ink-3"}`}>{line}</p> : null;
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="grid size-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-sunk hover:text-ink"
    >
      {children}
    </button>
  );
}
