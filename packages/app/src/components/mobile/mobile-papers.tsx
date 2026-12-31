import { MobileBatchBar, useMobileBatchSelection } from "@/components/mobile/mobile-batch";
import { useMobileLibraryData } from "@/components/mobile/mobile-data";
import { useMobileItemOpener } from "@/components/mobile/mobile-open-item";
import MobileOptionPickerSheet, { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobilePageShell from "@/components/mobile/mobile-page-shell";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { deleteBook } from "@/services/book-service";
import { type Folder, getPaperFolderMap, listFolders } from "@/services/paper-service";
import { syncDownloadBook } from "@/services/sync-service";
import { registerMobileBackHandler } from "@/utils/android-back";
import { Check, ChevronDown, ChevronRight, FileText, Folder as FolderIcon, Languages, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

type Sort = "updated" | "created" | "title" | "rating";
const SORT_OPTIONS = [
  { value: "updated", label: "最近更新" },
  { value: "created", label: "导入时间" },
  { value: "title", label: "论文标题" },
  { value: "rating", label: "重要度" },
] as const;

export default function MobilePapers() {
  const { items, loading, error, refresh } = useMobileLibraryData();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderMap, setFolderMap] = useState<{ paperId: string; folderId: string }[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("updated");
  const [langZh, setLangZh] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const batch = useMobileBatchSelection();

  const loadFolderData = useCallback(async () => {
    const [folderList, memberMap] = await Promise.all([listFolders(), getPaperFolderMap()]);
    setFolders(folderList);
    setFolderMap(memberMap);
  }, []);
  const refreshAll = useCallback(async () => {
    await Promise.all([refresh(), loadFolderData()]);
  }, [loadFolderData, refresh]);
  const { openItem, dialog } = useMobileItemOpener(refreshAll);

  useEffect(() => {
    void loadFolderData().catch((reason) => toast.error("论文文件夹加载失败", { description: String(reason) }));
  }, [loadFolderData]);

  const currentFolder = folders.find((folder) => folder.id === currentFolderId) ?? null;
  useEffect(() => {
    return registerMobileBackHandler(50, () => {
      if (!currentFolder) return false;
      setCurrentFolderId(currentFolder.parentId);
      return true;
    });
  }, [currentFolder]);

  const trail = useMemo(() => {
    const result: Folder[] = [];
    let id = currentFolderId;
    while (id) {
      const folder = folders.find((item) => item.id === id);
      if (!folder) break;
      result.unshift(folder);
      id = folder.parentId;
    }
    return result;
  }, [currentFolderId, folders]);

  const papers = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return items
      .filter((item) => item.kind === "paper")
      .filter(
        (paper) =>
          !normalized ||
          `${paper.title} ${paper.paperMeta?.title_zh ?? ""} ${paper.author} ${paper.paperMeta?.venue ?? ""}`
            .toLowerCase()
            .includes(normalized),
      )
      .filter((paper) => {
        if (normalized || !currentFolderId) return true;
        return folderMap.some((entry) => entry.paperId === paper.id && entry.folderId === currentFolderId);
      })
      .sort((a, b) => {
        if (sort === "title") {
          const titleA = (langZh ? a.paperMeta?.title_zh || a.title : a.title) || "";
          const titleB = (langZh ? b.paperMeta?.title_zh || b.title : b.title) || "";
          return titleA.localeCompare(titleB, "zh-CN");
        }
        if (sort === "rating") return (b.status?.rating ?? 0) - (a.status?.rating ?? 0) || b.updatedAt - a.updatedAt;
        if (sort === "created") return b.createdAt - a.createdAt;
        return b.updatedAt - a.updatedAt;
      });
  }, [currentFolderId, folderMap, items, langZh, query, sort]);
  const childFolders = query ? [] : folders.filter((folder) => folder.parentId === currentFolderId);
  const selected = items.filter((item) => batch.selectedIds.has(item.id));
  const hasRemoteSelected = selected.some((item) => !item.isLocal);

  const removeSelected = async () => {
    setBusy(true);
    try {
      const results = await Promise.allSettled([...batch.selectedIds].map((id) => deleteBook(id)));
      await refreshAll();
      batch.clear();
      setConfirmOpen(false);
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed) toast.error(`${failed} 项未能移入回收站`);
      else toast.success(`已将 ${results.length} 篇论文移入回收站`);
    } finally {
      setBusy(false);
    }
  };

  const downloadSelected = async () => {
    setBusy(true);
    try {
      const ids = selected.filter((item) => !item.isLocal).map((item) => item.id);
      const results = await Promise.allSettled(ids.map((id) => syncDownloadBook(id)));
      await refreshAll();
      batch.clear();
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed) toast.error(`${failed} 项下载失败`);
      else toast.success(`已下载 ${results.length} 篇论文`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobilePageShell
      title={batch.active ? "批量管理" : (currentFolder?.name ?? "论文库")}
      leftAction={
        batch.active ? (
          <button type="button" className="m-header-text-action" onClick={batch.clear}>
            取消
          </button>
        ) : undefined
      }
      action={
        batch.active ? (
          <button
            type="button"
            className="m-header-text-action"
            onClick={() => batch.toggleSelectAll(papers.map((paper) => paper.id))}
          >
            {papers.length > 0 && papers.every((paper) => batch.selectedIds.has(paper.id)) ? "取消全选" : "全选"}
          </button>
        ) : (
          <button
            type="button"
            className="m-reader-icon"
            style={langZh ? { color: "var(--accent)" } : undefined}
            onClick={() => setLangZh((value) => !value)}
            aria-label={langZh ? "切换为原始语言标题" : "切换为中文元信息"}
            aria-pressed={langZh}
          >
            <Languages size={20} />
          </button>
        )
      }
      contentClassName="m-collection-content"
    >
      <div className="m-collection-toolbar">
        <div className="m-search-row">
          <label className="m-search-field">
            <Search size={17} />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索论文标题或作者"
              aria-label="搜索论文标题或作者"
            />
            {query ? (
              <button type="button" className="m-clear-input-btn" onClick={() => setQuery("")} aria-label="清空搜索">
                <X size={13} />
              </button>
            ) : null}
          </label>
          <button type="button" className="m-sort-pill" onClick={() => setSortOpen(true)}>
            <span>{SORT_OPTIONS.find((option) => option.value === sort)?.label ?? "排序"}</span>
            <ChevronDown size={13} />
          </button>
        </div>
        {trail.length ? (
          <nav className="m-breadcrumbs" aria-label="文件夹层级">
            <button type="button" onClick={() => setCurrentFolderId(null)}>
              全部
            </button>
            {trail.map((folder, index) => (
              <span key={folder.id}>
                /{" "}
                <button
                  type="button"
                  className={index === trail.length - 1 ? "is-current" : ""}
                  onClick={() => setCurrentFolderId(folder.id)}
                >
                  {folder.name}
                </button>
              </span>
            ))}
          </nav>
        ) : null}
        <div className="m-meta-bar">
          <span>{papers.length} 篇论文 · 长按多选</span>
          <span>{langZh ? "中文元信息" : "原始语言"}</span>
        </div>
      </div>

      {loading ? (
        <div className="m-loading">
          <MobileSageLoader label="正在打开论文库" />
        </div>
      ) : null}
      {error ? (
        <div className="m-error-card">
          {error}
          <button type="button" onClick={() => void refreshAll()}>
            重试
          </button>
        </div>
      ) : null}
      {!loading && !error && childFolders.length === 0 && papers.length === 0 ? (
        <div className="m-empty-state">
          <Search size={24} />
          <p>{query || currentFolderId ? "当前条件没有匹配的论文" : "这里还没有论文，请在电脑端解析后同步"}</p>
          {query || currentFolderId ? (
            <button
              type="button"
              className="m-pill-action"
              onClick={() => {
                setQuery("");
                setCurrentFolderId(null);
              }}
            >
              显示全部论文
            </button>
          ) : null}
        </div>
      ) : null}

      {childFolders.length ? (
        <div className="m-folder-list m-media-list">
          {childFolders.map((folder) => {
            const count = folderMap.filter((entry) => entry.folderId === folder.id).length;
            return (
              <button
                key={folder.id}
                type="button"
                className="m-media-row"
                onClick={() => setCurrentFolderId(folder.id)}
              >
                <span className="paper-glyph">
                  <FolderIcon size={20} />
                </span>
                <span className="m-media-body">
                  <span className="m-media-title">{folder.name}</span>
                  <span className="m-media-sub">{count} 篇论文</span>
                </span>
                <ChevronRight size={17} />
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="m-media-list" style={batch.active ? { paddingBottom: 92 } : undefined}>
        {papers.map((paper) => {
          const displayTitle = langZh ? paper.paperMeta?.title_zh || paper.title : paper.title;
          const subtitle = [paper.author || "未知作者", paper.paperMeta?.venue].filter(Boolean).join(" · ");
          const hasTranslation = Boolean(paper.paperMeta?.hasTranslation);
          return (
            <button
              key={paper.id}
              type="button"
              className="m-media-row m-paper-row"
              {...batch.bindItem(paper.id, () => openItem(paper))}
            >
              {batch.active ? (
                <span className={`m-batch-check${batch.selectedIds.has(paper.id) ? " is-checked" : ""}`}>
                  <Check size={13} />
                </span>
              ) : null}
              <span className="paper-glyph">
                <FileText size={20} />
              </span>
              <span className="m-media-body">
                <span className="m-media-title">{displayTitle}</span>
                <span className="m-media-sub">{subtitle}</span>
                <span className="m-media-tags">
                  <span
                    className={`tag-dot${paper.status?.metadata?.vectorization?.status === "success" ? " is-accent" : ""}`}
                  >
                    {paper.status?.metadata?.vectorization?.status === "success" ? "已建索引" : "未建索引"}
                  </span>
                  <span className={`tag-dot${hasTranslation ? " is-accent" : ""}`}>
                    {hasTranslation ? "有译文" : "原文"}
                  </span>
                  <span className={`tag-dot${paper.isLocal ? " is-accent" : ""}`}>
                    {paper.isLocal ? "本地" : "云端"}
                  </span>
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <MobileOptionPickerSheet
        open={sortOpen}
        title="论文排序"
        options={SORT_OPTIONS}
        value={sort}
        onChange={setSort}
        onClose={() => setSortOpen(false)}
      />
      <MobileBottomSheet open={confirmOpen} title="移入回收站" onClose={() => setConfirmOpen(false)}>
        <p className="m-dialog-copy">将选中的 {batch.selectedIds.size} 篇论文移入回收站？30 天内可以恢复。</p>
        <div className="m-settings-btn-row">
          <button type="button" className="m-settings-action-btn" onClick={() => setConfirmOpen(false)}>
            取消
          </button>
          <button
            type="button"
            className="is-danger m-settings-action-btn"
            disabled={busy}
            onClick={() => void removeSelected()}
          >
            确认移入
          </button>
        </div>
      </MobileBottomSheet>
      {batch.active ? (
        <MobileBatchBar
          count={batch.selectedIds.size}
          hasRemote={hasRemoteSelected}
          onClear={batch.clear}
          onDelete={() => setConfirmOpen(true)}
          onDownload={() => void downloadSelected()}
        />
      ) : null}
      {dialog}
    </MobilePageShell>
  );
}
