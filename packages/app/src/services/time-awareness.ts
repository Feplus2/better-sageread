/**
 * Agent 当前时间感知。
 *
 * 当前时间只出现在 system prompt 最尾部的动态段（【当前阅读位置】之后），
 * 每轮更新只击穿尾部，前面的静态/准静态段保持稳定。
 *
 * 历史消息保持原文，不注入时间前缀，避免模型把系统元数据误认为自己的输出格式。
 * UIMessage.metadata.createdAt 仍照常用于持久化和 UI，不参与这里的模型提示组装。
 */

/** 秒/毫秒时间戳识别阈值：毫秒时间戳约 1.7e12，秒级约 1.7e9（1e11 秒 ≈ 公元 5138 年，不会误判） */
const MS_TIMESTAMP_THRESHOLD = 1e11;

/** 周一~周日（中文）；Date#getDay() 0=周日 */
const WEEKDAY_NAMES_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** 秒/毫秒时间戳 → Date；非法/非正值返回 null */
function toDate(value: number): Date | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value < MS_TIMESTAMP_THRESHOLD ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** YYYY-MM-DD HH:mm（本机时区、24h、补零）；number 入参允许秒或毫秒 */
export function formatDateTime(value: number | Date): string {
  const date = typeof value === "number" ? toDate(value) : value;
  if (!date || Number.isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

/** 周几（周一~周日中文） */
export function formatWeekday(value: number | Date): string {
  const date = typeof value === "number" ? toDate(value) : value;
  if (!date || Number.isNaN(date.getTime())) return "";
  return WEEKDAY_NAMES_ZH[date.getDay()] ?? "";
}

/** 时区名（Intl 不可用时退化为「本地时区」） */
function resolvedTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "本地时区";
  } catch {
    return "本地时区";
  }
}

/**
 * system prompt 最尾部的动态段：【当前时间】。
 * 必须拼在【当前阅读位置】之后（transport 负责顺序），保证它前面所有段逐字节稳定。
 */
export function currentTimeSection(now: number | Date = new Date()): string {
  const date = typeof now === "number" ? (toDate(now) ?? new Date()) : now;
  const when = formatDateTime(date);
  if (!when) return "";
  const weekday = formatWeekday(date);
  return [
    "【当前时间】",
    `${when}（${weekday}）· 时区 ${resolvedTimeZone()}`,
    "（涉及今天/昨天/多久之前/现在几点等问题时以此为准；时间会随每轮消息更新）",
  ].join("\n");
}

/**
 * 动态段拼接（transport 直接拼到 system prompt 最尾部）：
 * 顺序固定为【当前阅读位置】（可为空/降级文案）在前、【当前时间】压尾；
 * 位置段为空时也仍返回当前时间段——当前时间永远不缺席。
 */
export function composeDynamicTail(positionSection: string, now?: number | Date): string {
  const sections = [positionSection.trim(), currentTimeSection(now)].filter((section) => section.length > 0);
  return sections.join("\n\n");
}
