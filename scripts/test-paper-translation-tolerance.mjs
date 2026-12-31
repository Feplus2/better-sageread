// 翻译服务批次容错单测（paper-translation-service.ts）：esbuild 打包 + 打桩 tauri/ai 依赖 → node 断言
// 覆盖：单批解析失败 → 严格 JSON 措辞重试 1 次 → 仍失败跳过该批并计数、继续后续批次（不整体中止）；
//       重试成功不计失败；被跳过的块不落盘，续翻（force=false）自动补齐。
// 运行：node scripts/test-paper-translation-tolerance.mjs
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

const outDir = mkdtempSync(join(tmpdir(), "paper-translation-"));
const dataDir = join(outDir, "appdata"); // 模拟 appDataDir（books/{paperId}/translation-zh.json 落在这里）
globalThis.__testDataDir = dataDir;

// 模型行为开关（并发安全：按 prompt 内容判定，不依赖调用顺序——服务 3 路并发处理批次，
// 早期 FIFO 行为队列会被 worker 调度打乱，是 2026-08 测试漂移的根因）：
// alwaysFailIfIncludes：命中文本的批次首次+重试都返回垃圾；failOnceIfIncludes：命中批次仅首次（非严格措辞）失败
let alwaysFailIfIncludes = null;
let citationReply = null;
let interceptBatch = null;
let failOnceIfIncludes = null;
const calls = [];
// 术语表通道：独立记录（不占批次行为开关，calls 语义不变=批次调用）
const glossaryCalls = [];
let glossaryBehavior = "ok"; // "ok" 返回两条术语；"bad" 返回垃圾（验证抽取失败不阻断翻译）
globalThis.__mockGenerateText = async ({ prompt }) => {
  if (prompt.includes("学术翻译术语专家")) {
    glossaryCalls.push(prompt);
    if (glossaryBehavior === "bad") return { text: "这不是合法 JSON……" };
    return {
      text: JSON.stringify([
        { src: "rock-salt", tgt: "岩盐" },
        { src: "spinel", tgt: "尖晶石" },
      ]),
    };
  }
  calls.push(prompt);
  const strict = prompt.includes("严格合法的 JSON");
  if (alwaysFailIfIncludes && prompt.includes(alwaysFailIfIncludes)) {
    return { text: "这不是合法 JSON（bad control character in string literal …）" };
  }
  if (!strict && failOnceIfIncludes && prompt.includes(failOnceIfIncludes)) {
    return { text: "这不是合法 JSON（bad control character in string literal …）" };
  }
  const jsonText = prompt.slice(prompt.indexOf("待翻译内容：") + "待翻译内容：".length).trim();
  const batch = JSON.parse(jsonText);
  if (interceptBatch) return interceptBatch(batch);
  if (citationReply) return { text: JSON.stringify(batch.map((b) => ({ ...b, text: citationReply(b) }))) };
  if (prompt.includes("MISSING_BLOCK")) return { text: "[]" };
  if (prompt.includes("DUPLICATE_BLOCK")) return { text: JSON.stringify([batch[0], batch[0]]) };
  // 脚注批次（fn 字符串键契约）与正文块批次（index 数字键）分流
  if (batch.length > 0 && typeof batch[0].fn === "string") {
    return { text: JSON.stringify(batch.map((b) => ({ fn: b.fn, text: `脚注译文${b.fn}` }))) };
  }
  return { text: JSON.stringify(batch.map((b) => ({ index: b.index, text: `译文${b.index}` }))) };
};

// 打桩：tauri path/fs（node fs 实现到临时目录）、模型工厂、ai.generateText
const STUBS = {
  "@/services/ai-usage-service": "export const recordAuxUsage = () => undefined;",
  "@/services/paper-service": "export const listPapers = async () => [];",
  "@/utils/fetch": 'export const fetchWithTimeout = () => { throw new Error("unexpected network"); };',
  "@/ai/providers/factory": `
    export const getUtilityModel = () => ({ providerId: "mock", modelId: "mock" });
    export const createModelInstance = () => ({});
    export const createUtilityModelInstance = () => ({});
    export const utilityTaskProviderOptions = () => undefined;
  `,
  ai: `
    export const generateText = (...args) => globalThis.__mockGenerateText(...args);
  `,
  "@tauri-apps/api/core": `
    export const invoke = async () => undefined;
  `,
  "@tauri-apps/api/path": `
    export const appDataDir = async () => globalThis.__testDataDir;
    export const join = async (...parts) => parts.join("/");
  `,
  "@tauri-apps/plugin-fs": `
    import { access, readFile, writeFile } from "node:fs/promises";
    export const exists = async (path) => { try { await access(path); return true; } catch { return false; } };
    export const readTextFile = (path) => readFile(path, "utf8");
    export const writeTextFile = (path, contents) => writeFile(path, contents, "utf8");
  `,
};
const stubPlugin = {
  name: "test-stubs",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => (STUBS[args.path] ? { path: args.path, namespace: "stub" } : null));
    build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: STUBS[args.path], loader: "js" }));
  },
};

const outfile = join(outDir, "paper-translation-service.mjs");
await esbuild.build({
  stdin: {
    contents: `export * from "@/services/paper-translation-service";
        export { planPaperTranslation, buildPaperViewMarkdown } from "@/pages/paper-reader/paper-blocks";
        export { parseReferencesJson, serializeReferences } from "@/services/paper-reference-service";`,
    loader: "ts",
    resolveDir: root,
  },
  bundle: true,
  format: "esm",
  platform: "node", // 打桩里的 node:fs/promises 需要按 node 内置模块外部化
  outfile,
  alias: { "@": join(root, "packages/app/src") },
  plugins: [stubPlugin],
});
const { JSDOM } = await import("jsdom");
// remark 链的 decode-named-character-reference 在模块顶层调用 document.createElement，node 下用 jsdom 垫片
globalThis.document = new JSDOM("").window.document;

const {
  translatePaper,
  loadPaperTranslation,
  planPaperTranslation,
  buildPaperViewMarkdown,
  parseReferencesJson,
  serializeReferences,
} = await import(pathToFileURL(outfile).href);

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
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

/** 30 个短段落 → 3 批（12/12/6，BATCH_MAX_BLOCKS=12） */
const MD30 = Array.from({ length: 30 }, (_, i) => `Paragraph number ${i} with some content to translate.`).join("\n\n");
/** 12 个短段落 → 1 批 */
const MD12 = Array.from({ length: 12 }, (_, i) => `Single batch paragraph ${i} to translate.`).join("\n\n");

const paperDir = (paperId) => join(dataDir, "books", paperId);

await check("坏批次：重试 1 次仍失败 → 跳过该批并计数，继续后续批次（不整体中止）", async () => {
  mkdirSync(paperDir("p1"), { recursive: true });
  alwaysFailIfIncludes = "Paragraph number 12 with some content"; // 批2（块 12–23）首次+重试都坏
  calls.length = 0;
  try {
    const result = await translatePaper({ paperId: "p1", markdown: MD30 });
    assert(result.cancelled === false, "不应被中止");
    assert(result.total === 30, `total 应为 30，got ${result.total}`);
    assert(result.failedBatches === 1, `失败批次应为 1，got ${result.failedBatches}`);
    assert(result.translated === 18, `应新翻 18 块（12+6），got ${result.translated}`);
    assert(result.skipped === 0, `首次翻译 skipped 应为 0，got ${result.skipped}`);
    assert(calls.length === 4, `generateText 应调用 4 次（1+2+1），got ${calls.length}`);
    const strictCalls = calls.filter((p) => p.includes("严格合法的 JSON"));
    assert(
      strictCalls.length === 1 && strictCalls[0].includes("Paragraph number 12"),
      `重试应带"严格 JSON"措辞且针对批2，got ${strictCalls.length} 次严格调用`,
    );
    // 被跳过的块不落盘（续翻才能识别缺口）
    const file = await loadPaperTranslation("p1");
    const keys = Object.keys(file?.blocks ?? {});
    assert(keys.length === 18, `落盘应为 18 块，got ${keys.length}`);
    assert(file.blocks["0"] && file.blocks["24"], "批1/批3的块应落盘");
    assert(!file.blocks["12"] && !file.blocks["23"], "失败批次的块不应落盘");
  } finally {
    alwaysFailIfIncludes = null;
  }
});

await check("续翻（force=false）：只补翻缺口批次，完成后译本齐全", async () => {
  const result = await translatePaper({ paperId: "p1", markdown: MD30 });
  assert(result.failedBatches === 0, `续翻不应有失败批次，got ${result.failedBatches}`);
  assert(result.translated === 12, `应只补翻 12 块，got ${result.translated}`);
  assert(result.skipped === 18, `应跳过已翻 18 块，got ${result.skipped}`);
  const file = await loadPaperTranslation("p1");
  assert(Object.keys(file?.blocks ?? {}).length === 30, "续翻后 30 块应齐全");
});

await check("重试成功：不计失败批次，批次正常落盘", async () => {
  mkdirSync(paperDir("p2"), { recursive: true });
  failOnceIfIncludes = "Single batch paragraph 0"; // 首次坏，重试好
  calls.length = 0;
  try {
    const result = await translatePaper({ paperId: "p2", markdown: MD12 });
    assert(result.failedBatches === 0, `重试成功不应计失败，got ${result.failedBatches}`);
    assert(result.translated === 12, `12 块应全部翻译，got ${result.translated}`);
    assert(calls.length === 2, `应调用 2 次（首次+重试），got ${calls.length}`);
    const file = await loadPaperTranslation("p2");
    assert(Object.keys(file?.blocks ?? {}).length === 12, "12 块应全部落盘");
  } finally {
    failOnceIfIncludes = null;
  }
});

await check("全部批次失败：结果正常返回（不抛错），failedBatches 汇总", async () => {
  mkdirSync(paperDir("p3"), { recursive: true });
  alwaysFailIfIncludes = "Single batch paragraph 0"; // 1 批，首次+重试都坏
  try {
    const result = await translatePaper({ paperId: "p3", markdown: MD12 });
    assert(
      result.cancelled === false && result.failedBatches === 1,
      `应平静收尾并计 1 个失败批次：${JSON.stringify(result)}`,
    );
    assert(result.translated === 0, "不应有块被翻译");
    const file = await loadPaperTranslation("p3");
    assert(Object.keys(file?.blocks ?? {}).length === 0, "失败块不应落盘");
  } finally {
    alwaysFailIfIncludes = null;
  }
});

// ─── 动态术语表 ───

await check("术语表：首轮抽取 → 注入全部批次 prompt → 随译本落盘", async () => {
  mkdirSync(paperDir("p4"), { recursive: true });
  glossaryCalls.length = 0;
  calls.length = 0;
  const result = await translatePaper({ paperId: "p4", markdown: MD12 });
  assert(result.translated === 12, `12 块应全部翻译，got ${result.translated}`);
  assert(glossaryCalls.length === 1, `术语表应抽取 1 次，got ${glossaryCalls.length}`);
  assert(glossaryCalls[0].includes("标题") === false, "无 frontmatter 的 fixture 不应含标题段");
  const injected = calls.every(
    (p) => p.includes("术语表（以下术语必须严格采用给定译法") && p.includes("rock-salt → 岩盐"),
  );
  assert(injected, "全部批次 prompt 应注入术语表");
  const file = await loadPaperTranslation("p4");
  assert(file?.glossary?.length === 2, `术语表应随译本落盘 2 条，got ${file?.glossary?.length}`);
  assert(file.glossary[0].src === "rock-salt" && file.glossary[0].tgt === "岩盐", "落盘术语表内容应正确");
});

await check("术语表续翻复用（force=false 不重抽），force=true 重新抽取", async () => {
  glossaryCalls.length = 0;
  // p4 已全部翻完：续翻 pending=0 → 不抽取不调用
  await translatePaper({ paperId: "p4", markdown: MD12 });
  assert(glossaryCalls.length === 0, "全部已翻时不应再抽取术语表");
  // 手动制造缺口：改一块内容使 hash 失配 → 续翻只翻该块且复用既有术语表
  const mdChanged = MD12.replace("paragraph 3", "paragraph three changed");
  const result = await translatePaper({ paperId: "p4", markdown: mdChanged });
  assert(result.translated === 1, `应只补翻 1 块，got ${result.translated}`);
  assert(glossaryCalls.length === 0, "续翻应复用既有术语表不重抽");
  // force=true：重新抽取并重翻
  const forced = await translatePaper({ paperId: "p4", markdown: mdChanged, force: true });
  assert(forced.translated === 12, `force 应全量重翻 12 块，got ${forced.translated}`);
  assert(glossaryCalls.length === 1, "force 应重新抽取术语表");
});

await check("术语表抽取失败：不阻断翻译，批次 prompt 无术语表段", async () => {
  mkdirSync(paperDir("p6"), { recursive: true });
  glossaryBehavior = "bad";
  glossaryCalls.length = 0;
  calls.length = 0;
  try {
    const result = await translatePaper({ paperId: "p6", markdown: MD12 });
    assert(result.translated === 12, `抽取失败仍应翻完 12 块，got ${result.translated}`);
    assert(glossaryCalls.length === 1, "抽取应尝试过 1 次");
    assert(
      calls.every((p) => !p.includes("术语表（以下术语")),
      "批次 prompt 不应含术语表段",
    );
    const file = await loadPaperTranslation("p6");
    assert(!file?.glossary, "抽取失败不应落盘术语表");
  } finally {
    glossaryBehavior = "ok";
  }
});

// ─── 脚注翻译（fn:<id> 独立键） ───

await check("脚注：fn:<id> 独立键入译本、总数含脚注、续翻幂等跳过", async () => {
  mkdirSync(paperDir("p7"), { recursive: true });
  // 13 个正文块 + 2 条脚注定义（[^1] 被引用、[^2] 孤儿——提取不问引用与否）
  const mdWithFn = `${MD12}\n\nBody paragraph with a footnote ref[^1] inside.\n\n[^1]: Footnote one text.\n\n[^2]: Footnote two text.\n`;
  calls.length = 0;
  const result = await translatePaper({ paperId: "p7", markdown: mdWithFn });
  assert(result.total === 15, `total 应为 15（13 块 + 2 脚注），got ${result.total}`);
  assert(result.translated === 15, `应新翻 15 项，got ${result.translated}`);
  const file = await loadPaperTranslation("p7");
  const keys = Object.keys(file?.blocks ?? {});
  assert(keys.length === 15, `落盘应为 15 键，got ${keys.length}`);
  assert(file.blocks["fn:1"]?.text === "脚注译文1", `fn:1 落盘异常: ${file.blocks["fn:1"]?.text}`);
  assert(file.blocks["fn:2"]?.text === "脚注译文2", "fn:2 落盘异常");
  const fnCalls = calls.filter((p) => p.includes("脚注（页下注）"));
  assert(fnCalls.length === 1, `脚注应独立成批调用 1 次，got ${fnCalls.length}`);
  // 续翻：全部幂等跳过
  const rerun = await translatePaper({ paperId: "p7", markdown: mdWithFn });
  assert(rerun.translated === 0 && rerun.skipped === 15, `续翻应全跳过：${JSON.stringify(rerun)}`);
  // 脚注内容变更 → 只补翻该脚注
  const mdFnChanged = mdWithFn.replace("Footnote one text", "Footnote one revised text");
  const rerun2 = await translatePaper({ paperId: "p7", markdown: mdFnChanged });
  assert(rerun2.translated === 1 && rerun2.skipped === 14, `应只补翻 1 条脚注：${JSON.stringify(rerun2)}`);
  const file2 = await loadPaperTranslation("p7");
  assert(file2.blocks["fn:1"]?.text === "脚注译文1", "补翻后 fn:1 应更新");
  assert(file2.blocks["fn:2"]?.text === "脚注译文2", "fn:2 不应动");
});

const numbered = { n: 7, raw: "7. Author, A. First paper in Example Journal, 2020." };
const authorYear = { n: null, raw: "Another author (2022). Second paper in Example Journal." };
const bibliog = { version: 1, source: "test", count: 2, references: [authorYear, numbered] };
const first = '<a id="ref-7"></a>';
const second = '<a id="bib-pdf-abc123"></a>';
const refMarkdown = [
  "Introduction with a footnote[^x].",
  "# References",
  first + numbered.raw,
  second + authorYear.raw,
  "# Methods",
  "Measurements were performed at room temperature.",
  "[^x]: Footnote must still be translated.",
].join("\n\n");

await check("核实文献不进术语表、进度和翻译批次，保留脚注、文献后的正文及原序号", async () => {
  const paperId = "refs";
  mkdirSync(paperDir(paperId), { recursive: true });
  writeFileSync(join(paperDir(paperId), "paper.md"), refMarkdown);
  writeFileSync(join(paperDir(paperId), "references.json"), JSON.stringify(bibliog));
  for (const [force, expected] of [
    [false, 5],
    [false, 0],
    [true, 5],
  ]) {
    calls.length = glossaryCalls.length = 0;
    const progress = [];
    const result = await translatePaper({ paperId, markdown: refMarkdown, force, onProgress: (p) => progress.push(p) });
    assert(result.total === 5 && result.translated === expected && result.skipped === 5 - expected, "统计不符");
    assert(progress.every((p) => p.total === 5 && p.done <= p.total) && progress.at(-1).done === 5, "进度不符");
    assert(![...calls, ...glossaryCalls].some((p) => p.includes("Example Journal")), "模型收到应跳过的文献");
    assert(calls.length === (expected ? 2 : 0), "续翻不应产生请求");
    const file = await loadPaperTranslation(paperId);
    assert(Object.keys(file.blocks).sort().join(",") === "0,1,4,5,fn:x", "块号漂移或脚注丢失");
    const map = new Map(Object.entries(file.blocks).map(([k, v]) => [Number(k), v.text]));
    for (const mode of ["translated", "bilingual"]) {
      const view = buildPaperViewMarkdown(refMarkdown, map, mode);
      assert(view.includes(first + numbered.raw) && view.includes(second + authorYear.raw), "文献落点丢失");
      assert(view.includes("译文5"), "漏译文献后的正文");
    }
  }
});

await check("旧译本只读时遮蔽已核实文献，续翻全命中时清理旧条目", async () => {
  const paperId = "refs";
  const path = join(paperDir(paperId), "translation-zh.json");
  const file = JSON.parse(readFileSync(path, "utf8"));
  file.blocks[2] = { text: "错误文献", hash: "xxx" };
  file.blocks[3] = { text: "另一条", hash: "yyy" };
  const original = JSON.stringify(file);
  writeFileSync(path, original);
  const shown = await loadPaperTranslation(paperId);
  assert(!shown.blocks[2] && !shown.blocks[3] && shown.blocks[5], "旧译文覆盖原文");
  assert(readFileSync(path, "utf8") === original, "阅读时不应改写磁盘");
  calls.length = 0;
  const resumed = await translatePaper({ paperId, markdown: refMarkdown });
  assert(calls.length === 0 && resumed.skipped === 5, "不应重复排队");
  assert(Object.keys(JSON.parse(readFileSync(path, "utf8")).blocks).length === 5, "续翻落盘错误");
});

await check("仅确认专用锚点、编号与唯一长文本，混合内容和歧义保持翻译", async () => {
  const doc = (items) => JSON.stringify({ references: items });
  const test = (md, refs) => [...planPaperTranslation(md, refs).preserved].join(",");
  const row = first + numbered.raw;
  const refs = doc([numbered]);
  assert(test(row, JSON.stringify([numbered])) === "0", "裸数组兼容");
  assert(test(row.replace("Author", "Ａｕｔｈｏｒ").replace("First", "  First"), refs) === "0", "NFKC/空格");
  assert(test(`${row}\r\n\r\n${numbered.raw}`, refs) === "0", "未加锚点的同文段不可误跳过");
  for (const value of [
    null,
    "{",
    "{}",
    doc([]),
    doc([authorYear]),
    doc([numbered, numbered]),
    doc([numbered, { ...numbered, n: 8 }]),
    doc([numbered, { ...numbered, raw: "different" }]),
  ]) {
    assert(test(row, value) === "", "误跳过不可靠文献");
  }
  for (const md of [
    `${row}\n\n${row}`,
    `${row} ![](images/a.jpg)`,
    `${row}[^n]\n\n[^n]: footnote`,
    row.replace("First", "[First](#ref-3)"),
    row.replace("ref-7", "ref-8"),
    row + first,
    row.replace("ref-7", "bib-pdf-9"),
    `${row}\nMethods follow.`,
    `# ${row}`,
    numbered.raw,
  ]) {
    assert(test(md, refs) === "", md);
  }
  assert(test(`${first}Short`, doc([{ n: 7, raw: "Short" }])) === "", "短文本不可误跳过");
  assert(test(second + authorYear.raw, doc([authorYear])) === "0", "全无编号文献也应原样保留");
});

await check("卡片更新后保留无编号条目、顺序和文档形态", async () => {
  for (const input of [bibliog, bibliog.references]) {
    const { entries, wrapper } = parseReferencesJson(JSON.stringify(input));
    assert(entries.length === 1 && entries[0].n === 7, "数字卡片入口");
    const updated = entries.map((e) => ({ ...e, title: "updated" }));
    const saved = JSON.parse(serializeReferences(updated, wrapper));
    const rows = Array.isArray(saved) ? saved : saved.references;
    assert(Array.isArray(saved) === Array.isArray(input), "外层结构改变");
    assert(rows.length === 2 && rows[0].n === null && rows[0].raw === authorYear.raw, "丢失无编号条目");
    assert(rows[1].title === "updated" && rows[1].n === 7, "卡片更新未写回");
    if (!Array.isArray(saved)) assert(saved.source === "test" && saved.count === 2, "外层字段丢失");
  }
});

await check("缺块或重复序号不可报告翻译完成", async () => {
  for (const paperId of ["MISSING_BLOCK", "DUPLICATE_BLOCK"]) {
    mkdirSync(paperDir(paperId), { recursive: true });
    const result = await translatePaper({ paperId, markdown: `${paperId}\n\nSecond paragraph.` });
    assert(result.failedBatches === 1 && result.translated === 0, "未识别批次缺口");
  }
});

const cited = "The 7 nm coating <sup>[7](#ref-7)</sup> agrees with [Lee, 2022](#bib-pdf-ab).";
await check("翻译保留内联链接，位置来自模型标记，链接来自源文，纯文本对齐偏移不变", async () => {
  const paperId = "citations";
  mkdirSync(paperDir(paperId), { recursive: true });
  const markdown = `${cited}\n\n${first}Short.`;
  writeFileSync(join(paperDir(paperId), "paper.md"), markdown);
  calls.length = 0;
  citationReply = ({ index }) => (index === 0 ? "7 nm 涂层⟦C1⟧与⟦C2⟧一致。" : "短文。");
  try {
    const result = await translatePaper({ paperId, markdown });
    assert(result.failedBatches === 0 && result.translated === 2, "正常引用不应重试");
    assert(calls[0].includes("coating ⟦C1⟧ agrees with ⟦C2⟧.") && !calls[0].includes("#ref-7"), "泄露链接");
    const file = await loadPaperTranslation(paperId);
    const entry = file.blocks[0];
    assert(entry.text === "7 nm 涂层7与Lee, 2022一致。", "对齐文本混入链接语法");
    assert(entry.citationOffsets.join(",") === "7,9", "引用偏移错误");
    const map = new Map([
      [0, entry.text],
      [1, file.blocks[1].text],
    ]);
    const view = buildPaperViewMarkdown(markdown, map, "translated", undefined, file.blocks);
    assert(view.includes("7 nm 涂层<sup>[7](#ref-7)</sup>与[Lee, 2022](#bib-pdf-ab)一致。"), view);
    assert(view.includes(`${first}短文。`), "不跳过的条目仍应保存锚点");
    const bi = buildPaperViewMarkdown(markdown, map, "bilingual", undefined, file.blocks);
    assert(bi.includes(cited) && bi.split("#ref-7").length === 2, "双语链接重复");
    entry.citationOffsets[0] = 300;
    assert(buildPaperViewMarkdown(markdown, map, "translated", undefined, file.blocks).includes(cited), "坏缓存误连");
    const old = buildPaperViewMarkdown(markdown, map, "translated");
    assert(old.includes(entry.text) && !old.includes("](#ref-7)"), "旧译本不能由数字推测目标");
  } finally {
    citationReply = null;
  }
});

await check("标记缺失、重复、乱序或带伪造链接时仅挂起出错段，续翻补齐", async () => {
  const paperId = "bad-citations";
  const markdown = `${cited}\n\nNormal paragraph.`;
  mkdirSync(paperDir(paperId), { recursive: true });
  try {
    for (const bad of ["遗漏", "⟦C1⟧⟦C1⟧", "⟦C2⟧⟦C1⟧", "⟦C1⟧⟦C2⟧[7](#ref-42)"]) {
      citationReply = (b) => (b.index === 0 ? bad : "其他段落");
      const result = await translatePaper({ paperId, markdown, force: true });
      const file = await loadPaperTranslation(paperId);
      assert(result.failedBatches === 1 && result.translated === 1 && !file.blocks[0] && file.blocks[1], bad);
    }
    citationReply = () => "修正⟦C1⟧与⟦C2⟧";
    const resumed = await translatePaper({ paperId, markdown });
    assert(resumed.translated === 1 && resumed.skipped === 1 && resumed.failedBatches === 0, "缺段补翻失败");
  } finally {
    citationReply = null;
  }
});

await check("错位的引文缓存只重翻坏段，模型在无引用段串入标记时不保存该段", async () => {
  const paperId = "stale-link-offsets";
  const markdown = [cited, "No references here."].join("\n\n");
  const filePath = join(paperDir(paperId), "translation-zh.json");
  mkdirSync(paperDir(paperId), { recursive: true });
  writeFileSync(join(paperDir(paperId), "paper.md"), markdown);
  try {
    citationReply = (b) => (b.index === 0 ? "涂层⟦C1⟧和⟦C2⟧。" : "串入⟦C1⟧");
    const first = await translatePaper({ paperId, markdown });
    assert(first.translated === 1 && first.failedBatches === 1, "无引用段不应接受多余标记");
    citationReply = () => "无引用。";
    const resumed = await translatePaper({ paperId, markdown });
    assert(resumed.translated === 1 && resumed.skipped === 1, "续翻补齐无引用段");
    const file = JSON.parse(readFileSync(filePath, "utf8"));
    file.blocks[0].citationOffsets = [300, 400];
    const broken = JSON.stringify(file);
    writeFileSync(filePath, broken);
    const read = await loadPaperTranslation(paperId);
    assert(!read.blocks[0] && read.blocks[1].text === "无引用。", "错误链接映射未过滤");
    assert(readFileSync(filePath, "utf8") === broken, "只读时修改了磁盘");
    citationReply = () => "已修复⟦C1⟧和⟦C2⟧。";
    const fixed = await translatePaper({ paperId, markdown });
    assert(fixed.translated === 1 && fixed.skipped === 1 && !fixed.failedBatches, "修复影响了其他段");
    assert((await loadPaperTranslation(paperId)).blocks[0].citationOffsets[0] === 3, "缓存未更新");
  } finally {
    citationReply = null;
  }
});

await check("取消等待在途批次，续翻只提交缺口，已核实文献不再排队", async () => {
  const paperId = "cancel";
  const markdown = [first + numbered.raw, MD30].join("\n\n");
  mkdirSync(paperDir(paperId), { recursive: true });
  writeFileSync(join(paperDir(paperId), "paper.md"), markdown);
  writeFileSync(join(paperDir(paperId), "references.json"), JSON.stringify(bibliog));
  const control = new AbortController();
  let started = 0;
  interceptBatch = async (batch) => {
    started++;
    if (batch[0].index === 13) {
      control.abort();
      throw new Error("cancelled");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { text: JSON.stringify(batch) };
  };
  try {
    const run = await translatePaper({ paperId, markdown, signal: control.signal });
    const file = await loadPaperTranslation(paperId);
    assert(run.cancelled && started >= 2 && run.translated >= 12, "取消未等待在途请求");
    assert(Object.keys(file.blocks).length === run.translated && !file.blocks[0] && !file.blocks[13], "快照错位");
    interceptBatch = null;
    const next = await translatePaper({ paperId, markdown });
    assert(next.skipped === run.translated && next.translated + next.skipped === 30, "续翻缺口不正确");
    const complete = await loadPaperTranslation(paperId);
    assert(Object.keys(complete.blocks).length === 30 && !complete.blocks[0], "续翻后有缺块");
  } finally {
    interceptBatch = null;
  }
});

await check("只有文献的稿件不产生翻译和术语请求，损坏的元数据不会漏译", async () => {
  const paperId = "only-refs";
  const markdown = first + numbered.raw;
  mkdirSync(paperDir(paperId), { recursive: true });
  const path = join(paperDir(paperId), "references.json");
  writeFileSync(path, JSON.stringify(bibliog));
  calls.length = glossaryCalls.length = 0;
  const zero = await translatePaper({ paperId, markdown });
  assert(!zero.total && !calls.length && !glossaryCalls.length, "空队列不应计费");
  writeFileSync(path, "{broken");
  const normal = await translatePaper({ paperId, markdown });
  assert(normal.total === 1 && normal.translated === 1 && calls.length === 1, "元数据损坏导致漏译");
});

rmSync(outDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length > 0 ? 1 : 0);
