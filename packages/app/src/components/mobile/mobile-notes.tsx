import MobileAutoResizeTextarea from "@/components/mobile/mobile-auto-resize-textarea";
import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { type MobileTocTreeNode, shouldDiscardMobileNote } from "@/components/mobile/mobile-reader-utils";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { MobileSheetTocTree } from "@/components/mobile/mobile-toc";
import { NOTES_CHANGED_EVENT, createNote, deleteNote, getNotes, updateNote } from "@/services/note-service";
import type { Note, NoteLocation, NoteTocItem } from "@/types/note";
import { registerMobileBackHandler } from "@/utils/android-back";
import { ArrowUpRight, Check, ChevronDown, ChevronLeft, Plus, Search, Star, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { toast } from "sonner";

type DetailDraft = {
  note: Note | null;
  title: string;
  content: string;
  locationTag: string | null;
  locationCfi: string | null;
  locationBlock: number | null;
  initialTitle: string;
  initialContent: string;
  initialLocationTag: string | null;
  initialLocationCfi: string | null;
  initialLocationBlock: number | null;
};

const SORT_OPTIONS = [
  { value: "position-asc", label: "按位置 · 正序", short: "按位置 ↑" },
  { value: "position-desc", label: "按位置 · 倒序", short: "按位置 ↓" },
  { value: "time-asc", label: "按时间 · 正序", short: "按时间 ↑" },
  { value: "time-desc", label: "按时间 · 倒序", short: "按时间 ↓" },
] as const;

function collectSubtreeLabels(node: MobileTocTreeNode): string[] {
  return [node.text, ...node.children.flatMap(collectSubtreeLabels)];
}

function findNodeByText(nodes: MobileTocTreeNode[], text: string): MobileTocTreeNode | null {
  for (const node of nodes) {
    if (node.text === text) return node;
    const child = findNodeByText(node.children, text);
    if (child) return child;
  }
  return null;
}

function formatDateTime(ts?: number): string {
  if (!ts) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(ts);
}

function isDraftDirty(detail: DetailDraft): boolean {
  return (
    detail.title !== detail.initialTitle ||
    detail.content !== detail.initialContent ||
    detail.locationTag !== detail.initialLocationTag ||
    detail.locationCfi !== detail.initialLocationCfi ||
    detail.locationBlock !== detail.initialLocationBlock
  );
}

function toDraft(note: Note): DetailDraft {
  return {
    note,
    title: note.title,
    content: note.content,
    locationTag: note.locationTag,
    locationCfi: note.locationCfi,
    locationBlock: note.locationBlock,
    initialTitle: note.title,
    initialContent: note.content,
    initialLocationTag: note.locationTag,
    initialLocationCfi: note.locationCfi,
    initialLocationBlock: note.locationBlock,
  };
}

export default function MobileNotes({
  bookId,
  title,
  currentLocation,
  tocItems,
  tocNodes,
  onLocate,
  onClose,
}: {
  bookId: string;
  title?: string;
  currentLocation: NoteLocation | null;
  tocItems: NoteTocItem[];
  tocNodes?: MobileTocTreeNode[];
  onLocate: (note: Note) => void;
  onClose?: () => void;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [chapter, setChapter] = useState<string | null>(null);
  const [sort, setSort] = useState<(typeof SORT_OPTIONS)[number]["value"]>("position-asc");
  const [filterOpen, setFilterOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [detail, setDetail] = useState<DetailDraft | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [burstId, setBurstId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setNotes(await getNotes(bookId));
    } catch (error) {
      toast.error("笔记加载失败", { description: String(error) });
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    setLoading(true);
    void load();
    const listener = (event: Event) => {
      if ((event as CustomEvent).detail?.bookId === bookId) void load();
    };
    window.addEventListener(NOTES_CHANGED_EVENT, listener);
    return () => window.removeEventListener(NOTES_CHANGED_EVENT, listener);
  }, [bookId, load]);

  const fallbackTocNodes = useMemo<MobileTocTreeNode[]>(() => {
    if (tocNodes?.length) return tocNodes;
    if (tocItems.length) {
      return tocItems.map((item, idx) => ({
        id: item.cfi || `${item.tag}-${idx}`,
        text: item.tag,
        href: item.cfi ?? undefined,
        level: item.depth ?? 0,
        children: [],
      }));
    }
    const chapters = [
      ...new Set(notes.map((note) => note.locationTag).filter((value): value is string => Boolean(value))),
    ];
    return chapters.map((text) => ({ id: text, text, level: 0, children: [] }));
  }, [notes, tocItems, tocNodes]);

  const allowedChapters = useMemo(() => {
    if (!chapter) return null;
    const node = findNodeByText(fallbackTocNodes, chapter);
    if (!node) return new Set([chapter]);
    return new Set(collectSubtreeLabels(node));
  }, [chapter, fallbackTocNodes]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return notes
      .filter((note) => !starredOnly || note.starred)
      .filter((note) => !allowedChapters || (note.locationTag ? allowedChapters.has(note.locationTag) : false))
      .filter(
        (note) =>
          !normalized || `${note.title} ${note.content} ${note.locationTag ?? ""}`.toLowerCase().includes(normalized),
      )
      .sort((a, b) => {
        const direction = sort.endsWith("desc") ? -1 : 1;
        if (sort.startsWith("time")) return (a.createdAt - b.createdAt) * direction;
        return (
          ((a.locationBlock ?? Number.MAX_SAFE_INTEGER) - (b.locationBlock ?? Number.MAX_SAFE_INTEGER)) * direction
        );
      });
  }, [allowedChapters, notes, query, sort, starredOnly]);

  const commit = useCallback(
    async ({ toPreview = false }: { toPreview?: boolean } = {}) => {
      if (!detail) return null;
      try {
        if (shouldDiscardMobileNote(detail.title, detail.content)) {
          if (detail.note) {
            await deleteNote(detail.note.id);
            toast.info("空白笔记已自动清除");
          }
          setDetail(null);
          await load();
          return null;
        }
        if (detail.note && !isDraftDirty(detail)) {
          if (toPreview) setMode("preview");
          else setDetail(null);
          return detail.note;
        }
        const payload = {
          title: detail.title.trim() || "未命名笔记",
          content: detail.content,
          locationTag: detail.locationTag,
          locationCfi: detail.locationCfi,
          locationBlock: detail.locationBlock,
        };
        const saved = detail.note
          ? await updateNote(detail.note.id, payload)
          : await createNote({ bookId, ...payload });
        await load();
        toast.success("笔记已保存");
        if (toPreview) {
          setDetail(toDraft(saved));
          setMode("preview");
        } else {
          setDetail(null);
        }
        return saved;
      } catch (error) {
        toast.error("笔记保存失败", { description: String(error) });
        return null;
      }
    },
    [bookId, detail, load],
  );

  useEffect(() => {
    if (!detail) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.READER_AUX + 20, async () => {
      if (mode === "edit") {
        await commit({ toPreview: false });
      } else {
        setDetail(null);
      }
      return true;
    });
  }, [commit, detail, mode]);

  const openNote = (note: Note) => {
    setDetail(toDraft(note));
    setMode(note.content.trim() || note.title.trim() ? "preview" : "edit");
  };

  const createNew = () => {
    const tag = currentLocation?.tag ?? null;
    const cfi = currentLocation?.cfi ?? null;
    const block = currentLocation?.block ?? null;
    setDetail({
      note: null,
      title: "",
      content: "",
      locationTag: tag,
      locationCfi: cfi,
      locationBlock: block,
      initialTitle: "",
      initialContent: "",
      initialLocationTag: tag,
      initialLocationCfi: cfi,
      initialLocationBlock: block,
    });
    setMode("edit");
  };

  const handleCancelEdit = () => {
    if (!detail) return;
    if (!detail.note || shouldDiscardMobileNote(detail.initialTitle, detail.initialContent)) {
      setDetail(null);
      return;
    }
    setDetail(toDraft(detail.note));
    setMode("preview");
  };

  const toggleStar = async (note: Note) => {
    const nextStarred = !note.starred;
    const updated = await updateNote(note.id, { starred: nextStarred });
    setNotes((current) => current.map((item) => (item.id === note.id ? updated : item)));
    setDetail((current) => (current?.note?.id === note.id ? { ...current, note: updated } : current));
    if (nextStarred) {
      setBurstId(note.id);
      setTimeout(() => setBurstId(null), 560);
    }
  };

  const handleSelectLocation = async (node: MobileTocTreeNode | null) => {
    setLocationOpen(false);
    if (!detail) return;
    const matched = node
      ? tocItems.find((item) => item.tag === node.text || (node.href && item.cfi === node.href))
      : null;
    const nextTag = node ? node.text : null;
    const nextCfi = node ? (matched?.cfi ?? node.href ?? node.id ?? null) : null;
    const nextBlock = node ? (matched?.block ?? null) : null;

    if (mode === "preview" && detail.note) {
      try {
        const updated = await updateNote(detail.note.id, {
          locationTag: nextTag,
          locationCfi: nextCfi,
          locationBlock: nextBlock,
        });
        setDetail(toDraft(updated));
        setNotes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        toast.success(nextTag ? `已关联「${nextTag}」` : "已设为随记");
      } catch (error) {
        toast.error("更新章节标签失败", { description: String(error) });
      }
      return;
    }

    setDetail({
      ...detail,
      locationTag: nextTag,
      locationCfi: nextCfi,
      locationBlock: nextBlock,
    });
  };

  const handleDeleteNote = async () => {
    if (!detail?.note) return;
    try {
      await deleteNote(detail.note.id);
      setDeleteOpen(false);
      setDetail(null);
      await load();
      toast.success("笔记已删除");
    } catch (error) {
      toast.error("删除笔记失败", { description: String(error) });
    }
  };

  const sortShort = SORT_OPTIONS.find((option) => option.value === sort)?.short ?? "按位置 ↑";
  const summaryLabel = chapter
    ? `${chapter.length > 7 ? `${chapter.slice(0, 7)}…` : chapter} · ${sortShort}`
    : sortShort;

  if (detail) {
    const currentStarred = detail.note?.starred ?? false;
    return (
      <>
        <header className="m-subpage-top">
          {mode === "edit" ? (
            <>
              <button type="button" className="m-header-text-action" onClick={handleCancelEdit}>
                取消
              </button>
              <div className="m-subpage-title">{detail.note ? "编辑笔记" : "新建笔记"}</div>
              <button
                type="button"
                className="m-header-text-action"
                style={{ justifySelf: "end" }}
                onClick={() =>
                  void commit({
                    toPreview: Boolean(detail.note) || !shouldDiscardMobileNote(detail.title, detail.content),
                  })
                }
              >
                完成
              </button>
            </>
          ) : (
            <>
              <button type="button" className="m-reader-icon" onClick={() => setDetail(null)} aria-label="返回笔记列表">
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">笔记详情</div>
              <div style={{ justifySelf: "end", display: "inline-flex", alignItems: "center", gap: 4 }}>
                {detail.note ? (
                  <button
                    type="button"
                    className={`m-star-button${currentStarred ? " is-starred" : ""}${burstId === detail.note.id ? " is-burst" : ""}`}
                    onClick={() => void toggleStar(detail.note!)}
                    aria-label={currentStarred ? "取消星标" : "星标笔记"}
                  >
                    <Star size={19} />
                  </button>
                ) : null}
                <button type="button" className="m-header-text-action" onClick={() => setMode("edit")}>
                  编辑
                </button>
              </div>
            </>
          )}
        </header>

        <div className="m-scroll-host" style={{ flex: 1, minHeight: 0 }}>
          <div ref={scrollRef} className="m-aux-scroll m-note-detail">
            <div className="m-note-tag-row">
              <button
                type="button"
                className="m-note-source-pill"
                onClick={() => {
                  if (mode === "preview" && detail.note && detail.locationTag) {
                    onLocate(detail.note);
                  } else {
                    setLocationOpen(true);
                  }
                }}
              >
                <span>{detail.locationTag || "随记（不关联具体章节）"}</span>
                {mode === "preview" && detail.note && detail.locationTag ? <ArrowUpRight size={13} /> : null}
              </button>
              <button type="button" className="m-note-tag-edit-btn" onClick={() => setLocationOpen(true)}>
                改标签
              </button>
            </div>

            {mode === "edit" ? (
              <>
                <input
                  className="m-note-title-input"
                  value={detail.title}
                  onChange={(event) => setDetail({ ...detail, title: event.target.value })}
                  placeholder="笔记标题"
                  aria-label="笔记标题"
                />
                <MobileAutoResizeTextarea
                  value={detail.content}
                  onValueChange={(content) => setDetail({ ...detail, content })}
                  placeholder="支持 Markdown，写下此刻的想法…"
                  fullscreenTitle="笔记正文"
                  minHeight={240}
                  maxHeight={320}
                  textareaClassName="m-note-body-input"
                  ariaLabel="笔记正文"
                />
              </>
            ) : (
              <>
                <h2 className="m-note-detail-title">{detail.title || "未命名笔记"}</h2>
                {detail.note ? (
                  <div className="m-note-detail-time">更新于 {formatDateTime(detail.note.updatedAt)}</div>
                ) : null}
                <article className="m-note-markdown">
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
                    {detail.content || "暂无正文"}
                  </ReactMarkdown>
                </article>
                {detail.note ? (
                  <button type="button" className="m-note-delete-btn" onClick={() => setDeleteOpen(true)}>
                    <Trash2 size={15} />
                    删除笔记
                  </button>
                ) : null}
              </>
            )}
          </div>
          <MobileOverlayScrollbar scrollerRef={scrollRef} />
        </div>

        <MobileBottomSheet open={locationOpen} title="选择关联章节" onClose={() => setLocationOpen(false)}>
          <MobileSheetTocTree
            nodes={fallbackTocNodes}
            selectedValue={detail.locationTag}
            unselectedLabel="随记（不关联具体章节）"
            onSelect={(node) => void handleSelectLocation(node)}
          />
        </MobileBottomSheet>

        <MobileBottomSheet open={deleteOpen} title="删除笔记" onClose={() => setDeleteOpen(false)}>
          <p className="m-muted-copy">确定要删除「{detail.title || "未命名笔记"}」吗？此操作不可撤销。</p>
          <div className="m-settings-btn-row">
            <button type="button" className="m-secondary-action" onClick={() => setDeleteOpen(false)}>
              取消
            </button>
            <button type="button" className="is-danger m-settings-action-btn" onClick={() => void handleDeleteNote()}>
              确认删除
            </button>
          </div>
        </MobileBottomSheet>
      </>
    );
  }

  return (
    <>
      {onClose ? (
        <header className="m-subpage-top">
          <button type="button" className="m-reader-icon" onClick={onClose} aria-label="返回阅读">
            <ChevronLeft size={22} />
          </button>
          <div className="m-subpage-title">{title || "本书笔记"}</div>
          <button
            type="button"
            className="m-reader-icon"
            style={{ justifySelf: "end" }}
            onClick={createNew}
            aria-label="新建笔记"
          >
            <Plus size={20} />
          </button>
        </header>
      ) : null}

      <div className="m-toolbar-panel">
        <label className="m-search-field">
          <Search size={16} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索笔记标题、内容或章节"
            aria-label="搜索笔记标题、内容或章节"
          />
          {query ? (
            <button type="button" className="m-clear-input-btn" onClick={() => setQuery("")} aria-label="清空搜索">
              <X size={13} />
            </button>
          ) : null}
        </label>
        <div className="m-filter-row">
          <div className="m-filter-left">
            <button
              type="button"
              className={`m-filter-pill${!starredOnly ? " is-active" : ""}`}
              onClick={() => setStarredOnly(false)}
            >
              全部 ({notes.length})
            </button>
            <button
              type="button"
              className={`m-filter-pill${starredOnly ? " is-active" : ""}`}
              onClick={() => setStarredOnly(true)}
            >
              ★ 已星标 ({notes.filter((note) => note.starred).length})
            </button>
          </div>
          <button type="button" className="m-sort-pill" onClick={() => setFilterOpen(true)}>
            <span>{summaryLabel}</span>
            <ChevronDown size={13} />
          </button>
        </div>
      </div>

      <div className="m-scroll-host" style={{ flex: 1, minHeight: 0 }}>
        <div ref={scrollRef} className="m-aux-scroll">
          {loading ? (
            <div className="m-loading">
              <MobileSageLoader label="正在读取笔记…" />
            </div>
          ) : null}
          {!loading && filtered.length === 0 ? (
            <div className="m-empty-state">{starredOnly ? "暂无星标笔记" : "当前筛选条件下暂无笔记"}</div>
          ) : null}
          <div className="m-note-list">
            {filtered.map((note) => (
              <article key={note.id} className="m-note-card">
                <div className="m-note-card-head">
                  <span>{note.locationTag || "随记"}</span>
                  <button
                    type="button"
                    className={`m-star-button${note.starred ? " is-starred" : ""}${burstId === note.id ? " is-burst" : ""}`}
                    onClick={() => void toggleStar(note)}
                    aria-label={note.starred ? "取消星标" : "星标笔记"}
                  >
                    <Star size={16} />
                  </button>
                </div>
                <button type="button" className="m-note-open" onClick={() => openNote(note)}>
                  <strong>{note.title || "未命名笔记"}</strong>
                  <span>{note.content || "空白笔记"}</span>
                  <time>{formatDateTime(note.updatedAt)}</time>
                </button>
              </article>
            ))}
          </div>
        </div>
        <MobileOverlayScrollbar scrollerRef={scrollRef} />
      </div>

      <MobileBottomSheet open={filterOpen} title="笔记排序与筛选" onClose={() => setFilterOpen(false)}>
        <div className="m-reader-settings">
          <section>
            <h3>排序方式</h3>
            <div className="m-option-list">
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`m-option-row${sort === option.value ? " is-active" : ""}`}
                  onClick={() => setSort(option.value)}
                >
                  <span className="m-option-copy">
                    <strong>{option.label}</strong>
                  </span>
                  {sort === option.value ? <Check size={17} /> : null}
                </button>
              ))}
            </div>
          </section>
          <section>
            <h3>章节筛选</h3>
            <MobileSheetTocTree
              nodes={fallbackTocNodes}
              selectedValue={chapter}
              unselectedLabel="全部章节"
              onSelect={(node) => {
                setChapter(node ? node.text : null);
                setFilterOpen(false);
              }}
            />
          </section>
        </div>
      </MobileBottomSheet>
    </>
  );
}
