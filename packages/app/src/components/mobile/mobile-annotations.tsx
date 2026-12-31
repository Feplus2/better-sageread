import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import { MobileBatchBar, useMobileBatchSelection } from "@/components/mobile/mobile-batch";
import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import type { MobileTocTreeNode } from "@/components/mobile/mobile-reader-utils";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { MobileSheetTocTree } from "@/components/mobile/mobile-toc";
import { deleteBookNote, getBookNotes } from "@/services/book-note-service";
import type { BookNote } from "@/types/book";
import { registerMobileBackHandler } from "@/utils/android-back";
import { Check, ChevronDown, ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const COLORS = [
  { id: "red", label: "红色", hex: "#ef7373" },
  { id: "yellow", label: "琥珀", hex: "#e5a93b" },
  { id: "green", label: "绿色", hex: "#52b788" },
  { id: "blue", label: "蓝色", hex: "#7c9bff" },
  { id: "violet", label: "紫色", hex: "#a78bfa" },
] as const;

const SORT_OPTIONS = [
  { value: "position-asc", label: "按位置 · 正序", short: "按位置 ↑" },
  { value: "position-desc", label: "按位置 · 倒序", short: "按位置 ↓" },
  { value: "time-asc", label: "按时间 · 正序", short: "按时间 ↑" },
  { value: "time-desc", label: "按时间 · 倒序", short: "按时间 ↓" },
] as const;

function comparePositions(a: string, b: string): number {
  const numsA = (a.match(/\d+/g) ?? []).map(Number);
  const numsB = (b.match(/\d+/g) ?? []).map(Number);
  const len = Math.max(numsA.length, numsB.length);
  for (let i = 0; i < len; i++) {
    const va = numsA[i];
    const vb = numsB[i];
    if (va === undefined) return -1;
    if (vb === undefined) return 1;
    if (va !== vb) return va - vb;
  }
  return a.localeCompare(b);
}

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

export default function MobileAnnotations({
  bookId,
  title,
  items,
  tocNodes,
  chapterFor,
  onLocate,
  onClose,
  onDeleted,
}: {
  bookId: string;
  title?: string;
  items?: BookNote[];
  tocNodes?: MobileTocTreeNode[];
  chapterFor?: (annotation: BookNote) => string | null;
  onLocate: (annotation: BookNote) => void;
  onClose?: () => void;
  onDeleted?: (ids: string[]) => void;
}) {
  const [annotations, setAnnotations] = useState<BookNote[]>(items ?? []);
  const [loading, setLoading] = useState(!items);
  const [color, setColor] = useState("all");
  const [chapter, setChapter] = useState<string | null>(null);
  const [sort, setSort] = useState<(typeof SORT_OPTIONS)[number]["value"]>("position-asc");
  const [filterOpen, setFilterOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const batch = useMobileBatchSelection();

  useEffect(() => {
    if (items) {
      setAnnotations(items);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void getBookNotes(bookId)
      .then((notes) => {
        if (!cancelled) setAnnotations(notes.filter((note) => note.type === "annotation" && !note.deletedAt));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, items]);

  useEffect(() => {
    if (!batch.active) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.OVERLAY, () => {
      batch.clear();
      return true;
    });
  }, [batch]);

  const fallbackTocNodes = useMemo<MobileTocTreeNode[]>(() => {
    if (tocNodes?.length) return tocNodes;
    const unique = [
      ...new Set(annotations.map((note) => chapterFor?.(note)).filter((value): value is string => Boolean(value))),
    ];
    return unique.map((text) => ({ id: text, text, level: 0, children: [] }));
  }, [annotations, chapterFor, tocNodes]);

  const allowedChapters = useMemo(() => {
    if (!chapter) return null;
    const node = findNodeByText(fallbackTocNodes, chapter);
    if (!node) return new Set([chapter]);
    return new Set(collectSubtreeLabels(node));
  }, [chapter, fallbackTocNodes]);

  const filtered = useMemo(
    () =>
      annotations
        .filter((note) => color === "all" || (note.color ?? "yellow") === color)
        .filter((note) => {
          if (!allowedChapters) return true;
          const label = chapterFor?.(note);
          return label ? allowedChapters.has(label) : false;
        })
        .sort((a, b) => {
          if (sort === "time-desc") return b.createdAt - a.createdAt;
          if (sort === "time-asc") return a.createdAt - b.createdAt;
          const cmp = comparePositions(a.cfi, b.cfi);
          return sort === "position-desc" ? -cmp : cmp;
        }),
    [allowedChapters, annotations, chapterFor, color, sort],
  );

  const sortShort = SORT_OPTIONS.find((option) => option.value === sort)?.short ?? "按位置 ↑";
  const allSelected = filtered.length > 0 && filtered.every((item) => batch.selectedIds.has(item.id));
  const summaryLabel = chapter
    ? `${chapter.length > 7 ? `${chapter.slice(0, 7)}…` : chapter} · ${sortShort}`
    : sortShort;

  const confirmDelete = async () => {
    const ids = [...batch.selectedIds];
    if (!ids.length || deleting) return;
    setDeleting(true);
    try {
      await Promise.all(ids.map((id) => deleteBookNote(id)));
      const deletedSet = new Set(ids);
      setAnnotations((current) => current.filter((item) => !deletedSet.has(item.id)));
      onDeleted?.(ids);
      batch.clear();
      setConfirmDeleteOpen(false);
      toast.success(`已删除 ${ids.length} 条标注`);
    } catch (error) {
      toast.error("删除标注失败", { description: String(error) });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      {onClose ? (
        <header className="m-subpage-top">
          {batch.active ? (
            <>
              <button type="button" className="m-header-text-action" onClick={batch.clear}>
                取消
              </button>
              <div className="m-subpage-title">已选 {batch.selectedIds.size} 项</div>
              <button
                type="button"
                className="m-header-text-action"
                style={{ justifySelf: "end" }}
                onClick={() => batch.toggleSelectAll(filtered.map((item) => item.id))}
              >
                {allSelected ? "取消全选" : "全选"}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="m-reader-icon" onClick={onClose} aria-label="返回阅读">
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">{title || "高亮与标注"}</div>
              <span className="m-subpage-spacer" />
            </>
          )}
        </header>
      ) : null}

      <div className="m-toolbar-panel">
        <div className="m-filter-row">
          <div className="m-filter-left">
            <button
              type="button"
              className={`m-filter-pill${color === "all" ? " is-active" : ""}`}
              onClick={() => setColor("all")}
            >
              全部
            </button>
            {COLORS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`m-color-filter${color === entry.id ? " is-active" : ""}`}
                style={{ "--dot-color": entry.hex } as React.CSSProperties}
                onClick={() => setColor(entry.id)}
                aria-label={entry.label}
              />
            ))}
          </div>
          <button type="button" className="m-sort-pill" onClick={() => setFilterOpen(true)}>
            <span>{summaryLabel}</span>
            <ChevronDown size={13} />
          </button>
        </div>
      </div>

      <div className="m-scroll-host" style={{ flex: 1, minHeight: 0 }}>
        <div ref={scrollRef} className="m-aux-scroll" style={batch.active ? { paddingBottom: 92 } : undefined}>
          {loading ? (
            <div className="m-loading">
              <MobileSageLoader label="正在读取高亮标注…" />
            </div>
          ) : null}
          {!loading && filtered.length === 0 ? (
            <div className="m-empty-state">当前内容暂无高亮标注，划选文字即可添加</div>
          ) : null}
          <div className="m-annotation-list">
            {filtered.map((annotation) => {
              const currentColor = COLORS.find((entry) => entry.id === annotation.color) ?? COLORS[1];
              const chapterLabel = chapterFor?.(annotation) || "当前作品";
              const timeLabel = new Intl.DateTimeFormat("zh-CN", {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              }).format(annotation.updatedAt);
              const selected = batch.selectedIds.has(annotation.id);

              return (
                <button
                  key={annotation.id}
                  type="button"
                  className="m-annotation-card"
                  {...batch.bindItem(annotation.id, () => onLocate(annotation))}
                >
                  <span className="m-annotation-color" style={{ background: currentColor.hex }} />
                  <div className="m-annot-card-row">
                    {batch.active ? (
                      <span className={`m-batch-check${selected ? " is-checked" : ""}`}>
                        {selected ? <Check size={13} /> : null}
                      </span>
                    ) : null}
                    <div className="m-annot-card-body">
                      <span className="m-annotation-quote">
                        “{annotation.text || annotation.context?.before || "文本标注"}”
                      </span>
                      {annotation.note ? <span className="m-annotation-note">{annotation.note}</span> : null}
                      <div className="m-annot-foot">
                        {chapterLabel} · {timeLabel}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        <MobileOverlayScrollbar scrollerRef={scrollRef} />
      </div>

      {batch.active ? (
        <MobileBatchBar
          count={batch.selectedIds.size}
          deleteLabel="删除标注"
          onClear={batch.clear}
          onDelete={() => setConfirmDeleteOpen(true)}
        />
      ) : null}

      <MobileBottomSheet open={filterOpen} title="标注排序与筛选" onClose={() => setFilterOpen(false)}>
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

      <MobileBottomSheet
        open={confirmDeleteOpen}
        title={`删除 ${batch.selectedIds.size} 条标注`}
        onClose={() => setConfirmDeleteOpen(false)}
      >
        <p className="m-muted-copy">删除后将从正文移除对应高亮与批注，此操作不可撤销。</p>
        <div className="m-settings-btn-row">
          <button type="button" className="m-secondary-action" onClick={() => setConfirmDeleteOpen(false)}>
            取消
          </button>
          <button
            type="button"
            className="is-danger m-settings-action-btn"
            disabled={deleting}
            onClick={() => void confirmDelete()}
          >
            {deleting ? "正在删除…" : "确认删除"}
          </button>
        </div>
      </MobileBottomSheet>
    </>
  );
}
