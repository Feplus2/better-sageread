import { buildPrompt } from "@/constants/prompt";
import type { ChatContext } from "@/hooks/use-chat-state";
import { cacheCitedWebImages } from "@/services/answer-image-service";
import { compressDroppedIntoSummary } from "@/services/conversation-summary-service";
import { getLiveReadingPosition } from "@/services/reading-position/live-position";
import {
  formatFallbackPosition,
  formatPositionForPrompt,
  resolveLiveReadingPosition,
} from "@/services/reading-position/position-service";
import { composeDynamicTail } from "@/services/time-awareness";
import { useChatSettingsStore } from "@/store/chat-settings-store";
import { useProviderStore } from "@/store/provider-store";
import { resolveRequestTaskWorkspaceRoot } from "@/store/task-workspace-store";
import { useWebSearchStore } from "@/store/web-search-store";
import type { UIMessage } from "@ai-sdk/react";
import {
  type ChatRequestOptions,
  type ChatTransport,
  type LanguageModel,
  type PrepareSendMessagesRequest,
  type Tool,
  type UIMessageChunk,
  convertToModelMessages,
  isStepCount,
  streamText,
} from "ai";
import { toast } from "sonner";
import { getMcpToolsForScope } from "./mcp/mcp-manager";
import { buildIllustrationGuide } from "./prompts/illustrations";
import { resolveContextBudget, resolveMaxOutputTokens } from "./providers/context-window";
import { withResponsesProviderOptions } from "./providers/factory";
import { wrapToolsForNativeImages } from "./providers/native-tool-output";
import { resolveProviderProtocol, supportsNativeToolImages } from "./providers/protocol";
import { chatReasoningProviderOptions } from "./providers/reasoning-map";
import { modelSupportsVision } from "./providers/vision-map";
import { latestImageAttachments } from "./tools/deepseek-web";
import { getDocumentToolMode } from "./tools/document/mode";
import { buildLazyToolset, buildToolDirectoryBoard, shouldUseDirectoryMode } from "./tools/lazy-toolset";
import { getToolsForScope } from "./tools/registry";
import {
  adaptToolHistoryForRequest,
  loadMemorySection,
  loadWorkspaceSection,
  processQuoteMessages,
  resolveImageAttachmentsForRequest,
  sanitizeLegacyMcpHistoryImages,
  sanitizeMessageParts,
  selectMessagesWithinBudget,
  stripFileParts,
  withUnavailableDynamicHistoryStubs,
} from "./utils";
import { injectConversationSummary } from "./utils/conversation-summary-message";
import { repairImageDataUrl, sniffImageMediaType } from "./utils/media-sniff";
import { wrapToolsWithGuard } from "./utils/tool-guard";
import { compactAgedRagResults } from "./utils/tool-result-slimming";
import { effectiveWorkspaceRoot } from "./utils/workspace-context";

/**
 * D3 动态状态段：每轮可能变化的【当前阅读位置】统一放 system prompt 尾部动态区
 * （其后的最末尾是每轮必变的【当前时间】，见 services/time-awareness），
 * 保证其前面的全部注入段（基词/工具/目录/工作区/记忆）前缀稳定，最大化提示缓存命中。
 *
 * 2026-10-20 阅读位置桥改造（用户拍板）：
 * - 书籍与论文统一注入"精确坐标"（mdbook 文件 + 字符偏移 + 估算分块区间 + 进度），
 *   位置来自活位置注册表（渲染层实时写入），以本轮为准；目录不可用时按 spine 兜底；
 * - 不再注入论文当前小节正文（目录崩坏时会退化成整篇灌入；改为模型按当前文档模式
 *   使用 readDocument(position=true) 或 Legacy readAtReadingPosition 扩窗读取）；
 * - 坐标换算失败时降级为章节/小节名，不阻塞聊天。
 */
async function buildDynamicStateSection(chatContext: ChatContext | undefined): Promise<string> {
  const agentScope = chatContext?.agentScope ?? "reader";
  const docId = chatContext?.activeBookId;
  if (!docId) return "";

  if (agentScope === "reader") {
    // 分支调用而非传联合 scope：getLiveReadingPosition/resolveLiveReadingPosition 的重载按 scope 收窄
    const snapshot = await resolveLiveReadingPosition("reader", docId);
    if (snapshot) return formatPositionForPrompt(snapshot, getDocumentToolMode());
    // 坐标暂不可用：至少给出章节/小节名（并在文案里声明历史位置可能过时）
    return formatFallbackPosition(getLiveReadingPosition("reader", docId));
  }
  if (agentScope === "paper") {
    const snapshot = await resolveLiveReadingPosition("paper", docId);
    if (snapshot) return formatPositionForPrompt(snapshot, getDocumentToolMode());
    return formatFallbackPosition(getLiveReadingPosition("paper", docId));
  }
  return "";
}
export function finishMetadata(part: { finishReason?: string; totalUsage?: unknown }): {
  finishReason?: string;
  totalUsage?: unknown;
} {
  return { finishReason: part.finishReason, totalUsage: part.totalUsage };
}

export class CustomChatTransport implements ChatTransport<UIMessage> {
  private model: LanguageModel | null;
  private prepareSendMessagesRequest?: PrepareSendMessagesRequest<UIMessage>;

  constructor(
    model: LanguageModel | null,
    options?: {
      prepareSendMessagesRequest?: PrepareSendMessagesRequest<UIMessage>;
      /** 面板的 agent scope：body 未携带 chatContext 时按此从活注册表兜底（G 修复） */
      scopeHint?: string;
    },
  ) {
    this.model = model;
    this.prepareSendMessagesRequest = options?.prepareSendMessagesRequest;
    this.scopeHint = options?.scopeHint;
  }
  private scopeHint?: string;

  updateModel(model: LanguageModel | null) {
    this.model = model;
  }

  async sendMessages(
    options: {
      chatId: string;
      messages: UIMessage[];
      abortSignal: AbortSignal | undefined;
    } & {
      trigger: "submit-message" | "regenerate-message";
      messageId: string | undefined;
    } & ChatRequestOptions,
  ): Promise<ReadableStream<UIMessageChunk>> {
    // 未配置/未启用模型时直接给引导提示（原先兜底字符串 "deepseek-chat" 会被 AI SDK v7
    // 路由到默认 provider —— Vercel AI Gateway，报出与用户配置完全无关的网关错误）
    const model = this.model;
    if (model == null) {
      throw new Error("还没有可用模型：请先到 设置 → 模型提供商 填写 API Key 并启用一个模型，选中后再发送消息");
    }
    let requestBody = options.body;

    if (this.prepareSendMessagesRequest) {
      const prepared = await this.prepareSendMessagesRequest({
        id: options.chatId,
        messages: options.messages,
        requestMetadata: options.metadata,
        body: options.body as Record<string, any> | undefined,
        credentials: undefined,
        headers: options.headers,
        api: "",
        trigger: options.trigger,
        messageId: options.messageId,
      });

      requestBody = prepared.body;
    }

    const hasRequestContext = Boolean((requestBody as any)?.chatContext);
    let chatContext = (requestBody as any)?.chatContext as ChatContext | undefined;
    if (!chatContext) {
      // 活注册表兜底：body 未带（prepare 链任何一环断裂）时按 scopeHint 读最新快照
      const { getLiveChatContext } = await import("./utils/live-chat-context");
      chatContext = getLiveChatContext(this.scopeHint);
    }
    const activeBookId = chatContext?.activeBookId;
    const agentScope = chatContext?.agentScope ?? "reader";
    const workspaceRoot = hasRequestContext
      ? (resolveRequestTaskWorkspaceRoot(
          chatContext?.workspaceHostId,
          chatContext?.threadId,
          true,
          chatContext?.workspaceRootOverride,
        ) ?? (await effectiveWorkspaceRoot(agentScope)))
      : await effectiveWorkspaceRoot(agentScope);

    const sel = useProviderStore.getState().selectedModel;

    // J2：当前模型不支持多模态时，剔除全部 file part（含历史图片）——
    // 纯文本模型只是看不到图，绝不因图片内容报 API 错误
    const visionOk = !sel || modelSupportsVision(sel.providerId, sel.modelId);
    let messagesForProcess = visionOk ? options.messages : stripFileParts(options.messages);

    // J2 补环：存量 file part 的 mediaType 可能是 text/plain（早期 blob.type 错误落库），
    // 按 base64 魔数嗅探修正 mediaType 字段与 dataUrl MIME 前缀（部分提供商按 URL 头判类型）
    if (visionOk) {
      messagesForProcess = messagesForProcess.map((message) => {
        if (!Array.isArray(message.parts)) return message;
        let touched = false;
        const parts = (message.parts as any[]).map((part: any) => {
          if (part?.type !== "file" || typeof part.url !== "string") return part;
          if (
            typeof part.mediaType === "string" &&
            part.mediaType.startsWith("image/") &&
            part.url.startsWith(`data:${part.mediaType}`)
          ) {
            return part;
          }
          const sniffed = sniffImageMediaType(part.url);
          if (!sniffed) return part;
          touched = true;
          return { ...part, mediaType: sniffed, url: repairImageDataUrl(part.url) };
        });
        return touched ? ({ ...message, parts } as typeof message) : message;
      });
    }

    const processedMessages = processQuoteMessages(await resolveImageAttachmentsForRequest(messagesForProcess));
    // 上下文预算按所选模型真实窗口计算：触发线 = 窗口×80%，压缩到触发线的 50%，最近 10 条保底；
    // 窗口来自模型列表接口（context_length 等）优先、内置家族表兜底（见 providers/context-window.ts）
    const budgetProvider = sel
      ? useProviderStore.getState().modelProviders.find((provider) => provider.provider === sel.providerId)
      : undefined;
    const budgetModel = sel ? budgetProvider?.models.find((model) => model.id === sel.modelId) : undefined;
    const contextBudget = resolveContextBudget(sel?.modelId, budgetModel?.contextWindow, budgetModel?.maxOutputTokens);
    const { kept: budgetedMessages, dropped } = selectMessagesWithinBudget(processedMessages, {
      budget: contextBudget.highWater,
      lowWater: contextBudget.lowWater,
      floor: contextBudget.floor,
    });
    // D5 L2 存根活塞：十进位轮次块批处理降级老轮次 RAG 结果（引用位冻结 + clear_at_least）；
    // 置于水位活塞之后——已被泄压丢弃的消息无需再处理
    const selectedMessages = compactAgedRagResults(budgetedMessages);

    // 超预算裁掉的旧消息：滚动压缩为摘要并持久化到 thread.metadata；稍后注入保留段切点 user 消息
    let summaryText: string | null = null;
    if (dropped.length > 0) {
      if (chatContext?.threadId) {
        summaryText = await compressDroppedIntoSummary({ threadId: chatContext.threadId, dropped, agentScope });
      }
      console.log("🗜️ [上下文预算] 裁剪历史消息:", {
        droppedCount: dropped.length,
        keptCount: selectedMessages.length,
        hasSummary: !!summaryText,
        contextWindow: contextBudget.contextWindow,
        windowSource: contextBudget.source,
        highWater: contextBudget.highWater,
        lowWater: contextBudget.lowWater,
      });
    }

    // 根据 Agent 角色动态组装工具集（paper scope 时 activeBookId 即论文 id；retrievalScope 为用户划定的检索范围，
    // paperScopeIds 仅作旧版 paperSearch 的映射）
    // 批次 B3/D：并入当前 scope 启用的 MCP server 工具（连接失败逐个提示，不阻塞本条消息）
    const mcp = await getMcpToolsForScope(agentScope);
    for (const failure of mcp.failures) {
      toast.warning(`MCP 服务器「${failure.server}」连接失败：${failure.error}，已跳过`);
    }

    // P1：包装安全守卫——写/执行/外发类工具按安全模式弹确认卡（界外判定在 Rust 侧；mcp_ 前缀工具同样受门控）
    const desktopWebTools = useWebSearchStore.getState().desktopWebTools;
    const imageAttachments = desktopWebTools ? latestImageAttachments(options.messages) : [];
    const guardedTools = wrapToolsWithGuard(
      {
        ...getToolsForScope(agentScope, {
          imageAttachments,
          bookId: activeBookId,
          paperId: activeBookId,
          retrievalScope: chatContext?.retrievalScope,
          paperScopeIds: chatContext?.paperScopeIds,
          threadId: chatContext?.threadId,
          threadMessages: options.messages,
        }),
        ...mcp.tools,
      },
      agentScope,
      workspaceRoot,
    );

    // D8 目录牌模式（预算守门：工具池 >30 个或 schema >12k 字符自动启用）：
    // 请求工具面换 describeTool/useTool 惰性入口，真实工具（含守卫包装）经 useTool 转发执行；
    // 目录牌文本进 system 静态区（随 scope/连接器集稳定，缓存友好）。
    // P1-4：new 模式强制轻量目录牌（只发名字+一句话），把每步 ~2.4k token 的完整 schema 换成一个 describeTool 调用
    const { getDocumentToolMode } = await import("./tools/document/mode");
    const forceDirectoryForNewMode = agentScope !== "central" && getDocumentToolMode() === "new";
    const debugDisableDirectory =
      (globalThis as { __SAGEREAD_DISABLE_DIRECTORY__?: boolean }).__SAGEREAD_DISABLE_DIRECTORY__ === true;
    const directoryMode = debugDisableDirectory
      ? false
      : forceDirectoryForNewMode || shouldUseDirectoryMode(guardedTools);
    const tools: Record<string, Tool> = directoryMode ? buildLazyToolset(guardedTools) : guardedTools;

    // 协议现代化（2026-10-22）：原生 provider 的工具结果可以按官方格式回传图片；
    // chat 通道继续走 fetch 层图片桥（factory 已按协议挂桥）。
    const selectedProvider = sel
      ? useProviderStore.getState().modelProviders.find((provider) => provider.provider === sel.providerId)
      : undefined;
    const providerProtocol = sel
      ? resolveProviderProtocol({
          providerId: sel.providerId,
          baseUrl: selectedProvider?.baseUrl,
          modelId: sel.modelId,
          apiStyle: selectedProvider?.apiStyle,
        })
      : "chat";
    // 原生工具图只按协议判定不够：切到纯文本模型后历史工具图会以图片 part 重发导致 400
    const toolsForModel =
      supportsNativeToolImages(providerProtocol) && visionOk ? wrapToolsForNativeImages(tools, guardedTools) : tools;

    // MCP 连接生命周期跟随本次请求：流结束或用户中止时关闭（closeAll 幂等，双保险）
    options.abortSignal?.addEventListener("abort", () => void mcp.closeAll(), { once: true });

    // sanitizeMessageParts：中断残留的 undefined text part 归一（否则 convert 后 zod 校验报 Invalid prompt）
    // 请求开始快照先剥旧 raw MCP 图片，再做 direct↔directory；之后执行的 live MCP 结果不经过历史 sanitize。
    const sanitizedHistory = sanitizeLegacyMcpHistoryImages(sanitizeMessageParts(selectedMessages));
    const modelInputMessages = adaptToolHistoryForRequest(sanitizedHistory, {
      directoryMode,
      tools: guardedTools,
    });
    // v6 起 convertToModelMessages 为异步（v3 规范），必须 await。
    // dynamic:false 的缺失工具 stub 仅进转换副本；streamText 仍只用下面的 toolsForModel，不扩大 live 工具面。
    const conversionTools = withUnavailableDynamicHistoryStubs(modelInputMessages, toolsForModel);
    const convertedMessages = await convertToModelMessages(modelInputMessages, {
      tools: conversionTools,
      ignoreIncompleteToolCalls: true,
    });

    // 历史消息保持原文，不注入时间前缀，避免模型把系统元数据误认为自己的输出格式。
    // 前情摘要放在保留段第一条 user 消息前缀（切点），不再拼进 systemPrompt：
    // 摘要变化时只击穿切点之后的前缀缓存，system 与最近对话保持逐字节稳定。
    const messagesForModel = injectConversationSummary(convertedMessages, summaryText);

    // D3 静态优先布局：buildPrompt（基词+静态段+技能+metadata，按书稳定）在前，
    // 工作区/记忆段（准静态）居中，每轮可能变化的动态状态殿后；前情摘要走上面的消息切点。
    const dynamicSection = await buildDynamicStateSection(chatContext);
    // 动态段顺序：【当前阅读位置】（翻页变）→【当前时间】（每轮必变）。
    // 当前时间必须压在 system prompt 最尾部：这样它前面的所有段（含阅读位置）保持逐字节稳定，
    // 每轮只击穿这一段，前缀缓存命中最大化；位置段为空/降级时也仍要注入当前时间。
    const attachmentHint =
      guardedTools.imageSearch && imageAttachments.length
        ? `本轮有 ${imageAttachments.length} 张图片附件。仅当用户要求反向搜图时，按图片出现顺序使用 attachmentIndex，不要把图片数据写进工具参数。`
        : "";
    const dynamicTail = composeDynamicTail([dynamicSection, attachmentHint].filter(Boolean).join("\n\n"));
    const directoryBoard = directoryMode ? `\n\n${buildToolDirectoryBoard(guardedTools)}` : "";
    const systemPrompt =
      (await buildPrompt(chatContext)) +
      directoryBoard +
      // 工作区根 + 文件即记忆（memory.md）：三 scope 统一在此注入，按 scope 解析生效根
      (await loadWorkspaceSection(agentScope, workspaceRoot)) +
      (await loadMemorySection(agentScope, workspaceRoot)) +
      // 在长工具目录之后提示模型如何判断本轮是否需要插图。不要改写用户的问题。
      (desktopWebTools ? buildIllustrationGuide(visionOk, guardedTools) : "") +
      // 前情摘要已挪到切点 user 消息（见 messagesForModel）；systemPrompt 保持与摘要无关的静态前缀
      (dynamicTail ? `\n\n${dynamicTail}` : "");

    // P3 思考强度档位：AI SDK 原生参数族（openai/google/openrouter/grok）在此下发；
    // DeepSeek/GLM/Qwen/Kimi 等自定义端点由 factory 的动态 fetch 包装打请求体补丁
    const reasoningLevel = useChatSettingsStore.getState().reasoningLevel;
    const providerOptions = sel
      ? withResponsesProviderOptions(
          sel.providerId,
          chatReasoningProviderOptions(sel.providerId, sel.modelId, reasoningLevel, providerProtocol),
        )
      : undefined;

    // P0 可靠性：步数预算临近上限时强制收口，避免 20 步截断导致空答案（G1 跨文献 rep1）
    const STEP_LIMIT = 20;
    const FORCE_FINAL_ANSWER_AT = STEP_LIMIT - 2;
    const forcedFinalInstructions = `${systemPrompt}\n\n【步骤预算】已接近本轮工具调用上限，不要再调用任何工具；请立即基于已获得的信息给出最终答案，并明确说明还有哪些信息没拿到。`;
    const result = streamText({
      model,
      messages: messagesForModel,
      abortSignal: options.abortSignal,
      maxOutputTokens: resolveMaxOutputTokens(sel?.providerId ?? "", budgetModel?.maxOutputTokens),
      toolChoice: "auto",
      stopWhen: isStepCount(STEP_LIMIT),
      tools: toolsForModel,
      prepareStep: ({ stepNumber }) =>
        stepNumber >= FORCE_FINAL_ANSWER_AT
          ? { toolChoice: "none" as const, instructions: forcedFinalInstructions }
          : undefined,
      // v7：system 更名 instructions（语义不变，逐字节兼容缓存）
      instructions: systemPrompt,
      onEnd: () => {
        void mcp.closeAll();
      },
      // v7 providerOptions 要求 JSON 兼容值；档位映射产物即 JSON（string/number）
      ...(providerOptions ? { providerOptions: providerOptions as Record<string, any> } : {}),
    });

    return result.toUIMessageStream({
      onEnd: ({ responseMessage }) => {
        if (desktopWebTools && guardedTools.imageSearch) cacheCitedWebImages(responseMessage.parts);
      },
      onError: (error) => {
        console.log("error", error);
        if (error == null) {
          return "Unknown error";
        }
        if (typeof error === "string") {
          return error;
        }
        if (error instanceof Error) {
          return error.message;
        }
        return JSON.stringify(error);
      },
      messageMetadata: ({ part }) => {
        if (part.type === "finish") return finishMetadata(part);
      },
    });
  }

  async reconnectToStream(
    _options: {
      chatId: string;
    } & ChatRequestOptions,
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}
