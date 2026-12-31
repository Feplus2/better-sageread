import { useChat } from "@/ai/hooks/use-chat";
import { modelSupportsVision } from "@/ai/providers/vision-map";
import { repairImageDataUrl, sniffImageMediaType } from "@/ai/utils/media-sniff";
import { truncateToolResultsForStorage } from "@/ai/utils/tool-result-slimming";
import type { RetrievalScope } from "@/constants/retrieval-scope";
import { useForceUpdate } from "@/hooks/use-force-update";
import { useModelSelector } from "@/hooks/use-model-selector";
import type { ReasoningTimes } from "@/hooks/use-reasoning-timer";
import { useTextEventHandler } from "@/hooks/use-text-event";
import {
  type ChatBranchActions,
  branchPositions,
  forkChatBranch,
  keepOpenBranch,
  selectChatBranch,
} from "@/lib/chat-branches";
import { recordAiUsage } from "@/services/ai-usage-service";
import { attachmentToAbsPath, saveFileAttachment, saveImageAttachment } from "@/services/attachment-service";
import {
  convertWithMarkitdown,
  isMarkitdownCandidate,
  ocrPdfForAttachment,
  pickAttachmentOcrEngine,
} from "@/services/markitdown-service";
import { createThread, editThread, getLatestThreadBybookId, getThreadById } from "@/services/thread-service";
import { generateThreadTitleWithAI } from "@/services/thread-title-service";
import { useChatDraftStore } from "@/store/chat-draft-store";
import { type SelectedModel, useProviderStore } from "@/store/provider-store";
import { selectTaskWorkspaceRoot, useTaskWorkspaceStore } from "@/store/task-workspace-store";
import { useThreadStore } from "@/store/thread-store";
import type { ChatReference, FileAttachment, ImageAttachment, MessageMetadata } from "@/types/message";
import type { Thread, ThreadSummary } from "@/types/thread";
import { useQueryClient } from "@tanstack/react-query";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { type UIMessage, generateId } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export interface UseChatStateReturn {
  // 基础状态
  input: string;
  setInput: (value: string) => void;
  references: ChatReference[];
  displayError: Error | null;
  showThreads: boolean;
  threadsKey: number;
  isInit: React.RefObject<boolean>;
  currentThread: any;

  // Chat 相关
  messages: UIMessage[];
  status: string;
  error: any;
  stop: () => void;

  // 模型相关
  selectedModel: SelectedModel | null;
  setSelectedModel: (model: SelectedModel) => void;

  // 引用管理
  handleAskSelection: (text: string) => void;
  handleRemoveReference: (id: string) => void;

  // J2/K2：图片附件与内联标记
  images: ImageAttachment[];
  handleRemoveImage: (id: string) => void;
  handleAddImageFiles: (files: File[]) => Promise<void>;
  /** Phase A 通用文件附件（⟦文件N⟧）：图片路由进 handleAddImageFiles，文本小文件 inline 注入，大文件/二进制 ref 登记路径 */
  files: FileAttachment[];
  handleRemoveFile: (id: string) => void;
  handleAddFiles: (files: File[]) => Promise<void>;
  registerInputEl: (el: HTMLTextAreaElement | null) => void;

  // 消息处理
  handleSubmit: (promptOverride?: string) => Promise<void>;
  handleRetry: (messageId?: string) => Promise<void>;
  branchActions: ChatBranchActions;

  // 线程管理
  handleNewThread: () => void;
  handleShowThreads: () => void;
  handleSelectThread: (thread: ThreadSummary) => Promise<void>;
  handleBackFromThreads: () => void;

  // 其他
  handleReasoningTimesUpdate: (messageId: string, reasoningTimes: ReasoningTimes) => void;
  canRetry: boolean;
}

/** 标题用：剥掉 ⟦引用N⟧/⟦图片N⟧/⟦文件N⟧ 占位标记——占位标题来自原始输入，含标记会让
 * "是否占位标题"的比对失配（quote 首发的对话自动命名被跳过），且标记本身不该进标题 */
const stripMarkersForTitle = (s: string) => s.replace(/⟦(?:引用|图片|文件)\d+⟧/g, "").trim();

// ─── Phase A 通用文件附件阈值 ───
/** 单文件硬上限（拍板值） */
const MAX_ATTACHMENT_MB = 50;
const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024;
/** inline 注入阈值：≤32KB 直接进消息（256KB 直注入 ≈6 万+ token 且随每轮请求重复计费，故收紧） */
const INLINE_ATTACHMENT_BYTES = 32 * 1024;
/** 按扩展名判文本（无扩展名时看 MIME/二进制嗅探） */
const TEXT_ATTACHMENT_EXTS = new Set(
  "md markdown txt log csv json jsonl yaml yml xml html htm css scss less js jsx ts tsx mjs cjs py ipynb sh bash bat ps1 sql rs go java c h cpp hpp cc cs rb php pl lua tex bib sty ini cfg conf toml properties env gitignore vue svelte kt swift r dart scala groovy gradle makefile cmake dockerfile diff patch".split(
    " ",
  ),
);

/** 附件大小人类可读（chip 与登记文案共用） */
export const formatAttachmentSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** 归一化流错误为可读中文（AI SDK 的 APICallError 的 message 常为空，需取 statusCode/responseBody） */
function normalizeChatError(error: unknown): Error {
  const e = error as { statusCode?: number; responseBody?: string; message?: string } | null;
  if (e?.statusCode === 401) {
    return new Error("模型认证失败（401）：请检查该提供商的 API Key 是否正确，可到 设置 → 模型提供商 重新填写");
  }
  if (e?.statusCode) {
    const body = typeof e.responseBody === "string" ? e.responseBody.slice(0, 160) : "";
    return new Error(`模型请求失败（HTTP ${e.statusCode}）${body ? `：${body}` : ""}`);
  }
  const msg = e?.message?.trim() || (typeof error === "string" ? error.trim() : "");
  return new Error(msg || "模型请求失败，请稍后重试");
}

export interface ChatContext {
  activeBookId?: string;
  /** reader 专用：当前 TOC 章节名（仅用于提示词目录裁剪；精确阅读位置走 services/reading-position 活注册表） */
  activeSectionLabel?: string;
  /** reader 专用：EPUB 原生 TOC 的 Markdown 列表（转换器生成的 metadata.md 目录段号被
   *  转义吃掉——"5.6"→"5.\."，Agent 看到的子节号码全丢）；有则整段替换注入目录 */
  bookTocMd?: string;
  agentScope?: "central" | "reader" | "paper";
  /** 用户划定的检索范围（阅读/论文侧栏下拉；按书/按论文持久化，仅缺失记录时回退 reader=current、paper=library；已保存选择不变）。
   *  同时约束向量检索与文档直读；全局助手无下拉，不要传（恒为 all）。 */
  retrievalScope?: RetrievalScope;
  /** 旧版论文工具 paperSearch 的检索范围（仅由 retrievalScope 映射：current=[当前论文]，library/all=null；
   *  新原语模式不再使用。旧工具集无法表达"论文库+图书馆"，故该模式下范围只部分生效） */
  paperScopeIds?: string[] | null;
  /** 当前对话 id（滚动压缩摘要按对话持久化用，useChatState 注入，调用方无需传） */
  threadId?: string;
  /** 单次任务工作区所属面板；仅在请求体自带上下文中参与根解析 */
  workspaceHostId?: string;
  /** 本次请求创建时冻结的任务根；null 表示仅使用请求开始时的默认根，不读取后续 pending。 */
  workspaceRootOverride?: string | null;
}

interface UseChatStateOptions {
  chatContext: ChatContext;
  setActiveBookId: (bookId: string) => void;
  currentThread?: Thread | null;
  setCurrentThread?: (thread: Thread | null) => void;
}

const EMPTY_REFERENCES: ChatReference[] = [];

export function useChatState(options: UseChatStateOptions): UseChatStateReturn {
  const { chatContext, setActiveBookId } = options;
  const { activeBookId, agentScope } = chatContext;
  // 根据 Agent 角色确定线程 scope
  const threadScope = agentScope === "central" ? "global" : "book";
  // 草稿入全局 store（M3-d）：移动端 AI 抽屉收起即卸载，组件内 useState 会丢未发送内容与已攒引用
  const draftKey = `${agentScope}:${activeBookId ?? "none"}`;
  const input = useChatDraftStore((s) => s.drafts[draftKey] ?? "");
  const setDraft = useChatDraftStore((s) => s.setDraft);
  const setInput = useCallback<React.Dispatch<React.SetStateAction<string>>>(
    (value) => setDraft(draftKey, value),
    [draftKey, setDraft],
  );
  const [showThreads, setShowThreads] = useState(false);
  const [threadsKey, setThreadsKey] = useState(0);
  const [displayError, setDisplayError] = useState<Error | null>(null);
  const references = useChatDraftStore((s) => s.referencesByKey[draftKey] ?? EMPTY_REFERENCES);
  const setStoredReferences = useChatDraftStore((s) => s.setReferences);
  const setReferences = useCallback<React.Dispatch<React.SetStateAction<ChatReference[]>>>(
    (value) => setStoredReferences(draftKey, value),
    [draftKey, setStoredReferences],
  );
  // J2/K2：图片附件与内联标记体系（⟦引用N⟧/⟦图片N⟧/⟦文件N⟧ 占位插在输入区，提交时按位置展开）
  const [images, setImages] = useState<ImageAttachment[]>([]);
  // 通用文件附件（Phase A）：小文本 inline 注入，大文件/二进制 ref 登记路径
  const [files, setFiles] = useState<FileAttachment[]>([]);
  const nextMarkerNum = useChatDraftStore((s) => s.nextMarkerNum);
  const inputElRef = useRef<HTMLTextAreaElement | null>(null);

  const registerInputEl = useCallback((el: HTMLTextAreaElement | null) => {
    inputElRef.current = el;
  }, []);

  /** 在输入区光标处插入占位标记；未聚焦时追加到末尾（可多选替换选区） */
  const insertMarkerIntoInput = useCallback(
    (marker: string) => {
      const el = inputElRef.current;
      setInput((prev) => {
        if (el && document.activeElement === el) {
          const start = el.selectionStart ?? prev.length;
          const end = el.selectionEnd ?? start;
          return prev.slice(0, start) + marker + prev.slice(end);
        }
        return prev ? `${prev}${marker}` : marker;
      });
    },
    [setInput],
  );
  const isInit = useRef(false);
  const globalThreadStore = useThreadStore();
  const currentThread = options.currentThread !== undefined ? options.currentThread : globalThreadStore.currentThread;
  const setCurrentThread = options.setCurrentThread || globalThreadStore.setCurrentThread;
  const forceUpdate = useForceUpdate();
  const queryClient = useQueryClient();

  const messagesRef = useRef<UIMessage[]>([]);
  const reasoningTimesRef = useRef<{ [messageId: string]: ReasoningTimes }>({});
  const pendingRegeneration = useRef<{ thread: Thread; messageId: string } | null>(null);
  const submittingRef = useRef(false);
  const loadVersion = useRef(0);

  // 异步回调（onFinish 等）里要读最新的 currentThread，且来源必须与调用方一致（options 优先）
  const currentThreadRef = useRef(currentThread);
  useEffect(() => {
    currentThreadRef.current = currentThread;
  }, [currentThread]);

  // 卸载标记（2026-08-24 消息丢失根修）：在飞流的 onFinish 在组件卸载后仍会触发——
  // 落库必须照常（保住响应），但共享 store 回写必须停，否则重挂载时 initializeThread
  // 见到非空 currentThread 会跳过 DB 续接、新 Chat 实例 messages 恒为 [] → 用户看到"新开对话"页
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const publishThread = useCallback((thread: Thread | null) => {
    currentThreadRef.current = thread;
    if (mountedRef.current) setCurrentThread(thread);
  }, [setCurrentThread]);

  // 提交、完成、中止、切换才落盘，流式 tick 不序列化。非活动节点也走相同的工具结果瘦身。
  const persistMessagesNow = useCallback(async (thread: Thread, snapshot = thread.messages) => {
    try {
      const saved = await editThread(thread.id, {
        baseUpdatedAt: thread.updated_at,
        messages: truncateToolResultsForStorage(snapshot),
        metadataPatch: thread.inactiveMessages
          ? { chatBranches: truncateToolResultsForStorage(thread.inactiveMessages), mobileBranches: null }
          : undefined,
      });
      // 返回的版本可能还含有在另一台设备上新增的分支。只更新仍在显示的快照，保留内存中的完整工具结果。
      if (currentThreadRef.current === thread && mountedRef.current) {
        const local = new Map(thread.inactiveMessages?.map((node) => [node.id, node]));
        publishThread({
          ...thread,
          updated_at: saved.updated_at,
          metadata: saved.metadata,
          inactiveMessages: saved.inactiveMessages?.map((node) => local.get(node.id) ?? node),
        });
      }
      return true;
    } catch (error) {
      console.warn("对话增量落库失败:", error);
      toast.error(thread.inactiveMessages ? "分支保存失败" : "对话保存失败", { description: String(error) });
      return false;
    }
  }, [publishThread]);

  const handleReasoningTimesUpdate = (messageId: string, reasoningTimes: ReasoningTimes) => {
    reasoningTimesRef.current[messageId] = reasoningTimes;
  };

  const { selectedModel, setSelectedModel, currentModelInstance } = useModelSelector("deepseek", "deepseek-chat");

  const { messages, status, error, stop, setMessages, sendMessage, clearError, regenerate } = useChat(
    // 不用字符串兜底：AI SDK v7 会把字符串模型路由到默认 provider（Vercel AI Gateway），
    // 报出与用户配置无关的网关错误。null 时由 transport 抛出"请先配置模型"的引导提示。
    currentModelInstance,
    {
      // 节流 50→150（2026-09-08 长推理流卡死根修）：50ms 下每次 tick 整页重渲染，
      // 思考型模型高频长流时事件循环积压 → GC 恶化 → 渲染进程假死。CDP 强制长流
      // （1500 字）A/B：50ms 必现卡死（探活 FROZEN），150ms 全程扛过（ALIVE）
      experimental_throttle: 150,
      messages: [],
      chatContext: { ...chatContext, threadId: currentThread?.id },
      onError: (error) => {
        console.error("Error:", error);
        // 直接把错误送到展示层，避免“thinking 后无下文”的沉默（不依赖 useChat error 状态的传播路径）
        setDisplayError(normalizeChatError(error));
      },
      onFinish: ({ message, messages: finishedMessages, isError, isAbort }: any) => {
        const pending = pendingRegeneration.current;
        pendingRegeneration.current = null;
        if (pending) {
          // SDK 先截断消息再生成。原路径在成功前留在磁盘，中止、失败或空响应都原样恢复。
          if (pending.thread.id !== currentThreadRef.current?.id) return;
          const last: UIMessage | undefined = finishedMessages?.at(-1);
          const hasContent = last?.parts.some((part) => {
            if (part.type === "text" || part.type === "reasoning") return !!part.text.trim();
            return part.type === "file" || part.type === "dynamic-tool" || part.type.startsWith("tool-");
          });
          if (
            isError || isAbort || !hasContent || last?.role !== "assistant" ||
            last.id !== message?.id || (last.metadata as MessageMetadata | undefined)?.finishReason === "error"
          ) {
            streamPhaseRef.current = "settled";
            messagesRef.current = pending.thread.messages;
            setMessages(pending.thread.messages);
            if (!isAbort && !isError) setDisplayError(new Error("没有收到新的回答，已保留原分支"));
            return;
          }
        }
        // H1：abort 也走 onFinish（SDK finally 块，isAbort=true）——只记录相位并早退；
        // 打标/落库统一由 streamPhase effect 延迟 200ms 执行（避开 SDK 50ms 节流丢尾通知与排队 job 冲刷）
        streamPhaseRef.current = isAbort && !isError ? "aborted" : "settled";
        if (isAbort && !isError) return;
        const currentThread = currentThreadRef.current;
        const { selectedModel } = useProviderStore.getState();
        const resolvedMessages = finishedMessages ?? messagesRef.current;

        let nextMessages = resolvedMessages;

        if (isError) {
          const lastMessage = resolvedMessages[resolvedMessages.length - 1];
          if (lastMessage?.role === "assistant") {
            const assistantHasContent = Array.isArray(lastMessage.parts)
              ? lastMessage.parts.some((part: any) => part?.type === "text" && part?.text?.trim())
              : false;
            if (!assistantHasContent) {
              nextMessages = resolvedMessages.slice(0, -1);
            }
          }
        } else if (message) {
          // AI 用量流水（统计面板数据源）：transport 的 messageMetadata 把 finish part 的
          // totalUsage 带到 UI 消息 metadata（顺随消息落库持久化），此处补一行流水即可。
          // 首轮 finish 时线程尚未建立，threadId 记 null（统计聚合不需要线程归属）
          const totalUsage = (
            message.metadata as { totalUsage?: { inputTokens?: number; outputTokens?: number } } | undefined
          )?.totalUsage;
          if (totalUsage && ((totalUsage.inputTokens ?? 0) > 0 || (totalUsage.outputTokens ?? 0) > 0)) {
            void recordAiUsage({
              threadId: currentThread?.id ?? null,
              scope: chatContext?.agentScope ?? "reader",
              kind: "chat",
              providerId: selectedModel?.providerId ?? "",
              modelId: selectedModel?.modelId ?? "",
              inputTokens: totalUsage.inputTokens ?? 0,
              outputTokens: totalUsage.outputTokens ?? 0,
            }).catch((e) => console.warn("AI 用量落库失败:", e));
          }

          const reasoningTimes = reasoningTimesRef.current[message.id] || {};
          const messageIndex = resolvedMessages.findIndex((item: any) => item.id === message.id);

          if (messageIndex !== -1) {
            const prevMeta = (message.metadata as MessageMetadata) || {};
            const { interrupted: _interrupted, ...restMeta } = prevMeta as MessageMetadata & {
              interrupted?: boolean;
            };
            const messageWithMetadata = {
              ...message,
              metadata: {
                ...restMeta,
                ...(prevMeta.finishReason === "length" ? { interrupted: true } : {}),
                provider: selectedModel,
                selectedModel,
                createdAt: Math.floor(Date.now() / 1000),
                updatedAt: Math.floor(Date.now() / 1000),
                reasoningTimes,
              } as MessageMetadata,
            };

            nextMessages = [
              ...resolvedMessages.slice(0, messageIndex),
              messageWithMetadata,
              ...resolvedMessages.slice(messageIndex + 1),
            ];
          }
        }

        const normalizedMessages = Array.isArray(nextMessages) ? [...nextMessages] : [...messagesRef.current];
        if (pending) {
          const answer = normalizedMessages.at(-1)!;
          const path = forkChatBranch(pending.thread, pending.messageId, answer.id, answer);
          if (!path) {
            messagesRef.current = pending.thread.messages;
            setMessages(pending.thread.messages);
            setDisplayError(new Error("无法创建分支，已保留原对话"));
            return;
          }
          messagesRef.current = path.messages;
          setMessages(path.messages);
          const updated = { ...pending.thread, ...path };
          publishThread(updated);
          void persistMessagesNow(updated);
          return;
        }
        messagesRef.current = normalizedMessages;
        setMessages(normalizedMessages);

        if (isError) {
          // H1：错误中断也落库，保留已产出的思考/正文/工具卡（重进可见中断现场）
          const thread = currentThreadRef.current;
          if (thread?.id) {
            const updated = { ...thread, messages: normalizedMessages };
            publishThread(updated);
            void persistMessagesNow(updated);
          }
          return;
        }

        // 首轮问答完成后，若标题仍是占位标题（首条消息截断或"新对话"），用 AI 异步生成简短标题
        const autoNameFirstRound = (thread: Thread) => {
          const userMessages = normalizedMessages.filter((m) => m.role === "user");
          const assistantMessages = normalizedMessages.filter((m) => m.role === "assistant");
          if (userMessages.length !== 1 || assistantMessages.length !== 1) return;

          const firstUserParts = userMessages[0]?.parts ?? [];
          const firstUserText = firstUserParts.map((p: any) => (p.type === "text" ? p.text : "")).join("");
          const firstQuoteText = (firstUserParts.find((p: any) => p.type === "quote") as any)?.text || "";
          const placeholderTitle = stripMarkersForTitle(firstUserText || firstQuoteText || "新对话").slice(0, 50);
          const cleanTitle = stripMarkersForTitle(thread.title ?? "").slice(0, 50);
          const isPlaceholderTitle = !cleanTitle || cleanTitle === "新对话" || cleanTitle === placeholderTitle;
          if (!isPlaceholderTitle) return;

          generateThreadTitleWithAI(normalizedMessages, selectedModel ?? undefined)
            .then(async (title) => {
              if (!title) return;
              const renamedThread = await editThread(thread.id, { title });
              // 卸载后不回写共享 store（理由见 mountedRef）；改名落库与缓存刷新照常
              const current = currentThreadRef.current;
              if (mountedRef.current && current?.id === thread.id) publishThread({ ...current, title: renamedThread.title });
              queryClient.invalidateQueries({ queryKey: ["threads"] });
            })
            .catch((error) => {
              // 自动命名失败静默处理，保留占位标题
              console.warn("AI 自动命名失败，保留占位标题:", error);
            });
        };

        const persistMessages = (thread: Thread) => {
          const updated = { ...thread, messages: normalizedMessages };
          publishThread(updated);
          void persistMessagesNow(updated);
          autoNameFirstRound(thread);
        };

        if (currentThread?.id) {
          persistMessages(currentThread);
        } else {
          const firstUserText =
            normalizedMessages
              .find((m) => m.role === "user")
              ?.parts?.map((p: any) => (p.type === "text" ? p.text : ""))
              .join("") || "新对话";
          createThread(activeBookId, firstUserText.slice(0, 50), normalizedMessages, threadScope)
            .then((thread) => {
              console.log("Created thread on finish:", thread.id);
              useTaskWorkspaceStore.getState().bindPendingWorkspaceRoot(chatContext.workspaceHostId, thread.id);
              persistMessages(thread);
            })
            .catch((error) => {
              console.error("Failed to create thread on finish:", error);
            });
        }
      },
    },
  );

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // H1 断点续传：流式阶段跟踪（submitted/streaming → active）；onFinish 结算（settled/aborted）。
  // abort 打标延迟执行：等 SDK 节流通知窗口（50ms）与排队 update job 平息后再写，
  // 否则注入的 metadata 会被最后一次 replaceMessage 冲掉或通知被节流丢弃（UI 不刷新）。
  const streamPhaseRef = useRef<"idle" | "active" | "aborted" | "settled">("idle");
  useEffect(() => {
    if (status === "submitted" || status === "streaming") {
      streamPhaseRef.current = "active";
      return;
    }
    if (status === "error") {
      streamPhaseRef.current = "settled";
      return;
    }
    if (status === "ready" && streamPhaseRef.current === "aborted") {
      streamPhaseRef.current = "settled";
      // 快照调度时刻的线程与消息：200ms 窗口内用户切换对话时，
      // 打标仍落到被中止的那场对话（而不是误标新对话并覆盖其落库内容）
      const threadSnapshot = currentThreadRef.current;
      const msgsSnapshot = messagesRef.current;
      const timer = window.setTimeout(() => {
        if (!threadSnapshot?.id || msgsSnapshot.length === 0) return;
        const last = msgsSnapshot[msgsSnapshot.length - 1];
        if (last?.role !== "assistant" || !Array.isArray(last.parts) || last.parts.length === 0) return;
        // 中止收尾：未完成的工具部件（还在 input-streaming/input-available）统一标记为已中止，
        // 否则"Processing"转圈状态会永久留在消息与落库数据里
        const closedParts = last.parts.map((part: any) =>
          typeof part?.type === "string" &&
          part.type.startsWith("tool-") &&
          (part.state === "input-streaming" || part.state === "input-available")
            ? { ...part, state: "output-error", errorText: "已被用户中止" }
            : part,
        );
        const marked = [
          ...msgsSnapshot.slice(0, -1),
          {
            ...last,
            parts: closedParts,
            metadata: { ...((last.metadata as MessageMetadata) || {}), interrupted: true },
          },
        ];
        // 仅当 UI 仍停留在该对话时才刷新界面与共享 ref；落库始终按快照线程执行
        if (currentThreadRef.current?.id === threadSnapshot.id && messagesRef.current !== msgsSnapshot) return;
        const updated = { ...threadSnapshot, messages: marked };
        if (currentThreadRef.current?.id === threadSnapshot.id) {
          publishThread(updated);
          messagesRef.current = marked;
          setMessages(marked);
        }
        void persistMessagesNow(updated);
      }, 200);
      return () => window.clearTimeout(timer);
    }
  }, [status, setMessages, persistMessagesNow, publishThread]);

  // H1 断点续传（2026-08-09 修正）：仅发送时刻（submitted）落库用户消息。
  // 教训：旧版流式期间每 2s 节流落库，每次都是全量对话 JSON 序列化（跑在 JS 主线程）；
  // 工具密集长对话几十 MB 后每次序列化卡几秒到几十秒，主线程周期性冻结
  // （探针实证：50 分钟工具轮后半段周期性卡死几分钟的真凶）。
  // assistant 产出改由 finish/abort/error 时刻一次性落库（onFinish + streamPhase effect），
  // 中断现场恢复能力不变；代价仅"流式途中 app 崩溃"丢部分输出（罕见，可接受）
  useEffect(() => {
    if (status !== "submitted" || pendingRegeneration.current) return;
    const thread = currentThreadRef.current;
    if (!thread?.id || messages.length === 0) return;
    void persistMessagesNow(thread, messages);
  }, [status, messages, persistMessagesNow]);

  useEffect(() => {
    if (!error) return;

    if (error instanceof Error) {
      setDisplayError(error);
    } else {
      let fallbackMessage = "未知错误";
      if (typeof error === "string" && (error as string).trim()) {
        fallbackMessage = error;
      } else {
        try {
          const serialized = JSON.stringify(error);
          if (serialized) {
            fallbackMessage = serialized;
          }
        } catch {
          fallbackMessage = String(error);
        }
      }
      setDisplayError(new Error(fallbackMessage));
    }

    clearError();
  }, [error, clearError]);

  useEffect(() => {
    if (status === "submitted" || status === "streaming") {
      setDisplayError(null);
    }
  }, [status]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
  useEffect(() => {
    const initializeThread = async () => {
      if (isInit.current) return;
      // 重挂载时 store 已有线程（HMR、卸载期在飞流 finish 回写等竞态）：把其消息水合进新 Chat 实例——
      // 新实例 messages 恒为 []，不水合会落到"新开对话"页（2026-08-24 消息丢失根修配套）。
      // 仅此首启分支做水合：之后 currentThread 变化（发消息/改名/选线程）走正常事件流，绝不回读覆盖在飞内容
      if (currentThread) {
        messagesRef.current = currentThread.messages ?? [];
        setMessages(messagesRef.current);
        isInit.current = true;
        forceUpdate();
        return;
      }
      // H2 切页续接：重挂载时续接最近一次对话（书籍按 bookId+scope='book'，全局助手按 scope='global'）；
      // 仅「新对话」按钮（handleNewThread）才显式新开——handleNewThread 后 isInit 已为 true，不会回读。
      // central scope 不按 bookId 查（activeBookId 可能被钉书污染），由后端按 scope='global' 续接
      const lookupBookId = agentScope === "central" ? undefined : activeBookId;
      try {
        const latestThread = await getLatestThreadBybookId(lookupBookId, threadScope);
        if (isInit.current || !mountedRef.current || submittingRef.current) return;
        if (latestThread) {
          publishThread(latestThread);
          messagesRef.current = latestThread.messages;
          setMessages(latestThread.messages);
        }
        isInit.current = true;
        forceUpdate();
      } catch (error) {
        console.error("Failed to load existing thread:", error);
      }
    };

    initializeThread();
  }, [activeBookId, currentThread, setCurrentThread, setMessages]);

  // 卸载红线（2026-08-24 消息丢失根修）：绝不能 setMessages([])——本 hook 的 Chat 实例在组件
  // 卸载后仍随在飞流式任务继续跑（流由 transport/孤儿实例持有），清空消息表会让孤儿流 finish 时
  // 以残缺的 [assistant] 全量覆盖落库，user 消息与历史全没（实测产出孤 assistant 线程）。
  // 卸载只需松开 store 指针（重挂载走 initializeThread 续接）；局部 state 随组件消亡，无需清。
  // biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
  useEffect(() => {
    return () => {
      setCurrentThread(null);
    };
  }, []);

  const createReferenceId = useCallback(() => {
    const cryptoObj = typeof globalThis !== "undefined" ? (globalThis as any).crypto : undefined;
    if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
      return cryptoObj.randomUUID() as string;
    }
    return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }, []);

  const handleAskSelection = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }

      // K2：判重不新建 chip（同文本只保留一张引用卡），但既有标记号照常插入光标处——
      // 同一内容允许在正文多处指涉（此前直接 return，二次引用静默失败、无标记入文）
      const existing = references.find((reference) => reference.text === trimmed);
      if (existing) {
        if (existing.markerNum != null) {
          insertMarkerIntoInput(`⟦引用${existing.markerNum}⟧`);
        }
      } else {
        const markerNum = nextMarkerNum(draftKey);
        setReferences((prev) => [...prev, { id: createReferenceId(), text: trimmed, markerNum }]);
        insertMarkerIntoInput(`⟦引用${markerNum}⟧`);
      }

      // 论文面板的输入区在 #paper-chat-panel 下，书籍/全局在 #chat-sidebar 下
      const panelSelector = agentScope === "paper" ? "#paper-chat-panel" : "#chat-sidebar";
      setTimeout(() => {
        const textarea = document.querySelector(`${panelSelector} textarea`) as HTMLTextAreaElement;
        if (textarea) {
          textarea.focus();
        }
      }, 200);
    },
    [createReferenceId, agentScope, draftKey, insertMarkerIntoInput, nextMarkerNum, references, setReferences],
  );

  const handleRemoveReference = useCallback(
    (id: string) => {
      // K2：删引用 chip 同步清除输入区里的占位标记
      const target = references.find((r) => r.id === id);
      if (target?.markerNum != null) {
        setInput((prev) => prev.replaceAll(`⟦引用${target.markerNum}⟧`, ""));
      }
      setReferences((prev) => prev.filter((reference) => reference.id !== id));
    },
    [references, setInput, setReferences],
  );

  const handleRemoveImage = useCallback(
    (id: string) => {
      const target = images.find((img) => img.id === id);
      if (target) {
        setInput((prev) => prev.replaceAll(`⟦图片${target.markerNum}⟧`, ""));
      }
      setImages((prev) => prev.filter((img) => img.id !== id));
    },
    [images, setInput],
  );

  // 图片附件核心追加（本地文件选择器 / 阅读区图片引用共用）：分配标记号 + 光标处插占位
  const addImageAttachment = useCallback(
    (dataUrl: string, mediaType: string, name: string) => {
      // asset 协议/本地服务器 fetch 出的 blob.type 可能是空串或 text/plain：
      // 嗅探修正 mediaType 字段 + dataUrl MIME 前缀（部分提供商按 URL 头判类型）
      const repairedUrl = repairImageDataUrl(dataUrl);
      const realType = sniffImageMediaType(repairedUrl) || mediaType || "image/png";
      const markerNum = nextMarkerNum(draftKey);
      setImages((prev) => [
        ...prev,
        {
          id: `img-${Date.now()}-${markerNum}`,
          markerNum,
          dataUrl: repairedUrl,
          mediaType: realType,
          name,
        },
      ]);
      insertMarkerIntoInput(`⟦图片${markerNum}⟧`);
    },
    [draftKey, insertMarkerIntoInput, nextMarkerNum],
  );

  // J2：添加图片附件——已知纯文本模型当场拒绝并提示；通过则读为 base64 并插入光标处占位标记
  const handleAddImageFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return;
      const sel = useProviderStore.getState().selectedModel;
      if (sel && !modelSupportsVision(sel.providerId, sel.modelId)) {
        toast.error(`当前模型（${sel.modelId}）不支持图片输入，请切换到支持多模态的模型`);
        return;
      }
      for (const file of imageFiles) {
        const dataUrl = await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(file);
        });
        if (!dataUrl) continue;
        addImageAttachment(dataUrl, file.type, file.name);
      }
    },
    [addImageAttachment],
  );

  // J2 补环：阅读区图片引用（imageToChat 事件）——已是 dataUrl，免去 FileReader；同样过视觉闸
  const handleAddImageDataUrl = useCallback(
    (image: { dataUrl: string; mediaType: string; name: string }) => {
      const sel = useProviderStore.getState().selectedModel;
      if (sel && !modelSupportsVision(sel.providerId, sel.modelId)) {
        toast.error(`当前模型（${sel.modelId}）不支持图片输入，请切换到支持多模态的模型`);
        return;
      }
      addImageAttachment(image.dataUrl, image.mediaType || "image/png", image.name || "图片");
    },
    [addImageAttachment],
  );

  // ─── Phase A 通用文件附件 ───
  const handleRemoveFile = useCallback(
    (id: string) => {
      setFiles((prev) => {
        const target = prev.find((f) => f.id === id);
        if (target) setInput((p) => p.replaceAll(`⟦文件${target.markerNum}⟧`, ""));
        return prev.filter((f) => f.id !== id);
      });
    },
    [setInput],
  );

  /** 通用附件入口（回形针/拖拽共用）：图片走 J2 原链路；文本小文件 inline 注入；
   *  大文件/二进制复制进 attachments/ 后 ref 登记路径（Agent 用工具按需读取） */
  const handleAddFiles = useCallback(
    async (newFiles: File[]) => {
      const images = newFiles.filter((f) => f.type.startsWith("image/"));
      if (images.length > 0) await handleAddImageFiles(images);

      for (const file of newFiles.filter((f) => !f.type.startsWith("image/"))) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          toast.error(`「${file.name}」超过 ${MAX_ATTACHMENT_MB}MB 上限，未添加`);
          continue;
        }
        const markerNum = nextMarkerNum(draftKey);
        const id = `file-${Date.now()}-${markerNum}`;
        const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
        const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
        const looksBinary = head.includes(0);
        const looksText =
          !looksBinary &&
          (TEXT_ATTACHMENT_EXTS.has(ext) || file.type.startsWith("text/") || file.type === "application/json");

        if (looksText && file.size <= INLINE_ATTACHMENT_BYTES) {
          const content = await file.text();
          setFiles((prev) => [...prev, { id, markerNum, name: file.name, size: file.size, mode: "inline", content }]);
          insertMarkerIntoInput(`⟦文件${markerNum}⟧`);
          continue;
        }

        // Phase B：PDF/Office/EPUB 等 → MarkItDown sidecar 转 md（空产出/失败退回 ref 登记并备注）
        if (isMarkitdownCandidate(file.name)) {
          const toastId = toast.loading(`MarkItDown 转换中：${file.name}`);
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const attachmentRef = await saveFileAttachment(id, file.name, bytes);
            const origPath = (await attachmentToAbsPath(attachmentRef)) ?? undefined;
            if (!origPath) throw new Error("附件路径解析失败");
            const mdPath = `${origPath}.md`;
            const outcome = await convertWithMarkitdown(origPath, mdPath);
            const empty = outcome.warnings?.includes("empty-output") || !outcome.chars;
            if (outcome.ok && !empty) {
              const mdText = await readTextFile(mdPath);
              if (mdText.length <= INLINE_ATTACHMENT_BYTES) {
                setFiles((prev) => [
                  ...prev,
                  {
                    id,
                    markerNum,
                    name: file.name,
                    size: file.size,
                    mode: "inline",
                    content: mdText,
                    via: "MarkItDown",
                  },
                ]);
              } else {
                setFiles((prev) => [
                  ...prev,
                  {
                    id,
                    markerNum,
                    name: file.name,
                    size: file.size,
                    mode: "ref",
                    content: "",
                    attachmentRef,
                    absPath: mdPath,
                    origPath,
                    via: "MarkItDown",
                  },
                ]);
              }
              toast.success(`「${file.name}」已转换为 Markdown`, { id: toastId });
            } else if (file.name.toLowerCase().endsWith(".pdf") && pickAttachmentOcrEngine()) {
              // Phase C：PDF 提取为空/失败 → 引擎兜底（MinerU 优先、PaddleOCR 兜底，可能需几分钟）
              const engine = pickAttachmentOcrEngine()!;
              const engineLabel = engine === "mineru" ? "MinerU" : "PaddleOCR";
              toast.loading(`MarkItDown 提取为空，改用 ${engineLabel} 引擎解析（扫描件可能需要几分钟）…`, {
                id: toastId,
              });
              const ocr = await ocrPdfForAttachment(origPath, `${origPath}-ocr`, engine);
              if (ocr.ok && ocr.md_path) {
                const mdText = await readTextFile(ocr.md_path);
                if (mdText.length <= INLINE_ATTACHMENT_BYTES) {
                  setFiles((prev) => [
                    ...prev,
                    {
                      id,
                      markerNum,
                      name: file.name,
                      size: file.size,
                      mode: "inline",
                      content: mdText,
                      via: engineLabel,
                    },
                  ]);
                } else {
                  setFiles((prev) => [
                    ...prev,
                    {
                      id,
                      markerNum,
                      name: file.name,
                      size: file.size,
                      mode: "ref",
                      content: "",
                      attachmentRef,
                      absPath: ocr.md_path ?? undefined,
                      origPath,
                      via: engineLabel,
                    },
                  ]);
                }
                toast.success(`「${file.name}」已由 ${engineLabel} 引擎解析`, { id: toastId });
              } else {
                setFiles((prev) => [
                  ...prev,
                  {
                    id,
                    markerNum,
                    name: file.name,
                    size: file.size,
                    mode: "ref",
                    content: "",
                    attachmentRef,
                    absPath: origPath,
                    via: engineLabel,
                    note: `ocr-failed:${ocr.error ?? "未知原因"}`,
                  },
                ]);
                toast.error(`「${file.name}」${engineLabel} 引擎也未解析成功，已按原文件登记`, { id: toastId });
              }
            } else {
              setFiles((prev) => [
                ...prev,
                {
                  id,
                  markerNum,
                  name: file.name,
                  size: file.size,
                  mode: "ref",
                  content: "",
                  attachmentRef,
                  absPath: origPath,
                  via: "MarkItDown",
                  note: empty
                    ? file.name.toLowerCase().endsWith(".pdf")
                      ? "empty-no-engine"
                      : "empty"
                    : (outcome.error ?? "failed"),
                },
              ]);
              toast.warning(
                `「${file.name}」MarkItDown ${empty ? "提取为空（可能是扫描件，且未配置 MinerU/PaddleOCR token）" : "转换失败"}，已按原文件登记`,
                { id: toastId },
              );
            }
            insertMarkerIntoInput(`⟦文件${markerNum}⟧`);
          } catch (error) {
            console.warn("MarkItDown 转换失败:", error);
            toast.error(`「${file.name}」转换失败，已按原文件登记`, { id: toastId });
            // 转换链路故障兜底：仍按原文件 ref 登记（note 标明原因）
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const attachmentRef = await saveFileAttachment(id, file.name, bytes);
              const absPath = (await attachmentToAbsPath(attachmentRef)) ?? undefined;
              setFiles((prev) => [
                ...prev,
                {
                  id,
                  markerNum,
                  name: file.name,
                  size: file.size,
                  mode: "ref",
                  content: "",
                  attachmentRef,
                  absPath,
                  via: "MarkItDown",
                  note: error instanceof Error ? error.message : String(error),
                },
              ]);
              insertMarkerIntoInput(`⟦文件${markerNum}⟧`);
            } catch (e2) {
              console.warn("附件落盘失败:", e2);
              toast.error(`「${file.name}」保存失败，未添加`);
            }
          }
          continue;
        }

        // ref 模式：复制进 attachments/ 并登记绝对路径（保存失败给提示但不阻塞）
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const attachmentRef = await saveFileAttachment(id, file.name, bytes);
          const absPath = (await attachmentToAbsPath(attachmentRef)) ?? undefined;
          setFiles((prev) => [
            ...prev,
            { id, markerNum, name: file.name, size: file.size, mode: "ref", content: "", attachmentRef, absPath },
          ]);
          insertMarkerIntoInput(`⟦文件${markerNum}⟧`);
        } catch (error) {
          console.warn("附件落盘失败:", error);
          toast.error(`「${file.name}」保存失败，未添加`);
        }
      }
    },
    [draftKey, handleAddImageFiles, insertMarkerIntoInput, nextMarkerNum],
  );

  const sendSelection = useCallback((message: Parameters<typeof sendMessage>[0]) => {
    if (pendingRegeneration.current || submittingRef.current || status === "streaming" || status === "submitted") {
      toast.info("请先停止生成，再发送新的问题");
      return;
    }
    return sendMessage(message);
  }, [sendMessage, status]);

  useTextEventHandler({
    sendMessage: sendSelection,
    activeBookId,
    // "Ask AI"（引用）事件 → 注入输入框引用区（与划词引用同一链路）
    onQuoteReference: handleAskSelection,
    // 阅读区图片引用 → 输入区图片附件（同一视觉闸）
    onImageReference: handleAddImageDataUrl,
  });

  // K2/J2：按输入区标记位置把正文/引用/图片/文件交织成有序 parts（⟦引用N⟧/⟦图片N⟧/⟦文件N⟧ 占位）；
  // 无标记的旧式引用兼容前置，未定位的图片/文件后置
  const buildMessageParts = useCallback(
    (rawInput: string, refs: ChatReference[], imgs: ImageAttachment[], fas: FileAttachment[]) => {
      const parts: any[] = [];
      const usedRefNums = new Set<number>();
      const usedImgNums = new Set<number>();
      const usedFileNums = new Set<number>();
      const pushText = (segment: string) => {
        const trimmed = segment.trim();
        if (trimmed) parts.push({ type: "text", text: trimmed });
      };
      // 文件附件 → quote part：inline 注入全文；ref 登记路径与读取指引
      const pushFilePart = (f: FileAttachment, source: string) => {
        if (f.mode === "inline") {
          parts.push({
            type: "quote",
            text: `【附件：${f.name}${f.via ? `（${f.via} 转换）` : ""}】\n${f.content}`,
            source,
            id: f.id,
          });
        } else {
          const lines = [
            `【附件已登记：${f.name}（${formatAttachmentSize(f.size)}${f.via ? `，${f.via} 已处理` : ""}）】`,
          ];
          if (f.via && f.absPath?.endsWith(".md")) {
            lines.push(`Markdown 版（用 readLocalFile 分段读取）：${f.absPath}`);
            if (f.origPath) lines.push(`原始文件：${f.origPath}`);
          } else {
            lines.push(`文件已保存到：${f.absPath ?? f.attachmentRef ?? ""}`);
          }
          if (f.note === "empty") {
            lines.push(
              "注意：MarkItDown 对该文件提取为空（可能是扫描件/图片型文档）——如需内容请如实告知，不要凭文件名猜测。",
            );
          } else if (f.note === "empty-no-engine") {
            lines.push(
              "注意：MarkItDown 对该 PDF 提取为空（扫描件特征），且未配置 MinerU/PaddleOCR token（设置→PDF 转换）无法 OCR——如需内容请如实告知用户并引导配置，不要凭文件名猜测。",
            );
          } else if (f.note?.startsWith("ocr-failed:")) {
            lines.push(
              `注意：MarkItDown 与 OCR 引擎均未提取成功（${f.note.slice("ocr-failed:".length)}），已按原文件登记——如需内容请如实告知。`,
            );
          } else if (f.note) {
            lines.push(`注意：MarkItDown 转换失败（${f.note}），已按原文件登记。`);
          }
          lines.push("需要时用 readLocalFile 读取（大文件请分段续读），不要凭文件名猜测内容。");
          parts.push({ type: "quote", text: lines.join("\n"), source, id: f.id });
        }
      };
      const markerRe = /⟦(引用|图片|文件)(\d+)⟧/g;
      let last = 0;
      for (let match = markerRe.exec(rawInput); match; match = markerRe.exec(rawInput)) {
        pushText(rawInput.slice(last, match.index));
        const num = Number(match[2]);
        if (match[1] === "引用") {
          const ref = refs.find((r) => r.markerNum === num);
          if (ref) {
            usedRefNums.add(num);
            parts.push({ type: "quote", text: ref.text, source: `引用${num}`, id: ref.id });
          }
        } else if (match[1] === "图片") {
          const img = imgs.find((i) => i.markerNum === num);
          if (img) {
            usedImgNums.add(num);
            parts.push({ type: "file", mediaType: img.mediaType, url: img.dataUrl, filename: img.name });
          }
        } else {
          const fa = fas.find((f) => f.markerNum === num);
          if (fa) {
            usedFileNums.add(num);
            pushFilePart(fa, `附件${num}`);
          }
        }
        last = match.index + match[0].length;
      }
      pushText(rawInput.slice(last));
      // 兼容层：未插标记的引用（旧链路/弹窗直发）前置；未定位的图片/文件后置
      refs
        .filter((r) => r.markerNum == null || !usedRefNums.has(r.markerNum))
        .forEach((ref, index) => {
          parts.unshift({ type: "quote", text: ref.text, source: `引用${index + 1}`, id: ref.id });
        });
      imgs
        .filter((img) => !usedImgNums.has(img.markerNum))
        .forEach((img) => parts.push({ type: "file", mediaType: img.mediaType, url: img.dataUrl, filename: img.name }));
      fas.filter((f) => !usedFileNums.has(f.markerNum)).forEach((f, index) => pushFilePart(f, `附件${index + 1}`));
      return parts;
    },
    [],
  );

  const submit = useCallback(
    async (overrideInput?: string) => {
      if (status !== "ready") return;

      const sourceInput = overrideInput ?? input;
      const trimmedInput = sourceInput.trim();
      if (!trimmedInput) return;

      const workspaceRootOverride =
        selectTaskWorkspaceRoot(
          useTaskWorkspaceStore.getState(),
          chatContext.workspaceHostId ?? "",
          currentThread?.id,
        ) ?? null;
      const requestChatContext: ChatContext = {
        workspaceHostId: chatContext.workspaceHostId,
        threadId: currentThread?.id,
        workspaceRootOverride,
      };
      setDisplayError(null);

      const referenceSnapshot = references.map((reference) => ({ ...reference }));
      const imageSnapshot = images.map((img) => ({ ...img }));
      const fileSnapshot = files.map((f) => ({ ...f }));
      // D4 图片一次性：附件先落盘，消息里只存 attachment:// 引用（threads/L2/备份不再携带 base64；
      // 首轮流内真图由 transport 按需物化，落盘失败回退 dataUrl 直存保可用）
      await Promise.all(
        imageSnapshot.map(async (img) => {
          try {
            img.dataUrl = await saveImageAttachment(img.id, img.dataUrl, img.mediaType);
          } catch (e) {
            console.warn("附件落盘失败，回退 dataUrl 直存:", e);
          }
        }),
      );
      const messageParts = buildMessageParts(trimmedInput, referenceSnapshot, imageSnapshot, fileSnapshot);
      // 纯文本 + 无附件的提交不成立（只有标记占位也算空）
      if (messageParts.length === 0) return;

      if (messages.length === 0 && !currentThread) {
        try {
          const titleSource = stripMarkersForTitle(trimmedInput) || referenceSnapshot[0]?.text || "新对话";
          const thread = await createThread(activeBookId, titleSource.substring(0, 50), [], threadScope);
          publishThread(thread);
          requestChatContext.threadId = thread.id;
          useTaskWorkspaceStore
            .getState()
            .bindPendingWorkspaceRoot(chatContext.workspaceHostId, thread.id, requestChatContext.workspaceRootOverride);
          console.log("Created new thread:", thread.id);
        } catch (error) {
          console.error("Failed to create thread:", error);
        }
      }

      setInput("");
      setReferences([]);
      setImages([]);
      setFiles([]);

      // 直接随 SDK 的 user 消息提交，提交和完成快照都能读到，避免请求返回后误改另一分支。
      try {
        await sendMessage({
          parts: messageParts,
          metadata: { references: referenceSnapshot, createdAt: Math.floor(Date.now() / 1000) },
        }, { body: { chatContext: requestChatContext } });
      } catch (error) {
        console.error("Failed to send message:", error);
      }
    },
    [
      status,
      input,
      references,
      images,
      files,
      messages,
      activeBookId,
      currentThread,
      threadScope,
      buildMessageParts,
      sendMessage,
      publishThread,
      setReferences,
      setInput,
      chatContext.workspaceHostId,
    ],
  );

  const handleSubmit = useCallback(async (overrideInput?: string) => {
    if (submittingRef.current || pendingRegeneration.current) return;
    submittingRef.current = true;
    try {
      await submit(overrideInput);
    } finally {
      submittingRef.current = false;
    }
  }, [submit]);

  const canRetry = status === "ready" || status === "error";
  // 同步只读回空闲中的当前会话。异步加载期间用户跳转、发送或切换分支时，丢弃这次读取。
  useEffect(() => {
    if (!canRetry) return;
    let cancelled = false;
    const onSync = async (event: Event) => {
      const current = currentThreadRef.current;
      if (!current || !(event as CustomEvent<string[]>).detail.includes(current.id)) return;
      if (submittingRef.current || pendingRegeneration.current) return;
      try {
        const synced = await getThreadById(current.id);
        if (cancelled || currentThreadRef.current !== current || submittingRef.current || pendingRegeneration.current) return;
        const path = keepOpenBranch(current.messages, synced);
        messagesRef.current = path.messages;
        setMessages(path.messages);
        publishThread({ ...synced, ...path });
      } catch (error) {
        console.warn("同步后读取对话失败:", error);
      }
    };
    window.addEventListener("threads-synced", onSync);
    return () => {
      cancelled = true;
      window.removeEventListener("threads-synced", onSync);
    };
  }, [canRetry, publishThread, setMessages]);

  const canChangePath = useCallback(() => {
    if (canRetry && !pendingRegeneration.current && !submittingRef.current) return true;
    toast.info("请先停止生成，再切换对话或分支");
    return false;
  }, [canRetry]);

  const handleNewThread = useCallback(() => {
    if (!canChangePath()) return;
    loadVersion.current++;
    isInit.current = true;
    // 离开当前对话前：有内容、标题仍是占位（首轮自动命名未成功/未触发）、未星标 →
    // 后台无感补一次 AI 命名（用户拍板：点「新对话」时对存量未命名对话补命名；
    // 手动命名过的标题不是占位、星标对话不动，均自然跳过；失败静默保留占位）
    const thread = currentThreadRef.current;
    const msgs = messagesRef.current;
    if (thread?.id && !thread.starred && msgs.length > 0) {
      const firstUserParts = msgs.find((m) => m.role === "user")?.parts ?? [];
      const firstUserText = firstUserParts.map((p: any) => (p.type === "text" ? p.text : "")).join("");
      const firstQuoteText = (firstUserParts.find((p: any) => p.type === "quote") as any)?.text || "";
      const placeholderTitle = stripMarkersForTitle(firstUserText || firstQuoteText || "新对话").slice(0, 50);
      const cleanTitle = stripMarkersForTitle(thread.title ?? "").slice(0, 50);
      const isPlaceholderTitle = !cleanTitle || cleanTitle === "新对话" || cleanTitle === placeholderTitle;
      if (isPlaceholderTitle) {
        void generateThreadTitleWithAI(msgs, selectedModel ?? undefined)
          .then(async (title) => {
            if (!title) return;
            await editThread(thread.id, { title });
            queryClient.invalidateQueries({ queryKey: ["threads"] });
          })
          .catch((error) => {
            console.warn("新对话前补命名失败，保留占位标题:", error);
          });
      }
    }
    useTaskWorkspaceStore.getState().clearPendingWorkspaceRoot(chatContext.workspaceHostId);
    publishThread(null);
    messagesRef.current = [];
    setMessages([]);
    setDisplayError(null);
    setReferences([]);
  }, [canChangePath, publishThread, setMessages, setReferences, selectedModel, queryClient, chatContext.workspaceHostId]);

  const handleShowThreads = useCallback(() => {
    if (!showThreads) {
      setThreadsKey((prev) => prev + 1);
    }
    setShowThreads(!showThreads);
  }, [showThreads]);

  const handleSelectThread = useCallback(
    async (threadSummary: ThreadSummary) => {
      if (!canChangePath()) return;
      const version = ++loadVersion.current;
      try {
        const fullThread = await getThreadById(threadSummary.id);
        if (version !== loadVersion.current || !mountedRef.current || !canChangePath()) return;
        if (fullThread.book_id) {
          setActiveBookId(fullThread.book_id);
        }

        isInit.current = true;
        publishThread(fullThread);
        messagesRef.current = fullThread.messages;
        setDisplayError(null);
        setMessages(fullThread.messages);
        setReferences([]);
        setShowThreads(false);
        console.log("Selected thread:", fullThread.id);
      } catch (error) {
        console.error("Failed to load thread:", error);
      }
    },
    [canChangePath, publishThread, setMessages, setActiveBookId, setReferences],
  );

  const handleBackFromThreads = useCallback(() => {
    setShowThreads(false);
  }, []);

  const handleRetry = useCallback(async (messageId?: string) => {
    if (!canChangePath()) return;
    const current = messagesRef.current;
    const target = messageId ? current.find((message) => message.id === messageId) : current.at(-1);
    if (!target) return;
    setDisplayError(null);

    try {
      if (target.role === "assistant") {
        const metadata = target.metadata as MessageMetadata | undefined;
        if (target === current.at(-1) && metadata?.interrupted && metadata.finishReason === "length") {
          await handleSubmit(
            "请从上次回答中断的位置继续，保留已有内容，不要从头重写；如果上次只有思考，请直接给出完整回答。",
          );
          return;
        }
        const thread = currentThreadRef.current;
        if (!thread) return;
        pendingRegeneration.current = { thread: { ...thread, messages: current }, messageId: target.id };
        await regenerate({ messageId: target.id });
      } else if (target === current.at(-1)) {
        await sendMessage();
      }
    } catch (retryError) {
      pendingRegeneration.current = null;
      messagesRef.current = current;
      setMessages(current);
      setDisplayError(normalizeChatError(retryError));
    }
  }, [canChangePath, handleSubmit, regenerate, sendMessage, setMessages]);

  const changeBranch = useCallback((messageId: string, direction?: -1 | 1) => {
    const thread = currentThreadRef.current;
    if (!thread || !canChangePath()) return;
    const previous = { ...thread, messages: messagesRef.current };
    const path = direction
      ? selectChatBranch(previous, messageId, direction)
      : forkChatBranch(previous, messageId, generateId());
    if (!path) return;
    const updated = { ...thread, ...path };
    setDisplayError(null);
    messagesRef.current = path.messages;
    setMessages(path.messages);
    publishThread(updated);
    if (!direction) inputElRef.current?.focus({ preventScroll: true });
    void persistMessagesNow(updated).then((saved) => {
      if (!mountedRef.current || currentThreadRef.current?.id !== thread.id) return;
      if (saved) {
        if (!direction) toast.success("已从此回答创建分支，可以继续追问");
        return;
      }
      if (currentThreadRef.current !== updated || submittingRef.current || pendingRegeneration.current) return;
      messagesRef.current = previous.messages;
      setMessages(previous.messages);
      publishThread(previous);
    });
    return path.messages[previous.messages.findIndex((message) => message.id === messageId)]?.id;
  }, [canChangePath, persistMessagesNow, publishThread, setMessages]);

  const branchActions = useMemo<ChatBranchActions>(() => ({
    positions: currentThread ? branchPositions(currentThread) : new Map(),
    fork: (messageId) => changeBranch(messageId),
    select: changeBranch,
  }), [changeBranch, currentThread]);

  return {
    // 基础状态
    input,
    setInput,
    references,

    // J2/K2
    images,
    handleRemoveImage,
    handleAddImageFiles,
    files,
    handleRemoveFile,
    handleAddFiles,
    registerInputEl,
    displayError,
    showThreads,
    threadsKey,
    isInit,
    currentThread,

    // Chat 相关
    messages,
    status,
    error,
    stop,

    // 模型相关
    selectedModel,
    setSelectedModel,

    // 引用管理
    handleAskSelection,
    handleRemoveReference,

    // 消息处理
    handleSubmit,
    handleRetry,
    branchActions,

    // 线程管理
    handleNewThread,
    handleShowThreads,
    handleSelectThread,
    handleBackFromThreads,

    // 其他
    handleReasoningTimesUpdate,
    canRetry,
  };
}
