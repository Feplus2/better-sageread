import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const cdpPort = process.env.CDP_PORT ?? "9233";
const appPort = process.env.APP_PORT ?? "1430";
const batch = process.env.MOBILE_VERIFY_BATCH ?? "A6";
const selectionOnly = process.env.MOBILE_VERIFY_SELECTION_ONLY === "1";
const outDirectory = resolve(`.tmp-mobile-real-app/${batch.toLowerCase()}`);
mkdirSync(outDirectory, { recursive: true });

const routes = [
  { id: "home", path: "/", title: "Better SageRead" },
  { id: "library", path: "/library", title: "图书馆" },
  { id: "papers", path: "/papers", title: "论文库" },
  { id: "statistics", path: "/statistics", title: "阅读与 AI 统计" },
  { id: "trash", path: "/trash", title: "回收站" },
  { id: "chat", path: "/chat", title: "" },
  { id: "settings", path: "/settings", title: "设置" },
  { id: "settings-appearance", path: "/settings/appearance", title: "外观与字号" },
  { id: "settings-providers", path: "/settings/providers", title: "模型提供商" },
  { id: "settings-provider-deepseek", path: "/settings/providers/deepseek", title: "DeepSeek" },
  { id: "settings-search", path: "/settings/search", title: "搜索与学术检索" },
  { id: "settings-search-sciverse", path: "/settings/search/sciverse", title: "Sciverse" },
  { id: "settings-search-builtin", path: "/settings/search/builtin", title: "内置爬取引擎" },
  { id: "settings-search-bocha", path: "/settings/search/bocha", title: "博查" },
  { id: "settings-search-zhipu", path: "/settings/search/zhipu", title: "智谱" },
  { id: "settings-search-deepseek", path: "/settings/search/deepseek", title: "DeepSeek" },
  { id: "settings-search-tavily", path: "/settings/search/tavily", title: "Tavily" },
  { id: "settings-search-serper", path: "/settings/search/serper", title: "Serper" },
  { id: "settings-search-yuanbao", path: "/settings/search/yuanbao", title: "腾讯元宝搜索" },
  { id: "settings-search-searxng", path: "/settings/search/searxng", title: "SearXNG" },
  { id: "settings-vector", path: "/settings/vector", title: "向量索引" },
  { id: "settings-sync", path: "/settings/sync", title: "同步与备份" },
  { id: "settings-storage", path: "/settings/storage", title: "存储与离线内容" },
  { id: "settings-about", path: "/settings/about", title: "关于与更新" },
];
const batchRoutes = {
  A0: ["home", "library", "papers"],
  A1: ["home", "library", "papers"],
  A2: ["home", "library", "papers", "statistics", "trash"],
  A3: ["home", "library", "papers"],
  A4: ["home", "chat"],
  A5: routes.map((route) => route.id),
  A6: routes.map((route) => route.id),
};
const selectedRoutes = routes.filter((route) => (batchRoutes[batch] ?? batchRoutes.A6).includes(route.id));
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = targets.find(
  (target) => target.type === "page" && target.url?.includes(`localhost:${appPort}`),
);
if (!page) throw new Error(`找不到隔离移动预览：CDP ${cdpPort} / localhost:${appPort}`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolveOpen, rejectOpen) => {
  ws.onopen = resolveOpen;
  ws.onerror = rejectOpen;
});
let sequence = 0;
const pending = new Map();
const consoleErrors = [];
const serverErrors = [];

ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve: resolveCall, reject, timer } = pending.get(message.id);
    clearTimeout(timer);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolveCall(message.result);
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
    consoleErrors.push(
      message.params.args.map((argument) => argument.description ?? argument.value ?? "").join(" "),
    );
  }
  if (message.method === "Runtime.exceptionThrown") {
    consoleErrors.push(
      message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text,
    );
  }
  if (message.method === "Network.responseReceived" && message.params.response.status >= 500) {
    serverErrors.push(`${message.params.response.status} ${message.params.response.url}`);
  }
};

function call(method, params = {}) {
  return new Promise((resolveCall, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP 超时：${method}`));
    }, 30000);
    pending.set(id, { resolve: resolveCall, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  }
  return response.result?.value;
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

await call("Runtime.enable");
await call("Network.enable");
await call("Page.enable");
const dataDirectory = await evaluate(
  `(async () => (await import("/@id/@tauri-apps/api/path")).appDataDir())()`,
);
if (!dataDirectory.includes("com.bettersageread.mobilepreview")) {
  ws.close();
  throw new Error(`拒绝在非隔离数据目录巡检：${dataDirectory}`);
}
await call("Page.reload", { ignoreCache: true });
await sleep(4500);
consoleErrors.length = 0;
serverErrors.length = 0;

const report = [];
if (!selectionOnly) for (const width of [393, 320]) {
  const height = width === 393 ? 852 : 700;
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  for (const route of selectedRoutes) {
    await evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/store/layout-store.ts");
      useLayoutStore.getState().navigateToHome();
      window.location.hash = ${JSON.stringify(`#${route.path}`)};
    })()`);
    await sleep(850);
    const metrics = await evaluate(`(() => {
      const root = document.documentElement;
      const app = document.querySelector(".m-app");
      return {
        path: location.hash,
        viewport: [innerWidth, innerHeight],
        scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth, app?.scrollWidth ?? 0),
        clientWidth: root.clientWidth,
        selectCount: document.querySelectorAll("select").length,
        text: document.body.innerText,
        hasApp: Boolean(app),
      hasAI: Boolean(document.querySelector(".m-ai-screen")),
      };
    })()`);
    const failures = [];
    if (!metrics.hasApp) failures.push("缺少 .m-app");
    if (route.id === "chat" && !metrics.hasAI) failures.push("全屏 AI 未挂载");
    if (metrics.scrollWidth > metrics.clientWidth) {
      failures.push(`横向溢出 ${metrics.scrollWidth}>${metrics.clientWidth}`);
    }
    if (metrics.selectCount !== 0) failures.push(`原生 select=${metrics.selectCount}`);
    const expectedTitle = route.id === "home" && ["A0", "A1"].includes(batch) ? "SageRead" : route.title;
    if (!metrics.text.includes(expectedTitle)) failures.push(`缺少页面标识：${expectedTitle}`);
    if (batch === "A6" && route.id === "home" && !metrics.text.includes("Better SageRead")) {
      failures.push("首页品牌不是 Better SageRead");
    }
    if (batch === "A6" && route.id === "settings-about") {
      for (const expected of ["Better SageRead", "Feplus2/better-sageread", "AGPL-3.0", "xincmm/sageread"]) {
        if (!metrics.text.includes(expected)) failures.push(`关于页缺少：${expected}`);
      }
    }
    const screenshot = await call("Page.captureScreenshot", { format: "png" });
    const screenshotPath = `${outDirectory}/${width}-${route.id}.png`;
    writeFileSync(screenshotPath, Buffer.from(screenshot.data, "base64"));
    const entry = {
      batch,
      width,
      height,
      route: route.id,
      scrollWidth: metrics.scrollWidth,
      clientWidth: metrics.clientWidth,
      selectCount: metrics.selectCount,
      failures,
      screenshot: screenshotPath,
    };
    report.push(entry);
    console.log(`${failures.length ? "FAIL" : "PASS"} ${width}x${height} ${route.id} ${JSON.stringify({ scrollWidth: metrics.scrollWidth, clientWidth: metrics.clientWidth, selectCount: metrics.selectCount })}`);
  }
}

async function captureScene(width, height, id, expectedText, extraFailures = []) {
  const metrics = await evaluate(`(() => {
    const root = document.documentElement;
    const app = document.querySelector(".m-app");
    return {
      scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth, app?.scrollWidth ?? 0),
      clientWidth: root.clientWidth,
      selectCount: document.querySelectorAll("select").length,
      text: document.body.innerText,
      hasApp: Boolean(app),
      hasAI: Boolean(document.querySelector(".m-ai-screen")),
    };
  })()`);
  const failures = [...extraFailures];
  if (!metrics.hasApp) failures.push("缺少 .m-app");
  if (["ai", "ai-editor-return"].includes(id) && !metrics.hasAI) failures.push("全屏 AI 未挂载");
  if (metrics.scrollWidth > metrics.clientWidth) failures.push(`横向溢出 ${metrics.scrollWidth}>${metrics.clientWidth}`);
  if (metrics.selectCount) failures.push(`原生 select=${metrics.selectCount}`);
  if (expectedText && !metrics.text.includes(expectedText)) failures.push(`缺少场景标识：${expectedText}`);
  const screenshot = await call("Page.captureScreenshot", { format: "png" });
  const screenshotPath = `${outDirectory}/${width}-${id}.png`;
  writeFileSync(screenshotPath, Buffer.from(screenshot.data, "base64"));
  report.push({ batch, width, height, route: id, scrollWidth: metrics.scrollWidth, clientWidth: metrics.clientWidth, selectCount: metrics.selectCount, failures, screenshot: screenshotPath });
  console.log(`${failures.length ? "FAIL" : "PASS"} ${width}x${height} ${id} ${JSON.stringify({ scrollWidth: metrics.scrollWidth, clientWidth: metrics.clientWidth, selectCount: metrics.selectCount })}`);
}

async function goTo(path) {
  await evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/store/layout-store.ts");
    useLayoutStore.getState().navigateToHome();
    window.location.hash = ${JSON.stringify(`#${path}`)};
  })()`);
  await sleep(700);
}

async function clickVisible(selector, text) {
  return evaluate(`(() => {
    const items = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const target = items.find((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (!${JSON.stringify(text ?? null)} || element.textContent?.includes(${JSON.stringify(text ?? "")}));
    });
    if (!target) return false;
    target.click();
    return true;
  })()`);
}

async function runReaderScenes(width, height) {
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
  await goTo("/library");
  const bookOpened = await evaluate(`(() => {
    const row = [...document.querySelectorAll(".m-media-row")].find((element) => element.textContent?.includes("本地") && !element.textContent?.includes("云端"));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  await sleep(5500);
  await captureScene(width, height, "reader", "目录", bookOpened ? [] : ["没有可打开的本地图书"]);
  const bookId = await evaluate(`document.querySelector("[data-book-id]")?.dataset.bookId ?? ""`);
  if (bookId) {
    const before = await evaluate(`document.querySelector(".m-reader-bar-top")?.className ?? ""`);
    await evaluate(`window.postMessage({ type: "iframe-single-click", bookId: ${JSON.stringify(bookId)}, clientX: innerWidth / 2 }, "*")`);
    await sleep(300);
    const after = await evaluate(`document.querySelector(".m-reader-bar-top")?.className ?? ""`);
    if (before === after) await captureScene(width, height, "reader-toggle", "目录", ["中央热区未切换工具栏"]);
  }
  const selectionCreated = await evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/store/layout-store.ts");
    const activeId = useLayoutStore.getState().activeTabId;
    const view = activeId ? useLayoutStore.getState().getReaderStore(activeId)?.getState().view : null;
    const doc = view?.renderer.getContents()?.[0]?.doc;
    const text = doc?.querySelector("p")?.firstChild;
    if (!doc || !text || !text.textContent?.trim()) return false;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(8, text.textContent.length));
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const MouseEventConstructor = doc.defaultView?.MouseEvent ?? MouseEvent;
    doc.dispatchEvent(new MouseEventConstructor("mouseup", { bubbles: true }));
    const paragraph = text.parentElement;
    if (!paragraph) return false;
    const rect = paragraph.getBoundingClientRect();
    paragraph.dispatchEvent(new MouseEventConstructor("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(12, rect.width / 2),
      clientY: rect.top + Math.min(12, rect.height / 2),
    }));
    return true;
  })()`);
  let popupVisible = false;
  for (let attempt = 0; attempt < 12 && !popupVisible; attempt += 1) {
    await sleep(250);
    popupVisible = await evaluate(`Boolean(document.querySelector(".selection-popup"))`);
  }
  const selectionBefore = await evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/store/layout-store.ts");
    const activeId = useLayoutStore.getState().activeTabId;
    const view = activeId ? useLayoutStore.getState().getReaderStore(activeId)?.getState().view : null;
    const contents = view?.renderer.getContents() ?? [];
    return {
      activeId,
      hasView: Boolean(view),
      contents: contents.length,
      popup: Boolean(document.querySelector(".selection-popup")),
      selected: contents.map((content) => content.doc.getSelection()?.toString() ?? ""),
    };
  })()`);
  if (selectionOnly) console.log("SELECTION_BEFORE", JSON.stringify(selectionBefore));
  await evaluate(`window.__androidBack()`);
  await sleep(350);
  const popupClosed = await evaluate(`!document.querySelector(".selection-popup")`);
  const selectionAfter = await evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/store/layout-store.ts");
    const activeId = useLayoutStore.getState().activeTabId;
    const view = activeId ? useLayoutStore.getState().getReaderStore(activeId)?.getState().view : null;
    return (view?.renderer.getContents() ?? []).map((content) => content.doc.getSelection()?.toString() ?? "");
  })()`);
  const selectionCleared = selectionAfter.every((text) => !text);
  if (selectionOnly) console.log("SELECTION_AFTER", JSON.stringify({ popupClosed, selectionCleared, selectionAfter }));
  if (selectionCreated) await captureScene(width, height, "reader-selection-back", "", selectionCleared && popupClosed && selectionBefore.selected.some((text) => Boolean(text)) ? [] : ["返回后选区或弹层未清理", ...(selectionBefore.selected.some((text) => Boolean(text)) ? [] : ["真实选区未建立"]), ...(selectionCleared ? [] : ["选区仍存在"]), ...(popupClosed ? [] : ["弹层仍存在"])]);
  if (selectionOnly) {
    await goTo("/");
    return;
  }
  await clickVisible(".m-reader-act", "笔记");
  await sleep(500);
  await captureScene(width, height, "reader-notes", "★ 已星标");
  await clickVisible('[aria-label="返回阅读"]');
  await clickVisible(".m-reader-act", "目录");
  await sleep(350);
  await captureScene(width, height, "reader-toc", "章节目录");
  await clickVisible('[aria-label="返回阅读"]');
  await clickVisible(".m-reader-act", "标注");
  await sleep(350);
  await captureScene(width, height, "reader-annotations", "高亮与标注");

  await goTo("/papers");
  const paperOpened = await evaluate(`(() => {
    const row = [...document.querySelectorAll(".m-paper-row")].find((element) => element.textContent?.includes("本地") && !element.textContent?.includes("云端"));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  await sleep(4500);
  const paperMounted = await evaluate(`Boolean(document.querySelector(".m-paper-reader"))`);
  await captureScene(width, height, "paper-reader", "", [
    ...(paperOpened ? [] : ["没有可打开的本地论文"]),
    ...(paperMounted ? [] : ["论文移动阅读器未挂载"]),
  ]);
  await clickVisible('[aria-label="快速跳转图表"]');
  await sleep(300);
  await captureScene(width, height, "paper-figures", "快速跳转图表");
  await clickVisible('[aria-label="关闭快速跳转图表"]');
  await clickVisible('[aria-label="阅读翻译"]');
  await sleep(300);
  await captureScene(width, height, "paper-language", "阅读翻译");
  await clickVisible('[aria-label="关闭阅读翻译"]');
  await clickVisible(".m-reader-act", "笔记");
  await sleep(400);
  await captureScene(width, height, "paper-notes", "论文笔记");
  await clickVisible('[aria-label="返回阅读"]');
  await clickVisible(".m-reader-act", "标注");
  await sleep(350);
  await captureScene(width, height, "paper-annotations", "高亮与标注");
  await goTo("/");
}

if (["A3", "A6"].includes(batch)) {
  for (const width of (selectionOnly ? [393] : [393, 320])) await runReaderScenes(width, width === 393 ? 852 : 700);
}

async function runAIScenes(width, height) {
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
  await goTo("/chat");
  await captureScene(width, height, "ai", "");
  await clickVisible('[aria-label="历史对话"]');
  await sleep(300);
  await captureScene(width, height, "ai-history", "历史对话");
  await clickVisible(".m-history-drawer .m-icon-btn");
  await clickVisible('[aria-label="选择模型"]');
  await sleep(250);
  await captureScene(width, height, "ai-models", "选择模型");
  await clickVisible(".m-bottom-sheet .m-bottom-sheet-head .m-icon-btn");
  await clickVisible(".m-mode-chip");
  await sleep(250);
  await captureScene(width, height, "ai-thinking", "思考强度");
  await clickVisible(".m-bottom-sheet .m-bottom-sheet-head .m-icon-btn");
  await evaluate(`document.querySelectorAll(".m-mode-chip")[1]?.click()`);
  await sleep(250);
  await captureScene(width, height, "ai-search", "联网引擎");
  await clickVisible(".m-bottom-sheet .m-bottom-sheet-head .m-icon-btn");

  for (const text of ["第一段真实引用", "第二段真实引用", "第三段真实引用"]) {
    await evaluate(`window.dispatchEvent(new CustomEvent("quoteToChat", { detail: { selectedText: ${JSON.stringify(text)} } }))`);
  }
  await sleep(350);
  await captureScene(width, height, "ai-references", "已附 3 段引用");
  await clickVisible(".m-reference-all");
  await sleep(250);
  await captureScene(width, height, "ai-reference-list", "本轮已选引用");
  await clickVisible(".m-bottom-sheet .m-bottom-sheet-head .m-icon-btn");

  await evaluate(`document.querySelector(".m-composer-box textarea")?.focus()`);
  const longText = "移动阅读与 AI 需要保持清晰、可追溯和克制。".repeat(32);
  await call("Input.insertText", { text: longText });
  await sleep(450);
  await clickVisible(".m-input-expand.is-visible");
  await sleep(350);
  const fullscreenMounted = await evaluate(`Boolean(document.querySelector(".m-fullscreen-editor"))`);
  await captureScene(width, height, "ai-fullscreen", "", fullscreenMounted ? [] : ["全屏编辑器未挂载"]);
  const beforeClose = await evaluate(`document.querySelector(".m-fullscreen-body textarea")?.value ?? ""`);
  await clickVisible('[aria-label="收起全屏输入"]');
  await sleep(250);
  const afterClose = await evaluate(`document.querySelector(".m-composer-box textarea")?.value ?? ""`);
  await captureScene(width, height, "ai-editor-return", "", beforeClose === afterClose && afterClose.length > 0 ? [] : ["全屏编辑器收起后文本或光标链路不一致"]);
  await goTo("/");
}

if (["A4", "A6"].includes(batch)) {
  for (const width of [393, 320]) await runAIScenes(width, width === 393 ? 852 : 700);
}

async function runProviderOriginScenes(width, height) {
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
  await goTo("/chat");
  await clickVisible('[aria-label="选择模型"]');
  await clickVisible(".m-manage-providers");
  await sleep(500);
  await captureScene(width, height, "ai-provider-global-origin", "模型提供商");
  await evaluate(`window.__androidBack()`);
  await sleep(450);
  const globalReturned = await evaluate(`location.hash === "#/chat" && Boolean(document.querySelector(".m-ai-screen"))`);
  await captureScene(width, height, "ai-provider-global-return", "", globalReturned ? [] : ["全局 AI 提供商返回未回到 /chat"]);

  await goTo("/library");
  await evaluate(`(() => {
    const row = [...document.querySelectorAll(".m-media-row")].find((element) => element.textContent?.includes("本地") && !element.textContent?.includes("云端"));
    row?.click();
  })()`);
  await sleep(4500);
  await clickVisible('[aria-label="本书 AI 助手"]');
  await sleep(500);
  await clickVisible('[aria-label="选择模型"]');
  await clickVisible(".m-manage-providers");
  await sleep(500);
  await captureScene(width, height, "ai-provider-reader-origin", "模型提供商");
  await evaluate(`window.__androidBack()`);
  await sleep(700);
  const readerReturned = await evaluate(`Boolean(document.querySelector(".m-reader-panel .m-ai-screen"))`);
  await captureScene(width, height, "ai-provider-reader-return", "", readerReturned ? []: ["阅读 AI 提供商返回未恢复原作品 AI 面板"]);
  await goTo("/");
}

if (batch === "A6") {
  for (const width of [393, 320]) await runProviderOriginScenes(width, width === 393 ? 852 : 700);
}

const uniqueConsoleErrors = [...new Set(consoleErrors)].filter(Boolean);
const uniqueServerErrors = [...new Set(serverErrors)];
const result = {
  batch,
  report,
  consoleErrors: uniqueConsoleErrors,
  serverErrors: uniqueServerErrors,
};
writeFileSync(`${outDirectory}/report.json`, JSON.stringify(result, null, 2));
console.log(`CONSOLE_ERRORS=${uniqueConsoleErrors.length} RESOURCE_500=${uniqueServerErrors.length}`);
if (uniqueConsoleErrors.length) console.error(uniqueConsoleErrors.join("\n"));
if (uniqueServerErrors.length) console.error(uniqueServerErrors.join("\n"));
ws.close();
if (report.some((entry) => entry.failures.length) || uniqueConsoleErrors.length || uniqueServerErrors.length) {
  process.exit(1);
}
