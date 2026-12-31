import { useMobileMistWater } from "@/components/mobile/mobile-mist-water";
import { BranchSwitcher } from "@/components/side-chat/branch-switcher";
import type { ChatBranchActions } from "@/lib/chat-branches";
import type { UIMessage } from "ai";
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Copy,
  GitBranch,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { toast } from "sonner";

export function messageText(message: UIMessage): string {
  return message.parts?.map((part: any) => (part.type === "text" ? part.text : "")).join("") ?? "";
}

function decorateInlineRefs(text: string): string {
  return text.replace(/⟦引用(\d+)⟧/g, "[⟦引用$1⟧](#m-ref-$1)");
}

export function MobileProviderIcon({ provider, size = 16 }: { provider?: string; size?: number }) {
  const id = provider?.toLowerCase() ?? "";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {id.includes("anthropic") || id.includes("claude") ? (
        <path d="M5 19 12 5l7 14M8 14h8" />
      ) : id.includes("deepseek") ? (
        <>
          <path d="M12 3c5 0 9 3.6 9 8.2 0 4.2-3.3 7.7-7.8 8.3-.7.1-1.3-.3-1.5-1-.2-.6 0-1.3.5-1.7 1.3-1 2.1-2.5 2.1-4.1 0-2.8-2.2-5-5-5-1.5 0-2.8.6-3.7 1.7-.4.5-1.1.6-1.7.3-.6-.3-.9-1-.7-1.7C4.5 5 7.9 3 12 3Z" />
          <circle cx="9.5" cy="14" r="1.4" />
        </>
      ) : id.includes("gemini") ? (
        <path d="M12 2.5C12.8 8.2 15.8 11.2 21.5 12 15.8 12.8 12.8 15.8 12 21.5 11.2 15.8 8.2 12.8 2.5 12 8.2 11.2 11.2 8.2 12 2.5Z" />
      ) : (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="m8 16 8-8M8 8h8v8" />
        </>
      )}
    </svg>
  );
}

function MarkdownText({ text, streaming }: { text: string; streaming: boolean }) {
  const { display, wrapRef } = useMobileMistWater(text, streaming);
  return (
    <div ref={wrapRef} className="m-chat-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          a: ({ href, children, ...props }) =>
            href?.startsWith("#m-ref-") ? (
              <span className="m-inline-ref-pill">{children}</span>
            ) : (
              <a href={href} {...props}>
                {children}
              </a>
            ),
        }}
      >
        {decorateInlineRefs(display)}
      </ReactMarkdown>
    </div>
  );
}

export default function MobileChatMessages({
  messages,
  status,
  error,
  savedIds,
  branchActions,
  onBranchJump,
  onSaveNote,
  onRetry,
}: {
  messages: UIMessage[];
  status: string;
  error: Error | null;
  savedIds: Set<string>;
  branchActions: ChatBranchActions;
  onBranchJump: (id: string) => void;
  onSaveNote: (message: UIMessage) => void;
  onRetry: (messageId?: string) => Promise<void>;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  return (
    <div className="m-chat-message-list">
      {messages.map((message, index) => {
        const busy = status === "streaming" || status === "submitted";
        const last = index === messages.length - 1;
        const streaming = last && message.role === "assistant" && busy;
        const switcher = <BranchSwitcher messageId={message.id} actions={branchActions} disabled={busy} onJump={onBranchJump} />;
        if (message.role === "user") {
          const quoteParts = (message.parts ?? []).filter((part: any) => part?.type === "quote") as {
            type: string;
            text?: string;
          }[];
          const text = messageText(message);
          return (
            <article key={message.id} className="m-user-message" data-message-id={message.id}>
              {quoteParts.length === 1 ? (
                <details className="m-message-quote">
                  <summary>已附引用</summary>
                  <p>{quoteParts[0].text}</p>
                </details>
              ) : quoteParts.length > 1 ? (
                <details className="m-message-quote">
                  <summary>已附 {quoteParts.length} 段引用</summary>
                  {quoteParts.map((part: any, partIndex: number) => (
                    <p key={partIndex}>
                      <strong>引用 {partIndex + 1}：</strong>
                      {part.text}
                    </p>
                  ))}
                </details>
              ) : null}
              <div className="m-user-bubble">
                <MarkdownText text={text} streaming={false} />
              </div>
              {text.trim() || branchActions.positions.has(message.id) ? (
                <div className="m-message-actions" style={{ justifyContent: "flex-end", marginTop: -2 }}>
                  {switcher}
                  {text.trim() && <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(text);
                      setCopiedId(message.id);
                      toast.success("已复制");
                      setTimeout(() => setCopiedId(null), 1200);
                    }}
                    aria-label="复制提问"
                  >
                    {copiedId === message.id ? <Check size={14} /> : <Copy size={14} />}
                  </button>}
                </div>
              ) : null}
            </article>
          );
        }
        const metadata = message.metadata as any;
        const model = metadata?.selectedModel ?? metadata?.provider;
        const saved = savedIds.has(message.id);
        const continuing = last && metadata?.interrupted && metadata.finishReason === "length";
        return (
          <article key={message.id} className="m-assistant-message" data-message-id={message.id}>
            <div className="m-model-eyebrow">
              <MobileProviderIcon provider={model?.providerId} size={15} />
              <span>{model?.modelName || model?.modelId || "AI 助手"}</span>
            </div>
            {message.parts?.map((part: any, partIndex: number) => {
              if (part.type === "text")
                return (
                  <MarkdownText
                    key={partIndex}
                    text={part.text || ""}
                    streaming={streaming && partIndex === message.parts.length - 1}
                  />
                );
              if (part.type === "reasoning")
                return (
                  <details key={partIndex} className="m-reasoning">
                    <summary>思考过程</summary>
                    <p>{part.text}</p>
                  </details>
                );
              if (part.type === "quote")
                return (
                  <details key={partIndex} className="m-message-quote">
                    <summary>引用原文</summary>
                    <p>{part.text}</p>
                  </details>
                );
              if (part.type === "file" && String(part.mediaType).startsWith("image/"))
                return <img key={partIndex} className="m-message-image" src={part.url} alt="" />;
              if (String(part.type).startsWith("tool-")) {
                return (
                  <details key={partIndex} className="m-tool-result">
                    <summary>
                      {String(part.type).replace(/^tool-/, "")} ·{" "}
                      {part.state === "output-available" ? "已完成" : "执行中"}
                    </summary>
                    {part.output !== undefined ? (
                      <pre>{typeof part.output === "string" ? part.output : JSON.stringify(part.output, null, 2)}</pre>
                    ) : null}
                  </details>
                );
              }
              return null;
            })}
            {!streaming ? (
              <div className="m-message-actions">
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(messageText(message));
                      setCopiedId(message.id);
                      toast.success("已复制");
                      setTimeout(() => setCopiedId(null), 1200);
                    }}
                    aria-label="复制回答"
                  >
                    {copiedId === message.id ? <Check size={16} /> : <Copy size={16} />}
                  </button>
                  <button
                    type="button"
                    className={saved ? "is-active" : ""}
                    onClick={() => onSaveNote(message)}
                    aria-label={saved ? "已存为笔记" : "存为笔记"}
                  >
                    {saved ? (
                      <>
                        <BookmarkCheck size={16} />
                        <span>已存</span>
                      </>
                    ) : (
                      <BookmarkPlus size={16} />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => branchActions.fork(message.id)}
                    aria-label="从此回答创建分支"
                  >
                    <GitBranch size={16} />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onRetry(message.id)}
                    aria-label={continuing ? "继续生成" : "重新生成"}
                  >
                    <RefreshCw size={16} />
                  </button>
                </div>
                {switcher}
              </div>
            ) : null}
          </article>
        );
      })}
      {error ? (
        <div className="m-error-card">
          {error.message}
          <button type="button" onClick={() => void onRetry()}>
            重试
          </button>
        </div>
      ) : null}
    </div>
  );
}
