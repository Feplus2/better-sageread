import { ImageInteractions } from "@/components/media/image-interactions";
import { MotionSidebar, SidebarMotionPin, SidebarMotionProvider } from "@/components/motion/sidebar-motion";
import { PreviewPanel } from "@/components/preview/preview-panel";
import {
  type PaperFigureItem,
  type PaperViewMode,
  buildPaperViewMarkdown,
  cutPaperBlocks,
} from "@/pages/paper-reader/paper-blocks";
import PaperExportDialog from "@/pages/paper-reader/paper-export-dialog";
import PaperHeaderBar from "@/pages/paper-reader/paper-header-bar";
import { PaperNotepadPanel } from "@/pages/paper-reader/paper-notepad-panel";
import PaperReader, {
  type PaperPositionReport,
  type PaperReaderHandle,
  type PaperTranslationContext,
  type TocItem,
} from "@/pages/paper-reader/paper-reader";
import { PaperReferenceCard } from "@/pages/paper-reader/paper-reference-card";
import { usePaperAnnotations } from "@/pages/paper-reader/use-paper-annotations";
import { PaperChatPanel } from "@/pages/papers/paper-chat-panel";
import { getBookStatus, updateBookStatus } from "@/services/book-service";
import { iframeService } from "@/services/iframe-service";
import {
  type PaperAlignmentInfo,
  alignPaperTranslation,
  inspectPaperAlignment,
} from "@/services/paper-alignment-service";
import { registerPaperQuoteLocator } from "@/services/paper-locate-service";
import {
  type PaperReference,
  type ReferenceEnrichment,
  parseReferencesJson,
  serializeReferences,
} from "@/services/paper-reference-service";
import { getPaperSourceStatus } from "@/services/paper-service";
import {
  type PaperTranslatedMeta,
  type PaperTranslationFile,
  type TranslateProgress,
  loadPaperTranslatedMeta,
  loadPaperTranslation,
} from "@/services/paper-translation-service";
import { clearLiveReadingPosition } from "@/services/reading-position/live-position";
import { buildPaperFontFamily, useAppSettingsStore } from "@/store/app-settings-store";
import { isPaperQueuedOrRunning, useConvertProgressStore } from "@/store/convert-progress-store";
import { useLayoutStore } from "@/store/layout-store";
import { usePaperTaskStore } from "@/store/paper-task-store";
import { useTaskCenterStore } from "@/store/task-center-store";
import { useThemeStore } from "@/store/theme-store";
import type { Note, NoteLocation, NoteTocItem } from "@/types/note";
import { isMobilePlatform } from "@/utils/mobile";
import { conflictReasonText, paperConflicts } from "@/utils/paper-conflict";
import { appDataDir, join } from "@tauri-apps/api/path";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { ChevronLeft, List, NotebookPen, Sparkles } from "lucide-react";
import { Resizable } from "re-resizable";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

interface PaperReaderViewProps {
  paperId: string;
  title: string;
  /** P2 标签页休眠：为 true 时只卸载重型正文（PaperReader），顶栏/侧栏/聊天保活 */
  viewSleeping?: boolean;
}

/** 落库的论文阅读位置（book_status.location 的 JSON，v=1；打开论文时按它恢复精确位置） */
interface StoredPaperLocation {
  v: 1;
  /** 小节标题锚点（parsePaperSections / rehype-slug 的 id） */
  headingId: string;
  /** 小节内进度 0..1（恢复锚点，比 charOffset 更稳） */
  fraction: number;
  /** 正文字符偏移（观测/降级用；恢复以 headingId + fraction 为准） */
  charOffset?: number;
}

/**
 * 论文标签页视图（与书籍阅读区同款三段式）：
 * 左笔记/标注占位面板 | 中（PaperHeaderBar + PaperReader 正文）| 右论文助手。
 * 消费 swapSidebars（theme-store）：开启时左右面板互换，语义与书籍 reader-layout 一致
 * （手柄方向、间隙方向、排列顺序一并互换）。
 * 字号/字体直接消费 settings.globalViewSettings（与书籍阅读器联动，通用设置开箱即用）。
 * 正文从 {appDataDir}/books/{paperId}/paper.md 读取（appdata 已授权 plugin-fs）。
 */
function PaperReaderView({ paperId, title, viewSleeping = false }: PaperReaderViewProps) {
  // 订阅面收窄（2026-08-26 切 tab 墙根修配套）：三个保活实例常驻，整店订阅会把无关状态变化
  // （如设置弹层开合）放大成三次全树重渲；逐字段 selector 后，只有本视图真正消费的值变化才重渲
  const settings = useAppSettingsStore((s) => s.settings);
  const setSettings = useAppSettingsStore((s) => s.setSettings);
  const globalViewSettings = settings.globalViewSettings;
  // 论文显示模式（persist；旧持久化数据无此字段时回退原文）
  const viewMode: PaperViewMode = settings.paperViewMode ?? "original";
  // 侧边栏高度与书籍阅读区同一算法（reader-layout）：横向顶栏 36px / 纵向顶条 32px，另加 p-1 与余量
  // tabOrientation 必须 selector 订阅：整店订阅会被 activateTab 翻动（tabs/activeTabId 每次必变）
  // 拖出 React.memo，三个保活实例全量重 reconcile——切 tab ~2s 长任务的直接元凶
  const tabOrientation = useLayoutStore((s) => s.tabOrientation);
  const swapSidebars = useThemeStore((s) => s.swapSidebars);
  const sidebarHeightClass = tabOrientation === "vertical" ? "h-[calc(100dvh-44px)]" : "h-[calc(100dvh-48px)]";

  const [paperDir, setPaperDir] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 面板开关默认值与书籍阅读区一致：左侧笔记面板默认收起、右侧 AI 面板默认展开
  // 移动端 AI 是整页子页而非侧栏：默认收起，正文优先
  const [notesOpen, setNotesOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(!isMobilePlatform);
  const [mobilePanel, setMobilePanel] = useState<null | "toc">(null);
  const [currentHeading, setCurrentHeading] = useState<{ id: string; text: string } | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  // 本文内搜索（非对话内搜索）：状态在此，高亮/定位在 PaperReader，UI 在 PaperHeaderBar
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchCount, setSearchMatchCount] = useState(0);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  // 论文导出对话框（数据在本视图，入口在顶栏）
  const [exportOpen, setExportOpen] = useState(false);
  // P2 参考文献条目卡片：references.json 条目（无产物的旧论文为 null，条目不可点）+ 打开的卡片锚点
  const [references, setReferences] = useState<PaperReference[] | null>(null);
  // references.json 的包装形态（{version, source, count, references}），写回缓存时保留外层字段
  const [referencesWrapper, setReferencesWrapper] = useState<Record<string, any> | null>(null);
  const [refCard, setRefCard] = useState<{ refId: string; rect: DOMRect } | null>(null);
  const paperReaderRef = useRef<PaperReaderHandle>(null);
  // 落库阅读位置：打开论文后按 headingId + 小节内比例恢复（仅一次）
  const [storedLocation, setStoredLocation] = useState<StoredPaperLocation | null>(null);
  // 精确位置采集：最新上报值放 ref（滚动逐帧更新不触发本视图重渲，落库时读 ref）
  const positionReportRef = useRef<PaperPositionReport | null>(null);
  // 落库节流（5s）与逗留统计：位置不变累计活跃秒数、位置变化落库后清零（Rust 侧真进度判定用）
  const lastSavedPositionKeyRef = useRef<string | null>(null);
  const savePositionTimerRef = useRef<number | null>(null);
  const dwellSecondsRef = useRef(0);
  // T4：图片右键菜单宿主（正文容器）
  const paperContentHostRef = useRef<HTMLDivElement>(null);
  // 论文标注（book_notes 表复用）：CRUD 后 invalidate，下传给 PaperReader 与 PaperNotepadPanel
  const {
    annotations,
    createAnnotation,
    updateAnnotation,
    deleteAnnotation,
    toggleStar,
    deleteAnnotations,
    createAiAnnotations,
    clearAiAnnotations,
  } = usePaperAnnotations(paperId);
  // 侧栏点击标注 → PaperReader 滚动定位 + 闪烁（处理完回执清零）
  const [focusAnnotationId, setFocusAnnotationId] = useState<string | null>(null);

  // ─── 翻译：平行译本（translation-zh.json）+ 元数据译文 + 进度/取消 ───
  const [translationFile, setTranslationFile] = useState<PaperTranslationFile | null>(null);
  const [translationMap, setTranslationMap] = useState<ReadonlyMap<number, string> | null>(null);
  /** 脚注译文（fn:<id> 独立键拆分出 id → 译文；不占块序号） */
  const [footnoteTranslationMap, setFootnoteTranslationMap] = useState<ReadonlyMap<string, string> | null>(null);
  const [translatedMeta, setTranslatedMeta] = useState<PaperTranslatedMeta | null>(null);
  // 翻译任务态（P2-3 起翻译走 task-center 的 paper-translate 通道）：按 paperId 匹配本篇任务，
  // 页内进度读 readerTranslate 切片（通道执行器回写）；排队中也置忙、计数归零等执行器喂数
  const translateTask = useTaskCenterStore((s) => {
    for (const id of s.order) {
      const t = s.tasks[id];
      if (
        t &&
        t.channel === "paper-translate" &&
        t.targetId === paperId &&
        (t.status === "queued" || t.status === "running")
      ) {
        return t;
      }
    }
    return null;
  });
  const readerTranslate = usePaperTaskStore((s) => s.readerTranslate);
  const translating: TranslateProgress | null = translateTask
    ? {
        done: readerTranslate?.paperId === paperId ? readerTranslate.done : 0,
        total: readerTranslate?.paperId === paperId ? readerTranslate.total : 0,
      }
    : null;
  // ─── T2 句对齐：覆盖情况（下拉"重建句对齐"显隐）+ 计算中标志 ───
  const [alignInfo, setAlignInfo] = useState<PaperAlignmentInfo | null>(null);
  const [aligning, setAligning] = useState(false);

  // 加载译本与元数据译文（paperId 切换 / 翻译或对齐完成后重载）
  const reloadTranslation = useCallback(async () => {
    // 版本锚比对（Rust 侧算 paper.md hash，TS 不对整篇算 sha256）：
    // 重解析后译本 sourceHash 与当前 paper.md 不一致（或老译本未记录）→ 按未翻译处理，不显示旧译文；
    // 状态查询失败时 fail-open（保持旧行为，不额外隐藏译本）
    const [file, meta, status] = await Promise.all([
      loadPaperTranslation(paperId),
      loadPaperTranslatedMeta(paperId),
      getPaperSourceStatus(paperId).catch((error) => {
        console.warn("查询论文版本锚状态失败:", error);
        return null;
      }),
    ]);
    const stale = file !== null && status?.translationStale === true;
    if (stale) {
      console.info("论文重解析后旧译文已错配，按未翻译处理（可重新翻译）:", paperId);
    }
    const effectiveFile = stale ? null : file;
    setTranslationFile(effectiveFile);
    if (effectiveFile) {
      // 键域拆分：数字键 = 正文块译文；fn:<id> 键 = 脚注译文（独立键域，不进块序号地图）
      const blockMap = new Map<number, string>();
      const fnMap = new Map<string, string>();
      for (const [key, block] of Object.entries(effectiveFile.blocks)) {
        if (key.startsWith("fn:")) fnMap.set(key.slice(3), block.text);
        else if (/^\d+$/.test(key)) blockMap.set(Number(key), block.text);
      }
      setTranslationMap(blockMap);
      setFootnoteTranslationMap(fnMap.size > 0 ? fnMap : null);
    } else {
      setTranslationMap(null);
      setFootnoteTranslationMap(null);
    }
    setTranslatedMeta(stale ? null : meta);
  }, [paperId]);

  useEffect(() => {
    setTranslationFile(null);
    setTranslationMap(null);
    setFootnoteTranslationMap(null);
    setTranslatedMeta(null);
    reloadTranslation().catch((error) => console.warn("加载论文译本失败:", error));
    // 切换论文不再中止翻译：翻译是通道任务（右下角通道卡/页内卡均可取消），
    // 任务按 paperId 隔离匹配，换篇后旧篇任务继续在通道内执行
  }, [reloadTranslation]);

  // T2 句对齐覆盖情况：译本/原文就绪后异步核对（hash 比对），aligned < total 即"无对齐/陈旧"
  useEffect(() => {
    if (!markdown || !translationFile) {
      setAlignInfo(null);
      return;
    }
    let cancelled = false;
    inspectPaperAlignment(markdown, translationFile)
      .then((info) => {
        if (!cancelled) setAlignInfo(info);
      })
      .catch((error) => console.warn("检查句对齐状态失败:", error));
    return () => {
      cancelled = true;
    };
  }, [markdown, translationFile]);

  // T2/T3 传给阅读区的译文上下文（译文文本 + 句/词对齐表；无译本时为 null）
  const readerTranslation = useMemo<PaperTranslationContext | null>(() => {
    if (!translationFile) return null;
    const texts = new Map<number, string>();
    const alignments = new Map<number, NonNullable<PaperTranslationFile["blocks"][string]["align"]>>();
    const wordAlignments = new Map<number, NonNullable<PaperTranslationFile["blocks"][string]["alignW"]>>();
    for (const [index, block] of Object.entries(translationFile.blocks)) {
      if (index.startsWith("fn:")) continue; // 脚注译文走 footnoteTranslationMap，不进块序号对齐体系
      texts.set(Number(index), block.text);
      if (block.align && block.align.length > 0) alignments.set(Number(index), block.align);
      if (block.alignW && block.alignW.length > 0) wordAlignments.set(Number(index), block.alignW);
    }
    return { texts, alignments, wordAlignments };
  }, [translationFile]);

  // 原文切块表（中文划词标亮时取英文原文/上下文建英文锚点）
  const sourceBlocks = useMemo(() => (markdown ? cutPaperBlocks(markdown) : null), [markdown]);

  // T2/T3 对齐计算（幂等；force=true 两级全部重算）。翻译完成后自动调用（auto）或下拉手动触发（manual）
  const runAlignment = useCallback(
    async (force: boolean, trigger: "auto" | "manual") => {
      if (!markdown || aligning) return;
      setAligning(true);
      try {
        const result = await alignPaperTranslation({ paperId, markdown, force });
        if (result.reason === "no-vector-capability") {
          // 无嵌入能力：跳过对齐并明确提示（翻译本体不受影响）；手动触发时给配置引导
          toast.info(
            trigger === "manual"
              ? "未配置嵌入模型，无法计算对齐：请先在「设置 → 向量模型」中配置嵌入模型"
              : "未配置嵌入模型，句词对齐已跳过（翻译不受影响；配置后可在翻译菜单重建）",
          );
        } else if (result.status === "partial") {
          if (result.reason === "embed-failed") {
            toast.warning("嵌入服务调用失败，对齐未完成（请检查嵌入模型配置后重建）");
          } else {
            toast.warning(`句对齐部分完成：${result.computed + result.reused}/${result.total} 块已对齐，可稍后重建`);
          }
        } else if (result.computed > 0 || result.words.computed > 0) {
          toast.success(
            `对齐完成：句 新算 ${result.computed} 块（复用 ${result.reused}），词 新算 ${result.words.computed} 块（复用 ${result.words.reused}）`,
          );
        } else if (trigger === "manual") {
          toast.success("句词对齐已是最新，无需重建");
        }
        // 词级相位独立降级：句级成功但词级部分失败时追加提示（不影响句级结果）
        if (result.status !== "skipped" && result.words.status === "partial" && result.status !== "partial") {
          toast.warning("词对齐部分完成，可稍后在翻译菜单重建");
        }
      } catch (error) {
        console.error("论文对齐失败:", error);
        if (trigger === "manual") toast.error("对齐计算失败");
      } finally {
        setAligning(false);
      }
      await reloadTranslation();
    },
    [markdown, paperId, aligning, reloadTranslation],
  );

  const handleRebuildAlign = useCallback(() => {
    runAlignment(true, "manual").catch((error) => console.warn("重建对齐失败:", error));
  }, [runAlignment]);

  // 视图 markdown：原文直传；译文/对照模式用译本重建（块数量顺序与原文一致，锚点天然安全）
  const displayMarkdown = useMemo(() => {
    if (!markdown || viewMode === "original" || !translationMap) return markdown;
    return buildPaperViewMarkdown(
      markdown,
      translationMap,
      viewMode,
      footnoteTranslationMap ?? undefined,
      translationFile?.blocks,
    );
  }, [markdown, viewMode, translationMap, footnoteTranslationMap, translationFile]);

  const handleViewModeChange = useCallback(
    (mode: PaperViewMode) => {
      if (mode !== "original" && !translationMap) {
        toast.info("本文尚未翻译，请先在翻译菜单中点击「翻译本文」");
        return;
      }
      setSettings({ ...settings, paperViewMode: mode });
    },
    [translationMap, settings, setSettings],
  );

  const handleTranslate = useCallback(
    async (force: boolean) => {
      if (!markdown || translateTask) return;
      // H 批量冲突模型：同篇解析/翻译中 → 拒绝（入队口 conflictChecker 同口径兜底）
      const conflicts = paperConflicts(paperId, "translate");
      if (conflicts.length > 0) {
        toast.info(`该论文${conflictReasonText(conflicts)}，完成后再翻译`);
        return;
      }
      // P2-3：入统一翻译通道（执行器接管：translatePaper → readerTranslate 回写 → 句词对齐一条龙
      // → toast/徽标刷新）；同篇在队/在跑由队列幂等拒入
      const { enqueuePaperTranslate } = await import("@/services/task-executors/paper-translate");
      const res = enqueuePaperTranslate({ id: paperId, title, force, reader: true });
      if (!res.ok) toast.info(res.detail ?? "该论文已在翻译队列中");
    },
    [markdown, paperId, title, translateTask],
  );

  // 本篇翻译通道任务结算（成功/取消/失败）→ 重载译本与元数据译文
  // （页外批量/AI 翻译本篇完成时同样触发——译文即时可读，无需手动刷新）
  const prevTranslateTaskRef = useRef(translateTask);
  useEffect(() => {
    const prev = prevTranslateTaskRef.current;
    prevTranslateTaskRef.current = translateTask;
    if (prev && !translateTask) {
      reloadTranslation().catch((error) => console.warn("翻译收尾后重载译本失败:", error));
    }
  }, [translateTask, reloadTranslation]);

  const handleCancelTranslate = useCallback(() => {
    // 撤本篇的翻译通道任务（queued 直接撤，running 发 abort；已翻部分已落盘可续翻）
    const { tasks, cancelTask } = useTaskCenterStore.getState();
    for (const t of Object.values(tasks)) {
      if (
        t.channel === "paper-translate" &&
        t.targetId === paperId &&
        (t.status === "queued" || t.status === "running")
      ) {
        cancelTask(t.taskId);
      }
    }
  }, [paperId]);

  // 打开时若该篇正在解析队列（含重解析）→ 提示当前为旧版本（每次打开至多提示一次）
  useEffect(() => {
    if (isPaperQueuedOrRunning(paperId)) {
      toast.info("该论文正在重新解析，当前显示为旧版本");
    }
  }, [paperId]);

  // 重载触发器（重解析完成横幅的「重新加载」）：nonce 变化重跑加载
  const [reloadNonce, setReloadNonce] = useState(0);
  // 重解析完成标记（仅当本 tab 开着时由队列写入）：出顶部横幅而非自动刷新（避免打断阅读位置）
  const reparsedAt = useConvertProgressStore((s) => s.reparsedPapers[paperId] ?? null);
  const ackPaperReparsed = useConvertProgressStore((s) => s.ackPaperReparsed);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadNonce 是刻意的重载触发依赖
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setReferences(null);
      setRefCard(null);
      try {
        const base = await appDataDir();
        const dir = await join(base, "books", paperId);
        const content = await readTextFile(await join(dir, "paper.md"));
        if (cancelled) return;
        setPaperDir(dir);
        setMarkdown(content);
        // P2 参考文献条目（references.json，Papers_Converter 增量产物；无此文件的旧论文为 null，一切照旧）
        try {
          const refsRaw = await readTextFile(await join(dir, "references.json"));
          const refsDoc = parseReferencesJson(refsRaw);
          if (!cancelled) {
            setReferences(refsDoc?.entries ?? null);
            setReferencesWrapper(refsDoc?.wrapper ?? null);
          }
        } catch {
          if (!cancelled) {
            setReferences(null);
            setReferencesWrapper(null);
          }
        }
      } catch (error) {
        if (cancelled) return;
        console.error("打开论文失败:", error);
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [paperId, reloadNonce]);

  // New 判定：打开即已阅——unread 首次打开时标记 reading（startedAt 只填一次；lastReadAt 每次刷新）；
  // 同时解析落库阅读位置（location 是 JSON {v:1,headingId,fraction,charOffset}），供恢复精确位置
  useEffect(() => {
    (async () => {
      try {
        const status = await getBookStatus(paperId);
        const now = Date.now();
        if (!status || status.status === "unread") {
          await updateBookStatus(paperId, { status: "reading", startedAt: status?.startedAt ?? now, lastReadAt: now });
        } else {
          await updateBookStatus(paperId, { lastReadAt: now });
        }
        // 历史数据/书籍 CFI 格式的 location 不是 JSON：一律忽略（不恢复、不报错）
        if (status?.location) {
          try {
            const parsed = JSON.parse(status.location) as Partial<StoredPaperLocation> | null;
            if (parsed && typeof parsed.headingId === "string" && typeof parsed.fraction === "number") {
              setStoredLocation({
                v: 1,
                headingId: parsed.headingId,
                fraction: Math.min(1, Math.max(0, parsed.fraction)),
                charOffset: typeof parsed.charOffset === "number" ? parsed.charOffset : undefined,
              });
            }
          } catch {
            // 非 JSON location（旧版论文按纯 heading 文本存）→ 不恢复
          }
        }
      } catch (error) {
        console.warn("更新论文阅读状态失败:", error);
      }
    })();
  }, [paperId]);

  /**
   * 最新精确位置落库（节流 5s 调用 + 卸载立即调用）。
   * progressCurrent/Total 供文献库徽标显示"阅读中 x%"；location 存恢复锚点；
   * dwellSeconds 供 Rust 侧真进度判定（位置变化 + 逗留达阈值才 bump positionChangedAt）。
   */
  const persistPaperPosition = useCallback(async () => {
    const position = positionReportRef.current;
    if (!position) return;
    const dwellToSend = Math.floor(dwellSecondsRef.current);
    try {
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
        dwellSeconds: dwellToSend,
      });
      // 落库成功且位置已变：清零逗留重新累计（同书籍口径：保存的是"上一位置的累计逗留"）
      const key = `${position.headingId}:${Math.round(position.charOffset)}`;
      if (lastSavedPositionKeyRef.current !== key) {
        lastSavedPositionKeyRef.current = key;
        dwellSecondsRef.current = 0;
      }
    } catch (error) {
      console.error("保存论文阅读位置失败:", error);
    }
  }, [paperId]);

  // 位置上报：只更新 ref + 节流 5s 落库（期间多次滚动以最新值为准，不逐帧打数据库）
  const handlePositionChange = useCallback(
    (position: PaperPositionReport) => {
      positionReportRef.current = position;
      if (savePositionTimerRef.current !== null) return;
      savePositionTimerRef.current = window.setTimeout(() => {
        savePositionTimerRef.current = null;
        void persistPaperPosition();
      }, 5000);
    },
    [persistPaperPosition],
  );

  // 恢复落库阅读位置（仅一次）：markdown/paperDir 就绪后按 heading + 小节内比例回跳。
  // rAF 等一帧让正文布局落定；标题未命中（slug 漂移/元素尚未挂载）时 50ms 再重试一次。
  // viewSleeping 时正文未挂载：等唤醒后再恢复（此场景内存记忆为空，DB 位置即为后备）。
  const positionRestoredRef = useRef(false);
  useEffect(() => {
    if (positionRestoredRef.current) return;
    if (viewSleeping || !storedLocation || markdown === null || paperDir === null) return;
    positionRestoredRef.current = true;
    let cancelled = false;
    let retryTimer: number | null = null;
    // 正文/标题 DOM 可能晚一两帧就绪：最多重试 3 次（50/200/600ms），失败则放弃，
    // 不反复回跳打扰用户（用户已开始滚动时 scrollToPosition 的落点也会被后续采集修正）。
    const delays = [50, 200, 600];
    let attemptIndex = 0;
    const attempt = () => {
      if (cancelled) return;
      const ok = paperReaderRef.current?.scrollToPosition(storedLocation.headingId, storedLocation.fraction) ?? false;
      if (ok) return;
      const delay = delays[attemptIndex];
      if (delay === undefined) return;
      attemptIndex += 1;
      retryTimer = window.setTimeout(attempt, delay);
    };
    const rafId = requestAnimationFrame(attempt);
    return () => {
      // 只取消在飞重试；一旦尝试过就保持 ref=true——避免译文/对照模式切换导致 markdown 变化时
      // 把用户刚滚到的位置拽回落库起点（恢复只在打开论文后的首次布局窗口内发生）。
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [storedLocation, markdown, paperDir, viewSleeping]);

  // 逗留统计：页面可见时每秒累计（位置不变时增长；落库后按位置是否变化清零）
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") dwellSecondsRef.current += 1;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 卸载/切论文：立即落库最后一次位置（节流窗口内的滚动不丢），并清理活位置注册表
  useEffect(() => {
    return () => {
      if (savePositionTimerRef.current !== null) {
        window.clearTimeout(savePositionTimerRef.current);
        savePositionTimerRef.current = null;
      }
      void persistPaperPosition();
    };
  }, [persistPaperPosition]);
  useEffect(() => {
    return () => clearLiveReadingPosition("paper", paperId);
  }, [paperId]);

  const handleSearchQueryChange = useCallback((query: string) => {
    setSearchQuery(query);
    setActiveMatchIndex(0);
  }, []);

  const handleSearchMatchesChange = useCallback((count: number) => {
    setSearchMatchCount(count);
    setActiveMatchIndex((index) => (count === 0 ? 0 : Math.min(index, count - 1)));
  }, []);

  // 标注弹窗 "Ask AI"：选中文本作为 quote 注入论文助手输入框；
  // 面板折叠时先展开再派发（等 PaperChatPanel 挂载，否则同一 tick 内事件无人接收）
  const handleQuoteToChat = useCallback(
    (text: string) => {
      setChatOpen(true);
      setTimeout(() => iframeService.sendQuoteReferenceRequest(text, paperId), 50);
    },
    [paperId],
  );

  // 图片预览"引用"（J2 补环）：图片 dataUrl 作为附件注入论文助手输入区；同款展开+延迟派发
  const handleQuoteImageToChat = useCallback(
    (image: { dataUrl: string; mediaType: string; name: string }) => {
      setChatOpen(true);
      setTimeout(() => iframeService.sendImageReferenceRequest(image, paperId), 50);
    },
    [paperId],
  );

  // 图表速跳：图片优先（data-paper-src 全视图模式可靠，译文模式原文图注不在 DOM 时仍能定位）；
  // 表格/无图条目走图注 quote，译文模式退回译文 quote；全部未命中给轻提示
  const handleLocateFigure = useCallback(
    (item: PaperFigureItem) => {
      const reader = paperReaderRef.current;
      if (!reader) return;
      if (item.images.length > 0 && reader.scrollToImage(item.images[0])) return;
      if (item.quote && reader.scrollToQuote(item.quote)) return;
      const zh = translationMap?.get(item.blockIndex);
      if (zh && reader.scrollToQuote(zh.trim().slice(0, 80))) return;
      toast.info("未能在正文中定位该图表");
    },
    [translationMap],
  );

  // 聊天引用标跳转（paper-locate-service）：注册本论文的 quote 定位器。
  // reader 未就绪（markdown 加载中/视图休眠）返回 false，请求在总线挂起；
  // 就绪态变化时重注册触发挂起请求重放；就绪但 quote 未命中给轻提示（消费掉，不再重放）
  const handleCitationQuoteLocate = useCallback((quote: string) => {
    const reader = paperReaderRef.current;
    if (!reader) return false;
    if (!reader.scrollToQuote(quote)) toast.info("未能在正文中定位该引用片段");
    return true;
  }, []);
  const citationLocatorReady = markdown !== null && !viewSleeping;
  // biome-ignore lint/correctness/useExhaustiveDependencies: citationLocatorReady 是刻意的触发依赖——就绪态变化时重注册定位器，冲刷总线里挂起的引用标定位请求
  useEffect(
    () => registerPaperQuoteLocator(paperId, handleCitationQuoteLocate),
    [paperId, handleCitationQuoteLocate, citationLocatorReady],
  );

  // P2 参考文献条目卡片：点击含 #ref-N 锚点的条目块 → 开卡（无 references.json 仅提示，不报错）
  const handleReferenceClick = useCallback(
    (refId: string, rect: DOMRect) => {
      if (!references) {
        toast.info("该论文没有参考文献结构化数据（references.json），请用新版转换器重转");
        return;
      }
      const n = Number(refId.replace(/^ref-/, ""));
      if (!references.some((r) => r.n === n)) {
        toast.info(`参考文献条目 [${refId.replace(/^ref-/, "")}] 无结构化数据`);
        return;
      }
      setRefCard({ refId, rect });
    },
    [references],
  );

  // 切走 tab 即关掉悬浮卡片（虚拟锚点指向的条目块已不可见，留着会浮在新 tab 内容上）。
  // 不用 useLayoutStore(selector) 订阅 activeTabId：activateTab 每次翻动都把三个保活实例拖出 memo
  // 全量重渲。改命令式 subscribe——卡片本就关着时 setRefCard(null) 同值短路（React 不重渲），
  // 只有「卡片开着 + 本 tab 被切走」才真重渲一次（语义与原订阅逐字等价）
  useEffect(() => {
    return useLayoutStore.subscribe((s) => {
      if (s.activeTabId !== `paper-${paperId}`) setRefCard(null);
    });
  }, [paperId]);

  // 元数据补全写回：更新状态 + 落盘 references.json（同一篇不重复请求，P2.2 缓存口径；
  // 包装形态经 serializeReferences 保留 version/source/count 外层字段）
  const handleReferenceEnriched = useCallback(
    (n: number, enrichment: ReferenceEnrichment) => {
      setReferences((prev) => {
        if (!prev) return prev;
        const next = prev.map((r) => (r.n === n ? { ...r, enrichment } : r));
        if (paperDir) {
          writeTextFile(`${paperDir}/references.json`, serializeReferences(next, referencesWrapper)).catch((error) =>
            console.warn("references.json 缓存写回失败:", error),
          );
        }
        return next;
      });
    },
    [paperDir, referencesWrapper],
  );

  // 当前卡片条目（refId 形如 ref-12；条目缺失时不渲染卡片）
  const refCardEntry =
    refCard && references ? (references.find((r) => r.n === Number(refCard.refId.replace(/^ref-/, ""))) ?? null) : null;

  // 笔记位置捕获：当前 heading → { tag=文本, cfi=slug 锚点, block=TOC 序号（阅读流排序键） }
  const noteLocation = useMemo<NoteLocation | null>(() => {
    if (!currentHeading) return null;
    const block = toc.findIndex((t) => t.id === currentHeading.id);
    return { tag: currentHeading.text, cfi: currentHeading.id, block: block >= 0 ? block : null };
  }, [currentHeading, toc]);

  // 笔记位置选择器的章节清单（与捕获同构：tag=标题文本，cfi=slug，block=TOC 序号）
  const noteTocItems = useMemo<NoteTocItem[]>(() => {
    const minLevel = toc.reduce((min, t) => Math.min(min, t.level), 6);
    return toc.map((t, i) => ({ tag: t.text, cfi: t.id, block: i, depth: Math.max(0, t.level - minLevel) }));
  }, [toc]);

  // 笔记位置跳转：精确锚点（slug）→ TOC 文本匹配（重解析 slug 漂移兜底）→ 全文 quote → 轻提示
  const handleLocateNote = useCallback(
    (note: Note) => {
      const reader = paperReaderRef.current;
      if (!reader) return;
      if (note.locationCfi && reader.scrollToHeading(note.locationCfi)) return;
      const tag = note.locationTag?.trim();
      if (tag) {
        const hit = toc.find((t) => t.text.trim() === tag);
        if (hit && reader.scrollToHeading(hit.id)) return;
        if (reader.scrollToQuote(tag)) return;
      }
      toast.info("未能定位到笔记位置（内容可能已变更）");
    },
    [toc],
  );

  const notepadPanel = (
    <PaperNotepadPanel
      annotations={annotations}
      paperId={paperId}
      paperTitle={title}
      markdown={markdown}
      onLocateQuotes={(quotes) => paperReaderRef.current?.locateQuotes(quotes) ?? quotes.map(() => null)}
      onCreateAiAnnotations={createAiAnnotations}
      onClearAiAnnotations={clearAiAnnotations}
      onLocateAnnotation={setFocusAnnotationId}
      paperDir={paperDir ?? ""}
      translationMap={translationMap}
      onLocateFigure={handleLocateFigure}
      noteLocation={noteLocation}
      noteTocItems={noteTocItems}
      onLocateNote={handleLocateNote}
      onUpdateNote={(id, note) => updateAnnotation(id, { note })}
      onDeleteAnnotation={deleteAnnotation}
      onToggleStar={toggleStar}
      onDeleteAnnotations={deleteAnnotations}
    />
  );

  const chatPanel = <PaperChatPanel paperId={paperId} paperTitle={title} />;

  // 笔记面板（位置/宽度边界与书籍 Notepad 一致，可拖拽调宽、可折叠；swap 时换手柄与间隙方向）
  // 批次 4：经 MotionSidebar 滑入滑出（冻结式）——触发语义与终态布局不变
  const notepadSidebar = (
    <MotionSidebar open={notesOpen} side={swapSidebars ? "right" : "left"}>
      <Resizable
        defaultSize={{
          width: 360,
          height: "100%",
        }}
        minWidth={260}
        maxWidth={800}
        enable={{
          top: false,
          right: !swapSidebars,
          bottom: false,
          left: swapSidebars,
          topRight: false,
          bottomRight: false,
          bottomLeft: false,
          topLeft: false,
        }}
        handleComponent={
          swapSidebars
            ? { left: <div className="custom-resize-handle" /> }
            : { right: <div className="custom-resize-handle custom-resize-handle-left" /> }
        }
        // 手柄感应区收回面板内（默认跨界 10px 会盖住邻居阅读区边缘）
        // 手柄感应区移到面板外侧间隙（0px 时会盖住自身内容滚动条，见 2026-08-04 反馈）
        handleStyles={{ left: { left: "0px" }, right: { right: "-6px" } }}
        className="h-full"
      >
        {/* 与书籍 Notepad 同款包装：region 钩子 + 4px 间隙 + 顶栏对齐高度 */}
        <div
          data-region="notepad-panel"
          className={swapSidebars ? `ml-1 ${sidebarHeightClass}` : `mr-1 ${sidebarHeightClass}`}
        >
          {notepadPanel}
        </div>
      </Resizable>
    </MotionSidebar>
  );

  // 论文助手（默认宽度/边界与书籍 AI 面板一致；swap 时换手柄与间隙方向）
  const chatSidebar = (
    <MotionSidebar open={chatOpen} side={swapSidebars ? "left" : "right"}>
      <Resizable
        defaultSize={{
          width: 370,
          height: "100%",
        }}
        minWidth={320}
        maxWidth={800}
        enable={{
          top: false,
          right: swapSidebars,
          bottom: false,
          left: !swapSidebars,
          topRight: false,
          bottomRight: false,
          bottomLeft: false,
          topLeft: false,
        }}
        handleComponent={
          swapSidebars
            ? { right: <div className="custom-resize-handle custom-resize-handle-left" /> }
            : { left: <div className="custom-resize-handle" /> }
        }
        // 手柄感应区收回面板内（默认跨界 10px 会盖住邻居阅读区边缘的滚动条）
        // 手柄感应区移到面板外侧间隙（0px 时会盖住自身内容滚动条，见 2026-08-04 反馈）
        handleStyles={{ left: { left: "0px" }, right: { right: "-6px" } }}
        className="h-full"
      >
        {/* 与书籍 SideChat 同款包装：四周 4px（顶部除外）间隙 + 顶栏对齐高度 */}
        <div
          className={
            swapSidebars ? `mr-1 ${sidebarHeightClass} rounded-md` : `m-1 mt-0 ${sidebarHeightClass} rounded-md`
          }
        >
          {chatPanel}
        </div>
      </Resizable>
    </MotionSidebar>
  );

  // 正文列内容（桌面含 PaperHeaderBar，移动端由底栏+整页子页替代顶栏工具）
  const centerInner = (
    <>
      {/* 重解析完成横幅（该篇标签页开着时队列写了完成标记）：不自动刷新，由用户点「重新加载」 */}
      {reparsedAt !== null && (
        <div className="flex items-center justify-between gap-3 border-amber-200 border-b bg-amber-50 px-4 py-1.5 text-amber-800 text-xs dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
          <span>本文已重新解析，当前显示为旧版本</span>
          <button
            type="button"
            className="rounded-full border border-amber-300 px-2.5 py-0.5 hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/50"
            onClick={() => {
              ackPaperReparsed(paperId);
              setReloadNonce((v) => v + 1);
            }}
          >
            重新加载
          </button>
        </div>
      )}

      {loadError ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-neutral-500 text-sm dark:text-neutral-400">论文文件读取失败：{loadError}</p>
        </div>
      ) : markdown === null || paperDir === null ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="text-neutral-600 dark:text-neutral-400">加载中...</div>
        </div>
      ) : viewSleeping ? (
        /* P2 休眠态：卸载重型正文 DOM（公式/译文数万元素），切回时重挂载；滚动位置由 PaperReader 记忆还原 */
        <div className="flex flex-1 items-center justify-center">
          <div className="text-neutral-500 text-xs dark:text-neutral-500">视图已休眠，切回自动恢复</div>
        </div>
      ) : (
        /* 内容钉层（批次 4 冻结目标）：正常态 min-h-0 flex-1 纯透传；冻结态钉宽+锚定由编排器内联控制 */
        <SidebarMotionPin className="min-h-0 flex-1" ref={paperContentHostRef}>
          {/* T4：正文图片右键主题菜单（点击预览由 per-img 自带，勿重复启用） */}
          <ImageInteractions containerRef={paperContentHostRef} onQuote={(img) => handleQuoteImageToChat(img)} />
          <PaperReader
            ref={paperReaderRef}
            paperId={paperId}
            paperDir={paperDir}
            markdown={displayMarkdown ?? markdown}
            onActiveHeadingChange={setCurrentHeading}
            onPositionChange={handlePositionChange}
            onTocChange={setToc}
            fontSize={globalViewSettings.defaultFontSize}
            fontFamily={buildPaperFontFamily(globalViewSettings.serifFont, globalViewSettings.defaultCJKFont)}
            searchTerm={searchQuery}
            activeMatchIndex={activeMatchIndex}
            onSearchMatchesChange={handleSearchMatchesChange}
            annotations={annotations}
            onCreateAnnotation={createAnnotation}
            onUpdateAnnotation={updateAnnotation}
            onDeleteAnnotation={deleteAnnotation}
            onQuoteToChat={handleQuoteToChat}
            onQuoteImageToChat={handleQuoteImageToChat}
            focusAnnotationId={focusAnnotationId}
            onAnnotationFocused={() => setFocusAnnotationId(null)}
            viewMode={viewMode}
            translatedMeta={translatedMeta}
            translation={readerTranslation}
            sourceBlocks={sourceBlocks}
            onReferenceClick={handleReferenceClick}
          />
        </SidebarMotionPin>
      )}
    </>
  );

  // 移动端返回键：整页子页（AI/笔记/目录）优先消费，与书籍阅读页同语义
  useEffect(() => {
    if (!isMobilePlatform) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ handled: boolean }>).detail;
      if (chatOpen) {
        setChatOpen(false);
        detail.handled = true;
        return;
      }
      if (notesOpen) {
        setNotesOpen(false);
        detail.handled = true;
        return;
      }
      if (mobilePanel) {
        setMobilePanel(null);
        detail.handled = true;
      }
    };
    window.addEventListener("android-back", handler);
    return () => window.removeEventListener("android-back", handler);
  }, [chatOpen, notesOpen, mobilePanel]);

  // 移动端：正文全宽 + 底栏（目录/笔记/AI）+ 整页子页；不渲染桌面三栏与拖拽手柄
  if (isMobilePlatform) {
    return (
      <div className="relative flex h-full min-h-0 flex-col">
        <div className="flex min-h-0 min-w-0 flex-1">
          <SidebarMotionProvider>
            <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">{centerInner}</div>
          </SidebarMotionProvider>
        </div>
        <div className="m-bar-static m-reader-bar m-reader-bar-bottom">
          <div className="m-reader-actions">
            <button type="button" className="m-reader-act" onClick={() => setMobilePanel("toc")}>
              <List size={21} />
              <span>目录</span>
            </button>
            <button type="button" className="m-reader-act" onClick={() => setNotesOpen(true)}>
              <NotebookPen size={21} />
              <span>笔记</span>
            </button>
            <button
              type="button"
              className="m-reader-act m-reader-ai"
              onClick={() => setChatOpen(true)}
              aria-label="AI 助手"
            >
              <Sparkles size={22} />
            </button>
          </div>
        </div>
        {mobilePanel === "toc" && (
          <div className="m-reader-panel">
            <header className="m-subpage-top">
              <button
                type="button"
                className="m-reader-icon"
                onClick={() => setMobilePanel(null)}
                aria-label="返回阅读"
              >
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">目录</div>
              <span className="m-subpage-spacer" />
            </header>
            <div className="m-subpage-body">
              {toc.length === 0 ? (
                <p className="p-4 text-neutral-500 text-sm">本文没有目录</p>
              ) : (
                toc.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="m-toc-row"
                    style={{ paddingLeft: `${12 + item.level * 14}px` }}
                    onClick={() => {
                      paperReaderRef.current?.scrollToHeading(item.id);
                      setMobilePanel(null);
                    }}
                  >
                    {item.text}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        {notesOpen && (
          <div className="m-reader-panel">
            <header className="m-subpage-top">
              <button type="button" className="m-reader-icon" onClick={() => setNotesOpen(false)} aria-label="返回阅读">
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">笔记</div>
              <span className="m-subpage-spacer" />
            </header>
            <div className="m-subpage-body">{notepadPanel}</div>
          </div>
        )}
        {chatOpen && (
          <div className="m-reader-panel">
            <header className="m-subpage-top">
              <button type="button" className="m-reader-icon" onClick={() => setChatOpen(false)} aria-label="返回阅读">
                <ChevronLeft size={22} />
              </button>
              <div className="m-subpage-title">论文助手</div>
              <span className="m-subpage-spacer" />
            </header>
            <div className="m-subpage-body">{chatPanel}</div>
          </div>
        )}
        {markdown !== null && (
          <PaperExportDialog
            open={exportOpen}
            onOpenChange={setExportOpen}
            paperId={paperId}
            title={title}
            markdown={markdown}
            translationMap={translationMap}
            footnoteMap={footnoteTranslationMap}
            translationFile={translationFile}
            translatedMeta={translatedMeta}
            annotations={annotations}
            currentViewMode={viewMode}
          />
        )}
        <PaperReferenceCard
          reference={refCardEntry}
          anchorRect={refCard?.rect ?? null}
          onOpenChange={(open) => {
            if (!open) setRefCard(null);
          }}
          onEnriched={handleReferenceEnriched}
        />
      </div>
    );
  }

  return (
    // min-w-0：宽 HTML 表格的 min-content 会把本行撑出视口、把右侧栏挤没（2026-08-05 实测）
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* 批次 4：侧栏开合冻结编排——动画期间正文钉层宽度钉死（5 万+ 元素大 DOM 不逐帧重排），
          结束帧拆钉一次性 reflow；论文无 foliate，无需 onReflow */}
      <SidebarMotionProvider>
        {/* E5 补挂：预览面板跟随 swapSidebars 互换（与书籍 tab 同款） */}
        {swapSidebars && <PreviewPanel />}
        {swapSidebars ? chatSidebar : notepadSidebar}

        {/* 中：PaperHeaderBar + PaperReader（书籍 ReaderViewer 同款容器） */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border shadow-around">
          <PaperHeaderBar
            notesOpen={notesOpen}
            onToggleNotes={() => setNotesOpen((v) => !v)}
            chatOpen={chatOpen}
            onToggleChat={() => setChatOpen((v) => !v)}
            toc={toc}
            activeHeadingId={currentHeading?.id ?? null}
            onTocSelect={(id) => paperReaderRef.current?.scrollToHeading(id)}
            currentSection={currentHeading?.text ?? ""}
            searchQuery={searchQuery}
            onSearchQueryChange={handleSearchQueryChange}
            searchMatchCount={searchMatchCount}
            activeMatchIndex={activeMatchIndex}
            onActiveMatchIndexChange={setActiveMatchIndex}
            viewMode={viewMode}
            onViewModeChange={handleViewModeChange}
            hasTranslation={translationMap !== null}
            translating={translating}
            onTranslate={handleTranslate}
            onCancelTranslate={handleCancelTranslate}
            alignInfo={alignInfo}
            aligning={aligning}
            onRebuildAlign={handleRebuildAlign}
            onOpenExport={() => setExportOpen(true)}
          />

          {centerInner}
        </div>

        {swapSidebars ? notepadSidebar : chatSidebar}

        {/* E5 补挂：论文 tab 的预览面板（与书籍 tab 同款，跟随 swapSidebars 互换；未打开时自动隐藏） */}
        {!swapSidebars && <PreviewPanel />}

        {/* 论文导出对话框（markdown 加载完成才渲染，保证拿到原文） */}
        {markdown !== null && (
          <PaperExportDialog
            open={exportOpen}
            onOpenChange={setExportOpen}
            paperId={paperId}
            title={title}
            markdown={markdown}
            translationMap={translationMap}
            footnoteMap={footnoteTranslationMap}
            translationFile={translationFile}
            translatedMeta={translatedMeta}
            annotations={annotations}
            currentViewMode={viewMode}
          />
        )}

        {/* P2 参考文献条目卡片（references.json 存在且点击含锚点条目时打开） */}
        <PaperReferenceCard
          reference={refCardEntry}
          anchorRect={refCard?.rect ?? null}
          onOpenChange={(open) => {
            if (!open) setRefCard(null);
          }}
          onEnriched={handleReferenceEnriched}
        />
      </SidebarMotionProvider>
    </div>
  );
}

// React.memo：三个保活实例常驻（11 万元素级），切 tab 时 ReaderLayout 重渲但 props
// （paperId/title/viewSleeping 原始值）不变 → 非目标实例整树跳过 reconcile。
// 生效前提 = 订阅面收窄（本文件 tabOrientation/settings/swapSidebars selector 化 +
// activeTabId 改命令式 subscribe），否则 store 变化绕过 memo 照样全量重渲。
const PaperReaderViewMemo = memo(PaperReaderView);
export default PaperReaderViewMemo;
