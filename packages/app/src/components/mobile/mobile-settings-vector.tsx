import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import {
  MobileSettingsPage,
  SecretField,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "@/components/mobile/mobile-settings-primitives";
import { getBooksWithStatus } from "@/services/book-service";
import { secretGetForRuntime } from "@/services/secret-service";
import { type VectorModelConfig, useLlamaStore } from "@/store/llama-store";
import { normalizeEmbeddingsUrl } from "@/utils/model";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { Cloud } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

const PRESETS = [
  {
    id: "siliconflow",
    name: "硅基流动（SiliconFlow）",
    url: "https://api.siliconflow.cn/v1/embeddings",
    modelId: "BAAI/bge-m3",
    dimension: 1024,
    description: "国内直连、速度较快，有免费额度，适合先试用语义检索。",
    models: ["BAAI/bge-m3", "Qwen/Qwen3-Embedding-0.6B"],
  },
  {
    id: "openai",
    name: "OpenAI Embeddings",
    url: "https://api.openai.com/v1/embeddings",
    modelId: "text-embedding-3-large",
    dimension: 3072,
    description: "text-embedding 系列，英文与多语检索稳定，按量计费。",
    models: ["text-embedding-3-large", "text-embedding-3-small"],
  },
  {
    id: "bailian",
    name: "阿里云百炼",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings",
    modelId: "text-embedding-v4",
    dimension: 1024,
    description: "text-embedding / qwen3-embedding 系列，中文检索表现好。",
    models: ["text-embedding-v4", "text-embedding-v3", "qwen3-embedding-0.6b"],
  },
  {
    id: "zhipu",
    name: "智谱 AI",
    url: "https://open.bigmodel.cn/api/paas/v4/embeddings",
    modelId: "embedding-3",
    dimension: 2048,
    description: "embedding-3（2048 维），国内直连，按量计费。",
    models: ["embedding-3"],
  },
];

export default function MobileVectorSettings() {
  const store = useLlamaStore();
  const [formTarget, setFormTarget] = useState<{ id: string | null; preset?: string } | null>(null);
  const [draft, setDraft] = useState({ name: "", url: "", modelId: "", dimension: 0 });
  const [draftId, setDraftId] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [testing, setTesting] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<VectorModelConfig | null>(null);
  const [vectorizedCount, setVectorizedCount] = useState(0);
  const [totalIndexableCount, setTotalIndexableCount] = useState(0);
  const selected = store.vectorModels.find((model) => model.id === store.selectedVectorModelId) ?? null;
  useEffect(() => {
    void getBooksWithStatus().then((books) => {
      const indexable = books.filter((item) => item.format === "EPUB" || item.format === "MARKDOWN");
      setTotalIndexableCount(indexable.length);
      setVectorizedCount(books.filter((book) => book.status?.metadata?.vectorization?.status === "success").length);
    });
  }, []);

  const openForm = (presetId?: string, model?: VectorModelConfig) => {
    const preset = PRESETS.find((item) => item.id === (presetId ?? formTarget?.preset));
    setDraft(
      model
        ? { name: model.name, url: model.url, modelId: model.modelId, dimension: model.dimension ?? 0 }
        : preset
          ? { name: preset.name, url: preset.url, modelId: preset.modelId, dimension: preset.dimension }
          : { name: "自定义向量端点", url: "", modelId: "", dimension: 0 },
    );
    setDraftId(model?.id ?? `model-${Date.now()}`);
    setKeyDraft(model?.apiKey ?? "");
    setFormTarget({ id: model?.id ?? null, preset: presetId });
  };
  const save = async () => {
    if (!draft.name.trim() || !draft.url.trim() || !draft.modelId.trim()) {
      toast.error("请填写名称、端点 URL 和模型 ID");
      return;
    }
    const config: VectorModelConfig = {
      id: formTarget?.id ?? draftId,
      name: draft.name.trim(),
      url: normalizeEmbeddingsUrl(draft.url),
      modelId: draft.modelId.trim(),
      dimension: draft.dimension || undefined,
      apiKey: keyDraft,
    };
    if (formTarget?.id) store.updateVectorModel(config.id, config);
    else store.addVectorModel(config);
    setFormTarget(null);
    toast.success("向量模型配置已保存");
  };
  const test = async (model: VectorModelConfig) => {
    setTesting(true);
    try {
      const apiKey = model.apiKey || (await secretGetForRuntime("vector-model", model.id).catch(() => ""));
      const response = await tauriFetch(normalizeEmbeddingsUrl(model.url), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ input: [store.testText || "测试文本"], model: model.modelId, encoding_format: "float" }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const dimension = payload?.data?.[0]?.embedding?.length ?? 0;
      if (!dimension) throw new Error("响应没有有效向量");
      store.updateVectorModel(model.id, { dimension });
      toast.success(`连接成功 · 维度 ${dimension}`);
      return dimension;
    } catch (error) {
      toast.error("向量连通性测试失败", { description: String(error) });
      return 0;
    } finally {
      setTesting(false);
    }
  };
  const testAndSave = async () => {
    if (!draft.name.trim() || !draft.url.trim() || !draft.modelId.trim()) {
      toast.error("请填写名称、端点 URL 和模型 ID");
      return;
    }
    const targetId = formTarget?.id ?? draftId;
    const candidate: VectorModelConfig = {
      id: targetId,
      name: draft.name.trim(),
      url: normalizeEmbeddingsUrl(draft.url),
      modelId: draft.modelId.trim(),
      dimension: draft.dimension || undefined,
      apiKey: keyDraft,
    };
    const dimension = await test(candidate);
    if (!dimension) return;
    const finalConfig: VectorModelConfig = { ...candidate, dimension };
    if (formTarget?.id) store.updateVectorModel(targetId, finalConfig);
    else store.addVectorModel(finalConfig);
    setFormTarget(null);
    toast.success("已测试并保存向量配置");
  };
  const indexPending = async () => {
    const books = await getBooksWithStatus();
    const pending = books.filter(
      (item) =>
        (item.format === "EPUB" || item.format === "MARKDOWN") &&
        item.status?.metadata?.vectorization?.status !== "success",
    );
    if (!pending.length) {
      toast.info("全部可索引内容已完成向量化");
      return;
    }
    const { enqueueBookVectorize } = await import("@/services/task-executors/book-vectorize");
    const { enqueuePaperVectorize } = await import("@/services/task-executors/paper-vectorize");
    let queued = 0;
    for (const book of pending) {
      const result =
        book.format === "MARKDOWN"
          ? enqueuePaperVectorize({ id: book.id, title: book.title, author: book.author })
          : enqueueBookVectorize({ id: book.id, title: book.title });
      if (result.ok) queued += 1;
    }
    toast.success(`已将 ${queued} 项未向量化内容加入队列`);
  };
  const switchModel = async () => {
    if (!switchTarget) return;
    store.setSelectedVectorModelId(switchTarget.id);
    store.setVectorModelEnabled(true);
    const targetId = switchTarget.id;
    setSwitchTarget(null);
    const books = await getBooksWithStatus();
    const { enqueueBookVectorize } = await import("@/services/task-executors/book-vectorize");
    const { enqueuePaperVectorize } = await import("@/services/task-executors/paper-vectorize");
    let queued = 0;
    for (const book of books.filter((item) => item.format === "EPUB" || item.format === "MARKDOWN")) {
      const result =
        book.format === "MARKDOWN"
          ? enqueuePaperVectorize({ id: book.id, title: book.title, author: book.author })
          : enqueueBookVectorize({ id: book.id, title: book.title });
      if (result.ok) queued += 1;
    }
    toast.success(`已切换模型，${queued} 个作品已进入重索引队列`, { description: `目标配置：${targetId}` });
  };

  const coveragePct = totalIndexableCount
    ? Math.min(100, Math.round((vectorizedCount / totalIndexableCount) * 100))
    : 0;
  const customModels = store.vectorModels.filter(
    (model) => !PRESETS.some((preset) => model.url.startsWith(preset.url.replace("/embeddings", ""))),
  );

  return (
    <MobileSettingsPage title="向量索引">
      <div className="m-embed-sync-banner">
        <strong>云端向量索引</strong>
        <span>
          移动端使用云端 Embedding 接口；与电脑同步后将复用同一向量配置，仅需在本机补全 API
          Key，切勿随意更换模型以免触发清零重索引。
        </span>
      </div>
      <SettingsGroup
        label="当前使用的向量模型"
        padded
        footer="移动端仅走云端 Embedding API；复用电脑端同步向量库时自动校验模型与维度一致，不兼容绝不混用。"
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 650 }}>
              {selected ? `${selected.name} · ${selected.modelId}` : "尚未配置云端向量模型"}
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2 }}>
              {selected
                ? `${selected.dimension ? `${selected.dimension} 维` : "未检测维度"} · ${
                    store.vectorModelEnabled ? "已启用" : "已停用"
                  }`
                : "从下方选择一个云端预设或添加自定义端点"}
            </div>
          </div>
          {selected ? (
            <div style={{ display: "inline-flex", gap: 4 }}>
              <button type="button" className="m-settings-inline-btn" onClick={() => openForm(undefined, selected)}>
                编辑
              </button>
              <button
                type="button"
                className="m-settings-inline-btn"
                disabled={testing}
                onClick={() => void test(selected)}
              >
                {testing ? "测试中" : "测试"}
              </button>
            </div>
          ) : null}
        </div>
        <div className="progress-meta" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
          <span>已向量化 {vectorizedCount} 项</span>
          <span>
            共 {totalIndexableCount} 项 · {coveragePct}%
          </span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${coveragePct}%` }} />
        </div>
        <button
          type="button"
          className="m-settings-action-btn"
          disabled={!selected || !store.vectorModelEnabled}
          onClick={() => void indexPending()}
        >
          为未索引内容建立向量索引
        </button>
      </SettingsGroup>
      <SettingsGroup>
        <SettingsRow
          title="启用向量索引"
          subtitle="为 AI 提问提供书库与论文库语义检索"
          right={
            <SettingsSwitch
              checked={store.vectorModelEnabled}
              onChange={store.setVectorModelEnabled}
              label="启用向量索引"
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup label="云端 Embedding 服务预设">
        {PRESETS.map((preset) => {
          const matched = store.vectorModels.find((item) => item.url === preset.url);
          const isCurrent = Boolean(matched && matched.id === store.selectedVectorModelId);
          return (
            <SettingsRow
              key={preset.id}
              icon={<Cloud size={17} />}
              accentIcon={isCurrent}
              title={preset.name}
              subtitle={preset.description}
              statusDot={isCurrent ? "ok" : matched ? "warn" : "idle"}
              value={isCurrent ? "当前使用" : matched ? "已配置" : "点击配置"}
              onClick={() => (matched ? openForm(preset.id, matched) : openForm(preset.id))}
            />
          );
        })}
        {customModels.map((model) => {
          const isCurrent = model.id === store.selectedVectorModelId;
          return (
            <SettingsRow
              key={model.id}
              icon={<Cloud size={17} />}
              accentIcon={isCurrent}
              title={model.name}
              subtitle={`${model.modelId} · ${model.dimension ? `${model.dimension} 维` : "自定义端点"}`}
              statusDot={isCurrent ? "ok" : "warn"}
              value={isCurrent ? "当前使用" : "已配置"}
              onClick={() => openForm(undefined, model)}
            />
          );
        })}
      </SettingsGroup>
      <button type="button" className="m-settings-action-btn" onClick={() => openForm()}>
        + 添加自定义 Embedding 端点
      </button>

      <MobileBottomSheet
        open={Boolean(formTarget)}
        title={formTarget?.id ? "编辑向量配置" : "配置向量模型"}
        onClose={() => setFormTarget(null)}
      >
        <div className="m-settings-form">
          <SettingsField label="服务名称" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} />
          <SettingsField
            label="Embeddings URL"
            value={draft.url}
            onChange={(url) => setDraft({ ...draft, url })}
            inputMode="url"
          />
          <SettingsField
            label="模型 ID"
            value={draft.modelId}
            onChange={(modelId) => setDraft({ ...draft, modelId })}
          />
          {formTarget?.preset ? (
            <div className="m-quick-fill">
              {PRESETS.find((preset) => preset.id === formTarget.preset)?.models.map((model) => (
                <button key={model} type="button" onClick={() => setDraft({ ...draft, modelId: model })}>
                  {model}
                </button>
              ))}
            </div>
          ) : null}
          <SettingsField
            label="维度（留空则测试时检测）"
            value={draft.dimension ? String(draft.dimension) : ""}
            onChange={(value) => setDraft({ ...draft, dimension: Number(value) || 0 })}
            inputMode="numeric"
          />
          <SecretField
            category="vector-model"
            keyName={formTarget?.id ?? draftId}
            label="API Key（永不回显明文）"
            placeholder="输入向量服务 API Key"
            onSavedValue={(apiKey) => {
              setKeyDraft(apiKey);
              if (formTarget?.id) store.updateVectorModel(formTarget.id, { apiKey });
            }}
          />
          <div className="m-settings-btn-row">
            <button type="button" className="m-settings-action-btn" disabled={testing} onClick={() => void save()}>
              仅保存
            </button>
            <button
              type="button"
              className="is-primary m-settings-action-btn"
              disabled={testing}
              onClick={() => void testAndSave()}
            >
              {testing ? "测试中…" : "测试并保存"}
            </button>
          </div>
          {formTarget?.id && formTarget.id !== store.selectedVectorModelId ? (
            <button
              type="button"
              className="m-settings-action-btn"
              onClick={() => {
                const target = store.vectorModels.find((item) => item.id === formTarget.id);
                setFormTarget(null);
                if (target) setSwitchTarget(target);
              }}
            >
              设为当前向量模型
            </button>
          ) : null}
        </div>
      </MobileBottomSheet>
      <MobileBottomSheet open={Boolean(switchTarget)} title="更换向量模型？" onClose={() => setSwitchTarget(null)}>
        <div className="m-settings-form">
          <div className="m-import-guide">
            <strong>模型维度与空间不同，不能混用</strong>
            <p>
              切换到「{switchTarget?.name}」会清空本地旧向量（共 {vectorizedCount}{" "}
              项），并由后台按新模型全量重建语义索引。
            </p>
          </div>
          <div className="m-settings-btn-row">
            <button type="button" className="m-settings-action-btn" onClick={() => setSwitchTarget(null)}>
              保留原模型
            </button>
            <button type="button" className="is-danger m-settings-action-btn" onClick={() => void switchModel()}>
              保存并清零重索引
            </button>
          </div>
        </div>
      </MobileBottomSheet>
    </MobileSettingsPage>
  );
}
