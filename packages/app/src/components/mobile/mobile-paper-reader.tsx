import MobileAI from "@/components/mobile/mobile-ai";
import MobileAnnotations from "@/components/mobile/mobile-annotations";
import { MOBILE_BACK_PRIORITY } from "@/components/mobile/mobile-back-stack";
import MobileConfetti from "@/components/mobile/mobile-confetti";
import MobileNotes from "@/components/mobile/mobile-notes";
import MobileOptionPickerSheet, { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import { buildMobilePaperToc, isMobileDocumentEnd } from "@/components/mobile/mobile-reader-utils";
import MobileToc from "@/components/mobile/mobile-toc";
import { type MobilePaperTint, useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import { parseAnchor } from "@/pages/paper-reader/paper-anchors";
import {
  type PaperFigureItem,
  type PaperViewMode,
  buildPaperViewMarkdown,
  cutPaperBlocks,
  extractPaperFigures,
} from "@/pages/paper-reader/paper-blocks";
import PaperReader, {
  type PaperPositionReport,
  type PaperReaderHandle,
  type PaperTranslationContext,
  type TocItem,
} from "@/pages/paper-reader/paper-reader";
import { usePaperAnnotations } from "@/pages/paper-reader/use-paper-annotations";
import { getBookStatus, updateBookStatus } from "@/services/book-service";
import { CURATED_FONTS } from "@/services/constants";
import { iframeService } from "@/services/iframe-service";
import { createNote } from "@/services/note-service";
import { registerPaperQuoteLocator } from "@/services/paper-locate-service";
import { getPaperSourceStatus } from "@/services/paper-service";
import {
  type PaperTranslatedMeta,
  type PaperTranslationFile,
  loadPaperTranslatedMeta,
  loadPaperTranslation,
} from "@/services/paper-translation-service";
import { buildPaperFontFamily, useAppSettingsStore } from "@/store/app-settings-store";
import { useChatDraftStore } from "@/store/chat-draft-store";
import { useLayoutStore } from "@/store/layout-store";
import type { BookNote } from "@/types/book";
import type { Note, NoteTocItem } from "@/types/note";
import { registerMobileBackHandler } from "@/utils/android-back";
import { appDataDir, join } from "@tauri-apps/api/path";
import { readFile, readTextFile } from "@tauri-apps/plugin-fs";
import {
  ChevronLeft,
  CornerUpLeft,
  Highlighter,
  Image as ImageIcon,
  Languages,
  List,
  NotebookPen,
  Sparkles,
  Table as TableIcon,
  Type,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const figureThumbCache = new Map<string, string>();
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

function MobileFigureCard({
  figure,
  index,
  paperDir,
  onClick,
}: {
  figure: PaperFigureItem;
  index: number;
  paperDir: string | null;
  onClick: () => void;
}) {
  const thumbSrc = figure.images.at(-1) ?? null;
  const cacheKey = paperDir && thumbSrc ? `${paperDir}/${thumbSrc}` : null;
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    cacheKey ? (figureThumbCache.get(cacheKey) ?? null) : null,
  );

  useEffect(() => {
    if (!cacheKey) {
      setThumbUrl(null);
      return;
    }
    const cached = figureThumbCache.get(cacheKey);
    if (cached) {
      setThumbUrl(cached);
      return;
    }
    let cancelled = false;
    readFile(cacheKey)
      .then((bytes) => {
        if (cancelled) return;
        const blobUrl = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer]));
        figureThumbCache.set(cacheKey, blobUrl);
        setThumbUrl(blobUrl);
      })
      .catch(() => {
        if (!cancelled) setThumbUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  const fallbackText = figure.images.length > 1 ? `无图注 · 共 ${figure.images.length} 张图` : "无图注 · 点击定位";
  return (
    <button type="button" onClick={onClick}>
      {thumbUrl ? (
        <img className="m-figure-thumb" src={thumbUrl} alt={figure.label || `图表 ${index + 1}`} />
      ) : figure.kind === "table" ? (
        <TableIcon size={20} />
      ) : (
        <ImageIcon size={20} />
      )}
      <strong>{figure.label || `图表 ${index + 1}`}</strong>
      <span>{figure.caption || fallbackText}</span>
    </button>
  );
}

export default function MobilePaperReader({ paperId, title }: { paperId: string; title: string }) {
  const { settings, setSettings } = useAppSettingsStore();
  const navigateToHome = useLayoutStore((state) => state.navigateToHome);
  const viewMode: PaperViewMode = settings.paperViewMode ?? "original";
  const [paperDir, setPaperDir] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [currentHeading, setCurrentHeading] = useState<{ id: string; text: string } | null>(null);
  const [translationFile, setTranslationFile] = useState<PaperTranslationFile | null>(null);
  const [translatedMeta, setTranslatedMeta] = useState<PaperTranslatedMeta | null>(null);
  const [panel, setPanel] = useState<"toc" | "notes" | "annotations" | "ai" | null>(null);
  const [tocTab, setTocTab] = useState<"chapters" | "figures">("chapters");
  const figuresScrollRef = useRef<HTMLDivElement>(null);
  const [barsVisible, setBarsVisible] = useState(true);
  const [figuresOpen, setFiguresOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusAnnotationId, setFocusAnnotationId] = useState<string | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [positionPercent, setPositionPercent] = useState(0);
  const [replay, setReplay] = useState(0);
  const [returnPosition, setReturnPosition] = useState<{ headingId: string; fraction: number } | null>(null);
  const [internalJumpBack, setInternalJumpBack] = useState<{ available: boolean; fn: () => void }>({
    available: false,
    fn: () => {},
  });
  const paperTint = useMobileUiStore((state) => state.paperTint);
  const setPaperTint = useMobileUiStore((state) => state.setPaperTint);
  const quoteCount = useChatDraftStore((state) => (state.referencesByKey[`paper:${paperId}`] ?? EMPTY_REFS).length);
  const celebratedRef = useRef(false);
  const readerRef = useRef<PaperReaderHandle>(null);
  const positionRef = useRef<PaperPositionReport | null>(null);
  const savedPositionRef = useRef<{ headingId: string; fraction: number } | null>(null);
  const restoredRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const dwellSecondsRef = useRef(0);
  const lastSavedPositionKeyRef = useRef<string | null>(null);
  const annotationApi = usePaperAnnotations(paperId);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const dir = await join(await appDataDir(), "books", paperId);
        const content = await readTextFile(await join(dir, "paper.md"));
        if (cancelled) return;
        setPaperDir(dir);
        setMarkdown(content);
        const status = await getBookStatus(paperId);
        if (status?.location) {
          try {
            const parsed = JSON.parse(status.location);
            if (typeof parsed.headingId === "string" && typeof parsed.fraction === "number")
              savedPositionRef.current = parsed;
          } catch {}
        }
        await updateBookStatus(paperId, {
          status: "reading",
          startedAt: status?.startedAt ?? Date.now(),
          lastReadAt: Date.now(),
        });
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [paperId]);

  useEffect(() => {
    void Promise.all([
      loadPaperTranslation(paperId),
      loadPaperTranslatedMeta(paperId),
      getPaperSourceStatus(paperId).catch(() => null),
    ]).then(([file, meta, status]) => {
      const stale = status?.translationStale === true;
      setTranslationFile(stale ? null : file);
      setTranslatedMeta(stale ? null : meta);
    });
  }, [paperId]);

  const translationMap = useMemo(() => {
    if (!translationFile) return null;
    return new Map(
      Object.entries(translationFile.blocks)
        .filter(([key]) => /^\d+$/.test(key))
        .map(([key, block]) => [Number(key), block.text]),
    );
  }, [translationFile]);
  const footnoteMap = useMemo(() => {
    if (!translationFile) return null;
    return new Map(
      Object.entries(translationFile.blocks)
        .filter(([key]) => key.startsWith("fn:"))
        .map(([key, block]) => [key.slice(3), block.text]),
    );
  }, [translationFile]);
  const displayMarkdown = useMemo(() => {
    if (!markdown || viewMode === "original" || !translationMap) return markdown;
    return buildPaperViewMarkdown(markdown, translationMap, viewMode, footnoteMap ?? undefined);
  }, [footnoteMap, markdown, translationMap, viewMode]);
  const sourceBlocks = useMemo(() => (markdown ? cutPaperBlocks(markdown) : null), [markdown]);
  const translation = useMemo<PaperTranslationContext | null>(() => {
    if (!translationFile) return null;
    const texts = new Map<number, string>();
    const alignments = new Map<number, NonNullable<PaperTranslationFile["blocks"][string]["align"]>>();
    const wordAlignments = new Map<number, NonNullable<PaperTranslationFile["blocks"][string]["alignW"]>>();
    for (const [key, block] of Object.entries(translationFile.blocks)) {
      if (!/^\d+$/.test(key)) continue;
      const index = Number(key);
      texts.set(index, block.text);
      if (block.align?.length) alignments.set(index, block.align);
      if (block.alignW?.length) wordAlignments.set(index, block.alignW);
    }
    return { texts, alignments, wordAlignments };
  }, [translationFile]);
  const figures = useMemo(() => (markdown ? extractPaperFigures(markdown) : []), [markdown]);
  const tocNodes = useMemo(() => buildMobilePaperToc(toc), [toc]);
  const noteTocItems = useMemo<NoteTocItem[]>(() => {
    const minLevel = toc.length ? Math.min(...toc.map((item) => item.level)) : 1;
    return toc.map((item, index) => ({
      tag: item.text,
      cfi: item.id,
      block: index,
      depth: Math.max(0, item.level - minLevel),
    }));
  }, [toc]);

  const persistPosition = useCallback(async () => {
    const position = positionRef.current;
    if (!position) return;
    await updateBookStatus(paperId, {
      status: "reading",
      progressCurrent: Math.round(position.charOffset),
      progressTotal: Math.max(1, Math.round(position.docLength)),
      location: JSON.stringify({
        v: 1,
        headingId: position.headingId,
        fraction: position.sectionFraction,
        charOffset: Math.round(position.charOffset),
      }),
      lastReadAt: Date.now(),
      dwellSeconds: Math.floor(dwellSecondsRef.current),
    })
      .then(() => {
        const key = `${position.headingId}:${Math.round(position.charOffset)}`;
        if (lastSavedPositionKeyRef.current !== key) {
          lastSavedPositionKeyRef.current = key;
          dwellSecondsRef.current = 0;
        }
      })
      .catch(() => {});
  }, [paperId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") dwellSecondsRef.current += 1;
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(
    () => () => {
      if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
      void persistPosition();
    },
    [persistPosition],
  );

  useEffect(() => {
    if (restoredRef.current || !markdown || !savedPositionRef.current) return;
    restoredRef.current = true;
    const timer = setTimeout(() => {
      const saved = savedPositionRef.current;
      if (saved) readerRef.current?.scrollToPosition(saved.headingId, saved.fraction);
    }, 120);
    return () => clearTimeout(timer);
  }, [markdown]);

  useEffect(
    () =>
      registerPaperQuoteLocator(paperId, (quote) => {
        const found = readerRef.current?.scrollToQuote(quote) ?? false;
        if (!found) toast.info("未能定位到引用原文");
        return Boolean(found);
      }),
    [paperId],
  );

  useEffect(() => {
    if (!panel) return;
    return registerMobileBackHandler(MOBILE_BACK_PRIORITY.READER_AUX, () => {
      setPanel(null);
      return true;
    });
  }, [panel]);

  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent).detail?.bookId === paperId) setPanel("ai");
    };
    window.addEventListener("mobile-open-ai-panel", listener);
    return () => window.removeEventListener("mobile-open-ai-panel", listener);
  }, [paperId]);

  const closePanel = () => setPanel(null);
  const locateNote = (note: Note) => {
    closePanel();
    if (note.locationCfi && readerRef.current?.scrollToHeading(note.locationCfi)) return;
    const hit = toc.find((item) => item.text === note.locationTag);
    if (hit && readerRef.current?.scrollToHeading(hit.id)) return;
    toast.info("未能定位到笔记位置");
  };
  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent).detail?.bookId === paperId) setPanel("ai");
    };
    window.addEventListener("mobile-open-ai-panel", listener);
    return () => window.removeEventListener("mobile-open-ai-panel", listener);
  }, [paperId]);

  useEffect(() => {
    if (atEnd && !celebratedRef.current) {
      celebratedRef.current = true;
      toast.success("🎉 恭喜读完本篇论文！");
    }
  }, [atEnd]);

  const chapterFor = useCallback(
    (annotation: BookNote) => {
      const blockIndex = parseAnchor(annotation.cfi)?.segments[0]?.b;
      if (blockIndex === undefined || !sourceBlocks) return null;
      const heading = sourceBlocks
        .slice(0, blockIndex + 1)
        .reverse()
        .find((block) => /^h[1-6]$/.test(block.kind));
      return heading ? (toc.find((item) => item.text === heading.sourceText)?.text ?? heading.sourceText) : "正文开篇";
    },
    [sourceBlocks, toc],
  );
  const jumpFigure = (figure: PaperFigureItem) => {
    const position = positionRef.current;
    if (position) setReturnPosition({ headingId: position.headingId, fraction: position.sectionFraction });
    setFiguresOpen(false);
    setPanel(null);
    if (figure.images.length && readerRef.current?.scrollToImage(figure.images[0])) return;
    if (figure.quote && readerRef.current?.scrollToQuote(figure.quote)) return;
    toast.info("未能在正文中定位该图表");
  };
  const setMode = (mode: PaperViewMode) => {
    if (mode !== "original" && !translationMap) {
      toast.info("本文尚无可用的平行译本");
      return;
    }
    setSettings({ ...settings, paperViewMode: mode });
  };
  const panelTitle =
    panel === "toc"
      ? "论文目录"
      : panel === "notes"
        ? "论文笔记"
        : panel === "annotations"
          ? "高亮与标注"
          : "论文 AI 助手";

  const currentFontId =
    MOBILE_FONTS.find(
      (font) =>
        font.serif === settings.globalViewSettings.serifFont && font.cjk === settings.globalViewSettings.defaultCJKFont,
    )?.id ?? "system";
  const showReturn = Boolean(returnPosition || internalJumpBack.available);

  return (
    <div className="m-paper-reader" data-paper={paperTint}>
      <div className="m-reader-progress-line">
        <i style={{ width: `${positionPercent}%` }} />
      </div>
      <header className={`m-paper-topbar is-floating${barsVisible ? "" : " is-hidden"}`}>
        <button type="button" className="m-reader-icon" onClick={navigateToHome} aria-label="返回">
          <ChevronLeft size={22} />
        </button>
        <div className="m-reader-title">{currentHeading?.text || title}</div>
        {figures.length > 0 ? (
          <button
            type="button"
            className="m-reader-icon"
            onClick={() => setFiguresOpen(true)}
            aria-label="快速跳转图表"
          >
            <ImageIcon size={19} />
          </button>
        ) : (
          <span className="m-subpage-spacer" />
        )}
        <button type="button" className="m-reader-icon" onClick={() => setLanguageOpen(true)} aria-label="阅读翻译">
          <Languages size={19} />
        </button>
      </header>

      <div
        className="m-paper-body"
        onScrollCapture={(event) => {
          const target = event.target as HTMLElement;
          setAtEnd(isMobileDocumentEnd(target.scrollTop, target.clientHeight, target.scrollHeight, 12));
        }}
        onClick={(event) => {
          const target = event.target;
          if (target instanceof Element && target.closest("a, button, img, input, textarea, [role='button']")) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          if (document.querySelector(".m-selection-pill")) return;
          setBarsVisible((v) => !v);
        }}
      >
        {error ? <div className="m-error-card">论文读取失败：{error}</div> : null}
        {!error && (markdown === null || paperDir === null) ? <div className="m-loading">正在打开论文…</div> : null}
        {!error && markdown !== null && paperDir !== null ? (
          <PaperReader
            ref={readerRef}
            paperId={paperId}
            paperIdForMobile={paperId}
            paperDir={paperDir}
            markdown={displayMarkdown ?? markdown}
            onActiveHeadingChange={setCurrentHeading}
            onPositionChange={(position) => {
              positionRef.current = position;
              setPositionPercent(
                position.docLength ? Math.min(100, (position.charOffset / position.docLength) * 100) : 0,
              );
              if (saveTimerRef.current !== null) return;
              saveTimerRef.current = window.setTimeout(() => {
                saveTimerRef.current = null;
                void persistPosition();
              }, 5000);
            }}
            onTocChange={setToc}
            fontSize={settings.globalViewSettings.defaultFontSize}
            lineHeight={settings.globalViewSettings.lineHeight || 1.85}
            fontFamily={buildPaperFontFamily(
              settings.globalViewSettings.serifFont,
              settings.globalViewSettings.defaultCJKFont,
            )}
            annotations={annotationApi.annotations}
            onCreateAnnotation={annotationApi.createAnnotation}
            onUpdateAnnotation={annotationApi.updateAnnotation}
            onDeleteAnnotation={annotationApi.deleteAnnotation}
            onJumpBackChange={(available, fn) => setInternalJumpBack({ available, fn })}
            onCreateQuickNote={(text) => {
              void createNote({
                bookId: paperId,
                title: "",
                content: `> ${text}\n\n`,
                locationTag: currentHeading?.text ?? null,
                locationCfi: currentHeading?.id ?? null,
              })
                .then(() => toast.success("已记入论文笔记"))
                .catch(() => toast.error("写入笔记失败"));
            }}
            onQuoteToChat={(text) => {
              setPanel("ai");
              setTimeout(() => iframeService.sendQuoteReferenceRequest(text, paperId), 80);
            }}
            onQuoteImageToChat={(image) => {
              setPanel("ai");
              setTimeout(() => iframeService.sendImageReferenceRequest(image, paperId), 80);
            }}
            focusAnnotationId={focusAnnotationId}
            onAnnotationFocused={() => setFocusAnnotationId(null)}
            viewMode={viewMode}
            translatedMeta={translatedMeta}
            translation={translation}
            sourceBlocks={sourceBlocks}
          />
        ) : null}
      </div>

      {showReturn ? (
        <button
          type="button"
          className="m-return-position"
          onClick={() => {
            if (returnPosition) {
              readerRef.current?.scrollToPosition(returnPosition.headingId, returnPosition.fraction);
              setReturnPosition(null);
            } else {
              internalJumpBack.fn();
            }
          }}
        >
          <CornerUpLeft size={14} style={{ marginRight: 5 }} />
          返回原段落
        </button>
      ) : null}
      <MobileConfetti active={atEnd} workId={paperId} replayKey={replay} />
      {atEnd ? (
        <button
          type="button"
          className="m-completion-replay"
          style={showReturn ? { bottom: "calc(132px + var(--m-safe-bottom))" } : undefined}
          onClick={() => setReplay((value) => value + 1)}
        >
          🎉 已读完本篇论文 · 撒花庆祝
        </button>
      ) : null}

      <nav
        className={`m-paper-bottom m-reader-bar m-reader-bar-bottom m-v3-reader-bottom${barsVisible ? " is-visible" : " is-hidden"}`}
        aria-label="论文工具栏"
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
            aria-label="论文 AI 助手"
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
      </nav>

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
              tocTab === "figures" ? (
                <div className="m-scroll-host">
                  <div ref={figuresScrollRef} className="m-aux-scroll">
                    <div className="m-note-filters" style={{ marginBottom: 10 }}>
                      <button type="button" className="m-filter-pill" onClick={() => setTocTab("chapters")}>
                        章节结构
                      </button>
                      <button type="button" className="is-active m-filter-pill" onClick={() => setTocTab("figures")}>
                        文中图表 ({figures.length})
                      </button>
                    </div>
                    {figures.length ? (
                      <div className="m-figure-grid">
                        {figures.map((figure, index) => (
                          <MobileFigureCard
                            key={`${figure.label}-${index}`}
                            figure={figure}
                            index={index}
                            paperDir={paperDir}
                            onClick={() => jumpFigure(figure)}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="m-empty-state">本文没有提取到图表。</div>
                    )}
                  </div>
                  <MobileOverlayScrollbar scrollerRef={figuresScrollRef} />
                </div>
              ) : (
                <MobileToc
                  nodes={tocNodes}
                  activeId={currentHeading?.id}
                  topContent={
                    <div className="m-note-filters" style={{ marginBottom: 10 }}>
                      <button type="button" className="is-active m-filter-pill" onClick={() => setTocTab("chapters")}>
                        章节结构
                      </button>
                      <button type="button" className="m-filter-pill" onClick={() => setTocTab("figures")}>
                        文中图表 ({figures.length})
                      </button>
                    </div>
                  }
                  onSelect={(node) => {
                    readerRef.current?.scrollToHeading(node.id);
                    closePanel();
                  }}
                />
              )
            ) : null}
            {panel === "notes" ? (
              <MobileNotes
                bookId={paperId}
                title={panelTitle}
                currentLocation={
                  currentHeading
                    ? {
                        tag: currentHeading.text,
                        cfi: currentHeading.id,
                        block: toc.findIndex((item) => item.id === currentHeading.id),
                      }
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
                bookId={paperId}
                title={panelTitle}
                items={annotationApi.annotations}
                tocNodes={tocNodes}
                chapterFor={chapterFor}
                onLocate={(annotation) => {
                  closePanel();
                  setFocusAnnotationId(annotation.id);
                }}
                onClose={closePanel}
                onDeleted={(ids) => {
                  for (const id of ids) void annotationApi.deleteAnnotation(id);
                }}
              />
            ) : null}
            {panel === "ai" ? <MobileAI scope="paper" bookId={paperId} title={title} onClose={closePanel} /> : null}
          </div>
        </div>
      ) : null}

      <MobileBottomSheet open={figuresOpen} title="快速跳转图表" onClose={() => setFiguresOpen(false)}>
        {figures.length ? (
          <div className="m-figure-grid">
            {figures.map((figure, index) => (
              <MobileFigureCard
                key={`${figure.label}-${index}`}
                figure={figure}
                index={index}
                paperDir={paperDir}
                onClick={() => jumpFigure(figure)}
              />
            ))}
          </div>
        ) : (
          <div className="m-empty-state">本文没有提取到图表。</div>
        )}
      </MobileBottomSheet>
      <MobileOptionPickerSheet
        open={languageOpen}
        title="阅读翻译"
        value={viewMode}
        onChange={setMode}
        onClose={() => setLanguageOpen(false)}
        options={[
          { value: "original" as const, label: "原文" },
          {
            value: "bilingual" as const,
            label: "逐段对照",
            description: translationMap ? "逐段显示原文与译文" : "本文尚无译本",
            disabled: !translationMap,
          },
          {
            value: "translated" as const,
            label: "译文",
            description: translationMap ? "只显示译文" : "本文尚无译本",
            disabled: !translationMap,
          },
        ]}
      />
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
                disabled={settings.globalViewSettings.defaultFontSize <= 12}
                onClick={() =>
                  setSettings({
                    ...settings,
                    globalViewSettings: {
                      ...settings.globalViewSettings,
                      defaultFontSize: Math.max(12, settings.globalViewSettings.defaultFontSize - 1),
                    },
                  })
                }
              >
                −
              </button>
              <output>{settings.globalViewSettings.defaultFontSize}px</output>
              <button
                type="button"
                aria-label="增大字号"
                disabled={settings.globalViewSettings.defaultFontSize >= 28}
                onClick={() =>
                  setSettings({
                    ...settings,
                    globalViewSettings: {
                      ...settings.globalViewSettings,
                      defaultFontSize: Math.min(28, settings.globalViewSettings.defaultFontSize + 1),
                    },
                  })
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
                  className={`m-choice-pill${Math.abs((settings.globalViewSettings.lineHeight ?? 1.85) - option.value) < 0.08 ? " is-active" : ""}`}
                  onClick={() =>
                    setSettings({
                      ...settings,
                      globalViewSettings: {
                        ...settings.globalViewSettings,
                        lineHeight: option.value,
                      },
                    })
                  }
                >
                  {option.label}
                </button>
              ))}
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
                    setSettings({
                      ...settings,
                      globalViewSettings: {
                        ...settings.globalViewSettings,
                        serifFont: font.serif,
                        sansSerifFont: font.sansSerif,
                        defaultCJKFont: font.cjk,
                      },
                    })
                  }
                >
                  {font.name}
                </button>
              ))}
            </div>
          </section>
        </div>
      </MobileBottomSheet>
    </div>
  );
}
