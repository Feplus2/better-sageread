import { type MobileLibraryItem, formatMobileBytes } from "@/components/mobile/mobile-data";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import { syncDownloadBook } from "@/services/sync-service";
import { useLayoutStore } from "@/store/layout-store";
import { CloudDownload } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "sonner";

export function useMobileItemOpener(refresh: () => Promise<void>) {
  const [target, setTarget] = useState<MobileLibraryItem | null>(null);
  const [downloading, setDownloading] = useState(false);
  const openBook = useLayoutStore((state) => state.openBook);
  const openPaper = useLayoutStore((state) => state.openPaper);

  const openLocal = useCallback(
    (item: MobileLibraryItem) => {
      if (item.kind === "paper") openPaper(item.id, item.title);
      else openBook(item.id, item.title);
    },
    [openBook, openPaper],
  );

  const openItem = useCallback(
    (item: MobileLibraryItem) => {
      if (item.isLocal) openLocal(item);
      else setTarget(item);
    },
    [openLocal],
  );

  const download = useCallback(async () => {
    if (!target || downloading) return;
    setDownloading(true);
    try {
      await syncDownloadBook(target.id);
      await refresh();
      toast.success(`《${target.title}》已下载`);
      openLocal(target);
      setTarget(null);
    } catch (error) {
      toast.error("下载失败", { description: String(error) });
    } finally {
      setDownloading(false);
    }
  }, [downloading, openLocal, refresh, target]);

  const dialog = (
    <MobileBottomSheet
      open={Boolean(target)}
      title="从云端下载后阅读"
      onClose={() => {
        if (!downloading) setTarget(null);
      }}
    >
      {target ? (
        <div className="m-download-sheet">
          <div className="m-import-guide" style={{ marginBottom: 0 }}>
            <strong>{target.title}</strong>
            <p>
              该{target.kind === "paper" ? "论文图文包" : "图书文件"}（
              {formatMobileBytes(target.cloudSize ?? target.fileSize)}
              ）当前仅保存在云端。下载到本地后即可随时离线阅读、划线与引用讨论。
            </p>
          </div>
          {downloading ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>正在下载到本地…</div>
              <div className="m-download-progress" aria-label="正在下载">
                <span />
              </div>
            </div>
          ) : (
            <div className="m-settings-btn-row">
              <button type="button" className="m-settings-action-btn" onClick={() => setTarget(null)}>
                暂不下载
              </button>
              <button type="button" className="is-primary m-settings-action-btn" onClick={() => void download()}>
                <CloudDownload size={16} />
                下载并打开
              </button>
            </div>
          )}
        </div>
      ) : null}
    </MobileBottomSheet>
  );

  return { openItem, dialog };
}
