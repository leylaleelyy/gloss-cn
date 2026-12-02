"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Cloud, Download, Expand, ImageIcon, RotateCw, Sparkles, X, ZoomIn, ZoomOut } from "lucide-react";
import { openKeyMenu } from "@/lib/ask";
import {
  cachedGlossImageMime,
  cachedGlossImageUrl,
  extensionForMime,
  getGlossImageBlob,
  loadGlossImage,
} from "@/lib/gloss-images";
import { useGoogleAuth } from "@/lib/google-auth";
import type { GlossImage } from "@/lib/models";
import { useSyncStatus } from "@/lib/sync-status";
import { useI18n } from "@/lib/ui-lang";

function fileNameFor(image: GlossImage, mime?: string | null): string {
  const ext = extensionForMime(mime);
  const raw = (image.caption || "")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return `${raw || `gloss-${image.id}`}.${ext}`;
}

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
  const userSub = useGoogleAuth((s) => (url ? "" : s.user?.sub ?? ""));
  const syncAt = useSyncStatus((s) => (url ? 0 : s.state === "synced" ? s.at : 0));
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const hit = cachedGlossImageUrl(image.id);
    if (hit) {
      setUrl(hit);
      setMissing(false);
      return;
    }
    setMissing(false);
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
  }, [articleId, image.id, image.assetId, userSub, syncAt, retryCount]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        setZoomed(false);
      } else if (e.key === "+" || e.key === "=") {
        e.stopPropagation();
        setZoomed(true);
      } else if (e.key === "-" || e.key === "0") {
        e.stopPropagation();
        setZoomed(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const markSaved = () => {
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  };

  const downloadImage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!url) return;
    const blob = await getGlossImageBlob(articleId, image.id, image.assetId);
    const mime = blob?.type || cachedGlossImageMime(image.id) || "image/png";
    const filename = fileNameFor(image, mime);

    // On iPad/iOS touch browsers, Web Share with files opens the native sheet ("Save Image" to Photos).
    const isTouch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
    if (isTouch && blob && typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof File !== "undefined") {
      try {
        const file = new File([blob], filename, { type: mime });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: image.caption || filename });
          markSaved();
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }

    const href = blob ? URL.createObjectURL(blob) : url;
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (blob) window.setTimeout(() => URL.revokeObjectURL(href), 1500);
    markSaved();
  };

  if (missing) {
    return (
      <figure className="gloss-figure flex items-center justify-between gap-2 px-3 py-2.5 text-[12px] text-ink-3">
        <span className="flex min-w-0 items-center gap-2">
          <ImageIcon size={14} className="shrink-0 text-ink-4" aria-hidden />
          <span className="truncate">{image.caption || t("gloss.imageUnavailable")}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setRetryCount((n) => n + 1);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rule px-2 py-0.5 text-[11px] text-ink-2 transition-colors hover:bg-sunk hover:text-ink"
        >
          <RotateCw size={11} aria-hidden />
          {t("gloss.imageRetry")}
        </button>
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
              setZoomed(false);
              setOpen(true);
            }}
            aria-label={t("gloss.imageZoom")}
            className="relative flex w-full cursor-zoom-in items-center justify-center overflow-hidden bg-sunk/35 text-left focus-visible:outline-none"
          >
            <img
              src={url}
              alt={image.caption || image.prompt}
              loading="lazy"
              decoding="async"
              draggable={false}
              className={`mx-auto block h-auto w-auto max-w-full object-contain transition-transform duration-300 group-hover/fig:scale-[1.01] ${
                compact ? "max-h-[min(42dvh,320px)]" : "max-h-[min(56dvh,480px)]"
              }`}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute right-2 top-2 inline-flex h-7 items-center gap-1 rounded-full bg-black/55 px-2.5 text-[11px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/fig:opacity-100 [@media(hover:none)]:opacity-90"
            >
              <Expand size={12} />
              <span>{t("gloss.imageZoom")}</span>
            </span>
          </button>
        ) : (
          <div className="gloss-figure-loading h-[200px] w-full" aria-hidden />
        )}
        {(image.caption || url) && (
          <figcaption className="flex items-center justify-between gap-2 border-t border-rule px-2.5 py-1.5 text-[12px] leading-snug text-ink-3">
            <span className="min-w-0 flex-1 truncate">{image.caption || image.model || t("gloss.hasImage")}</span>
            <span className="flex shrink-0 items-center gap-1">
              {image.assetId && (
                <span title="Synced" aria-hidden className="grid size-5 place-items-center text-ink-4/80">
                  <Cloud size={11} />
                </span>
              )}
              {url && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomed(false);
                    setOpen(true);
                  }}
                  aria-label={t("gloss.imageZoom")}
                  data-tip={t("gloss.imageZoom")}
                  className="grid size-6 shrink-0 place-items-center rounded text-ink-4 transition-colors hover:bg-sunk hover:text-ink"
                >
                  <Expand size={12} />
                </button>
              )}
              {url && (
                <button
                  type="button"
                  onClick={downloadImage}
                  aria-label={t("gloss.imageDownload")}
                  data-tip={saved ? t("gloss.imageSaved") : t("gloss.imageDownload")}
                  className="-mr-1 inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] text-ink-3 transition-colors hover:bg-sunk hover:text-ink"
                >
                  {saved ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Download size={12} />}
                  <span>{saved ? t("gloss.imageSaved") : t("gloss.imageDownload")}</span>
                </button>
              )}
            </span>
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
            onClick={() => {
              setOpen(false);
              setZoomed(false);
            }}
          >
            <div className="gloss-lightbox-inner" onClick={(e) => e.stopPropagation()}>
              <div className="gloss-lightbox-bar">
                <span className="min-w-0 flex-1 truncate text-[13px] text-white/90">
                  {image.caption || t("gloss.hasImage")}
                  {image.model && <span className="ml-2 text-[11.5px] text-white/55">{image.model}</span>}
                </span>
                <button
                  type="button"
                  onClick={() => setZoomed((z) => !z)}
                  aria-label={zoomed ? t("gloss.imageZoomOut") : t("gloss.imageZoomIn")}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/12 px-3 text-[12px] font-medium text-white transition-colors hover:bg-white/22"
                >
                  {zoomed ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
                  <span className="hidden sm:inline">{zoomed ? t("gloss.imageZoomOut") : t("gloss.imageZoomIn")}</span>
                </button>
                <button
                  type="button"
                  onClick={downloadImage}
                  aria-label={t("gloss.imageDownload")}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/12 px-3 text-[12px] font-medium text-white transition-colors hover:bg-white/22"
                >
                  {saved ? <Check size={14} /> : <Download size={14} />}
                  <span>{saved ? t("gloss.imageSaved") : t("gloss.imageDownload")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setZoomed(false);
                  }}
                  aria-label={t("gloss.imageClose")}
                  className="grid size-8 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22"
                >
                  <X size={16} />
                </button>
              </div>
              <div className={`gloss-lightbox-stage ${zoomed ? "is-zoomed" : ""}`}>
                <img
                  src={url}
                  alt={image.caption || image.prompt}
                  onClick={() => setZoomed((z) => !z)}
                  className={
                    zoomed
                      ? "max-w-none cursor-zoom-out rounded-xl shadow-2xl"
                      : "h-auto w-auto max-h-[calc(100dvh-120px)] max-w-full cursor-zoom-in rounded-xl object-contain shadow-2xl"
                  }
                  style={zoomed ? { width: "min(200vw, 1800px)", height: "auto" } : undefined}
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

const ThumbTile = memo(function ThumbTile({ articleId, image, single }: { articleId: string; image: GlossImage; single: boolean }) {
  const [url, setUrl] = useState<string | null>(() => cachedGlossImageUrl(image.id));
  const userSub = useGoogleAuth((s) => (url ? "" : s.user?.sub ?? ""));
  const syncAt = useSyncStatus((s) => (url ? 0 : s.state === "synced" ? s.at : 0));

  useEffect(() => {
    let cancelled = false;
    const hit = cachedGlossImageUrl(image.id);
    if (hit) {
      setUrl(hit);
      return;
    }
    void loadGlossImage(articleId, image.id, image.assetId).then((resolved) => {
      if (!cancelled && resolved) setUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [articleId, image.id, image.assetId, userSub, syncAt]);

  return (
    <div
      className={`flex items-center justify-center overflow-hidden rounded-[8px] border border-rule bg-sunk/40 ${
        single ? "h-[116px] w-full p-1" : "h-[76px] min-w-0 flex-1 p-0.5"
      }`}
    >
      {url ? (
        <img
          src={url}
          alt={image.caption || image.prompt}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="h-full w-auto max-w-full rounded-[5px] object-contain"
        />
      ) : (
        <div className="gloss-figure-loading h-full w-full rounded-[5px]" aria-hidden />
      )}
    </div>
  );
});

/** Compact thumbnail strip rendered inside collapsed margin cards that contain illustrations. */
export function GlossImageThumbs({ articleId, images }: { articleId: string; images: GlossImage[] }) {
  if (!images.length) return null;
  const shown = images.slice(0, 3);
  const extra = images.length - shown.length;
  return (
    <div className="gloss-thumbs mt-2 flex items-center gap-1.5" aria-hidden>
      {shown.map((img) => (
        <ThumbTile key={img.id} articleId={articleId} image={img} single={shown.length === 1} />
      ))}
      {extra > 0 && (
        <span className="grid h-[76px] w-9 shrink-0 place-items-center rounded-[8px] border border-rule bg-sunk text-[11px] font-medium tabular-nums text-ink-3">
          +{extra}
        </span>
      )}
    </div>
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
