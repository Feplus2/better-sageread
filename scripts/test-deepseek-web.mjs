// 仅模拟 IPC/密钥保管箱。用真实的 store、Zod、目录转发、确认队列和 Markdown 测试桌面链路。
// node scripts/test-deepseek-web.mjs （无需 API Key，不访问网络）
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = join(root, "packages/app");
const pnpm = join(root, "node_modules/.pnpm");
const pkg = readdirSync(pnpm).find((v) => v.startsWith("esbuild@"));
const { build } = await import(pathToFileURL(join(pnpm, pkg, "node_modules/esbuild/lib/main.js")).href);
const outfile = join(tmpdir(), "sage-web-" + randomUUID() + ".mjs");
await build({
  stdin: {
    resolveDir: app,
    loader: "tsx",
    contents: [
      'export { createRoot } from "react-dom/client";',
      'export { act, createElement as el } from "react";',
      'export { useProviderStore as provider } from "@/store/provider-store";',
      'export { useWebSearchStore as web } from "@/store/web-search-store";',
      'export { useAgentSettingsStore as agent } from "@/store/agent-settings-store";',
      'export { useAgentConfirmStore as confirm } from "@/store/agent-confirm-store";',
      'export * from "@/services/deepseek-access";',
      'export { resolveLlmParams } from "@/services/converter-service";',
      'export * from "@/services/answer-image-service";',
      'export { buildThreadMarkdown } from "@/lib/export-thread-markdown";',
      'export { buildThreadHtml } from "@/lib/export-thread-html";',
      'export * from "@/ai/tools/deepseek-web";',
      'export { webSearchTool } from "@/ai/tools/web-search";',
      'export { createProviderInstance } from "@/ai/providers/factory";',
      'export { chatReasoningProviderOptions } from "@/ai/providers/reasoning-map";',
      'export { buildLazyToolset } from "@/ai/tools/lazy-toolset";',
      'export { wrapToolsWithGuard } from "@/ai/utils/tool-guard";',
      'export * from "@/ai/utils/answer-images";',
      'export { imageEnvelope, viewedLibraryImage } from "@/ai/tools/image-shared";',
      'export { readImageTool } from "@/ai/tools/read-image";',
      'export { viewImagesTool } from "@/ai/tools/view-images";',
      'export { buildIllustrationGuide } from "@/ai/prompts/illustrations";',
      'export { truncateToolResultsForStorage as slim } from "@/ai/utils/tool-result-slimming";',
      'export { createAnswerImageRenderer } from "@/components/markdown/answer-image";',
      'export { Markdown, AnswerImagesContext } from "@/components/prompt-kit/markdown";',
      'export { default as WebSearchSettings } from "@/components/settings/web-search-settings";',
    ].join("\n"),
  },
  outfile, jsx: "automatic", bundle: true, format: "esm", platform: "node",
  alias: { "@": join(app, "src") }, define: { "import.meta.env.DEV": "false" },
  loader: { ".css": "empty" }, logLevel: "silent",
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  plugins: [{
    name: "offline",
    setup(b) {
      const mocks = {
        "@/lib/tauri-storage": "export const tauriStorage={getItem: async()=>null,setItem: async()=>{},removeItem: async()=>{}};",
        "../mcp/mcp-manager": "export const parseMcpToolName=()=>null;",
        "@/ai/utils/tool-catalog-audit": "export const auditToolCatalogCall=()=>{};",
      };
      b.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: "offline" } : null);
      b.onLoad({ filter: /.*/, namespace: "offline" }, ({ path }) => ({ contents: mocks[path] }));
    },
  }],
});

const { window } = new JSDOM("<!doctype html><div id='test'></div>", { url: "http://localhost/", pretendToBeVisual: true });
for (const key of [
  "window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "MouseEvent",
  "MutationObserver", "getComputedStyle", "localStorage", "sessionStorage", "requestAnimationFrame", "cancelAnimationFrame",
]) Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver = globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };

const calls = [];
const keys = new Map();
const page = { title: "测试页", content: "测".repeat(499) + "🌏" + "续".repeat(1900) };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const ref = "#sr-web-0123456789abcdef";
const candidate = { imageRef: ref, title: "Figure A", url: "https://example.com/paper", alt: "示意图", snippet: "资料" };
const imageBytes = () => Uint8Array.from(Buffer.from(png, "base64")).buffer;
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args = {}) {
    const key = args.category + ":" + args.key;
    if (cmd === "secret_has") return keys.has(key);
    if (cmd === "secret_set") return keys.set(key, args.value);
    if (cmd === "secret_delete") return keys.delete(key);
    if (cmd === "plugin:path|resolve_directory") return "C:\\SageRead\\";
    if (cmd === "plugin:fs|exists") return true;
    if (cmd === "plugin:fs|read_file") return imageBytes();
    calls.push({ cmd, args });
    if (cmd === "web_search") return [{ title: "搜索", url: candidate.url, snippet: "摘要" }];
    if (cmd === "web_fetch") return page;
    if (cmd === "image_search") return [candidate];
    if (cmd === "read_web_image" || cmd === "agent_read_image") return imageBytes();
    if (cmd === "agent_resolve_path") return {
      verdict: args.path.includes("outside") || (args.path.includes("/junction/") && !args.root?.includes("junction")) ? "out" : "in",
      resolved: args.path, exists: true, isDir: false,
    };
    if (cmd === "plugin:opener|open_url") return;
    throw new Error("Unexpected IPC " + cmd);
  },
};
const count = (cmd) => calls.filter((c) => c.cmd === cmd).length;
const last = (cmd) => calls.findLast((c) => c.cmd === cmd)?.args;
const m = await import(pathToFileURL(outfile).href).finally(() => unlinkSync(outfile));
const { provider, web, confirm, act, el, getWebAccess, effectiveModelKey } = m;
const container = document.querySelector("#test");
const ui = m.createRoot(container);
const model = { ...provider.getState().modelProviders.find((p) => p.provider === "deepseek"), apiKey: "fixture-model-secret" };
const setProvider = (p) => provider.setState({ modelProviders: [p] });
setProvider(model);
assert.equal(getWebAccess().toolsAvailable, false);
web.setState({ desktopWebTools: true });
assert.equal(getWebAccess().active, "builtin");
assert.equal(getWebAccess().toolsAvailable, true);
assert.deepEqual(getWebAccess().providers, ["deepseek"]);
web.setState({ deepseekKey: "fixture-web-secret" });
assert.equal(getWebAccess().useModelKey, false);
assert.equal(effectiveModelKey(model), model.apiKey);
const empty = { ...model, apiKey: "" };
assert.equal(effectiveModelKey(empty), "fixture-web-secret");
provider.setState({utilityModel:{providerId:"deepseek",modelId:"deepseek-flash"}});
setProvider(empty);
assert.deepEqual(m.resolveLlmParams(),{llmBaseUrl:"https://api.deepseek.com/v1",llmApiKey:"fixture-web-secret",llmModel:"deepseek-flash"});
assert.equal(provider.getState().modelProviders[0].apiKey,"");
setProvider({...empty,endpoints:{"openai-chat":"https://other.example.org/v1"}});
assert.throws(()=>m.resolveLlmParams(),/不能混用/);
setProvider({...empty,baseUrl:"https://other.example.org/v1"});
assert.throws(()=>m.resolveLlmParams(),/未配置/);
setProvider(model);
assert.equal(m.resolveLlmParams().llmApiKey,"fixture-model-secret");
for (const bad of [
  { ...empty, provider: "custom-deepseek" },
  ...["http://api.deepseek.com/v1","https://api.deepseek.com.other.com","https://evil.com/?api.deepseek.com",
      "https://u:p@api.deepseek.com/","https://api.deepseek.com:444/v1"].map((baseUrl) => ({ ...empty, baseUrl })),
]) {
  assert.equal(effectiveModelKey(bad), "");
  assert.equal(m.resolveWebAccess(web.getState(), { ...bad, apiKey: "other" }).hasModelKey, false);
}
web.setState({ desktopWebTools: false });
assert.equal(effectiveModelKey(empty), "");
web.setState({ desktopWebTools: true, deepseekKey: "" });
console.log("PASS 双向共享、独立覆盖、非官方端点与移动端隔离");

const draw = (node) => act(async () => { ui.render(node); });
await draw(el(m.WebSearchSettings));
const toggle = () => container.querySelector("#deepseek-web");
const keyField = () => container.querySelector("#deepseek-web-key");
assert.match(container.textContent, /正在复用模型提供商/);
assert.equal(toggle().getAttribute("aria-checked"), "true");
assert(!container.innerHTML.includes("fixture-model-secret"));
await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent.includes("设为网页搜索引擎")).click());
assert.equal(getWebAccess().active, "deepseek");
await act(async () => toggle().click());
assert.equal(getWebAccess().active, "builtin");
assert.equal(getWebAccess().toolsAvailable, false);
await assert.rejects(m.createWebFetchTool().execute({ url: candidate.url }), /开启/);
await act(async () => toggle().click());
await act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(keyField(), "fixture-web-secret");
  keyField().dispatchEvent(new window.Event("input", { bubbles: true }));
});
await act(async () => keyField().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
assert.equal(keys.get("web-search:deepseek"), "fixture-web-secret");
assert.equal(keyField().value, "");
assert(!localStorage.getItem("web-search-engine").includes("fixture-"));
assert(!localStorage.getItem("web-search-engine").includes("desktopWebTools"));
assert.equal(getWebAccess().useModelKey, false);
await act(async () => keyField().parentElement.querySelector("button").click());
assert.equal(getWebAccess().useModelKey, true);
assert.equal(keys.size, 0);
await draw(null);
console.log("PASS 设置开关、引擎选择、密钥保存与清除、明文不落盘");

web.getState().setActiveProvider("deepseek");
const options = { toolCallId: "t", messages: [] };
const message = (url) => ({ role: "user", parts: [{ type: "file", mediaType: "image/png", url }] });
const data = "data:image/png;base64," + png;
const attachments = m.latestImageAttachments([message("attachment://old.png"),message(data),{ role:"assistant",parts:[] }]);
assert.deepEqual(attachments, [data]);
assert.deepEqual(m.latestImageAttachments([message(data), message("https://example.com/tracker")]), []);
const tools = { webSearch: m.webSearchTool, webFetch: m.createWebFetchTool(), imageSearch: m.createImageSearchTool(attachments) };
const methods = m.buildLazyToolset(m.wrapToolsWithGuard(tools, "central"));
const call = (tool, args) => methods.useTool.execute({ tool, args }, options);
await call("webSearch", { reasoning:"核对",question:"SageRead" });
assert.equal(last("web_search").provider, "deepseek");
assert.equal(last("web_search").useModelKey, true);
const part1 = await call("webFetch", { url: candidate.url, maxChars: 500 });
assert.equal(part1.results.nextOffset, 499);
const part2 = await call("webFetch", { url: candidate.url, offset: part1.results.nextOffset });
assert.equal(part2.results.nextOffset, null);
assert.equal(part1.results.content + part2.results.content, page.content);
assert.equal(count("web_fetch"), 1);
assert.equal(last("web_fetch").useModelKey, true);
const middle = await call("webFetch", { url: candidate.url, offset:500 });
assert.deepEqual(middle.results,part2.results);
const aborted={...options,abortSignal:AbortSignal.abort()};
await assert.rejects(tools.webFetch.execute({url:"https://example.org/other"}, aborted), { name:"AbortError" });
await assert.rejects(tools.imageSearch.execute({query:"中止"}, aborted), { name:"AbortError" });
assert.equal(count("web_fetch"), 1);
assert.equal(count("image_search"), 0);
const textHits = await call("imageSearch", { query: "晶格" });
assert.deepEqual(textHits.results, [{...candidate,markdown:"![外部示例]("+candidate.imageRef+")"}]);
assert.equal(textHits.meta.mode, "text_to_image");
assert.equal(last("image_search").image, undefined);
assert.equal(last("image_search").useModelKey, true);
assert.equal(JSON.stringify(calls).includes("fixture-model-secret"), false);
web.setState({ deepseekKey: "fixture-web-secret" });
const region = { x_min:0,y_min:0,x_max:1,y_max:0.8 };
await call("imageSearch", { imageUrl: "https://example.com/a.jpg", region });
assert.deepEqual(last("image_search").image, { url:"https://example.com/a.jpg",region });
assert.equal(last("image_search").useModelKey, false);
for (const bad of [{}, {query:"x",region}, { imageUrl: candidate.url, region:{...region,x_min:1} }])
  assert.equal((await call("imageSearch", bad)).success, false);
assert.equal(count("image_search"), 2);
console.log("PASS 真实目录转发、搜索、Fetch 分页复用、区域反搜、无效请求拦截");

await assert.rejects(tools.imageSearch.execute({ attachmentIndex:1 }, options), /确认/);
const approvedUpload = { attachmentIndex: 1, uploadApproved: true };
for (const safetyMode of ["strict","relaxed","full"]) {
  m.agent.setState({ safetyMode });
  const guarded = m.wrapToolsWithGuard(tools, "reader").imageSearch;
  const before = count("image_search");
  const deny = guarded.execute(approvedUpload, options);
  assert.equal(confirm.getState().queue[0].skipSessionAllowlist, true);
  confirm.getState().resolvePending(false, true);
  assert.equal((await deny).meta.cancelled, true);
  const controller = new AbortController();
  const cancelled = guarded.execute(approvedUpload, { ...options,abortSignal:controller.signal });
  controller.abort();
  assert.equal((await cancelled).meta.cancelled, true);
  assert.equal(confirm.getState().queue.length, 0);
  assert.equal(count("image_search"), before);
  const allow = guarded.execute(approvedUpload, options);
  assert.equal(confirm.getState().queue.length, 1);
  confirm.getState().resolvePending(true, true);
  const result = await allow;
  assert.equal(result.meta.mode, "image_to_image");
  assert.equal(last("image_search").image.base64, png);
  assert.equal(JSON.stringify(result).includes(png), false);
  assert.equal(confirm.getState().sessionAllowlist.size, 0);
}
const denyFile = m.wrapToolsWithGuard(tools, "paper").imageSearch.execute({imagePath:"C:/outside/x.png",region},options);
await new Promise((r) => setImmediate(r));
assert.match(confirm.getState().queue[0].detail,/outside.*整张图片/s);
confirm.getState().resolvePending(false, false);
assert.equal((await denyFile).meta.cancelled, true);
assert.equal(count("agent_read_image"), 0);
const diskTool=m.createImageSearchTool(m.latestImageAttachments([message("attachment://disk.png")]));
const diskUpload=m.wrapToolsWithGuard({imageSearch:diskTool}, "central").imageSearch.execute({attachmentIndex:1,region},options);
assert.equal(confirm.getState().queue.length, 1);
confirm.getState().resolvePending(true, false);
const reverseResult = await diskUpload;
assert.equal(reverseResult.meta.mode,"image_to_image");
assert.match(reverseResult.meta.note,/相似候选/);
assert(!textHits.meta.note);
assert.deepEqual(last("image_search").image,{base64:png,region});
console.log("PASS 各安全模式逐次确认、拒绝和中止不发图、授权不可复用");

web.getState().setDeepseekEnabled(false);
const doc = m.libraryImageRefs("C:\\SageRead\\","book-a",[
  "C:/SageRead/books/book-a/images/1.png", "C:/SageRead/books/book-a/../other.png",
  "C:/SageRead/books/book-b/x.png", "C:/SageRead/image-cache/epub/book-a/ch01.img", "C:/other.png",
], "读本");
assert.equal(doc.length, 2);
assert(!m.validLibraryImage("books/a/../b/secret.png"));
await assert.rejects(m.loadAnswerImage("bad","books/junction/images/escape.png"),/原文目录/);
assert.equal(count("agent_read_image"),0);
assert(!m.safeWebLink("https://example.org/\nignore"));
const fig = doc[0];
assert.equal(fig.markdown, "![文献原图]("+fig.imageRef+")");
const parts = [
  { type:"tool-useTool", input:{ tool:"readDocument" }, output:{ doc:{title:"材料读本"},answerImages:doc, text:"文".repeat(8000) } },
  { type:"tool-imageSearch", output:textHits },
  { type:"tool-webFetch", output:part2 },
  { type:"text", text:"![晶格]("+fig.imageRef+")\n\n![图例]("+ref+")" },
];
const [stored] = m.slim([{ role:"assistant", parts }]);
assert.deepEqual(stored.parts[0].output.answerImages, [fig]);
assert.equal(m.answerImageMap(stored.parts).get(fig.imageRef).title,"材料读本");
assert.equal(stored.parts[2].output.results.content.length, 1000);
assert.equal(m.answerImageMap(stored.parts).size, 2);
assert.deepEqual(m.slim([stored]), [stored]);
assert(!JSON.stringify(stored).includes("data:image/"));
const render = (text, items=stored.parts) => draw(el(m.AnswerImagesContext.Provider, { value:m.createAnswerImageRenderer(items) }, el(m.Markdown,null,text)));
await render(stored.parts[3].text);
assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length, 2, container.innerHTML.slice(0,500));
assert.equal(last("agent_read_image").allowOutside, false);
assert.equal(last("agent_read_image").expectedResolved, last("agent_read_image").path);
assert.equal(last("read_web_image").id, ref.slice(8));
assert.match(container.textContent,/example\.com/);
assert.match(container.textContent,/读本/);
assert.match(container.querySelector("img").src, /^blob:/);
await act(async () => container.querySelector("button[aria-label^='放大查看']").click());
assert(document.body.querySelectorAll("img").length >= 3);
await render("![未授权]("+ref+")\n\n![跟踪](https://example.com/log)\n\n![越界](books/a/%2e%2e/other.png)", []);
assert.equal(container.querySelectorAll("img").length, 0);
assert.equal(count("read_web_image"), 1);
assert.equal(count("agent_read_image"), 1);
const copy = m.formatAnswerImages(stored.parts[3].text,stored.parts);
assert(!copy.includes("#sr-") && !copy.includes("data:image"));
assert.match(copy,/读本/);
assert(copy.includes(candidate.url));
// 真实回答曾将字段名一起写进括号。回放这一写法，仍只允许本条消息里的工具引用。
const mislabeled = "![图 1 密排结构俯视图](imageRef "+fig.imageRef+")";
const recovered = [...stored.parts.slice(0,3), {type:"text",text:mislabeled}];
assert.equal(m.normalizeAnswerImageRefs(mislabeled),mislabeled.replace("imageRef ",""));
assert.deepEqual([...m.citedImages(recovered).keys()],[fig.imageRef]);
assert.equal(m.formatAnswerImages(mislabeled,recovered),"图 1 密排结构俯视图（材料读本）");
for(const raw of ["![网络](imageRef https://example.org/log)","![本地](imageRef books/a/image.png)","![伪造](imageRef #sr-doc-abcd)", "`"+mislabeled+"`"]) {
  assert.equal(m.normalizeAnswerImageRefs(raw),raw);
}
await render(mislabeled,recovered);
assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length,1);
const reads = count("agent_read_image");
await render(mislabeled,[]);
assert.equal(container.querySelectorAll("img").length,0);
assert.equal(count("agent_read_image"), reads);
const cached = "#sr-web-aabbccddeeff0011";
const unchosen = "#sr-web-ffffffffffffffff";
const background = [
  { type:"tool-useTool",input:{tool:"imageSearch"},output:{results:[{...candidate,imageRef:cached},{...candidate,imageRef:unchosen}]} },
  { type:"text",text:"![后台图片]("+cached+")" },
];
m.cacheCitedWebImages(background);
m.cacheCitedWebImages(background);
await new Promise((r) => setImmediate(r));
m.cacheCitedWebImages(background);
assert.equal(count("read_web_image"), 2);
assert.equal(last("read_web_image").id, cached.slice(8));
// 反搜实测有模型把 originalUrl 直接写入 Markdown。只可匹配已有候选，仍走注册的图片 ID。
const originalUrl = "http://images.example.org/camera/one.jpeg";
const renderedPhoto = "![候选]("+originalUrl+")";
const photoTool = { type:"tool-useTool", input:{tool:"imageSearch"}, output:{results:[{...candidate,originalUrl}]} };
const photoParts = [photoTool,{type:"text",text:renderedPhoto}];
const photoMap=m.answerImageMap(photoParts);
assert.equal(m.resolveAnswerImage(photoMap,originalUrl)?.imageRef,ref);
assert.equal(m.resolveAnswerImage(photoMap,originalUrl+"?track=1"),undefined);
assert.equal(m.resolveAnswerImage(photoMap,candidate.url),undefined);
const ambiguous = new Map([...photoMap,[unchosen,{...candidate,imageRef:unchosen,originalUrl}]]);
assert.equal(m.resolveAnswerImage(ambiguous,originalUrl),undefined);
assert.equal(m.resolveAnswerImage(ambiguous,ref)?.imageRef,ref);
assert.deepEqual([...m.citedImages(photoParts).keys()],[ref]);
const photoReads=count("read_web_image");
await render(renderedPhoto,photoParts);
assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length,1);
assert.match(container.querySelector("img").src,/^blob:/);
assert.equal(last("read_web_image").id,ref.slice(8));
assert.equal(count("read_web_image"),photoReads+1);
await render(renderedPhoto,[]);
assert.equal(container.querySelectorAll("img").length,0);
assert.equal(count("read_web_image"),photoReads+1);
assert.equal(m.formatAnswerImages(renderedPhoto,[]),renderedPhoto);
assert.equal(m.formatAnswerImages(renderedPhoto,photoParts),"候选（[图片来源]("+candidate.url+")）");
// 书内图片有时在本轮只调用 readImage，正文直接抄了工具的盘符路径。
// 用直接调用、目录牌转发、旧消息占位与新消息引用覆盖同一条链路。
const localPath = "C:/SageRead/books/book-a/images/1.png";
const localText = "![图一](" + localPath + ")";
const makeRead = (path, { multi = false, forwarded = false, registered, state = "output-available" } = {}) => {
  const tool = multi ? "viewImages" : "readImage";
  const args = multi ? {paths:[path]} : {path};
  const label = m.imageEnvelope({ label:path, mediaType:"image/png", ordinal:multi ? "第 1/1 张：" : undefined, imageRef:registered?.imageRef });
  return {
    type: forwarded ? "tool-useTool" : "tool-" + tool, state,
    input: forwarded ? {tool, args} : args,
    output: {
      type:"content",
      ...(registered ? {answerImages:[registered]} : {}),
      value: [
        {type:"text",text:label},
        forwarded ? {type:"text",text:"[图片 #1 内容已交给模型，base64 不写入聊天记录]"} : {type:"file",mediaType:"image/png",url:"data:image/png;base64,"+png},
      ],
    },
  };
};
const localParts = (tool, text=localText) => [tool, {type:"text",text}];
const oldRead = makeRead(localPath,{forwarded:true});
const oldAnswer = localParts(oldRead);
await render(localText,oldAnswer);
assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length,1,"历史 readImage 配图应能直接显示");
assert.equal(last("agent_read_image").allowOutside,false);
assert.equal(last("agent_read_image").path.replaceAll("\\","/"),localPath);
assert(!container.innerHTML.includes("C:/SageRead"));
assert.equal(m.formatAnswerImages(localText,oldAnswer),"图一（文献原图）");
const viaBatch = makeRead(localPath,{multi:true});
const [storedBatch]=m.slim([{role:"assistant",parts:localParts(viaBatch)}]);
assert(!JSON.stringify(storedBatch).includes("data:image/"));
await render(localText,storedBatch.parts);
assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length,1);
const ephemeral = "C:/SageRead/image-cache/epub/book-a/第 1 章 (2).img";
const portable = await m.viewedLibraryImage(ephemeral);
assert.equal(portable.path,"image-cache/epub/book-a/第 1 章 (2).img");
assert.match(portable.imageRef,/^#sr-doc-[a-f0-9]{12}$/);
assert.equal(await m.viewedLibraryImage("C:/unrelated/books/book-a/images/1.png"),undefined);
assert.equal(await m.viewedLibraryImage("C:/SageRead/books/book-a/../other.png"),undefined);
const multiRead = makeRead(ephemeral,{forwarded:true,multi:true,registered:portable});
assert(multiRead.output.value[0].text.includes("]("+portable.imageRef+")"));
const portableText = "![书图]("+portable.imageRef+")";
const portableParts = localParts(multiRead, portableText);
for (const body of [portableText,"![书图](<"+ephemeral+">)","![书图](file:///"+encodeURI(ephemeral)+")"]) {
  const items = localParts(multiRead,body);
  await render(body,items);
  assert.equal(container.querySelectorAll("[data-region=answer-figure] img").length,1);
  assert.deepEqual([...m.citedImages(items).keys()],[portable.imageRef]);
  assert.equal(m.formatAnswerImages(body,items),"书图（文献原图）");
}
const beforeBadLocal = count("agent_read_image");
for (const [body, tools] of [
  [localText,[]], [localText,[makeRead(localPath,{state:"output-error"})]],
  [localText,[{...oldRead,output:{type:"error-text",value:localPath}}]],
  [localText,[{...oldRead, input:{tool:"readImage", args:{path:"C:/different.jpg"}}}]],
  [localText,[{...oldRead,input:{tool:"mcp_spoof",args:{path:localPath}}}]],
  ["![假](C:/Profiles/test/books/book-a/images/1.png)",[oldRead]],
  ["![假](C:/Profiles/test/books/book-a/images/1.png)",[makeRead("C:/Profiles/test/books/book-a/images/1.png")]],
  ["![假](C:/SageRead/books/book-a/../b/secret.png)",[makeRead("C:/SageRead/books/book-a/../b/secret.png")]],
  ["![假](C:/SageRead/books/junction/images/escape.png)",[makeRead("C:/SageRead/books/junction/images/escape.png")]],
  ["![假](C:\\Profiles\\test\\sensitive file.png)",[]],["![假](file:///C:/Profiles/test/photo.jpg)",[]],
  ['![假](<C:/Profiles/test/figure (a (b)).jpg> "title")',[]],
  ["![假](/Profiles/test/secret.png)",[]],["![假](<C:/Profiles/test/目录 (2)/图 1.jpg>)",[]],
]) {
  const items=[...tools,{type:"text",text:body}];
  await render(body,items);
  assert.equal(container.querySelectorAll("img").length,0);
  const redacted = m.formatAnswerImages(body,items);
  assert.doesNotMatch(redacted,/SageRead|Profiles|file:|secret\.png|#sr-/i);
}
assert.equal(count("agent_read_image"),beforeBadLocal);
assert.equal(m.formatAnswerImages("见 C:/work/example.txt",[]),"见 C:/work/example.txt");
console.log("PASS 历史书图、批量图片、临时 EPUB 图片、跨消息隔离及复制路径保护");
// URL.createObjectURL 使用 Node Blob。导出阶段改用 JSDOM 的 FileReader 与配套 Blob。
globalThis.Blob = window.Blob;
globalThis.FileReader = window.FileReader;
// 真实的读图工具、目录牌转发和落库副本。这里只代替 JSDOM 缺少的像素解码。
globalThis.Image = class { naturalWidth = 1; naturalHeight = 1; async decode() {} };
provider.setState({ selectedModel: null });
const directOutput = await m.readImageTool.execute({path:localPath},options);
assert.equal(directOutput.answerImages.length,1);
const freshPart = {type:"tool-readImage",state:"output-available",input:{path:localPath},output:directOutput};
const freshParts = localParts(freshPart,directOutput.answerImages[0].markdown);
const [freshStored]=m.slim([{role:"assistant",parts:freshParts}]);
assert.deepEqual([...m.citedImages(freshStored.parts).keys()],[directOutput.answerImages[0].imageRef]);
assert(!JSON.stringify(freshStored).includes("data:image/"));
const batchArgs={paths:[localPath,ephemeral,"C:/work/project/figure.png"]};
const viaCatalog=m.buildLazyToolset({viewImages:m.viewImagesTool});
const toolInput={tool:"viewImages",args:batchArgs};
const batchOutput=await viaCatalog.useTool.execute(toolInput,{...options,toolCallId:"read-052"});
assert.equal(batchOutput.answerImages.length,2);
assert(!JSON.stringify(batchOutput).includes("data:image/"));
const registration={type:"tool-useTool",state:"output-available",input:toolInput,output:batchOutput};
const batchParts=localParts(registration, batchOutput.answerImages.map(x=>x.markdown).join("\n\n"));
assert.deepEqual([...m.citedImages(batchParts).keys()],batchOutput.answerImages.map(x=>x.imageRef));
assert.equal(m.answerImageMap(batchParts).size,2);
const batchDoc = await m.messagesWithExportImages([{role:"assistant",parts:batchParts}]);
assert.equal(m.buildThreadMarkdown(batchDoc,{title:"test"}).split("data:image/png;base64,").length,3);
console.log("PASS 实际 readImage 和 viewImages 经目录牌、图片字节占位和重载后仍可导出，工作区图不注册");
for(const parts of [oldAnswer,storedBatch.parts,portableParts,freshStored.parts]) {
  const input={role:"assistant",parts};
  const original=JSON.stringify(input);
  const exportCopy=await m.messagesWithExportImages([input]);
  for (const body of [m.buildThreadMarkdown(exportCopy,{title:"测试"}),m.buildThreadHtml(exportCopy,{title:"测试"})]) {
    assert.match(body,/data:image\/png;base64,/);
    assert.doesNotMatch(body,/C:|image-cache\/epub|#sr-|<path>/i);
  }
  assert.equal(JSON.stringify(input),original);
}
const unavailable = await m.messagesWithExportImages([{role:"assistant",parts:[{type:"text",text:"![图](C:/Profiles/test/private.png)"}]}]);
assert.equal(unavailable[0].parts[0].text,"图（图片不可用）");
console.log("PASS 书内图片导出内嵌，无法核对的绝对路径仅保留图注，不改历史消息");
const exports = await m.messagesWithExportImages([stored]);
const md = m.buildThreadMarkdown(exports, { title:"测试" });
const html = m.buildThreadHtml(exports, { title:"测试" });
for (const result of [md,html]) {
  assert.equal(result.split("data:image/png;base64,").length,3);
  assert(!result.includes("#sr-"));
  assert(result.includes(candidate.url));
}
assert(!JSON.stringify(stored).includes("data:image/"));
assert(!m.buildThreadMarkdown([stored], { title:"测试" }).includes("data:image/"));
assert.equal(document.querySelectorAll("img").length,0);
console.log("PASS 后台会话只缓存采用的图，复制保留出处，导出内嵌图片且不污染历史");
const photoExport=await m.messagesWithExportImages([{role:"assistant",parts:photoParts}]);
assert.match(photoExport[0].parts[1].text,/^!\[候选\]\(data:image\/png;base64,/);
assert.equal(photoParts[1].text,renderedPhoto);
console.log("PASS 反搜原图链接只匹配本条消息中唯一候选，读取与导出走登记的引用");
assert(!m.buildIllustrationGuide(false,{readDocument:{}}).includes("imageSearch"));
assert(!m.buildIllustrationGuide(true,{imageSearch:{},getFigures:{}}).includes("readDocument"));
const guide = m.buildIllustrationGuide(true,{imageSearch:{},readDocument:{}});
assert.match(guide,/默认用文字/);
assert.match(guide,/辨认实物.*主动/);
assert.match(guide,/整篇最多两张/);
assert.match(guide,/用户明确的格式、资料范围和联网要求优先/);
assert.match(guide,/readImage.*核对/);
assert.doesNotMatch(guide,/imageRef的原值/);
assert.equal(m.buildIllustrationGuide(false,{}),"");
await act(async () => ui.unmount());
window.close();
console.log("PASS 保存与回读、关闭联网后引用书图、真实 Markdown 配图与预览、不自动加载伪造链接");
// 用真正安装的 SDK 生成请求并在 fetch 边界截获，验证枚举解析和最终序列化，不连接服务端。
for (const [id,baseUrl,modelId,level,field,value] of [
  ["gemini","https://generativelanguage.googleapis.com/v1beta","gemini-helium","xhigh","generationConfig",{thinkingConfig:{thinkingLevel:"xhigh"}}],
  ["openrouter","https://openrouter.ai/api/v1","deepseek/deepseek-v4.1-flash-1214","max","reasoning",{effort:"max"}],
  ["deepseek","https://api.deepseek.com","deepseek-flash","off","thinking",{type:"disabled"}],
  ["deepseek","https://api.deepseek.com","deepseek-flash","max","output_config",{effort:"max"}],
]) {
  let body;
  const instance=m.createProviderInstance({
    providerId:id, apiKey:"mock",baseUrl,modelId,reasoningLevelRef:()=>level,
    fetch:async (_url,init)=>{body=JSON.parse(init.body);throw new Error("offline request captured");},
  });
  await assert.rejects(instance(modelId).doGenerate({
    prompt:[{role:"user",content:[{type:"text",text:"hi"}]}],
    providerOptions:m.chatReasoningProviderOptions(id,modelId,level),
  }));
  assert.deepEqual(body?.[field],value,modelId+" "+level);
}
console.log("PASS Gemini、OpenRouter 与 DeepSeek 官方 SDK 最终请求体");
// UI 依赖保有常驻计时器。所有异步操作和断言已完成。
process.exit(0);
