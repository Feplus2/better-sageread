import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { applyCompositionPairing, applyPairedPunctuation } from "@/lib/pair-punctuation";
import { cn } from "@/lib/utils";
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

type PromptInputContextType = {
  isLoading: boolean;
  value: string;
  setValue: (value: string) => void;
  maxHeight: number | string;
  onSubmit?: () => void;
  disabled?: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
};

const PromptInputContext = createContext<PromptInputContextType>({
  isLoading: false,
  value: "",
  setValue: () => {},
  maxHeight: 240,
  onSubmit: undefined,
  disabled: false,
  textareaRef: React.createRef<HTMLTextAreaElement>(),
});

function usePromptInput() {
  const context = useContext(PromptInputContext);
  if (!context) {
    throw new Error("usePromptInput must be used within a PromptInput");
  }
  return context;
}

type PromptInputProps = {
  isLoading?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  maxHeight?: number | string;
  onSubmit?: () => void;
  children: React.ReactNode;
  className?: string;
};

function PromptInput({
  className,
  isLoading = false,
  maxHeight = 240,
  value,
  onValueChange,
  onSubmit,
  children,
}: PromptInputProps) {
  const [internalValue, setInternalValue] = useState(value || "");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleChange = (newValue: string) => {
    setInternalValue(newValue);
    onValueChange?.(newValue);
  };

  return (
    <TooltipProvider>
      <PromptInputContext.Provider
        value={{
          isLoading,
          value: value ?? internalValue,
          setValue: onValueChange ?? handleChange,
          maxHeight,
          onSubmit,
          textareaRef,
        }}
      >
        <div
          className={cn("cursor-text rounded-md p-2 py-1 shadow-around", className)}
          onClick={() => textareaRef.current?.focus()}
        >
          {children}
        </div>
      </PromptInputContext.Provider>
    </TooltipProvider>
  );
}

export type PromptInputTextareaProps = {
  disableAutosize?: boolean;
} & React.ComponentProps<typeof Textarea>;

function PromptInputTextarea({ className, onKeyDown, disableAutosize = false, ...props }: PromptInputTextareaProps) {
  const { value, setValue, maxHeight, onSubmit, disabled, textareaRef } = usePromptInput();

  // 必须在绘制前完成：height = auto 会让溢出 textarea 回顶，随后恢复 scrollTop 才不会产生可见闪烁
  // biome-ignore lint/correctness/useExhaustiveDependencies: textareaRef 是稳定 ref，仅在内容或限高变化时重算
  useLayoutEffect(() => {
    if (disableAutosize) return;

    const textarea = textareaRef.current;
    if (!textarea) return;
    const scrollTop = textarea.scrollTop;
    textarea.style.height = "auto";
    textarea.style.height =
      typeof maxHeight === "number"
        ? `${Math.min(textarea.scrollHeight, maxHeight)}px`
        : `min(${textarea.scrollHeight}px, ${maxHeight})`;
    textarea.scrollTop = scrollTop;
  }, [value, maxHeight, disableAutosize]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const nativeEvent = e.nativeEvent as any;
    const isComposing = Boolean(nativeEvent?.isComposing) || nativeEvent?.keyCode === 229;

    if (e.key === "Enter" && !e.shiftKey) {
      if (isComposing) {
        onKeyDown?.(e);
        return;
      }
      e.preventDefault();
      onSubmit?.();
      onKeyDown?.(e);
      return;
    }
    onKeyDown?.(e);
  };

  // 标点自动配对：原生 beforeinput（英文直输拦截）+ compositionend（IME 中文提交收尾转换）；
  // 原生层监听（React 合成 beforeinput 对 textarea 触发不可靠）
  const valueRef = useRef(value);
  valueRef.current = value;
  // biome-ignore lint/correctness/useExhaustiveDependencies: textareaRef/setValue 均稳定引用，挂载一次即可
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const handler = (e: Event) => {
      applyPairedPunctuation(e as InputEvent, ta, valueRef.current, setValue);
    };
    const compHandler = () => {
      applyCompositionPairing(ta, setValue);
    };
    ta.addEventListener("beforeinput", handler);
    ta.addEventListener("compositionend", compHandler);
    return () => {
      ta.removeEventListener("beforeinput", handler);
      ta.removeEventListener("compositionend", compHandler);
    };
  }, [textareaRef, setValue]);

  return (
    <Textarea
      ref={textareaRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      className={cn(
        "min-h-[48px] w-full resize-none border-none bg-transparent text-primary shadow-none outline-none focus-visible:ring-0 focus-visible:ring-offset-0",
        className,
      )}
      rows={1}
      disabled={disabled}
      {...props}
    />
  );
}

type PromptInputActionsProps = React.HTMLAttributes<HTMLDivElement>;

function PromptInputActions({ children, className, ...props }: PromptInputActionsProps) {
  return (
    <div className={cn("flex items-center gap-2", className)} {...props}>
      {children}
    </div>
  );
}

type PromptInputActionProps = {
  className?: string;
  tooltip: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
} & React.ComponentProps<typeof Tooltip>;

function PromptInputAction({ tooltip, children, className, side = "top", ...props }: PromptInputActionProps) {
  const { disabled } = usePromptInput();

  return (
    <Tooltip {...props}>
      <TooltipTrigger asChild disabled={disabled} onClick={(event) => event.stopPropagation()}>
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} className={className}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

export { PromptInput, PromptInputTextarea, PromptInputActions, PromptInputAction };
