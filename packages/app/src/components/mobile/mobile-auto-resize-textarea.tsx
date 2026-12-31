import MobileFullscreenEditor, { type MobileFullscreenContent } from "@/components/mobile/mobile-fullscreen-editor";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { Maximize2 } from "lucide-react";
import {
  type KeyboardEventHandler,
  type ReactNode,
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface MobileAutoResizeTextareaProps {
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  textareaClassName?: string;
  minHeight?: number;
  maxHeight?: number;
  disabled?: boolean;
  fullscreenTitle?: string;
  fullscreenSubtitle?: string;
  fullscreenContent?: MobileFullscreenContent;
  fullscreenFooter?: ReactNode;
  onSubmit?: () => void;
  submitDisabled?: boolean;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  ariaLabel?: string;
}

const MobileAutoResizeTextarea = forwardRef<HTMLTextAreaElement, MobileAutoResizeTextareaProps>(
  function MobileAutoResizeTextarea(
    {
      value,
      onValueChange,
      placeholder,
      className = "",
      textareaClassName = "",
      minHeight = 24,
      maxHeight = 128,
      disabled = false,
      fullscreenTitle = "全屏输入",
      fullscreenSubtitle,
      fullscreenContent,
      fullscreenFooter,
      onSubmit,
      submitDisabled = false,
      onKeyDown,
      ariaLabel,
    },
    forwardedRef,
  ) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const cursorRef = useRef({ start: 0, end: 0 });
    const [expanded, setExpanded] = useState(false);
    const [canExpand, setCanExpand] = useState(false);
    useImperativeHandle(forwardedRef, () => textareaRef.current as HTMLTextAreaElement);

    useLayoutEffect(() => {
      void value;
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.style.height = "0px";
      const nextHeight = Math.max(minHeight, Math.min(maxHeight, textarea.scrollHeight));
      textarea.style.height = `${nextHeight}px`;
      const overflow = textarea.scrollHeight > maxHeight + 1;
      textarea.style.overflowY = overflow ? "auto" : "hidden";
      setCanExpand(textarea.scrollHeight >= 72 || overflow);
    }, [maxHeight, minHeight, value]);

    const rememberCursor = useCallback(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      cursorRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
    }, []);

    const openFullscreen = useCallback(() => {
      rememberCursor();
      setExpanded(true);
    }, [rememberCursor]);

    const closeFullscreen = useCallback(() => {
      setExpanded(false);
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(cursorRef.current.start, cursorRef.current.end);
      });
    }, []);

    return (
      <div className={`m-auto-textarea ${className}`}>
        <textarea
          ref={textareaRef}
          className={textareaClassName}
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={ariaLabel ?? placeholder}
          onChange={(event) => {
            onValueChange(event.target.value);
            cursorRef.current = { start: event.target.selectionStart, end: event.target.selectionEnd };
          }}
          onSelect={rememberCursor}
          onClick={rememberCursor}
          onKeyUp={rememberCursor}
          onKeyDown={onKeyDown}
        />
        <MobileOverlayScrollbar scrollerRef={textareaRef} />
        <button
          type="button"
          className={`m-input-expand${canExpand ? " is-visible" : ""}`}
          onClick={openFullscreen}
          aria-label="展开全屏输入"
          tabIndex={canExpand ? 0 : -1}
        >
          <Maximize2 size={15} />
        </button>
        {expanded ? (
          <MobileFullscreenEditor
            title={fullscreenTitle}
            subtitle={fullscreenSubtitle}
            value={value}
            onChange={onValueChange}
            onClose={closeFullscreen}
            initialCursor={cursorRef.current}
            onCursorChange={(cursor) => {
              cursorRef.current = cursor;
            }}
            placeholder={placeholder}
            content={fullscreenContent}
            footer={fullscreenFooter}
            onSubmit={onSubmit}
            submitDisabled={submitDisabled}
          />
        ) : null}
      </div>
    );
  },
);

export default MobileAutoResizeTextarea;
