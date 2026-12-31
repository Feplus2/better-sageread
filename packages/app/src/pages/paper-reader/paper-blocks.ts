/**
 * 论文源文本切块器（翻译管线地基）+ 译文/对照视图源文本重建。
 *
 * 源块序号用于翻译与对齐。页面批注使用 listBlocks 的 DOM 序号，由 bindPaperBlocks 对应。
 *   段落 → p、ATX/Setext 标题 → h1-h6、列表项 → li（嵌套列表归入最外层 li）、
 *   引用块 → blockquote（其内段落归入）、表格 → 逐单元格 td/th（首行 th，DOM 顺序）。
 *   $$ 公式与代码块渲染为 pre/div（不在 listBlocks 选择器内），不占用块序号；
 *   图片独占段仍是 p 块（占位对齐），标记 kind="image" 且不可翻译。
 * sourceText 为 DOM textContent 等口径的纯文本（行内公式保留 $...$，图片/硬换行无文本贡献），
 * 与锚点偏移处于同一文本空间；一致性测试见 scripts/test-paper-blocks-consistency.mjs。
 *
 * 原始 HTML 表格不进入翻译源块，页面仍保留可标注的单元格。Markdown 表格逐格翻译。
 * 脚注定义（[^id]: …，P1 起契约产物可含）：mdast footnoteDefinition 不占块序号，
 *   翻译经 fn:<id> 独立键（extractPaperFootnotes / paper-translation-service），
 *   视图重建在 collectEdits 里按 identifier 查表，不挤占正文块序号。
 */

import katex from "katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { CITATION_TARGET, type SourceCitation, renderPaperCitations } from "./paper-citations";
import { MATH_SEGMENT_RE } from "./paper-cross-anchor";
import { splitPaperMarkdown } from "./paper-metadata";

export type PaperBlockKind =
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "li"
  | "blockquote"
  | "th"
  | "td"
  | "image";

export interface PaperBlock {
  /** 翻译源块序号（不含原始 HTML 表格） */
  index: number;
  kind: PaperBlockKind;
  /** DOM textContent 等口径的块文本（行内公式保留 $...$） */
  sourceText: string;
  /** GFM 渲染时才插入的脚注序号，不改变旧译本、对齐与正文的纯文本坐标。 */
  footnoteRefs?: { at: number; label: string }[];
  /** 图片独占段、空块等为 false（不占翻译批次，但仍占块序号） */
  translatable: boolean;
}

export type PaperViewMode = "original" | "translated" | "bilingual";

/** 宽松的 mdast 节点（GFM 表格/数学/脚注节点不在标准联合类型内，统一按结构访问） */
interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  url?: string;
  /** footnoteDefinition 的归一化标识符（GFM 脚注） */
  identifier?: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/** LF 归一 + 去 frontmatter 后的正文（重建时 head 原样拼回） */
function splitBody(markdown: string): { head: string; body: string } {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  // body 经 parsePaperMarkdown 归一化后不再是原串后缀，head 须由 splitPaperMarkdown 正面给出
  return splitPaperMarkdown(normalized);
}

/** mdast → DOM textContent 等口径纯文本：图片/原始 HTML 无文本贡献，硬换行与源内换行一样是 "\n" 文本节点，行内/行间公式保留 $ 定界 */
function extractText(node: MdNode, note?: (id: string, at: number) => void, start = 0): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
      return node.value ?? "";
    case "inlineMath":
      return `$${node.value ?? ""}$`;
    case "math":
      return `$$${node.value ?? ""}$$`;
    case "break":
      // react-markdown 渲染 <br> 后紧跟一个 "\n" 文本节点（textContent 口径包含它）
      return "\n";
    case "footnoteReference":
      if (node.identifier) note?.(node.identifier, start);
      return "";
    case "image":
    case "imageReference":
    case "html":
      return "";
    default:
      return (node.children ?? []).reduce((text, child) => text + extractText(child, note, start + text.length), "");
  }
}

/** 枚举正文顶层节点，产出按源顺序排列的翻译块序列 */
function collectBlocks(
  children: MdNode[],
  onBlock?: (index: number, node: MdNode, text: string) => void,
): PaperBlock[] {
  const blocks: PaperBlock[] = [];
  const footnoteNumbers = new Map<string, string>();
  const push = (node: MdNode, kind: PaperBlockKind) => {
    const footnoteRefs: NonNullable<PaperBlock["footnoteRefs"]> = [];
    const sourceText = extractText(node, (id, at) => {
      // GFM 按首次引用顺序编号，重复引用沿用同一个序号。
      const label = footnoteNumbers.get(id) ?? String(footnoteNumbers.size + 1);
      footnoteNumbers.set(id, label);
      footnoteRefs.push({ at, label });
    });
    onBlock?.(blocks.length, node, sourceText);
    const block: PaperBlock = {
      index: blocks.length,
      kind,
      sourceText,
      translatable: kind !== "image" && !!sourceText.trim(),
    };
    if (footnoteRefs.length) block.footnoteRefs = footnoteRefs;
    blocks.push(block);
  };
  for (const node of children) {
    switch (node.type) {
      case "heading": {
        push(node, `h${node.depth ?? 1}` as PaperBlockKind);
        break;
      }
      case "paragraph": {
        const imageOnly = (node.children ?? []).every(
          (child) =>
            child.type === "image" ||
            child.type === "imageReference" ||
            child.type === "break" ||
            (child.type === "text" && !(child.value ?? "").trim()),
        );
        push(node, imageOnly ? "image" : "p");
        break;
      }
      case "list":
        for (const item of node.children ?? []) {
          push(item, "li");
        }
        break;
      case "blockquote": {
        push(node, "blockquote");
        break;
      }
      case "table":
        (node.children ?? []).forEach((row, rowIndex) => {
          for (const cell of row.children ?? []) {
            push(cell, rowIndex === 0 ? "th" : "td");
          }
        });
        break;
      default:
        // code/math/html/thematicBreak/definition：渲染产物不在 listBlocks 选择器内，不占块序号
        break;
    }
  }
  return blocks;
}

/** 把 paper.md 切成保持旧译本序号的源文本块 */
export function cutPaperBlocks(markdown: string): PaperBlock[] {
  const { body } = splitBody(markdown);
  const tree = parser.parse(body) as unknown as MdNode;
  return collectBlocks(tree.children ?? []);
}

/** 同 extractText 的坐标。只接受 Markdown 中有明确文献目标的链接。 */
function sourceCitations(node: MdNode): SourceCitation[] {
  const links: SourceCitation[] = [];
  let cursor = 0;
  let superscript = false;
  const visit = (part: MdNode) => {
    if (part.type === "html") {
      if (part.value === "<sup>") superscript = true;
      if (part.value === "</sup>") superscript = false;
      return;
    }
    if (part.type === "link" && part.url && CITATION_TARGET.test(part.url)) {
      const label = extractText(part);
      if (label) links.push({ start: cursor, label, target: part.url, superscript });
      cursor += label.length;
    } else if (part.children) {
      for (const child of part.children) visit(child);
    } else {
      cursor += extractText(part).length;
    }
  };
  visit(node);
  return links;
}

const refText = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
const REF_START = /^<a id="(ref-(\d+)|bib-pdf-[\w.-]+)"><\/a>/;

function referenceRows(raw?: string | null): unknown[] {
  if (!raw) return [];
  try {
    const doc = JSON.parse(raw);
    const rows = Array.isArray(doc) ? doc : doc?.references;
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** 只保留原文与编号均可核实的独立文献段。标题之后仍可能有正文，不按章节截断。 */
export function planPaperTranslation(markdown: string, referencesJson?: string | null) {
  const preserved = new Set<number>();
  const citations = new Map<number, SourceCitation[]>();
  const rows = referenceRows(referencesJson);
  const byText = new Map<string, number | null | undefined>();
  const numbers = new Set<number>();
  const duplicates = new Set<number>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || !("n" in row) || !("raw" in row)) continue;
    const { n, raw } = row;
    if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) {
      if (numbers.has(n)) duplicates.add(n);
      numbers.add(n);
    } else if (n !== null) continue;
    if (typeof raw !== "string") continue;
    const key = refText(raw);
    if (key.length >= 20) byText.set(key, byText.has(key) ? undefined : n);
  }

  const { body } = splitBody(markdown);
  const anchors = new Map<string, number>();
  for (const match of body.matchAll(/<a id="(ref-\d+|bib-pdf-[\w.-]+)">/g)) {
    anchors.set(match[1], (anchors.get(match[1]) ?? 0) + 1);
  }
  const tree = parser.parse(body) as unknown as MdNode;
  const blocks = collectBlocks(tree.children ?? [], (index, node, text) => {
    const links = sourceCitations(node);
    if (links.length) citations.set(index, links);
    if (node.type !== "paragraph" || node.children?.[0]?.type !== "html") return;
    const raw = body.slice(node.position?.start.offset, node.position?.end.offset);
    const anchor = REF_START.exec(raw);
    if (!anchor || anchors.get(anchor[1]) !== 1) return;
    if (/<a\b|!\[|<table\b|\[\^|\]\(#/i.test(raw.slice(anchor[0].length))) return;
    const n = byText.get(refText(text));
    if (n === undefined || (n !== null && duplicates.has(n))) return;
    if (anchor[2] ? n === Number(anchor[2]) : n === null) preserved.add(index);
  });
  return { blocks, preserved, citations };
}

// ─── 脚注提取（翻译管线用；脚注不占块序号，以 fn:<id> 独立键入译本） ───

/** 脚注定义（[^id]: 内容） */
export interface PaperFootnote {
  /** GFM 归一化标识符（mdast footnoteDefinition.identifier） */
  id: string;
  /** 脚注源文本（多段以 \n 连接；行内公式保留 $...$，与块源文本同口径） */
  text: string;
}

/** 提取正文中的脚注定义（含孤儿定义；文档顺序）。无脚注返回空数组 */
export function extractPaperFootnotes(markdown: string): PaperFootnote[] {
  if (!markdown.includes("[^")) return [];
  const { body } = splitBody(markdown);
  const tree = parser.parse(body) as unknown as MdNode;
  const footnotes: PaperFootnote[] = [];
  for (const node of tree.children ?? []) {
    if (node.type !== "footnoteDefinition" || !node.identifier) continue;
    const text = (node.children ?? [])
      .map((child) => extractText(child))
      .join("\n")
      .trim();
    if (text) footnotes.push({ id: node.identifier, text });
  }
  return footnotes;
}

// ─── 图表速跳提取（侧边栏「图表」tab 数据源，运行时解析，不入库） ───

/** 图表条目：编号徽章 + 图注 + 图片清单 + 块索引（译文查表/跳转锚点共用） */
export interface PaperFigureItem {
  kind: "figure" | "table";
  /** 编号（"3"）；无编号图为 null */
  num: string | null;
  /** 原始标签（Figure 3 / Fig. 1 / Table 2 / 图 1 / 表 2），列表徽章展示用 */
  label: string;
  /** 图注全文（剥掉标签前缀；无图注图为空串） */
  caption: string;
  /** 图片相对路径（images/xxx.jpg），文档顺序 */
  images: string[];
  /** 图注所在块索引（翻译源块口径；无图注时 = 首张图片所在块） */
  blockIndex: number;
  /** 跳转用 quote（图注首部 80 字符；无图注为空串） */
  quote: string;
}

/** 图/表标签前缀（"Fig. 1." / "Figure 3:" / "Table 1" / "图 2" / "表 4"）；分隔符仅 :：.．、 */
const FIG_LABEL_RE = /^(Figs?\.?|Figure|图)\s*(\d+)\s*([:：.．、])?\s*/i;
const TABLE_LABEL_RE = /^(Table|表)\s*(\d+)\s*([:：.．、])?\s*/i;

/**
 * 判定一行文本是否为图/表注：
 * - 有分隔符（:：.．、）即图注（"Figure 3: (a) ..." 的图注本身以子图引导，合法）；
 * - 无分隔符且余文以 "(" 开头的是子图标号（"Figure 1 (a)"），不算图注；
 * - 无分隔符时还要求余文足够长（排除裸标签与段内引用 "Fig. 1B shows..."——后者另有图近邻/表跟随约束兜底）；
 * - 返回编号、标签与剥离标签后的图注全文。
 */
function matchCaptionLine(line: string, re: RegExp): { num: string; label: string; caption: string } | null {
  const match = re.exec(line);
  if (!match) return null;
  const rest = line.slice(match[0].length).trim();
  if (!match[3] && rest.startsWith("(")) return null;
  if (!match[3] && rest.length < 12) return null;
  return { num: match[2], label: line.slice(0, match[0].length).trim(), caption: rest };
}

/** 表注约束：下一个"有效"顶层节点是表（html 注释如 <!-- page: N --> 跳过；MinerU 产物表为 <table> 原始块或 md 表） */
function nextIsTable(children: MdNode[], index: number, body: string): boolean {
  for (let i = index + 1; i < children.length; i++) {
    const node = children[i];
    if (node.type === "html") {
      const raw = body.slice(offsetOf(node.position?.start, node), offsetOf(node.position?.end, node)).trimStart();
      if (raw.startsWith("<!--")) continue;
      return raw.startsWith("<table");
    }
    if (node.type === "table") return true;
    return false;
  }
  return false;
}

/**
 * 提取论文中的图/表条目（与 collectBlocks 同一顶层遍历，块索引与 cutPaperBlocks 保持一致，须同步维护）。
 * 分组规则（对齐 MinerU VLM/pipeline 产物）：
 *   图片段连续积累为 pending 组；遇到带图注的段落（图注段落自身含图或与 pending 相邻）合组为编号图；
 *   表注段落后跟 <table> 块才算表；无图注的图组在遇标题/普通段落/文末时结算为"未编号图 N"。
 */
export function extractPaperFigures(markdown: string): PaperFigureItem[] {
  const { body } = splitBody(markdown);
  const tree = parser.parse(body) as unknown as MdNode;
  const children = tree.children ?? [];
  const items: PaperFigureItem[] = [];
  let blockIndex = 0;
  let pending: { images: string[]; blockIndex: number; quote?: string } | null = null;
  let unnumbered = 0;

  const flushUnnumbered = () => {
    if (pending && pending.images.length > 0) {
      unnumbered += 1;
      items.push({
        kind: "figure",
        num: null,
        label: `未编号图 ${unnumbered}`,
        caption: "",
        images: pending.images,
        blockIndex: pending.blockIndex,
        quote: "",
      });
    }
    pending = null;
  };

  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    switch (node.type) {
      case "heading":
        flushUnnumbered(); // 图组不跨小节
        blockIndex += 1;
        break;
      case "paragraph": {
        const myIndex = blockIndex;
        blockIndex += 1;
        const raw = body.slice(offsetOf(node.position?.start, node), offsetOf(node.position?.end, node));
        const images = [...raw.matchAll(IMAGE_REF_RE)]
          .map((m) => imageRefUrl(m[0]))
          .filter((url): url is string => !!url);
        const text = extractText(node).trim();
        const lastLine =
          text
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .at(-1) ?? "";
        const figCaption = matchCaptionLine(lastLine, FIG_LABEL_RE);
        if (figCaption && (images.length > 0 || pending)) {
          items.push({
            kind: "figure",
            num: figCaption.num,
            label: figCaption.label,
            caption: figCaption.caption,
            images: [...(pending?.images ?? []), ...images],
            blockIndex: myIndex,
            quote: lastLine.slice(0, 80),
          });
          pending = null;
          break;
        }
        const tableCaption = matchCaptionLine(lastLine, TABLE_LABEL_RE);
        if (tableCaption && nextIsTable(children, i, body)) {
          flushUnnumbered();
          items.push({
            kind: "table",
            num: tableCaption.num,
            label: tableCaption.label,
            caption: tableCaption.caption,
            images: [],
            blockIndex: myIndex,
            quote: lastLine.slice(0, 80),
          });
          break;
        }
        if (images.length > 0) {
          // flushUnnumbered（闭包）会写 pending，TS 控制流看不见——经显式类型局部变量重建
          const prev = pending as { images: string[]; blockIndex: number; quote?: string } | null;
          pending = { images: [...(prev?.images ?? []), ...images], blockIndex: prev?.blockIndex ?? myIndex };
        } else if (text) {
          flushUnnumbered(); // 普通文本段落截断图片组（产物中组图与图注恒相邻）
        }
        break;
      }
      case "list":
        blockIndex += (node.children ?? []).length;
        break;
      case "blockquote":
        blockIndex += 1;
        break;
      case "table":
        blockIndex += (node.children ?? []).reduce((sum, row) => sum + (row.children ?? []).length, 0);
        break;
      default:
        // html（含 <table> 原始块与页注释）/code/math：不占块序号
        break;
    }
  }
  flushUnnumbered();
  return items;
}

// ─── 视图重建 ───

interface Edit {
  start: number;
  end: number;
  text: string;
}

function offsetOf(point: { offset?: number } | undefined, node: MdNode): number {
  const offset = point?.offset;
  if (offset == null) throw new Error(`mdast 节点缺少 position.offset（type=${node.type}）`);
  return offset;
}

/** 节点"内容区"（第一个到最后一个子节点）：替换它可保留 #/>/| 等语法标记 */
function contentSpan(node: MdNode): { start: number; end: number } | null {
  const children = node.children ?? [];
  if (children.length === 0) return null;
  // GFM 自动链接偶尔生成没有 position 的合成文本节点。段落可安全使用完整范围，
  // 标题、表格等有语法边界的节点则保留原文，避免覆盖相邻块。
  const start = children[0].position?.start?.offset;
  const end = children.at(-1)?.position?.end?.offset;
  if (start != null && end != null) return { start, end };
  if (node.type !== "paragraph") return null;
  return { start: offsetOf(node.position?.start, node), end: offsetOf(node.position?.end, node) };
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 译文 HTML 在重建时烘焙：数学段用与 normalizeMathText 同一正则检出、KaTeX 服务端渲染为
 * .katex 元素（与 normalizeLiveElement 的占位对应天然一致），其余文本 escapeHtml。
 * 不再依赖 KaTeX auto-render 在客户端改 React 管理的 DOM（该做法会让译文 div 与
 * React 重渲染冲突、内容损坏，是跨语言映射错乱的根因）。
 */
export function renderTranslationHtml(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(MATH_SEGMENT_RE)) {
    const start = match.index;
    const raw = match[0];
    out += escapeHtml(text.slice(last, start));
    const display = raw.startsWith("$$");
    const inner = display ? raw.slice(2, -2) : raw.slice(1, -1);
    try {
      out += katex.renderToString(inner, { displayMode: display, throwOnError: true });
    } catch {
      out += escapeHtml(raw); // KaTeX 解析失败则保留源码文本（与 auto-render 的 throwOnError:false 同语义）
    }
    last = start + raw.length;
  }
  return out + escapeHtml(text.slice(last));
}

const TRANSLATION_DIV_CLASS = "paper-translation";
/**
 * 对照模式译文 div：内容必须 oneLine——div 以原始 HTML 块注入 markdown，CommonMark 的
 * HTML 块（<div> 起始）遇空行即终止，译文含空行（如图注 "B\n\n图1…"）会把后半段（含字面
 * </div>）拆成新的 markdown 段落，DOM 块枚举多于切块器、块索引自此整体错位。
 * oneLine 在 KaTeX 烘焙之前：$$...$$ 内换行折叠为空格不影响渲染；oneLine 后 live 文本与
 * stored 译文只差空白（换行→空格），由 token/句索引换算层处理（与译文模式同一语义）；
 * HTML 默认折叠空白，视觉无变化。
 */
const translationDiv = (text: string) =>
  `<div class="${TRANSLATION_DIV_CLASS}" data-translation>${renderTranslationHtml(oneLine(text))}</div>`;

const LIST_MARKER_RE = /^(\s*(?:[-+*]|\d+[.)])\s+)/;

// ─── 译文图片引用补回（译文模式硬保证） ───

/** markdown 图片引用（![alt](url) / ![alt](url "title")；MinerU 产物路径不含括号/空格，此正则够用） */
const IMAGE_REF_RE = /!\[[^\]]*\]\([^)]*\)/g;

/** 图片引用 token 中的 URL：判断译文是否已保留该图时按 URL 比对（容忍模型改写 alt 文本） */
const imageRefUrl = (token: string): string | null => /^!\[[^\]]*\]\(([^)\s"]+)/.exec(token)?.[1] ?? null;

// 补回脚注、图片时，比例估出的插入点可能正落在另一条 Markdown 链接或公式中。
// 文内引用已按来源逐个校验，优先保持引用与待补标记在原文中的先后次序。
const CITATION_TOKEN = /(?:<sup>)?\[(?:\\.|[^\]\\\n])+\]\((#(?:ref-\d+|bib-pdf-[\w.-]+))\)(?:<\/sup>)?/g;
function inlineBoundary(source: string, start: number, text: string, at: number): number {
  const original = [...source.matchAll(CITATION_TOKEN)];
  const links = [...text.matchAll(CITATION_TOKEN)];
  if (links.length === original.length && links.every((link, i) => link[1] === original[i][1])) {
    for (const [i, link] of links.entries()) {
      at = original[i].index < start ? Math.max(at, link.index + link[0].length) : Math.min(at, link.index);
    }
  }
  for (const re of [CITATION_TOKEN, IMAGE_REF_RE, FOOTNOTE_REF_RE, MATH_SEGMENT_RE]) {
    for (const token of text.matchAll(re)) {
      const end = token.index + token[0].length;
      if (at > token.index && at < end) at = at - token.index < end - at ? token.index : end;
    }
  }
  if (at > 0 && /[\uD800-\uDBFF]/.test(text[at - 1])) at++;
  return at;
}

/**
 * 译文图片引用补回：MinerU 常把图片与图注放同一段落块（A\n![](images/x.jpg)\nFig. 1. …），
 * 模型整块翻译后可能丢失 ![](...) 引用，导致译文模式图片消失。
 * 对源块 markdown 里的每个图片引用，若译文中不存在（按 URL 比对，容忍 alt 被改写）则按原相对位置补回：
 * 源块块首 → 译文块首、块尾 → 译文块尾、居中 → 按字符比例贴到最近空白之后（尽量原位）。
 * 居中图片的插入点先按原译文坐标统一计算、再从后往前插入，多图顺序与源块一致。
 */
export function restoreImageRefs(sourceMarkdown: string, translated: string): string {
  const missing: { token: string; start: number }[] = [];
  for (const match of sourceMarkdown.matchAll(IMAGE_REF_RE)) {
    const url = imageRefUrl(match[0]);
    if (url && translated.includes(url)) continue; // 译文已含该图（含 alt 被改写的情形）
    missing.push({ token: match[0], start: match.index });
  }
  if (missing.length === 0) return translated;

  const stripRefs = (text: string) => text.replace(IMAGE_REF_RE, "").trim();
  const head: string[] = [];
  const tail: string[] = [];
  const middle: { token: string; at: number; start: number }[] = [];
  for (const { token, start } of missing) {
    const before = stripRefs(sourceMarkdown.slice(0, start));
    const after = stripRefs(sourceMarkdown.slice(start + token.length));
    if (!before) {
      head.push(token);
    } else if (!after) {
      tail.push(token);
    } else {
      const at = Math.min(translated.length, Math.round((start / sourceMarkdown.length) * translated.length));
      middle.push({ token, at, start });
    }
  }

  let result = translated;
  // 居中图片：坐标基于原译文，从后往前插入（先入者坐标更大，不影响后入者），贴到最近的空白之后
  for (const { token, at, start } of [...middle].sort((a, b) => b.at - a.at)) {
    let insertAt = -1;
    for (let i = at; i < result.length; i += 1) {
      if (/\s/.test(result[i])) {
        insertAt = i + 1;
        break;
      }
    }
    if (insertAt === -1) {
      for (let i = at - 1; i >= 0; i -= 1) {
        if (/\s/.test(result[i])) {
          insertAt = i + 1;
          break;
        }
      }
    }
    if (insertAt !== -1 || result.includes("](#")) {
      insertAt = inlineBoundary(sourceMarkdown, start, result, insertAt === -1 ? at : insertAt);
    }
    result = insertAt === -1 ? `${result}\n${token}` : `${result.slice(0, insertAt)}${token} ${result.slice(insertAt)}`;
  }
  if (head.length > 0) result = `${head.join("\n")}\n${result}`;
  if (tail.length > 0) result = `${result}\n${tail.join("\n")}`;
  return result;
}

/** 脚注引用标记（[^id]；(?!:) 排除定义行首的 [^id]:） */
const FOOTNOTE_REF_RE = /\[\^([^\]\n]+)\](?!:)/g;

/**
 * 译文脚注引用补回（译文模式硬保证，与 restoreImageRefs 同思路）：
 * 模型整块翻译可能丢 [^id] 引用标记；丢失则 GFM 不渲染对应脚注定义，译文脚注成死文本。
 * 源块每个引用标记若译文缺失（按 token 逐字比对），按源内字符比例位置补回：
 * 就近贴空白之后（±12 字符窗口），吸附不到（CJK 译文无词间空白）按原位直插——
 * 上标引用位置略偏可接受，丢脚注区不可接受。
 */
export function restoreFootnoteRefs(sourceMarkdown: string, translated: string): string {
  const missing: { token: string; start: number }[] = [];
  const present = new Map<string, number>();
  for (const [token] of translated.matchAll(FOOTNOTE_REF_RE)) present.set(token, (present.get(token) ?? 0) + 1);
  for (const match of sourceMarkdown.matchAll(FOOTNOTE_REF_RE)) {
    const count = present.get(match[0]) ?? 0;
    if (count) present.set(match[0], count - 1);
    else missing.push({ token: match[0], start: match.index });
  }
  if (missing.length === 0) return translated;
  let result = translated;
  for (const { token, start } of [...missing].sort((a, b) => b.start - a.start)) {
    const at = Math.min(result.length, Math.round((start / Math.max(1, sourceMarkdown.length)) * translated.length));
    let insertAt = -1;
    for (let i = at; i < Math.min(result.length, at + 12); i++) {
      if (/\s/.test(result[i])) {
        insertAt = i + 1;
        break;
      }
    }
    if (insertAt === -1) {
      for (let i = at - 1; i >= Math.max(0, at - 12); i--) {
        if (/\s/.test(result[i])) {
          insertAt = i + 1;
          break;
        }
      }
    }
    insertAt = inlineBoundary(sourceMarkdown, start, result, insertAt === -1 ? at : insertAt);
    result = result.slice(0, insertAt) + token + result.slice(insertAt);
  }
  return result;
}

type CitationBlocks = Readonly<Record<string, { text: string; citationOffsets?: number[] }>>;

/** 枚举正文顶层节点并对每个有译文的可翻译块生成编辑（与 collectBlocks 同一遍历顺序） */
function collectEdits(
  body: string,
  children: MdNode[],
  translations: ReadonlyMap<number, string>,
  mode: Exclude<PaperViewMode, "original">,
  footnotes?: ReadonlyMap<string, string>,
  citationBlocks?: CitationBlocks,
): Edit[] {
  const edits: Edit[] = [];
  let index = 0;
  /** 取当前块译文；无译文/空白译文返回 null（该块保持原文） */
  const take = (node: MdNode): string | null => {
    const key = index++;
    const text = translations.get(key);
    if (!text?.trim()) return null;
    if (mode !== "translated") return text; // 双语模式原文自带引用
    const links = sourceCitations(node);
    const cached = citationBlocks?.[key];
    if (cached?.citationOffsets) {
      if (cached.text !== text) return null;
      return renderPaperCitations(text, links, cached.citationOffsets);
    }
    // 旧译本没有偏移。只有整段逐字相同时才可直接复用源位置。
    if (links.length && text === extractText(node)) {
      return renderPaperCitations(
        text,
        links,
        links.map((c) => c.start),
      );
    }
    return text;
  };
  // 对照模式顶层块的译文 div 前后都必须有空行：MinerU 产物常见"标题/引用与下一段无空行分隔"
  // （# H\nP 在 CommonMark 中是两个块），若只在 div 前补空行，</div> 与后续块粘连（单 \n），
  // HTML 块（<div> 起始）遇空行才终止，会把紧随的段落/标题吞成裸文本——DOM 块枚举少于
  // cutPaperBlocks，块索引自此整体错位（联动 hover/词对齐静默失效的根因）。div 尾部补 \n
  // 保证 </div> 后必为空行；后续块本就有空行时多一个换行对 markdown 无影响。
  const trailingDiv = (text: string) => `\n\n${translationDiv(text)}\n`;
  /** 译文模式内联引用补回：图片（restoreImageRefs）+ 脚注引用标记（restoreFootnoteRefs） */
  const restoreRefs = (source: string, text: string) => restoreFootnoteRefs(source, restoreImageRefs(source, text));
  for (const node of children) {
    const nodeStart = offsetOf(node.position?.start, node);
    const nodeEnd = offsetOf(node.position?.end, node);
    switch (node.type) {
      case "heading":
      case "paragraph": {
        const text = take(node);
        if (!text) break;
        const span = contentSpan(node);
        if (!span) break;
        if (mode === "translated") {
          const source = body.slice(nodeStart, nodeEnd);
          // 未通过条目核实的段仍参与翻译，独立落点必须留在段首。
          const anchor = REF_START.exec(source)?.[0] ?? "";
          edits.push({ ...span, text: anchor + oneLine(restoreRefs(source, text)) });
        } else {
          edits.push({ start: nodeEnd, end: nodeEnd, text: trailingDiv(text) });
        }
        break;
      }
      case "list":
        for (const item of node.children ?? []) {
          const text = take(item);
          if (!text) continue;
          const start = offsetOf(item.position?.start, item);
          const end = offsetOf(item.position?.end, item);
          if (mode === "translated") {
            // 译文模式：保留原列表标记，整块压平为单行（嵌套列表文本已并入该块译文）
            const marker = body.slice(start, end).match(LIST_MARKER_RE)?.[0] ?? "- ";
            edits.push({ start, end, text: `${marker}${oneLine(restoreRefs(body.slice(start, end), text))}` });
          } else {
            // 对照模式：译文 div 追加在 li 末尾（li 内部，不占块序号；原文偏移不受影响）
            edits.push({ start: end, end, text: translationDiv(text) });
          }
        }
        break;
      case "blockquote": {
        const text = take(node);
        if (!text) break;
        if (mode === "translated") {
          const quoted = restoreRefs(body.slice(nodeStart, nodeEnd), text)
            .split("\n")
            .map((line) => `> ${line.trim()}`)
            .join("\n");
          edits.push({ start: nodeStart, end: nodeEnd, text: quoted });
        } else {
          edits.push({ start: nodeEnd, end: nodeEnd, text: trailingDiv(text) });
        }
        break;
      }
      case "table":
        for (const row of node.children ?? []) {
          for (const cell of row.children ?? []) {
            const text = take(cell);
            if (!text) continue;
            const span = contentSpan(cell);
            if (!span) continue;
            if (mode === "translated") {
              // 单元格内换行与 | 会破坏表格行，压单行并转义管道符
              const restored = restoreRefs(body.slice(span.start, span.end), text);
              edits.push({ ...span, text: oneLine(restored).replace(/\|/g, "\\|") });
            } else {
              edits.push({ start: span.end, end: span.end, text: ` ${translationDiv(text)}` });
            }
          }
        }
        break;
      case "footnoteDefinition": {
        // 脚注定义：不占块序号（不调 take()），译文按 fn:<id> 键查表
        const text = node.identifier ? footnotes?.get(node.identifier) : undefined;
        if (!text?.trim()) break;
        if (mode === "translated") {
          // 保留 [^id]: 标记，内容区整块换译文（单行化；公式 $...$ 随重建再渲染）
          const span = contentSpan(node);
          if (!span) break;
          edits.push({ ...span, text: oneLine(text) });
        } else {
          // 对照模式：译文 div 内联进首段末尾（留在定义内部渲染进脚注区，不占块序号）
          const first = (node.children ?? [])[0];
          if (!first) break;
          const end = offsetOf(first.position?.end, first);
          edits.push({ start: end, end, text: ` ${translationDiv(text)}` });
        }
        break;
      }
      default:
        break;
    }
  }
  return edits;
}

/**
 * 对照导出用 markdown（导出专用，与 buildPaperViewMarkdown 的对照模式并列）：
 * 可翻译块后以 markdown 原生形式插入译文——普通块/引用块后插入 `> 译文` 引用块、
 * 列表项内缩进续行 `  > 译文`、表格单元格内 `<br> 译文`。
 * 公式保持 $...$ 文本（不烘焙 KaTeX HTML），译文中的图片引用清除（原文块已带图）：
 * 导出文档要可编辑、由 md 阅读器原生渲染，对照 div（HTML）只服务阅读区与 HTML 导出。
 */
export function buildPaperBilingualExportMarkdown(
  markdown: string,
  translations: ReadonlyMap<number, string>,
  footnotes?: ReadonlyMap<string, string>,
): string {
  const { head, body } = splitBody(markdown);
  const tree = parser.parse(body) as unknown as MdNode;
  const clean = (text: string) =>
    oneLine(text)
      .replace(IMAGE_REF_RE, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  const edits: Edit[] = [];
  let index = 0;
  /** 取当前块译文（清理图片引用后）；无译文/空白译文返回 null */
  const take = (): string | null => {
    const text = translations.get(index);
    index += 1;
    return text?.trim() ? clean(text) : null;
  };
  for (const node of tree.children ?? []) {
    const nodeEnd = offsetOf(node.position?.end, node);
    switch (node.type) {
      case "heading":
      case "paragraph":
      case "blockquote": {
        const text = take();
        if (!text) break;
        edits.push({ start: nodeEnd, end: nodeEnd, text: `\n\n> ${text}` });
        break;
      }
      case "list":
        for (const item of node.children ?? []) {
          const text = take();
          if (!text) continue;
          const start = offsetOf(item.position?.start, item);
          const end = offsetOf(item.position?.end, item);
          // 译文作为列表项续行内容（缩进对齐标记宽度），不破坏列表结构
          const marker = body.slice(start, end).match(LIST_MARKER_RE)?.[0] ?? "- ";
          const indent = " ".repeat(marker.trimEnd().length + 1);
          edits.push({ start: end, end, text: `\n${indent}> ${text}` });
        }
        break;
      case "table":
        for (const row of node.children ?? []) {
          for (const cell of row.children ?? []) {
            const text = take();
            if (!text) continue;
            const span = contentSpan(cell);
            if (!span) continue;
            // 单元格内：原文 <br> 译文（单行，转义管道符）
            edits.push({
              start: span.start,
              end: span.end,
              text: `${body.slice(span.start, span.end)} <br> ${text.replace(/\|/g, "\\|")}`,
            });
          }
        }
        break;
      case "footnoteDefinition": {
        // 脚注定义（不占块序号，不调 take()）：译文以定义续块形式 indented 收进脚注区
        const text = node.identifier ? footnotes?.get(node.identifier) : undefined;
        if (!text?.trim()) break;
        edits.push({ start: nodeEnd, end: nodeEnd, text: `\n\n    > ${text}` });
        break;
      }
      default:
        break;
    }
  }
  let result = body;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return head + result;
}

/**
 * 用译文重建一份交给 PaperReader 渲染的 markdown（原文永远是唯一事实源，不落盘）。
 * 译文模式：可翻译块替换为译文（语法标记/公式/代码/图片原样保留；译文丢失的图片引用按原位补回，
 * 见 restoreImageRefs），块数量与顺序不变；
 * 对照模式：可翻译块后插入 <div class="paper-translation" data-translation>（listBlocks 同级排除，
 * 块索引与原文枚举一致，标注/搜索/TOC 不错位）。
 * 脚注定义（[^id]: …）不占块序号，译文经 footnotes（id → 译文）按 identifier 查表替换/追加。
 */
export function buildPaperViewMarkdown(
  markdown: string,
  translations: ReadonlyMap<number, string>,
  mode: Exclude<PaperViewMode, "original">,
  footnotes?: ReadonlyMap<string, string>,
  citationBlocks?: CitationBlocks,
): string {
  const { head, body } = splitBody(markdown);
  const tree = parser.parse(body) as unknown as MdNode;
  const edits = collectEdits(body, tree.children ?? [], translations, mode, footnotes, citationBlocks);
  let result = body;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return head + result;
}
