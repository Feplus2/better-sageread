import { InlineMathText } from "@/components/markdown/inline-math-text";
import { ImagePreviewOverlay } from "@/components/media/image-interactions";
import { JumpBackButton } from "@/components/reader/jump-back-button";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { getPaperHighlightRegistry } from "@/styles/paper-highlight-css";
import type { BookNote, HighlightColor, HighlightStyle } from "@/types/book";
import { isMobile } from "@/utils/mobile";
import { readFile } from "@tauri-apps/plugin-fs";
import { openUrl } from "@tauri-apps/plugin-opener";
import katex from "katex";
import "katex/dist/katex.min.css";
import { rangeToStructuredText } from "@/services/book-content/extract-structured-text";
import { setLiveReadingPosition } from "@/services/reading-position/live-position";
import type { PaperRawPosition } from "@/types/reading-position";
import { ChevronDown, ChevronUp, ImageOff } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { toast } from "sonner";
import { type PaperSectionHeading, findSectionHeading, parsePaperSections } from "./markdown-sections";
import {
  PAPER_CONTEXT_LENGTH,
  anchorToRanges,
  charOffsetToPoint,
  clampRangeToContainer,
  extractContext,
  findBlockForNode,
  findQuoteRange,
  findQuoteRangeExcluding,
  listBlocks,
  offsetFromBlockStart,
  parseAnchor,
  rangeToAnchor,
  serializeAnchor,
  verifyPaperQuote,
} from "./paper-anchors";
import {
  PAPER_ANNO_POPUP_HEIGHT,
  PAPER_ANNO_POPUP_WIDTH,
  PAPER_ANNO_POPUP_WIDTH_COMPACT,
  PaperAnnotationPopup,
} from "./paper-annotation-popup";
import { bindPaperBlocks, isRawPaperCell, rehypePaperTables } from "./paper-block-map";
import type { PaperBlock, PaperViewMode } from "./paper-blocks";
import {
  type PaperAlignPair,
  type SrcRange,
  findAlignPairBySrc,
  findAlignPairByTgt,
  mapOffsetsMathAware,
  mapSourceOffsetsToLive,
  mapSrcRangeToTgt,
  mapTgtRangeToSrc,
  normalizeLiveElement,
  normalizeMathText,
  paperSourceQuote,
  tokenizeWords,
} from "./paper-cross-anchor";
import { type PaperHighlightLocation, locateQuoteInPaper } from "./paper-highlight-locator";
import { type HoverRect, mergeOverlappingRects } from "./paper-hover-rects";
import { type PaperMetadata, normalizeAuthors, parsePaperMarkdown } from "./paper-metadata";
import { type SentenceSpan, findSentenceAt, segmentSentences, snapRangeToSentences } from "./paper-sentences";
import { rehypeDelTilde } from "./rehype-del-tilde";
import { rehypeMathSourceAttr } from "./rehype-math-source-attr";
import { renderMathInRawTables } from "./render-math-in-tables";

export interface TocItem {
  id: string;
  text: string;
  level: number;
}

/** 暴露给父组件（顶栏 TOC 下拉 / C2 AI 标亮 / 图表速跳）的容器内定位能力 */
export interface PaperReaderHandle {
  /** 滚动到标题（id = rehype-slug 锚点）；未命中返回 false（笔记位置跳转的降级链用） */
  scrollToHeading: (id: string) => boolean;
  /** 恢复精确阅读位置：标题锚点 + 小节内比例（0..1）；未命中返回 false（打开论文恢复上次位置用） */
  scrollToPosition: (headingId: string, fraction: number) => boolean;
  /** C2 AI 标亮：批量 quote → 锚点换算（基于当前渲染 DOM；容器未就绪时全部返回 null） */
  locateQuotes: (quotes: string[]) => (PaperHighlightLocation | null)[];
  /** 图表速跳：图注/表注 quote 全文查找 → 滚动定位 + 闪烁强调；未命中返回 false */
  scrollToQuote: (quote: string) => boolean;
  /** 图表速跳：按图片相对路径（data-paper-src）定位；译文/对照模式图片始终在 DOM，比 quote 可靠 */
  scrollToImage: (src: string) => boolean;
}

/** 新建标注的载荷（paper-reader-view 补上 bookId/type 后落 book_notes） */
export interface PaperAnnotationDraft {
  /** Markdown 锚点 JSON（存 cfi 列，格式见 paper-anchors.ts） */
  cfi: string;
  /** 选中原文（Range.toString 原文，供侧栏展示与 quote 兜底） */
  text: string;
  /** 笔触（highlight/underline/squiggly，与书籍同一三值） */
  style: HighlightStyle;
  color: HighlightColor;
  /** 评论（空串 = 纯标亮，标注与笔记合一） */
  note: string;
  context: { before: string; after: string };
}

/** T2/T3 对齐的译文上下文（paper-reader-view 从译本 JSON 构建；块索引与 listBlocks 枚举一致） */
export interface PaperTranslationContext {
  /** 块索引 → 译文文本（译本 JSON 原文，未经 oneLine/escapeHtml） */
  texts: ReadonlyMap<number, string>;
  /** 块索引 → 句对齐表（无对齐/对齐陈旧的块不在表内） */
  alignments: ReadonlyMap<number, PaperAlignPair[]>;
  /** 块索引 → T3 词对齐表（坐标系同句对齐；无词级对齐的块不在表内，映射回退句级） */
  wordAlignments: ReadonlyMap<number, PaperAlignPair[]>;
}

/** 精确阅读位置上报载荷：PaperRawPosition（活位置注册表/提示词注入契约）+ 小节内比例（落库恢复锚点） */
export interface PaperPositionReport extends PaperRawPosition {
  /** 当前小节内进度 0..1（heading → 下一个 level<= 的 heading 之间；scrollToPosition 的 fraction） */
  sectionFraction: number;
}

export interface PaperReaderProps {
  /** 论文 id（活位置注册表键 / 位置落库；= books/{paperId}/paper.md 的目录名） */
  paperId: string;
  /** 论文目录绝对路径（图片相对路径基于它解析） */
  paperDir: string;
  /** paper.md 原始文本（组件内部自行解析 frontmatter） */
  markdown: string;
  /** 当前阅读位置对应的标题变化时上报（IntersectionObserver 跟踪，顶栏/TOC/笔记位置用） */
  onActiveHeadingChange?: (heading: { id: string; text: string } | null) => void;
  /** 精确阅读位置变化时上报（charOffset 变化 > 200 字符或标题变化才触发；论文助手落库/恢复用） */
  onPositionChange?: (position: PaperPositionReport) => void;
  /** 正文渲染后收集到的 TOC 上报（供顶栏 TOC 下拉使用） */
  onTocChange?: (toc: TocItem[]) => void;
  /** 正文字号（px，作用于 prose 容器，内部 em 相对单位跟随） */
  fontSize?: number;
  /** 行间距倍数（移动端排版设置传入） */
  lineHeight?: number;
  /** 正文 font-family（作用于 prose 容器，子元素继承） */
  fontFamily?: string;
  /** 移动端统一跳转返回状态 */
  onJumpBackChange?: (available: boolean, jumpBack: () => void) => void;
  /** 移动端划词快速记笔记 */
  onCreateQuickNote?: (text: string) => void;
  /** 移动端透传 paperId 用于草稿引用库键值 */
  paperIdForMobile?: string;
  /** 本文内搜索关键词（大小写不敏感；空串清除高亮） */
  searchTerm?: string;
  /** 当前匹配序号（0 起）：单独高亮并滚动定位 */
  activeMatchIndex?: number;
  /** 搜索匹配总数变化时上报（供顶栏搜索下拉显示计数） */
  onSearchMatchesChange?: (count: number) => void;
  /** 本篇论文的全部标注（type=annotation 且未删除）；缺省/空数组时禁用标注交互 */
  annotations?: BookNote[];
  /** 新建标注；返回新建的标注（弹窗创建后切到"已有标注"模式继续改笔触/颜色），失败返回 undefined */
  onCreateAnnotation?: (draft: PaperAnnotationDraft) => Promise<BookNote | undefined>;
  onUpdateAnnotation?: (id: string, update: { color?: HighlightColor; style?: HighlightStyle; note?: string }) => void;
  onDeleteAnnotation?: (id: string) => void;
  /** 弹窗 "Ask AI"：选中文本作为 quote 注入论文助手输入框 */
  onQuoteToChat?: (text: string) => void;
  /** 图片预览"引用"：图片转 dataUrl 注入论文助手输入区附件（J2 补环） */
  onQuoteImageToChat?: (image: { dataUrl: string; mediaType: string; name: string }) => void;
  /** 侧栏点击要求定位的标注 id（处理后经 onAnnotationFocused 回执清零，允许重复点击同一项） */
  focusAnnotationId?: string | null;
  onAnnotationFocused?: () => void;
  /** 显示模式（原文/译文/逐段对照）；译文模式下标注降级为块级着色、禁止新建标注 */
  viewMode?: PaperViewMode;
  /** 点击参考文献区条目（含 #ref-N 锚点的块）时上抛：refId 与条目块位置（P2 条目卡片用） */
  onReferenceClick?: (refId: string, rect: DOMRect) => void;
  /** 元数据译文（metadata.json 的 title_zh/abstract_zh），非原文模式时展示 */
  translatedMeta?: { title_zh?: string; abstract_zh?: string } | null;
  /** T2 译文上下文（译文文本 + 句对齐表）：英文标注的中文侧映射高亮、中文划词标亮、译文 hover */
  translation?: PaperTranslationContext | null;
  /** 原文切块表（cutPaperBlocks 产物）：中文划词标亮时取英文原文/上下文建英文锚点 */
  sourceBlocks?: PaperBlock[] | null;
}

/** 连续滚动期间暂停句子命中测试，只延后这段时间内的鼠标移动。 */
const HOVER_SCROLL_IDLE_MS = 100;

/** 本文内搜索高亮的 CSS Custom Highlight 注册名（样式见 index.css） */
const PAPER_SEARCH_HIGHLIGHT = "paper-search";
const PAPER_SEARCH_CURRENT_HIGHLIGHT = "paper-search-current";
/** 标注高亮注册名：highlight 笔触为 paper-anno-{color}，underline/squiggly 为 paper-anno-{style}-{color}；
 * paper-anno-current 为侧栏定位的闪烁强调 */
const PAPER_ANNO_HIGHLIGHT_PREFIX = "paper-anno-";
const PAPER_ANNO_CURRENT_HIGHLIGHT = "paper-anno-current";
// 闪烁使用全局唯一的 CSS 名称。新定位接管前先结束旧定位，卸载只清理自己的闪烁。
let clearActiveFlash: (() => void) | null = null;
const PAPER_ANNO_COLORS: HighlightColor[] = ["red", "yellow", "green", "blue", "violet"];
const PAPER_ANNO_STYLES: HighlightStyle[] = ["highlight", "underline", "squiggly"];

const annoHighlightName = (style: HighlightStyle, color: HighlightColor) =>
  style === "highlight" ? `${PAPER_ANNO_HIGHLIGHT_PREFIX}${color}` : `${PAPER_ANNO_HIGHLIGHT_PREFIX}${style}-${color}`;

const allAnnoHighlightNames = () =>
  PAPER_ANNO_STYLES.flatMap((style) => PAPER_ANNO_COLORS.map((color) => annoHighlightName(style, color)));

/** T2 映射高亮注册名（英文标注在中文侧的镜像）：同名加 -tgt 后缀，样式见 index.css（透明度略低以区分） */
const annoTgtHighlightName = (style: HighlightStyle, color: HighlightColor) => `${annoHighlightName(style, color)}-tgt`;

const allAnnoTgtHighlightNames = () => allAnnoHighlightNames().map((name) => `${name}-tgt`);

const toHighlightColor = (color: string | undefined): HighlightColor =>
  PAPER_ANNO_COLORS.includes(color as HighlightColor) ? (color as HighlightColor) : "yellow";

const toHighlightStyle = (style: string | undefined): HighlightStyle =>
  PAPER_ANNO_STYLES.includes(style as HighlightStyle) ? (style as HighlightStyle) : "highlight";

/** 新建标注的默认笔触/颜色：与书籍同一处设置（globalReadSettings.highlightStyle/Styles） */
const readDefaultStyleColor = (): { style: HighlightStyle; color: HighlightColor } => {
  const readSettings = useAppSettingsStore.getState().settings.globalReadSettings;
  const style = readSettings.highlightStyle;
  return { style, color: readSettings.highlightStyles[style] };
};

// 经代理注册表读写：高亮名注册时才把它的 ::highlight 规则挂进页面（见 styles/paper-highlight-css.ts）
const getHighlightRegistry = getPaperHighlightRegistry;

/**
 * 标注高亮联合注册表（2026-08-08 修复多 tab 互相清空高亮）：
 * CSS 的 ::highlight() 名是静态的（styles/paper-highlight-css.ts 固定 15+15 个），多个 PaperReader 实例
 * （多篇论文 tab 同时挂载）若各自 delete→set 同名条目，后跑的实例会把先跑实例的
 * Range 清掉——最后挂载的无标注论文会把全部高亮抹空。
 * 改为每实例维护独立槽位，任何实例更新后把所有存活槽位取并集写入 registry。
 */
const annoUnionSlots = new Map<number, Map<string, Range[]>>();
let annoInstanceSeq = 0;

function applyAnnoHighlightUnion() {
  const registry = getHighlightRegistry();
  if (!registry || typeof Highlight === "undefined") return;
  const union = new Map<string, Range[]>();
  for (const slot of annoUnionSlots.values()) {
    for (const [name, ranges] of slot) {
      if (ranges.length > 0) union.set(name, [...(union.get(name) ?? []), ...ranges]);
    }
  }
  for (const name of [...allAnnoHighlightNames(), ...allAnnoTgtHighlightNames()]) {
    const ranges = union.get(name);
    // J1：注册前去重（同容器同偏移只注册一次，-tgt 镜像重复区间防护）
    if (ranges?.length) registry.set(name, new Highlight(...dedupeRanges(ranges)));
    else registry.delete(name);
  }
}

/** 实例级注册：更新本实例槽位后重算并集；返回的 cleanup 在卸载时移除槽位 */
function registerAnnoHighlightSlot(byStyleColor: Map<string, Range[]>, tgtByStyleColor: Map<string, Range[]>) {
  const id = ++annoInstanceSeq;
  annoUnionSlots.set(id, new Map([...byStyleColor, ...tgtByStyleColor]));
  applyAnnoHighlightUnion();
  return () => {
    annoUnionSlots.delete(id);
    applyAnnoHighlightUnion();
  };
}

/** 搜索高亮同款并集（多 tab 各自带搜索词时不互清） */
const searchUnionSlots = new Map<number, Range[]>();
let searchInstanceSeq = 0;

/** J1：Range 去重（同一容器同偏移视为重复）——历史标注曾出现同一中文区间被多来源
 * 重复推入并集（绿色标注 4 个相同 105 字区间），CSS 高亮重复注册无害但浪费且干扰排查 */
function dedupeRanges(ranges: Range[]): Range[] {
  const seen = new Set<string>();
  const out: Range[] = [];
  for (const r of ranges) {
    const key = `${assignNodeSeq(r.startContainer)}:${r.startOffset}->${assignNodeSeq(r.endContainer)}:${r.endOffset}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

let nodeSeqCounter = 0;
const nodeSeqMap = new WeakMap<Node, number>();
function assignNodeSeq(node: Node): number {
  let seq = nodeSeqMap.get(node);
  if (seq === undefined) {
    seq = ++nodeSeqCounter;
    nodeSeqMap.set(node, seq);
  }
  return seq;
}

function applySearchHighlightUnion() {
  const registry = getHighlightRegistry();
  if (!registry || typeof Highlight === "undefined") return;
  const all: Range[] = [];
  for (const ranges of searchUnionSlots.values()) all.push(...ranges);
  if (all.length > 0) registry.set(PAPER_SEARCH_HIGHLIGHT, new Highlight(...all));
  else registry.delete(PAPER_SEARCH_HIGHLIGHT);
}

function registerSearchHighlightSlot(ranges: Range[]) {
  const id = ++searchInstanceSeq;
  searchUnionSlots.set(id, ranges);
  applySearchHighlightUnion();
  return () => {
    searchUnionSlots.delete(id);
    applySearchHighlightUnion();
  };
}

type BlobUrlCache = Map<string, string>;

const REMOTE_SRC_RE = /^(https?:|data:|blob:)/i;

/**
 * P2 标签页休眠：滚动位置记忆（模块级，按论文目录路径键控）。
 * 休眠卸载前由 handleScroll 持续写入最新值；重挂载后一次性还原并清除，
 * 避免污染后续 viewMode 切换等正常流程。
 */
const paperScrollMemory = new Map<string, number>();

/** 只在内部滚动容器内滚动（scrollIntoView 会连累所有祖先滚动容器，导致整个版面上移） */
function scrollElementInContainer(root: HTMLElement, el: Element, offset = 16) {
  scrollWithDriftCorrection(
    root,
    () => el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - offset,
    () => el.isConnected,
  );
}

/**
 * 滚动 + 懒加载图片布局漂移校正（2026-08-22 初版；2026-08-24 泛化）：
 * 正文图片 loading=lazy，远距跳转时目标上方图片未加载（高度为零），smooth 滚动途中图片
 * 陆续加载把内容下推，落点偏上。滚动后两阶段重算纠偏；用户一旦手动介入立即放弃，
 * 不与用户抢滚动条；目标脱离 DOM（视图切换重建正文）也放弃。
 * measure 基于实时几何（元素/Range 均可），滚动目标每次重算而非定格初值。
 * 互斥（2026-08-24）：同一滚动容器上后一次跳转取消前一次未完成的校正循环——
 * 快速连跳（TOC 1→5→3）时两个校正循环各自量各自目标会来回乒乓。
 */

/** 每个滚动容器至多一个在飞校正循环（WeakMap 随容器回收自动清理） */
const activeDriftCorrections = new WeakMap<HTMLElement, () => void>();
const activeFragmentCorrections = new WeakMap<HTMLElement, () => void>();

function scrollWithDriftCorrection(root: HTMLElement, measure: () => number, connected: () => boolean) {
  activeDriftCorrections.get(root)?.();
  root.scrollTo({ top: measure(), behavior: "smooth" });
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (activeDriftCorrections.get(root) === cancel) activeDriftCorrections.delete(root);
    root.removeEventListener("wheel", cancel);
    root.removeEventListener("touchstart", cancel);
  };
  activeDriftCorrections.set(root, cancel);
  root.addEventListener("wheel", cancel, { passive: true });
  root.addEventListener("touchstart", cancel, { passive: true });
  const correct = (delay: number) => {
    window.setTimeout(() => {
      if (cancelled || !connected()) return cancel();
      const target = measure();
      if (Math.abs(root.scrollTop - target) > 8) {
        root.scrollTo({ top: target });
        correct(delay * 2);
      } else {
        cancel();
      }
    }, delay);
  };
  correct(450);
}

/**
 * 对照模式：每个译文 div（data-translation）归属的原文块索引。
 * 译文 div 由 buildPaperViewMarkdown 紧随块插入——li/td/th 块的在块内部（祖先即块），
 * p/h1-h6/blockquote 块的是紧随其后的兄弟节点；统一取"文档顺序上最后一个起点在 div 之前的块"。
 * （compareDocumentPosition 的 PRECEDING 位对"前序兄弟"与"祖先"均成立）
 */
function buildTranslationDivMap(container: Element, blocks = listBlocks(container)): Map<number, Element> {
  const map = new Map<number, Element>();
  let cursor = 0;
  for (const div of Array.from(container.querySelectorAll("[data-translation]"))) {
    while (cursor < blocks.length && div.compareDocumentPosition(blocks[cursor]) & Node.DOCUMENT_POSITION_PRECEDING) {
      cursor += 1;
    }
    if (cursor > 0) map.set(cursor - 1, div as Element);
  }
  return map;
}

/**
 * 译文 stored 文本偏移 → 译文元素的实时 DOM Range。
 * 对照模式 div.textContent 与 stored 文本一致时直接按偏移建 Range；
 * 不一致（KaTeX 重排了 $...$、译文模式 oneLine 折叠了换行）时：
 *   T2 句界区间按句索引换算（两侧各切句，句数一致则用实时句表对应句边界）；
 *   T3 词级区间（句内偏移）先经公式归一 + 词 token 下标对应（两侧数学段各归一为 1 个
 *   占位符后 token 序列一致，含公式块也能词级精确；oneLine 折叠只动空白同理），
 *   失败再吸附到所在句按句索引换算（精度降级到整句），句数对不上则夹取偏移保底（不 crash）。
 */
function tgtOffsetsToRange(el: Element, storedText: string, ts: number, te: number): Range | null {
  const live = el.textContent ?? "";
  let start = ts;
  let end = te;
  if (live !== storedText) {
    const storedSpans = segmentSentences(storedText);
    const liveSpans = segmentSentences(live);
    const si = storedSpans.findIndex((sp) => sp.start === ts);
    const ei = storedSpans.findIndex((sp) => sp.end === te);
    if (si !== -1 && ei !== -1 && storedSpans.length === liveSpans.length) {
      // T2 句界区间：句索引换算（原逻辑）
      start = liveSpans[si].start;
      end = liveSpans[ei].end;
    } else {
      // T3 词级区间：公式归一 + 词 token 下标对应 → 吸附整句句索引换算 → 夹取保底
      const viaTokens = mapOffsetsMathAware(normalizeMathText(storedText), normalizeLiveElement(el), ts, te);
      if (viaTokens) {
        start = viaTokens.start;
        end = viaTokens.end;
      } else {
        const snapped = snapRangeToSentences(storedSpans, ts, te);
        const ssi = snapped ? storedSpans.findIndex((sp) => sp.start === snapped.start) : -1;
        const sei = snapped ? storedSpans.findIndex((sp) => sp.end === snapped.end) : -1;
        if (ssi !== -1 && sei !== -1 && storedSpans.length === liveSpans.length) {
          start = liveSpans[ssi].start;
          end = liveSpans[sei].end;
        } else {
          start = Math.min(ts, live.length);
          end = Math.min(te, live.length);
        }
      }
    }
  }
  if (end <= start) return null;
  const startPoint = charOffsetToPoint(el, start);
  const endPoint = charOffsetToPoint(el, end);
  if (!startPoint || !endPoint) return null;
  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  return range;
}

/**
 * md 源文偏移 → live 英文块 Range（hover 联动/中文侧映射的英文侧定位）。
 * live 块文本与源文一致（无公式）直接按偏移建 Range；不一致（KaTeX 渲染改变了
 * textContent）经 mapSourceOffsetsToLive（公式归一 + 词 token 对应，句索引兜底），
 * 失败返回 null（调用方跳过联动）。excludeSelector 用于跳过块内嵌的译文 div
 * （对照模式 li/td/th；译文在块尾，英文部分是前缀，换算坐标与块 textContent 坐标一致）。
 */
function srcOffsetsToRange(
  block: Element,
  sourceText: string,
  ss: number,
  se: number,
  excludeSelector?: string,
): Range | null {
  const offsets = mapSourceOffsetsToLive(
    normalizeMathText(sourceText),
    normalizeLiveElement(block, excludeSelector),
    ss,
    se,
  );
  if (!offsets || offsets.end <= offsets.start) return null;
  const startPoint = charOffsetToPoint(block, offsets.start);
  const endPoint = charOffsetToPoint(block, offsets.end);
  if (!startPoint || !endPoint) return null;
  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  return range;
}

/**
 * live 英文块偏移 → md 源文坐标（标注 cfi 是 live DOM 坐标，align/alignW 是源文坐标）。
 * 无公式（raw 与源文一致）恒等返回；含公式经公式归一 + 词 token 下标对应；
 * 失败返回 null（调用方保留原偏移，维持既有行为）。
 */
function liveSrcOffsetsToSource(
  block: Element,
  sourceText: string,
  s: number,
  e: number,
  excludeSelector?: string,
): { start: number; end: number } | null {
  const normLive = normalizeLiveElement(block, excludeSelector);
  if (normLive.raw === sourceText) return { start: s, end: e };
  return mapOffsetsMathAware(normLive, normalizeMathText(sourceText), s, e);
}

/**
 * 译文模式下英文块不在 DOM 中：按 md 源文重建"若原文渲染成 DOM"的等效元素
 * （公式段用 katex.renderToString 的产物——与 rehype-katex 同源，textContent 结构一致），
 * 供公式归一在 cfi live 坐标 ↔ 源文坐标之间换算。渲染失败按纯文本处理（归一退化为恒等）。
 */
function buildVirtualLiveSrc({ sourceText, footnoteRefs = [] }: PaperBlock): Element {
  const { spans } = normalizeMathText(sourceText);
  const div = document.createElement("div");
  let last = 0;
  let nextNote = 0;
  const appendText = (end: number) => {
    while (nextNote < footnoteRefs.length && footnoteRefs[nextNote].at <= end) {
      const { at, label } = footnoteRefs[nextNote++];
      div.appendChild(document.createTextNode(sourceText.slice(last, at)));
      const ref = document.createElement("a");
      ref.setAttribute("data-footnote-ref", "");
      ref.textContent = label;
      div.appendChild(ref);
      last = at;
    }
    div.appendChild(document.createTextNode(sourceText.slice(last, end)));
  };
  for (const span of spans) {
    appendText(span.origStart);
    const raw = sourceText.slice(span.origStart, span.origEnd);
    const display = raw.startsWith("$$");
    const holder = document.createElement("span");
    try {
      holder.innerHTML = katex.renderToString(raw.slice(display ? 2 : 1, raw.length - (display ? 2 : 1)), {
        displayMode: display,
        throwOnError: false,
      });
    } catch {
      holder.textContent = raw;
    }
    div.appendChild(holder);
    last = span.origEnd;
  }
  appendText(sourceText.length);
  return div;
}

/**
 * 孤儿脚注定义兜底（转换器保守降级形态：只有 [^N]: 定义、正文无 [^N] 引用点）。
 * GFM 脚注（micromark-extension-gfm-footnote）只渲染被引用的定义，未引用定义整段静默消失——
 * 这里把孤儿定义抽出来转成「加粗 [^N] 标记 + 内容」的普通段落追加到文档末尾
 * （紧随收拢的脚注区渲染；普通段落走完整 markdown 管线，链接/公式不受影响）。
 * 被引用的定义完全不动（原位留给 GFM 收拢）。
 */
function hoistOrphanFootnoteDefs(body: string): string {
  if (!body.includes("[^")) return body;
  const lines = body.split("\n");
  const defStartRe = /^\[\^([^\]\n]+)\]:[ \t]?(.*)$/;
  // 第一遍：识别定义块（定义行 + 缩进续行），记录行号与内容
  const defs: { id: string; text: string[] }[] = [];
  const defLineIdx = new Set<number>();
  let cur: { id: string; text: string[] } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(defStartRe);
    if (m) {
      cur = { id: m[1], text: [m[2]] };
      defs.push(cur);
      defLineIdx.add(i);
      continue;
    }
    if (cur && /^[ \t]{2,}\S/.test(lines[i])) {
      cur.text.push(lines[i].trim());
      defLineIdx.add(i);
      continue;
    }
    cur = null;
  }
  if (defs.length === 0) return body;
  // 引用点集合：扫全部非定义行（定义行首的 [^N]: 不在其中，天然排除）
  const rest = lines.filter((_, i) => !defLineIdx.has(i)).join("\n");
  const refIds = new Set<string>();
  for (const m of rest.matchAll(/\[\^([^\]\n]+)\](?!:)/g)) refIds.add(m[1]);
  const orphanIds = new Set(defs.map((d) => d.id).filter((id) => !refIds.has(id)));
  if (orphanIds.size === 0) return body;
  // 第二遍：剔除孤儿定义块（被引用定义原位保留，交由 GFM 收拢）
  const kept: string[] = [];
  let skipping = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(defStartRe);
    if (m) {
      skipping = orphanIds.has(m[1]);
      if (!skipping) kept.push(lines[i]);
      continue;
    }
    if (defLineIdx.has(i)) {
      // 缩进续行：跟随其定义块的去留
      if (!skipping) kept.push(lines[i]);
      continue;
    }
    skipping = false;
    kept.push(lines[i]);
  }
  const orphanBlock = defs
    .filter((d) => orphanIds.has(d.id))
    .map((d) => `**[^${d.id}]** ${d.text.join(" ").trim()}`)
    .join("\n\n");
  return `${kept.join("\n").trimEnd()}\n\n${orphanBlock}\n`;
}

/** 自定义 a：http(s) 外链交给默认浏览器（Tauri opener）；页内 # 锚点交给 onNavigateFragment（id 定位 + quote 兜底，P1 链接重建） */
function createPaperLinkComponent(onNavigateFragment: (id: string, linkText: string) => boolean): Components["a"] {
  return function PaperLink({ href, children, ...props }) {
    const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!href) return;
      if (/^https?:\/\//i.test(href)) {
        event.preventDefault();
        openUrl(href).catch((error) => console.warn("打开链接失败:", href, error));
        return;
      }
      if (href.startsWith("#")) {
        event.preventDefault();
        onNavigateFragment(decodeURIComponent(href.slice(1)), event.currentTarget.textContent ?? "");
      }
    };
    return (
      <a href={href} {...props} onClick={handleClick}>
        {children}
      </a>
    );
  };
}

/** 自定义 img：相对路径经 plugin-fs 读字节 → blob URL（带缓存），加载中占位、失败显示 alt；点击进大图预览 */
function createPaperImageComponent(
  paperDir: string,
  cache: BlobUrlCache,
  onPreview?: (image: { src: string; alt: string }) => void,
): Components["img"] {
  return function PaperImage({ src, alt, ...props }) {
    const isRemote = typeof src === "string" && REMOTE_SRC_RE.test(src);
    const [status, setStatus] = useState<"loading" | "ready" | "error">(isRemote ? "ready" : "loading");
    const [resolvedSrc, setResolvedSrc] = useState<string>(isRemote && typeof src === "string" ? src : "");

    useEffect(() => {
      if (typeof src !== "string" || !src) {
        setStatus("error");
        return;
      }
      if (REMOTE_SRC_RE.test(src)) {
        setResolvedSrc(src);
        setStatus("ready");
        return;
      }
      const cached = cache.get(src);
      if (cached) {
        setResolvedSrc(cached);
        setStatus("ready");
        return;
      }

      let cancelled = false;
      const fullPath = `${paperDir}/${src}`;
      readFile(fullPath)
        .then((bytes) => {
          if (cancelled) return;
          const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer]));
          cache.set(src, url);
          setResolvedSrc(url);
          setStatus("ready");
        })
        .catch((error) => {
          if (cancelled) return;
          console.warn(`论文图片读取失败: ${fullPath}`, error);
          setStatus("error");
        });
      return () => {
        cancelled = true;
      };
    }, [src, paperDir, cache]);

    if (status === "error") {
      return (
        <span className="my-4 flex items-center justify-center gap-2 rounded-lg border border-neutral-200 border-dashed px-4 py-8 text-neutral-400 text-sm dark:border-neutral-700 dark:text-neutral-500">
          <ImageOff className="size-4" />
          图片加载失败：{alt || String(src)}
        </span>
      );
    }
    if (status === "loading") {
      return <span className="my-4 block h-48 w-full animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-800" />;
    }
    return (
      <span className="my-3 block text-center">
        <img
          src={resolvedSrc}
          alt={alt ?? ""}
          loading="lazy"
          {...props}
          // 图表速跳定位锚：相对路径原样留 DOM（blob src 无法反查），见 PaperReaderHandle.scrollToImage
          data-paper-src={typeof src === "string" ? src : undefined}
          className="mx-auto block max-w-full cursor-zoom-in"
          onClick={() => onPreview?.({ src: resolvedSrc, alt: alt ?? "" })}
        />
        {/* 图注可见化：Papers_Converter 把图注放在 alt 里（切块/RAG 暂不可见，先视觉上兜底显示） */}
        {alt?.trim() && (
          <InlineMathText
            text={alt.trim()}
            className="mt-1.5 block text-center text-neutral-500 text-xs leading-relaxed dark:text-neutral-400"
          />
        )}
      </span>
    );
  };
}

/** 图片大图预览（点开）：居中放大 + 复制 / 保存 / 引用 / 关闭；Esc 与点击背板关闭 */
const AUTHOR_COLLAPSE_COUNT = 6;

function MetadataBlock({
  metadata,
  viewMode = "original",
  translatedMeta,
}: {
  metadata: PaperMetadata;
  viewMode?: PaperViewMode;
  translatedMeta?: { title_zh?: string; abstract_zh?: string } | null;
}) {
  const [authorsExpanded, setAuthorsExpanded] = useState(false);
  const [abstractOpen, setAbstractOpen] = useState(true);
  // 摘要双语切换：非原文模式且有摘要译文时默认显示译文
  const [showOriginalAbstract, setShowOriginalAbstract] = useState(false);

  const authors = normalizeAuthors(metadata.author);
  const shownAuthors = authorsExpanded ? authors : authors.slice(0, AUTHOR_COLLAPSE_COUNT);
  const hiddenCount = authors.length - AUTHOR_COLLAPSE_COUNT;

  const venue = [
    metadata["container-title"],
    metadata.volume && `${metadata.volume}${metadata.issue ? `(${metadata.issue})` : ""}`,
    metadata.page,
  ]
    .filter(Boolean)
    .join(", ");

  const translated = viewMode !== "original";
  const displayTitle = translated && translatedMeta?.title_zh ? translatedMeta.title_zh : metadata.title;
  const displayAbstract =
    translated && translatedMeta?.abstract_zh && !showOriginalAbstract ? translatedMeta.abstract_zh : metadata.abstract;

  return (
    <header data-paper-metadata className="not-prose mb-8 border-b pb-6">
      {displayTitle && (
        /* 钉死 id：TOC 收集容器内全部 heading（含本标题），转跳按 id 锚——无 id 时该条目
           是死链（scrollToHeading 查不到元素）。有 id 后走既有平滑滚动路径回到文档顶 */
        <h1
          id="paper-metadata-title"
          className="font-bold text-2xl text-neutral-900 leading-snug dark:text-neutral-100"
        >
          <InlineMathText text={displayTitle} />
        </h1>
      )}

      {authors.length > 0 && (
        <p className="mt-3 text-neutral-600 text-sm leading-relaxed dark:text-neutral-400">
          {shownAuthors.join(", ")}
          {!authorsExpanded && hiddenCount > 0 && (
            <>
              {" "}
              <button
                type="button"
                className="text-blue-600 hover:underline dark:text-blue-400"
                onClick={() => setAuthorsExpanded(true)}
              >
                等 {authors.length} 人
              </button>
            </>
          )}
          {authorsExpanded && authors.length > AUTHOR_COLLAPSE_COUNT && (
            <>
              {" "}
              <button
                type="button"
                className="text-blue-600 hover:underline dark:text-blue-400"
                onClick={() => setAuthorsExpanded(false)}
              >
                收起
              </button>
            </>
          )}
        </p>
      )}

      {(metadata.date || venue) && (
        <p className="mt-2 text-neutral-500 text-sm dark:text-neutral-500">
          {[metadata.date, venue].filter(Boolean).join(" · ")}
        </p>
      )}

      {metadata.doi && (
        <p className="mt-2 text-sm">
          <a
            href={`https://doi.org/${metadata.doi}`}
            onClick={(event) => {
              event.preventDefault();
              openUrl(`https://doi.org/${metadata.doi}`).catch((error) => console.warn("打开 DOI 链接失败:", error));
            }}
            className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
          >
            https://doi.org/{metadata.doi}
          </a>
        </p>
      )}

      {displayAbstract && (
        <div className="mt-4 rounded-xl bg-neutral-50 p-4 dark:bg-neutral-900/60">
          <div className="flex items-center justify-between">
            <button
              type="button"
              className="flex items-center gap-1 font-medium text-neutral-700 text-sm dark:text-neutral-300"
              onClick={() => setAbstractOpen((v) => !v)}
            >
              摘要
              {abstractOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
            {translated && translatedMeta?.abstract_zh && metadata.abstract && (
              <button
                type="button"
                className="text-neutral-500 text-xs hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                onClick={() => setShowOriginalAbstract((v) => !v)}
              >
                {showOriginalAbstract ? "查看译文" : "查看原文"}
              </button>
            )}
          </div>
          {abstractOpen && (
            <p className="mt-2 text-justify text-neutral-600 text-sm leading-relaxed dark:text-neutral-400">
              <InlineMathText text={displayAbstract} />
            </p>
          )}
        </div>
      )}

      {metadata.keywords && metadata.keywords.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {metadata.keywords.map((keyword) => (
            <span
              key={keyword}
              className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-neutral-600 text-xs dark:bg-neutral-800 dark:text-neutral-400"
            >
              {keyword}
            </span>
          ))}
        </div>
      )}
    </header>
  );
}

const PaperReader = forwardRef<PaperReaderHandle, PaperReaderProps>(function PaperReader(
  {
    paperId,
    paperDir,
    markdown,
    onActiveHeadingChange,
    onPositionChange,
    onTocChange,
    fontSize,
    lineHeight,
    fontFamily,
    searchTerm,
    activeMatchIndex,
    onSearchMatchesChange,
    annotations,
    onCreateAnnotation,
    onUpdateAnnotation,
    onDeleteAnnotation,
    onQuoteToChat,
    onQuoteImageToChat,
    focusAnnotationId,
    onAnnotationFocused,
    viewMode = "original",
    translatedMeta,
    translation = null,
    sourceBlocks = null,
    onReferenceClick,
    onJumpBackChange,
    onCreateQuickNote,
    paperIdForMobile,
  },
  ref,
) {
  const { metadata, body } = useMemo(() => parsePaperMarkdown(markdown), [markdown]);
  // 原生 HTML 表格内的 $...$ 公式预烘焙为 KaTeX（rehype-katex 不扫 raw HTML 文本）
  // 原生 HTML 表格内的 $...$ 公式预烘焙为 KaTeX（rehype-katex 不扫 raw HTML 文本）；
  // 先做孤儿脚注定义兜底（未被引用的 [^N]: 定义 GFM 会静默丢弃，抽成普通段落挪到文末）
  const renderedBody = useMemo(() => renderMathInRawTables(hoistOrphanFootnoteDefs(body)), [body]);
  const hasMetadata = Object.keys(metadata).length > 0;
  // 精确位置坐标系：parsePaperSections 的 body（去 frontmatter、行尾统一为 \n）。
  // 字符偏移一律以它为准——不能反推原文长度（parsePaperMarkdown 的 body 经过 normalizeDisplayMath，长度会变）。
  const parsedSections = useMemo(() => parsePaperSections(markdown), [markdown]);
  const parsedHeadingById = useMemo(
    () => new Map(parsedSections.headings.map((heading) => [heading.id, heading])),
    [parsedSections],
  );

  const [toc, setToc] = useState<TocItem[]>([]);
  const [, setActiveHeadingId] = useState<string>("");
  // 位置式标题追踪的去重镜像（compute/scrollToHeading 双写，避免重复上报）
  const activeHeadingIdRef = useRef("");
  // 精确位置上报去重镜像：charOffset 变化 > 200 字符 / 标题变化 / 正文长度变化才写活位置并上抛
  const lastPositionReportRef = useRef<{ headingId: string; charOffset: number; docLength: number } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const blobCacheRef = useRef<BlobUrlCache>(new Map());
  // 回调存入 ref，避免父组件内联函数导致 observer/搜索 effect 反复重建
  const onActiveHeadingChangeRef = useRef(onActiveHeadingChange);
  useEffect(() => {
    onActiveHeadingChangeRef.current = onActiveHeadingChange;
  }, [onActiveHeadingChange]);
  const onTocChangeRef = useRef(onTocChange);
  useEffect(() => {
    onTocChangeRef.current = onTocChange;
  }, [onTocChange]);
  const onSearchMatchesChangeRef = useRef(onSearchMatchesChange);
  useEffect(() => {
    onSearchMatchesChangeRef.current = onSearchMatchesChange;
  }, [onSearchMatchesChange]);
  const onAnnotationFocusedRef = useRef(onAnnotationFocused);
  useEffect(() => {
    onAnnotationFocusedRef.current = onAnnotationFocused;
  }, [onAnnotationFocused]);
  const onPositionChangeRef = useRef(onPositionChange);
  useEffect(() => {
    onPositionChangeRef.current = onPositionChange;
  }, [onPositionChange]);

  /**
   * heading 与其"下一个同级/更高级 heading"的滚动坐标（相对滚动容器顶 + scrollTop）。
   * 位置采集（阅读线在小节内的比例）与位置恢复（按比例回跳）共用同一几何口径。
   * 末节没有下一个 heading 时用正文容器底部（= 正文末尾）作为小节终点。
   */
  const getSectionBounds = useCallback((headingEl: Element): { headingTop: number; nextTop: number } | null => {
    const container = contentRef.current;
    const root = scrollRef.current;
    if (!container || !root) return null;
    const level = Number(headingEl.tagName.slice(1));
    if (!Number.isFinite(level) || level < 1 || level > 6) return null;
    // 正文标题（排除脚注区 sr-only 标题，与 TOC/scroll spy 同口径）
    const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter(
      (el) => !el.closest("[data-footnotes]"),
    );
    const index = headings.indexOf(headingEl);
    if (index === -1) return null;
    let nextEl: Element | null = null;
    for (let i = index + 1; i < headings.length; i += 1) {
      if (Number(headings[i].tagName.slice(1)) <= level) {
        nextEl = headings[i];
        break;
      }
    }
    const rootTop = root.getBoundingClientRect().top;
    const headingTop = headingEl.getBoundingClientRect().top - rootTop + root.scrollTop;
    const nextTop = nextEl
      ? nextEl.getBoundingClientRect().top - rootTop + root.scrollTop
      : container.getBoundingClientRect().bottom - rootTop + root.scrollTop;
    return { headingTop, nextTop };
  }, []);

  // ─── 标注（CSS Custom Highlight API，与本文内搜索同方案；锚点格式见 paper-anchors.ts） ───
  /** 中文划词标亮的载荷：tgt 选区经句对齐映射出的英文锚点（原文永远唯一事实源，text/context 均英文） */
  type CrossHighlight = { cfi: string; text: string; context: { before: string; after: string } };
  type PopupState =
    | {
        kind: "create";
        cfi: string;
        text: string;
        context: { before: string; after: string };
        position: { x: number; y: number };
      }
    | { kind: "existing"; annotation: BookNote; position: { x: number; y: number } }
    // 译文区划词（对照模式译文 div / 译文模式译文块）：完整弹窗（复制/Ask AI/标亮）；
    // highlight 为该段句对齐映射出的英文锚点载荷，null = 该段无对齐（标亮按钮禁用）
    | { kind: "translation"; text: string; highlight: CrossHighlight | null; position: { x: number; y: number } };
  // 每条标注解析出的 Range 集合（重建高亮时刷新，供点击命中与侧栏定位使用）
  const annotationRangesRef = useRef<Map<string, Range[]>>(new Map());
  const [popup, setPopup] = useState<PopupState | null>(null);
  // 弹窗状态的 ref 镜像：异步处理器（创建/保存评论）需要读当前弹窗，不把副作用塞进 setState updater
  const popupRef = useRef<PopupState | null>(null);
  const setPopupState = useCallback((next: PopupState | null) => {
    popupRef.current = next;
    setPopup(next);
  }, []);

  // ─── 句子悬浮高亮 + 右键调弹窗（切句器见 paper-sentences.ts） ───
  // 覆盖层方案：CSS Highlight API 不支持 box-shadow，故按句子 Range 的 getClientRects 渲染叠层 div。
  // 句子表按块懒计算并缓存（WeakMap 随正文 DOM 重建自动失效，textContent 比对兜底就地变更）。
  const sentenceCacheRef = useRef<WeakMap<Element, { text: string; spans: SentenceSpan[] }>>(new WeakMap());
  const hoverRangeRef = useRef<Range | null>(null);
  // 对照模式联动 hover：命中句的对侧对应句 Range（无对齐/换算失败为 null，只显本侧）
  const hoverLinkedRangeRef = useRef<Range | null>(null);
  const [hoverRects, setHoverRects] = useState<HoverRect[] | null>(null);
  const cancelPendingHoverRef = useRef<(() => void) | null>(null);
  const hoverResumeAtRef = useRef(0);
  const lastMouseRef = useRef<{ x: number; y: number; target: EventTarget | null } | null>(null);

  // 离开、滚动或重排后，不能用旧坐标重新画出高亮。
  const clearHover = useCallback(() => {
    cancelPendingHoverRef.current?.();
    cancelPendingHoverRef.current = null;
    lastMouseRef.current = null;
    hoverRangeRef.current = null;
    hoverLinkedRangeRef.current = null;
    setHoverRects(null);
  }, []);

  // 容器坐标换算：与 scrollTo 相同的 getBoundingClientRect 差值 + scrollTop 做法。
  // getClientRects 对 inline 组件（KaTeX/MathML 副本、sup/sub、::marker）会返回互相重叠的
  // 多个 rect，半透明 tint 叠加深色，故渲染前先做几何求并（mergeOverlappingRects，同行才并、跨行不并）。
  // 联动句与本侧句的 rect 并入同一数组求并（两块上下相邻，y 带不相交，不会误并）。
  const updateHoverRects = useCallback(() => {
    const range = hoverRangeRef.current;
    const scroller = scrollRef.current;
    if (!range || !scroller) {
      setHoverRects(null);
      return;
    }
    const base = scroller.getBoundingClientRect();
    const domRects = Array.from(range.getClientRects());
    const linked = hoverLinkedRangeRef.current;
    if (linked) domRects.push(...Array.from(linked.getClientRects()));
    const rects = mergeOverlappingRects(
      domRects
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => ({
          x: r.left - base.left + scroller.scrollLeft,
          y: r.top - base.top + scroller.scrollTop,
          width: r.width,
          height: r.height,
        })),
    );
    setHoverRects(rects.length > 0 ? rects : null);
  }, []);

  // 定位 (x, y) 处文本所属句子：caretRangeFromPoint → 切句根元素 → 句表 → 句子 Range。
  // 切句根：对照模式译文 div 内即 div 本身（T2 开放中文侧悬浮，句表按元素 textContent 切句并缓存，
  // 与英文块同一 WeakMap 机制）；否则为 listBlocks 同规则的原文块（译文模式下块内容即译文，天然适用）。
  // 返回 segRoot/span 供对照模式联动 hover 反查对侧句。
  const locateSentenceAtPoint = useCallback(
    (x: number, y: number): { range: Range; segRoot: Element; span: SentenceSpan } | null => {
      const container = contentRef.current;
      if (!container) return null;
      const caret = document.caretRangeFromPoint?.(x, y);
      if (!caret || caret.startContainer.nodeType !== Node.TEXT_NODE) return null;
      const textNode = caret.startContainer as Text;
      if (textNode.parentElement?.closest("a, pre")) return null; // 链接保持可点、代码块不高亮
      const segRoot = textNode.parentElement?.closest("[data-translation]") ?? findBlockForNode(container, textNode);
      if (!segRoot) return null;
      const text = segRoot.textContent ?? "";
      let entry = sentenceCacheRef.current.get(segRoot);
      if (!entry || entry.text !== text) {
        entry = { text, spans: segmentSentences(text) };
        sentenceCacheRef.current.set(segRoot, entry);
      }
      const span = findSentenceAt(entry.spans, offsetFromBlockStart(segRoot, textNode, caret.startOffset));
      if (!span) return null;
      const start = charOffsetToPoint(segRoot, span.start);
      const end = charOffsetToPoint(segRoot, span.end);
      if (!start || !end) return null;
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return { range, segRoot, span };
    },
    [],
  );

  // 对照模式联动 hover：命中句的对侧对应句 Range。
  // 英文句 → 译文句：live 英文句边界换算为 md 源文坐标（句索引对应，失败公式归一 + 词 token），
  //   句级 align 找句对，ts/te 经 tgtOffsetsToRange（内含句索引/公式归一/降级链）换算到 live 译文 div；
  // 中文句 → 英文句：live 译文句边界同法换算到 stored 坐标，句对 ss/se 经 srcOffsetsToRange
  //   换算到 live 英文块。无对齐/换算失败返回 null（只显本侧）；译文模式无需联动（只有中文）。
  const locateLinkedRange = useCallback(
    (segRoot: Element, span: SentenceSpan): Range | null => {
      if (viewMode !== "bilingual") return null;
      const container = contentRef.current;
      if (!container || !translation) return null;
      const blocks = listBlocks(container);
      const sources = bindPaperBlocks(blocks, sourceBlocks);
      /** live 句边界（segRoot 坐标）→ 对侧坐标系（stored 译文或 md 源文）：词 token 锚定优先
       * （词级对齐不受两侧切句漂移影响——句索引对应在句数相等但边界错位时会拿错相邻句）；
       * token 换算失败再句索引对应（边界精确 + 句数一致才用）。
       * 英文块排除内嵌译文 div 后，hover 句可能越出英文前缀（英文末句无终止符时与译文粘连）：夹取/放弃联动 */
      const convertSpan = (
        normLive: ReturnType<typeof normalizeLiveElement>,
        otherText: string,
      ): { start: number; end: number } | null => {
        if (span.start >= normLive.raw.length) return null;
        const end = Math.min(span.end, normLive.raw.length);
        const viaTokens = mapOffsetsMathAware(normLive, normalizeMathText(otherText), span.start, end);
        if (viaTokens) return viaTokens;
        const liveSpans = segmentSentences(normLive.raw);
        const otherSpans = segmentSentences(otherText);
        const si = liveSpans.findIndex((sp) => sp.start === span.start && sp.end === end);
        if (si !== -1 && liveSpans.length === otherSpans.length) {
          return { start: otherSpans[si].start, end: otherSpans[si].end };
        }
        return null;
      };
      if (segRoot.hasAttribute("data-translation")) {
        let b = -1;
        for (const [idx, div] of buildTranslationDivMap(container, blocks)) {
          if (div === segRoot) {
            b = idx;
            break;
          }
        }
        const source = sources[b];
        if (!source) return null;
        const align = translation.alignments.get(source.index);
        const stored = translation.texts.get(source.index);
        const block = blocks[b];
        const sourceText = source.sourceText;
        if (!align || !stored || !block) return null;
        const ts = convertSpan(normalizeLiveElement(segRoot), stored);
        const pair = ts ? findAlignPairByTgt(align, ts.start, ts.end) : null;
        // 英文块可能内嵌译文 div（li/td/th）：换算时排除（英文部分是前缀，坐标一致）
        return pair ? srcOffsetsToRange(block, sourceText, pair.ss, pair.se, "[data-translation]") : null;
      }
      const b = blocks.indexOf(segRoot);
      const source = sources[b];
      if (!source) return null;
      const align = translation.alignments.get(source.index);
      const stored = translation.texts.get(source.index);
      const div = buildTranslationDivMap(container, blocks).get(b);
      const sourceText = source.sourceText;
      if (!align || !stored || !div) return null;
      const ss = convertSpan(normalizeLiveElement(segRoot, "[data-translation]"), sourceText);
      const pair = ss ? findAlignPairBySrc(align, ss.start, ss.end) : null;
      return pair ? tgtOffsetsToRange(div, stored, pair.ts, pair.te) : null;
    },
    [viewMode, translation, sourceBlocks],
  );

  const processHover = useCallback(
    (x: number, y: number, target: EventTarget | null) => {
      // 禁用条件：弹窗打开 / 有非折叠选区 / 悬在图片、代码块、链接上
      if (popupRef.current) return clearHover();
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return clearHover();
      if (target instanceof Element && target.closest("img, pre, a")) return clearHover();
      const found = locateSentenceAtPoint(x, y);
      if (!found) return clearHover();
      const { range } = found;
      const prev = hoverRangeRef.current;
      if (
        prev &&
        prev.startContainer === range.startContainer &&
        prev.startOffset === range.startOffset &&
        prev.endContainer === range.endContainer &&
        prev.endOffset === range.endOffset
      ) {
        return; // 同一句子内移动：不重算
      }
      hoverRangeRef.current = range;
      hoverLinkedRangeRef.current = locateLinkedRange(found.segRoot, found.span);
      updateHoverRects();
    },
    [clearHover, locateSentenceAtPoint, locateLinkedRange, updateHoverRects],
  );

  // 平时每帧只处理最后一次移动。滚动间隙的微动延后到停稳时处理，若继续滚动则取消。
  const handleMouseMove = useCallback(
    (event: React.MouseEvent) => {
      lastMouseRef.current = { x: event.clientX, y: event.clientY, target: event.target };
      if (cancelPendingHoverRef.current) return;
      const run = () => {
        cancelPendingHoverRef.current = null;
        const last = lastMouseRef.current;
        if (last) processHover(last.x, last.y, last.target);
      };
      const wait = hoverResumeAtRef.current - performance.now();
      if (wait > 0) {
        const timer = window.setTimeout(run, wait);
        cancelPendingHoverRef.current = () => window.clearTimeout(timer);
      } else {
        const frame = requestAnimationFrame(run);
        cancelPendingHoverRef.current = () => cancelAnimationFrame(frame);
      }
    },
    [processHover],
  );

  // 弹窗打开 / 正文或排版变化时清除悬浮高亮
  useEffect(() => {
    if (popup) clearHover();
  }, [popup, clearHover]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: body/字号/字体变化后正文重排，需要主动清除悬浮高亮
  useEffect(() => {
    clearHover();
  }, [body, fontSize, fontFamily, clearHover]);

  // 布局变化（窗口缩放、字号调整）时按缓存的句子 Range 重算覆盖层位置
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      if (hoverRangeRef.current) updateHoverRects();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [updateHoverRects]);

  useEffect(() => () => cancelPendingHoverRef.current?.(), []);

  // 组件卸载时统一释放 blob URL
  useEffect(() => {
    const cache = blobCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  // 图片点开预览（大图 + 复制/保存）
  const [imagePreview, setImagePreview] = useState<{ src: string; alt: string } | null>(null);

  // 渲染完成后从 DOM 收集标题生成 TOC（id 与 rehype-slug 产物天然一致），并上报给顶栏下拉。
  // 译文 div 的公式已在重建时烘焙为 .katex 元素（renderTranslationHtml），不再用 auto-render
  // 改 React 管理的 DOM（那会让译文 div 与 React 重渲染冲突、内容损坏）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 需要在正文变化后重新收集已渲染的标题 DOM
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    // 排除脚注区的隐藏 h2（GFM 脚注生成的 sr-only "Footnotes" 标签，不应进 TOC）
    const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter(
      (el) => !el.closest("[data-footnotes]"),
    );
    const items = headings.map((el) => ({
      id: el.id,
      text: el.textContent ?? "",
      level: Number(el.tagName.slice(1)),
    }));
    setToc(items);
    onTocChangeRef.current?.(items);
  }, [body]);

  // 切换论文：重置位置去重镜像，保证新论文的初始位置必上报（heading id 常跨论文重名）
  // biome-ignore lint/correctness/useExhaustiveDependencies: paperId 是刻意的重置触发依赖
  useEffect(() => {
    lastPositionReportRef.current = null;
  }, [paperId]);

  // 当前阅读位置标题追踪 + 精确位置采集（双保险，2026-08-23 二次加固；2026-10-20 位置桥扩展）：
  // 主通道＝位置式（滚动事件 → rAF 计算“视口上 25% 带内最后一个标题”），覆盖跳转落点；
  // 辅通道＝IntersectionObserver（标题穿越检测带即触发），覆盖滚动事件丢失/监听失效的场景。
  // 两路共用同一去重 ref，谁先算出新值谁上报。deps 含 viewMode/translationMap（正文重建后
  // 内容 DOM 换新，必须重挂监听——仅依赖 toc 在视图切换但 body 未变时会漏）。
  // 位置桥：每次上报同时把"阅读线在小节内的几何比例"换算成正文字符偏移（坐标系 = parsedSections.body），
  // 写入活位置注册表（提示词注入/工具用）并上抛父组件（落库/恢复用）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewMode/translation 是刻意的重挂监听依赖（正文 DOM 换新），effect 内不直接读取
  useEffect(() => {
    const container = contentRef.current;
    const scrollRoot = scrollRef.current;
    if (!container || !scrollRoot || toc.length === 0) return;

    // DOM 标题 → parsePaperSections 的 heading：优先 id（rehype-slug 与本地 slug 同源），
    // 兜底按纯文本匹配（slug 漂移时仍能落到大致小节）
    const findParsedHeading = (el: Element): PaperSectionHeading | undefined => {
      if (el.id) {
        const byId = parsedHeadingById.get(el.id);
        if (byId) return byId;
      }
      const text = (el.textContent ?? "").trim();
      return text ? findSectionHeading(parsedSections, text) : undefined;
    };

    /** 精确位置：小节内几何比例 → 正文字符偏移（坐标系 = parsedSections.body，勿反推原文长度） */
    const computePosition = (el: Element, heading: PaperSectionHeading): PaperPositionReport | null => {
      const bodyText = parsedSections.body;
      const index = parsedSections.headings.indexOf(heading);
      if (index === -1) return null;
      // 小节终点 = 下一个同级/更高级 heading 的起始偏移；没有则到正文末尾
      const nextHeading = parsedSections.headings.slice(index + 1).find((h) => h.level <= heading.level);
      const sectionEnd = nextHeading ? nextHeading.start : bodyText.length;
      const bounds = getSectionBounds(el);
      if (!bounds) return null;
      // 阅读线 = 滚动容器顶部下方 25% 视口高度（与标题追踪主通道同一基准），换算到滚动内容坐标
      const readingLine = scrollRoot.scrollTop + scrollRoot.clientHeight * 0.25;
      const fraction = Math.min(
        1,
        Math.max(0, (readingLine - bounds.headingTop) / Math.max(1, bounds.nextTop - bounds.headingTop)),
      );
      const sectionSpan = Math.max(0, sectionEnd - heading.contentStart);
      const charOffset = Math.min(
        bodyText.length,
        Math.max(0, Math.round(heading.contentStart + fraction * sectionSpan)),
      );
      return {
        scope: "paper",
        paperId,
        headingId: el.id || heading.id,
        headingText: heading.text,
        headingLevel: heading.level,
        charOffset,
        docLength: bodyText.length,
        docFraction: bodyText.length > 0 ? charOffset / bodyText.length : 0,
        // 目录可用性：解析到 heading 即视为有目录（正文标题缺失时才 fallback）
        tocAvailable: parsedSections.headings.length > 0,
        sectionFraction: fraction,
      };
    };

    /** 位置上报去重：charOffset 变化 > 200 字符 / 标题变化 / 正文长度变化才写注册表并上抛 */
    const reportPosition = (position: PaperPositionReport) => {
      const prev = lastPositionReportRef.current;
      const changed =
        !prev ||
        prev.headingId !== position.headingId ||
        prev.docLength !== position.docLength ||
        Math.abs(prev.charOffset - position.charOffset) > 200;
      if (!changed) return;
      lastPositionReportRef.current = position;
      setLiveReadingPosition(position);
      onPositionChangeRef.current?.(position);
    };

    const computeFromPosition = () => {
      const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter(
        (el) => !el.closest("[data-footnotes]"),
      );
      if (headings.length === 0) return null;
      const rootTop = scrollRoot.getBoundingClientRect().top;
      const band = scrollRoot.clientHeight * 0.25;
      let active: Element | null = null;
      for (const el of headings) {
        if (el.getBoundingClientRect().top - rootTop <= band) {
          // 只锚带 id 的标题：论文主标题常无 id（rehype-slug 只给编号小节生成），
          // 锚无 id 标题会被 report 吞掉且无法与 TOC/跳转联动
          if (el.id) active = el;
        } else break;
      }
      return active ?? headings.find((h) => h.id) ?? headings[0];
    };
    const report = (el: Element) => {
      if (!el.id) return;
      // 标题变化上报（原有语义：去重后通知顶栏/TOC 高亮/笔记位置）
      if (el.id !== activeHeadingIdRef.current) {
        activeHeadingIdRef.current = el.id;
        setActiveHeadingId(el.id);
        onActiveHeadingChangeRef.current?.({ id: el.id, text: el.textContent ?? "" });
      }
      // 精确位置：每次滚动都算，内部按 charOffset 阈值去重
      const heading = findParsedHeading(el);
      if (!heading) return;
      const position = computePosition(el, heading);
      if (position) reportPosition(position);
    };

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const el = computeFromPosition();
        if (el) report(el);
      });
    };
    scrollRoot.addEventListener("scroll", onScroll, { passive: true });

    const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter(
      (el) => !el.closest("[data-footnotes]"),
    );
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) report(entry.target);
        }
      },
      { root: scrollRoot, rootMargin: "0px 0px -75% 0px", threshold: 0 },
    );
    for (const el of headings) observer.observe(el);

    const el = computeFromPosition();
    if (el) report(el);

    return () => {
      scrollRoot.removeEventListener("scroll", onScroll);
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [toc, viewMode, translation, parsedSections, parsedHeadingById, paperId, getSectionBounds]);

  // P2 标签页休眠还原：重挂载后首次 effect 即恢复记忆位置并清除（一次性消费，
  // 不影响后续 viewMode/译文切换；markdown 首帧与 effect 同周期提交，内容已就位）
  useEffect(() => {
    const saved = paperScrollMemory.get(paperDir);
    if (saved !== undefined && scrollRef.current) {
      scrollRef.current.scrollTop = saved;
      paperScrollMemory.delete(paperDir);
    }
  }, [paperDir]);

  // ─── 转跳历史（「返回上处」浮动按钮）───
  // 栈记录转跳前 scrollTop 与视口正文块（上限 20）；转跳/返回后等滚动稳定定格基线；
  // 之后用户手势滚动（wheel/触摸/滚动条拖拽）超 DWELL_THRESHOLD 视为驻留新位置，清栈隐按钮。
  const JUMP_STACK_MAX = 20;
  /** 驻留判定阈值：约 5-8 行正文高度（~930px 视口的 ~15%），小到一次顺手微调不会误触 */
  const DWELL_THRESHOLD = 140;
  const jumpStackRef = useRef<{ top: number; anchor: HTMLElement | null; offset: number }[]>([]);
  const [showJumpBack, setShowJumpBack] = useState(false);
  /** 驻留判定基线 scrollTop（滚动稳定后定格；null = 尚未定格，不做驻留判定） */
  const baselineRef = useRef<number | null>(null);
  /** 基线定格后是否发生过用户滚动手势（区分用户滚动与程序滚动：平滑滚动/漂移校正不置位） */
  const userGestureRef = useRef(false);
  const baselineWatchRef = useRef<number | null>(null);

  /** 转跳/返回后定格基线：轮询滚动位置，稳定两拍（或用户手势接管/4s 超时）即定格 */
  const armJumpBaseline = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    if (baselineWatchRef.current !== null) window.clearInterval(baselineWatchRef.current);
    const started = Date.now();
    let last = root.scrollTop;
    let stable = 0;
    baselineWatchRef.current = window.setInterval(() => {
      const scroller = scrollRef.current;
      if (!scroller) {
        if (baselineWatchRef.current !== null) window.clearInterval(baselineWatchRef.current);
        baselineWatchRef.current = null;
        return;
      }
      const cur = scroller.scrollTop;
      // 用户在滚动稳定前接管（转跳途中改主意）：以接管点直接定格基线
      if (userGestureRef.current || Math.abs(cur - last) < 2) stable += 1;
      else stable = 0;
      last = cur;
      if (userGestureRef.current || stable >= 2 || Date.now() - started > 4000) {
        baselineRef.current = cur;
        if (baselineWatchRef.current !== null) window.clearInterval(baselineWatchRef.current);
        baselineWatchRef.current = null;
      }
    }, 150);
  }, []);

  /** 转跳成功时记录当前位置并入栈（调用点必须在发起滚动之前） */
  const recordJump = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const stack = jumpStackRef.current;
    const rootRect = root.getBoundingClientRect();
    const content = contentRef.current;
    const anchor = content
      ? (Array.from(content.children).find((child): child is HTMLElement => {
          if (!(child instanceof HTMLElement)) return false;
          const rect = child.getBoundingClientRect();
          return rect.bottom > rootRect.top && rect.top < rootRect.bottom;
        }) ?? null)
      : null;
    stack.push({
      top: root.scrollTop,
      anchor,
      offset: anchor ? anchor.getBoundingClientRect().top - rootRect.top : 0,
    });
    if (stack.length > JUMP_STACK_MAX) stack.shift();
    userGestureRef.current = false;
    baselineRef.current = null;
    setShowJumpBack(true);
    armJumpBaseline();
  }, [armJumpBaseline]);

  // 用户滚动手势标记：wheel/触摸直接置位；滚动条拖拽（指针落在滚动条带上，target 即容器自身）同样置位
  const markUserGesture = useCallback(() => {
    userGestureRef.current = true;
  }, []);
  const handleScrollbarPointerDown = useCallback((event: React.PointerEvent) => {
    const root = scrollRef.current;
    if (!root || event.target !== root) return;
    // 命中容器自身 = 点在内容之外的区域（滚动条/边缘）；按滚动条带（右侧 18px）过滤内容区留白误点
    if (event.clientX >= root.getBoundingClientRect().right - 18) userGestureRef.current = true;
  }, []);

  // 返回上一处：先取消未完成的转跳纠偏，再 pop 栈顶平滑滚回；栈空隐藏，未空保留按钮并重定格基线
  const handleJumpBack = useCallback(() => {
    const root = scrollRef.current;
    const prev = jumpStackRef.current.pop();
    if (!root || prev === undefined) {
      setShowJumpBack(false);
      return;
    }
    activeFragmentCorrections.get(root)?.();
    activeDriftCorrections.get(root)?.();
    userGestureRef.current = false;
    baselineRef.current = null;
    if (prev.anchor?.isConnected) scrollElementInContainer(root, prev.anchor, prev.offset);
    else root.scrollTo({ top: prev.top, behavior: "smooth" });
    armJumpBaseline();
    if (jumpStackRef.current.length === 0) setShowJumpBack(false);
  }, [armJumpBaseline]);

  useEffect(() => {
    onJumpBackChange?.(showJumpBack, handleJumpBack);
  }, [handleJumpBack, onJumpBackChange, showJumpBack]);

  // 切换论文（含休眠重挂）清空栈并隐藏按钮
  // biome-ignore lint/correctness/useExhaustiveDependencies: paperDir 是刻意的触发依赖（切论文清空转跳栈）
  useEffect(() => {
    jumpStackRef.current = [];
    setShowJumpBack(false);
    baselineRef.current = null;
  }, [paperDir]);
  useEffect(
    () => () => {
      if (baselineWatchRef.current !== null) window.clearInterval(baselineWatchRef.current);
    },
    [],
  );

  // 只在内部滚动容器内滚动（scrollIntoView 会连累所有祖先滚动容器，导致整个版面上移）；
  // 顶部 TOC 跳转也是转跳（同一滚动容器），纳入历史
  const scrollToHeading = useCallback(
    (id: string): boolean => {
      // H 修复（2026-08-23）：跳转目标直接上报父组件——若只预写去重 ref，
      // 追踪器随后 compute 出同一目标时被去重吞掉（实测 TOC 跳转滚动成功但
      // header/TOC 高亮/Agent 位置全部停在旧值）
      const el0 = contentRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
      if (el0) {
        activeHeadingIdRef.current = id;
        setActiveHeadingId(id);
        onActiveHeadingChangeRef.current?.({ id, text: el0.textContent ?? "" });
      } else {
        activeHeadingIdRef.current = id;
        setActiveHeadingId(id);
      }
      const root = scrollRef.current;
      // 多 tab 并存时同 id 元素在其他 tab 的 DOM 里也存在，必须按本容器取（2026-08-20 实测串 tab）
      const el = contentRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
      if (!root || !el) return false;
      recordJump();
      scrollElementInContainer(root, el);
      return true;
    },
    [recordJump],
  );

  // 恢复精确阅读位置（打开论文时按落库的 heading + 小节内比例回跳）：
  // 只做瞬时滚定（behavior=auto，不纳入"返回上处"栈），落点由下次滚动采集自行校正。
  const scrollToPosition = useCallback(
    (headingId: string, fraction: number): boolean => {
      const container = contentRef.current;
      const root = scrollRef.current;
      if (!container || !root || !headingId) return false;
      // 多 tab 并存时同 id 元素在其他 tab 的 DOM 里也存在，必须按本容器取
      const el = container.querySelector(`[id="${CSS.escape(headingId)}"]`);
      if (!el) return false;
      const bounds = getSectionBounds(el);
      if (!bounds) return false;
      const clampedFraction = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
      // 采集口径是"滚动容器顶部下方 25% 视口的阅读线落在小节内 fraction 处"；
      // 恢复必须做严格逆运算（减去 0.25*clientHeight），否则每次恢复都会引入一次系统性偏移。
      const targetTop =
        bounds.headingTop +
        clampedFraction * Math.max(0, bounds.nextTop - bounds.headingTop) -
        root.clientHeight * 0.25;
      root.scrollTo({ top: Math.max(0, targetTop), behavior: "auto" });
      return true;
    },
    [getSectionBounds],
  );

  // 定位闪烁强调（标注定位 / 图表速跳共用）：paper-anno-current 高亮闪 3 次后清除
  const clearFlashRef = useRef<(() => void) | null>(null);
  const flashRanges = useCallback((ranges: Range[]) => {
    const highlightRegistry = getHighlightRegistry();
    if (!highlightRegistry || typeof Highlight === "undefined") return;
    clearActiveFlash?.();
    let tick = 0;
    const timer = window.setInterval(() => {
      tick += 1;
      if (tick >= 5) {
        clearFlashRef.current?.();
      } else if (tick % 2 === 1) {
        highlightRegistry.set(PAPER_ANNO_CURRENT_HIGHLIGHT, new Highlight(...ranges));
      } else {
        highlightRegistry.delete(PAPER_ANNO_CURRENT_HIGHLIGHT);
      }
    }, 260);
    const release = () => {
      window.clearInterval(timer);
      if (clearActiveFlash === release) {
        highlightRegistry.delete(PAPER_ANNO_CURRENT_HIGHLIGHT);
        clearActiveFlash = null;
      }
      clearFlashRef.current = null;
    };
    clearFlashRef.current = release;
    clearActiveFlash = release;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 正文切换后旧 Range 失效
  useEffect(() => () => clearFlashRef.current?.(), [body]);

  // 图表速跳：图注/表注 quote 全文查找 → 滚动定位（约 1/3 视口）+ 闪烁；未命中返回 false
  const scrollToQuote = useCallback(
    (quote: string): boolean => {
      const container = contentRef.current;
      const root = scrollRef.current;
      if (!container || !root || !quote.trim()) return false;
      const range = findQuoteRange(container, quote);
      if (!range) return false;
      recordJump();
      // 漂移校正与 scrollElementInContainer 同款（图表速跳/引用定位经此——2026-08-24 实测
      // Table 2 远距跳转需 3 次的根因即此路径裸滚无校正）；Range 几何随布局实时重算
      scrollWithDriftCorrection(
        root,
        () =>
          range.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - root.clientHeight / 3,
        () => range.startContainer.isConnected,
      );
      flashRanges([range]);
      return true;
    },
    [flashRanges, recordJump],
  );

  // 图表速跳：按图片相对路径定位（img data-paper-src；CSS Highlight 对替换元素不可见，用 outline 动画闪烁）
  const scrollToImage = useCallback(
    (src: string): boolean => {
      const container = contentRef.current;
      const root = scrollRef.current;
      if (!container || !root) return false;
      const img = container.querySelector(`img[data-paper-src="${CSS.escape(src)}"]`);
      if (!root || !img) return false;
      recordJump();
      scrollElementInContainer(root, img, root.clientHeight / 4);
      img.classList.remove("paper-image-jump-flash");
      void (img as HTMLElement).offsetWidth; // 强制回流以重启动画（连续点同一图也会闪）
      img.classList.add("paper-image-jump-flash");
      return true;
    },
    [recordJump],
  );

  // 文内链接定位滚动（带漂移校正）：懒加载图片在平滑滚动途中/之后加载完成会引起布局位移、
  // 目标随之漂出视口（真实转换器产出实测远端链接首击偏差可达 ~1-3k px）。滚动后做三轮延迟复检，
  // 目标偏离阈值即校正；用户手动滚动/点击或返回视为接管，立即放弃校正。
  const scrollToElWithCorrection = useCallback((el: Element, offset: number) => {
    const root = scrollRef.current;
    if (!root) return;
    activeFragmentCorrections.get(root)?.();
    scrollElementInContainer(root, el, offset);
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      activeDriftCorrections.get(root)?.();
      root.removeEventListener("wheel", cancel);
      root.removeEventListener("pointerdown", cancel);
      if (activeFragmentCorrections.get(root) === cancel) activeFragmentCorrections.delete(root);
    };
    activeFragmentCorrections.set(root, cancel);
    root.addEventListener("wheel", cancel, { passive: true });
    root.addEventListener("pointerdown", cancel);
    window.setTimeout(() => {
      root.removeEventListener("wheel", cancel);
      root.removeEventListener("pointerdown", cancel);
      if (activeFragmentCorrections.get(root) === cancel) activeFragmentCorrections.delete(root);
    }, 3400);
    for (const delay of [600, 1500, 3000]) {
      window.setTimeout(() => {
        const current = scrollRef.current;
        if (cancelled || !current || !el.isConnected) return;
        const delta = el.getBoundingClientRect().top - current.getBoundingClientRect().top - offset;
        if (Math.abs(delta) > 40) scrollElementInContainer(current, el, offset);
      }, delay);
    }
  }, []);

  // 文内 # 链接跳转（P1 链接重建：#ref-N / #fig-N / #tab-N / #sec-*）：
  // 优先 id 锚点定位 + 闪烁（转换器注入的行内 <a id> 经 rehype-raw 落在 DOM）；
  // 锚点缺失（旧论文未重转/转换器放弃该链）时退到 quote 全文查找兜底——链接文字的
  // 首个命中常是被点击的链接自身或正文公式，须跳过链接/KaTeX/元数据块内的命中；
  // 都失败返回 false，调用方静默不跳（不打断阅读）。
  const scrollToFragment = useCallback(
    (id: string, linkText: string): boolean => {
      const container = contentRef.current;
      const root = scrollRef.current;
      if (!container || !root || !id) return false;
      // 多 tab 并存时同 id 锚点在其他 tab 的 DOM 里也存在（同库论文/同论文多 tab），
      // getElementById 全局先中先取会串 tab——必须按本容器取（2026-08-20 实测串到隐藏 tab）
      const el = container.querySelector(`[id="${CSS.escape(id)}"]`);
      if (el && container.contains(el)) {
        recordJump();
        scrollToElWithCorrection(el, root.clientHeight / 4);
        // 闪烁目标：有文本的锚点闪自身；空锚点（<a id> 无文本）闪宿主块（参考文献条目/图注段）；
        // 宿主块也是空段（eq/sec 锚点独占一空 <p>）闪紧随的下一内容元素（公式块/标题；
        // 对照模式下跳过夹在中间的译文 div）
        const host = findBlockForNode(container, el) ?? el.parentElement;
        let target: Element;
        if (el.textContent?.trim()) {
          target = el;
        } else if (host && (host.textContent ?? "").trim()) {
          target = host;
        } else {
          let next = host?.nextElementSibling ?? null;
          while (next?.hasAttribute("data-translation")) next = next.nextElementSibling;
          target = next ?? host ?? el;
        }
        const range = document.createRange();
        range.selectNodeContents(target);
        flashRanges([range]);
        // 目标块含图片时叠加图表速跳的 outline 闪烁（CSS Highlight 不绘制图片等替换元素）
        const img = target.querySelector("img");
        if (img) {
          img.classList.remove("paper-image-jump-flash");
          void (img as HTMLElement).offsetWidth; // 强制回流以重启动画
          img.classList.add("paper-image-jump-flash");
        }
        return true;
      }
      // 缺少文献锚点时不能用引用数字全文查找，极易跳到无关数值。
      if (/^(?:ref-|table-ref-|bib-pdf-)/.test(id)) return false;
      const range = findQuoteRangeExcluding(container, linkText, "a, .katex, [data-paper-metadata]");
      if (!range) return false;
      const top =
        range.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - root.clientHeight / 3;
      recordJump();
      root.scrollTo({ top, behavior: "smooth" });
      flashRanges([range]);
      return true;
    },
    [flashRanges, scrollToElWithCorrection, recordJump],
  );

  const components = useMemo<Partial<Components>>(
    () => ({
      img: createPaperImageComponent(paperDir, blobCacheRef.current, setImagePreview),
      a: createPaperLinkComponent(scrollToFragment),
    }),
    [paperDir, scrollToFragment],
  );

  // 悬浮层、弹窗和目录状态变化时复用正文，避免 ReactMarkdown 重新解析整篇论文和公式。
  const markdownContent = useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkMath]}
        rehypePlugins={[rehypePaperTables, rehypeRaw, rehypeMathSourceAttr, rehypeKatex, rehypeSlug, rehypeDelTilde]}
        components={components}
      >
        {renderedBody}
      </ReactMarkdown>
    ),
    [components, renderedBody],
  );

  // C2 AI 标亮：侧栏"AI 重点"生成时的批量 quote → 锚点换算（在当前渲染 DOM 上同步执行）
  const locateQuotes = useCallback((quotes: string[]): (PaperHighlightLocation | null)[] => {
    const container = contentRef.current;
    if (!container) return quotes.map(() => null);
    return quotes.map((quote) => locateQuoteInPaper(container, quote));
  }, []);

  useImperativeHandle(ref, () => ({ scrollToHeading, scrollToPosition, locateQuotes, scrollToQuote, scrollToImage }), [
    scrollToHeading,
    scrollToPosition,
    locateQuotes,
    scrollToQuote,
    scrollToImage,
  ]);

  // ─── 本文内搜索（CSS Custom Highlight API，与对话内检索同方案；引擎不支持时降级为仅计数+定位） ───
  const normalizedSearchTerm = (searchTerm ?? "").trim().toLowerCase();
  const matchRangesRef = useRef<Range[]>([]);
  const [matchVersion, setMatchVersion] = useState(0);

  // 计算全部匹配 Range 并注册整体高亮（并集式，多 tab 不互清）
  // biome-ignore lint/correctness/useExhaustiveDependencies: body 变化后正文 DOM 重渲染，需要重新收集匹配
  useEffect(() => {
    const container = contentRef.current;
    const ranges: Range[] = [];
    if (container && normalizedSearchTerm) {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = node.textContent ?? "";
        const lower = text.toLowerCase();
        let idx = lower.indexOf(normalizedSearchTerm);
        while (idx !== -1) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + normalizedSearchTerm.length);
          ranges.push(range);
          idx = lower.indexOf(normalizedSearchTerm, idx + normalizedSearchTerm.length);
        }
        node = walker.nextNode();
      }
    }
    matchRangesRef.current = ranges;
    const disposeSearchSlot = registerSearchHighlightSlot(ranges);
    onSearchMatchesChangeRef.current?.(ranges.length);
    setMatchVersion((v) => v + 1);
    return () => {
      disposeSearchSlot();
    };
  }, [body, normalizedSearchTerm]);

  // 当前匹配项：单独高亮 + 容器内滚动定位（约 1/3 视口高度处）
  // biome-ignore lint/correctness/useExhaustiveDependencies: matchVersion 作为匹配集合重算完成的信号触发本 effect（effect 内只读 matchRangesRef）
  useEffect(() => {
    const highlightRegistry = getHighlightRegistry();
    highlightRegistry?.delete(PAPER_SEARCH_CURRENT_HIGHLIGHT);
    const ranges = matchRangesRef.current;
    if (ranges.length === 0) return;
    const clamped = Math.min(Math.max(activeMatchIndex ?? 0, 0), ranges.length - 1);
    const current = ranges[clamped];
    if (!current) return;
    if (highlightRegistry && typeof Highlight !== "undefined") {
      highlightRegistry.set(PAPER_SEARCH_CURRENT_HIGHLIGHT, new Highlight(current));
    }
    const root = scrollRef.current;
    if (root) {
      const top =
        current.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - root.clientHeight / 3;
      root.scrollTo({ top, behavior: "smooth" });
    }
  }, [activeMatchIndex, matchVersion]);

  // 卸载时清理高亮注册
  useEffect(() => {
    return () => {
      const highlightRegistry = getHighlightRegistry();
      highlightRegistry?.delete(PAPER_SEARCH_HIGHLIGHT);
      highlightRegistry?.delete(PAPER_SEARCH_CURRENT_HIGHLIGHT);
    };
  }, []);

  // 标注高亮重建：正文渲染完成后（与 TOC 收集同一时机）按锚点解析 Range 并按颜色聚合注册；
  // 锚点块失配时用 text quote 全文模糊兜底。annotations 内容变化（增删改）同样触发重建。
  // T2/T3：对照/译文模式下，每段锚点经对齐映射出中文侧 Range（同色 -tgt 名注册，透明度略低；
  // 有词级对齐精确到词，否则句吸附整句）；
  // 对照模式 = 原文精确 + 译文映射并存；译文模式 = 有对齐的段精确映射、无对齐的段维持 T1 整块降级。
  // 映射高亮并入 annotationRangesRef（点击回显/侧栏定位/闪烁两侧同效）；无对齐的块静默跳过。
  // biome-ignore lint/correctness/useExhaustiveDependencies: body 变化后正文 DOM 重渲染，需要重新解析标注锚点
  useEffect(() => {
    const container = contentRef.current;
    const resolved = new Map<string, Range[]>();
    const byStyleColor = new Map<string, Range[]>();
    const tgtByStyleColor = new Map<string, Range[]>();
    if (container && annotations && annotations.length > 0) {
      const blocks = listBlocks(container);
      const sources = bindPaperBlocks(blocks, sourceBlocks);
      const divMap = viewMode === "bilingual" ? buildTranslationDivMap(container, blocks) : null;
      // 单段锚点 → 中文侧映射 Range（元素 + stored 译文 + 对齐表齐备才映射，否则空数组）；
      // 有词级对齐时精确到词/字（T3），否则句吸附（T2，mapSrcRangeToTgt 内部回退）。
      // cfi 偏移是 live 英文 DOM（KaTeX）坐标，align/alignW 是 md 源文坐标：含公式块先经
      // 公式归一换算（srcEl 为 live 英文块；译文模式英文不在 DOM，按源文虚拟重建），
      // 换算失败保留原偏移（既有行为）；无公式块归一为恒等，行为零变化。
      const virtualSrcCache = new Map<number, Element>();
      const originalBlock = (b: number): Element => {
        const source = sources[b];
        if (viewMode !== "translated" || !source || !translation?.texts.has(source.index)) return blocks[b];
        let el = virtualSrcCache.get(b);
        if (!el) {
          el = buildVirtualLiveSrc(source);
          virtualSrcCache.set(b, el);
        }
        return el;
      };
      const originals = new Map<number, string>();
      const originalText = (b: number): string => {
        const cached = originals.get(b);
        if (cached !== undefined) return cached;
        const source = sources[b];
        // 翻译模式下纯文本块无需为全文回查创建虚拟 DOM。
        const text =
          viewMode === "translated" &&
          source &&
          translation?.texts.has(source.index) &&
          !source.footnoteRefs &&
          !source.sourceText.includes("$")
            ? source.sourceText
            : normalizeLiveElement(originalBlock(b), "[data-translation]").raw;
        originals.set(b, text);
        return text;
      };
      const mapSegment = (
        el: Element | null | undefined,
        srcEl: Element | null,
        b: number,
        s: number,
        e: number,
      ): Range[] => {
        const source = sources[b];
        if (!source) return [];
        const align = translation?.alignments.get(source.index);
        const stored = translation?.texts.get(source.index);
        if (!el || !align || !stored) return [];
        let ss = s;
        let se = e;
        const sourceText = source.sourceText;
        const liveEl = srcEl ?? originalBlock(b);
        const mapped = liveSrcOffsetsToSource(liveEl, sourceText, s, e, srcEl ? "[data-translation]" : undefined);
        if (mapped) {
          ss = mapped.start;
          se = mapped.end;
        }
        const ranges: Range[] = [];
        for (const { ts, te } of mapSrcRangeToTgt(align, ss, se, translation?.wordAlignments.get(source.index)) ?? []) {
          const range = tgtOffsetsToRange(el, stored, ts, te);
          if (range) ranges.push(range);
        }
        return ranges;
      };
      for (const annotation of annotations) {
        const anchor = verifyPaperQuote(
          parseAnchor(annotation.cfi),
          annotation.text,
          blocks.length,
          originalText,
          (seg) => {
            const el = originalBlock(seg.b);
            const source = sources[seg.b];
            if (source) {
              const live = normalizeLiveElement(el, "[data-translation]");
              if (
                seg.e <= live.raw.length &&
                paperSourceQuote(normalizeMathText(source.sourceText), live, seg.s, seg.e) === annotation.text
              )
                return true;
            }
            const range = anchorToRanges(el, { v: 1, segments: [{ ...seg, b: 0 }] }, [el])?.[0];
            return !!range && rangeToStructuredText(range) === annotation.text;
          },
        );
        const srcRanges: Range[] = [];
        const tgtRanges: Range[] = [];
        if (viewMode === "translated") {
          // 译文模式：锚点偏移对应英文原文（DOM 已替换为译文），quote 兜底必然失败——逐段映射或整块降级
          if (anchor) {
            for (const segment of anchor.segments) {
              const block = blocks[segment.b];
              if (!block) continue;
              // 原始表格与未翻译块仍是原文，按原偏移精确回显，不能把整格染色。
              const source = sources[segment.b];
              if (isRawPaperCell(block) || (source && !translation?.texts.has(source.index))) {
                const exact = anchorToRanges(container, { v: 1, segments: [segment] }, blocks);
                if (exact) srcRanges.push(...exact);
                continue;
              }
              if (!source) continue;
              // 译文模式英文块不在 DOM：srcEl 传 null，mapSegment 内按源文虚拟重建
              const mapped = mapSegment(block, null, segment.b, segment.s, segment.e);
              if (mapped.length > 0) {
                tgtRanges.push(...mapped);
              } else {
                const range = document.createRange();
                range.selectNodeContents(block);
                srcRanges.push(range);
              }
            }
          }
        } else {
          // 镜像和侧栏定位都沿用核对后的同一坐标，不取重复摘录的第一个命中。
          const ranges = anchor ? anchorToRanges(container, anchor, blocks) : null;
          if (ranges) srcRanges.push(...ranges);
          // 对照模式：为每条锚点段追加译文 div 内的映射高亮（无对齐的块静默跳过）
          if (viewMode === "bilingual" && anchor && ranges && divMap) {
            for (const segment of anchor.segments) {
              tgtRanges.push(
                ...mapSegment(divMap.get(segment.b), blocks[segment.b] ?? null, segment.b, segment.s, segment.e),
              );
            }
          }
        }
        const all = [...srcRanges, ...tgtRanges];
        if (all.length > 0) resolved.set(annotation.id, all);
        const style = toHighlightStyle(annotation.style);
        const color = toHighlightColor(annotation.color);
        if (srcRanges.length > 0) {
          const name = annoHighlightName(style, color);
          byStyleColor.set(name, [...(byStyleColor.get(name) ?? []), ...srcRanges]);
        }
        if (tgtRanges.length > 0) {
          const name = annoTgtHighlightName(style, color);
          tgtByStyleColor.set(name, [...(tgtByStyleColor.get(name) ?? []), ...tgtRanges]);
        }
      }
    }
    annotationRangesRef.current = resolved;
    // 联合注册：本实例槽位并入全局并集（不再直接 delete 共享名，避免多 tab 互清）
    const disposeSlot = registerAnnoHighlightSlot(byStyleColor, tgtByStyleColor);
    return () => {
      disposeSlot();
    };
  }, [body, annotations, viewMode, translation, sourceBlocks]);

  // 侧栏点击标注 → 容器内滚动定位（约 1/3 视口高度处，带漂移纠偏）+ paper-anno-current & DOM 双闪强调
  useEffect(() => {
    if (!focusAnnotationId) return;
    onAnnotationFocusedRef.current?.();
    const ranges = annotationRangesRef.current.get(focusAnnotationId);
    if (!ranges || ranges.length === 0) return;
    const root = scrollRef.current;
    const primary = ranges[0];
    if (root) {
      scrollWithDriftCorrection(
        root,
        () =>
          primary.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop -
          root.clientHeight / 3,
        () => primary.startContainer.isConnected,
      );
    }
    flashRanges(ranges);
    const flashTimer = window.setTimeout(() => {
      if (!root) return;
      const rootRect = root.getBoundingClientRect();
      const overlays: HTMLDivElement[] = [];
      for (const range of ranges) {
        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width <= 0 || rect.height <= 0) continue;
          const el = document.createElement("div");
          el.className = "paper-sentence-hover-rect is-double-flash";
          el.style.position = "absolute";
          el.style.pointerEvents = "none";
          el.style.zIndex = "30";
          el.style.left = `${rect.left - rootRect.left + root.scrollLeft}px`;
          el.style.top = `${rect.top - rootRect.top + root.scrollTop}px`;
          el.style.width = `${rect.width}px`;
          el.style.height = `${rect.height}px`;
          el.style.borderRadius = "4px";
          root.appendChild(el);
          overlays.push(el);
        }
      }
      window.setTimeout(() => {
        for (const el of overlays) el.remove();
      }, 1050);
    }, 260);
    return () => window.clearTimeout(flashTimer);
  }, [focusAnnotationId, flashRanges]);

  // 弹窗位置：选区/高亮上方居中，上方空间不足则放下方，并夹取在视口内（简化版书籍 popup 避让）
  // 宽度按状态自适应（调用方传入）：译文划词最简（两按钮），选区态紧凑（三按钮），已有标注态展开笔触/颜色行
  const computePopupPosition = useCallback((rect: DOMRect, width: number): { x: number; y: number } => {
    const pad = 8;
    let x = rect.left + rect.width / 2 - width / 2;
    x = Math.max(pad, Math.min(x, window.innerWidth - width - pad));
    let y = rect.top - PAPER_ANNO_POPUP_HEIGHT - 10;
    if (y < pad) {
      y = Math.min(rect.bottom + 10, window.innerHeight - PAPER_ANNO_POPUP_HEIGHT - pad);
    }
    return { x, y };
  }, []);

  // 单击（折叠选区）命中已有高亮：caretRangeFromPoint 取点击点，逐条 isPointInRange 检测
  const hitTestAnnotation = useCallback(
    (x: number, y: number): { annotation: BookNote; range: Range } | null => {
      const caret = document.caretRangeFromPoint?.(x, y);
      if (!caret) return null;
      for (const annotation of annotations ?? []) {
        const ranges = annotationRangesRef.current.get(annotation.id);
        if (!ranges) continue;
        for (const range of ranges) {
          try {
            if (range.isPointInRange(caret.startContainer, caret.startOffset)) {
              return { annotation, range };
            }
          } catch {
            // 节点已脱离文档等情况，跳过
          }
        }
      }
      return null;
    },
    [annotations],
  );

  // 选区 → 新建标注弹窗（左键划词与右键句选共用）；选区无法锚定（如落在代码块）时不弹窗
  const openCreatePopupForRange = useCallback(
    (range: Range) => {
      const container = contentRef.current;
      if (!container) return;
      const clamped = clampRangeToContainer(container, range);
      const anchor = clamped ? rangeToAnchor(container, clamped) : null;
      // 选区含公式时优先结构化路径（data-latex 回解精确 LaTeX），Agent 拿到源码而非扁平 KaTeX 文本
      const text = (clamped ? rangeToStructuredText(clamped) : null) ?? clamped?.toString() ?? "";
      if (clamped && anchor && text.trim()) {
        setPopupState({
          kind: "create",
          cfi: serializeAnchor(anchor),
          text,
          context: extractContext(container, clamped),
          position: computePopupPosition(clamped.getBoundingClientRect(), PAPER_ANNO_POPUP_WIDTH_COMPACT),
        });
      }
    },
    [computePopupPosition, setPopupState],
  );

  // 译文区划词 → 完整弹窗（T2/T3）：复制/Ask AI 用中文选中文本；标亮经对齐把中文选区映射为
  // 英文锚点（原文永远唯一事实源：cfi/text/context 一律英文）。有词级对齐时锚点精确到词（T3），
  // 否则句吸附（T2）；无对齐/映射失败的段 highlight=null（弹窗标亮按钮禁用）。
  // el 为对照模式的译文 div 或译文模式的译文块；range 为其内部选区。
  const openTranslationPopup = useCallback(
    (el: Element, range: Range) => {
      console.debug(`[zh-dbg0] enter ${el.tagName}.${el.className}`);
      const container = contentRef.current;
      if (!container) return;
      const clamped = clampRangeToContainer(el, range);
      const text = clamped?.toString() ?? "";
      if (!clamped || !text.trim()) return;
      // 块索引：对照模式反查译文 div 归属表；译文模式按块枚举定位（el 本身就是块）
      const blocks = listBlocks(container);
      let blockIndex = -1;
      if (el.hasAttribute("data-translation")) {
        for (const [b, div] of buildTranslationDivMap(container, blocks)) {
          if (div === el) {
            blockIndex = b;
            break;
          }
        }
      } else {
        blockIndex = blocks.indexOf(el);
      }
      // blockIndex 只用于 DOM / cfi。翻译和对齐都用源块序号。
      const srcBlock = bindPaperBlocks(blocks, sourceBlocks)[blockIndex];
      const align = srcBlock ? translation?.alignments.get(srcBlock.index) : undefined;
      const stored = srcBlock ? translation?.texts.get(srcBlock.index) : undefined;
      if (
        !el.hasAttribute("data-translation") &&
        (isRawPaperCell(el) || (srcBlock && !stored)) &&
        el.contains(range.endContainer)
      ) {
        openCreatePopupForRange(clamped);
        return;
      }

      let highlight: CrossHighlight | null = null;
      if (align && stored && srcBlock) {
        const live = el.textContent ?? "";
        const s = offsetFromBlockStart(el, clamped.startContainer, clamped.startOffset);
        const e = offsetFromBlockStart(el, clamped.endContainer, clamped.endOffset);
        let mapped: SrcRange | null = null;
        // T3 词级精确路径：live 选区偏移换算回 stored 坐标（一致时直接用；否则公式归一 +
        // 词 token 下标对应，含公式块也能精确），词级映射出英文精确词区间（划中文几个字 → 英文精确词区间）
        const alignW = translation?.wordAlignments.get(srcBlock.index);
        if (alignW && alignW.length > 0) {
          const normL = normalizeLiveElement(el);
          const normS = normalizeMathText(stored);
          console.debug(
            `[zh-dbg] ${JSON.stringify({
              liveEq: live === stored,
              lTok: tokenizeWords(normL.text).length,
              sTok: tokenizeWords(normS.text).length,
              lSpans: normL.spans.length,
              sSpans: normS.spans.length,
              storedHead: stored.slice(0, 40),
              liveHead: live.slice(0, 40),
            })}`,
          );
          const storedRange = live === stored ? { start: s, end: e } : mapOffsetsMathAware(normL, normS, s, e);
          if (storedRange) mapped = mapTgtRangeToSrc(align, storedRange.start, storedRange.end, alignW);
          console.debug(`[zh-dbg2] ${JSON.stringify({ blockIndex, storedRange, mapped })}`);
        }
        if (!mapped) {
          // T2 句级降级路径：句吸附（划一半中文也映射到整个英文句），再按句索引换算回 stored 译文偏移
          // （live 与 stored 可能差一个 KaTeX 重排/oneLine 折叠；句数对不上时直接用原偏移，live===stored 时恒正确）
          const liveSpans = segmentSentences(live);
          const snapped = snapRangeToSentences(liveSpans, s, e);
          if (snapped) {
            const si = liveSpans.findIndex((sp) => sp.start === snapped.start);
            const ei = liveSpans.findIndex((sp) => sp.end === snapped.end);
            const storedSpans = segmentSentences(stored);
            let ts = snapped.start;
            let te = snapped.end;
            if (si !== -1 && ei !== -1 && storedSpans.length === liveSpans.length) {
              ts = storedSpans[si].start;
              te = storedSpans[ei].end;
            }
            mapped = mapTgtRangeToSrc(align, ts, te);
          }
        }
        if (mapped) {
          // cfi 统一存 live 英文块 DOM 坐标（与英文侧标注一致：anchorToRanges/mapSegment 均按
          // live 坐标消费）。摘录中的完整公式保留源 LaTeX，避免重复的 KaTeX 展示文本。
          // 对照模式取真实英文块（排除内嵌译文 div）；译文模式英文不在 DOM，按源文虚拟重建
          // （buildVirtualLiveSrc，与 rehype-katex 同源的 textContent 结构）。换算失败 highlight=null
          // （显式降级，不写源坐标——源坐标会被下游当 live 坐标消费，三处错开）。
          const enBlock = el.hasAttribute("data-translation") ? blocks[blockIndex] : null;
          const liveEl = enBlock ?? buildVirtualLiveSrc(srcBlock);
          const normLive = normalizeLiveElement(liveEl, enBlock ? "[data-translation]" : undefined);
          const normSource = normalizeMathText(srcBlock.sourceText);
          const liveOffsets = mapSourceOffsetsToLive(normSource, normLive, mapped.ss, mapped.se);
          const enText = liveOffsets ? paperSourceQuote(normSource, normLive, liveOffsets.start, liveOffsets.end) : "";
          if (liveOffsets && enText.trim()) {
            highlight = {
              cfi: serializeAnchor({ v: 1, segments: [{ b: blockIndex, s: liveOffsets.start, e: liveOffsets.end }] }),
              text: enText,
              context: {
                before: normLive.raw.slice(Math.max(0, liveOffsets.start - PAPER_CONTEXT_LENGTH), liveOffsets.start),
                after: normLive.raw.slice(liveOffsets.end, liveOffsets.end + PAPER_CONTEXT_LENGTH),
              },
            };
          }
        }
      }
      setPopupState({
        kind: "translation",
        text,
        highlight,
        position: computePopupPosition(clamped.getBoundingClientRect(), PAPER_ANNO_POPUP_WIDTH_COMPACT),
      });
    },
    [computePopupPosition, setPopupState, translation, sourceBlocks, openCreatePopupForRange],
  );

  // 左键 mouseup：有效选区 → 新建弹窗；折叠选区 → 命中已有高亮则回显弹窗，否则收起
  const handleMouseUp = useCallback(
    (event: React.MouseEvent) => {
      if (event.button !== 0 || !onCreateAnnotation) return;
      const container = contentRef.current;
      if (!container) return;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      if (range) {
        const startElement =
          range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
        // 对照模式译文 div 划词：完整弹窗（译文不参与块枚举，标亮走句对齐映射而非锚点路径）
        const translationEl = startElement?.closest("[data-translation]");
        if (translationEl) {
          openTranslationPopup(translationEl, range);
          return;
        }
        // 保留原文的独立块（含文献、原始表格）可直接标注。译文块须经对齐。
        if (viewMode === "translated") {
          const block = findBlockForNode(container, range.startContainer);
          if (block) openTranslationPopup(block, range);
          return;
        }
        openCreatePopupForRange(range);
        return;
      }
      const hit = hitTestAnnotation(event.clientX, event.clientY);
      if (hit) {
        setPopupState({
          kind: "existing",
          annotation: hit.annotation,
          position: computePopupPosition(hit.range.getBoundingClientRect(), PAPER_ANNO_POPUP_WIDTH),
        });
      } else {
        setPopupState(null);
      }
    },
    [
      onCreateAnnotation,
      computePopupPosition,
      hitTestAnnotation,
      setPopupState,
      openCreatePopupForRange,
      openTranslationPopup,
      viewMode,
    ],
  );

  // 右键：命中已有标注 → 回显弹窗（优先，与单击路径一致）；否则选中所在句 → 走新建弹窗路径
  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      if (!onCreateAnnotation) return; // 标注交互禁用时不接管右键
      const target = event.target;
      if (target instanceof Element && target.closest("img, pre, a")) return; // 链接/图片/代码块保留系统菜单
      const hit = hitTestAnnotation(event.clientX, event.clientY);
      if (hit) {
        event.preventDefault();
        setPopupState({
          kind: "existing",
          annotation: hit.annotation,
          position: computePopupPosition(hit.range.getBoundingClientRect(), PAPER_ANNO_POPUP_WIDTH),
        });
        return;
      }
      // 译文 div 不参与块枚举（句选无法锚定）：保留系统菜单（译文划词标亮走左键选区路径）
      if (target instanceof Element && target.closest("[data-translation]")) return;
      const found = locateSentenceAtPoint(event.clientX, event.clientY);
      if (!found || viewMode === "translated") return; // 不在句子上（或译文模式禁止句选新建）：保留系统菜单
      event.preventDefault();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(found.range);
      openCreatePopupForRange(found.range);
    },
    [
      onCreateAnnotation,
      hitTestAnnotation,
      computePopupPosition,
      setPopupState,
      locateSentenceAtPoint,
      openCreatePopupForRange,
      viewMode,
    ],
  );

  // 与书籍一致，滚动只清临时高亮。延迟仅作用于悬浮，不拦滚轮、选区或右键。
  const handleScroll = useCallback(() => {
    if (popupRef.current) setPopupState(null);
    hoverResumeAtRef.current = performance.now() + HOVER_SCROLL_IDLE_MS;
    if (hoverRangeRef.current || cancelPendingHoverRef.current) clearHover();
    if (scrollRef.current) paperScrollMemory.set(paperDir, scrollRef.current.scrollTop);
    // 转跳后驻留判定：用户手势滚动且偏离基线超阈值 → 清栈隐按钮（程序滚动不置位手势，天然排除）
    if (showJumpBack && userGestureRef.current && baselineRef.current !== null && scrollRef.current) {
      if (Math.abs(scrollRef.current.scrollTop - baselineRef.current) > DWELL_THRESHOLD) {
        jumpStackRef.current = [];
        setShowJumpBack(false);
      }
    }
  }, [setPopupState, clearHover, paperDir, showJumpBack]);

  const closePopup = useCallback(() => setPopupState(null), [setPopupState]);

  // 新建模式点高亮：支持移动端传入指定颜色直接标亮并展开批注抽屉
  const handlePopupHighlight = useCallback(
    async (overrideColor?: HighlightColor) => {
      const current = popupRef.current;
      if (!current) return;
      const draft =
        current.kind === "create"
          ? { cfi: current.cfi, text: current.text, context: current.context }
          : current.kind === "translation" && current.highlight
            ? current.highlight
            : null;
      if (!draft) return;
      const defaults = readDefaultStyleColor();
      const style = overrideColor ? "highlight" : defaults.style;
      const color = overrideColor ?? defaults.color;
      const created = await onCreateAnnotation?.({
        cfi: draft.cfi,
        text: draft.text,
        style,
        color,
        note: "",
        context: draft.context,
      });
      window.getSelection()?.removeAllRanges();
      if (popupRef.current !== current) return;
      if (created) {
        setPopupState({ kind: "existing", annotation: created, position: current.position });
      } else {
        setPopupState(null);
      }
    },
    [onCreateAnnotation, setPopupState],
  );

  // 已有模式改笔触/颜色（立即落库 + 弹窗内回显）
  const handlePopupStyleColorChange = useCallback(
    (style: HighlightStyle, color: HighlightColor) => {
      const current = popupRef.current;
      if (!current || current.kind !== "existing") return;
      onUpdateAnnotation?.(current.annotation.id, { style, color });
      setPopupState({ ...current, annotation: { ...current.annotation, style, color } });
    },
    [onUpdateAnnotation, setPopupState],
  );

  // 保存评论：仅"已有标注"回显态可写（更新评论，保存后关闭弹窗）
  const handlePopupSaveNote = useCallback(
    (note: string) => {
      const current = popupRef.current;
      if (!current || current.kind !== "existing") return;
      onUpdateAnnotation?.(current.annotation.id, { note });
      window.getSelection()?.removeAllRanges();
      // 异步期间弹窗可能已切换/关闭，只在仍是同一弹窗时关闭
      if (popupRef.current === current) setPopupState(null);
    },
    [onUpdateAnnotation, setPopupState],
  );

  const handlePopupCopy = useCallback(() => {
    const current = popupRef.current;
    if (!current) return;
    const text = current.kind === "existing" ? (current.annotation.text ?? "") : current.text;
    if (text) {
      navigator.clipboard?.writeText(text);
      toast.success("已复制");
    }
    window.getSelection()?.removeAllRanges();
    setPopupState(null);
  }, [setPopupState]);

  const handlePopupDelete = useCallback(() => {
    const current = popupRef.current;
    if (current?.kind === "existing") {
      onDeleteAnnotation?.(current.annotation.id);
    }
    setPopupState(null);
  }, [onDeleteAnnotation, setPopupState]);

  // Ask AI：选中文本/标注原文/译文划词作为 quote 注入论文助手输入框
  const handlePopupQuoteToChat = useCallback(() => {
    const current = popupRef.current;
    if (!current) return;
    const text = current.kind === "existing" ? (current.annotation.text ?? "") : current.text;
    if (text) onQuoteToChat?.(text);
    window.getSelection()?.removeAllRanges();
    setPopupState(null);
  }, [onQuoteToChat, setPopupState]);

  // 参考文献条目点击（P2）：命中含 #ref-N 锚点的块上抛开卡片；
  // 链接/图片/代码块/按钮保持原行为（P1 的 #ref-N 正文链接走 PaperLink 路径，与本代理互不干扰）
  const handleContentClick = useCallback(
    (event: React.MouseEvent) => {
      if (!onReferenceClick) return;
      const container = contentRef.current;
      const target = event.target;
      if (!container || !(target instanceof Element) || !container.contains(target)) return;
      if (target.closest("a[href], img, pre, button")) return;
      const block = target.closest("p, li");
      if (!block || !container.contains(block)) return;
      const anchor = block.querySelector('a[id^="ref-"]');
      if (!anchor?.id) return;
      onReferenceClick(anchor.id, block.getBoundingClientRect());
    },
    [onReferenceClick],
  );

  return (
    <>
      <div
        ref={scrollRef}
        className="relative h-full min-h-0 overflow-y-auto"
        onMouseUp={handleMouseUp}
        onTouchEnd={
          isMobile
            ? () => {
                window.setTimeout(() => {
                  const sel = window.getSelection();
                  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
                  handleMouseUp({ button: 0, clientX: 0, clientY: 0 } as React.MouseEvent);
                }, 140);
              }
            : undefined
        }
        onMouseMove={handleMouseMove}
        onMouseLeave={clearHover}
        onContextMenu={handleContextMenu}
        onScroll={handleScroll}
        onClick={handleContentClick}
        onWheel={markUserGesture}
        onTouchStart={markUserGesture}
        onPointerDown={handleScrollbarPointerDown}
      >
        <div
          ref={contentRef}
          className="paper-content prose prose-neutral dark:prose-invert mx-auto max-w-3xl prose-headings:scroll-mt-4 prose-img:rounded-lg px-8 py-6"
          style={{
            fontSize: fontSize != null ? `${fontSize}px` : undefined,
            lineHeight: lineHeight ?? undefined,
            fontFamily: fontFamily || undefined,
          }}
        >
          {hasMetadata && <MetadataBlock metadata={metadata} viewMode={viewMode} translatedMeta={translatedMeta} />}
          {markdownContent}
        </div>
        {showJumpBack && !isMobile && (
          <div className="pointer-events-none sticky bottom-0 z-20 h-0">
            <JumpBackButton onClick={handleJumpBack} />
          </div>
        )}
        {hoverRects && (
          <div aria-hidden className="pointer-events-none absolute inset-0 z-10">
            {hoverRects.map((rect) => (
              <div
                key={`${rect.x}-${rect.y}`}
                className="paper-sentence-hover-rect"
                style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
              />
            ))}
          </div>
        )}
      </div>
      {popup && (
        <PaperAnnotationPopup
          x={popup.position.x}
          y={popup.position.y}
          annotation={popup.kind === "existing" ? popup.annotation : null}
          highlightDisabled={popup.kind === "translation" && !popup.highlight}
          highlightDisabledReason="该段尚无句对齐"
          onCopy={handlePopupCopy}
          onQuoteToChat={handlePopupQuoteToChat}
          onHighlight={() => void handlePopupHighlight()}
          onSelectColorHighlight={(color) => void handlePopupHighlight(color)}
          onQuickNote={() => {
            const text = popup.kind === "existing" ? (popup.annotation.text ?? "") : popup.text;
            if (text) onCreateQuickNote?.(text);
          }}
          selectedText={popup.kind === "existing" ? (popup.annotation.text ?? "") : popup.text}
          mobileBookId={paperIdForMobile}
          onChangeStyleColor={handlePopupStyleColorChange}
          onSaveNote={handlePopupSaveNote}
          onDelete={popup.kind === "existing" ? handlePopupDelete : undefined}
          onClose={closePopup}
        />
      )}
      {imagePreview && (
        <ImagePreviewOverlay image={imagePreview} onClose={() => setImagePreview(null)} onQuote={onQuoteImageToChat} />
      )}
    </>
  );
});

export default PaperReader;
