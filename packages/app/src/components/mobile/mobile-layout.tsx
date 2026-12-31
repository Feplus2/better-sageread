import MobileAI from "@/components/mobile/mobile-ai";
import MobileHome from "@/components/mobile/mobile-home";
import MobileLibrary from "@/components/mobile/mobile-library";
import MobilePageShell from "@/components/mobile/mobile-page-shell";
import MobilePaperReader from "@/components/mobile/mobile-paper-reader";
import MobilePapers from "@/components/mobile/mobile-papers";
import MobileReaderBars from "@/components/mobile/mobile-reader-bars";
import MobileSettings from "@/components/mobile/mobile-settings";
import MobileStatistics from "@/components/mobile/mobile-statistics";
import MobileTrash from "@/components/mobile/mobile-trash";
import { resolveMobileAccent } from "@/components/mobile/mobile-ui";
import { useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import ReaderViewer from "@/pages/reader";
import { ReaderProvider } from "@/pages/reader/components/reader-provider";
import type { ReaderStore } from "@/pages/reader/store/create-reader-store";
import { type Tab, useLayoutStore } from "@/store/layout-store";
import { useThemeStore } from "@/store/theme-store";
import { isMobilePlatform } from "@/utils/mobile";
import { type CSSProperties, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

/** 移动端二级页路由表（桌面 "/" 是图书馆；移动端 "/" 让给首页，图书馆挪到 "/library"） */
const MOBILE_PAGES: Record<string, { title: string; element: React.ReactNode; bare?: boolean }> = {
  "/library": { title: "图书馆", element: <MobileLibrary />, bare: true },
  "/papers": { title: "论文库", element: <MobilePapers />, bare: true },
  "/statistics": { title: "阅读与 AI 统计", element: <MobileStatistics />, bare: true },
  "/trash": { title: "回收站", element: <MobileTrash />, bare: true },
};

/** 主页区：首页 + 二级页（/chat 全局助手常驻保活——护流式对话，与桌面同哲学；其余页随路由卸载） */
function MobileHomeArea() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [chatVisited, setChatVisited] = useState(false);
  useEffect(() => {
    if (pathname === "/chat") setChatVisited(true);
  }, [pathname]);

  const page = MOBILE_PAGES[pathname];
  const isSettings = pathname === "/settings" || pathname.startsWith("/settings/");
  return (
    <div className="relative h-full">
      {pathname === "/" || (!page && !isSettings && pathname !== "/chat") ? <MobileHome /> : null}
      {isSettings ? <MobileSettings /> : null}
      {page ? page.bare ? page.element : <MobilePageShell title={page.title}>{page.element}</MobilePageShell> : null}
      {chatVisited && (
        <div className="absolute inset-0" style={{ display: pathname === "/chat" ? undefined : "none" }}>
          <MobileAI scope="global" onClose={() => navigate("/")} />
        </div>
      )}
    </div>
  );
}

/** 移动端书籍阅读层：无桌面侧栏/标签栏——foliate 全幅 + 上下栏/抽屉（MobileReaderBars）。
 *  store 缺失即补建（移动端 dispose 后重开的情形），卸载不毁 store——回收由 MobileLayout 统一调度 */
function MobileBookLayer({ tab }: { tab: Tab }) {
  const { ensureReaderStore } = useLayoutStore();
  const paperTint = useMobileUiStore((state) => state.paperTint);
  const [store, setStore] = useState<ReaderStore | null>(null);

  useEffect(() => {
    setStore(ensureReaderStore(tab.id, tab.bookId));
  }, [tab.id, tab.bookId, ensureReaderStore]);

  if (!store) return null;
  return (
    <ReaderProvider store={store}>
      <div className="relative m-reader-screen h-full" data-paper={paperTint}>
        <ReaderViewer />
        <MobileReaderBars bookId={tab.bookId} />
      </div>
    </ReaderProvider>
  );
}

/** 移动端顶层壳：无标签栏、单栏、单书存活（非激活书籍 store 立即释放，重开从 DB 恢复） */
export default function MobileLayout() {
  const { tabs, activeTabId, isHomeActive, disposeReaderStoresExcept } = useLayoutStore();
  const { accentId, customAccent, fontSize } = useMobileUiStore();
  const isDarkMode = useThemeStore((state) => state.isDarkMode);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const accent = resolveMobileAccent(accentId, customAccent, isDarkMode);

  // 单书存活策略（M3 裁定 1）：标签页无关闭语义，但非激活书籍只留 DB 记录，store 即释放
  useEffect(() => {
    disposeReaderStoresExcept(isHomeActive ? null : activeTabId);
  }, [activeTabId, isHomeActive, disposeReaderStoresExcept]);

  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent).detail as { scope?: string; bookId?: string };
      if (!detail.bookId || (detail.scope !== "reader" && detail.scope !== "paper")) return;
      const layout = useLayoutStore.getState();
      const tab = layout.tabs.find(
        (candidate) =>
          candidate.bookId === detail.bookId &&
          (candidate.type ?? "book") === (detail.scope === "paper" ? "paper" : "book"),
      );
      if (detail.scope === "paper") layout.openPaper(detail.bookId, tab?.title ?? "当前论文");
      else layout.openBook(detail.bookId, tab?.title ?? "当前图书");
      window.setTimeout(
        () => window.dispatchEvent(new CustomEvent("mobile-open-ai-panel", { detail: { bookId: detail.bookId } })),
        80,
      );
    };
    window.addEventListener("mobile-restore-ai", listener);
    return () => window.removeEventListener("mobile-restore-ai", listener);
  }, []);

  const mobileStyle = {
    paddingTop: "var(--safe-area-inset-top)",
    paddingBottom: "var(--m-safe-bottom)",
    paddingLeft: "var(--safe-area-inset-left)",
    paddingRight: "var(--safe-area-inset-right)",
    "--ui-scale": fontSize / 16,
    "--accent": accent.accent,
    "--accent-soft": accent.accentSoft,
    "--accent-fg": accent.accentForeground,
  } as CSSProperties;

  return (
    <div
      className={`m-app h-dvh w-full${isMobilePlatform ? " m-app-android" : ""}`}
      data-accent={accentId}
      style={mobileStyle}
    >
      {isHomeActive || !activeTab ? (
        <MobileHomeArea />
      ) : (activeTab.type ?? "book") === "paper" ? (
        <MobilePaperReader paperId={activeTab.bookId} title={activeTab.title} />
      ) : (
        <MobileBookLayer tab={activeTab} />
      )}
    </div>
  );
}
