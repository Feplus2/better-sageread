// node scripts/test-paper-hover-scroll.mjs
// 用真实 PaperReader 和 Markdown 渲染链计数。jsdom 只模拟命中位置、行框和时钟，不测耗时。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const app = fileURLToPath(new URL("../packages/app/", import.meta.url));
const requireApp = createRequire(join(app, "package.json"));
const esbuild = createRequire(requireApp.resolve("vite"))("esbuild");
const mocks = new Map([
  ["@/store/app-settings-store", "export const useAppSettingsStore = {}"],
  ["@/components/media/image-interactions", "export const ImagePreviewOverlay = () => null"],
  [
    "./paper-annotation-popup",
    `export const PaperAnnotationPopup = () => null;
     export const PAPER_ANNO_POPUP_WIDTH = 0, PAPER_ANNO_POPUP_WIDTH_COMPACT = 0, PAPER_ANNO_POPUP_HEIGHT = 0;`,
  ],
  [
    "react-markdown",
    `import Markdown from ${JSON.stringify(requireApp.resolve("react-markdown"))};
     export default function Counted(props) {
       window.parses++;
       return <Markdown {...props} />;
     }`,
  ],
]);
const { outputFiles } = await esbuild.build({
  stdin: {
    resolveDir: app,
    contents: [
      'export { default as Reader } from "@/pages/paper-reader/paper-reader";',
      'export { act, createElement } from "react";',
      'export { createRoot } from "react-dom/client";',
    ].join("\n"),
  },
  tsconfig: join(app, "tsconfig.app.json"),
  bundle: true,
  write: false,
  globalName: "harness",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"development"', "import.meta.env.DEV": "false" },
  plugins: [
    {
      name: "paper-hover-test",
      setup(build) {
        build.onResolve({ filter: /.*/ }, ({ path }) => (mocks.has(path) ? { path, namespace: "test" } : null));
        build.onLoad({ filter: /.*/, namespace: "test" }, ({ path }) => ({
          contents: mocks.get(path),
          loader: "jsx",
          resolveDir: app,
        }));
      },
    },
  ],
});

const { window } = new JSDOM("<!doctype html><main></main>", { runScripts: "outside-only", url: "http://localhost/" });
const { document } = window;
window.IS_REACT_ACT_ENVIRONMENT = true;
window.CSS = {};
window.ResizeObserver = window.IntersectionObserver = class {
  observe() {}
  disconnect() {}
};
window.parses = 0;
let measures = 0;
let now = 1000;
let id = 0;
const jobs = new Map();
window.performance.now = () => now;
window.setTimeout = (run, delay = 0) => {
  jobs.set(++id, { run, due: now + delay });
  return id;
};
window.requestAnimationFrame = (run) => window.setTimeout(() => run(now), 16);
window.clearTimeout = window.cancelAnimationFrame = (key) => jobs.delete(key);
window.Range.prototype.getClientRects = function () {
  measures++;
  return [new window.DOMRect(this.startOffset, 10, 80, 16)];
};
document.caretRangeFromPoint = (x) => {
  const range = document.createRange();
  range.setStart(document.querySelector("p").firstChild, x);
  range.collapse(true);
  return range;
};

const { act, createElement, createRoot, Reader } = window.eval(`${outputFiles[0].text}\nharness`);
const root = createRoot(document.querySelector("main"));
const render = (markdown) =>
  act(() => root.render(createElement(Reader, { markdown, paperId: "test", paperDir: "test" })));
const advance = (ms) => {
  now += ms;
  act(() => {
    for (const [key, job] of jobs) {
      if (job.due <= now) {
        jobs.delete(key);
        job.run();
      }
    }
  });
};
const move = (x) => {
  document.querySelector("p").dispatchEvent(new window.MouseEvent("mousemove", { clientX: x, bubbles: true }));
};
const overlay = () => document.querySelector(".paper-sentence-hover-rect");
try {
  render("First sentence. Second sentence.");
  const initialParses = window.parses;
  assert.ok(initialParses > 0, "应先渲染真实的 Markdown 正文");
  const scroller = document.querySelector(".paper-content").parentElement;
  const scroll = () =>
    act(() => {
      scroller.scrollTop += 120;
      scroller.dispatchEvent(new window.Event("scroll"));
    });
  move(2);
  advance(16);
  assert.ok(overlay(), "悬浮高亮应可见");
  assert.equal(window.parses, initialParses, "悬浮不应重新解析正文");
  assert.equal(measures, 1);

  move(20);
  scroll();
  assert.equal(overlay(), null, "滚动清除高亮");
  for (let i = 0; i < 10; i++) {
    move(2);
    advance(40);
    scroll();
  }
  advance(160);
  assert.equal(overlay(), null, "滚动前的悬浮帧或定时器不能重画旧位置");
  assert.equal(measures, 1, "滚动和微动期间不应测量悬浮句");
  assert.equal(window.parses, initialParses, "滚动不应重新解析正文");

  scroll();
  move(2);
  move(20);
  advance(160);
  assert.equal(overlay()?.style.left, "16px", "停稳后使用最后一个鼠标坐标");
  assert.equal(measures, 2);
  scroll();
  move(2);
  render("New document.");
  advance(160);
  assert.equal(overlay(), null, "正文替换应取消待执行的悬浮");
  assert.equal(document.querySelector("p").textContent, "New document.");
  assert.equal(window.parses, initialParses + 1, "正文变更应重新解析一次");
  console.log("PASS 论文悬浮、滚动、微动、停稳恢复与正文更换");
} finally {
  act(() => root.unmount());
  window.close();
}
