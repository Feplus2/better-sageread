import { type BookDoc, getDirection } from "@/lib/document";
import { transformContent } from "@/services/transform-service";
import { useAppSettingsStore } from "@/store/app-settings-store";
import type { BookConfig } from "@/types/book";
import type { ViewSettings } from "@/types/book";
import { type FoliateView, wrappedFoliateView } from "@/types/view";
import { getBookDirFromLanguage, getBookDirFromWritingMode } from "@/utils/book";
import { convertFileSrc } from "@tauri-apps/api/core";
import { mountAdditionalFonts } from "@/utils/font";
import { manageSyntaxHighlighting } from "@/utils/highlightjs";
import { isCJKLang } from "@/utils/lang";
import { isMobile, isMobilePlatform } from "@/utils/mobile";
import { getDirFromUILanguage } from "@/utils/rtl";
import { applyFixedlayoutStyles, applyImageStyle, applyTranslationStyle, transformStylesheet } from "@/utils/style";
import {
  attachMobileLongPress,
  handleClick,
  handleImageClick,
  handleImageContextMenu,
  handleKeydown,
  handleMouseMove,
  handleMousedown,
  handleMouseup,
  handleWheel,
} from "../../utils/iframeEventHandlers";
import { normalizeReaderFontStyleUrls } from "../../utils/font-url";
import { EventManager } from "./event-manager";
import { type LayoutDimensions, StyleManager } from "./style-manager";

export interface FoliateViewerManagerConfig {
  bookId: string;
  bookDoc: BookDoc;
  config: BookConfig;
  insets: { top: number; right: number; bottom: number; left: number };
  container: HTMLElement;
  globalViewSettings: ViewSettings;
  onViewCreated?: (view: FoliateView) => void;
}

export interface ProgressData {
  location: string;
  /** 当前 spine 序号（0-based，foliate relocate 的 section index） */
  sectionIndex: number;
  sectionHref: string;
  /** 当前 TOC 项原始 href（含 #fragment；目录侧栏高亮/自动展开用，目录缺失时为空串） */
  tocHref: string;
  sectionLabel: string;
  sectionId: number;
  /** foliate SectionProgress 的 section 区间（目录缺失时也可用） */
  section: { current: number; total: number };
  /** 当前章内进度 0..1（foliate relocate 的 fraction） */
  sectionFraction: number;
  /** 书籍 spine 总数 */
  spineTotal: number;
  pageinfo: any;
  timeinfo: any;
  range: any;
}

export class FoliateViewerManager {
  private view: FoliateView | null = null;
  private eventManager: EventManager;
  private styleManager: StyleManager | null = null;
  private isInitialized = false;
  private isDestroyed = false;
  private config: FoliateViewerManagerConfig;
  private onProgressUpdate?: (progress: ProgressData, bookId: string) => void;
  private onViewSettingsUpdate?: (settings: ViewSettings) => void;

  constructor(config: FoliateViewerManagerConfig) {
    this.config = config;
    this.eventManager = new EventManager();
  }

  async initialize(): Promise<void> {
    if (this.isInitialized || this.isDestroyed) {
      throw new Error("Manager already initialized or destroyed");
    }

    try {
      await this.createFoliateView();
      await this.setupEventHandlers();
      await this.openBook();
      await this.initializeStyles();
      await this.navigateToInitialPosition();

      this.isInitialized = true;
    } catch (error) {
      console.error("[FoliateViewerManager] Initialization failed:", error);
      throw error;
    }
  }

  private async createFoliateView(): Promise<void> {
    await import("foliate-js/view.js");
    const view = wrappedFoliateView(document.createElement("foliate-view") as FoliateView);
    view.id = `foliate-view-${this.config.bookId}`;

    // Only add to container, not to document.body
    this.config.container.appendChild(view);

    this.view = view;
    this.eventManager = new EventManager(view);

    // Notify that view is created and ready for use
    if (this.config.onViewCreated) {
      this.config.onViewCreated(view);
    }
  }

  private async setupEventHandlers(): Promise<void> {
    if (!this.view) return;

    this.eventManager.setupFoliateEventHandlers({
      onLoad: this.handleLoad.bind(this),
      onRelocate: this.handleRelocate.bind(this),
      onRendererRelocate: this.handleRendererRelocate.bind(this),
    });

    this.eventManager.setupGlobalEventListeners(this.config.bookId, {
      onResize: this.handleResize.bind(this),
      onMessage: this.handleMessage.bind(this),
    });
  }

  private async openBook(): Promise<void> {
    if (!this.view) return;

    const { bookDoc, globalViewSettings } = this.config;

    // Set writing mode and direction
    const writingMode = globalViewSettings.writingMode;
    if (writingMode) {
      const settingsDir = getBookDirFromWritingMode(writingMode);
      const language = Array.isArray(bookDoc.metadata.language)
        ? bookDoc.metadata.language[0]
        : bookDoc.metadata.language;
      const languageDir = getBookDirFromLanguage(language);
      if (settingsDir !== "auto") bookDoc.dir = settingsDir;
      else if (languageDir !== "auto") bookDoc.dir = languageDir;
    }

    await this.view.open(bookDoc);

    // Setup transform handlers
    const { book } = this.view;
    const dimensions = this.getContainerDimensions();

    book.transformTarget?.addEventListener("load", (event: Event) => {
      const { detail } = event as CustomEvent;
      if (detail.isScript) detail.allowScript = globalViewSettings.allowScript ?? false;
    });

    book.transformTarget?.addEventListener("data", this.getDocTransformHandler(dimensions));
  }

  private async initializeStyles(): Promise<void> {
    if (!this.view) return;

    const { globalViewSettings } = this.config;
    this.styleManager = new StyleManager(this.view, globalViewSettings);

    const dimensions = this.getContainerDimensions();
    this.styleManager.updateLayout(dimensions);
    this.styleManager.applyStyles();

    applyTranslationStyle(globalViewSettings);
  }

  private async navigateToInitialPosition(): Promise<void> {
    if (!this.view) return;

    const { config } = this.config;
    if (config.location) {
      await this.view.init({ lastLocation: config.location });
    } else {
      await this.view.goToFraction(0);
    }
  }

  private handleLoad(event: CustomEvent): void {
    const { doc } = event.detail;
    if (!doc) return;

    const writingDir = this.view?.renderer.setStyles && getDirection(doc);
    const { bookDoc } = this.config;
    // 读最新全局设置而非 config 快照：快照停留在开书时刻，若用户在设置面板改过
    // 滚动/分页等，用快照回写 store 会把用户选择冲掉（分页跨章节回落滚动模式的根因）
    const globalViewSettings = useAppSettingsStore.getState().settings.globalViewSettings;

    // Update view settings based on document
    const updatedSettings = {
      ...globalViewSettings,
      vertical: writingDir?.vertical || globalViewSettings.writingMode?.includes("vertical") || false,
      rtl:
        writingDir?.rtl || getDirFromUILanguage() === "rtl" || globalViewSettings.writingMode?.includes("rl") || false,
    };

    // 同值不写回：每次章节加载都会走到这里，若无条件 setSettings 会产生新 settings 对象，
    // 扇出重渲所有整店订阅者（后台保活论文 tab 的 Markdown 重渲实测 ~0.8s/次，译文模式
    // 页少章跳转频次翻倍，表现为"译文模式翻页卡顿"——2026-08-30 CDP 实证）
    const settingsChanged = (Object.keys(updatedSettings) as (keyof ViewSettings)[]).some(
      (key) => updatedSettings[key] !== globalViewSettings[key],
    );
    if (settingsChanged) this.onViewSettingsUpdate?.(updatedSettings);

    // Apply document-specific styles
    const language = Array.isArray(bookDoc.metadata.language)
      ? bookDoc.metadata.language[0]
      : bookDoc.metadata.language;

    mountAdditionalFonts(doc, isCJKLang(language))
      .then(() => {
        if (isMobilePlatform) normalizeReaderFontStyleUrls(doc, convertFileSrc);
      })
      .catch((error) => {
        console.error("[FoliateViewer] Failed to mount fonts:", error);
      });

    if (bookDoc.rendition?.layout === "pre-paginated") {
      applyFixedlayoutStyles(doc, updatedSettings);
    }

    applyImageStyle(doc);

    if (updatedSettings.codeHighlighting) {
      manageSyntaxHighlighting(doc, updatedSettings);
    }

    // Set up iframe event listeners if not already added
    if (!doc.isEventListenersAdded) {
      doc.isEventListenersAdded = true;
      const bookId = this.config.bookId;
      doc.addEventListener("click", (event: MouseEvent) => {
        const img = (event.target as Element | null)?.closest?.("img");
        if (img) {
          handleImageClick(bookId, event);
          return;
        }
        handleClick(bookId, event);
      });
      doc.addEventListener("mousedown", (event: MouseEvent) => handleMousedown(bookId, event));
      doc.addEventListener("mouseup", (event: MouseEvent) => handleMouseup(bookId, event));
      doc.addEventListener("mousemove", (event: MouseEvent) => handleMouseMove(bookId, event));
      // 非被动：document 级 wheel 默认被动，滑轨上的 preventDefault（竖直滚轮换算横向滚动）才能生效
      doc.addEventListener("wheel", (event: WheelEvent) => handleWheel(bookId, event), { passive: false });
      doc.addEventListener("keydown", (event: KeyboardEvent) => handleKeydown(bookId, event));
      // D3+T4：图片右键主题菜单 / 点击大图预览（宿主层经 postMessage 接收）
      doc.addEventListener("contextmenu", (event: MouseEvent) => handleImageContextMenu(bookId, event));
      // 移动端：长按句子 → 合成 contextmenu 走桌面右键的切句+标注路径（M3 手势地图）
      if (isMobile && doc.defaultView) {
        attachMobileLongPress(doc, doc.defaultView);
      }
    }
  }

  private handleRelocate(event: CustomEvent): void {
    const detail = event.detail;
    this.onProgressUpdate?.(
      {
        location: detail.cfi,
        sectionIndex: detail.sectionIndex ?? detail.section?.current ?? 0,
        // 优先用 relocate 扩展的 spine 资源路径（book.sections[i].id，zip 相对路径），
        // 目录缺失时 tocItem 为 undefined，回落 TOC href 保持旧行为
        sectionHref: detail.sectionHref || detail.tocItem?.href || "",
        // TOC 原始 href（含 fragment）单独透传：sectionHref 改指 spine 资源路径后，
        // 目录侧栏的精确高亮/自动展开仍按 TOC 项 href 匹配
        tocHref: detail.tocItem?.href || "",
        sectionLabel: detail.tocItem?.label || "",
        sectionId: detail.tocItem?.id ?? 0,
        section: detail.section ?? { current: 0, total: 0 },
        sectionFraction: detail.sectionFraction ?? 0,
        spineTotal: detail.spineTotal ?? this.view?.book?.sections?.length ?? 0,
        pageinfo: detail.location,
        timeinfo: detail.time,
        range: detail.range,
      },
      this.config.bookId,
    );
  }

  private handleRendererRelocate(event: CustomEvent): void {
    const detail = event.detail;
    if (detail.reason !== "scroll" && detail.reason !== "page") return;
  }

  private handleResize(_bookIds: string[]): void {
    if (this.styleManager) {
      const dimensions = this.getContainerDimensions();
      this.styleManager.updateLayout(dimensions);
    }
    this.checkLayoutStability();
  }

  private checkLayoutStability(): void {
    const foliateView = document.getElementById(`foliate-view-${this.config.bookId}`);
    if (!foliateView) {
      this.dispatchStableEvent();
      return;
    }

    let frameCount = 0;
    let lastLayout: { scrollWidth: number; scrollHeight: number; childCount: number } | null = null;
    let stableFrames = 0;

    const checkFrame = () => {
      frameCount++;

      const currentLayout = {
        scrollWidth: foliateView.scrollWidth,
        scrollHeight: foliateView.scrollHeight,
        childCount: foliateView.children.length,
      };

      if (lastLayout) {
        const isStable =
          currentLayout.scrollWidth === lastLayout.scrollWidth &&
          currentLayout.scrollHeight === lastLayout.scrollHeight &&
          currentLayout.childCount === lastLayout.childCount;

        if (isStable) {
          stableFrames++;

          if (stableFrames >= 5) {
            setTimeout(() => this.dispatchStableEvent(), 150);
            return;
          }
        } else {
          stableFrames = 0;
        }
      }

      lastLayout = currentLayout;

      if (frameCount < 15) {
        requestAnimationFrame(checkFrame);
      } else {
        setTimeout(() => this.dispatchStableEvent(), 100);
      }
    };

    setTimeout(() => requestAnimationFrame(checkFrame), 150);
  }

  private dispatchStableEvent(): void {
    window.dispatchEvent(
      new CustomEvent("foliate-layout-stable", {
        detail: { bookIds: [this.config.bookId] },
      }),
    );
  }

  private handleMessage(event: MessageEvent): void {
    if (event?.data?.type === "iframe-single-click" && event?.data?.bookId === this.config.bookId) {
      try {
        this.view?.clearSearch?.();
      } catch (e) {
        console.warn("Failed to clear search on single click:", e);
      }
    }
  }

  private getDocTransformHandler(dimensions: LayoutDimensions) {
    return (event: Event) => {
      const { detail } = event as CustomEvent;
      detail.data = Promise.resolve(detail.data)
        .then((data) => {
          if (detail.type === "text/css") return transformStylesheet(dimensions.width, dimensions.height, data);
          if (detail.type === "application/xhtml+xml") {
            const ctx = {
              bookId: this.config.bookId,
              viewSettings: this.config.globalViewSettings,
              content: data,
              transformers: ["rawmath", "punctuation", "footnote", "translation"],
              // data 事件 detail.name 与 sections[].id 同源（均为 manifest item.href），
              // 非 spine 的 XHTML 资源 findIndex 为 -1，translation transformer 自行跳过
              sectionIndex: (this.config.bookDoc.sections ?? []).findIndex((section) => section.id === detail.name),
            };
            return Promise.resolve(transformContent(ctx));
          }
          return data;
        })
        .catch((e) => {
          console.error(new Error(`Failed to load ${detail.name}`, { cause: e }));
          return "";
        });
    };
  }

  private getContainerDimensions(): LayoutDimensions {
    const { container, insets } = this.config;
    const rect = container.getBoundingClientRect();
    return {
      width: rect.width - insets.left - insets.right,
      height: rect.height - insets.top - insets.bottom,
    };
  }

  // Public API methods
  /** 设置面板变更全局视图设置时同步 config 快照与 StyleManager，
   * 防止章节加载/resize 等后续链路用陈旧快照回写 store 或重算布局 */
  syncGlobalViewSettings(settings: ViewSettings): void {
    this.config.globalViewSettings = settings;
    if (this.styleManager) {
      this.styleManager.updateSettings(settings);
    }
  }

  updateViewSettings(settings: Partial<ViewSettings>): void {
    if (this.styleManager) {
      this.styleManager.updateSettings(settings);
    }
  }

  updateTheme(): void {
    if (this.styleManager) {
      this.styleManager.updateTheme();
    }
  }

  updateInsets(insets: { top: number; right: number; bottom: number; left: number }): void {
    this.config.insets = insets;
    if (this.styleManager) {
      const dimensions = this.getContainerDimensions();
      this.styleManager.updateLayout(dimensions);
    }
  }

  getView(): FoliateView | null {
    return this.view;
  }

  setProgressCallback(callback: (progress: ProgressData, bookId: string) => void): void {
    this.onProgressUpdate = callback;
  }

  setViewSettingsCallback(callback: (settings: ViewSettings) => void): void {
    this.onViewSettingsUpdate = callback;
  }

  async refresh(): Promise<void> {
    if (this.styleManager) {
      const dimensions = this.getContainerDimensions();
      this.styleManager.updateLayout(dimensions);
      this.styleManager.applyStyles();
    }
    this.checkLayoutStability();
  }

  destroy(): void {
    if (this.isDestroyed) return;

    try {
      // Clean up style manager
      if (this.styleManager) {
        this.styleManager.dispose();
        this.styleManager = null;
      }

      // Clean up event manager
      this.eventManager.destroy();

      // Clean up view
      if (this.view) {
        try {
          if (this.view.close) this.view.close();
          if (this.view.remove) this.view.remove();
        } catch (error) {
          console.warn("Error during view cleanup:", error);
        }
        this.view = null;
      }

      this.isDestroyed = true;
      this.isInitialized = false;
    } catch (error) {
      console.error("Error destroying FoliateViewerManager:", error);
    }
  }
}
