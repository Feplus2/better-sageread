import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { registerMobileBackHandler } from "@/utils/android-back";
import { Check, ChevronDown, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type MobileOption<T extends string | number> = {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
};

export function MobileBottomSheet({
  open,
  title,
  onClose,
  children,
  className = "",
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.OVERLAY, () => {
      onClose();
      return true;
    });
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;
  const host = document.querySelector(".m-app") ?? document.body;
  return createPortal(
    <div className="m-bottom-sheet-layer">
      <button type="button" className="m-bottom-sheet-scrim" onClick={onClose} aria-label={`关闭${title}`} />
      <section className={`m-bottom-sheet ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="m-bottom-sheet-handle" />
        <header className="m-bottom-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="m-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={20} />
          </button>
        </header>
        <div ref={bodyRef} className="m-bottom-sheet-body-wrap">
          {children}
          <MobileOverlayScrollbar scrollerRef={bodyRef} />
        </div>
      </section>
    </div>,
    host,
  );
}

export default function MobileOptionPickerSheet<T extends string | number>({
  open,
  title,
  hint,
  options,
  value,
  onChange,
  onClose,
  footer,
}: {
  open: boolean;
  title: string;
  hint?: string;
  options: readonly MobileOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  onClose: () => void;
  footer?: ReactNode;
}) {
  return (
    <MobileBottomSheet open={open} title={title} onClose={onClose} className="m-option-picker">
      {hint ? <p className="m-bottom-sheet-hint">{hint}</p> : null}
      <div className="m-option-list" role="radiogroup" aria-label={title}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={option.disabled}
              className={`m-option-row${selected ? " is-active" : ""}`}
              onClick={() => {
                onChange(option.value);
                onClose();
              }}
            >
              <span className="m-option-copy">
                <strong>{option.label}</strong>
                {option.description ? <span>{option.description}</span> : null}
              </span>
              {selected ? <Check size={18} /> : null}
            </button>
          );
        })}
      </div>
      {footer}
    </MobileBottomSheet>
  );
}

export function MobileOptionPickerButton({
  label,
  onClick,
  compact = false,
  disabled = false,
  ariaLabel,
}: {
  label: string;
  onClick: () => void;
  compact?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      className={`settings-picker-btn${compact ? " is-compact" : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel ?? label}
    >
      <span className="settings-picker-label">{label}</span>
      <span className="settings-picker-chevron">
        <ChevronDown size={15} />
      </span>
    </button>
  );
}
