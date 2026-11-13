// Agent 当前时间验证：CDP 连接 dev 页面，动态 import /src/services/time-awareness.ts。
// 契约：每轮当前时间包含本地日期、星期和时区，并位于动态段最尾部；历史消息不注入时间前缀。
// transport 的“历史原文不变 + instructions 含当前时间”由 scripts/test-transport-workspace-root.mjs 覆盖。
// 前置：dev 页面在跑（默认 CDP 9223 / localhost:1420）；本脚本不发起真实模型请求。
let failed = 0;
const ok = (cond, msg, detail) => {
  if (cond) console.log(`ok - ${msg}`);
  else {
    failed++;
    console.error(`FAIL - ${msg}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ""}`);
  }
};

const cdpPort = process.env.CDP_PORT ?? "9223";
const appPort = process.env.APP_PORT ?? "1420";
let list;
try {
  list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
} catch (error) {
  throw new Error(`连不上 CDP ${cdpPort}（先启动 dev 页面）：${String(error)}`);
}
const page = list.find(
  (target) =>
    target.type === "page" &&
    (target.url.includes(`localhost:${appPort}`) || target.url.includes(`127.0.0.1:${appPort}`)),
);
if (!page) throw new Error(`未找到 dev 页面（localhost:${appPort}）`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let mid = 0;
const pending = new Map();
const call = (method, params) => {
  const id = ++mid;
  const promise = new Promise((resolve) => pending.set(id, { resolve }));
  ws.send(JSON.stringify({ id, method, params }));
  return promise;
};
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id).resolve(message.result);
    pending.delete(message.id);
  }
};
await new Promise((resolve) => {
  ws.onopen = resolve;
});
const evalJS = async (expression) => {
  const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
};

const res = await evalJS(`
  (async () => {
    const time = await import("/src/services/time-awareness.ts");
    const policy = await import("/src/constants/shared-policy.ts");
    const local = new Date(2024, 2, 5, 9, 7, 0, 0);
    const ms = local.getTime();
    const sec = Math.floor(ms / 1000);
    const nowSection = time.currentTimeSection(local);
    const nowSectionDefault = time.currentTimeSection();
    const positionSection = "【当前阅读位置】\\n书籍：《示例》第三章 42%（md 字符 1234/3000）";
    const tailWithPosition = time.composeDynamicTail(positionSection, local);
    const tailWithoutPosition = time.composeDynamicTail("", local);
    const tailDegraded = time.composeDynamicTail("【当前阅读位置】\\n章节：第三章（精确坐标暂不可用）", local);

    return {
      fixed: time.formatDateTime(ms),
      fixedFromSec: time.formatDateTime(sec),
      fixedWeekday: time.formatWeekday(local),
      invalidEmpty: time.formatDateTime(Number.NaN) === "" && time.formatDateTime(0) === "",
      nowSection,
      nowSectionDefault,
      positionSection,
      tailWithPosition,
      tailWithoutPosition,
      tailDegraded,
      nowStarts: nowSectionDefault.startsWith("【当前时间】\\n"),
      nowHasWeekday: /周[一二三四五六日]/.test(nowSectionDefault),
      nowHasZone: /时区 \\S+/.test(nowSectionDefault),
      policyHasTimeRule:
        policy.SHARED_HOUSE_RULES.includes("时间感知") &&
        policy.SHARED_HOUSE_RULES.includes("【当前时间】") &&
        policy.SHARED_HOUSE_RULES.includes("不要臆测当前时间"),
      policyOmitsHistoryPrefix:
        !policy.SHARED_HOUSE_RULES.includes("历史消息的时间前缀") &&
        !policy.SHARED_HOUSE_RULES.includes("只读元数据") &&
        !policy.SHARED_HOUSE_RULES.includes("[YYYY-MM-DD HH:mm]"),
    };
  })()
`);

ok(res.fixed === "2024-03-05 09:07", "formatDateTime(固定毫秒) = 本地 YYYY-MM-DD HH:mm", res.fixed);
ok(res.fixedFromSec === res.fixed, "秒级与毫秒级当前时间输入口径一致", {
  ms: res.fixed,
  sec: res.fixedFromSec,
});
ok(res.fixedWeekday === "周二", "固定日期输出正确中文星期", res.fixedWeekday);
ok(res.invalidEmpty, "非法/零时间输入返回空串", res.invalidEmpty);
ok(res.nowStarts, "currentTimeSection 以【当前时间】开头", res.nowSectionDefault);
ok(res.nowHasWeekday, "当前时间段含中文周几", res.nowSectionDefault);
ok(res.nowHasZone, "当前时间段含时区", res.nowSectionDefault);
ok(
  res.tailWithPosition.startsWith(res.positionSection) && res.tailWithPosition.endsWith(res.nowSection),
  "composeDynamicTail：位置段在前、当前时间压尾",
  { tail: res.tailWithPosition },
);
ok(
  res.tailWithoutPosition === res.nowSection,
  "位置段为空时仍注入当前时间（且当前时间就是最后一段）",
  res.tailWithoutPosition,
);
ok(
  res.tailDegraded.startsWith("【当前阅读位置】") && res.tailDegraded.endsWith(res.nowSection),
  "位置段降级时当前时间仍在最尾部",
  res.tailDegraded,
);
ok(res.policyHasTimeRule, "SHARED_HOUSE_RULES 保留当前时间规则", res.policyHasTimeRule);
ok(res.policyOmitsHistoryPrefix, "SHARED_HOUSE_RULES 不再描述历史时间前缀", res.policyOmitsHistoryPrefix);

console.log("\n---- 当前时间段时间预览 ----");
console.log(res.nowSectionDefault);
console.log("---- 动态段（位置+当前时间）预览 ----");
console.log(res.tailWithPosition);
console.log("----");
ws.close();
console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
