import type { PaperBlock } from "./paper-blocks";

/**
 * 运行在 rehypeRaw 之前。此刻 Markdown 表格已经是元素，原始 HTML 还是 raw 节点。
 * 标记只存在于渲染层，不能改变源文、译本 hash 或已保存的 DOM 锚点。
 */
interface TableNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: TableNode[];
}

export function rehypePaperTables() {
  return (tree: TableNode) => {
    for (const node of tree.children ?? []) {
      if (node.type === "element" && node.tagName === "table") {
        node.properties = { ...node.properties, "data-paper-gfm": "1" };
      }
    }
  };
}

export function isRawPaperCell(element: Element): boolean {
  return element.matches("td, th") && !element.closest("table")?.hasAttribute("data-paper-gfm");
}

/**
 * 下标是 listBlocks 的 DOM 序号，值的 index 才是译本与对齐文件里的源序号。
 * 原始表格的单元格占用原文批注坐标，但不占用翻译源序号。GFM 表格仍逐格匹配。
 * 元素结构与源不一致时停止配对，避免用别段的文字创建标注。脚注区不参与配对。
 */
export function bindPaperBlocks(
  elements: readonly Element[],
  sources: readonly PaperBlock[] | null | undefined,
): (PaperBlock | undefined)[] {
  const result: (PaperBlock | undefined)[] = new Array(elements.length);
  if (!sources?.length) return result;
  let i = 0;
  for (let b = 0; b < elements.length && i < sources.length; b++) {
    const el = elements[b];
    if (isRawPaperCell(el)) continue;
    const source = sources[i];
    if (el.localName !== (source.kind === "image" ? "p" : source.kind) || el.closest("[data-footnotes]")) break;
    result[b] = source;
    i++;
  }
  return result;
}
