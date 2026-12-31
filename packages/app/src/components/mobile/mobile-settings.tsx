import { MobileAppearanceControls } from "@/components/mobile/mobile-appearance";
import { useMobileLibraryData } from "@/components/mobile/mobile-data";
import { MobileSettingsPage, SettingsGroup, SettingsRow } from "@/components/mobile/mobile-settings-primitives";
import { MobileProviderDetail, MobileProviderList } from "@/components/mobile/mobile-settings-providers";
import { MobileSearchDetail, MobileSearchSettings } from "@/components/mobile/mobile-settings-search";
import MobileStorageSettings from "@/components/mobile/mobile-settings-storage";
import MobileSyncSettings from "@/components/mobile/mobile-settings-sync";
import MobileVectorSettings from "@/components/mobile/mobile-settings-vector";
import { useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import { getTrashedBooks } from "@/services/book-service";
import { listTrashedFolders } from "@/services/paper-service";
import { syncGetConfig } from "@/services/sync-service";
import { useLlamaStore } from "@/store/llama-store";
import { useProviderStore } from "@/store/provider-store";
import { useSciverseStore } from "@/store/sciverse-store";
import { useThemeStore } from "@/store/theme-store";
import { useWebSearchStore } from "@/store/web-search-store";
import { setMobileNavigationOrigin } from "@/utils/android-back";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Database,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import appIcon from "../../../src-tauri/icons/128x128@2x.png";

export const MOBILE_VERSION = "0.1.0-alpha";
const LOCAL_PROVIDER_IDS = new Set(["ollama", "lmstudio", "xinference"]);

function SettingsHome() {
  const navigate = useNavigate();
  const { themeMode, isDarkMode } = useThemeStore();
  const fontSize = useMobileUiStore((state) => state.fontSize);
  const { modelProviders, utilityModel } = useProviderStore();
  const sciverse = useSciverseStore();
  const webSearch = useWebSearchStore();
  const llamaStore = useLlamaStore();
  const { items } = useMobileLibraryData();
  const [trashCount, setTrashCount] = useState(0);
  const [syncConfig, setSyncConfig] = useState<{ l2_enabled: boolean; has_password: boolean } | null>(null);

  useEffect(() => {
    void Promise.all([
      getTrashedBooks().catch(() => []),
      listTrashedFolders().catch(() => []),
      syncGetConfig().catch(() => null),
    ]).then(([books, folders, cfg]) => {
      setTrashCount(books.length + folders.length);
      setSyncConfig(cfg);
    });
  }, []);

  const themeLabel = themeMode === "auto" ? "跟随系统" : isDarkMode ? "深炭夜读" : "浅色纸感";
  const readyProviders = modelProviders.filter((p) => !LOCAL_PROVIDER_IDS.has(p.provider) && p.active);
  const readyModels = readyProviders.reduce((sum, p) => sum + p.models.filter((m) => m.active !== false).length, 0);
  const providerSub = utilityModel
    ? `${readyModels} 个模型可用 · 辅助：${utilityModel.modelName}`
    : `${readyModels} 个模型可用`;

  const searchReadyCount = webSearch.enabledProviders.filter((id) =>
    id === "searxng" ? Boolean(webSearch.searxngUrl.trim()) : Boolean((webSearch as any)[`${id}Key`]),
  ).length;
  const searchSub = `${sciverse.enabled ? "Sciverse 已开启" : "Sciverse 已关闭"} · 网络检索 ${searchReadyCount} 项已启用`;

  const selectedVec =
    llamaStore.vectorModels.find((m) => m.id === llamaStore.selectedVectorModelId) ?? llamaStore.vectorModels[0];
  const vecDone = items.filter((item) => item.status?.metadata?.vectorization?.status === "success").length;
  const vecSub = `${selectedVec ? `${selectedVec.name} · ${selectedVec.modelId}` : "未配置"} · ${vecDone}/${items.length} 项`;
  const localDone = items.filter((item) => item.isLocal).length;

  return (
    <MobileSettingsPage title="设置">
      <SettingsGroup label="阅读与外观">
        <SettingsRow
          icon={<Palette size={16} />}
          accentIcon
          title="外观与字号"
          subtitle={`${themeLabel} · 全局 ${fontSize}px`}
          onClick={() => navigate("/settings/appearance")}
        />
      </SettingsGroup>
      <SettingsGroup label="AI 与检索能力">
        <SettingsRow
          icon={<Sparkles size={16} />}
          title="模型提供商与辅助模型"
          subtitle={providerSub}
          onClick={() => {
            setMobileNavigationOrigin("providersOrigin", null);
            setMobileNavigationOrigin("providerDetailOrigin", null);
            navigate("/settings/providers");
          }}
        />
        <SettingsRow
          icon={<Globe size={16} />}
          title="搜索与学术检索"
          subtitle={searchSub}
          onClick={() => navigate("/settings/search")}
        />
        <SettingsRow
          icon={<Database size={16} />}
          title="向量索引"
          subtitle={vecSub}
          onClick={() => navigate("/settings/vector")}
        />
      </SettingsGroup>
      <SettingsGroup label="同步、备份与本机数据">
        <SettingsRow
          icon={<RefreshCw size={16} />}
          title="同步与备份"
          subtitle={syncConfig?.l2_enabled ? "增量同步已开启" : "仅手动备份与恢复"}
          statusDot={syncConfig?.has_password ? "ok" : "warn"}
          onClick={() => navigate("/settings/sync")}
        />
        <SettingsRow
          icon={<HardDrive size={16} />}
          title="存储与离线内容"
          subtitle={`本地已保存 ${localDone} / ${items.length} 项`}
          onClick={() => navigate("/settings/storage")}
        />
        <SettingsRow
          icon={<Trash2 size={16} />}
          title="回收站"
          subtitle={trashCount ? `${trashCount} 项可恢复或彻底删除` : "暂无已删除内容"}
          value={trashCount ? String(trashCount) : undefined}
          onClick={() => {
            setMobileNavigationOrigin("trashOrigin", "/settings");
            navigate("/trash");
          }}
        />
      </SettingsGroup>
      <SettingsGroup>
        <SettingsRow
          icon={<Info size={16} />}
          title="关于与更新"
          subtitle={`隐私红线 · v${MOBILE_VERSION}`}
          onClick={() => navigate("/settings/about")}
        />
      </SettingsGroup>
    </MobileSettingsPage>
  );
}

function AboutPage() {
  return (
    <MobileSettingsPage title="关于与更新">
      <div className="m-about-brand">
        <img src={appIcon} alt="Better SageRead Logo" />
        <h2>Better SageRead</h2>
        <p>安静专注的阅读器与可验证来源的 AI 助手</p>
      </div>
      <SettingsGroup>
        <SettingsRow title="移动端版本" value={`v${MOBILE_VERSION} (mobile-v*)`} />
        <SettingsRow
          title="检查更新"
          subtitle="不触发桌面端更新提示"
          right={<RefreshCw size={16} />}
          onClick={() => void openUrl("https://github.com/Feplus2/better-sageread/releases")}
        />
        <SettingsRow
          title="项目仓库"
          value="Feplus2/better-sageread"
          onClick={() => void openUrl("https://github.com/Feplus2/better-sageread")}
        />
        <SettingsRow title="跨端同步协议" value="syncSchema v2 · Vault ID" />
        <SettingsRow title="开源协议与致谢" value="AGPL-3.0 · 致谢 xincmm/sageread" />
      </SettingsGroup>
      <SettingsGroup label="数据安全与隐私红线">
        <SettingsRow
          icon={<ShieldCheck size={16} />}
          accentIcon
          title="API Key 仅存本机安全存储"
          subtitle="永不回显明文；WebDAV、备份与日志永不上传任何密钥"
        />
        <SettingsRow
          icon={<KeyRound size={16} />}
          title="你的数据完全由你掌控"
          subtitle="无账号强制登录 · 局域网直连 + 自选 WebDAV"
        />
      </SettingsGroup>
    </MobileSettingsPage>
  );
}

export default function MobileSettings() {
  const { pathname } = useLocation();
  if (pathname === "/settings/appearance")
    return (
      <MobileSettingsPage title="外观与字号">
        <MobileAppearanceControls variant="page" />
      </MobileSettingsPage>
    );
  if (pathname === "/settings/providers") return <MobileProviderList />;
  if (pathname.startsWith("/settings/providers/"))
    return <MobileProviderDetail providerId={decodeURIComponent(pathname.slice("/settings/providers/".length))} />;
  if (pathname === "/settings/search") return <MobileSearchSettings />;
  if (pathname.startsWith("/settings/search/"))
    return <MobileSearchDetail id={decodeURIComponent(pathname.slice("/settings/search/".length))} />;
  if (pathname === "/settings/vector") return <MobileVectorSettings />;
  if (pathname === "/settings/sync") return <MobileSyncSettings />;
  if (pathname === "/settings/storage") return <MobileStorageSettings />;
  if (pathname === "/settings/about") return <AboutPage />;
  return <SettingsHome />;
}
