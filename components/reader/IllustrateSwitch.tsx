"use client";

import { ImagePlus } from "lucide-react";
import { useI18n } from "@/lib/ui-lang";

/** One-shot toggle to ask for an illustrated explanation alongside the answer. */
export function IllustrateSwitch({
  on,
  onChange,
  tone = "plain",
  compact = false,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  tone?: "plain" | "lens";
  compact?: boolean;
}) {
  const { t } = useI18n();
  const lens = tone === "lens";
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={t("illustrate.toggle")}
      data-tip={on ? t("illustrate.on") : t("illustrate.off")}
      data-tip-hint={on ? t("illustrate.onHint") : t("illustrate.offHint")}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={`flex shrink-0 items-center justify-center gap-1 rounded-[8px] font-medium transition-colors ${
        compact ? "size-6" : "h-7 px-2 text-[11.5px]"
      } ${
        on
          ? lens
            ? "bg-lens-fg text-lens"
            : "bg-rubric-wash text-rubric-text ring-1 ring-[var(--rubric-line)]"
          : lens
            ? "text-lens-mute hover:text-lens-fg"
            : "text-ink-3 hover:bg-sunk hover:text-ink"
      }`}
    >
      <ImagePlus size={compact ? 14 : 13} strokeWidth={2} aria-hidden />
      {!compact && t("illustrate.label")}
    </button>
  );
}
