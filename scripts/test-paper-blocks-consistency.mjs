// 切块器 ↔ 渲染器一致性测试（翻译管线工程不变量）：
// react-dom/server 用与 PaperReader 相同的 remark/rehype 链渲染 fixture（akter2026atscale/paper.md），
// jsdom 中跑 listBlocks 枚举，与 cutPaperBlocks 输出逐块比对（数量一致、文本归一化后相等）；
// 再验证译文/对照重建产物的锚点安全性（块枚举不漂移、译文 div 被排除）。
// 运行：node scripts/test-paper-blocks-consistency.mjs
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pnpmDir = join(root, "node_modules", ".pnpm");
const esbuildPkg = readdirSync(pnpmDir).find((d) => d.startsWith("esbuild@"));
if (!esbuildPkg) throw new Error("node_modules/.pnpm 下未找到 esbuild，请先 pnpm install");
const esbuild = await import(
  pathToFileURL(join(pnpmDir, esbuildPkg, "node_modules", "esbuild", "lib", "main.js")).href
);

const outDir = mkdtempSync(join(tmpdir(), "paper-consistency-"));
const bundle = async (entry, name) => {
  const outfile = join(outDir, name);
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    outfile,
  });
  return import(pathToFileURL(outfile).href);
};

const { JSDOM } = await import("jsdom");
// remark 链的 decode-named-character-reference 在模块顶层调用 document.createElement，node 下用 jsdom 垫片
const dom = new JSDOM("<!doctype html><html><body></body></html>");
// remark/rehype 链在模块顶层依赖浏览器全局（decode-named-character-reference / hast-util-raw），用 jsdom 垫片
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;

const [{ renderPaperBody }, blocksMod, anchorsMod, metadataMod, sentencesMod] = await Promise.all([
  bundle(join(root, "packages/app/scripts/render-paper-entry.tsx"), "render-paper-entry.mjs"),
  bundle(join(root, "packages/app/src/pages/paper-reader/paper-blocks.ts"), "paper-blocks.mjs"),
  bundle(join(root, "packages/app/src/pages/paper-reader/paper-anchors.ts"), "paper-anchors.mjs"),
  bundle(join(root, "packages/app/src/pages/paper-reader/paper-metadata.ts"), "paper-metadata.mjs"),
  bundle(join(root, "packages/app/src/pages/paper-reader/paper-sentences.ts"), "paper-sentences.mjs"),
]);
const { cutPaperBlocks, buildPaperViewMarkdown } = blocksMod;
const { listBlocks, verifyPaperQuote, anchorToRanges } = anchorsMod;
const { bindPaperBlocks, isRawPaperCell } = await bundle(
  join(root, "packages/app/src/pages/paper-reader/paper-block-map.ts"),
  "paper-block-map.mjs",
);
globalThis.NodeFilter = dom.window.NodeFilter;
const { parsePaperMarkdown } = metadataMod;
const { segmentSentences } = sentencesMod;
const { normalizeMathText, normalizeLiveElement, mapSourceOffsetsToLive, mapOffsetsMathAware, paperSourceQuote } =
  await bundle(join(root, "packages/app/src/pages/paper-reader/paper-cross-anchor.ts"), "paper-cross-anchor.mjs");

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL - ${name}: ${error.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** DOM 侧归一化：KaTeX 双份渲染产物（MathML + HTML）替换回 annotation 里的 TeX 源，再折叠空白 */
function normalizeDomText(el) {
  const clone = el.cloneNode(true);
  for (const katex of clone.querySelectorAll(".katex")) {
    const annotation = katex.querySelector('annotation[encoding="application/x-tex"]');
    katex.replaceWith(dom.window.document.createTextNode(annotation ? annotation.textContent : ""));
  }
  return clone.textContent.replace(/\s+/g, " ").trim();
}

/** 源侧归一化：去掉 extractText 为公式保留的 $ 定界（DOM 侧已还原为裸 TeX），再折叠空白 */
const normalizeSrcText = (text) => text.replace(/\$+/g, "").replace(/\s+/g, " ").trim();

/** 渲染正文并在 jsdom 容器中跑 listBlocks 枚举 */
function enumerateDomBlocks(markdown) {
  const { body } = parsePaperMarkdown(markdown.replace(/\r\n?/g, "\n"));
  const html = renderPaperBody(body);
  const container = dom.window.document.createElement("div");
  container.innerHTML = html;
  return listBlocks(container);
}

const fixturePath = join(root, "fixtures/papers/akter2026atscale/paper.md");
const markdown = (await readFile(fixturePath, "utf8")).replace(/\r\n?/g, "\n");
const cutterBlocks = cutPaperBlocks(markdown);
const domBlocks = enumerateDomBlocks(markdown);

console.log(`fixture 块数：切块器 ${cutterBlocks.length} / DOM 枚举 ${domBlocks.length}`);

check("块数量一致（切块器 vs listBlocks DOM 枚举）", () => {
  assert(cutterBlocks.length === domBlocks.length, `切块器 ${cutterBlocks.length} 块 vs DOM ${domBlocks.length} 块`);
});

check("每块文本归一化后相等", () => {
  assert(cutterBlocks.length === domBlocks.length, "块数不一致，跳过逐块比对");
  const mismatches = [];
  for (let i = 0; i < cutterBlocks.length; i++) {
    const src = normalizeSrcText(cutterBlocks[i].sourceText);
    const domText = normalizeDomText(domBlocks[i]);
    if (src !== domText) {
      mismatches.push(
        `块 ${i}（${cutterBlocks[i].kind}）:\n  源: ${src.slice(0, 120)}\n  DOM: ${domText.slice(0, 120)}`,
      );
    }
  }
  assert(mismatches.length === 0, `${mismatches.length} 块不一致：\n${mismatches.slice(0, 5).join("\n")}`);
});

// ─── 重建产物锚点安全性（假译文全量填充） ───
// 部分块用含空行/单字母行的多段译文：图注类译文的真实形态（用户实测 "B\n\n图1…"、"C\n\nD"），
// 钉死"HTML 块遇空行终止 → 译文拆出新段落 → DOM 块枚举多于切块器"的回归（229 vs 226）。
const translations = new Map();
for (const block of cutterBlocks) {
  if (!block.translatable) continue;
  const i = block.index;
  if (i % 10 === 3) translations.set(i, `B\n\n译文${i} 第二段`);
  else if (i % 10 === 7) translations.set(i, "C\n\nD");
  else if (i % 5 === 4) translations.set(i, `译文${i} 第一段\n\n第二段`);
  else translations.set(i, `译文${i}`);
}
/** 译文 div 内容的期望形态（translationDiv 内 oneLine：换行折叠为空格） */
const oneLine = (text) => text.replace(/\s*\n\s*/g, " ").trim();

check("对照模式：块枚举不漂移，译文 div 全部被 [data-translation] 排除", () => {
  const rebuilt = buildPaperViewMarkdown(markdown, translations, "bilingual");
  const blocks = enumerateDomBlocks(rebuilt);
  assert(blocks.length === cutterBlocks.length, `对照模式块数 ${blocks.length} ≠ 原文 ${cutterBlocks.length}`);
  const container = dom.window.document.createElement("div");
  const { body } = parsePaperMarkdown(rebuilt);
  container.innerHTML = renderPaperBody(body);
  const divs = container.querySelectorAll("[data-translation]");
  assert(divs.length === translations.size, `译文 div 数 ${divs.length} ≠ 译文体块数 ${translations.size}`);
  // 含空行译文不得拆出新段落：每个 div 文本即 oneLine 后的完整译文（未被空行截断）
  const divTexts = new Set(Array.from(divs, (div) => div.textContent));
  for (const [index, text] of translations) {
    assert(divTexts.has(oneLine(text)), `块 ${index} 译文 div 内容被空行拆散: ${JSON.stringify(text.slice(0, 40))}`);
  }
  for (let i = 0; i < cutterBlocks.length; i++) {
    const src = normalizeSrcText(cutterBlocks[i].sourceText);
    const domText = normalizeDomText(blocks[i]);
    // p/h/blockquote 的译文在兄弟 div 中（块文本逐字不变）；li/td/th 的译文追加在块尾（原文保持前缀）
    assert(
      domText === src || domText.startsWith(src),
      `块 ${i} 原文部分被扰动：\n  源: ${src.slice(0, 100)}\n  DOM: ${domText.slice(0, 120)}`,
    );
  }
});

check("译文模式：块数与原文一致，不可翻译块（图片）文本不变", () => {
  const rebuilt = buildPaperViewMarkdown(markdown, translations, "translated");
  const blocks = enumerateDomBlocks(rebuilt);
  assert(blocks.length === cutterBlocks.length, `译文模式块数 ${blocks.length} ≠ 原文 ${cutterBlocks.length}`);
  for (let i = 0; i < cutterBlocks.length; i++) {
    if (cutterBlocks[i].translatable) continue;
    const src = normalizeSrcText(cutterBlocks[i].sourceText);
    const domText = normalizeDomText(blocks[i]);
    assert(domText === src, `不可翻译块 ${i} 被改动：\n  源: ${src}\n  DOM: ${domText}`);
  }
});

// ─── 粘连块回归（self-driving labs 实测根因）："# H\nP" 无空行分隔在 CommonMark 中是两个块，
// 对照模式在标题尾插入译文 div 时若 div 后与下一块粘连（单 \n），HTML 块会把下一块吞成裸文本，
// DOM 块枚举少于切块器、块索引整体错位。译文 div 尾部补 \n 后两侧枚举必须重新严格一致。
check("对照模式：标题/段落无空行分隔（粘连块）时块枚举仍与切块器一致", () => {
  const glued = [
    "# Glued Title",
    "Glued abstract paragraph one. Second sentence stays.",
    "",
    "Normal paragraph after blank line.",
    "",
    "## Glued Section",
    "Glued intro paragraph under section.",
    "",
    "> Glued quote block.",
    "# Glued heading after quote",
    "",
    "Tail paragraph.",
  ].join("\n");
  const gluedBlocks = cutPaperBlocks(glued);
  assert(gluedBlocks.length === 8, `前置假设：粘连用例应切出 8 块，实际 ${gluedBlocks.length}`);
  const gluedTranslations = new Map(gluedBlocks.filter((b) => b.translatable).map((b) => [b.index, `译文${b.index}`]));
  const rebuilt = buildPaperViewMarkdown(glued, gluedTranslations, "bilingual");
  const blocks = enumerateDomBlocks(rebuilt);
  assert(
    blocks.length === gluedBlocks.length,
    `对照模式粘连块场景块数 ${blocks.length} ≠ 切块器 ${gluedBlocks.length}`,
  );
  for (let i = 0; i < gluedBlocks.length; i++) {
    const src = normalizeSrcText(gluedBlocks[i].sourceText);
    const domText = normalizeDomText(blocks[i]);
    assert(
      domText === src || domText.startsWith(src),
      `块 ${i} 被吞或扰动：\n  源: ${src.slice(0, 60)}\n  DOM: ${domText.slice(0, 60)}`,
    );
  }
});

// ─── T2 句级对齐的 DOM 映射前提 ───

/** 与 paper-reader.tsx 的 buildTranslationDivMap 同算法：取"文档顺序上最后一个起点在 div 之前的块" */
function buildTranslationDivMap(container) {
  const blocks = listBlocks(container);
  const map = new Map();
  let cursor = 0;
  for (const div of Array.from(container.querySelectorAll("[data-translation]"))) {
    while (
      cursor < blocks.length &&
      div.compareDocumentPosition(blocks[cursor]) & 2 /* PRECEDING（祖先/前序兄弟均成立） */
    ) {
      cursor += 1;
    }
    if (cursor > 0) map.set(cursor - 1, div);
  }
  return map;
}

check("对照模式：译文 div → 块索引映射全部正确（T2 映射高亮/划词标亮的定位前提）", () => {
  const rebuilt = buildPaperViewMarkdown(markdown, translations, "bilingual");
  const container = dom.window.document.createElement("div");
  const { body } = parsePaperMarkdown(rebuilt);
  container.innerHTML = renderPaperBody(body);
  const divMap = buildTranslationDivMap(container);
  // 假译文含块索引（译文${index}）：div 文本（oneLine 后）直接回证归属块
  assert(divMap.size === translations.size, `映射到的译文 div 数 ${divMap.size} ≠ 译文体块数 ${translations.size}`);
  const mismatches = [];
  for (const [index, div] of divMap) {
    const expected = translations.has(index) ? oneLine(translations.get(index)) : null;
    if (expected === null || div.textContent !== expected) {
      mismatches.push(
        `div 归属块 ${index}，但文本为 ${div.textContent?.slice(0, 30)}（期望 ${expected?.slice(0, 30)}）`,
      );
    }
  }
  assert(mismatches.length === 0, `${mismatches.length} 个译文 div 归属错位：\n${mismatches.slice(0, 5).join("\n")}`);
});

check("译文模式：可翻译块的 DOM 文本即对应块译文（块索引对齐，T2 句级精确高亮前提）", () => {
  const rebuilt = buildPaperViewMarkdown(markdown, translations, "translated");
  const blocks = enumerateDomBlocks(rebuilt);
  const mismatches = [];
  for (let i = 0; i < cutterBlocks.length; i++) {
    if (!cutterBlocks[i].translatable) continue;
    if (normalizeDomText(blocks[i]) !== oneLine(translations.get(i))) {
      mismatches.push(
        `块 ${i}: DOM "${normalizeDomText(blocks[i]).slice(0, 30)}" ≠ ${oneLine(translations.get(i)).slice(0, 30)}`,
      );
    }
  }
  assert(mismatches.length === 0, `${mismatches.length} 块译文错位：\n${mismatches.slice(0, 5).join("\n")}`);
});

check("句索引换算：oneLine 折叠换行后切句结果不变（T2 stored ↔ live 偏移换算前提）", () => {
  const oneLine = (text) => text.replace(/\s*\n\s*/g, " ").trim();
  const samples = [
    "First sentence here. Second follows closely.\n第三句是中文内容。第四句接着展开。\nFifth one ends here.",
    "单行无换行的句子。Still same line.",
    "Multi\nline\nbreaks. 中文\n换行\n也多。End.",
  ];
  for (const text of samples) {
    const a = segmentSentences(text);
    const b = segmentSentences(oneLine(text));
    assert(a.length === b.length, `句数漂移: ${a.length} vs ${b.length}（${text.slice(0, 40)}…）`);
    for (let i = 0; i < a.length; i++) {
      const sa = text.slice(a[i].start, a[i].end).replace(/\s+/g, " ");
      const sb = oneLine(text).slice(b[i].start, b[i].end).replace(/\s+/g, " ");
      assert(sa === sb, `第 ${i} 句内容漂移:\n  ${sa}\n  ${sb}`);
    }
  }
});

const mixedTables = [
  "Before the table.",
  '<table class="source"><tr><th>Raw</th><th>Units</th></tr><tr><td>42</td><td>V</td></tr></table>',
  "After the raw table.",
  "| Cell | Value |\n|---|---|\n| Sodium | 3 |",
  "<TABLE><tr><td>End</td></tr></TABLE>",
  "Final paragraph.",
].join("\n\n");
for (const mode of ["original", "bilingual", "translated"]) {
  check(`${mode}：HTML 与 GFM 表格交错，只排除原始表格的单元格，保留原文锚点`, () => {
    const src = cutPaperBlocks(mixedTables);
    const zh = new Map(src.map((x) => [x.index, `译段${x.index}`]));
    const doc = mode === "original" ? mixedTables : buildPaperViewMarkdown(mixedTables, zh, mode);
    const els = enumerateDomBlocks(doc);
    const map = bindPaperBlocks(els, src);
    assert(els.length === 12 && src.length === 7, `Unexpected table sizes ${els.length}/${src.length}`);
    const expected = [0, null, null, null, null, 1, 2, 3, 4, 5, null, 6];
    for (let b = 0; b < els.length; b++) {
      assert((map[b]?.index ?? null) === expected[b], `block mismatch at DOM ${b}`);
      assert(isRawPaperCell(els[b]) === (expected[b] === null), `cell type ${b}`);
      if (mode === "translated" && map[b])
        assert(els[b].textContent.trim() === zh.get(map[b].index), `wrong translation ${b}`);
    }
    assert(els[3].textContent === "42", "raw table cell mutated");
    const anchor = { v: 1, segments: [{ b: 3, s: 0, e: 1 }] };
    assert(anchorToRanges(els[3].parentElement, anchor, els)?.[0].toString() === "4", "raw cell offsets");
    assert(map[5].index === 1 && map[11].index === 6, "post-table indices");
    const noHeading = bindPaperBlocks(els, [{ ...src[0], kind: "h1" }, ...src.slice(1)]);
    assert(!noHeading.some(Boolean), "unmatched structure must not create new anchors");
  });
}

check("脚注按首次出现编号，重复序号、前后选词和整句标点回读与 DOM 相同", () => {
  const doc = "First[^z].\n\nA[^y][^z]word and $x^2$ after[^y].\n\nThird[^z].\n\n[^y]: Y\n\n[^z]: Z";
  const src = cutPaperBlocks(doc);
  const els = enumerateDomBlocks(doc);
  const block = src[1];
  assert(block.sourceText === "Aword and $x^2$ after.", "序号不能污染旧译本");
  assert(block.footnoteRefs.map((r) => r.label).join() === "2,1,2", "编号顺序错误");
  assert(block.footnoteRefs.map((r) => r.at).join() === "1,1,21", "源坐标错误");
  const clean = normalizeMathText(block.sourceText);
  const live = normalizeLiveElement(els[1]);
  assert(live.text === clean.text && live.raw.startsWith("A21word") && live.raw.endsWith("after2."), "DOM 归一失败");
  for (const [i, words] of [
    [1, ["after"]],
    [2, ["Third", "Third."]],
  ]) {
    const orig = normalizeMathText(src[i].sourceText);
    const rendered = normalizeLiveElement(els[i]);
    for (const word of words) {
      const start = orig.raw.indexOf(word);
      const offsets = mapSourceOffsetsToLive(orig, rendered, start, start + word.length);
      const back = mapOffsetsMathAware(rendered, orig, offsets.start, offsets.end);
      assert(orig.raw.slice(back.start, back.end) === word, word);
      assert(rendered.raw.slice(offsets.start, offsets.end) === (word === "Third." ? "Third1." : word), word);
    }
  }
  const adjacent = "A[^n][^m]word.\n\n[^m]: M\n\n[^n]: N";
  const from = normalizeMathText("Aword.");
  const to = normalizeLiveElement(enumerateDomBlocks(adjacent)[0]);
  assert(
    mapSourceOffsetsToLive(from, to, 0, 1)?.end === 1 && mapSourceOffsetsToLive(from, to, 1, 5)?.start === 3,
    "两侧词边界",
  );
  assert(!mapOffsetsMathAware(to, from, 1, 3), "单选脚注序号不可当正文");
});

check("整段映射保留首尾公式、脚注数字与标点，摘录中每个公式只保留一份原始 LaTeX", () => {
  const md = "$^{1,2}$ Data with $x^2$[^a] and units $m^2$.\n\nA final term $u_3$.\n\n[^a]: reference.";
  const sources = cutPaperBlocks(md);
  const els = enumerateDomBlocks(md);
  for (const [i, text] of ["$^{1,2}$ Data with $x^2$1 and units $m^2$.", "A final term $u_3$."].entries()) {
    const source = normalizeMathText(sources[i].sourceText);
    const live = normalizeLiveElement(els[i]);
    const all = mapSourceOffsetsToLive(source, live, 0, source.raw.length);
    assert(all?.start === 0 && all.end === live.raw.length, "整段丢失首尾");
    const back = mapOffsetsMathAware(live, source, all.start, all.end);
    assert(back?.start === 0 && back.end === source.raw.length, "逆向坐标错误");
    assert(paperSourceQuote(source, live, all.start, all.end) === text, "公式重复或脚注消失");
  }
});

check("连续中文中补回脚注和图片不能截断普通引用、上标引用、图片路径或公式", () => {
  for (const [source, first] of [
    ["Consider [7](#ref-7) and[^n] examples from the paper.", false],
    ["Evidence[^n] is supported by [7](#ref-7).", true],
    ["A reference <sup>[7](#ref-7)</sup>[^n] and other comparisons.", false],
    ["See [7](#ref-7) for ![sample](imgs/a.png) confirmation[^n].", false],
  ]) {
    const text = "见文献7。";
    const view = buildPaperViewMarkdown(`${source}\n\n[^n]: note`, new Map([[0, text]]), "translated", undefined, {
      0: { text, citationOffsets: [3] },
    });
    const block = enumerateDomBlocks(view)[0];
    assert(view.indexOf("[^n]") < view.indexOf("[7]") === first, view);
    assert(
      block.querySelector("a[href='#ref-7']")?.textContent === "7" && block.querySelector("[data-footnote-ref]"),
      view,
    );
    if (source.includes("<sup>")) assert(block.querySelector("sup > a[href='#ref-7']"), view);
    if (source.includes("![")) assert(block.querySelector("img")?.getAttribute("src") === "imgs/a.png", view);
  }
  const restored = blocksMod.restoreFootnoteRefs("Long enough[^z] text[^z] end.", "能量为$x^2+y^2$。[^z]");
  assert(restored.includes("$x^2+y^2$") && restored.split("[^z]").length === 3, restored);
});

check("原位置有效但文本错误时核对唯一摘录，遇到重复、丢失或同段重复时挂起", () => {
  const old = { v: 1, segments: [{ b: 0, s: 0, e: 4 }] };
  assert(!anchorsMod.parseAnchor(JSON.stringify({ v: 1, segments: [{ b: 0.5, s: 0, e: 2 }] })), "小数块号禁止访问 DOM");
  const checkQuote = (lines) => verifyPaperQuote(old, "body", lines.length, (b) => lines[b]);
  assert(checkQuote(["body", "body"]) === old, "preserve existing valid coordinates");
  const fixed = checkQuote(["else", "new body text"]);
  assert(fixed?.segments[0].b === 1 && fixed.segments[0].s === 4 && fixed.segments[0].e === 8, "unique recovery");
  assert(!checkQuote(["else", "body", "body"]) && !checkQuote(["else", "body body"]), "ambiguous quote");
  assert(!checkQuote(["gone"]), "missing quote");
  assert(
    verifyPaperQuote(
      old,
      "$x$",
      1,
      () => "xx",
      () => true,
    ) === old,
    "structured formula",
  );
  assert(old.segments[0].b === 0, "must not mutate cfi");
});

rmSync(outDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length > 0 ? 1 : 0);
