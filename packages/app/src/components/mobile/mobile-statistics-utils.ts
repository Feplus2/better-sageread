import type { AiUsageEntry } from "@/services/ai-usage-service";
import type { ReadingSession } from "@/types/reading-session";

export type MobileStatUnit = "day" | "week" | "month" | "year" | "all";

export function mobileWindowStart(unit: MobileStatUnit, now = new Date()): number | null {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (unit === "day") return start.getTime();
  if (unit === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return start.getTime();
  }
  if (unit === "month") return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  if (unit === "year") return new Date(now.getFullYear(), 0, 1).getTime();
  return null;
}

function keyOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function levelOf(seconds: number): number {
  if (seconds <= 0) return 0;
  if (seconds <= 900) return 1;
  if (seconds <= 2700) return 2;
  if (seconds <= 5400) return 3;
  return 4;
}

export function buildMobileDaySeries(sessions: ReadingSession[], date: Date) {
  const key = keyOf(date);
  const seconds = Array.from({ length: 24 }, () => 0);
  for (const session of sessions) {
    const started = new Date(session.startedAt);
    if (keyOf(started) === key) seconds[started.getHours()] += session.durationSeconds;
  }
  return seconds.map((value, hour) => ({
    label: `${String(hour).padStart(2, "0")}:00`,
    minutes: Math.round(value / 60),
  }));
}

export function buildMobileWeekSeries(sessions: ReadingSession[], date: Date) {
  const monday = new Date(date);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday);
    day.setDate(monday.getDate() + index);
    const key = keyOf(day);
    const seconds = sessions
      .filter((session) => keyOf(new Date(session.startedAt)) === key)
      .reduce((sum, session) => sum + session.durationSeconds, 0);
    return {
      label: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][index],
      minutes: Math.round(seconds / 60),
    };
  });
}

export function buildMobileMonthCalendar(sessions: ReadingSession[], year: number, month: number, now = new Date()) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startPad = (new Date(year, month, 1).getDay() + 6) % 7;
  const slotCount = Math.ceil((startPad + daysInMonth) / 7) * 7;
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const cells = Array.from({ length: slotCount }, (_, index) => {
    const day = index - startPad + 1;
    if (day < 1 || day > daysInMonth) {
      return { key: `pad-${index}`, day: 0, minutes: 0, level: 0, isPad: true, isFuture: false, isToday: false };
    }
    const date = new Date(year, month, day);
    const key = keyOf(date);
    const seconds = sessions
      .filter((session) => keyOf(new Date(session.startedAt)) === key)
      .reduce((sum, session) => sum + session.durationSeconds, 0);
    return {
      key,
      day,
      minutes: Math.round(seconds / 60),
      level: levelOf(seconds),
      isPad: false,
      isFuture: date.getTime() > todayStart.getTime(),
      isToday: date.getTime() === todayStart.getTime(),
    };
  });
  return { startPad, daysInMonth, cells };
}

export function buildMobileYearHeatmap(sessions: ReadingSession[], year: number) {
  const januaryFirst = new Date(year, 0, 1);
  const daysInYear = Math.round((new Date(year, 11, 31).getTime() - januaryFirst.getTime()) / 86400000) + 1;
  const startPad = (januaryFirst.getDay() + 6) % 7;
  const weekColumns = Math.ceil((startPad + daysInYear) / 7);
  const cells = Array.from({ length: weekColumns * 7 }, (_, index) => {
    const dayOffset = index - startPad;
    if (dayOffset < 0 || dayOffset >= daysInYear) {
      return { key: `pad-${index}`, minutes: 0, level: 0, isPad: true };
    }
    const date = new Date(year, 0, dayOffset + 1);
    const key = keyOf(date);
    const seconds = sessions
      .filter((session) => keyOf(new Date(session.startedAt)) === key)
      .reduce((sum, session) => sum + session.durationSeconds, 0);
    return { key, minutes: Math.round(seconds / 60), level: levelOf(seconds), isPad: false };
  });
  const monthColumns = Array.from({ length: 12 }, (_, month) => {
    const dayOffset = Math.round((new Date(year, month, 1).getTime() - januaryFirst.getTime()) / 86400000);
    return Math.floor((startPad + dayOffset) / 7);
  });
  return { daysInYear, weekColumns, cells, monthColumns };
}

type UsageLike = Pick<AiUsageEntry, "kind" | "modelId" | "inputTokens" | "outputTokens" | "createdAt">;

export function summarizeMobileUsage(usage: UsageLike[], start: number | null) {
  const inWindow = usage.filter((entry) => start === null || entry.createdAt >= start);
  const chat = inWindow.filter((entry) => entry.kind !== "embed");
  const embed = inWindow.filter((entry) => entry.kind === "embed");
  const modelTokens = new Map<string, number>();
  for (const entry of chat) {
    modelTokens.set(entry.modelId, (modelTokens.get(entry.modelId) ?? 0) + entry.inputTokens + entry.outputTokens);
  }
  const totalModelTokens = [...modelTokens.values()].reduce((sum, tokens) => sum + tokens, 0);
  return {
    totals: {
      calls: chat.length,
      inputTokens: chat.reduce((sum, entry) => sum + entry.inputTokens, 0),
      outputTokens: chat.reduce((sum, entry) => sum + entry.outputTokens, 0),
      embedTokens: embed.reduce((sum, entry) => sum + entry.inputTokens, 0),
    },
    models: [...modelTokens.entries()]
      .map(([modelId, tokens]) => ({
        modelId,
        tokens,
        percent: totalModelTokens ? Math.round((tokens / totalModelTokens) * 100) : 0,
      }))
      .sort((a, b) => b.tokens - a.tokens),
  };
}

export function formatMobileDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours} 小时 ${minutes} 分` : `${minutes} 分`;
}

export function formatMobileTokens(tokens: number): string {
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(2)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`;
  return String(tokens);
}
