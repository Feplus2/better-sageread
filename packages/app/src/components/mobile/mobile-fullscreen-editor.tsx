import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { insertTextAtSelection } from "@/components/mobile/mobile-ui";
import { useMobileVisualViewport } from "@/components/mobile/mobile-visual-viewport";
import { registerMobileBackHandler } from "@/utils/android-back";
import { Minimize2, Send } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type MobileFullscreenContent = (insert: (text: string) => void) => ReactNode;

export default function MobileFullscreenEditor({
  title,
  subtitle,
  value,
  onChange,
  onClose,
  initialCursor,
  onCursorChange,
  placeholder,
  content,
  footer,
  onSubmit,
  submitDisabled = false,
}: {
  title: string;
  subtitle?: string;
  value: string;
  onChange: (value: string) => void;
  onClose: () => void;
  initialCursor: { start: number; end: number };
  onCursorChange: (cursor: { start: number; end: number }) => void;
  placeholder?: string;
  content?: MobileFullscreenContent;
  footer?: ReactNode;
  onSubmit?: () => void;
  submitDisabled?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const initialCursorRef = useRef(initialCursor);
  const viewport = useMobileVisualViewport();

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(initialCursorRef.current.start, initialCursorRef.current.end);
  }, []);

  useEffect(
    () =>
      registerMobileBackHandler(MOBILE_BACK_PRIORITY.FULLSCREEN_COMPOSER, () => {
        onClose();
        return true;
      }),
    [onClose],
  );

  const rememberCursor = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    onCursorChange({ start: textarea.selectionStart, end: textarea.selectionEnd });
  };

  const insert = (text: string) => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? start;
    const next = insertTextAtSelection(value, start, end, text);
    onChange(next.value);
    onCursorChange({ start: next.selectionStart, end: next.selectionEnd });
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  };

  const overlay = (
    <section
      className="m-fullscreen-editor"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={
        viewport.height === null ? undefined : { top: viewport.offsetTop, height: viewport.height, bottom: "auto" }
      }
    >
      <header className="m-fullscreen-head">
        <div>
          <h2>{title}</h2>
          <span>{subtitle ? `${subtitle} · ${value.length} 字` : `${value.length} 字`}</span>
        </div>
        <button type="button" className="m-icon-btn" onClick={onClose} aria-label="收起全屏输入">
          <Minimize2 size={20} />
        </button>
      </header>
      {content ? <div className="m-fullscreen-context">{content(insert)}</div> : null}
      <div className="m-fullscreen-body">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            onCursorChange({ start: event.target.selectionStart, end: event.target.selectionEnd });
          }}
          onSelect={rememberCursor}
          onKeyUp={rememberCursor}
          onClick={rememberCursor}
          placeholder={placeholder}
          aria-label={`${title}正文`}
        />
        <MobileOverlayScrollbar scrollerRef={textareaRef} />
      </div>
      <footer className="m-fullscreen-foot">
        {footer ?? <span>内容实时同步，收起可继续编辑</span>}
        {onSubmit ? (
          <button
            type="button"
            className="m-pill-action"
            style={{
              background: "var(--accent)",
              color: "var(--accent-fg)",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
            }}
            onClick={() => {
              onSubmit();
              onClose();
            }}
            disabled={submitDisabled}
            aria-label="发送提问"
          >
            <Send size={15} />
            <span>发送提问</span>
          </button>
        ) : (
          <button type="button" className="m-pill-action" onClick={onClose}>
            完成
          </button>
        )}
      </footer>
    </section>
  );
  const host = document.querySelector(".m-app") ?? document.body;
  return createPortal(overlay, host);
}
