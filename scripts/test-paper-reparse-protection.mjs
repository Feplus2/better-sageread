// 使用实际队列与重解析服务。替换文件系统、事件总线和任务中心，避免接触真实书库。
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const store = join(root, "node_modules/.pnpm");
const pkg = readdirSync(store).find((name) => name.startsWith("esbuild@"));
const esbuild = await import(pathToFileURL(join(store, pkg, "node_modules/esbuild/lib/main.js")).href);
const app = join(root, "packages/app");
const stubs = {
  "@/ai/mcp/mcp-manager": "export let callMcpServerTool, findZoteroBrainServer, parseMcpToolJson;",
  "@/services/paper-reference-service": "export const invalidateLibraryPaperIndex = () => {};",
  "@/services/paper-service": `
    export const listenPaperConvertProgress = async cb => { state.listener = cb; return () => {state.listener = null} };
    export const startPaperPdfImport = async p => state.listener({type:"done",pdf_path:p,paper_dir:"new",...state.flags});
    export const clearPaperConvertPendingDone = async p => state.cleared.push(p);
    export const getPaperConvertStatus = async () => ({pendingDones:state.pending,runningPdfPaths:[]});
    export const importPapers = async () => { state.imported++;return {failed:[],imported:1,skipped:0} };
    export const cancelPaperPdfImport = async () => {};
  `,
  "@/store/task-center-store": `
    export const registerTaskChannel = (name, {executor}) => {state.execute = executor};
    export const selectChannelAggregate = () => ({current:null,settled:[],running:[],queuedCount:0});
    export const useTaskCenterStore = { getState:()=>state, subscribe(){} };
  `,
  "@/store/convert-progress-store": "export const useConvertProgressStore = {}, runPaperImportRefresh = () => {};",
  "@/store/layout-store": "export const useLayoutStore = {getState:()=>({tabs:[]})};",
  "@/utils/task-conflict": "export const ensureTaskConflictChecker=()=>{};",
  "@tauri-apps/api/core": `
    export const invoke = async (cmd,p) => {
      if (cmd === "path_exists") return p.path.endsWith(".pdf");
      state.calls.push(cmd);
      if (cmd === "scan_papers_dir") return [{dir:"new",frontmatter:""}];
    };
  `,
  "@tauri-apps/api/path": "export const appDataDir=async()=>'/app', join=async(...parts)=>parts.join('/');",
  "@tauri-apps/plugin-fs": `
    export const readTextFile=async p=>p.endsWith(".json")?'{"zotero_key":"test"}':'text';
    export const exists=async()=>false, remove=async()=>{}, writeFile=async()=>{},readFile=async()=>{};
  `,
  sonner: "export const toast={success(){},error(){},warning(){},info(){}};",
};
const ctx = {
  taskId: "t",
  report() {},
  reportExtra() {},
  signal: new AbortController().signal,
  setResult(v) {
    state.result = v;
  },
};
const data = new Map();
globalThis.localStorage = {
  setItem: (k, v) => data.set(k, v),
  getItem: (k) => data.get(k),
  removeItem: (k) => data.delete(k),
};
const state = {
  tasks: {},
  cleared: [],
  calls: [],
  imported: 0,
  status: [],
  occupyForRecovery: () => ctx,
  settleRecoveredTask: (_, status) => state.status.push(status),
};
globalThis.state = state;
const built = await esbuild.build({
  stdin: {
    contents: `
      export { recoverPaperParseAfterReload } from "@/services/task-executors/paper-parse";
      export { reparsePapers } from "@/services/paper-reparse-service";
    `,
    resolveDir: app,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  alias: { "@": join(app, "src") },
  plugins: [
    {
      name: "temp-library",
      setup(build) {
        build.onResolve({ filter: /.*/ }, (a) =>
          Object.hasOwn(stubs, a.path) ? { path: a.path, namespace: "test" } : null,
        );
        build.onLoad({ filter: /.*/, namespace: "test" }, (a) => ({ contents: stubs[a.path] }));
      },
    },
  ],
});
const { recoverPaperParseAfterReload, reparsePapers } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`
);
const payload = { kind: "reparse", paperId: "old", title: "old", sourcePdfPath: "doc.pdf" };
for (const flags of [{ incomplete: true }, { degenerate: true }]) {
  state.flags = flags;
  await assert.rejects(state.execute({ taskId: "t", payload }, ctx), /已保留原论文/);
  assert.equal(state.result.outcome, "failed");
  assert.deepEqual(state.cleared.splice(0), ["doc.pdf"]);
  const report = await reparsePapers([{ ...payload, id: "old" }], {});
  assert.equal(report.failed.length, 1);
  assert.equal(report.done.length, 0);
  assert.deepEqual(state.cleared.splice(0), ["doc.pdf"]);
}
state.pending = [{ pdfPath: "recover.pdf", paperDir: "new", incomplete: true }];
localStorage.setItem("paperImportCurrentTask", JSON.stringify({ ...payload, pdfPath: "recover.pdf" }));
await recoverPaperParseAfterReload();
assert.deepEqual(state.status, ["error"]);
assert.deepEqual(state.cleared.splice(0), ["recover.pdf"]);
assert.deepEqual(state.calls, []);
assert.equal(state.imported, 0);
assert.equal(data.size, 0);

// 首次导入仍允许带警告入库。正常重解析仍保留 Zotero 回链并替换一次。
state.flags = { incomplete: true };
await state.execute({ taskId: "t", payload: { kind: "parse", pdfPath: "first.pdf" } }, ctx);
assert.equal(state.imported, 1);
assert.equal(state.result.incomplete, true);
state.flags = {};
await state.execute({ taskId: "t", payload }, ctx);
assert.equal(state.result.outcome, "imported");
assert.deepEqual(state.calls, ["inject_zotero_key", "scan_papers_dir", "replace_paper_content"]);
assert.deepEqual(state.cleared, ["first.pdf", "doc.pdf"]);
console.log("PASS 论文重解析的正常、内容缺失、重复异常、批量与刷新恢复路径，首次导入保留警告");
