import { MobileBatchBar, useMobileBatchSelection } from "@/components/mobile/mobile-batch";
import MobileBookCover from "@/components/mobile/mobile-book-cover";
import { useMobileLibraryData } from "@/components/mobile/mobile-data";
import { useMobileItemOpener } from "@/components/mobile/mobile-open-item";
import MobileOptionPickerSheet, { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobilePageShell from "@/components/mobile/mobile-page-shell";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { useBookUpload } from "@/hooks/use-book-upload";
import { deleteBook } from "@/services/book-service";
import { syncDownloadBook } from "@/services/sync-service";
import { BookOpen, Check, ChevronDown, ChevronRight, Grid3X3, List, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

type Sort = "recent" | "title" | "author" | "progress";

const SORT_OPTIONS = [
  { value: "recent", label: "最近阅读" },
  { value: "title", label: "按书名" },
  { value: "author", label: "按作者" },
  { value: "progress", label: "按阅读进度" },
] as const;

function percent(book: { status?: { progressCurrent: number; progressTotal: number } }): number {
  return book.status?.progressTotal ? Math.round((book.status.progressCurrent / book.status.progressTotal) * 100) : 0;
}

export default function MobileLibrary() {
  const { items, loading, error, refresh } = useMobileLibraryData();
  const { openItem, dialog } = useMobileItemOpener(refresh);
  const { isUploading, triggerFileSelect } = useBookUpload();
  const batch = useMobileBatchSelection();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [view, setView] = useState<"list" | "grid">("list");
  const [sortOpen, setSortOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const books = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return items
      .filter((item) => item.kind === "book")
      .filter((book) => !normalized || `${book.title} ${book.author}`.toLowerCase().includes(normalized))
      .sort((a, b) => {
        if (sort === "title") return a.title.localeCompare(b.title, "zh-CN");
        if (sort === "author") return a.author.localeCompare(b.author, "zh-CN");
        if (sort === "progress") return percent(b) - percent(a);
        return (b.status?.lastReadAt ?? b.updatedAt) - (a.status?.lastReadAt ?? a.updatedAt);
      });
  }, [items, query, sort]);
  const selected = items.filter((item) => batch.selectedIds.has(item.id));
  const hasRemoteSelected = selected.some((item) => !item.isLocal);

  const removeSelected = async () => {
    setBusy(true);
    try {
      const results = await Promise.allSettled([...batch.selectedIds].map((id) => deleteBook(id)));
      const failed = results.filter((result) => result.status === "rejected").length;
      await refresh();
      batch.clear();
      setConfirmOpen(false);
      if (failed) toast.error(`${failed} 项未能移入回收站`);
      else toast.success(`已将 ${results.length} 本书移入回收站`);
    } finally {
      setBusy(false);
    }
  };

  const downloadSelected = async () => {
    setBusy(true);
    try {
      const ids = selected.filter((item) => !item.isLocal).map((item) => item.id);
      const results = await Promise.allSettled(ids.map((id) => syncDownloadBook(id)));
      await refresh();
      batch.clear();
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed) toast.error(`${failed} 项下载失败`);
      else toast.success(`已下载 ${results.length} 本书`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobilePageShell
      title={batch.active ? "批量管理" : "图书馆"}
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
            onClick={() => batch.toggleSelectAll(books.map((book) => book.id))}
          >
            {books.length > 0 && books.every((book) => batch.selectedIds.has(book.id)) ? "取消全选" : "全选"}
          </button>
        ) : (
          <button
            type="button"
            className="m-reader-icon"
            onClick={() => setImportOpen(true)}
            aria-label="导入图书或查看说明"
          >
            <Plus size={22} />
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
              placeholder="搜索书名或作者"
              aria-label="搜索书名或作者"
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
        <div className="m-meta-bar">
          <span>{books.length} 本图书 · 长按多选</span>
          <div className="m-view-toggle" role="group" aria-label="视图切换">
            <button
              type="button"
              className={view === "list" ? "is-active" : ""}
              onClick={() => setView("list")}
              aria-label="列表视图"
            >
              <List size={17} />
            </button>
            <button
              type="button"
              className={view === "grid" ? "is-active" : ""}
              onClick={() => setView("grid")}
              aria-label="封面网格"
            >
              <Grid3X3 size={17} />
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="m-loading">
          <MobileSageLoader label="正在打开书库" />
        </div>
      ) : null}
      {error ? (
        <div className="m-error-card">
          {error}
          <button type="button" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      ) : null}
      {!loading && !error && books.length === 0 ? (
        <div className="m-empty-state">
          <Search size={24} />
          <p>{query ? `没有找到匹配“${query}”的图书` : "书库还是空的，导入一本 EPUB 开始阅读"}</p>
          {query ? (
            <button type="button" className="m-pill-action" onClick={() => setQuery("")}>
              清除搜索条件
            </button>
          ) : (
            <button type="button" className="m-primary-action" onClick={() => setImportOpen(true)}>
              <Plus size={16} />
              导入图书
            </button>
          )}
        </div>
      ) : null}

      {view === "grid" ? (
        <div className="m-book-grid" style={batch.active ? { paddingBottom: 92 } : undefined}>
          {books.map((book) => (
            <button
              key={book.id}
              type="button"
              className="m-grid-card"
              {...batch.bindItem(book.id, () => openItem(book))}
            >
              <span className="m-grid-cover">
                <MobileBookCover book={book} size="grid" />
                {batch.active ? (
                  <span className={`m-batch-check${batch.selectedIds.has(book.id) ? " is-checked" : ""}`}>
                    <Check size={13} />
                  </span>
                ) : null}
              </span>
              <span className="m-grid-title">{book.title}</span>
              <span className="m-grid-meta">
                {book.author || "未知作者"} · {percent(book)}% · {book.isLocal ? "本地" : "云端"}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="m-media-list" style={batch.active ? { paddingBottom: 92 } : undefined}>
          {books.map((book) => (
            <button
              key={book.id}
              type="button"
              className="m-media-row"
              {...batch.bindItem(book.id, () => openItem(book))}
            >
              {batch.active ? (
                <span className={`m-batch-check${batch.selectedIds.has(book.id) ? " is-checked" : ""}`}>
                  <Check size={13} />
                </span>
              ) : null}
              <MobileBookCover book={book} size="row" />
              <span className="m-media-body">
                <span className="m-media-title">{book.title}</span>
                <span className="m-media-sub">{book.author || "未知作者"}</span>
                <span className="m-media-tags">
                  <span>已读 {percent(book)}%</span>
                  <span
                    className={`tag-dot${book.status?.metadata?.vectorization?.status === "success" ? " is-accent" : ""}`}
                  >
                    {book.status?.metadata?.vectorization?.status === "success" ? "已建索引" : "未建索引"}
                  </span>
                  <span className={`tag-dot${book.isLocal ? " is-accent" : ""}`}>{book.isLocal ? "本地" : "云端"}</span>
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      <MobileOptionPickerSheet
        open={sortOpen}
        title="图书排序"
        options={SORT_OPTIONS}
        value={sort}
        onChange={setSort}
        onClose={() => setSortOpen(false)}
      />
      <MobileBottomSheet open={importOpen} title="导入与添加" onClose={() => setImportOpen(false)}>
        <div className="m-embed-sync-banner" style={{ marginBottom: 10 }}>
          <strong style={{ color: "var(--accent)", fontSize: 13.5 }}>
            推荐：从微信 / 网盘直接用 Better SageRead 打开
          </strong>
          <span>
            在微信、云盘或浏览器点开 .epub 电子书 → 选择「用 Better SageRead 打开」即可直接入库阅读；手机新导入的 EPUB
            也会自动同步。
          </span>
        </div>
        <button
          type="button"
          className="sheet-menu-btn"
          disabled={isUploading}
          onClick={() => {
            setImportOpen(false);
            void triggerFileSelect();
          }}
        >
          <span className="sheet-menu-left">
            <BookOpen size={17} />
            {isUploading ? "正在导入…" : "从本机文件选择 EPUB 电子书"}
          </span>
          <ChevronRight size={17} />
        </button>
        <div className="m-import-guide" style={{ marginTop: 10, marginBottom: 0 }}>
          <strong>如何导入 PDF 或学术论文？</strong>
          <p>
            手机端专注流畅阅读与排版体验，不直接转换原始 PDF。请在电脑端完成论文/PDF 解析后，通过同步功能传到手机阅读。
          </p>
        </div>
      </MobileBottomSheet>
      <MobileBottomSheet open={confirmOpen} title="移入回收站" onClose={() => setConfirmOpen(false)}>
        <p className="m-dialog-copy">将选中的 {batch.selectedIds.size} 本书移入回收站？30 天内可以恢复。</p>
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
