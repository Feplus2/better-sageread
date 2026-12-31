import MobileOptionPickerSheet, { MobileOptionPickerButton } from "@/components/mobile/mobile-option-picker-sheet";
import {
  MobileSettingsPage,
  SecretField,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "@/components/mobile/mobile-settings-primitives";
import { useSciverseStore } from "@/store/sciverse-store";
import { type SearchProvider, useWebSearchStore } from "@/store/web-search-store";
import { Globe, GraduationCap } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

const SEARCH_PROVIDERS: {
  id: SearchProvider;
  name: string;
  shortDesc: string;
  description: string;
  placeholder: string;
}[] = [
  {
    id: "bocha",
    name: "博查（推荐）",
    shortDesc: "中文效果好，有免费额度",
    description: "国内 AI 搜索事实标准，中文效果好且数据合规，有免费额度。",
    placeholder: "sk-...",
  },
  {
    id: "zhipu",
    name: "智谱",
    shortDesc: "支持多引擎，有免费额度",
    description: "智谱开放平台联网搜索，国内直连可靠，有免费额度。",
    placeholder: "输入智谱 API Key",
  },
  {
    id: "deepseek",
    name: "DeepSeek（官方搜索）",
    shortDesc: "与对话模型共用 API Key",
    description: "DeepSeek 官方自研搜索，中英文均衡；需填入 DeepSeek API Key。",
    placeholder: "输入 DeepSeek API Key",
  },
  {
    id: "tavily",
    name: "Tavily",
    shortDesc: "英文检索质量高 · 月 1000 次免费",
    description: "专为 AI Agent 设计的搜索 API，英文论文与资料检索质量高，每月免费 1000 次。",
    placeholder: "tvly-...",
  },
  {
    id: "serper",
    name: "Serper",
    shortDesc: "封装 Google 结果 · 免费 2500 次",
    description: "封装 Google 搜索结果，适合外文即时资料查证，免费 2500 次。",
    placeholder: "输入 Serper API Key",
  },
  {
    id: "yuanbao",
    name: "腾讯元宝搜索（WSA）",
    shortDesc: "全网 + 腾讯生态 · 按量计费",
    description: "腾讯云元宝搜索，覆盖互联网全网与公众号内容生态（需腾讯云开通服务）。",
    placeholder: "输入元宝搜索 API KEY（sk-...）",
  },
  {
    id: "searxng",
    name: "SearXNG（自托管）",
    shortDesc: "自建 Docker 元搜索 · 免 Key",
    description: "开源元搜索引擎，自行部署并开启 JSON 输出后即可免 Key 使用。",
    placeholder: "http://localhost:8080",
  },
];

export function MobileSearchSettings() {
  const navigate = useNavigate();
  const web = useWebSearchStore();
  const sciverse = useSciverseStore();
  const sciverseReady = sciverse.enabled && Boolean(sciverse.token);
  const builtinNames: Record<string, string> = {
    auto: "自动切换",
    bing: "必应",
    baidu: "百度",
    duckduckgo: "DuckDuckGo",
  };
  return (
    <MobileSettingsPage title="搜索与学术检索">
      <SettingsGroup label="科研搜索（学术证据检索）">
        <SettingsRow
          icon={<GraduationCap size={17} />}
          accentIcon={sciverseReady}
          title="Sciverse（科研证据引擎）"
          subtitle="学术论文、实验结果与文献级溯源证据"
          statusDot={sciverseReady ? "ok" : sciverse.token ? "warn" : "idle"}
          value={sciverseReady ? "已启用" : sciverse.token ? "已配置" : "未配置"}
          onClick={() => navigate("/settings/search/sciverse")}
        />
      </SettingsGroup>
      <SettingsGroup label="网络搜索服务" footer="配置多个服务时可直接在 AI 对话顶栏或底栏快速切换。">
        <SettingsRow
          icon={<Globe size={17} />}
          accentIcon={web.activeProvider === "builtin"}
          title="内置爬取引擎（必应 / 百度 / DuckDuckGo）"
          subtitle={`免配置随时可用，但易被反爬；当前：${builtinNames[web.engine] ?? web.engine}`}
          value="始终可用"
          valueColor="#10b981"
          onClick={() => navigate("/settings/search/builtin")}
        />
        {SEARCH_PROVIDERS.map((provider) => {
          const keyReady =
            provider.id === "searxng" ? Boolean(web.searxngUrl.trim()) : Boolean((web as any)[`${provider.id}Key`]);
          const enabled = web.enabledProviders.includes(provider.id);
          return (
            <SettingsRow
              key={provider.id}
              title={provider.name}
              subtitle={provider.shortDesc}
              statusDot={enabled && keyReady ? "ok" : keyReady ? "warn" : "idle"}
              value={enabled && keyReady ? "已启用" : keyReady ? "已配置" : "未配置"}
              onClick={() => navigate(`/settings/search/${provider.id}`)}
            />
          );
        })}
      </SettingsGroup>
    </MobileSettingsPage>
  );
}

export function MobileSearchDetail({ id }: { id: string }) {
  const web = useWebSearchStore();
  const sciverse = useSciverseStore();
  const [engineOpen, setEngineOpen] = useState(false);
  if (id === "builtin") {
    return (
      <MobileSettingsPage title="内置爬取引擎">
        <SettingsGroup label="搜索引擎偏好" footer="内置引擎无需 API Key；但在公共网络下可能触发验证码。">
          <MobileOptionPickerButton
            label={
              web.engine === "auto"
                ? "自动切换（推荐）"
                : web.engine === "bing"
                  ? "必应 Bing"
                  : web.engine === "baidu"
                    ? "百度"
                    : "DuckDuckGo"
            }
            onClick={() => setEngineOpen(true)}
          />
        </SettingsGroup>
        <SettingsGroup>
          <SettingsRow
            title="使用内置引擎"
            right={
              <SettingsSwitch
                checked={web.activeProvider === "builtin"}
                onChange={() => web.setActiveProvider("builtin")}
                label="使用内置引擎"
              />
            }
          />
        </SettingsGroup>
        <MobileOptionPickerSheet
          open={engineOpen}
          title="内置搜索引擎"
          value={web.engine}
          onChange={(engine) => {
            web.setEngine(engine);
            web.setActiveProvider("builtin");
          }}
          onClose={() => setEngineOpen(false)}
          options={[
            { value: "auto", label: "自动切换（推荐）" },
            { value: "bing", label: "必应 Bing" },
            { value: "baidu", label: "百度" },
            { value: "duckduckgo", label: "DuckDuckGo" },
          ]}
        />
      </MobileSettingsPage>
    );
  }
  if (id === "sciverse") {
    return (
      <MobileSettingsPage title="Sciverse（科研证据）">
        <SettingsGroup label="科研证据引擎" footer="Token 仅存本机安全存储；学术问题优先返回带出处的原文证据。">
          <SettingsRow
            title="启用科研检索"
            subtitle="学术问题优先检索文献与论文证据"
            right={
              <SettingsSwitch
                checked={sciverse.enabled}
                onChange={(checked) => {
                  if (checked && !sciverse.token) {
                    toast.info("请先保存 Sciverse Token");
                    return;
                  }
                  sciverse.setEnabled(checked);
                }}
                label="启用 Sciverse"
              />
            }
          />
        </SettingsGroup>
        <SettingsGroup label="凭据" padded>
          <SecretField
            category="sciverse"
            keyName="token"
            label="Sciverse Token（永不回显明文）"
            placeholder="sv-..."
            onChanged={(hasKey) => {
              if (!hasKey && sciverse.enabled) sciverse.setEnabled(false);
            }}
            onSavedValue={sciverse.setToken}
          />
        </SettingsGroup>
      </MobileSettingsPage>
    );
  }
  const provider = SEARCH_PROVIDERS.find((item) => item.id === id);
  if (!provider)
    return (
      <MobileSettingsPage title="搜索设置">
        <div className="m-empty-state">未知搜索提供商。</div>
      </MobileSettingsPage>
    );
  const enabled = web.enabledProviders.includes(provider.id);
  const keyReady =
    provider.id === "searxng" ? Boolean(web.searxngUrl.trim()) : Boolean((web as any)[`${provider.id}Key`]);
  const setKey = (value: string) => {
    const setter = (
      {
        bocha: web.setBochaKey,
        zhipu: web.setZhipuKey,
        deepseek: web.setDeepseekKey,
        tavily: web.setTavilyKey,
        serper: web.setSerperKey,
        yuanbao: web.setYuanbaoKey,
      } as const
    )[provider.id as "bocha"];
    if (setter) setter(value);
  };
  return (
    <MobileSettingsPage title={provider.name}>
      <SettingsGroup footer={provider.description}>
        <SettingsRow
          title={`启用 ${provider.name}`}
          subtitle="开启后即可在 AI 对话中切换使用"
          right={
            <SettingsSwitch
              checked={enabled}
              onChange={(checked) => {
                if (checked && !keyReady) {
                  toast.info(provider.id === "searxng" ? "请先填写 SearXNG 实例 URL" : "请先保存 API Key");
                  return;
                }
                web.toggleProvider(provider.id);
              }}
              label={`启用${provider.name}`}
            />
          }
        />
        {enabled ? (
          <SettingsRow
            title="设为当前网络搜索"
            onClick={() => web.setActiveProvider(provider.id)}
            value={web.activeProvider === provider.id ? "使用中" : "选用"}
          />
        ) : null}
      </SettingsGroup>
      <SettingsGroup label={provider.id === "searxng" ? "服务地址" : "凭据"} padded>
        {provider.id === "searxng" ? (
          <SettingsField
            label="SearXNG 实例 URL"
            value={web.searxngUrl}
            onChange={web.setSearxngUrl}
            inputMode="url"
            placeholder="http://localhost:8080"
            inlineAction={
              <button
                type="button"
                className="m-settings-inline-btn"
                onClick={() => {
                  web.setSearxngUrl(web.searxngUrl.trim());
                  toast.success("SearXNG 地址已保存");
                }}
              >
                保存
              </button>
            }
          />
        ) : (
          <SecretField
            category="web-search"
            keyName={provider.id}
            label="API Key（永不回显明文）"
            placeholder={provider.placeholder}
            onChanged={(hasKey) => {
              if (!hasKey && enabled) web.toggleProvider(provider.id);
            }}
            onSavedValue={setKey}
          />
        )}
      </SettingsGroup>
    </MobileSettingsPage>
  );
}
