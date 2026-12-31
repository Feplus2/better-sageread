import { MobileProviderIcon } from "@/components/mobile/mobile-chat-messages";
import MobileOptionPickerSheet, {
  MobileBottomSheet,
  MobileOptionPickerButton,
} from "@/components/mobile/mobile-option-picker-sheet";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import {
  MobileSettingsPage,
  SecretField,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "@/components/mobile/mobile-settings-primitives";
import { fetchModelCatalog } from "@/services/provider-service";
import { secretGetForRuntime, secretHas } from "@/services/secret-service";
import { useProviderStore } from "@/store/provider-store";
import { ChevronRight, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

const LOCAL_PROVIDER_IDS = new Set(["ollama", "lmstudio", "xinference"]);

export function MobileProviderList() {
  const navigate = useNavigate();
  const { modelProviders, utilityModel, setUtilityModel, addProvider } = useProviderStore();
  const [utilityOpen, setUtilityOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [keyMap, setKeyMap] = useState<Record<string, boolean>>({});
  const providers = useMemo(
    () => modelProviders.filter((provider) => !LOCAL_PROVIDER_IDS.has(provider.provider)),
    [modelProviders],
  );
  useEffect(() => {
    void Promise.all(
      providers.map(
        async (provider) =>
          [provider.provider, await secretHas("model-provider", provider.provider).catch(() => false)] as const,
      ),
    ).then((entries) => setKeyMap(Object.fromEntries(entries)));
  }, [providers]);

  const utilityOptions = modelProviders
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
  const configured = providers.filter((provider) => keyMap[provider.provider] || provider.models.length > 0);
  const common = providers.filter(
    (provider) =>
      ["openai", "anthropic", "deepseek", "gemini"].includes(provider.provider) && !configured.includes(provider),
  );
  const more = providers
    .filter((provider) => !configured.includes(provider) && !common.includes(provider))
    .filter(
      (provider) =>
        !query.trim() || `${provider.name} ${provider.provider}`.toLowerCase().includes(query.trim().toLowerCase()),
    );
  const openProvider = (providerId: string) => navigate(`/settings/providers/${providerId}`);
  const renderProvider = (provider: ModelProvider) => {
    const hasKey = Boolean(keyMap[provider.provider]);
    const activeCount = provider.models.filter((model) => model.active !== false).length;
    return (
      <SettingsRow
        key={provider.provider}
        accentIcon={provider.active}
        icon={<MobileProviderIcon provider={provider.provider} size={17} />}
        title={provider.name}
        subtitle={`${provider.models.length} 个模型（启用 ${activeCount}）`}
        statusDot={provider.active && hasKey ? "ok" : hasKey ? "warn" : "idle"}
        value={hasKey ? (provider.active ? "已启用" : "已保存") : "未配置"}
        onClick={() => openProvider(provider.provider)}
      />
    );
  };

  return (
    <MobileSettingsPage title="模型提供商">
      <SettingsGroup label="辅助模型" footer="用于标题生成、摘要与后台轻量任务；设为空时自动使用当前聊天模型。">
        <MobileOptionPickerButton
          label={utilityModel ? `${utilityModel.modelName} · ${utilityModel.providerName}` : "跟随当前聊天模型"}
          onClick={() => setUtilityOpen(true)}
        />
      </SettingsGroup>
      {configured.length ? <SettingsGroup label="已配置">{configured.map(renderProvider)}</SettingsGroup> : null}
      {common.length ? <SettingsGroup label="常用推荐">{common.map(renderProvider)}</SettingsGroup> : null}
      <SettingsGroup>
        <button type="button" className="m-settings-row" onClick={() => setMoreOpen(!moreOpen)}>
          <span className="m-settings-row-left">
            <span className="m-settings-icon">
              <Search size={17} />
            </span>
            <span className="m-settings-row-copy">
              <strong>更多提供商</strong>
              <span>共 {more.length} 家，点击展开并搜索</span>
            </span>
          </span>
          <span className={`m-collapse-chevron${moreOpen ? " is-open" : ""}`}>
            <ChevronRight size={17} />
          </span>
        </button>
        {moreOpen ? (
          <div className="m-provider-more">
            <label className="m-search-field">
              <Search size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索提供商名称"
              />
            </label>
            {more.map(renderProvider)}
            {!more.length ? <p className="m-muted-copy">没有匹配的提供商。</p> : null}
          </div>
        ) : null}
      </SettingsGroup>
      <button
        type="button"
        className="m-settings-action-btn"
        onClick={() => {
          const id = addProvider();
          openProvider(id);
        }}
      >
        + 添加自定义提供商
      </button>
      <MobileOptionPickerSheet
        open={utilityOpen}
        title="辅助模型"
        options={[
          { value: "__follow__", label: "跟随当前聊天模型", description: "使用当前对话模型处理轻量任务" },
          ...utilityOptions,
        ]}
        value={utilityModel ? `${utilityModel.providerId}::${utilityModel.modelId}` : "__follow__"}
        onClose={() => setUtilityOpen(false)}
        onChange={(value) => {
          if (value === "__follow__") {
            setUtilityModel(null);
            return;
          }
          const [providerId, modelId] = value.split("::");
          const provider = modelProviders.find((item) => item.provider === providerId);
          const model = provider?.models.find((item) => item.id === modelId);
          if (provider && model)
            setUtilityModel({ providerId, modelId, providerName: provider.name, modelName: model.name || model.id });
        }}
      />
    </MobileSettingsPage>
  );
}

export function MobileProviderDetail({ providerId }: { providerId: string }) {
  const navigate = useNavigate();
  const { modelProviders, updateProvider, removeProvider, selectedModel, setSelectedModel } = useProviderStore();
  const provider = modelProviders.find((item) => item.provider === providerId);
  const isCustom = providerId.startsWith("custom-");
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [endpointOpen, setEndpointOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newModel, setNewModel] = useState({ id: "", name: "" });
  const [query, setQuery] = useState("");
  const [fetching, setFetching] = useState(false);
  const [hasSavedKey, setHasSavedKey] = useState(false);
  useEffect(() => setName(provider?.name ?? ""), [provider?.name]);
  useEffect(() => setBaseUrl(provider?.baseUrl ?? ""), [provider?.baseUrl]);
  useEffect(() => {
    void secretHas("model-provider", providerId)
      .then(setHasSavedKey)
      .catch(() => setHasSavedKey(false));
  }, [providerId]);

  const protocolLabelMap: Record<string, string> = {
    auto: "自动选择",
    "anthropic-messages": "Anthropic Messages（含兼容端点）",
    "openai-responses": "OpenAI Responses API",
    "openai-chat": "OpenAI Chat Completions",
    gemini: "Gemini 原生（v1beta）",
    custom: "自定义 Base URL",
  };
  const protocolKeys = Object.keys(provider?.endpoints ?? {});
  const protocolOptions = (protocolKeys.length ? protocolKeys : ["openai-chat"]).map((value) => ({
    value,
    label: protocolLabelMap[value] ?? value,
  }));
  const endpoints = [
    ...new Set([provider?.baseUrl ?? "", ...Object.values(provider?.endpoints ?? {})].filter(Boolean)),
  ].map((value) => ({ value, label: value }));
  const filteredModels =
    provider?.models.filter(
      (model) => !query.trim() || `${model.name ?? ""} ${model.id}`.toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  if (!provider)
    return (
      <MobileSettingsPage title="模型提供商">
        <div className="m-empty-state">未找到该提供商。</div>
      </MobileSettingsPage>
    );

  const saveEndpoint = () => {
    if (!baseUrl.trim()) return;
    updateProvider(providerId, { baseUrl: baseUrl.trim(), active: true });
    toast.success("接口端点已保存");
  };
  const fetchModels = async () => {
    setFetching(true);
    try {
      const apiKey = await secretGetForRuntime("model-provider", providerId).catch(() => "");
      const catalog = await fetchModelCatalog({ ...provider, baseUrl: baseUrl.trim(), apiKey });
      const manual = provider.models.filter((model) => model.manual);
      const fetched = catalog.map((entry) => ({
        id: entry.id,
        name: entry.id,
        active: true,
        contextWindow: entry.contextWindow,
        maxOutputTokens: entry.maxOutputTokens,
      }));
      const merged = [...fetched.filter((remote) => !manual.some((model) => model.id === remote.id)), ...manual];
      updateProvider(providerId, { models: merged, active: true, baseUrl: baseUrl.trim() });
      toast.success(`已拉取 ${catalog.length} 个模型`);
    } catch (error) {
      toast.error("拉取模型失败", { description: String(error) });
    } finally {
      setFetching(false);
    }
  };
  const setDefault = (model: Model) => {
    setSelectedModel({ providerId, modelId: model.id, providerName: provider.name, modelName: model.name || model.id });
    toast.success(`已将「${model.name || model.id}」设为当前默认模型`);
  };

  return (
    <MobileSettingsPage title={provider.name}>
      <SettingsGroup>
        <SettingsRow
          accentIcon={provider.active}
          icon={<MobileProviderIcon provider={provider.provider} size={17} />}
          title="启用此提供商"
          subtitle={hasSavedKey ? "此设备已保存安全密钥" : "保存 API Key 后方可启用"}
          right={
            <SettingsSwitch
              checked={provider.active}
              onChange={(checked) => updateProvider(providerId, { active: checked })}
              label={`启用${provider.name}`}
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup label="凭据与接口端点" padded>
        {isCustom ? (
          <SettingsField
            label="提供商名称"
            value={name}
            onChange={setName}
            placeholder="例如：我的中转 API"
            inlineAction={
              <button
                type="button"
                className="m-settings-inline-btn"
                onClick={() => {
                  updateProvider(providerId, { name: name.trim() || "自定义提供商" });
                  toast.success("提供商名称已保存");
                }}
              >
                保存
              </button>
            }
          />
        ) : null}
        <SecretField
          category="model-provider"
          keyName={providerId}
          label="API Key（永不回显明文）"
          placeholder="输入 API Key 并点保存"
          onChanged={(hasKey) => {
            setHasSavedKey(hasKey);
            updateProvider(providerId, { active: hasKey });
          }}
          onSavedValue={(apiKey) => updateProvider(providerId, { apiKey })}
        />
        <div className="m-settings-field">
          <span className="m-settings-field-label">接口协议</span>
          <MobileOptionPickerButton
            label={protocolLabelMap[provider.apiStyle ?? "auto"] ?? provider.apiStyle ?? "自动选择"}
            onClick={() => setProtocolOpen(true)}
          />
        </div>
        {endpoints.length > 1 ? (
          <div className="m-settings-field">
            <span className="m-settings-field-label">接口端点</span>
            <MobileOptionPickerButton label={baseUrl || "选择预置端点"} onClick={() => setEndpointOpen(true)} />
          </div>
        ) : null}
        <SettingsField
          label="Base URL"
          value={baseUrl}
          onChange={setBaseUrl}
          inputMode="url"
          inlineAction={
            <button type="button" className="m-settings-inline-btn" onClick={saveEndpoint} disabled={!baseUrl.trim()}>
              保存
            </button>
          }
        />
      </SettingsGroup>
      <SettingsGroup
        label={`可用模型列表 (${provider.models.length})`}
        headerRight={
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              className="m-settings-inline-btn"
              onClick={() => void fetchModels()}
              disabled={fetching || !baseUrl.trim()}
            >
              {fetching ? <MobileSageLoader compact label="拉取中" /> : "拉取模型"}
            </button>
            <button type="button" className="m-settings-inline-btn" onClick={() => setModelOpen(true)}>
              + 添加
            </button>
          </div>
        }
        footer="轻点模型名可设为当前默认对话模型；右侧开关控制是否出现在对话下拉列表。"
      >
        {provider.models.length > 5 ? (
          <div style={{ padding: "10px 14px 4px" }}>
            <label className="m-search-field">
              <Search size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="筛选模型 ID 或名称…"
              />
            </label>
          </div>
        ) : null}
        {filteredModels.map((model) => {
          const isDefault = selectedModel?.providerId === providerId && selectedModel.modelId === model.id;
          return (
            <div className="m-model-setting-row" key={model.id}>
              <button type="button" className="m-model-setting-copy" onClick={() => setDefault(model)}>
                <strong>{model.name || model.id}</strong>
                <span className={isDefault ? "is-default" : undefined}>{isDefault ? "当前默认" : model.id}</span>
              </button>
              {model.manual ? (
                <button
                  type="button"
                  className="is-danger m-icon-btn"
                  onClick={() =>
                    updateProvider(providerId, { models: provider.models.filter((item) => item.id !== model.id) })
                  }
                  aria-label={`删除${model.name || model.id}`}
                >
                  <Trash2 size={16} />
                </button>
              ) : null}
              <SettingsSwitch
                checked={model.active !== false}
                onChange={(checked) =>
                  updateProvider(providerId, {
                    models: provider.models.map((item) => (item.id === model.id ? { ...item, active: checked } : item)),
                  })
                }
                label={`启用${model.name || model.id}`}
              />
            </div>
          );
        })}
        {!filteredModels.length ? (
          <div style={{ padding: "14px" }}>
            <p className="m-muted-copy">没有匹配的模型。</p>
          </div>
        ) : null}
      </SettingsGroup>
      <MobileOptionPickerSheet
        open={protocolOpen}
        title="接口协议"
        options={protocolOptions}
        value={provider.apiStyle ?? null}
        onClose={() => setProtocolOpen(false)}
        onChange={(value) => {
          updateProvider(providerId, {
            apiStyle: value as ChatProtocol,
            baseUrl: provider.endpoints?.[value as ChatProtocol] ?? baseUrl,
          });
          setBaseUrl(provider.endpoints?.[value as ChatProtocol] ?? baseUrl);
        }}
      />
      <MobileOptionPickerSheet
        open={endpointOpen}
        title="预置接口端点"
        options={endpoints}
        value={baseUrl}
        onClose={() => setEndpointOpen(false)}
        onChange={(value) => {
          setBaseUrl(value);
          updateProvider(providerId, { baseUrl: value });
        }}
      />
      <MobileBottomSheet open={modelOpen} title="手动添加模型" onClose={() => setModelOpen(false)}>
        <div className="m-settings-form">
          <SettingsField
            label="模型 ID"
            value={newModel.id}
            onChange={(id) => setNewModel({ ...newModel, id })}
            placeholder="例如 deepseek-chat"
          />
          <SettingsField
            label="显示名称（选填）"
            value={newModel.name}
            onChange={(name) => setNewModel({ ...newModel, name })}
          />
          <button
            type="button"
            className="is-primary m-settings-action-btn"
            disabled={!newModel.id.trim()}
            onClick={() => {
              if (provider.models.some((model) => model.id === newModel.id.trim())) {
                toast.error("模型 ID 已存在");
                return;
              }
              updateProvider(providerId, {
                models: [
                  ...provider.models,
                  {
                    id: newModel.id.trim(),
                    name: newModel.name.trim() || newModel.id.trim(),
                    active: true,
                    manual: true,
                  },
                ],
              });
              setNewModel({ id: "", name: "" });
              setModelOpen(false);
            }}
          >
            添加模型
          </button>
        </div>
      </MobileBottomSheet>
      {isCustom ? (
        <>
          <button type="button" className="is-danger m-settings-action-btn" onClick={() => setDeleteOpen(true)}>
            删除提供商
          </button>
          <MobileBottomSheet open={deleteOpen} title={`删除「${provider.name}」`} onClose={() => setDeleteOpen(false)}>
            <p className="m-muted-copy">删除后将同时移除本地保存的 API Key 与模型列表，此操作不可撤销。</p>
            <div className="m-settings-btn-row">
              <button type="button" className="m-secondary-action" onClick={() => setDeleteOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="is-danger m-settings-action-btn"
                onClick={() => {
                  removeProvider(providerId);
                  setDeleteOpen(false);
                  toast.success("已删除自定义提供商");
                  navigate("/settings/providers", { replace: true });
                }}
              >
                确认删除
              </button>
            </div>
          </MobileBottomSheet>
        </>
      ) : null}
    </MobileSettingsPage>
  );
}
