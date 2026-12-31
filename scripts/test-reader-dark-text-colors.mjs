import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "packages/app/src");
const pnpmDir = join(root, "node_modules", ".pnpm");
const esbuildPkg = readdirSync(pnpmDir).find((name) => name.startsWith("esbuild@"));
assert.ok(esbuildPkg);
const esbuild = await import(
  pathToFileURL(join(pnpmDir, esbuildPkg, "node_modules", "esbuild", "lib", "main.js")).href
);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
for (const key of ["window", "document", "navigator", "localStorage"]) {
  Object.defineProperty(globalThis, key, {
    value: key === "window" ? dom.window : dom.window[key],
    configurable: true,
  });
}
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const plugin = {
  name: "reader-color-test-alias",
  setup(build) {
    build.onResolve({ filter: /^@\/(.*)/ }, (args) => {
      const base = join(src, args.path.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) return { path: candidate };
      }
      return { path: `${base}.ts` };
    });
  },
};

const outDir = mkdtempSync(join(tmpdir(), "reader-dark-text-colors-"));
const entry = join(outDir, "entry.ts");
const outfile = join(outDir, "bundle.mjs");
writeFileSync(
  entry,
  `export { getStyles, transformStylesheet } from "${join(src, "utils/style.ts").replace(/\\/g, "/")}";`,
);
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  nodePaths: [join(root, "packages/app/node_modules")],
  plugins: [plugin],
  logLevel: "silent",
});
const { getStyles, transformStylesheet } = await import(pathToFileURL(outfile).href);

const viewSettings = {
  overrideLayout: false,
  paragraphMargin: 1,
  lineHeight: 1.6,
  wordSpacing: 0,
  letterSpacing: 0,
  textIndent: 0,
  fullJustification: true,
  hyphenation: true,
  zoomLevel: 100,
  writingMode: "auto",
  vertical: false,
  serifFont: "Serif",
  sansSerifFont: "Sans-serif",
  monospaceFont: "Monospace",
  defaultFont: "Serif",
  defaultCJKFont: "Sans-serif",
  defaultFontSize: 16,
  minimumFontSize: 12,
  fontWeight: 400,
  overrideFont: true,
  overrideColor: false,
  invertImgColorInDark: false,
  bookViewMode: "original",
  translationEnabled: false,
  userStylesheet: "",
};
const darkTheme = {
  bg: "#222222",
  fg: "#eeeeee",
  primary: "#79c0ff",
  globalPrimary: "#79c0ff",
  palette: {},
  isDarkMode: true,
};
const bookCss = `
  .body-text { color: #000; }
  figcaption { color: #666; }
  .annotation { color: rgb(119, 119, 119); }
  .footnote { color: #6a737d; }
  .accent { color: #005cc5; }
  .light-note { color: #cccccc; }
`;
const transformed = transformStylesheet(800, 600, bookCss);
const appStyles = getStyles(viewSettings, darkTheme);
assert.match(appStyles, /math > annotation\[encoding="application\/x-tex" i\]\s*{\s*display: none !important;/);
const colorDeclarationOf = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = transformed.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1];
  return rule?.match(/(?:^|[\s;])color\s*:\s*([^;}]+)/)?.[1]?.trim();
};

assert.equal(colorDeclarationOf(".body-text"), "var(--theme-fg-color)", "正文应继续使用主题前景色");
assert.equal(colorDeclarationOf("figcaption"), "var(--theme-muted-fg-color)", "图注的深灰色应转为主题弱化前景色");
assert.equal(colorDeclarationOf(".annotation"), "var(--theme-muted-fg-color)", "标注的深灰色应转为主题弱化前景色");
assert.equal(colorDeclarationOf(".footnote"), "var(--theme-muted-fg-color)", "近灰色的注释应转为主题弱化前景色");
assert.equal(colorDeclarationOf(".accent"), "#005cc5", "彩色强调不得被灰色替换规则误改");
assert.equal(colorDeclarationOf(".light-note"), "#cccccc", "暗色下已可读的浅灰文字应保持不变");
assert.match(appStyles, /--theme-muted-fg-color:\s*#b1b1b1;/, "暗色主题的弱化前景色应由 70% 前景色与 30% 背景色生成");

console.log("PASS 书籍中的深灰图注、标注和注释使用主题弱化前景色，彩色与浅灰文字保持不变");
dom.window.close();
