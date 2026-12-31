import MobileBookCover from "@/components/mobile/mobile-book-cover";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobilePageShell from "@/components/mobile/mobile-page-shell";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { convertBookWithStatusUrls, getTrashedBooks, purgeBook, restoreBook } from "@/services/book-service";
import { type Folder, listTrashedFolders, purgeFolder, restoreFolder } from "@/services/paper-service";
import { useLibraryStore } from "@/store/library-store";
import type { BookWithStatusAndUrls } from "@/types/simple-book";
import { FileText, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

type ConfirmTarget =
  | { kind: "book"; id: string; title: string }
  | { kind: "folder"; id: string; title: string }
  | { kind: "all" };

function deletedTime(timestamp?: number | null): string {
  if (!timestamp) return "删除时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

export default function MobileTrash() {
  const [books, setBooks] = useState<BookWithStatusAndUrls[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const refreshLibrary = useLibraryStore((state) => state.refreshBooks);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [bookList, folderList] = await Promise.all([getTrashedBooks(), listTrashedFolders()]);
      setBooks(await Promise.all(bookList.map((book) => convertBookWithStatusUrls(book))));
      setFolders(folderList);
    } catch (error) {
      toast.error("回收站加载失败", { description: String(error) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const execute = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      if (confirm.kind === "book") await purgeBook(confirm.id);
      if (confirm.kind === "folder") await purgeFolder(confirm.id);
      if (confirm.kind === "all") {
        for (const book of books) await purgeBook(book.id);
        for (const folder of folders) await purgeFolder(folder.id);
      }
      setConfirm(null);
      await load();
      await refreshLibrary();
      toast.success(confirm.kind === "all" ? "回收站已清空" : "已彻底删除");
    } catch (error) {
      toast.error("彻底删除失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  const restore = async (kind: "book" | "folder", id: string, title: string) => {
    try {
      if (kind === "book") await restoreBook(id);
      else await restoreFolder(id);
      await load();
      await refreshLibrary();
      toast.success(`已恢复「${title}」`);
    } catch (error) {
      toast.error("恢复失败", { description: String(error) });
    }
  };

  const empty = books.length === 0 && folders.length === 0;
  return (
    <MobilePageShell
      title="回收站"
      contentClassName="m-settings-scroll"
      action={
        !empty ? (
          <button type="button" className="is-danger m-header-text-action" onClick={() => setConfirm({ kind: "all" })}>
            清空
          </button>
        ) : undefined
      }
    >
      <div className="m-trash-content">
        {loading ? (
          <div className="m-loading">
            <MobileSageLoader label="正在读取回收站…" />
          </div>
        ) : null}
        {!loading && empty ? (
          <div className="m-empty-state" style={{ marginTop: 40 }}>
            <Trash2 size={26} />
            <p>回收站为空</p>
            <p style={{ fontSize: 12.5, color: "var(--ink-tertiary)", margin: 0 }}>
              从书库、论文库或笔记移除的内容会先暂存在这里
            </p>
          </div>
        ) : null}

        {folders.length ? (
          <section className="m-trash-section">
            <h2>文件夹</h2>
            {folders.map((folder) => (
              <article key={folder.id} className="m-trash-card">
                <div className="m-trash-card-top">
                  <span className="m-trash-kind-label">文件夹</span>
                  <span className="m-trash-time-label">{deletedTime(folder.trashedAt)}</span>
                </div>
                <strong>{folder.name}</strong>
                <p>彻底删除文件夹不会删除论文，论文仅失去归属。</p>
                <div className="m-trash-actions">
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => setConfirm({ kind: "folder", id: folder.id, title: folder.name })}
                  >
                    彻底删除
                  </button>
                  <button
                    type="button"
                    className="is-restore"
                    onClick={() => void restore("folder", folder.id, folder.name)}
                  >
                    <RotateCcw size={14} />
                    恢复
                  </button>
                </div>
              </article>
            ))}
          </section>
        ) : null}

        {books.length ? (
          <section className="m-trash-section">
            <h2>书籍与论文</h2>
            {books.map((book) => {
              const remaining = book.trashedAt
                ? Math.max(0, 30 - Math.floor((Date.now() - book.trashedAt) / 86400000))
                : 30;
              return (
                <article key={book.id} className="m-trash-card">
                  <div className="m-trash-card-top">
                    <span className="m-trash-kind-label">
                      {book.format === "MARKDOWN" ? "论文" : "图书"} · 剩余 {remaining} 天
                    </span>
                    <span className="m-trash-time-label">{deletedTime(book.trashedAt)}</span>
                  </div>
                  <div className="m-trash-book">
                    {book.format === "MARKDOWN" ? (
                      <span className="paper-glyph">
                        <FileText size={20} />
                      </span>
                    ) : (
                      <MobileBookCover book={book} size="row" />
                    )}
                    <div>
                      <strong>{book.title}</strong>
                      <p>{book.author || "未知作者"}</p>
                    </div>
                  </div>
                  <div className="m-trash-actions">
                    <button
                      type="button"
                      className="is-danger"
                      onClick={() => setConfirm({ kind: "book", id: book.id, title: book.title })}
                    >
                      彻底删除
                    </button>
                    <button
                      type="button"
                      className="is-restore"
                      onClick={() => void restore("book", book.id, book.title)}
                    >
                      <RotateCcw size={14} />
                      恢复
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        ) : null}

        <MobileBottomSheet
          open={Boolean(confirm)}
          title={confirm?.kind === "all" ? "清空回收站" : "彻底删除"}
          onClose={() => setConfirm(null)}
        >
          <p className="m-dialog-copy">
            {confirm?.kind === "all"
              ? `将永久删除 ${books.length} 本书籍/论文与 ${folders.length} 个文件夹，无法撤销。`
              : `将永久删除「${confirm && "title" in confirm ? confirm.title : ""}」及其相关数据，无法撤销。`}
          </p>
          <div className="m-settings-btn-row">
            <button type="button" className="m-settings-action-btn" onClick={() => setConfirm(null)}>
              取消
            </button>
            <button
              type="button"
              className="is-danger m-settings-action-btn"
              disabled={busy}
              onClick={() => void execute()}
            >
              {busy ? "正在删除…" : "确认彻底删除"}
            </button>
          </div>
        </MobileBottomSheet>
      </div>
    </MobilePageShell>
  );
}
