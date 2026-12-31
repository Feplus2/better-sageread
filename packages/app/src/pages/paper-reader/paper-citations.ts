/** 文内引用和译文共用纯文本坐标。目标、标签和样式均取自源文，模型只接触本块的顺序标记。 */
export interface SourceCitation {
  start: number;
  label: string;
  target: string;
  superscript: boolean;
}

export const CITATION_TARGET = /^#(?:ref-\d+|bib-pdf-[\w.-]+)$/;
const MARKER = /⟦C(\d+)⟧/g;
const marker = (index: number) => `⟦C${index + 1}⟧`;

export function maskPaperCitations(source: string, links?: SourceCitation[]): string {
  if (!links?.length) return source;
  let out = "";
  let cursor = 0;
  for (const [i, link] of links.entries()) {
    out += source.slice(cursor, link.start) + marker(i);
    cursor = link.start + link.label.length;
  }
  return out + source.slice(cursor);
}

/** 丢失、重复、换序或伪造目标时整块留给续翻，不能按数字猜位置。 */
export function decodePaperCitations(
  translated: string,
  links?: SourceCitation[],
): { text: string; citationOffsets?: number[] } | null {
  if (/\]\(\s*#(?:ref-|bib-pdf-)|<a\b[^>]*(?:href|id)\s*=\s*["']?#?(?:ref-|bib-pdf-)/i.test(translated)) return null;
  if (!links?.length) return /⟦C\d+⟧/.test(translated) ? null : { text: translated };
  const citationOffsets: number[] = [];
  let text = "";
  let cursor = 0;
  for (const match of translated.matchAll(MARKER)) {
    const i = citationOffsets.length;
    if (i >= links.length || match[0] !== marker(i)) return null;
    text += translated.slice(cursor, match.index);
    citationOffsets.push(text.length);
    text += links[i].label;
    cursor = match.index + match[0].length;
  }
  if (citationOffsets.length !== links.length) return null;
  text += translated.slice(cursor);
  return { text, citationOffsets };
}

/** 仅在生成视图时插入链接，译本、句词对齐和批注仍用纯文本偏移。 */
export function renderPaperCitations(text: string, links: SourceCitation[], offsets: number[]): string | null {
  if (!Array.isArray(offsets) || links.length !== offsets.length) return null;
  let out = "";
  let cursor = 0;
  for (const [i, link] of links.entries()) {
    const at = offsets[i];
    if (!Number.isSafeInteger(at) || at < cursor || !text.startsWith(link.label, at)) return null;
    if (!CITATION_TARGET.test(link.target)) return null;
    const label = link.label.replace(/[\\[\]`*_<>]/g, "\\$&");
    const token = `[${label}](${link.target})`;
    out += text.slice(cursor, at) + (link.superscript ? `<sup>${token}</sup>` : token);
    cursor = at + link.label.length;
  }
  return out + text.slice(cursor);
}
