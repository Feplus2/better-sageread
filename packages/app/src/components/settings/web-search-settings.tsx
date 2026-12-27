import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWebAccess } from "@/services/deepseek-access";
import { type SearchProvider, useWebSearchStore } from "@/store/web-search-store";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import SecretInput from "./secret-input";

interface ProviderMeta {
  id: SearchProvider;
  label: string;
  desc: string;
  link?: string;
  linkLabel?: string;
  keyField?: "bochaKey" | "zhipuKey" | "tavilyKey" | "serperKey" | "yuanbaoKey";
  placeholder?: string;
}

const PROVIDERS: ProviderMeta[] = [
  {
    id: "bocha",
    label: "博查（推荐）",
    desc: "国内 AI 搜索事实标准，DeepSeek 等 60%+ 应用采用。中文效果好，数据合规。有免费额度。",
    link: "https://open.bochaai.com",
    linkLabel: "注册获取 API Key",
    keyField: "bochaKey",
    placeholder: "sk-...",
  },
  {
    id: "zhipu",
    label: "智谱",
    desc: "智谱开放平台联网搜索，支持多引擎（基础/高阶/搜狗/夸克）。国内可靠，有免费额度。",
    link: "https://open.bigmodel.cn/apikeys",
    linkLabel: "注册获取 API Key",
    keyField: "zhipuKey",
    placeholder: "输入智谱 API Key",
  },
  {
    id: "tavily",
    label: "Tavily",
    desc: "专为 AI Agent 设计的搜索 API，英文搜索质量高。免费 1000 次/月。国外服务，多数地区可直连。",
    link: "https://app.tavily.com/sign-in",
    linkLabel: "注册获取 API Key",
    keyField: "tavilyKey",
    placeholder: "tvly-...",
  },
  {
    id: "serper",
    label: "Serper",
    desc: "封装 Google 搜索结果，免费 2500 次。国外服务，多数地区可直连。",
    link: "https://serper.dev",
    linkLabel: "注册获取 API Key",
    keyField: "serperKey",
    placeholder: "输入 Serper API Key",
  },
  {
    id: "yuanbao",
    label: "腾讯元宝搜索（WSA）",
    desc: "腾讯云元宝搜索：互联网全网 + 腾讯内容生态，AI 友好结果（标题/摘要/链接）。需腾讯云实名账号开通服务并购买资源包或按量计费（极速版 14 元/千次起，标准版 20 元/千次；无免费额度）。",
    link: "https://cloud.tencent.com/product/wsa",
    linkLabel: "开通元宝搜索服务",
    keyField: "yuanbaoKey",
    placeholder: "输入元宝搜索服务 API KEY（sk-...）",
  },
  {
    id: "searxng",
    label: "SearXNG（自托管）",
    desc: "开源元搜索引擎，需 Docker 自行部署。完全免费、无限制、隐私安全。",
    link: "https://docs.searxng.org/admin/installation-docker.html",
    linkLabel: "部署教程",
  },
];

function DeepseekWebSettings() {
  const access = useWebAccess();
  const { setDeepseekKey, setDeepseekEnabled, setActiveProvider, deepseekEnabled } = useWebSearchStore();
  const active = access.active === "deepseek";
  const status = access.useModelKey
    ? "正在复用模型提供商中的 DeepSeek Key"
    : access.hasSearchKey
      ? access.hasModelKey
        ? "联网使用此处单独保存的 Key"
        : access.official
          ? "官方对话模型也可复用此 Key"
          : "仅用于 DeepSeek 官方联网服务"
      : "在此处或 DeepSeek 官方模型设置中填写一次即可";
  return (
    <section className="space-y-3 rounded-lg bg-muted/80 p-4">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-sm" htmlFor="deepseek-web">
          DeepSeek 联网服务
        </Label>
        <Switch
          id="deepseek-web"
          checked={access.enabled}
          disabled={!access.configured}
          onCheckedChange={setDeepseekEnabled}
        />
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed">
        支持网页搜索、以文搜图、以图搜图和读取网页正文。开启后，助手可按需搜图和读取链接，网页搜索仍使用聊天框里选定的引擎。
        调用按 DeepSeek 官方标准计费，上传本地图片搜图前会单独确认。
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className={access.configured ? "text-foreground" : "text-muted-foreground"}>{status}</span>
        {access.enabled &&
          (active ? (
            <span className="text-primary">当前网页搜索引擎</span>
          ) : (
            <button
              type="button"
              className="cursor-pointer text-primary hover:underline"
              onClick={() => setActiveProvider("deepseek")}
            >
              设为网页搜索引擎
            </button>
          ))}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="deepseek-web-key" className="text-xs">
          {access.hasModelKey ? "单独指定联网 Key（可选）" : "DeepSeek API Key"}
        </Label>
        <SecretInput
          id="deepseek-web-key"
          category="web-search"
          secretKey="deepseek"
          className="h-8"
          placeholder={access.useModelKey ? "已复用官方模型 Key，无需重复填写" : "输入 DeepSeek 官方 API Key"}
          onSaved={(key) => {
            setDeepseekKey(key);
            if (deepseekEnabled === undefined) setDeepseekEnabled(true);
          }}
          onCleared={() => {
            setDeepseekKey("");
            if (!access.hasModelKey && active) setActiveProvider("builtin");
          }}
        />
        {access.hasModelKey && access.hasSearchKey && (
          <p className="text-muted-foreground text-xs">清除此处的 Key 后，联网服务将改用模型提供商中的 Key。</p>
        )}
        {!access.official && (
          <p className="text-muted-foreground text-xs">自定义模型地址不共享密钥，请在此处单独配置官方 Key。</p>
        )}
      </div>
      <button
        type="button"
        onClick={() => openUrl("https://platform.deepseek.com/api_keys")}
        className="inline-flex cursor-pointer items-center gap-1 text-primary text-xs hover:underline"
      >
        <ExternalLink className="size-3" />
        管理 DeepSeek API Key
      </button>
    </section>
  );
}

export default function WebSearchSettings() {
  const {
    bochaKey,
    zhipuKey,
    tavilyKey,
    serperKey,
    yuanbaoKey,
    searxngUrl,
    enabledProviders,
    setBochaKey,
    setZhipuKey,
    setTavilyKey,
    setSerperKey,
    setYuanbaoKey,
    setSearxngUrl,
    toggleProvider,
  } = useWebSearchStore();

  const keyValues: Record<string, string> = { bochaKey, zhipuKey, tavilyKey, serperKey, yuanbaoKey };
  const keySetters: Record<string, (v: string) => void> = {
    bochaKey: setBochaKey,
    zhipuKey: setZhipuKey,
    tavilyKey: setTavilyKey,
    serperKey: setSerperKey,
    yuanbaoKey: setYuanbaoKey,
  };

  return (
    <div className="space-y-6 p-4">
      <div>
        <h2 className="font-semibold text-lg dark:text-neutral-100">网络搜索与网页读取</h2>
        <p className="mt-1 text-neutral-500 text-sm dark:text-neutral-400">
          配置 AI 对话的联网搜索能力。填写 API Key 并启用后，即可在聊天输入框旁的搜索选择器中使用。
        </p>
      </div>

      {/* 内置引擎说明 */}
      <section className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-700">
        <p className="text-neutral-500 text-xs dark:text-neutral-400">
          内置引擎（必应/百度/DuckDuckGo 爬取）始终可用，无需配置。但不稳定，可能被反爬拦截。配置以下任一 API
          服务可获得更好体验。
        </p>
      </section>

      {/* Provider 列表 */}
      <div className="space-y-3">
        <DeepseekWebSettings />
        {PROVIDERS.map((meta) => {
          const isEnabled = enabledProviders.includes(meta.id);
          const isSearxng = meta.id === "searxng";
          const keyValue = meta.keyField ? (keyValues[meta.keyField] ?? "") : "";
          const hasConfig = isSearxng ? searxngUrl.trim().length > 0 : keyValue.trim().length > 0;

          return (
            <section key={meta.id} className="rounded-lg bg-muted/80 p-4">
              {/* 标题行：名称 + 启用开关 */}
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm dark:text-neutral-200">{meta.label}</span>
                {!hasConfig ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Switch
                          checked={isEnabled}
                          onCheckedChange={() => toggleProvider(meta.id)}
                          disabled={!hasConfig}
                        />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">请先填写配置</TooltipContent>
                  </Tooltip>
                ) : (
                  <Switch checked={isEnabled} onCheckedChange={() => toggleProvider(meta.id)} disabled={!hasConfig} />
                )}
              </div>
              <p className="mt-1.5 text-neutral-500 text-xs dark:text-neutral-400">{meta.desc}</p>

              {/* 配置输入 */}
              <div className="mt-3 space-y-2">
                {isSearxng ? (
                  <div className="space-y-1.5">
                    <Label className="text-xs">服务地址</Label>
                    <Input
                      type="text"
                      value={searxngUrl}
                      onChange={(e) => setSearxngUrl(e.target.value)}
                      placeholder="http://localhost:8080"
                      className="h-8"
                    />
                    <p className="text-neutral-500 text-xs dark:text-neutral-400">
                      需开启 JSON 输出（settings.yml 中
                      <code className="mx-1 rounded bg-background px-1 dark:bg-neutral-700">formats: [html, json]</code>
                      ）
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label className="text-xs">API Key</Label>
                    {/* 批次 A：key 由 keyring 保管，不回显真值 */}
                    <SecretInput
                      category="web-search"
                      secretKey={meta.id}
                      placeholder={meta.placeholder}
                      className="h-8"
                      onSaved={(value) => keySetters[meta.keyField!]?.(value)}
                      onCleared={() => keySetters[meta.keyField!]?.("")}
                    />
                  </div>
                )}

                {/* 注册链接 */}
                {meta.link && (
                  <button
                    type="button"
                    onClick={() => openUrl(meta.link!)}
                    className="inline-flex cursor-pointer items-center gap-1 text-primary text-xs hover:underline"
                  >
                    <ExternalLink className="size-3" />
                    {meta.linkLabel}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
