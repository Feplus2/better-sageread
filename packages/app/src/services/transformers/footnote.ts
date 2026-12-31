import type { Transformer } from "./types";

/**
 * 部分 EPUB 的脚注标记位于公式内。转换后 mtext 里只剩无属性的 a，
 * 链接保留在 TeX 文本中。仅恢复能与同章脚注双向核对的本地编号，
 * 不把 TeX 当作 HTML 解析，也不替换原书文件。
 */
function restoreMathFootnotes(content: string): string {
  if (!content.includes("&lt;a epub:type=") || !content.includes("fnref_")) return content;
  const doc = new DOMParser().parseFromString(content, "application/xhtml+xml");
  if (doc.querySelector("parsererror")) return content;

  let changed = false;
  for (const math of doc.querySelectorAll("math")) {
    const ann = math.querySelector('annotation[encoding="application/x-tex"]');
    const tex = ann?.textContent;
    if (!ann || !tex || math.getAttribute("alttext") !== tex) continue;
    const match = /<a epub:type="noteref" id="fnref_(\d+)" href="#fn_\1">([①-⑳])<\/a>/.exec(tex);
    if (!match || tex.indexOf("<a ") !== tex.lastIndexOf("<a ")) continue;
    const [source, n, mark] = match;
    const ref = `fnref_${n}`;
    const id = `fn_${n}`;
    const links = math.querySelectorAll("mtext > a");
    const anchor = links[0];
    if (
      links.length !== 1 ||
      !anchor ||
      anchor.attributes.length ||
      anchor.children.length ||
      anchor.textContent !== mark
    )
      continue;
    const notes = doc.querySelectorAll(`#${id}`);
    const back = notes[0]?.querySelector(`a[href="#${ref}"]`);
    if (notes.length !== 1 || back?.textContent !== mark || doc.getElementById(ref)) continue;

    const link = doc.createElementNS("http://www.w3.org/1999/xhtml", "a");
    link.id = ref;
    link.setAttribute("href", `#${id}`);
    link.setAttributeNS("http://www.idpf.org/2007/ops", "epub:type", "noteref");
    link.textContent = mark;
    anchor.replaceWith(link);
    ann.textContent = tex.replace(source, mark);
    math.setAttribute("alttext", ann.textContent);
    changed = true;
  }
  return changed ? new XMLSerializer().serializeToString(doc) : content;
}

export const footnoteTransformer: Transformer = {
  name: "footnote",

  transform: async (ctx) => {
    let result = restoreMathFootnotes(ctx.content);
    result = result.replace(
      /<aside\s+epub:type\s*=\s*["'](footnote|endnote|note|rearnote)["']([^>]*)>/gi,
      '<aside class="epubtype-footnote" epub:type="$1"$2>',
    );
    return result;
  },
};
