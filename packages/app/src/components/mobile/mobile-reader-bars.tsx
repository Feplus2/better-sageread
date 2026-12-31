import MobileAI from "@/components/mobile/mobile-ai";
import MobileAnnotations from "@/components/mobile/mobile-annotations";
import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import MobileConfetti from "@/components/mobile/mobile-confetti";
import MobileNotes from "@/components/mobile/mobile-notes";
import MobileOptionPickerSheet, { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import { type MobileTocTreeNode, shouldDismissReaderSelection } from "@/components/mobile/mobile-reader-utils";
import MobileToc from "@/components/mobile/mobile-toc";
import { type MobilePaperTint, useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import type { TOCItem } from "@/lib/document";
import { useOptionalReaderStoreApi, useReaderStore } from "@/pages/reader/components/reader-provider";
import { viewPagination } from "@/pages/reader/hooks/use-pagination";
import { listBookTranslationSectionIndexes } from "@/services/book-translation/book-translation-service";
import { CURATED_FONTS } from "@/services/constants";
import { enqueueBookTranslate } from "@/services/task-executors/book-translate";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { useChatDraftStore } from "@/store/chat-draft-store";
import { useLayoutStore } from "@/store/layout-store";
import { useThemeStore } from "@/store/theme-store";
import type { BookNote, BookViewModeType } from "@/types/book";
import type { Note, NoteTocItem } from "@/types/note";
import { registerMobileBackHandler } from "@/utils/android-back";
import { getMaxInlineSize } from "@/utils/config";
import { getStyles, resolveBookViewMode } from "@/utils/style";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Highlighter, Languages, List, NotebookPen, Sparkles, Type } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

type PanelKind = "toc" | "notes" | "annotations" | "ai" | null;
const MOBILE_FONTS = CURATED_FONTS.filter((font) => ["system", "comfortable", "classic", "elegant"].includes(font.id));
const LINE_HEIGHT_OPTIONS = [
  { value: 1.55, label: "紧凑" },
  { value: 1.85, label: "舒适" },
  { value: 2.15, label: "宽松" },
] as const;
const PAPER_TINT_OPTIONS: { value: MobilePaperTint; label: string }[] = [
  { value: "default", label: "跟随界面" },
  { value: "warm", label: "暖柔纸" },
  { value: "mist", label: "清雾灰" },
];
const EMPTY_REFS: { id: string }[] = [];

function convertToc(items: TOCItem[]): MobileTocTreeNode[] {
  return items.map((item) => ({
    id: item.href || String(item.id),
    text: item.label,
    href: item.href,
    level: 0,
    children: convertToc(item.subitems ?? []),
  }));
}

function flattenToc(items: TOCItem[], depth = 0): NoteTocItem[] {
  return items.flatMap((item) => [
    { tag: item.label, cfi: item.cfi ?? item.href ?? null, block: item.id ?? null, depth },
    ...flattenToc(item.subitems ?? [], depth + 1),
  ]);
}

export default function MobileReaderBars({ bookId }: { bookId: string }) {
  const [barsVisible, setBarsVisible] = useState(true);
  const [panel, setPanel] = useState<PanelKind>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [translationOpen, setTranslationOpen] = useState(false);
  const [translatedSectionCount, setTranslatedSectionCount] = useState(0);
  const [replay, setReplay] = useState(0);
  const celebratedRef = useRef(false);
  const navigateToHome = useLayoutStore((state) => state.navigateToHome);
  const { settings } = useAppSettingsStore();
  const paperTint = useMobileUiStore((state) => state.paperTint);
  const setPaperTint = useMobileUiStore((state) => state.setPaperTint);
  const isDarkMode = useThemeStore((state) => state.isDarkMode);
  const quoteCount = useChatDraftStore((state) => (state.referencesByKey[`reader:${bookId}`] ?? EMPTY_REFS).length);
  const bookData = useReaderStore((state) => state.bookData);
  const progress = useReaderStore((state) => state.progress);
  const view = useReaderStore((state) => state.view);
  const location = useReaderStore((state) => state.location);
  const readerStore = useOptionalReaderStoreApi();
  const queryClient = useQueryClient();
  const globalViewSettings = settings.globalViewSettings;
  const bookViewMode = resolveBookViewMode(globalViewSettings);

  const toc = bookData?.bookDoc?.toc ?? [];
  const tocNodes = useMemo(() => convertToc(toc), [toc]);
  const noteTocItems = useMemo(() => flattenToc(toc), [toc]);
  const fraction = progress?.spineTotal
    ? Math.max(0, Math.min(1, (progress.sectionIndex + (progress.sectionFraction ?? 0)) / progress.spineTotal))
    : 0;
  const atEnd = Boolean(
    progress &&
      progress.sectionIndex >= progress.spineTotal - 1 &&
      ((progress.sectionFraction ?? 0) >= 0.985 ||
        (progress.pageinfo && progress.pageinfo.total > 0 && progress.pageinfo.current + 1 >= progress.pageinfo.total)),
  );

  const closePanel = useCallback(() => {
    setPanel(null);
    setBarsVisible(true);
  }, []);

  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent).detail?.bookId === bookId) setPanel("ai");
    };
    window.addEventListener("mobile-open-ai-panel", listener);
    return () => window.removeEventListener("mobile-open-ai-panel", listener);
  }, [bookId]);

  useEffect(() => {
    if (!panel) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.READER_AUX, () => {
      closePanel();
      return true;
    });
  }, [closePanel, panel]);

  useEffect(
    () =>
      registerMobileBackHandler(MOBILE_BACK_PRIORITY.SELECTION, () => {
        const contents = view?.renderer.getContents() ?? [];
        const popupVisible = Boolean(document.querySelector(".selection-popup"));
        const hasSelection = contents.map((content) => {
          const selection = content.doc.getSelection();
          return Boolean(selection && !selection.isCollapsed);
        });
        const consumed = shouldDismissReaderSelection(popupVisible, hasSelection);
        if (!consumed) return false;
        for (const content of contents) content.doc.getSelection()?.removeAllRanges();
        view?.deselect();
        const renderer = view?.renderer as unknown as { dispatchEvent?: (event: Event) => void } | undefined;
        renderer?.dispatchEvent?.(new Event("scroll"));
        return true;
      }),
    [view],
  );

  useEffect(() => {
    void listBookTranslationSectionIndexes(bookId)
      .then((list) => setTranslatedSectionCount(list.length))
      .catch(() => {});
    const handler = (event: Event) => {
      if ((event as CustomEvent).detail?.bookId === bookId) {
        void listBookTranslationSectionIndexes(bookId)
          .then((list) => setTranslatedSectionCount(list.length))
          .catch(() => {});
      }
    };
    window.addEventListener("book-translation-updated", handler);
    return () => window.removeEventListener("book-translation-updated", handler);
  }, [bookId]);

  useEffect(() => {
    if (atEnd && !celebratedRef.current) {
      celebratedRef.current = true;
      toast.success(`🎉 恭喜读完《${bookData?.book?.title || "本书"}》！`);
    }
  }, [atEnd, bookData?.book?.title]);

  useEffect(() => {
    if (!view?.renderer) return;
    const tintBg =
      paperTint === "warm"
        ? isDarkMode
          ? "#171512"
          : "#F5F1E8"
        : paperTint === "mist"
          ? isDarkMode
            ? "#121616"
            : "#EEF2F3"
          : null;
    const base = getStyles(globalViewSettings);
    const extra = tintBg ? `\nhtml, body { background-color: ${tintBg} !important; }` : "";
    view.renderer.setStyles?.(`${base}${extra}`);
  }, [globalViewSettings, isDarkMode, paperTint, view]);

  useEffect(() => {
    if (!view) return;
    const listener = (event: MessageEvent) => {
      if (panel || settingsOpen || event.data?.type !== "iframe-single-click" || event.data?.bookId !== bookId) return;
      const contents = view.renderer.getContents() ?? [];
      const hasSel = contents.some((c) => {
        const s = c.doc.getSelection();
        return Boolean(s && !s.isCollapsed);
      });
      if (hasSel || document.querySelector(".m-selection-pill")) {
        for (const c of contents) c.doc.getSelection()?.removeAllRanges();
        view.deselect();
        const renderer = view.renderer as unknown as { dispatchEvent?: (e: Event) => void };
        renderer?.dispatchEvent?.(new Event("scroll"));
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const container = document.getElementById(`gridcell-${bookId}`);
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const localX =
        typeof event.data.clientX === "number" ? event.data.clientX : event.data.screenX - window.screenX - rect.left;
      const ratio = localX / rect.width;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (ratio < 0.22 || ratio > 0.78) {
        viewPagination(view, { ...globalViewSettings, disableClick: false }, ratio < 0.22 ? "left" : "right");
      } else {
        setBarsVisible((visible) => !visible);
      }
    };
    window.addEventListener("message", listener, true);
    return () => window.removeEventListener("message", listener, true);
  }, [bookId, globalViewSettings, panel, settingsOpen, view]);

  const updateViewSettings = useCallback(
    (updater: (current: typeof globalViewSettings) => typeof globalViewSettings) => {
      const { settings: current, setSettings: apply } = useAppSettingsStore.getState();
      const updated = updater(current.globalViewSettings);
      apply({ ...current, globalViewSettings: updated });
      view?.renderer.setStyles?.(getStyles(updated));
      return updated;
    },
    [view],
  );

  const changeFlow = (scrolled: boolean) => {
    const updated = updateViewSettings((current) => ({ ...current, scrolled }));
    if (!view?.renderer) return;
    view.renderer.setAttribute("flow", scrolled ? "scrolled" : "paginated");
    view.renderer.setAttribute("max-inline-size", `${getMaxInlineSize(updated)}px`);
    for (const content of view.renderer.getContents()) content.doc.getSelection()?.removeAllRanges();
  };

  const locateNote = (note: Note) => {
    if (!view) return;
    closePanel();
    if (note.locationCfi) {
      view.goTo(note.locationCfi);
      return;
    }
    const target = noteTocItems.find((item) => item.tag === note.locationTag);
    if (target?.cfi) view.goTo(target.cfi);
    else toast.info("未能定位到笔记位置");
  };

  const chapterFor = useCallback(
    (annotation: BookNote) => {
      if (view && annotation.cfi) {
        try {
          const resolved = view.resolveCFI(annotation.cfi);
          const prog = (
            view as unknown as { getProgressOf?: (index: number) => { tocItem?: { label?: string } } }
          ).getProgressOf?.(resolved.index);
          if (prog?.tocItem?.label) return prog.tocItem.label;
        } catch {}
      }
      const matches = noteTocItems.filter((item) => item.cfi && annotation.cfi.startsWith(item.cfi));
      return matches.sort((a, b) => (b.cfi?.length ?? 0) - (a.cfi?.length ?? 0))[0]?.tag ?? null;
    },
    [noteTocItems, view],
  );

  const locateAnnotation = async (annotation: BookNote) => {
    if (!view) return;
    closePanel();
    await Promise.resolve(view.goTo(annotation.cfi));
    window.setTimeout(() => {
      try {
        const resolved = view.resolveCFI(annotation.cfi);
        const targetContent =
          view.renderer.getContents().find((c) => c.index === resolved.index) ?? view.renderer.getContents()[0];
        if (!targetContent) return;
        const range = resolved.anchor(targetContent.doc);
        if (!range) return;
        const win = targetContent.doc.defaultView;
        const scrollX = win?.scrollX ?? 0;
        const scrollY = win?.scrollY ?? 0;
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        if (!rects.length) return;
        const nodes: HTMLDivElement[] = [];
        for (const r of rects) {
          const box = targetContent.doc.createElement("div");
          box.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:4px;pointer-events:none;z-index:9999;transition:opacity 180ms ease;background:color-mix(in srgb,var(--theme-primary-color,#b87a14) 24%,transparent);box-shadow:0 0 0 2.5px var(--theme-primary-color,#b87a14);opacity:1;`;
          void scrollX;
          void scrollY;
          targetContent.doc.body.appendChild(box);
          nodes.push(box);
        }
        window.setTimeout(
          () =>
            nodes.forEach((n) => {
              n.style.opacity = "0";
            }),
          200,
        );
        window.setTimeout(
          () =>
            nodes.forEach((n) => {
              n.style.opacity = "1";
            }),
          400,
        );
        window.setTimeout(
          () =>
            nodes.forEach((n) => {
              n.style.opacity = "0";
            }),
          680,
        );
        window.setTimeout(() => nodes.forEach((n) => n.remove()), 900);
      } catch {}
    }, 180);
  };

  const panelTitle =
    panel === "toc"
      ? "章节目录"
      : panel === "notes"
        ? bookData?.book?.title || "本书笔记"
        : panel === "annotations"
          ? "高亮与标注"
          : "AI 助手";
  const currentFontId =
    CURATED_FONTS.find(
      (font) =>
        font.serif === globalViewSettings.serifFont &&
        font.sansSerif === globalViewSettings.sansSerifFont &&
        font.cjk === globalViewSettings.defaultCJKFont,
    )?.id ?? "system";

  return (
    <>
      <div className="m-reader-progress-line">
        <i style={{ width: `${fraction * 100}%` }} />
      </div>
      <div className={`m-reader-bar m-reader-bar-top${barsVisible ? " is-visible" : " is-hidden"}`}>
        <button type="button" className="m-reader-icon" onClick={navigateToHome} aria-label="返回">
          <ChevronLeft size={22} />
        </button>
        <div className="m-reader-title">{progress?.sectionLabel || bookData?.book?.title || ""}</div>
        <button type="button" className="m-reader-icon" onClick={() => setTranslationOpen(true)} aria-label="阅读翻译">
          <Languages size={19} />
        </button>
      </div>

      <div
        className={`m-reader-bar m-reader-bar-bottom m-v3-reader-bottom${barsVisible ? " is-visible" : " is-hidden"}`}
      >
        <div className="m-reader-actions">
          <button type="button" className="m-reader-act" onClick={() => setPanel("toc")}>
            <List size={20} />
            <span>目录</span>
          </button>
          <button type="button" className="m-reader-act" onClick={() => setPanel("notes")}>
            <NotebookPen size={20} />
            <span>笔记</span>
          </button>
          <button
            type="button"
            className="m-reader-act m-reader-ai"
            onClick={() => setPanel("ai")}
            aria-label="本书 AI 助手"
          >
            <Sparkles size={21} />
            {quoteCount ? <span className="m-orb-badge">{quoteCount}</span> : null}
          </button>
          <button type="button" className="m-reader-act" onClick={() => setPanel("annotations")}>
            <Highlighter size={20} />
            <span>标注</span>
          </button>
          <button type="button" className="m-reader-act" onClick={() => setSettingsOpen(true)}>
            <Type size={20} />
            <span>排版</span>
          </button>
        </div>
      </div>

      <MobileConfetti active={atEnd} workId={bookId} replayKey={replay} />
      {atEnd ? (
        <button type="button" className="m-completion-replay" onClick={() => setReplay((value) => value + 1)}>
          🎉 已读完全书 · 撒花庆祝
        </button>
      ) : null}

      {panel ? (
        <div className="m-reader-panel">
          {panel === "toc" ? (
            <header className="m-subpage-top">
              <button type="button" className="m-reader-icon" onClick={closePanel} aria-label="返回阅读">
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">{panelTitle}</div>
              <span className="m-subpage-spacer" />
            </header>
          ) : null}
          <div className="m-subpage-body">
            {panel === "toc" ? (
              <MobileToc
                nodes={tocNodes}
                activeId={progress?.tocHref || progress?.sectionHref}
                onSelect={(node) => {
                  if (node.href) view?.goTo(node.href);
                  closePanel();
                }}
              />
            ) : null}
            {panel === "notes" ? (
              <MobileNotes
                bookId={bookId}
                title={panelTitle}
                currentLocation={
                  progress?.sectionLabel
                    ? { tag: progress.sectionLabel, cfi: location ?? null, block: progress.sectionId ?? null }
                    : null
                }
                tocItems={noteTocItems}
                tocNodes={tocNodes}
                onLocate={locateNote}
                onClose={closePanel}
              />
            ) : null}
            {panel === "annotations" ? (
              <MobileAnnotations
                bookId={bookId}
                title={panelTitle}
                tocNodes={tocNodes}
                chapterFor={chapterFor}
                onLocate={locateAnnotation}
                onClose={closePanel}
                onDeleted={(ids) => {
                  const deletedSet = new Set(ids);
                  const currentNotes = readerStore?.getState().config?.booknotes ?? [];
                  for (const ann of currentNotes) {
                    if (deletedSet.has(ann.id)) view?.addAnnotation(ann, true);
                  }
                  const updatedConfig = readerStore
                    ?.getState()
                    .updateBooknotes(currentNotes.filter((ann) => !deletedSet.has(ann.id)));
                  if (updatedConfig) void readerStore?.getState().saveConfig(updatedConfig);
                  void queryClient.invalidateQueries({ queryKey: ["annotations", bookId] });
                }}
              />
            ) : null}
            {panel === "ai" ? (
              <MobileAI scope="reader" bookId={bookId} title={bookData?.book?.title} onClose={closePanel} />
            ) : null}
          </div>
        </div>
      ) : null}

      <MobileBottomSheet open={settingsOpen} title="阅读排版" onClose={() => setSettingsOpen(false)}>
        <div className="m-reader-settings">
          <div className="m-font-stepper-row">
            <div>
              <h3>正文字号</h3>
              <span>仅调整阅读正文，界面字号请在设置中调整</span>
            </div>
            <div className="m-stepper">
              <button
                type="button"
                aria-label="减小字号"
                disabled={globalViewSettings.defaultFontSize <= 12}
                onClick={() =>
                  updateViewSettings((current) => ({
                    ...current,
                    defaultFontSize: Math.max(12, current.defaultFontSize - 1),
                  }))
                }
              >
                −
              </button>
              <output>{globalViewSettings.defaultFontSize}px</output>
              <button
                type="button"
                aria-label="增大字号"
                disabled={globalViewSettings.defaultFontSize >= 28}
                onClick={() =>
                  updateViewSettings((current) => ({
                    ...current,
                    defaultFontSize: Math.min(28, current.defaultFontSize + 1),
                  }))
                }
              >
                +
              </button>
            </div>
          </div>
          <section>
            <h3>行间距</h3>
            <div className="m-choice-pills">
              {LINE_HEIGHT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`m-choice-pill${Math.abs((globalViewSettings.lineHeight ?? 1.6) - option.value) < 0.08 ? " is-active" : ""}`}
                  onClick={() =>
                    updateViewSettings((current) => ({
                      ...current,
                      lineHeight: option.value,
                      overrideLayout: true,
                    }))
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </section>
          <section>
            <h3>翻页方式</h3>
            <div className="is-two m-choice-pills">
              <button
                type="button"
                className={`m-choice-pill${!globalViewSettings.scrolled ? " is-active" : ""}`}
                onClick={() => changeFlow(false)}
              >
                左右翻页
              </button>
              <button
                type="button"
                className={`m-choice-pill${globalViewSettings.scrolled ? " is-active" : ""}`}
                onClick={() => changeFlow(true)}
              >
                上下滚动
              </button>
            </div>
          </section>
          <section>
            <h3>纸面底色</h3>
            <div className="m-choice-pills">
              {PAPER_TINT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`m-choice-pill${paperTint === option.value ? " is-active" : ""}`}
                  onClick={() => setPaperTint(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </section>
          <section>
            <h3>字体</h3>
            <div className="is-two m-choice-pills">
              {MOBILE_FONTS.map((font) => (
                <button
                  key={font.id}
                  type="button"
                  className={`m-choice-pill${currentFontId === font.id ? " is-active" : ""}`}
                  onClick={() =>
                    updateViewSettings((current) => ({
                      ...current,
                      serifFont: font.serif,
                      sansSerifFont: font.sansSerif,
                      defaultCJKFont: font.cjk,
                    }))
                  }
                >
                  {font.name}
                </button>
              ))}
            </div>
          </section>
        </div>
      </MobileBottomSheet>
      <MobileOptionPickerSheet
        open={translationOpen}
        title="阅读翻译"
        value={bookViewMode}
        onChange={(mode: BookViewModeType) => {
          if (mode !== "original" && translatedSectionCount === 0) {
            toast.info("本书尚无译文，可点击下方开始翻译");
            return;
          }
          updateViewSettings((current) => ({
            ...current,
            bookViewMode: mode,
            translationEnabled: mode !== "original",
          }));
        }}
        onClose={() => setTranslationOpen(false)}
        options={[
          { value: "original" as BookViewModeType, label: "原文" },
          {
            value: "bilingual" as BookViewModeType,
            label: "逐段对照",
            description: translatedSectionCount > 0 ? `已译 ${translatedSectionCount} 章` : "尚无译本",
            disabled: translatedSectionCount === 0,
          },
          {
            value: "translated" as BookViewModeType,
            label: "译文",
            description: translatedSectionCount > 0 ? `已译 ${translatedSectionCount} 章` : "尚无译本",
            disabled: translatedSectionCount === 0,
          },
        ]}
        footer={
          <button
            type="button"
            className="m-settings-action-btn"
            style={{ marginTop: 10 }}
            onClick={() => {
              const title = bookData?.book?.title || "本书";
              const res = enqueueBookTranslate({ id: bookId, title, force: false });
              if (res.ok) toast.success("已加入翻译任务队列");
              else toast.info(res.reason || "翻译任务已在队列中");
              setTranslationOpen(false);
            }}
          >
            {translatedSectionCount > 0 ? "继续翻译剩余章节" : "翻译全书"}
          </button>
        }
      />
    </>
  );
}
