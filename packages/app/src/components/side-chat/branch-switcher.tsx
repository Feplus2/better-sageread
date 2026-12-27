import type { ChatBranchActions } from "@/lib/chat-branches";
import { ChevronLeft, ChevronRight } from "lucide-react";

const buttonClass =
  "inline-flex size-6 items-center justify-center rounded-full hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30";

export function BranchSwitcher({
  messageId,
  actions,
  disabled,
  onJump,
}: {
  messageId: string;
  actions?: ChatBranchActions;
  disabled: boolean;
  onJump?: (id: string) => void;
}) {
  const position = actions?.positions.get(messageId);
  if (!actions || !position) return null;
  const { index, count } = position;
  const select = (direction: -1 | 1) => {
    const target = actions.select(messageId, direction);
    if (target) onJump?.(target);
  };
  return (
    <div
      className="m-branch-switch inline-flex shrink-0 items-center rounded-full bg-muted/60 text-muted-foreground text-xs tabular-nums"
      role="group"
      aria-label="切换对话分支"
    >
      <button
        type="button"
        className={buttonClass}
        disabled={disabled || index === 0}
        onClick={() => select(-1)}
        aria-label="上一个分支"
        title="上一个分支"
      >
        <ChevronLeft size={14} />
      </button>
      <span className="min-w-6 text-center" aria-live="polite">
        {index + 1}/{count}
      </span>
      <button
        type="button"
        className={buttonClass}
        disabled={disabled || index === count - 1}
        onClick={() => select(1)}
        aria-label="下一个分支"
        title="下一个分支"
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );
}
