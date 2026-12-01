"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Expand, ImageIcon, Sparkles, X } from "lucide-react";
import { openKeyMenu } from "@/lib/ask";
import { cachedGlossImageUrl, loadGlossImage } from "@/lib/gloss-images";
import type { GlossImage } from "@/lib/models";
import { useI18n } from "@/lib/ui-lang";

function FigureItem({
  articleId,
  image,
  compact = false,
}: {
  articleId: string;
  image: GlossImage;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(() => cachedGlossImageUrl(image.id));
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const hit = cachedGlossImageUrl(image.id);
    if (hit) {
      setUrl(hit);
      setMissing(false);
      return;
    }
    void loadGlossImage(articleId, image.id, image.assetId).then((resolved) => {
      if (cancelled) return;
      if (resolved) {
        setUrl(resolved);
        setMissing(false);
      } else {
        setMissing(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [articleId, image.id, image.assetId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const downloadImage = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = `gloss-${image.id}.png`;
    a.click();
  };

  if (missing) {
    return (
      <figure className="gloss-figure flex items-center gap-2 px-3 py-2.5 text-[12px] text-ink-3">
        <ImageIcon size={14} className="shrink-0 text-ink-4" aria-hidden />
        <span>{image.caption || t("gloss.imageUnavailable")}</span>
      </figure>
    );
  }

  return (
    <>
      <figure className="gloss-figure group/fig">
        {url ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(true);
            }}
            aria-label={t("gloss.imageZoom")}
            className="relative block w-full overflow-hidden bg-sunk/40 text-left focus-visible:outline-none"
          >
            <img
              src={url}
              alt={image.caption || image.prompt}
              loading="lazy"
              decoding="async"
              draggable={false}
              className={`block w-full object-cover transition-transform duration-300 group-hover/fig:scale-[1.015] ${compact ? "max-h-[200px]" : "max-h-[340px]"}`}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute right-2 top-2 grid size-7 place-items-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/fig:opacity-100"
            >
              <Expand size={13} />
            </span>
          </button>
        ) : (
          <div className="gloss-figure-loading aspect-square w-full" aria-hidden />
        )}
        {image.caption && (
          <figcaption className="flex items-start justify-between gap-2 border-t border-rule px-2.5 py-1.5 text-[12px] leading-snug text-ink-3">
            <span className="min-w-0 flex-1">{image.caption}</span>
            {url && (
              <button
                type="button"
                onClick={downloadImage}
                aria-label={t("gloss.imageDownload")}
                data-tip={t("gloss.imageDownload")}
                className="-mr-1 grid size-5 shrink-0 place-items-center rounded text-ink-4 transition-colors hover:bg-sunk hover:text-ink"
              >
                <Download size={12} />
              </button>
            )}
          </figcaption>
        )}
      </figure>

      {open &&
        url &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={image.caption || t("gloss.imageZoom")}
            className="gloss-lightbox"
            onClick={() => setOpen(false)}
          >
            <div className="gloss-lightbox-inner" onClick={(e) => e.stopPropagation()}>
              <div className="gloss-lightbox-bar">
                <span className="min-w-0 flex-1 truncate text-[13px] text-white/85">
                  {image.caption || ""}
                  {image.model && <span className="ml-2 text-[11.5px] text-white/50">{image.model}</span>}
                </span>
                <button
                  type="button"
                  onClick={downloadImage}
                  aria-label={t("gloss.imageDownload")}
                  className="grid size-8 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
                >
                  <Download size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label={t("gloss.imageClose")}
                  className="grid size-8 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
                >
                  <X size={16} />
                </button>
              </div>
              <img
                src={url}
                alt={image.caption || image.prompt}
                className="max-h-[calc(100dvh-110px)] max-w-[min(92vw,960px)] rounded-xl object-contain shadow-2xl"
              />
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export function GlossImages({
  articleId,
  images,
  generating,
  error,
  needImageModel,
  compact = false,
}: {
  articleId: string;
  images?: GlossImage[];
  generating?: boolean;
  error?: string;
  needImageModel?: boolean;
  compact?: boolean;
}) {
  const { t } = useI18n();
  if (!images?.length && !generating && !error) return null;

  return (
    <div className="my-2.5 space-y-2">
      {images?.map((img) => (
        <FigureItem key={img.id} articleId={articleId} image={img} compact={compact} />
      ))}
      {generating && (
        <div
          role="status"
          className="gloss-figure gloss-figure-loading flex items-center gap-2 px-3 py-3 text-[12.5px] text-ink-3"
        >
          <Sparkles size={14} className="shrink-0 animate-pulse text-rubric-text" aria-hidden />
          <span>{t("gloss.generatingImage")}</span>
        </div>
      )}
      {error && (
        <div className="rounded-[10px] border border-rule bg-sunk/50 px-3 py-2 text-[12px] leading-snug text-ink-3">
          <p className="text-rubric-text">{error}</p>
          {needImageModel && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openKeyMenu("image");
              }}
              className="mt-1.5 inline-flex h-7 items-center rounded-full bg-ink px-3 text-[11.5px] font-medium text-bg transition-transform active:scale-[0.97]"
            >
              {t("gloss.configureImageModel")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
