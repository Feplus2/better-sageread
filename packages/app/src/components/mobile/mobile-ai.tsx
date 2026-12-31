import MobileAutoResizeTextarea from "@/components/mobile/mobile-auto-resize-textarea";
import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import MobileChatMessages, { messageText } from "@/components/mobile/mobile-chat-messages";
import { useMobileLibraryData } from "@/components/mobile/mobile-data";
import MobileOptionPickerSheet, { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { useMobileVisualViewport } from "@/components/mobile/mobile-visual-viewport";
import { AgentConfirmCard } from "@/components/side-chat/agent-confirm-card";
import { legacyPaperScopeIds } from "@/constants/retrieval-scope";
import { useChatState } from "@/hooks/use-chat-state";
import { useThreads } from "@/hooks/use-threads";
import { useReaderStore } from "@/pages/reader/components/reader-provider";
import { createNote } from "@/services/note-service";
import { editThread } from "@/services/thread-service";
import { useChatReaderStore } from "@/store/chat-reader-store";
import { useChatSettingsStore } from "@/store/chat-settings-store";
import { useLayoutStore } from "@/store/layout-store";
import { type SelectedModel, useProviderStore } from "@/store/provider-store";
import { useRetrievalScopeFor } from "@/store/retrieval-scope-store";
import { useWebSearchStore } from "@/store/web-search-store";
import type { Thread, ThreadSummary } from "@/types/thread";
import { registerMobileBackHandler, setMobileNavigationOrigin } from "@/utils/android-back";
import type { UIMessage } from "ai";
import {
  ArrowUp,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronLeft,
  Globe,
  Menu,
  Plus,
  Search,
  Sparkles,
  Square,
  SquarePen,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { toast } from "sonner";

type Scope = "global" | "reader" | "paper";

function metadataObject(thread: Thread | null): Record<string, any> {
  if (!thread?.metadata) return {};
  try {
    return JSON.parse(thread.metadata);
  } catch {
    return {};
  }
}

function ReferenceTray({
  references,
  onInsert,
  onRemove,
  onShowAll,
}: {
  references: { id: string; text: string; markerNum?: number }[];
  onInsert: (marker: string) => void;
  onRemove: (id: string) => void;
  onShowAll: () => void;
}) {
  if (!references.length) return null;
  if (references.length <= 2) {
    return (
      <>
        <div className="m-composer-ref-hint">点击标签可在光标处插入引用标记</div>
        {references.map((reference, index) => {
          const marker = `⟦引用${reference.markerNum ?? index + 1}⟧`;
          return (
            <div key={reference.id} className="m-composer-ref-card">
              <button type="button" className="is-tag" onClick={() => onInsert(marker)}>
                {marker}
              </button>
              <span>{reference.text}</span>
              <button
                type="button"
                className="is-remove"
                onClick={() => onRemove(reference.id)}
                aria-label={`移除${marker}`}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </>
    );
  }
  return (
    <div className="m-reference-tray">
      <span className="m-reference-count">已附 {references.length} 段引用</span>
      <div className="m-reference-chips">
        {references.map((reference, index) => (
          <button
            key={reference.id}
            type="button"
            onClick={() => onInsert(`⟦引用${reference.markerNum ?? index + 1}⟧`)}
          >
            ⟦引用{reference.markerNum ?? index + 1}⟧
          </button>
        ))}
      </div>
      <button type="button" className="m-reference-all" onClick={onShowAll}>
        全部 ▸
      </button>
    </div>
  );
}

function threadTimeBucket(timestamp: number): "今天" | "近 7 天" | "更早" {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const ts = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  if (ts >= startOfToday) return "今天";
  if (ts >= startOfToday - 6 * 86_400_000) return "近 7 天";
  return "更早";
}

function HistoryDrawer({
  open,
  onClose,
  threads,
  currentId,
  onSelect,
  onNew,
  onToggleStar,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  threads: ThreadSummary[];
  currentId?: string | null;
  onSelect: (thread: ThreadSummary) => void;
  onNew: () => void;
  onToggleStar: (thread: ThreadSummary) => void;
  onDelete: (threadId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "starred">("all");
  useEffect(() => {
    if (!open) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.OVERLAY, () => {
      onClose();
      return true;
    });
  }, [onClose, open]);
  if (!open) return null;
  const normalized = query.trim().toLowerCase();
  const filtered = threads.filter((thread) => {
    if (filter === "starred" && !thread.starred) return false;
    return !normalized || thread.title.toLowerCase().includes(normalized);
  });
  const bucketOrder = ["今天", "近 7 天", "更早"] as const;
  const groups = new Map<string, ThreadSummary[]>();
  for (const label of bucketOrder) {
    const matched = filtered.filter((thread) => threadTimeBucket(thread.updated_at || thread.created_at) === label);
    if (matched.length) groups.set(label, matched);
  }
  return createPortal(
    <div className="m-history-layer">
      <button type="button" className="m-history-scrim" onClick={onClose} aria-label="关闭历史对话" />
      <aside className="m-history-drawer" role="dialog" aria-modal="true" aria-label="历史对话">
        <header>
          <button type="button" className="m-icon-btn" onClick={onClose} aria-label="返回">
            <ChevronLeft size={22} />
          </button>
          <h2>历史对话</h2>
        </header>
        <button type="button" className="m-new-chat" onClick={onNew}>
          <Plus size={17} />
          开启新对话
        </button>
        <label className="m-search-field">
          <Search size={16} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索历史对话"
            aria-label="搜索历史对话"
          />
          {query ? (
            <button type="button" className="m-clear-input-btn" onClick={() => setQuery("")} aria-label="清空搜索">
              <X size={13} />
            </button>
          ) : null}
        </label>
        <div className="is-two m-choice-pills">
          <button
            type="button"
            className={`m-choice-pill${filter === "all" ? " is-active" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部
          </button>
          <button
            type="button"
            className={`m-choice-pill${filter === "starred" ? " is-active" : ""}`}
            onClick={() => setFilter("starred")}
          >
            ★ 已星标
          </button>
        </div>
        <div className="m-history-scroll">
          {[...groups.entries()].map(([label, entries]) => (
            <section key={label}>
              <h3>{label}</h3>
              {entries.map((thread) => (
                <div key={thread.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    type="button"
                    className={thread.id === currentId ? "is-active" : ""}
                    style={{ flex: 1, minWidth: 0 }}
                    onClick={() => onSelect(thread)}
                  >
                    <strong>{thread.title || "未命名对话"}</strong>
                    <span>
                      {thread.message_count} 条消息{thread.starred ? " · ★ 已星标" : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={thread.starred ? "取消星标对话" : "星标对话"}
                    onClick={() => onToggleStar(thread)}
                    style={{
                      width: 30,
                      height: 30,
                      padding: 0,
                      flex: "none",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: thread.starred ? "var(--accent)" : "var(--ink-tertiary)",
                    }}
                  >
                    <Star size={14} fill={thread.starred ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    aria-label="删除对话"
                    onClick={() => onDelete(thread.id)}
                    style={{
                      width: 30,
                      height: 30,
                      padding: 0,
                      flex: "none",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </section>
          ))}
          {!filtered.length ? <div className="m-empty-state">没有匹配的历史对话。</div> : null}
        </div>
      </aside>
    </div>,
    document.querySelector(".m-app") ?? document.body,
  );
}

function MobileAIShell({
  scope,
  bookId,
  title,
  sectionLabel,
  currentThread,
  setCurrentThread,
  chatContext,
  onClose,
}: {
  scope: Scope;
  bookId?: string;
  title?: string;
  sectionLabel?: string;
  currentThread: Thread | null;
  setCurrentThread: (thread: Thread | null) => void;
  chatContext: any;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { items } = useMobileLibraryData();
  const { threads, handleToggleStar, handleDeleteThread } = useThreads({
    bookId: scope === "global" ? null : bookId,
    scope: scope === "global" ? "global" : "book",
  });
  const scopedThreads = useMemo(
    () =>
      (threads ?? []).filter((thread) =>
        scope === "global" ? thread.scope === "global" || !thread.book_id : thread.book_id === bookId,
      ),
    [bookId, scope, threads],
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [saveTarget, setSaveTarget] = useState<UIMessage | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const currentIdRef = useRef(currentThread?.id);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const branchTarget = useRef<string | null>(null);
  const viewport = useMobileVisualViewport();
  const { modelProviders, setSelectedModel: setGlobalModel } = useProviderStore();
  const { reasoningLevel, setReasoningLevel } = useChatSettingsStore();
  const webSearch = useWebSearchStore();
  const [searchMode, setSearchMode] = useState("off");

  const {
    input,
    references,
    displayError,
    isInit,
    messages,
    status,
    selectedModel,
    stop,
    setInput,
    setSelectedModel,
    handleRemoveReference,
    registerInputEl,
    handleSubmit,
    handleRetry,
    branchActions,
    handleNewThread,
    handleSelectThread,
  } = useChatState({
    chatContext: { ...chatContext, activeBookId: bookId, threadId: currentThread?.id },
    setActiveBookId: () => {},
    currentThread,
    setCurrentThread,
  });

  useEffect(() => {
    registerInputEl(inputRef.current);
    return () => registerInputEl(null);
  }, [registerInputEl]);
  useEffect(() => {
    currentIdRef.current = currentThread?.id;
    const saved = metadataObject(currentThread)?.mobileSavedMessageIds;
    setSavedIds(new Set(Array.isArray(saved) ? saved : []));
  }, [currentThread?.id, currentThread?.metadata]);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && branchTarget.current) {
      const target = scroller.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(branchTarget.current)}"]`);
      branchTarget.current = null;
      if (target) {
        target.scrollIntoView({ block: "nearest" });
        return;
      }
    }
    if (scroller && messages.length)
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: status === "streaming" ? "smooth" : "auto" });
  }, [messages, status]);

  const markSaved = async (message: UIMessage) => {
    if (!currentThread) return;
    const next = new Set([...savedIds, message.id]);
    try {
      const updated = await editThread(currentThread.id, { metadataPatch: { mobileSavedMessageIds: [...next] } });
      if (currentIdRef.current === currentThread.id) {
        setSavedIds(new Set(metadataObject(updated)?.mobileSavedMessageIds ?? next));
      }
    } catch (error) {
      toast.warning("笔记已保存，但对话中的标记未能保存", { description: String(error) });
    }
  };
  const saveNote = async (message: UIMessage, targetId?: string) => {
    const content = messageText(message).trim();
    if (!content) return;
    const target = targetId ?? bookId;
    if (!target) {
      if (!items.length) {
        toast.info("书库为空，请先添加图书或论文");
        return;
      }
      setSaveTarget(message);
      return;
    }
    await createNote({ bookId: target, title: "AI 对话笔记", content });
    await markSaved(message);
    toast.success("已存为笔记");
  };

  const insertInline = (marker: string) => {
    const textarea = inputRef.current;
    const start = textarea?.selectionStart ?? input.length;
    const end = textarea?.selectionEnd ?? start;
    const next = `${input.slice(0, start)}${marker}${input.slice(end)}`;
    setInput(next);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + marker.length, start + marker.length);
    });
  };
  const referenceTray = (insert: (marker: string) => void) => (
    <ReferenceTray
      references={references}
      onInsert={insert}
      onRemove={handleRemoveReference}
      onShowAll={() => setReferencesOpen(true)}
    />
  );

  const modelOptions = modelProviders
    .filter((provider) => provider.active)
    .flatMap((provider) =>
      provider.models
        .filter((model) => model.active !== false)
        .map((model) => ({
          value: `${provider.provider}::${model.id}`,
          label: model.name || model.id,
          description: provider.name,
        })),
    );
  const modelValue = selectedModel ? `${selectedModel.providerId}::${selectedModel.modelId}` : null;
  const selectModel = (value: string) => {
    const [providerId, modelId] = value.split("::");
    const provider = modelProviders.find((candidate) => candidate.provider === providerId);
    const model = provider?.models.find((candidate) => candidate.id === modelId);
    if (!provider || !model) return;
    const selected: SelectedModel = {
      providerId,
      modelId,
      providerName: provider.name,
      modelName: model.name || model.id,
    };
    setSelectedModel(selected);
    setGlobalModel(selected);
  };
  const openProviders = () => {
    setModelOpen(false);
    setMobileNavigationOrigin("providersOrigin", scope === "global" ? "/chat" : `${scope}:${bookId}`);
    if (scope !== "global") useLayoutStore.getState().navigateToHome();
    navigate("/settings/providers");
  };

  const searchOptions = [
    { value: "off", label: "关闭", description: "仅基于本地图书与笔记回答" },
    { value: "builtin:auto", label: "自动", description: "内置引擎按需检索" },
    { value: "builtin:bing", label: "必应" },
    { value: "builtin:baidu", label: "百度" },
    { value: "builtin:duckduckgo", label: "DuckDuckGo" },
    ...webSearch.enabledProviders
      .filter((provider) =>
        provider === "searxng" ? Boolean(webSearch.searxngUrl.trim()) : Boolean((webSearch as any)[`${provider}Key`]),
      )
      .map((provider) => ({
        value: `provider:${provider}`,
        label:
          (
            {
              bocha: "博查",
              zhipu: "智谱",
              deepseek: "DeepSeek",
              tavily: "Tavily",
              serper: "Serper",
              yuanbao: "腾讯元宝 WSA",
              searxng: "SearXNG",
            } as Record<string, string>
          )[provider] ?? provider,
        description: "已启用且凭据就绪",
      })),
  ];
  const selectSearch = (value: string) => {
    setSearchMode(value);
    if (value === "off") return;
    const [kind, id] = value.split(":");
    if (kind === "builtin") {
      webSearch.setActiveProvider("builtin");
      webSearch.setEngine(id as any);
    } else webSearch.setActiveProvider(id as any);
  };

  const welcome =
    scope === "global"
      ? {
          title: "跨书库与论文库讨论",
          subtitle: "随时查阅已建索引的图书、论文与原文出处",
          prompts: [
            "对比我书库里关于同一主题的几段论述",
            "用三句话总结一篇论文的核心观点",
            "整理书库与论文库中关于记忆的共通观点",
          ],
        }
      : {
          title: "围绕当前内容讨论",
          subtitle: "优先核对当前阅读位置与上下文原文，可随时整理成笔记",
          prompts:
            scope === "reader"
              ? ["梳理这一章的核心意象", "解释当前这段作者的观点", "把这一章的重点整理成当前作品笔记"]
              : ["解释当前小节的论证", "总结论文的创新点和局限", "把当前小节整理成论文笔记"],
        };
  const streaming = status === "streaming" || status === "submitted";
  const searchLabel =
    searchMode === "off" ? "联网" : (searchOptions.find((option) => option.value === searchMode)?.label ?? "自动");

  return (
    <section id={scope === "paper" ? "paper-chat-panel" : "chat-sidebar"} className="m-ai-screen">
      <header className="m-ai-topbar">
        <div>
          <button type="button" className="m-icon-btn" onClick={onClose} aria-label="返回">
            <ChevronLeft size={22} />
          </button>
          <button type="button" className="m-icon-btn" onClick={() => setHistoryOpen(true)} aria-label="历史对话">
            <Menu size={20} />
          </button>
        </div>
        <button type="button" className="m-model-button" onClick={() => setModelOpen(true)} aria-label="选择模型">
          <span>{selectedModel?.modelName || "选择模型"}</span>
          <ChevronDown size={14} />
        </button>
        <div>
          <button type="button" className="m-icon-btn" onClick={handleNewThread} aria-label="新建对话">
            <SquarePen size={20} />
          </button>
        </div>
      </header>
      {scope !== "global" ? (
        <div className="m-ai-context">
          <BookOpen size={14} />
          <span>
            {title || "当前作品"}
            {sectionLabel ? ` · ${sectionLabel}` : ""}
          </span>
        </div>
      ) : null}
      <div className="m-chat-host m-scroll-host">
        <div ref={scrollRef} className="m-chat-scroll">
          {messages.length === 0 && isInit.current ? (
            <div className="m-chat-welcome">
              <div className="m-chat-welcome-hero">
                <div className="m-chat-welcome-mark">
                  <Sparkles size={20} />
                </div>
                <div>
                  <h1>{welcome.title}</h1>
                  <p>{welcome.subtitle}</p>
                </div>
              </div>
              <div className="m-starter-label">试试这样问</div>
              <div className="m-starter-list">
                {welcome.prompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      setInput(prompt);
                      void handleSubmit(prompt);
                    }}
                  >
                    {prompt}
                    <ArrowUp size={15} />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {!messages.length && !isInit.current ? (
            <div className="m-loading">
              <MobileSageLoader label="正在读取对话" />
            </div>
          ) : null}
          <MobileChatMessages
            messages={messages}
            status={status}
            error={displayError}
            savedIds={savedIds}
            branchActions={branchActions}
            onBranchJump={(id) => { branchTarget.current = id; }}
            onSaveNote={(message) => void saveNote(message)}
            onRetry={handleRetry}
          />
        </div>
        <MobileOverlayScrollbar scrollerRef={scrollRef} />
      </div>
      <div className="m-agent-confirm">
        <AgentConfirmCard />
      </div>
      <div
        className="m-composer-dock"
        style={{ transform: viewport.keyboardInset ? `translateY(-${viewport.keyboardInset}px)` : undefined }}
      >
        {referenceTray(insertInline)}
        <div className="m-composer-box">
          <MobileAutoResizeTextarea
            ref={inputRef}
            value={input}
            onValueChange={setInput}
            placeholder={
              scope === "global"
                ? "向全库提问，跨图书与论文溯源讨论…"
                : scope === "paper"
                  ? "围绕本篇论文提问，或整理研究笔记…"
                  : "围绕本书提问，或让助手整理成笔记…"
            }
            fullscreenTitle="提问"
            fullscreenSubtitle={scope === "global" ? "全局助手" : title || "围绕当前内容"}
            fullscreenContent={referenceTray}
            onSubmit={() => void handleSubmit()}
            submitDisabled={!input.trim() || streaming}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !(event.nativeEvent as KeyboardEvent).isComposing) {
                event.preventDefault();
                if (input.trim() && !streaming) void handleSubmit();
              }
            }}
            ariaLabel="AI 提问"
          />
          <div className="m-composer-footer">
            <div>
              <button
                type="button"
                className={`m-mode-chip${reasoningLevel !== "low" ? " is-on" : ""}`}
                onClick={() => setThinkingOpen(true)}
              >
                <Brain size={14} />
                {reasoningLevel === "low" ? "轻快" : reasoningLevel === "high" ? "深入" : "标准"}
              </button>
              <button
                type="button"
                className={`m-mode-chip${searchMode !== "off" ? " is-on" : ""}`}
                onClick={() => setSearchOpen(true)}
              >
                <Globe size={14} />
                {searchLabel}
              </button>
            </div>
            <button
              type="button"
              className={`m-send-orb${streaming ? " is-stop" : ""}`}
              disabled={!streaming && !input.trim()}
              onClick={() => (streaming ? stop() : void handleSubmit())}
              aria-label={streaming ? "停止生成" : "发送"}
            >
              {streaming ? <Square size={15} /> : <ArrowUp size={18} />}
            </button>
          </div>
        </div>
      </div>

      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        threads={scopedThreads}
        currentId={currentThread?.id}
        onNew={() => {
          setHistoryOpen(false);
          handleNewThread();
        }}
        onSelect={(thread) => {
          void handleSelectThread(thread);
          setHistoryOpen(false);
        }}
        onToggleStar={(thread) => void handleToggleStar(thread)}
        onDelete={(threadId) => {
          void handleDeleteThread(threadId).then(() => {
            if (threadId === currentThread?.id) handleNewThread();
          });
        }}
      />
      <MobileOptionPickerSheet
        open={modelOpen}
        title="选择模型"
        options={modelOptions.length ? modelOptions : [{ value: "", label: "还没有可用的模型", disabled: true }]}
        value={modelValue}
        onChange={selectModel}
        onClose={() => setModelOpen(false)}
        footer={
          <button type="button" className="m-manage-providers" onClick={openProviders}>
            管理模型提供商
          </button>
        }
      />
      <MobileOptionPickerSheet
        open={thinkingOpen}
        title="思考强度"
        value={reasoningLevel}
        onChange={setReasoningLevel}
        onClose={() => setThinkingOpen(false)}
        options={[
          { value: "low", label: "轻快", description: "快速直答" },
          { value: "medium", label: "标准", description: "平衡深度与速度" },
          { value: "high", label: "深入", description: "多步推理与原文核对" },
        ]}
      />
      <MobileOptionPickerSheet
        open={searchOpen}
        title="联网引擎"
        value={searchMode}
        onChange={selectSearch}
        onClose={() => setSearchOpen(false)}
        options={searchOptions}
      />
      <MobileBottomSheet
        open={referencesOpen}
        title={`本轮已选引用 (${references.length})`}
        onClose={() => setReferencesOpen(false)}
      >
        <div className="m-reference-detail-list">
          {references.map((reference, index) => (
            <div key={reference.id} style={{ display: "flex", alignItems: "stretch", gap: 6 }}>
              <button
                type="button"
                style={{ flex: 1, minWidth: 0 }}
                onClick={() => {
                  insertInline(`⟦引用${reference.markerNum ?? index + 1}⟧`);
                  setReferencesOpen(false);
                }}
              >
                <strong>⟦引用{reference.markerNum ?? index + 1}⟧</strong>
                <span>{reference.text}</span>
              </button>
              <button
                type="button"
                aria-label="删除此引用"
                onClick={() => handleRemoveReference(reference.id)}
                style={{
                  flexShrink: 0,
                  width: 38,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--ink-tertiary)",
                }}
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
        {references.length > 0 ? (
          <button
            type="button"
            className="is-danger m-settings-action-btn"
            style={{ marginTop: 12 }}
            onClick={() => {
              for (const ref of references) handleRemoveReference(ref.id);
              setReferencesOpen(false);
            }}
          >
            清空全部引用
          </button>
        ) : null}
      </MobileBottomSheet>
      <MobileOptionPickerSheet
        open={Boolean(saveTarget)}
        title="存为笔记并归档到"
        value={null}
        options={items.map((item) => ({
          value: item.id,
          label: item.title,
          description: item.kind === "paper" ? "论文" : "图书",
        }))}
        onChange={(target) => {
          if (saveTarget) void saveNote(saveTarget, target);
          setSaveTarget(null);
        }}
        onClose={() => setSaveTarget(null)}
      />
    </section>
  );
}

function GlobalAI({ onClose }: { onClose: () => void }) {
  const { currentThread, setCurrentThread } = useChatReaderStore();
  return (
    <MobileAIShell
      scope="global"
      currentThread={currentThread}
      setCurrentThread={setCurrentThread}
      chatContext={{ agentScope: "central", workspaceHostId: "central" }}
      onClose={onClose}
    />
  );
}

function ReaderAI({ bookId, title, onClose }: { bookId: string; title?: string; onClose: () => void }) {
  const reader = useReaderStore((state) => state);
  const retrievalScope = useRetrievalScopeFor("reader", bookId);
  const bookTocMd = useMemo(() => {
    const walk = (items: any[], depth: number): string =>
      items.map((item) => `${"  ".repeat(depth)}- ${item.label}`).join("\n");
    return walk(reader?.bookData?.bookDoc?.toc ?? [], 0);
  }, [reader?.bookData]);
  if (!reader) return null;
  return (
    <MobileAIShell
      scope="reader"
      bookId={bookId}
      title={title}
      sectionLabel={reader.progress?.sectionLabel || undefined}
      currentThread={reader.currentThread}
      setCurrentThread={reader.setCurrentThread}
      chatContext={{
        agentScope: "reader",
        workspaceHostId: `reader:${bookId}`,
        activeSectionLabel: reader.progress?.sectionLabel,
        bookTocMd,
        retrievalScope,
      }}
      onClose={onClose}
    />
  );
}

function PaperAI({ paperId, title, onClose }: { paperId: string; title: string; onClose: () => void }) {
  const [currentThread, setCurrentThread] = useState<Thread | null>(null);
  const retrievalScope = useRetrievalScopeFor("paper", paperId);
  const paperScopeIds = legacyPaperScopeIds(retrievalScope, paperId);
  return (
    <MobileAIShell
      scope="paper"
      bookId={paperId}
      title={title}
      currentThread={currentThread}
      setCurrentThread={setCurrentThread}
      chatContext={{ agentScope: "paper", workspaceHostId: `paper:${paperId}`, retrievalScope, paperScopeIds }}
      onClose={onClose}
    />
  );
}

export default function MobileAI({
  scope,
  bookId,
  title,
  onClose,
}: { scope: Scope; bookId?: string; title?: string; onClose: () => void }) {
  if (scope === "reader" && bookId) return <ReaderAI bookId={bookId} title={title} onClose={onClose} />;
  if (scope === "paper" && bookId) return <PaperAI paperId={bookId} title={title ?? "当前论文"} onClose={onClose} />;
  return <GlobalAI onClose={onClose} />;
}
