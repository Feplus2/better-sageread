import assert from "node:assert/strict";
import test from "node:test";
import { normalizeReaderFontUrl } from "../../pages/reader/utils/font-url.ts";
import { MOBILE_BACK_PRIORITY, resolveMobileRouteBack, sortMobileBackHandlers } from "./mobile-back-stack.ts";
import { buildMobilePaperToc, isMobileDocumentEnd, shouldDiscardMobileNote } from "./mobile-reader-utils.ts";
import { shouldDismissReaderSelection } from "./mobile-reader-utils.ts";
import {
  buildMobileDaySeries,
  buildMobileMonthCalendar,
  buildMobileYearHeatmap,
  summarizeMobileUsage,
} from "./mobile-statistics-utils.ts";
import { clampMobileFontSize, insertTextAtSelection } from "./mobile-ui.ts";

const convertOnce = (path) => `asset://localhost/${encodeURIComponent(path)}`;

test("移动字号限制为 14–22px，引用按当前光标区间插入并返回新光标", () => {
  assert.equal(clampMobileFontSize(12), 14);
  assert.equal(clampMobileFontSize(18), 18);
  assert.equal(clampMobileFontSize(26), 22);
  assert.deepEqual(insertTextAtSelection("你好📚", 2, 4, "⟦引用1⟧"), {
    value: "你好⟦引用1⟧",
    selectionStart: 7,
    selectionEnd: 7,
  });
});

test("划词弹层即使选区已折叠也必须优先消费返回", () => {
  assert.equal(shouldDismissReaderSelection(true, []), true);
  assert.equal(shouldDismissReaderSelection(false, [false, true]), true);
  assert.equal(shouldDismissReaderSelection(false, [false, false]), false);
});

test("阅读辅助页保留层级、空笔记丢弃与末尾阈值语义", () => {
  assert.equal(shouldDiscardMobileNote(" ", "\n"), true);
  assert.equal(shouldDiscardMobileNote("有标题", ""), false);
  const tree = buildMobilePaperToc([
    { id: "a", text: "A", level: 1 },
    { id: "a-1", text: "A1", level: 2 },
    { id: "a-2", text: "A2", level: 2 },
    { id: "b", text: "B", level: 1 },
  ]);
  assert.equal(tree.length, 2);
  assert.deepEqual(
    tree[0].children.map((node) => node.id),
    ["a-1", "a-2"],
  );
  assert.equal(isMobileDocumentEnd(180, 100, 280), true);
  assert.equal(isMobileDocumentEnd(100, 100, 280), false);
});

test("统计聚合使用真实会话时长，覆盖 24 小时、月历和闰年", () => {
  const day = new Date(2026, 11, 6, 12);
  const session = (id, startedAt, durationSeconds) => ({
    id,
    bookId: "book",
    startedAt,
    durationSeconds,
    createdAt: startedAt,
    updatedAt: startedAt,
  });
  const sessions = [
    session("a", new Date(2026, 11, 6, 9).getTime(), 1800),
    session("b", new Date(2026, 11, 6, 9, 30).getTime(), 900),
    session("c", new Date(2026, 11, 5, 9).getTime(), 600),
  ];
  const hours = buildMobileDaySeries(sessions, day);
  assert.equal(hours.length, 24);
  assert.equal(hours[9].minutes, 45);
  assert.equal(hours[8].minutes, 0);
  const month = buildMobileMonthCalendar(sessions, 2026, 11, day);
  assert.equal(month.startPad, 1);
  assert.equal(month.cells.filter((cell) => !cell.isPad).length, 31);
  assert.equal(month.cells.find((cell) => cell.day === 6).minutes, 45);
  assert.equal(buildMobileYearHeatmap(sessions, 2026).daysInYear, 365);
  assert.equal(buildMobileYearHeatmap([], 2028).daysInYear, 366);

  const usage = [
    { kind: "chat", modelId: "deepseek", inputTokens: 100, outputTokens: 40, createdAt: day.getTime() },
    { kind: "embed", modelId: "bge", inputTokens: 500, outputTokens: 0, createdAt: day.getTime() },
  ];
  assert.deepEqual(summarizeMobileUsage(usage, null).totals, {
    calls: 1,
    inputTokens: 100,
    outputTokens: 40,
    embedTokens: 500,
  });
  assert.deepEqual(summarizeMobileUsage(usage, null).models, [{ modelId: "deepseek", tokens: 140, percent: 100 }]);
});

test("Android 字体 asset URL 只编码一次，普通路径和桌面 URL 不变", () => {
  assert.equal(normalizeReaderFontUrl("/fonts/book.woff2", convertOnce), "/fonts/book.woff2");
  assert.equal(normalizeReaderFontUrl("https://example.com/font.woff2", convertOnce), "https://example.com/font.woff2");
  assert.equal(normalizeReaderFontUrl(convertOnce("/fonts/book.woff2"), convertOnce), convertOnce("/fonts/book.woff2"));
  const doubled = convertOnce(convertOnce("/fonts/寒蝉.woff2"));
  assert.equal(normalizeReaderFontUrl(doubled, convertOnce), convertOnce("/fonts/寒蝉.woff2"));
});

test("空间返回处理器始终按全屏写作、浮层、选中态、阅读辅助页的优先级排序", () => {
  const handlers = [
    { id: "reader", priority: MOBILE_BACK_PRIORITY.READER_AUX },
    { id: "sheet", priority: MOBILE_BACK_PRIORITY.OVERLAY },
    { id: "composer", priority: MOBILE_BACK_PRIORITY.FULLSCREEN_COMPOSER },
    { id: "selection", priority: MOBILE_BACK_PRIORITY.SELECTION },
  ];
  assert.deepEqual(
    sortMobileBackHandlers(handlers).map((handler) => handler.id),
    ["composer", "sheet", "selection", "reader"],
  );
  assert.deepEqual(
    handlers.map((handler) => handler.id),
    ["reader", "sheet", "composer", "selection"],
  );
});

test("提供商详情先回列表，列表从 AI 进入时直接回到 AI", () => {
  assert.deepEqual(
    resolveMobileRouteBack("/settings/providers/deepseek", {
      providersOrigin: "/chat",
      providerDetailOrigin: "/settings/providers",
    }),
    { kind: "navigate", path: "/settings/providers" },
  );
  assert.deepEqual(resolveMobileRouteBack("/settings/providers/deepseek", { providersOrigin: "/chat" }), {
    kind: "navigate",
    path: "/settings/providers",
  });
  assert.deepEqual(resolveMobileRouteBack("/settings/providers", { providersOrigin: "/chat" }), {
    kind: "navigate",
    path: "/chat",
  });
});

test("设置二三级页逐级返回，搜索详情先回搜索总览", () => {
  assert.deepEqual(resolveMobileRouteBack("/settings/search/sciverse", {}), {
    kind: "navigate",
    path: "/settings/search",
  });
  assert.deepEqual(resolveMobileRouteBack("/settings/appearance", {}), {
    kind: "navigate",
    path: "/settings",
  });
  assert.deepEqual(resolveMobileRouteBack("/settings", {}), { kind: "navigate", path: "/" });
});

test("统计回到真实来源，普通二级页和首页终点确定", () => {
  assert.deepEqual(resolveMobileRouteBack("/statistics", { statisticsOrigin: "/" }), {
    kind: "navigate",
    path: "/",
  });
  assert.deepEqual(resolveMobileRouteBack("/library", {}), { kind: "navigate", path: "/" });
  assert.deepEqual(resolveMobileRouteBack("/", {}), { kind: "exit" });
});

test("回收站返回真实来源，未知路由安全回首页", () => {
  assert.deepEqual(resolveMobileRouteBack("/trash", { trashOrigin: "/settings" }), {
    kind: "navigate",
    path: "/settings",
  });
  assert.deepEqual(resolveMobileRouteBack("/trash", {}), { kind: "navigate", path: "/" });
});
