// E2E：设置弹窗启动状态与尚未可用功能的导航可见性（需 dev 实例 CDP 9223）
const cdpPort = process.env.CDP_PORT ?? "9223";
const appPort = process.env.APP_PORT ?? "1420";
const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = pages.find((p) => p.type === "page" && p.url?.includes(`localhost:${appPort}`));
if (!page) throw new Error(`找不到 SageRead 页面（${cdpPort}/${appPort}）`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let mid = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
function cdp(method, params = {}) {
  const id = ++mid;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
}

const expression = `
(async () => {
  const checks = [];
  const check = (name, pass, info) => checks.push({ name, pass: !!pass, info: info == null ? "" : String(info) });
  const origin = location.origin;
  const { tauriStorage } = await import(origin + "/src/lib/tauri-storage.ts");
  const storageKey = "app-settings";
  const original = await tauriStorage.getItem(storageKey);

  try {
    await tauriStorage.setItem(storageKey, JSON.stringify({
      state: { isSettingsDialogOpen: true, settings: {} },
      version: 0,
    }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const store = await import(origin + "/src/store/app-settings-store.ts?settings-smoke=" + Date.now());
    await new Promise((resolve) => setTimeout(resolve, 150));
    check("旧持久化 isSettingsDialogOpen:true 启动时归一为 false",
      store.useAppSettingsStore.getState().isSettingsDialogOpen === false,
      store.useAppSettingsStore.getState().isSettingsDialogOpen);
  } finally {
    await tauriStorage.setItem(storageKey, original == null ? "null" : original);
  }

  const opener = [...document.querySelectorAll("button")].find((button) => {
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && button.querySelector("svg.lucide-settings");
  });
  if (!opener) throw new Error("找不到设置图标按钮");
  if (!document.querySelector('[role="dialog"]')) opener.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const text = document.querySelector('[role="dialog"]')?.innerText ?? "";
  check("设置导航不包含语音模型", !text.includes("语音模型"), text.includes("语音模型") ? "仍显示语音模型" : "已隐藏");
  check("其他设置导航保留", text.includes("常规") && text.includes("网络搜索") && text.includes("数据同步"), text.slice(0, 500));

  const pages = [
    ["常规", ["关于", "外观", "数据文件夹"]],
    ["字体管理", ["字体管理"]],
    ["向量模型", ["向量模型"]],
    ["数据同步", ["WebDAV 配置"]],
    ["科研搜索", ["科研搜索"]],
    ["网络搜索", ["网络搜索"]],
    ["Agent", ["Agent"]],
  ];
  for (const [label, titles] of pages) {
    const nav = [...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === label);
    if (!nav) {
      check(label + "标题可进入", false, "找不到导航项");
      continue;
    }
    nav.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
    for (const title of titles) {
      const h2 = [...document.querySelectorAll('[role="dialog"] h2')].find((item) => item.textContent.trim() === title);
      const style = h2 ? getComputedStyle(h2) : null;
      check(title + "标题框外独立一行且 18px/600 统一",
        !!h2 && !h2.parentElement.classList.contains("rounded-lg") && style.fontWeight === "600" && style.fontSize === "18px",
        h2 ? "card=" + h2.parentElement.classList.contains("rounded-lg") + " weight=" + style.fontWeight + " size=" + style.fontSize : "未找到 h2");
    }
  }
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return { checks };
})()
`;

const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
const { checks } = result.result?.result?.value ?? {};
if (!Array.isArray(checks)) {
  console.error("页面上下文执行失败:", JSON.stringify(result).slice(0, 1200));
  process.exit(1);
}

let pass = 0;
for (const c of checks) {
  console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}${c.info ? `  | ${c.info}` : ""}`);
  if (c.pass) pass++;
}
console.log(`\n${pass}/${checks.length} PASS`);
ws.close();
process.exit(checks.some((c) => !c.pass) ? 1 : 0);
