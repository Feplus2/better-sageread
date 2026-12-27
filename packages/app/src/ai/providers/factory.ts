import { effectiveModelKey } from "@/services/deepseek-access";
import { type SelectedModel, useProviderStore } from "@/store/provider-store";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { fetch as fetchTauri } from "@tauri-apps/plugin-http";
import type { LanguageModel } from "ai";
import { doubaoResponsesProviderOptions, wrapDoubaoResponsesFetch } from "./doubao-response";
import {
  type ProviderApiStyle,
  normalizeGeminiBaseUrl,
  normalizeOpenAIBaseUrl,
  resolveAnthropicCompatibleBaseUrl,
  resolveProviderProtocol,
} from "./protocol";
import {
  type ReasoningLevel,
  anthropicThinkingBodyPatch,
  auxThinkingLevel,
  chatReasoningBodyPatch,
  chatReasoningProviderOptions,
  lookupCap,
  responsesReasoningBodyPatch,
} from "./reasoning-map";
import { wrapOpenAICompatToolImagesFetch } from "./tool-image-bridge";
import { VISION_NAME_RE, modelSupportsVision } from "./vision-map";

export interface ProviderConfig {
  providerId: string;
  apiKey?: string;
  baseUrl?: string;
  /** 显式 API 协议（预置 provider 有默认值；自定义 provider 可在设置里选） */
  apiStyle?: ProviderApiStyle;
  /** 轻量任务：注入"关闭思考"请求体参数（DeepSeek V4 默认开思考，轻量任务会慢一个数量级） */
  disableThinking?: boolean;
  /** 模型 ID（关闭思考参数按模型分档时用，如 Kimi K3 用 reasoning_effort、思考专用模型不下发） */
  modelId?: string;
  /** 聊天模型：按请求时刻的用户档位动态打思考强度补丁（P3，分档表见 reasoning-map.ts） */
  reasoningLevelRef?: () => ReasoningLevel;
  fetch?: typeof fetch;
}

/** 按端点/模型求"关闭思考"请求体补丁；不认识或关不掉的返回 null（不乱发防 400） */
function thinkingOffPatch(
  providerId: string,
  baseUrl?: string,
  modelId?: string,
): ((body: Record<string, unknown>) => void) | null {
  const id = (modelId ?? "").toLowerCase();
  const capability = lookupCap(id);
  if (capability?.transport === "switch" && capability.alwaysOn) return null;
  // DeepSeek V4：thinking 默认开启，thinking:{type:"disabled"} 关闭（官方文档）
  if (providerId === "deepseek")
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  const host = (baseUrl ?? "").toLowerCase();
  // GLM（智谱 bigmodel）：可关的 thinking:{type:"disabled"}；GLM-5.3 系恒思考
  // （disabled 必 400）→ 降表内最低档（能禁则禁，不能禁取最低——用户口径）
  if (host.includes("bigmodel.cn")) {
    const cap = lookupCap(id);
    if (cap?.alwaysOn) {
      const low = auxThinkingLevel(cap);
      if (low)
        return (body) => {
          body.reasoning_effort = low;
        };
      return null;
    }
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  }
  // Qwen4 与原生 effort 型号沿用聊天分派，旧预算型号用开关。
  if (host.includes("dashscope")) {
    if (lookupCap(id)?.transport === "effort") return chatReasoningBodyPatch(providerId, baseUrl, id, "off");
    return (body) => {
      body.enable_thinking = false;
    };
  }
  // Kimi（Moonshot）：K3 系列用顶层 reasoning_effort（low/high/max），K2.x 混合模型用 thinking disabled；
  // 思考专用型号（kimi-k2-thinking 等）关不掉，不下发
  if (host.includes("moonshot") || host.includes("kimi.com") || host.includes("kimi.ai")) {
    if (/^(kimi-)?k3/.test(id))
      return (body) => {
        body.reasoning_effort = "low";
      };
    if (id.includes("thinking")) return null;
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  }
  // 腾讯 TokenHub：Hy4 系列支持关闭，其他恒思考型号按表取最低档。
  if (host.includes("tencentmaas")) {
    const cap = lookupCap(id);
    if (cap?.alwaysOn) {
      const low = auxThinkingLevel(cap);
      if (low)
        return (body) => {
          body.reasoning_effort = low;
        };
      return null;
    }
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  }
  // 豆包（火山方舟 ark.*.volces.com）：thinking:{type:"disabled"}；思考专用型（表内
  // alwaysOn 行：-thinking/evolving 等）关不掉不下发（与 reasoning-map volces 分支同口径）
  if (host.includes("volces.com")) {
    const cap = lookupCap(id);
    if (cap?.alwaysOn) return null;
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  }
  // MiMo（小米 api.xiaomimimo.com）：官方深度思考文档口径 thinking:{type:"disabled"}
  // （与 chatReasoningBodyPatch 的 off 分支同口径；旧 host 检查 mimo.mi.com 不匹配官方端点）
  if (host.includes("xiaomimimo.com") || host.includes("mimo.mi.com") || host.includes("mimo.xiaomi"))
    return (body) => {
      body.thinking = { type: "disabled" };
    };
  return null;
}

/** 包装 fetch：把补丁写进 JSON 请求体；若端点 400 报思考参数相关错误，去掉补丁重放一次（防未来端点变更击穿轻量任务） */
function wrapThinkingOffFetch(
  base: typeof fetch | undefined,
  patch: (body: Record<string, unknown>) => void,
): typeof fetch {
  const inner = base ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  return async (input, init) => {
    if (!init?.body || typeof init.body !== "string") return inner(input, init);
    let patched: RequestInit;
    try {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      patch(body);
      patched = { ...init, body: JSON.stringify(body) };
    } catch {
      return inner(input, init); // 非 JSON 请求体原样透传
    }
    const res = await inner(input, patched);
    if (res.status === 400) {
      const text = await res
        .clone()
        .text()
        .catch(() => "");
      if (/thinking|reasoning|enable_thinking/i.test(text)) return inner(input, init);
    }
    return res;
  };
}

/**
 * 聊天模型的动态思考强度包装（P3）：每次请求时读取当前档位，按端点分档表打请求体补丁
 * （DeepSeek/GLM/Qwen/Kimi；AI SDK 原生参数族走 transport 的 providerOptions，不经这里）。
 * 端点 400 报思考参数相关错误时去掉补丁重放一次（防端点变更击穿聊天）。
 */
function wrapChatReasoningFetch(
  base: typeof fetch | undefined,
  providerId: string,
  baseUrl: string | undefined,
  modelId: string | undefined,
  levelRef: () => ReasoningLevel,
  mode: "chat" | "anthropic" | "responses" = "chat",
): typeof fetch {
  const inner = base ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  return async (input, init) => {
    if (!init?.body || typeof init.body !== "string") return inner(input, init);
    let patched: RequestInit;
    let didPatch = false;
    try {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      // 各协议分别下发，Responses 不复用 Chat Completions 的顶层 reasoning_effort。
      const patch =
        mode === "anthropic"
          ? anthropicThinkingBodyPatch(providerId, baseUrl, modelId ?? "", levelRef())
          : mode === "responses"
            ? responsesReasoningBodyPatch(providerId, baseUrl, modelId ?? "", levelRef())
            : chatReasoningBodyPatch(providerId, baseUrl, modelId, levelRef());
      if (patch) {
        patch(body);
        didPatch = true;
      }
      patched = { ...init, body: JSON.stringify(body) };
    } catch {
      return inner(input, init); // 非 JSON 请求体原样透传
    }
    const res = await inner(input, patched);
    if (didPatch && res.status === 400) {
      const text = await res
        .clone()
        .text()
        .catch(() => "");
      if (/thinking|reasoning|enable_thinking/i.test(text)) return inner(input, init);
    }
    return res;
  };
}

function normalizeMoonshotMessage(body: unknown): unknown {
  if (!body || typeof body !== "object" || (body as { type?: unknown }).type !== "message") return body;
  const message = body as { content?: unknown };
  if (!Array.isArray(message.content)) return body;
  let changed = false;
  const content = message.content.map((part) => {
    if (!part || typeof part !== "object") return part;
    const block = part as Record<string, unknown>;
    if (block.type !== "thinking" || typeof block.thinking !== "string" || block.signature !== undefined) return part;
    changed = true;
    return { ...block, signature: "" };
  });
  return changed ? { ...message, content } : body;
}

/** Moonshot 的 thinking 可省略 Anthropic SDK 必填的 signature；空串仅表示缺失，不伪造签名。 */
function wrapMoonshotMessagesFetch(base: typeof fetch, baseUrl?: string): typeof fetch {
  let official = false;
  try {
    official = new URL(baseUrl ?? "").hostname === "api.moonshot.cn";
  } catch {
    official = false;
  }
  return async (input, init) => {
    const response = await base(input, init);
    if (!official || !response.ok || !response.headers.get("content-type")?.includes("application/json"))
      return response;
    const text = await response.clone().text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return response;
    }
    const normalized = normalizeMoonshotMessage(body);
    if (normalized === body) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(JSON.stringify(normalized), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/**
 * 动态创建AI提供商实例
 */
export function createProviderInstance(config: ProviderConfig) {
  const { providerId, apiKey, baseUrl, disableThinking, modelId, reasoningLevelRef } = config;
  const protocol = resolveProviderProtocol({ providerId, baseUrl, modelId, apiStyle: config.apiStyle });
  const isAnthropicNative = protocol === "anthropic-messages";
  // 轻量任务与聊天分用相同的协议契约：Responses 不能复用 Chat 的 reasoning_effort。
  // 中继 Chat 先走原有端点分派，再按已核实的型号补丁兜底。
  const patch = disableThinking
    ? protocol === "openai-responses"
      ? responsesReasoningBodyPatch(providerId, baseUrl, modelId ?? "", "off")
      : isAnthropicNative
        ? anthropicThinkingBodyPatch(providerId, baseUrl, modelId ?? "", "off")
        : (thinkingOffPatch(providerId, baseUrl, modelId) ??
          chatReasoningBodyPatch(providerId, baseUrl, modelId, "off"))
    : null;
  // 两路 fetch 包装可叠加（实践中互斥：轻量任务走 disableThinking，聊天走 reasoningLevelRef）
  const wrapFetch = (base: typeof fetch): typeof fetch => {
    let f = base;
    if (patch) f = wrapThinkingOffFetch(f, patch);
    if (reasoningLevelRef)
      f = wrapChatReasoningFetch(
        f,
        providerId,
        baseUrl,
        modelId,
        reasoningLevelRef,
        protocol === "openai-responses" ? "responses" : isAnthropicNative ? "anthropic" : "chat",
      );
    return f;
  };
  // 统一走 Tauri 的 HTTP 客户端：原生 provider（尤其是官方 OpenAI/Anthropic/Gemini/Kimi）不返回
  // 浏览器 CORS 头，webview 里的 globalThis.fetch 会直接 "Failed to fetch"（2026-10-22 实网复现：
  // Kimi 158ms 失败）。chat/兼容通道本来就用 fetchTauri，这里把原生通道也补齐。
  const wrappedDefault = wrapFetch(config.fetch ?? fetchTauri);
  const responsesFetch =
    protocol === "openai-responses" ? wrapDoubaoResponsesFetch(wrappedDefault, baseUrl) : wrappedDefault;
  // 视觉能力门控：纯文本模型（vision-map=false）不挂图片桥，否则工具图会以 user 图片消息形式发送 → 400。
  // modelId 缺省（如未绑定模型时）按"未知默认放行"，与 vision-map 口径一致。
  const visionEligible = !modelId || modelSupportsVision(providerId, modelId);
  const bridge = (base: typeof fetch): typeof fetch => (visionEligible ? wrapOpenAICompatToolImagesFetch(base) : base);

  switch (providerId) {
    case "deepseek":
      // 2026-10-22 现代化：官方 DeepSeek 的 Anthropic 兼容端点（/anthropic）原生支持
      // image / tool_result 图片（官方兼容表 + 实网探针），优先走 Messages 原生协议，不再用图片桥。
      if (protocol === "anthropic-messages") {
        return createAnthropic({
          apiKey: apiKey || "",
          baseURL: resolveAnthropicCompatibleBaseUrl("deepseek", baseUrl),
          fetch: wrappedDefault,
        });
      }
      // 自定义 DeepSeek-compatible 代理：沿用 chat 通道（视觉型号再挂图片桥）
      // D3 修复：视觉型号走 openai-compatible 通道——@ai-sdk/deepseek 为纯文本官方适配器
      // （file part 被静默丢弃，模型只能看到文件名文本）；DeepSeek 视觉 API 本就是 OpenAI
      // 兼容格式（image_url），openai-compatible 适配器可正确转换。
      // 判定 = 命名启发式 ∪ vision-map 精确表（2026-09-10：deepseek-flash/V4.1 原生多模态但
      // 命名无 vision 字样，单靠 VISION_NAME_RE 会误路由到纯文本适配器、图片被静默丢弃；
      // 表内未知型号默认放行即走兼容通道，误路由无害：DeepSeek API 本就是 OpenAI 兼容格式）。
      if (modelId && (VISION_NAME_RE.test(modelId.toLowerCase()) || modelSupportsVision("deepseek", modelId))) {
        // OpenAI-compatible 聊天接口不支持工具结果里的图片：在 fetch 层把工具图片改挂到 user 消息
        const visionFetch = bridge(wrappedDefault);
        return createOpenAICompatible({
          name: "deepseek-vision",
          baseURL: baseUrl || "https://api.deepseek.com",
          apiKey: apiKey || "",
          fetch: visionFetch,
        });
      }
      return createDeepSeek({
        apiKey: apiKey || "",
        baseURL: baseUrl,
        fetch: wrappedDefault,
      });

    case "openrouter":
      return createOpenRouter({
        apiKey: apiKey || "",
        baseURL: baseUrl,
        fetch: wrappedDefault,
      });

    case "openai": {
      // 官方默认 Responses；若用户显式选 chat（或改成只支持 chat 的代理），
      // chat 通道挂图片桥，保证工具图片仍可用。
      const openaiChatFetch = protocol === "openai-chat" ? bridge(wrappedDefault) : wrappedDefault;
      return createOpenAI({
        apiKey: apiKey || "",
        baseURL: baseUrl,
        fetch: openaiChatFetch,
      });
    }

    case "anthropic":
      // 2026-10-22 修复历史遗留：Anthropic 没有 OpenAI chat-completions 端点，
      // 之前用 createOpenAICompatible 指向 api.anthropic.com/v1 是假适配。
      if (protocol === "anthropic-messages") {
        return createAnthropic({
          apiKey: apiKey || "",
          baseURL: resolveAnthropicCompatibleBaseUrl("anthropic", baseUrl),
          fetch: wrappedDefault,
        });
      }
      // 显式 chat 兼容（用户自建 Anthropic 兼容代理且只支持 chat 时）保留旧路径
      return createOpenAICompatible({
        apiKey: apiKey || "",
        baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.anthropic.com/v1",
        includeUsage: true,
        name: "OpenAI Compatible",
        fetch: bridge(wrappedDefault),
      });

    case "gemini":
    case "google": {
      // 预置端点允许切换协议（如 Gemini 的 OpenAI 兼容端点）；显式选非 gemini 协议时按对应通道走。
      if (protocol === "gemini") {
        return createGoogleGenerativeAI({
          apiKey: apiKey || "",
          ...(baseUrl ? { baseURL: normalizeGeminiBaseUrl(baseUrl) } : {}),
          fetch: wrappedDefault,
        });
      }
      if (protocol === "openai-responses") {
        return createOpenAI({
          apiKey: apiKey || "",
          baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.openai.com/v1",
          fetch: wrappedDefault,
        });
      }
      const geminiChatFetch = bridge(wrappedDefault);
      return createOpenAICompatible({
        apiKey: apiKey || "",
        baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.openai.com/v1",
        includeUsage: true,
        name: "OpenAI Compatible",
        fetch: geminiChatFetch,
      });
    }

    case "grok":
      // Grok 使用 OpenAI 兼容的 chat completions，不走 Responses
      return createOpenAI({
        apiKey: apiKey || "",
        baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.x.ai/v1",
        fetch: wrappedDefault,
      });

    default: {
      // 自定义 / 国内兼容端点：按协议能力选通道。
      if (protocol === "openai-responses") {
        return createOpenAI({
          apiKey: apiKey || "",
          baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.openai.com/v1",
          fetch: responsesFetch,
        });
      }
      if (protocol === "anthropic-messages") {
        const baseURL = resolveAnthropicCompatibleBaseUrl(providerId, baseUrl);
        return createAnthropic({
          apiKey: apiKey || "",
          baseURL,
          fetch: providerId === "kimi" ? wrapMoonshotMessagesFetch(wrappedDefault, baseURL) : wrappedDefault,
        });
      }
      if (protocol === "gemini") {
        return createGoogleGenerativeAI({
          apiKey: apiKey || "",
          baseURL: normalizeGeminiBaseUrl(baseUrl),
          fetch: wrappedDefault,
        });
      }
      // chat / openai-chat：OpenAI-compatible，按视觉能力挂图片桥（工具图片改挂 user 消息）。
      // openai-chat 也走兼容适配器而不是 createOpenAI().chat()，以保留图片桥与旧代理兼容性。
      const chatFetch = bridge(wrappedDefault);
      return createOpenAICompatible({
        apiKey: apiKey || "",
        baseURL: normalizeOpenAIBaseUrl(baseUrl) || "https://api.openai.com/v1",
        includeUsage: true,
        name: "OpenAI Compatible",
        fetch: chatFetch,
      });
    }
  }
}

/**
 * 根据提供商ID和模型ID创建模型实例
 */
export function createModelInstance(
  providerId: string,
  modelId: string,
  opts?: { disableThinking?: boolean; reasoningLevelRef?: () => ReasoningLevel },
): LanguageModel {
  // 从store获取提供商配置
  const { modelProviders } = useProviderStore.getState();
  const provider = modelProviders.find((p) => p.provider === providerId);

  if (!provider) {
    throw new Error(`Provider not found: ${providerId}`);
  }

  if (!provider.active) {
    throw new Error(`Provider is not active: ${providerId}`);
  }

  const model = provider.models.find((m) => m.id === modelId);
  if (!model || !model.active) {
    throw new Error(`Model not found or not active: ${modelId}`);
  }

  // 创建提供商实例
  const providerInstance = createProviderInstance({
    providerId,
    apiKey: effectiveModelKey(provider),
    baseUrl: provider.baseUrl,
    apiStyle: provider.apiStyle,
    disableThinking: opts?.disableThinking,
    modelId,
    reasoningLevelRef: opts?.reasoningLevelRef,
  });

  // 返回模型实例：按协议选择 Responses / chat / Messages 入口。
  // 必须把 apiStyle 一起传入——否则用户在设置里显式选的协议会在这一步被重新推断覆盖
  // （官方 OpenAI 选 openai-chat 永远失效、自定义代理选 openai-responses 会被当成 chat）。
  const protocol = resolveProviderProtocol({
    providerId,
    baseUrl: provider.baseUrl,
    modelId,
    apiStyle: provider.apiStyle,
  });
  const providerAny = providerInstance as unknown as {
    responses?: (id: string) => LanguageModel;
    chat?: (id: string) => LanguageModel;
  };
  if (protocol === "openai-responses" && typeof providerAny.responses === "function") {
    return providerAny.responses(modelId);
  }
  if (protocol === "openai-chat" && typeof providerAny.chat === "function") {
    return providerAny.chat(modelId);
  }
  // Gemini 原生协议：AI SDK 只在 modelId 不含 "/" 时自动补 models/ 前缀；
  // 网关的 google/xxx 模型需要 models/google/xxx 才能命中 /v1beta/models/... 路径。
  const effectiveModelId =
    protocol === "gemini" && modelId.includes("/") && !modelId.startsWith("models/") ? `models/${modelId}` : modelId;
  return providerInstance(effectiveModelId) as LanguageModel;
}

/**
 * 轻量任务（翻译/标题/标签等）的模型实例：对支持的端点注入"关闭思考"请求体参数。
 * 与 utilityTaskProviderOptions（AI SDK 原生支持的 provider）互补，二合一使用。
 */
export function createUtilityModelInstance(providerId: string, modelId: string) {
  return createModelInstance(providerId, modelId, { disableThinking: true });
}

/**
 * 获取用于轻量任务（生成对话标题、AI 标签、前情摘要压缩等）的辅助模型
 * 未配置辅助模型时回落到当前聊天选中模型
 * _task 为将来按任务类型分配模型预留，当前忽略
 */
export function getUtilityModel(_task?: string): SelectedModel | null {
  const { utilityModel, selectedModel } = useProviderStore.getState();
  return utilityModel ?? selectedModel;
}

/**
 * 轻量任务（翻译/标题/标签等辅助模型调用）的思考强度控制：混合推理模型在简单任务上
 * 先思考数十秒再输出，是辅助任务慢的主因。**表驱动（用户口径：能禁则禁，不能禁取最低档，
 * 表外默认不下发）**：effort 型取 offParam（模型地板档，如 gpt-5 的 minimal）或恒思考模型
 * 的 levels[0]；budget 型（gemini-2.5）发 thinkingBudget 0；switch/表外模型不发
 * （OpenAI 对不支持的模型会 400，OpenRouter 例外——自动忽略 reasoning，表外也安全下发）。
 * 自定义端点（DeepSeek/GLM/Qwen/Kimi/腾讯/MiMo）的请求体补丁走 thinkingOffPatch 同规则。
 */
export function withResponsesProviderOptions(
  providerId: string,
  options?: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> | undefined {
  const provider = useProviderStore.getState().modelProviders.find((item) => item.provider === providerId);
  if (
    !provider ||
    resolveProviderProtocol({
      providerId,
      baseUrl: provider.baseUrl,
      apiStyle: provider.apiStyle,
    }) !== "openai-responses"
  )
    return options;
  const responses = doubaoResponsesProviderOptions(provider.baseUrl);
  if (!responses) return options;
  return {
    ...options,
    ...responses,
    openai: { ...options?.openai, ...responses.openai },
  };
}

export function utilityTaskProviderOptions(
  providerId: string,
  modelId: string,
): Record<string, Record<string, any>> | undefined {
  const cap = lookupCap(modelId);
  const lowEffort = cap ? auxThinkingLevel(cap) : undefined;
  switch (providerId) {
    case "openai":
      return lowEffort ? { openai: { reasoningEffort: lowEffort } } : undefined;
    case "google":
    case "gemini": {
      if (!cap) return undefined;
      if (cap.transport === "budget") return { google: { thinkingConfig: { thinkingBudget: 0 } } };
      // gemini-3 系思考不可关（旧版发 budget:0 必 400）→ thinkingLevel 最低档
      return lowEffort ? { google: { thinkingConfig: { thinkingLevel: lowEffort } } } : undefined;
    }
    case "openrouter":
      // 表内 effort/switch 与聊天主路径共用关闭和档位映射；表外及 budget 保留原口径
      if (cap?.transport === "effort" || cap?.transport === "switch") {
        return chatReasoningProviderOptions("openrouter", modelId, lowEffort ?? "low");
      }
      // OpenRouter 对不支持推理的模型自动忽略 reasoning 参数，表外也安全下发
      return { openrouter: { reasoning: { effort: lowEffort ?? "low" } } };
    case "grok":
      return lowEffort ? { openai: { reasoningEffort: lowEffort } } : undefined;
    default:
      return withResponsesProviderOptions(providerId);
  }
}

/**
 * Hook: 获取可用的模型列表
 */
export function useAvailableModels() {
  const { modelProviders } = useProviderStore();

  return modelProviders
    .filter((provider) => provider.active)
    .flatMap((provider) =>
      provider.models
        .filter((model) => model.active)
        .map((model) => ({
          modelId: model.id,
          providerId: provider.provider,
          providerName: provider.name,
          modelName: model.name || model.id,
        })),
    );
}
