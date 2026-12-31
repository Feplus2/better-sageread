import { getOSPlatform } from "./misc";

/** 移动端平台判定（Tauri 按平台出包，应用生命周期内为常量；UA 探测与 iframeEventHandlers 同源）。
 *  布局分叉一律走它：桌面 UI 一行不动，移动端在 ReaderLayout 顶层换 MobileLayout。
 *
 *  开发预览（2026-10-23）：在桌面端用 `?mobile=1` 或 localStorage `force-mobile-preview=1`
 *  强制走移动布局，用于 390×844 窗口里做移动端视觉/交互迭代，不需要每次上模拟器。
 *  生产构建（import.meta.env.DEV 为 false）不会触发。
 *  TODO(mobile-split)：预览稳定后把 `isMobile` 拆成 platform（能力）与 layoutMode（宽度档位）。 */
const forcedMobilePreview =
  import.meta.env?.DEV === true &&
  typeof window !== "undefined" &&
  (new URLSearchParams(window.location.search).get("mobile") === "1" ||
    window.localStorage.getItem("force-mobile-preview") === "1");

/** 真机平台（能力差异；桌面预览不算）。 */
export const isMobilePlatform = ["android", "ios"].includes(getOSPlatform());

export const isMobile = isMobilePlatform || forcedMobilePreview;