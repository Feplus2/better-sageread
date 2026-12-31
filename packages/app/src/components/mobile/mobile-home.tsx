import MobileAppearanceQuickSheet from "@/components/mobile/mobile-appearance";
import MobileBookCover from "@/components/mobile/mobile-book-cover";
import { type MobileLibraryItem, useMobileLibraryData } from "@/components/mobile/mobile-data";
import { useMobileItemOpener } from "@/components/mobile/mobile-open-item";
import MobileOverlayScrollbar from "@/components/mobile/mobile-overlay-scrollbar";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import { applySyncResult } from "@/services/apply-sync-result";
import { syncGetL2Status, syncPullNow } from "@/services/sync-service";
import { setMobileNavigationOrigin } from "@/utils/android-back";
import { useQueryClient } from "@tanstack/react-query";
import { BarChart3, Check, ChevronRight, FileText, Library, Palette, Settings, Sparkles } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

function progressPercent(item: MobileLibraryItem): number {
  const status = item.status;
  if (!status?.progressTotal) return 0;
  return Math.max(0, Math.min(100, Math.round((status.progressCurrent / status.progressTotal) * 100)));
}

function formatAgo(timestamp?: number): string {
  if (!timestamp) return "尚未阅读";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}

function formatHeroLocation(location?: string): string {
  if (!location || location.startsWith("epubcfi(") || location.startsWith("{")) {
    return "从上次位置继续";
  }
  return location;
}

export default function MobileHome() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { items, refresh } = useMobileLibraryData();
  const { openItem, dialog } = useMobileItemOpener(refresh);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [pullDragging, setPullDragging] = useState(false);
  const [pullPhase, setPullPhase] = useState<"idle" | "refreshing" | "done">("idle");
  const scrollRef = useRef<HTMLDivElement>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const pullStartRef = useRef<number | null>(null);
  const refreshing = pullPhase === "refreshing";

  const books = useMemo(() => items.filter((item) => item.kind === "book"), [items]);
  const papers = useMemo(() => items.filter((item) => item.kind === "paper"), [items]);
  const heroes = useMemo(
    () =>
      books
        .filter((book) => book.status?.lastReadAt)
        .sort((a, b) => (b.status?.lastReadAt ?? 0) - (a.status?.lastReadAt ?? 0))
        .slice(0, 3),
    [books],
  );
  const primaryHeroId = heroes[0]?.id ?? null;
  const recentAll = useMemo(() => {
    const ordered = items
      .filter((item) => item.status?.lastReadAt)
      .sort((a, b) => (b.status?.lastReadAt ?? 0) - (a.status?.lastReadAt ?? 0));
    const filtered = primaryHeroId ? ordered.filter((item) => item.id !== primaryHeroId) : ordered;
    return filtered;
  }, [primaryHeroId, items]);
  const recent = useMemo(() => (recentExpanded ? recentAll : recentAll.slice(0, 5)), [recentAll, recentExpanded]);

  const triggerRefresh = useCallback(async () => {
    setPullPhase("refreshing");
    try {
      const status = await syncGetL2Status().catch(() => null);
      if (status?.enabled) {
        const result = await syncPullNow();
        await applySyncResult(result, queryClient);
        toast.success("同步完成", { description: result.message });
      }
      await refresh();
      setPullPhase("done");
      setPullDistance(0);
      window.setTimeout(() => setPullPhase("idle"), 680);
    } catch (error) {
      toast.error("刷新失败", { description: String(error) });
      setPullPhase("idle");
      setPullDistance(0);
    }
  }, [queryClient, refresh]);

  const scrollHeroTo = (index: number) => {
    const carousel = carouselRef.current;
    const card = carousel?.children.item(index) as HTMLElement | null;
    if (!carousel || !card) return;
    carousel.scrollTo({ left: index * (card.offsetWidth + 12), behavior: "smooth" });
    setHeroIndex(index);
  };

  return (
    <div className="m-scroll-host">
      <div
        ref={scrollRef}
        className="m-home m-v3-home"
        onTouchStart={(event) => {
          const canPull = scrollRef.current?.scrollTop === 0 && pullPhase === "idle";
          pullStartRef.current = canPull ? event.touches[0].clientY : null;
          setPullDragging(canPull);
        }}
        onTouchMove={(event) => {
          if (pullStartRef.current === null) return;
          const delta = event.touches[0].clientY - pullStartRef.current;
          if (delta > 0) setPullDistance(Math.min(110, delta * 0.45));
        }}
        onTouchEnd={() => {
          pullStartRef.current = null;
          setPullDragging(false);
          if (pullDistance >= 64 && pullPhase === "idle") void triggerRefresh();
          else setPullDistance(0);
        }}
      >
        <div
          className={`m-ptr${pullPhase !== "idle" || pullDistance > 0 ? " is-visible" : ""}${pullDragging ? " is-dragging" : ""}`}
          style={{ height: pullPhase === "refreshing" ? 60 : pullPhase === "done" ? 48 : pullDistance }}
        >
          <MobileSageLoader
            label={
              pullPhase === "refreshing"
                ? "正在同步阅读进度…"
                : pullPhase === "done"
                  ? "已是最新"
                  : pullDistance >= 64
                    ? "松开刷新"
                    : "下拉刷新"
            }
            vertical
            animating={refreshing}
          />
        </div>

        <header className="home-header">
          <div>
            <h1 className="home-brand">Better SageRead</h1>
            <p className="home-stats">
              {books.length} 本书 · {papers.length} 篇论文
            </p>
          </div>
          <div className="home-header-actions">
            <button
              type="button"
              className="m-icon-btn"
              aria-label="阅读与 AI 统计"
              onClick={() => {
                setMobileNavigationOrigin("statisticsOrigin", "/");
                navigate("/statistics");
              }}
            >
              <BarChart3 size={21} />
            </button>
            <button
              type="button"
              className="m-icon-btn"
              aria-label="外观与主题"
              onClick={() => setAppearanceOpen(true)}
            >
              <Palette size={21} />
            </button>
            <button type="button" className="m-icon-btn" aria-label="设置" onClick={() => navigate("/settings")}>
              <Settings size={21} />
            </button>
          </div>
        </header>

        <section>
          <div className="section-head">
            <h2 className="section-title">继续阅读</h2>
            {heroes.length ? (
              <span className="section-meta">
                {Math.min(heroIndex + 1, heroes.length)} / {heroes.length}
              </span>
            ) : null}
          </div>
          {heroes.length ? (
            <>
              <div className="hero-carousel-wrap">
                <div
                  ref={carouselRef}
                  className="hero-carousel"
                  onScroll={(event) => {
                    const first = event.currentTarget.firstElementChild as HTMLElement | null;
                    if (!first) return;
                    const index = Math.max(
                      0,
                      Math.min(
                        heroes.length - 1,
                        Math.round(event.currentTarget.scrollLeft / (first.offsetWidth + 12)),
                      ),
                    );
                    setHeroIndex(index);
                  }}
                >
                  {heroes.map((book) => {
                    const percent = progressPercent(book);
                    return (
                      <button key={book.id} type="button" className="hero-card" onClick={() => openItem(book)}>
                        <MobileBookCover book={book} size="hero" />
                        <div className="hero-info">
                          <div>
                            <div className="hero-chapter">{formatHeroLocation(book.status?.location)}</div>
                            <div className="hero-title">{book.title}</div>
                            <div className="hero-author">{book.author || "未知作者"}</div>
                          </div>
                          <div className="hero-bottom">
                            <div className="progress-track">
                              <div className="progress-fill" style={{ width: `${percent}%` }} />
                            </div>
                            <div className="hero-meta-row">
                              <span className="hero-pct">已读 {percent}%</span>
                              <span className="hero-cta">
                                {book.isLocal ? "继续" : "下载"}
                                <ChevronRight size={14} />
                              </span>
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <div className="carousel-dots" role="tablist" aria-label="继续阅读切换">
                  {heroes.map((book, index) => (
                    <button
                      key={book.id}
                      type="button"
                      className={`carousel-dot${index === heroIndex ? " is-active" : ""}`}
                      onClick={() => scrollHeroTo(index)}
                      aria-label={`切换到第 ${index + 1} 本`}
                    />
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="m-empty-card">还没有阅读记录。打开一本书，这里会保留你的继续阅读位置。</div>
          )}
        </section>

        <div className="space-grid" aria-label="核心空间入口">
          <button type="button" className="space-tile" onClick={() => navigate("/library")}>
            <span className="space-chip">
              <Library size={18} />
            </span>
            <span className="space-label">图书馆</span>
            <span className="space-sub">{books.length} 本书</span>
          </button>
          <button type="button" className="space-tile" onClick={() => navigate("/papers")}>
            <span className="space-chip">
              <FileText size={18} />
            </span>
            <span className="space-label">论文库</span>
            <span className="space-sub">{papers.length} 篇</span>
          </button>
          <button type="button" className="space-tile is-ai" onClick={() => navigate("/chat")}>
            <span className="space-chip">
              <Sparkles size={18} />
            </span>
            <span className="space-label">AI 助手</span>
            <span className="space-sub">跨库问答</span>
          </button>
        </div>

        <section>
          <div className="section-head">
            <h2 className="section-title">最近阅读</h2>
            <span className="section-meta">图书与论文</span>
          </div>
          {recent.length ? (
            <>
              <div className="recent-list">
                {recent.map((item) => (
                  <button
                    key={`${item.kind}-${item.id}`}
                    type="button"
                    className="recent-row"
                    onClick={() => openItem(item)}
                  >
                    {item.kind === "book" ? (
                      <MobileBookCover book={item} size="row" />
                    ) : (
                      <span className="paper-glyph">
                        <FileText size={20} />
                      </span>
                    )}
                    <span className="recent-main">
                      <span className="recent-title">{item.title}</span>
                      <span className="recent-meta">
                        {item.kind === "book"
                          ? `${item.author || "未知作者"} · ${progressPercent(item)}%`
                          : [item.author || "论文", item.paperMeta?.venue].filter(Boolean).join(" · ")}
                        {item.status?.lastReadAt ? ` · ${formatAgo(item.status.lastReadAt)}` : ""}
                      </span>
                    </span>
                    <span className={`status-badge${item.isLocal ? " is-local" : ""}`}>
                      {item.isLocal ? (
                        <>
                          <Check size={13} />
                          本地
                        </>
                      ) : (
                        "云端"
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {recentAll.length > 5 ? (
                <button
                  type="button"
                  className="m-expand-list-btn"
                  onClick={() => setRecentExpanded((value) => !value)}
                >
                  {recentExpanded ? "收起" : `展开全部 (${recentAll.length})`}
                </button>
              ) : null}
            </>
          ) : (
            <div className="m-empty-card">图书与论文的最近阅读会按时间混排在这里。</div>
          )}
        </section>
      </div>
      <MobileOverlayScrollbar scrollerRef={scrollRef} />
      {dialog}
      <MobileAppearanceQuickSheet open={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
    </div>
  );
}
