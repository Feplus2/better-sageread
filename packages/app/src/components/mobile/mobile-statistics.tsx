import MobilePageShell from "@/components/mobile/mobile-page-shell";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import {
  type MobileStatUnit,
  buildMobileDaySeries,
  buildMobileMonthCalendar,
  buildMobileWeekSeries,
  buildMobileYearHeatmap,
  formatMobileDuration,
  formatMobileTokens,
  mobileWindowStart,
  summarizeMobileUsage,
} from "@/components/mobile/mobile-statistics-utils";
import { type AiUsageEntry, getAiUsageEntries } from "@/services/ai-usage-service";
import { getAllReadingSessions } from "@/services/reading-session-service";
import { useProviderStore } from "@/store/provider-store";
import type { ReadingSession } from "@/types/reading-session";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const UNITS: { id: MobileStatUnit; label: string }[] = [
  { id: "day", label: "今日" },
  { id: "week", label: "本周" },
  { id: "month", label: "本月" },
  { id: "year", label: "今年" },
  { id: "all", label: "全部" },
];

function HeatmapScaleLegend() {
  return (
    <span className="heatmap-legend-scale">
      <span>少</span>
      <span className="hm-cell" />
      <span className="hm-cell lv-1" />
      <span className="hm-cell lv-2" />
      <span className="hm-cell lv-3" />
      <span className="hm-cell lv-4" />
      <span>多</span>
    </span>
  );
}

function MobileLineChart({
  data,
  title,
  showTickAt,
}: {
  data: { label: string; minutes: number }[];
  title: string;
  showTickAt: (index: number) => boolean;
}) {
  const width = 320;
  const height = 196;
  const pad = { top: 18, right: 12, bottom: 26, left: 34 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const rawMax = Math.max(...data.map((item) => item.minutes), 10);
  const yMax = Math.ceil(rawMax / 20) * 20;
  const yTicks = [0, Math.round(yMax / 2), yMax];

  const coords = data.map((item, index) => ({
    ...item,
    x: pad.left + (data.length === 1 ? innerW / 2 : (index / (data.length - 1)) * innerW),
    y: pad.top + innerH - (item.minutes / yMax) * innerH,
  }));
  const peakVal = Math.max(...data.map((item) => item.minutes));
  const lineD = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${(pad.top + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(pad.top + innerH).toFixed(1)} Z`;

  return (
    <svg className="stats-chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
      {yTicks.map((tv) => {
        const yy = pad.top + innerH - (tv / yMax) * innerH;
        return (
          <g key={tv}>
            <line className="chart-grid-line" x1={pad.left} y1={yy} x2={width - pad.right} y2={yy} />
            <text className="chart-axis-label" x={pad.left - 6} y={yy + 3.5} textAnchor="end">
              {tv}分
            </text>
          </g>
        );
      })}
      <path className="chart-area-path" d={areaD} />
      <path className="chart-line-path" d={lineD} />
      {coords.map((c) => {
        const isPeak = peakVal > 0 && c.minutes === peakVal;
        return (
          <circle
            key={c.label}
            className={`chart-dot${isPeak ? " is-peak" : ""}`}
            cx={c.x}
            cy={c.y}
            r={isPeak ? 4.4 : 3.2}
          >
            <title>
              {c.label} · {c.minutes} 分
            </title>
          </circle>
        );
      })}
      {coords.map((c, idx) =>
        showTickAt(idx) ? (
          <text
            key={c.label}
            className="chart-axis-label"
            x={c.x}
            y={height - 6}
            textAnchor={idx === 0 ? "start" : idx === coords.length - 1 ? "end" : "middle"}
          >
            {c.label}
          </text>
        ) : null,
      )}
    </svg>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stats-kpi-card">
      <span className="stats-kpi-label">{label}</span>
      <strong className="stats-kpi-val">{value}</strong>
      {sub ? <span className="stats-kpi-sub">{sub}</span> : null}
    </div>
  );
}

export default function MobileStatistics() {
  const [sessions, setSessions] = useState<ReadingSession[]>([]);
  const [usage, setUsage] = useState<AiUsageEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unit, setUnit] = useState<MobileStatUnit>("month");
  const now = useMemo(() => new Date(), []);
  const [monthCursor, setMonthCursor] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [year, setYear] = useState(now.getFullYear());
  const modelProviders = useProviderStore((state) => state.modelProviders);
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const modelNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of modelProviders) {
      for (const model of provider.models) {
        if (model.name) map.set(model.id, model.name);
      }
    }
    return map;
  }, [modelProviders]);
  const heatmapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([getAllReadingSessions(), getAiUsageEntries()])
      .then(([sessionData, usageData]) => {
        if (cancelled) return;
        setSessions(sessionData);
        setUsage(usageData);
      })
      .catch((reason) => {
        if (!cancelled) setError(String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const start = mobileWindowStart(unit, now);
  const windowSessions = useMemo(
    () => (start === null ? sessions : sessions.filter((session) => session.startedAt >= start)),
    [sessions, start],
  );
  const totalSeconds = windowSessions.reduce((sum, session) => sum + session.durationSeconds, 0);
  const activeDays = new Set(windowSessions.map((session) => new Date(session.startedAt).toDateString())).size;
  const summary = useMemo(() => summarizeMobileUsage(usage, start), [usage, start]);
  const earliest = sessions.length ? Math.min(...sessions.map((session) => session.startedAt)) : now.getTime();
  const earliestDate = new Date(earliest);
  const minYear = Math.min(earliestDate.getFullYear(), now.getFullYear());
  const monthCalendar = useMemo(
    () => buildMobileMonthCalendar(sessions, monthCursor.year, monthCursor.month, now),
    [sessions, monthCursor, now],
  );
  const monthActiveDays = useMemo(
    () => monthCalendar.cells.filter((cell) => !cell.isPad && !cell.isFuture && cell.level > 0).length,
    [monthCalendar],
  );
  const yearHeatmap = useMemo(() => buildMobileYearHeatmap(sessions, year), [sessions, year]);
  const lineData = useMemo(() => {
    if (unit === "day") {
      const hours = buildMobileDaySeries(sessions, now);
      const bins = Array.from({ length: 8 }, (_, idx) => {
        const startHour = idx * 3;
        const minutes = hours.slice(startHour, startHour + 3).reduce((sum, entry) => sum + entry.minutes, 0);
        return { label: `${String(startHour).padStart(2, "0")}:00`, minutes };
      });
      return [...bins, { label: "24:00", minutes: 0 }];
    }
    return buildMobileWeekSeries(sessions, now);
  }, [unit, sessions, now]);
  const peakPoint = useMemo(
    () =>
      lineData.reduce(
        (best, item) => (item.minutes > best.minutes ? item : best),
        lineData[0] ?? { label: "", minutes: 0 },
      ),
    [lineData],
  );

  useEffect(() => {
    if (unit !== "year" && unit !== "all") return;
    requestAnimationFrame(() => {
      if (heatmapRef.current) heatmapRef.current.scrollLeft = heatmapRef.current.scrollWidth;
      if (heatmapRef.current) heatmapRef.current.dataset.year = String(year);
    });
  }, [unit, year]);

  const changeMonth = (delta: number) => {
    const date = new Date(monthCursor.year, monthCursor.month + delta, 1);
    setMonthCursor({ year: date.getFullYear(), month: date.getMonth() });
  };
  const atEarliestMonth =
    monthCursor.year === earliestDate.getFullYear() && monthCursor.month === earliestDate.getMonth();
  const atCurrentMonth = monthCursor.year === now.getFullYear() && monthCursor.month === now.getMonth();
  const chartTitle =
    unit === "day"
      ? "阅读趋势 · 按时段"
      : unit === "week"
        ? "阅读趋势 · 按日"
        : unit === "month"
          ? "阅读热力 · 按月"
          : "阅读热力 · 全年";

  const todayLabel = `${String(now.getMonth() + 1).padStart(2, "0")}月${String(now.getDate()).padStart(2, "0")}日`;
  const weekRangeLabel = useMemo(() => {
    const monday = new Date(now);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const fmt = (d: Date) => `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
    return `${fmt(monday)} – ${fmt(sunday)}`;
  }, [now]);

  return (
    <MobilePageShell title="阅读与 AI 统计" contentClassName="m-settings-scroll">
      <div className="m-statistics" data-region="mobile-statistics">
        <div className="stats-unit-bar" role="group" aria-label="统计时间范围">
          {UNITS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`stats-unit-pill${unit === option.id ? " is-active" : ""}`}
              aria-pressed={unit === option.id}
              onClick={() => setUnit(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {loading ? (
          <div className="m-loading">
            <MobileSageLoader label="正在汇总阅读与 AI 记录…" />
          </div>
        ) : null}
        {error ? <div className="m-error-card">{error}</div> : null}
        {!loading && !error ? (
          <>
            <section className="m-stats-section">
              <h2>阅读投入</h2>
              <div className="stats-kpi-grid">
                <Kpi label="累计阅读时长" value={formatMobileDuration(totalSeconds)} sub="活跃 ≥30s 计入有效阅读" />
                <Kpi label="活跃阅读天数" value={`${activeDays} 天`} sub="含图书与学术论文" />
                <Kpi label="阅读会话次数" value={`${windowSessions.length} 次`} sub="多设备合并去重" />
                <Kpi
                  label="日均阅读频率"
                  value={`${activeDays ? (windowSessions.length / activeDays).toFixed(1) : "0.0"} 次`}
                  sub="活跃日平均会话"
                />
              </div>
            </section>

            <section className="stats-card-pad stats-viz-card m-stats-main-card">
              <div className="stats-viz-head">
                <h2 className="stats-viz-title">{chartTitle}</h2>
                {unit === "day" || unit === "week" ? (
                  <div className="stats-viz-pager">
                    <span>{unit === "day" ? todayLabel : weekRangeLabel}</span>
                  </div>
                ) : null}
                {unit === "month" ? (
                  <div className="stats-viz-pager">
                    <button
                      type="button"
                      className="stats-pager-btn"
                      disabled={atEarliestMonth}
                      onClick={() => changeMonth(-1)}
                      aria-label="上一个月"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <span>
                      {monthCursor.year}年{monthCursor.month + 1}月
                    </span>
                    <button
                      type="button"
                      className="stats-pager-btn"
                      disabled={atCurrentMonth}
                      onClick={() => changeMonth(1)}
                      aria-label="下一个月"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                ) : null}
                {unit === "year" || unit === "all" ? (
                  <div className="stats-viz-pager">
                    <button
                      type="button"
                      className="stats-pager-btn"
                      disabled={year <= minYear}
                      onClick={() => setYear((value) => value - 1)}
                      aria-label="上一年"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <span>
                      {year}年 ({yearHeatmap.daysInYear}天)
                    </span>
                    <button
                      type="button"
                      className="stats-pager-btn"
                      disabled={year >= now.getFullYear()}
                      onClick={() => setYear((value) => value + 1)}
                      aria-label="下一年"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="stats-viz-body">
                {unit === "day" || unit === "week" ? (
                  <MobileLineChart
                    data={lineData}
                    title={chartTitle}
                    showTickAt={unit === "day" ? (i) => i % 2 === 0 : () => true}
                  />
                ) : null}
                {unit === "month" ? (
                  <>
                    <div className="month-cal-head" aria-hidden="true">
                      {["一", "二", "三", "四", "五", "六", "日"].map((day) => (
                        <span key={day}>{day}</span>
                      ))}
                    </div>
                    <div className="month-cal-grid">
                      {monthCalendar.cells.map((cell) => (
                        <span
                          key={cell.key}
                          className={`month-cal-cell lv-${cell.level}${cell.isPad ? " is-pad" : ""}${cell.isFuture ? " is-future" : ""}${cell.isToday ? " is-today" : ""}`}
                          title={cell.isPad ? undefined : `${cell.key} · ${cell.minutes} 分`}
                        >
                          {cell.day || ""}
                        </span>
                      ))}
                    </div>
                  </>
                ) : null}
                {unit === "year" || unit === "all" ? (
                  <div className="heatmap-body">
                    <div className="heatmap-weekdays" aria-hidden="true">
                      <span />
                      {["一", "", "三", "", "五", "", "日"].map((day, index) => (
                        <span key={index}>{day}</span>
                      ))}
                    </div>
                    <div ref={heatmapRef} className="heatmap-scroll">
                      <div
                        className="heatmap-months"
                        style={{ gridTemplateColumns: `repeat(${yearHeatmap.weekColumns}, 19px)` }}
                      >
                        {yearHeatmap.monthColumns.map((column, month) => (
                          <span key={month} className="hm-month-label" style={{ gridColumnStart: column + 1 }}>
                            {month + 1}月
                          </span>
                        ))}
                      </div>
                      <div className="heatmap-grid">
                        {yearHeatmap.cells.map((cell) => (
                          <span
                            key={cell.key}
                            className={`hm-cell lv-${cell.level}${cell.isPad ? " is-pad" : ""}`}
                            title={cell.isPad ? undefined : `${cell.key} · ${cell.minutes} 分`}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
              <div className="stats-viz-foot">
                <span>
                  {unit === "day"
                    ? "24 小时专注阅读分布"
                    : unit === "week"
                      ? "周一至周日每日累计"
                      : unit === "month"
                        ? `当月活跃 ${monthActiveDays} 天`
                        : "← 滑动查看 1–12 月"}
                </span>
                {unit === "day" || unit === "week" ? (
                  <span className="stats-viz-peak">
                    峰值 {peakPoint.label || "—"} · {peakPoint.minutes} 分
                  </span>
                ) : (
                  <HeatmapScaleLegend />
                )}
              </div>
            </section>

            <section className="m-stats-section">
              <h2>AI 对话与向量用量</h2>
              <div className="stats-kpi-grid">
                <Kpi label="调用次数" value={`${summary.totals.calls} 次`} sub="含对话与辅助模型" />
                <Kpi label="输入 Token" value={formatMobileTokens(summary.totals.inputTokens)} sub="上下文与引用注入" />
                <Kpi label="输出 Token" value={formatMobileTokens(summary.totals.outputTokens)} sub="AI 回复生成" />
                <Kpi
                  label="向量嵌入 Token"
                  value={formatMobileTokens(summary.totals.embedTokens)}
                  sub="单独计量不含在对话内"
                />
              </div>
            </section>

            <section className="m-stats-section">
              <h2>按模型用量分布</h2>
              <div className="stats-card-pad m-model-bars">
                {summary.models.length ? (
                  <>
                    {(modelsExpanded ? summary.models : summary.models.slice(0, 5)).map((model) => (
                      <div className="model-bar-row" key={model.modelId}>
                        <div className="model-bar-top">
                          <span>{modelNameMap.get(model.modelId) ?? model.modelId}</span>
                          <span>
                            {formatMobileTokens(model.tokens)} · {model.percent}%
                          </span>
                        </div>
                        <div className="model-bar-track">
                          <div className="model-bar-fill" style={{ width: `${model.percent}%` }} />
                        </div>
                      </div>
                    ))}
                    {summary.models.length > 5 ? (
                      <button
                        type="button"
                        className="m-expand-list-btn"
                        onClick={() => setModelsExpanded((value) => !value)}
                      >
                        {modelsExpanded ? "收起" : `展开全部 (${summary.models.length})`}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <p className="m-muted-copy">当前时间窗暂无 AI 用量记录</p>
                )}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </MobilePageShell>
  );
}
