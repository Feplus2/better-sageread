// 本用例覆盖滚动位置重置；useLayoutEffect 的绘制时序需由真实浏览器验证
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const { window } = dom;
for (const key of [
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Text",
  "MutationObserver",
  "CustomEvent",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
}
globalThis.window = window;
globalThis.localStorage = window.localStorage;
globalThis.sessionStorage = window.sessionStorage;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(Date.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
window.requestAnimationFrame = globalThis.requestAnimationFrame;
window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = Observer;
window.ResizeObserver = Observer;

const outDir = mkdtempSync(join(tmpdir(), "prompt-input-scroll-"));
const entry = join(outDir, "entry.tsx");
const outfile = join(outDir, "bundle.mjs");
const posix = (path) => path.replace(/\\/g, "/");
writeFileSync(
  entry,
  `export { PromptInput, PromptInputTextarea } from "${posix(join(src, "components/prompt-kit/prompt-input.tsx"))}";
   export { default as React, act } from "react";
   export { createRoot } from "react-dom/client";`,
);
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  jsx: "automatic",
  outfile,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  alias: { "@": src },
  nodePaths: [join(root, "packages/app/node_modules")],
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  logLevel: "silent",
});
const { PromptInput, PromptInputTextarea, React, act, createRoot } = await import(pathToFileURL(outfile).href);

const host = document.createElement("div");
document.body.appendChild(host);
const view = createRoot(host);
const initialValue = "AAAAA\nBBBBB\nCCCCC\nDDDDD\nEEEEE\nFFFFF\nG";
const render = (value) =>
  React.createElement(
    PromptInput,
    { value, maxHeight: 80 },
    React.createElement(PromptInputTextarea, { style: { minHeight: 40 } }),
  );

try {
  await act(async () => view.render(render(initialValue)));
  const textarea = host.querySelector("textarea");
  assert.ok(textarea);
  Object.defineProperty(textarea, "scrollHeight", {
    configurable: true,
    get: () => textarea.value.split("\n").length * 20 + 16,
  });
  Object.defineProperty(textarea, "clientHeight", {
    configurable: true,
    get: () => {
      const height = Number.parseFloat(textarea.style.height);
      return Number.isFinite(height) ? height : Number.parseFloat(textarea.style.minHeight) || 40;
    },
  });
  let inlineHeight = textarea.style.height;
  Object.defineProperty(textarea.style, "height", {
    configurable: true,
    get: () => inlineHeight,
    set: (next) => {
      inlineHeight = next;
      if (next === "auto" && textarea.scrollHeight > textarea.clientHeight) textarea.scrollTop = 0;
    },
  });
  await act(async () => view.render(render(initialValue)));
  textarea.scrollTop = 76;
  textarea.selectionStart = initialValue.length;
  textarea.selectionEnd = initialValue.length;

  await act(async () => view.render(render(`${initialValue}正在输入`)));

  assert.equal(textarea.style.height, "80px", "溢出内容仍应限制在四行高度");
  assert.equal(textarea.selectionStart, textarea.value.length, "受控更新不应移动末尾光标");
  assert.equal(textarea.scrollTop, 76, "末尾输入时自动增高不得把光标所在行滚出视口");
  console.log("PASS 多行溢出输入保持末尾光标可见");
} finally {
  await act(async () => view.unmount());
  host.remove();
  window.close();
  rmSync(outDir, { recursive: true, force: true });
}
process.exit(0);
