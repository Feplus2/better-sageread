import { formatMobileBytes, useMobileLibraryData } from "@/components/mobile/mobile-data";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import {
  MobileSettingsPage,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "@/components/mobile/mobile-settings-primitives";
import { useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import { syncDownloadBook } from "@/services/sync-service";
import { appCacheDir, appDataDir, join } from "@tauri-apps/api/path";
import { exists, readDir, remove, stat } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

async function directorySize(path: string): Promise<number> {
  if (!(await exists(path))) return 0;
  let total = 0;
  for (const entry of await readDir(path)) {
    const target = await join(path, entry.name);
    if (entry.isDirectory) total += await directorySize(target);
    else if (entry.isFile) total += (await stat(target)).size;
  }
  return total;
}

export default function MobileStorageSettings() {
  const { items, refresh } = useMobileLibraryData();
  const [cacheBytes, setCacheBytes] = useState(0);
  const [vectorBytes, setVectorBytes] = useState(0);
  const [busy, setBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [downloaded, setDownloaded] = useState(0);
  const offlineKeepRecent = useMobileUiStore((state) => state.offlineKeepRecent);
  const setOfflineKeepRecent = useMobileUiStore((state) => state.setOfflineKeepRecent);

  const localItems = items.filter((item) => item.isLocal);
  const booksBytes = localItems.filter((item) => item.kind === "book").reduce((sum, item) => sum + item.fileSize, 0);
  const papersBytes = localItems.filter((item) => item.kind === "paper").reduce((sum, item) => sum + item.fileSize, 0);
  const remote = items.filter((item) => !item.isLocal);
  const totalBytes = booksBytes + papersBytes + vectorBytes + cacheBytes;
  const barTotal = Math.max(1, totalBytes);

  const loadCache = useCallback(async () => {
    const cache = await appCacheDir();
    setCacheBytes(await directorySize(cache));
  }, []);
  const loadVectorSize = useCallback(async () => {
    const dataDir = await appDataDir();
    let total = 0;
    total += await directorySize(await join(dataDir, "vectors")).catch(() => 0);
    total += await directorySize(await join(dataDir, "lancedb")).catch(() => 0);
    for (const item of items) {
      const bookDir = await join(dataDir, "books", item.id);
      if (await exists(bookDir).catch(() => false)) {
        for (const entry of await readDir(bookDir).catch(() => [])) {
          if (entry.isDirectory && entry.name.toLowerCase().startsWith("vector")) {
            total += await directorySize(await join(bookDir, entry.name)).catch(() => 0);
          }
        }
      }
    }
    setVectorBytes(total);
  }, [items]);
  useEffect(() => {
    void loadCache().catch(() => setCacheBytes(0));
  }, [loadCache]);
  useEffect(() => {
    void loadVectorSize().catch(() => setVectorBytes(0));
  }, [loadVectorSize]);

  const downloadAll = async () => {
    setBusy(true);
    setDownloaded(0);
    try {
      for (const item of remote) {
        await syncDownloadBook(item.id);
        setDownloaded((count) => count + 1);
      }
      await refresh();
      toast.success(`已下载 ${remote.length} 项云端内容`);
    } catch (error) {
      toast.error("离线下载中断", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const clearCache = async () => {
    setBusy(true);
    try {
      const cache = await appCacheDir();
      if (await exists(cache)) {
        for (const entry of await readDir(cache)) {
          if (entry.name === "mobile-share-in") continue;
          await remove(await join(cache, entry.name), { recursive: true });
        }
      }
      setClearOpen(false);
      await loadCache();
      toast.success("临时缓存已清理；书库、笔记与密钥未改动");
    } catch (error) {
      toast.error("缓存清理失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobileSettingsPage title="存储与离线内容">
      <SettingsGroup label={`手机端空间占用（约 ${formatMobileBytes(totalBytes)}）`} padded>
        <div className="m-storage-bar">
          <span
            style={{
              width: `${Math.max(booksBytes ? 4 : 0, (booksBytes / barTotal) * 100)}%`,
              background: "var(--accent)",
            }}
          />
          <span
            style={{
              width: `${Math.max(papersBytes ? 4 : 0, (papersBytes / barTotal) * 100)}%`,
              background: "#52B788",
            }}
          />
          <span
            style={{
              width: `${Math.max(vectorBytes ? 4 : 0, (vectorBytes / barTotal) * 100)}%`,
              background: "#7c9bff",
            }}
          />
          <span
            style={{
              width: `${Math.max(cacheBytes ? 4 : 0, (cacheBytes / barTotal) * 100)}%`,
              background: "var(--ink-tertiary)",
              opacity: 0.45,
            }}
          />
        </div>
        <div className="m-storage-legend">
          <span className="m-storage-legend-item">
            <i className="m-storage-legend-dot" style={{ background: "var(--accent)" }} />
            EPUB 图书 {formatMobileBytes(booksBytes)}
          </span>
          <span className="m-storage-legend-item">
            <i className="m-storage-legend-dot" style={{ background: "#52B788" }} />
            论文图文 {formatMobileBytes(papersBytes)}
          </span>
          <span className="m-storage-legend-item">
            <i className="m-storage-legend-dot" style={{ background: "#7c9bff" }} />
            向量索引 {formatMobileBytes(vectorBytes)}
          </span>
          <span className="m-storage-legend-item">
            <i className="m-storage-legend-dot" style={{ background: "var(--ink-tertiary)", opacity: 0.45 }} />
            缓存 {formatMobileBytes(cacheBytes)}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup label="离线策略">
        <SettingsRow
          title="最近阅读自动保留离线"
          subtitle="开启后自动缓存最近打开的图书与论文正文"
          right={
            <SettingsSwitch checked={offlineKeepRecent} onChange={setOfflineKeepRecent} label="最近阅读自动保留离线" />
          }
        />
      </SettingsGroup>

      <section className="m-settings-group">
        <div className="m-settings-btn-row">
          <button
            type="button"
            className="is-primary m-settings-action-btn"
            disabled={remote.length === 0 || busy}
            onClick={() => void downloadAll()}
          >
            {busy
              ? `正在下载 (${downloaded}/${remote.length})…`
              : remote.length === 0
                ? "全部内容已在本地"
                : `下载剩余 ${remote.length} 项云端内容`}
          </button>
        </div>
        <button
          type="button"
          className="m-settings-action-btn"
          disabled={cacheBytes <= 0 || busy}
          onClick={() => setClearOpen(true)}
        >
          清理临时缓存 ({formatMobileBytes(cacheBytes)})
        </button>
      </section>

      <MobileBottomSheet open={clearOpen} title="清理临时缓存" onClose={() => setClearOpen(false)}>
        <p className="m-muted-copy">将清理应用临时缓存，不影响已保存的图书、论文、笔记与密钥。</p>
        <div className="m-settings-btn-row">
          <button type="button" className="m-secondary-action" onClick={() => setClearOpen(false)}>
            取消
          </button>
          <button
            type="button"
            className="is-danger m-settings-action-btn"
            disabled={busy}
            onClick={() => void clearCache()}
          >
            确认清理
          </button>
        </div>
      </MobileBottomSheet>
    </MobileSettingsPage>
  );
}
