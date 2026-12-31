import MobileAutoResizeTextarea from "@/components/mobile/mobile-auto-resize-textarea";
import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import type { HighlightColor } from "@/types/book";
import { registerMobileBackHandler } from "@/utils/android-back";
import { Copy, NotebookPen, Quote } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const PRIMARY_DOTS: { id: HighlightColor; hex: string; label: string }[] = [
  { id: "yellow", hex: "#F2C452", label: "琥珀黄高亮" },
  { id: "green", hex: "#6AC48F", label: "翠绿高亮" },
  { id: "blue", hex: "#6FA0F5", label: "蔚蓝高亮" },
];

const ALL_SHEET_COLORS: { id: HighlightColor; hex: string; label: string }[] = [
  ...PRIMARY_DOTS,
  { id: "red", hex: "#EF7373", label: "珊瑚红高亮" },
  { id: "violet", hex: "#A78BFA", label: "浅紫高亮" },
];

export function MobileSelectionPill({
  x,
  y,
  highlightDisabled = false,
  onSelectColor,
  onCopy,
  onQuote,
  onNote,
  onClose,
}: {
  x: number;
  y: number;
  highlightDisabled?: boolean;
  onSelectColor: (color: HighlightColor) => void;
  onCopy: () => void;
  onQuote: () => void;
  onNote: () => void;
  onClose: () => void;
}) {
  useEffect(
    () =>
      registerMobileBackHandler(MOBILE_BACK_PRIORITY.SELECTION, () => {
        onClose();
        return true;
      }),
    [onClose],
  );

  if (typeof document === "undefined") return null;
  const host = document.querySelector(".m-app") ?? document.body;
  const width = 264;
  const left = Math.max(8, Math.min(x - width / 2, window.innerWidth - width - 8));
  const top = Math.max(12, Math.min(y - 52 > 12 ? y - 52 : y + 14, window.innerHeight - 60));

  return createPortal(
    <div className="m-selection-pill" role="toolbar" aria-label="划词操作" style={{ left, top }}>
      {PRIMARY_DOTS.map((dot) => (
        <button
          key={dot.id}
          type="button"
          className="m-selection-dot"
          disabled={highlightDisabled}
          style={{ background: dot.hex }}
          onClick={() => onSelectColor(dot.id)}
          aria-label={dot.label}
        />
      ))}
      <span className="m-selection-sep" aria-hidden="true" />
      <button type="button" className="m-selection-btn" onClick={onCopy}>
        <Copy size={13} />
        复制
      </button>
      <button type="button" className="m-selection-btn" onClick={onQuote}>
        <Quote size={13} />
        引用
      </button>
      <button type="button" className="m-selection-btn" onClick={onNote}>
        <NotebookPen size={13} />
        笔记
      </button>
    </div>,
    host,
  );
}

export function MobileHighlightSheet({
  open,
  quote,
  color,
  note,
  onChangeColor,
  onSaveNote,
  onDelete,
  onClose,
}: {
  open: boolean;
  quote: string;
  color: HighlightColor;
  note: string;
  onChangeColor: (color: HighlightColor) => void;
  onSaveNote: (note: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(note);
  useEffect(() => {
    if (open) setDraft(note);
  }, [note, open]);

  return (
    <MobileBottomSheet open={open} title="划线批注" onClose={onClose}>
      <div className="m-settings-form">
        <div className="m-hl-quote-box">{quote}</div>
        <div className="m-accent-swatches">
          {ALL_SHEET_COLORS.map((dot) => (
            <button
              key={dot.id}
              type="button"
              className={`m-swatch-dot${color === dot.id ? " is-active" : ""}`}
              style={{ "--swatch": dot.hex } as React.CSSProperties}
              onClick={() => onChangeColor(dot.id)}
              aria-label={dot.label}
            />
          ))}
        </div>
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            background: "var(--bg-subtle)",
            border: ".5px solid var(--hairline)",
          }}
        >
          <MobileAutoResizeTextarea
            value={draft}
            onValueChange={setDraft}
            placeholder="写下此刻的想法（可直接跳过）…"
            fullscreenTitle="编辑划线批注"
            minHeight={72}
            maxHeight={140}
            ariaLabel="划线批注内容"
          />
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            paddingTop: 4,
          }}
        >
          <button type="button" className="is-danger m-settings-inline-btn" onClick={onDelete}>
            移除划线
          </button>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="m-settings-action-btn"
              style={{ width: "auto", minHeight: 38, padding: "0 14px" }}
              onClick={onClose}
            >
              跳过
            </button>
            <button
              type="button"
              className="m-primary-action"
              style={{ minHeight: 38, padding: "0 16px" }}
              onClick={() => onSaveNote(draft.trim())}
            >
              保存想法
            </button>
          </div>
        </div>
      </div>
    </MobileBottomSheet>
  );
}
