import { HIGHLIGHT_COLOR_HEX, bookMirrorHighlightName } from "@/services/constants";
import { type ReaderBackground, getReaderScene } from "@/styles/reader-scenes";
import { type CustomTheme, type Palette, generateDarkPalette, generateLightPalette, themes } from "@/styles/themes";
import type { BookViewModeType, HighlightColor, HighlightStyle, ViewSettings } from "@/types/book";
import tinycolor from "tinycolor2";
import { getOSPlatform } from "./misc";

const getFontStyles = (
  serif: string,
  sansSerif: string,
  monospace: string,
  defaultFont: string,
  defaultCJKFont: string,
  fontSize: number,
  minFontSize: number,
  fontWeight: number,
  overrideFont: boolean,
) => {
  // 为了确保字体正确应用，我们直接使用指定的字体
  // CJK 字体通过 defaultCJKFont 单独处理
  const fontStyles = `
    html {
      --serif-font: "${serif}", serif;
      --sans-serif-font: "${sansSerif}", sans-serif;
      --monospace-font: "${monospace}", monospace;
      --cjk-font: "${defaultCJKFont}", sans-serif;
    }
    html, body {
      font-family: ${defaultFont.toLowerCase() === "serif" ? `"${serif}"` : `"${sansSerif}"`}, "${defaultCJKFont}", ${defaultFont.toLowerCase() === "serif" ? "serif" : "sans-serif"} ${overrideFont ? "!important" : ""};
      font-size: ${fontSize}px !important;
      font-weight: ${fontWeight};
      -webkit-text-size-adjust: none;
      text-size-adjust: none;
    }
    font[size="1"] {
      font-size: ${minFontSize}px;
    }
    font[size="2"] {
      font-size: ${minFontSize * 1.5}px;
    }
    font[size="3"] {
      font-size: ${fontSize}px;
    }
    font[size="4"] {
      font-size: ${fontSize * 1.2}px;
    }
    font[size="5"] {
      font-size: ${fontSize * 1.5}px;
    }
    font[size="6"] {
      font-size: ${fontSize * 2}px;
    }
    font[size="7"] {
      font-size: ${fontSize * 3}px;
    }
    /* hardcoded inline font size */
    [style*="font-size: 16px"], [style*="font-size:16px"] {
      font-size: 1rem !important;
    }
    body * {
      ${overrideFont ? "font-family: revert !important;" : ""}
    }
    
  `;
  return fontStyles;
};

const getColorStyles = (overrideColor: boolean, invertImgColorInDark: boolean, themeCode: ThemeCode) => {
  const { bg, fg, primary, isDarkMode, texture, backgroundImage } = themeCode;

  // 场景/自定义背景图放在应用侧容器（React 层，见 reader-viewer.tsx），
  // 书籍文档这里只做透明化，让应用侧背景透出来；文字色照常注入书籍侧。
  const hasSceneBackground = !!backgroundImage;

  // 视频壁纸主题不叠加额外色块：文档背景全透明，让媒体直接透出；
  // 元素级底色同场景背景一样透明化，磨砂由全局 --bg-frost 提供
  const translucentSolid = themeCode.videoWallpaper === true && !hasSceneBackground;
  const solidBg = translucentSolid
    ? tinycolor(bg)
        .setAlpha(themeCode.solidAlpha ?? 0.7)
        .toRgbString()
    : bg;
  const transparentElements = hasSceneBackground || translucentSolid;
  const mutedFg = tinycolor.mix(tinycolor(bg).setAlpha(1), tinycolor(fg).setAlpha(1), 70).toHexString();

  const colorStyles = `
    html {
      --theme-bg-color: ${solidBg};
      --theme-fg-color: ${fg};
      --theme-muted-fg-color: ${mutedFg};
      --theme-primary-color: ${primary};
      /* 场景/自定义/半透明背景下不能用 dark color-scheme：WebView2 会把 iframe 画布默认刷成深色（纯黑纸张盖住应用侧背景） */
      color-scheme: ${isDarkMode && !transparentElements ? "dark" : "light"};
    }
    html, body {
      color: ${fg};
    }
    html[has-background], body[has-background] {
      --background-set: var(--theme-bg-color);
    }
    html {
      background-color: ${hasSceneBackground ? "transparent" : "var(--theme-bg-color, transparent)"};
      background: ${hasSceneBackground ? "none" : "var(--background-set, var(--theme-bg-color, transparent))"};
    }
    /* 主题自带的背景纹理（如羊皮纸噪点）；场景/自定义/半透明背景由应用侧接管，书籍侧不再叠加 */
    ${texture && !transparentElements ? `html, body { background-image: ${texture}; }` : ""}
    div, p, h1, h2, h3, h4, h5, h6 {
      ${overrideColor ? `background-color: ${transparentElements ? "transparent" : solidBg} !important;` : ""}
      ${overrideColor && texture && !transparentElements ? `background-image: ${texture} !important;` : ""}
      ${overrideColor ? `color: ${fg} !important;` : ""}
    }
    pre, span { /* inline code blocks */
      ${overrideColor ? `background-color: ${transparentElements ? "transparent" : solidBg} !important;` : ""}
      ${overrideColor && texture && !transparentElements ? `background-image: ${texture} !important;` : ""}
    }
    a:any-link {
      ${overrideColor ? `color: ${primary};` : isDarkMode ? "color: lightblue;" : ""}
      text-decoration: none;
    }
    body.pbg {
      ${isDarkMode && !transparentElements ? `background-color: ${bg} !important;` : ""}
    }
    img {
      ${isDarkMode && invertImgColorInDark ? "filter: invert(100%);" : ""}
      ${!isDarkMode && overrideColor ? "mix-blend-mode: multiply;" : ""}
    }
    /* inline images */
    p img, span img, sup img {
      mix-blend-mode: ${isDarkMode ? "screen" : "multiply"};
    }
    /* override inline hardcoded text color */
    *[style*="color: rgb(0,0,0)"], *[style*="color: rgb(0, 0, 0)"],
    *[style*="color: #000"], *[style*="color: #000000"], *[style*="color: black"],
    *[style*="color:rgb(0,0,0)"], *[style*="color:rgb(0, 0, 0)"],
    *[style*="color:#000"], *[style*="color:#000000"], *[style*="color:black"] {
      color: ${fg} !important;
    }
    /* for the Gutenberg eBooks */
    #pg-header * {
      color: inherit !important;
    }
    .x-ebookmaker, .x-ebookmaker-cover, .x-ebookmaker-coverpage {
      background-color: unset !important;
    }
    /* for the Feedbooks eBooks */
    .chapterHeader, .chapterHeader * {
      border-color: unset;
      background-color: ${transparentElements ? "transparent" : solidBg} !important;
    }
  `;
  return colorStyles;
};

const getLayoutStyles = (
  overrideLayout: boolean,
  paragraphMargin: number,
  lineSpacing: number,
  wordSpacing: number,
  letterSpacing: number,
  textIndent: number,
  justify: boolean,
  hyphenate: boolean,
  zoomLevel: number,
  writingMode: string,
  vertical: boolean,
) => {
  const layoutStyle = `
  @namespace epub "http://www.idpf.org/2007/ops";
  html {
    --default-text-align: ${justify ? "justify" : "start"};
    hanging-punctuation: allow-end last;
    orphans: 2;
    widows: 2;
  }
  [align="left"] { text-align: left; }
  [align="right"] { text-align: right; }
  [align="center"] { text-align: center; }
  [align="justify"] { text-align: justify; }
  :is(hgroup, header) p {
      text-align: unset;
      hyphens: unset;
  }
  pre {
      white-space: pre-wrap !important;
      tab-size: 2;
  }
  html, body {
    ${writingMode === "auto" ? "" : `writing-mode: ${writingMode} !important;`}
    text-align: var(--default-text-align);
    max-height: unset;
  }
  body {
    overflow: unset;
    zoom: ${zoomLevel};
  }
  svg, img {
    height: auto;
    width: auto;
    background-color: transparent !important;
  }
  /* enlarge the clickable area of links */
  a {
    position: relative !important;
  }
  a::before {
    content: '';
    position: absolute;
    top: -10px;
    left: -10px;
    right: -10px;
    bottom: -10px;
  }
  p, blockquote, dd, div:not(:has(*:not(b, a, em, i, strong, u, span))) {
    line-height: ${lineSpacing} ${overrideLayout ? "!important" : ""};
    word-spacing: ${wordSpacing}px ${overrideLayout ? "!important" : ""};
    letter-spacing: ${letterSpacing}px ${overrideLayout ? "!important" : ""};
    text-indent: ${vertical ? textIndent * 1.2 : textIndent}em ${overrideLayout ? "!important" : ""};
    ${justify ? `text-align: justify ${overrideLayout ? "!important" : ""};` : ""}
    ${!justify && overrideLayout ? "text-align: unset !important;" : ""};
    -webkit-hyphens: ${hyphenate ? "auto" : "manual"};
    hyphens: ${hyphenate ? "auto" : "manual"};
    -webkit-hyphenate-limit-before: 3;
    -webkit-hyphenate-limit-after: 2;
    -webkit-hyphenate-limit-lines: 2;
    hanging-punctuation: allow-end last;
    widows: 2;
  }
  p:has(> img:only-child), p:has(> span:only-child > img:only-child),
  p:has(> img:not(.has-text-siblings)),
  p:has(> a:first-child + img:last-child) {
    text-indent: initial !important;
  }
  blockquote[align="center"], div[align="center"],
  p[align="center"], dd[align="center"],
  li p, ol p, ul p, td p, th p {
    text-indent: initial !important;
  }
  p {
    ${vertical ? `margin-left: ${paragraphMargin}em ${overrideLayout ? "!important" : ""};` : ""}
    ${vertical ? `margin-right: ${paragraphMargin}em ${overrideLayout ? "!important" : ""};` : ""}
    ${!vertical ? `margin-top: ${paragraphMargin}em ${overrideLayout ? "!important" : ""};` : ""}
    ${!vertical ? `margin-bottom: ${paragraphMargin}em ${overrideLayout ? "!important" : ""};` : ""}
  }
  div {
    ${vertical && overrideLayout ? `margin-left: ${paragraphMargin}em !important;` : ""}
    ${vertical && overrideLayout ? `margin-right: ${paragraphMargin}em !important;` : ""}
    ${!vertical && overrideLayout ? `margin-top: ${paragraphMargin}em !important;` : ""}
    ${!vertical && overrideLayout ? `margin-bottom: ${paragraphMargin}em !important;` : ""}
  }
  h1, h2, h3, h4, h5, h6 {
    text-align: initial;
  }
  /* 深层级标题字号下限：UA 默认 h5=0.83em、h6=0.67em，比正文还小；
     抬到与正文同号（1em），靠加粗与正文区分。不加 !important——书籍用
     类/ID 自定义的标题样式仍可覆盖；本表注入在 head 末尾，同特异度的
     元素级小字号规则（含 UA 默认）被本下限压平 */
  h5, h6 {
    font-size: 1em;
  }
  /* Books Converter 2.0.1 将 TeX 源码直接放在 math 下。保留它给复制和翻译使用，
     避免 Chromium 把源码紧跟在排版后的公式旁再显示一遍。 */
  math > annotation[encoding="application/x-tex" i] {
    display: none !important;
  }
  /* MathML 块级公式居中：必须显式恢复 UA 的 display: block math——
   * 旧版转换产物的 EPUB CSS 曾写 display:block（覆盖了 UA 的 block math
   * 布局，公式贴左），此处统一兜底（见 Books_Converter FIXLOG 病例 016 补记） */
  math[display="block"] {
    display: block math;
    text-align: center;
  }
  /* 超宽公式的横向滚动导轨：仅对 JS 实测超宽（data-sr-overflowx，由 paginator
     expand() 里的标记 pass 按布局实况打标）的公式启用——不要无条件施加，滚动容器
     虽经实测在 multicol 里安全（一页一章仅 +1 页），但应只为需要者付费。
     居中用盒子自身（fit-content + auto margin）而非 text-align:center——后者会让
     溢出内容的左端滚不到。
     导轨常驻渲染、常态隐形：滚动条空间由 padding-bottom 预留，hover 只改滑块颜色、
     不改变滚动条存在性——若用 scrollbar-width none→thin 切换，hover 会反复重排
     几千 px 宽的公式元素（实测可视区内有长公式即卡顿）。
     滑块颜色统一在 getScrollbarStyles 里按主题给真值——currentColor 的 30% 混合
     在羊皮纸类浅底上≈隐形（实测像素均值仅比背景深 10%）。 */
  math[display="block"][data-sr-overflowx],
  .sageread-rawmath[data-sr-overflowx] {
    width: fit-content;
    max-width: 100%;
    margin-left: auto;
    margin-right: auto;
    text-align: initial;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 8px;
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;
  }
  .sageread-rawmath[data-sr-overflowx] .katex-display {
    text-align: initial;
  }
  math[display="block"][data-sr-overflowx]::-webkit-scrollbar,
  .sageread-rawmath[data-sr-overflowx]::-webkit-scrollbar {
    height: 8px;
  }
  math[display="block"][data-sr-overflowx]::-webkit-scrollbar-thumb,
  .sageread-rawmath[data-sr-overflowx]::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 10px;
  }
  /* 超宽表格的滚动框（paginator markOverflowTables 实测包装）：宽度锁栏宽、
     高度阈值上限（inline maxHeight，分页=栏高/滚动=视口高），横纵双向导轨。
     表格导轨常驻可见（鼠标没有触控板的横向滚动手势，隐形导轨等于没有导轨）；
     滑块颜色统一在 getScrollbarStyles 里按主题给真值（浅底上 30% currentColor 实测≈隐形） */
  .sr-table-scroll {
    max-width: 100%;
    overflow: auto;
    padding-bottom: 8px;
    padding-right: 8px;
    scrollbar-width: thin;
  }
  .sr-table-scroll::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }
  /* 框内表格恢复自然宽度：单元格内容摊回一行（行高自然回落），
     超出部分由框的双向导轨接管；不再继承框外的 max-width 挤压与居中规则 */
  .sr-table-scroll > table {
    width: fit-content;
    max-width: none;
    margin-left: 0;
    margin-right: 0;
  }
  /* 表格按自然宽度水平居中（窄表不再贴左，宽表受 max-width 约束）；
   * 旧版转换产物的 width:100% 由本规则（后注入同特异度）覆盖。
   * 警告：不要给 table 加 column-span——Chromium 定高 multicol 里 spanner 会引发
   * 布局反馈循环（ResizeObserver loop），实测一章 1 张表就页数 28→449、白屏卡顿 */
  table {
    width: fit-content;
    max-width: 100%;
    margin-left: auto;
    margin-right: auto;
  }
  /* 表格框线跟随字体颜色（书籍默认 #ccc 在浅底上发白看不清；
     currentColor 跟随局部文字色，暗色主题下自动变浅字色。
     选择器必须给到 0-0-2——书的 table td/table th 也是 0-0-2，td,th 单元素(0-0-1)会输 */
  table td, table th {
    border-color: currentColor;
  }

  :lang(zh), :lang(ja), :lang(ko) {
    widows: 1;
    orphans: 1;
  }

  pre {
    white-space: pre-wrap !important;
  }

  .epubtype-footnote,
  aside[epub|type~="endnote"],
  aside[epub|type~="footnote"],
  aside[epub|type~="note"],
  aside[epub|type~="rearnote"] {
    display: none;
  }

  /* Now begins really dirty hacks to fix some badly designed epubs */
  img.pi {
    ${vertical ? "transform: rotate(90deg);" : ""}
    ${vertical ? "transform-origin: center;" : ""}
    ${vertical ? "height: 2em;" : ""}
    ${vertical ? `width: ${lineSpacing}em;` : ""}
    ${vertical ? "vertical-align: unset;" : ""}
  }

  .duokan-footnote-content,
  .duokan-footnote-item {
    display: none;
  }

  .calibre {
    color: unset;
  }

  /* inline images without dimension */
  sup img {
    height: 1em;
  }
  img.has-text-siblings {
    height: 1em;
    vertical-align: baseline;
  }
  .ie6 img {
    width: auto;
    height: auto;
  }
  .duokan-footnote img {
    width: 0.8em;
    height: 0.8em;
  }

  /* workaround for some badly designed epubs */
  div.left *, p.left * { text-align: left; }
  div.right *, p.right * { text-align: right; }
  div.center *, p.center * { text-align: center; }
  div.justify *, p.justify * { text-align: justify; }

  .nonindent, .noindent {
    text-indent: unset !important;
  }
`;
  return layoutStyle;
};

export const getFootnoteStyles = () => `
  .duokan-footnote-content,
  .duokan-footnote-item {
    display: block !important;
  }

  body {
    padding: 1em !important;
  }

  a:any-link {
    text-decoration: none;
    padding: unset;
    margin: unset;
  }

  ol {
    margin: 0;
    padding: 0;
  }

  p, li, blockquote, dd {
    margin: unset !important;
    text-indent: unset !important;
  }
`;

/** 书籍翻译显示模式三态（批次 2）：bookViewMode 为准；旧数据仅有 translationEnabled 布尔时
 *  派生（true→bilingual / false→original），UI 写入时两字段同步，无迁移代码 */
export function resolveBookViewMode(viewSettings: ViewSettings): BookViewModeType {
  return viewSettings.bookViewMode ?? (viewSettings.translationEnabled ? "bilingual" : "original");
}

/** 批次 4d 标注镜像的 ::highlight 规则（15 个注册名，见 constants.bookMirrorHighlightName）：
 *  与标注本体同色但透明度更弱（镜像是映射侧不是本体——本体 overlayer highlight 为 0.3 透明度，
 *  镜像取 0.15/0.2；underline/squiggly 线色 55%，论文侧 paper-anno-*-tgt 同款口径）。
 *  iframe 内样式须带真值色（主题变量不过 iframe 边界），故由这里随总样式表注入。 */
const getMirrorHighlightStyles = (isDarkMode: boolean) =>
  (Object.keys(HIGHLIGHT_COLOR_HEX) as HighlightColor[])
    .map((color) => {
      const hex = HIGHLIGHT_COLOR_HEX[color];
      const bg = tinycolor(hex)
        .setAlpha(isDarkMode ? 0.2 : 0.15)
        .toRgbString();
      const line = tinycolor(hex).setAlpha(0.55).toRgbString();
      const stroke = (style: HighlightStyle, extra: string) =>
        `::highlight(${bookMirrorHighlightName(style, color)}) { text-decoration-line: underline; text-decoration-thickness: 2px; text-decoration-color: ${line}; ${extra} }`;
      return `::highlight(${bookMirrorHighlightName("highlight", color)}) { background-color: ${bg}; }
  ${stroke("underline", "")}
  ${stroke("squiggly", "text-decoration-style: wavy;")}`;
    })
    .join("\n  ");

// 对照翻译块样式（二期批次 1+2）：视觉语言照论文侧 .paper-translation——左竖线 + 弱化色 +
// 0.92em 字号 + 1.75 行距的"引文式"形态，明暗主题各一套 oklch 色；!important 防原书
// 样式覆盖（译文是 div，原书 CSS 大多只打 p，天然逃逸大部分污染）。
// 显示模式编译进 CSS（经 StyleManager 注入 iframe 的总样式表）：original=只藏译文、
// translated=只藏原文（translation-source 类由 injectSectionTranslations 标注）、
// bilingual=双显——切换走 setSettings → renderer.setStyles 链即时生效，无需重载章节。
const getTranslationStyles = (
  mode: BookViewModeType,
  isDarkMode: boolean,
  primary: string,
  withMirrorHighlights = true,
) => `
  .translation-source {
    ${mode === "translated" ? "display: none !important;" : ""}
  }
  .translation-target {
  }
  .translation-target.hidden {
    display: none !important;
  }
  .translation-target-block {
    display: ${mode !== "original" ? "block" : "none"} !important;
    ${
      mode === "bilingual"
        ? `font-size: 0.92em !important;
    line-height: 1.75 !important;
    margin: 0.35em 0 1em !important;
    padding-left: 0.75em !important;
    border-left: 2px solid ${isDarkMode ? "oklch(0.35 0.02 260)" : "oklch(0.87 0.01 260)"} !important;
    color: ${isDarkMode ? "oklch(0.72 0.02 260)" : "oklch(0.45 0.02 260)"} !important;`
        : "margin: 0 0 0.75em !important;"
    }
  }
  .translation-target-toc {
    display: block !important;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* hover 联动覆盖层（批次 5：::highlight(book-align-hover) 退役——CSS Custom Highlight 不支持
     圆角/box-shadow，hover 层改为 iframe 内覆盖层 div，视觉对齐论文侧 .paper-sentence-hover-rect；
     常驻标注镜像层仍走 ::highlight，见下方 getMirrorHighlightStyles）。
     颜色 = 全局主题主色真值（iframe 内 var(--primary) 不可达——主题变量不过 iframe 边界，
     必须由调用方注入真值）；浓度口径与论文侧一致（明 14/28，暗 20/36） */
  .book-align-hover-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 999;
  }
  .book-align-hover-rect {
    position: absolute;
    border-radius: 4px;
    background-color: color-mix(in oklab, ${primary} ${isDarkMode ? 20 : 14}%, transparent);
    box-shadow: 0 1px ${isDarkMode ? 10 : 8}px color-mix(in oklab, ${primary} ${isDarkMode ? 36 : 28}%, transparent);
  }
  ${withMirrorHighlights ? getMirrorHighlightStyles(isDarkMode) : ""}
`;

export interface ThemeCode {
  bg: string;
  fg: string;
  primary: string;
  /** 全局主题主色（document root --primary 真值）：iframe 内样式需要全局主题色时用此
   * （reader palette 是阅读器主题体系，与全局主题不同源） */
  globalPrimary: string;
  palette: Palette;
  isDarkMode: boolean;
  texture?: string;
  /** 阅读区背景图（场景/自定义图片）：CSS 背景图值 + 遮罩浓度，纯色时为 undefined */
  backgroundImage?: { image: string; scrim: number };
  /** 全局主题带动态壁纸（怜烟 --bg-video）：纯色默认背景半透明化透出壁纸 */
  videoWallpaper?: boolean;
  /** 动态媒体正文额外色层透明度：固定为 0；磨砂由全局 --bg-frost 提供 */
  solidAlpha?: number;
}

export const getThemeCode = () => {
  let themeMode = "auto";
  let themeColor = "default";
  let systemIsDarkMode = false;
  let customThemes: CustomTheme[] = [];
  if (typeof window !== "undefined") {
    themeColor = localStorage.getItem("themeColor") || "default";
    themeMode = localStorage.getItem("themeMode") || "auto";
    customThemes = JSON.parse(localStorage.getItem("customThemes") || "[]");
    systemIsDarkMode = window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  const isDarkMode = themeMode === "dark" || (themeMode === "auto" && systemIsDarkMode);
  let currentTheme = themes.find((theme) => theme.name === themeColor);
  if (!currentTheme) {
    const customTheme = customThemes.find((theme) => theme.name === themeColor);
    if (customTheme) {
      currentTheme = {
        name: customTheme.name,
        label: customTheme.label,
        colors: {
          light: generateLightPalette(customTheme.colors.light),
          dark: generateDarkPalette(customTheme.colors.dark),
        },
      };
    }
  }
  if (!currentTheme) currentTheme = themes[0];
  const defaultPalette = isDarkMode ? currentTheme!.colors.dark : currentTheme!.colors.light;

  // 仅阅读配色为 default 时让纯色跟随全局底色；显式阅读配色与场景/自定义图片保留各自调色板
  let fg = defaultPalette["base-content"];
  let backgroundImage: ThemeCode["backgroundImage"];

  let readerBg: ReaderBackground | null = null;
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem("readerBackground") : null;
    readerBg = raw ? JSON.parse(raw) : null;
  } catch {
    readerBg = null;
  }

  if (readerBg) {
    const scene = readerBg.kind === "scene" ? getReaderScene(readerBg.sceneId) : undefined;

    // 手动值按模式取用：darkXxx 缺省时回落到浅色手动值（对所有 kind 生效）
    const manualFg = isDarkMode ? (readerBg.darkFg ?? readerBg.fg) : readerBg.fg;
    const manualScrim = isDarkMode ? (readerBg.darkScrim ?? readerBg.scrim) : readerBg.scrim;

    if (manualFg) {
      fg = manualFg;
    } else if (scene) {
      // 场景推荐文字色：按明暗模式各有一套（深色场景 dark 给浅字等）
      fg = isDarkMode ? scene.dark.fg : scene.light.fg;
    }

    if (scene) {
      backgroundImage = {
        image: `url("${scene.uri}")`,
        scrim: manualScrim ?? (isDarkMode ? scene.dark.scrim : scene.light.scrim),
      };
    } else if (readerBg.kind === "custom" && readerBg.fileUrl) {
      backgroundImage = { image: `url("${readerBg.fileUrl}")`, scrim: manualScrim ?? 0.55 };
    }
  }

  // 动态媒体背景只保留毛玻璃：正文不叠加额外色层，视频/图片直接透出。
  const docRootStyles = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const videoWallpaper = docRootStyles?.getPropertyValue("--bg-video").includes("url(") ?? false;
  const solidAlphaVar = Number.parseFloat(docRootStyles?.getPropertyValue("--reader-solid-alpha") ?? "");
  const solidAlpha = videoWallpaper ? 0 : Number.isFinite(solidAlphaVar) ? solidAlphaVar : isDarkMode ? 0.82 : 0.7;
  const globalBackground = docRootStyles?.getPropertyValue("--background").trim();
  const followsGlobalSolid =
    readerBg?.kind === "solid" &&
    themeColor === "default" &&
    typeof window !== "undefined" &&
    !!localStorage.getItem("globalTheme") &&
    !!globalBackground &&
    tinycolor(globalBackground).isValid();
  // 去掉主题变量原有的 alpha（尤其怜烟），再由阅读设置决定自己的遮罩浓度。
  const bg = followsGlobalSolid ? tinycolor(globalBackground).toHexString() : defaultPalette["base-100"];

  return {
    bg,
    fg,
    primary: defaultPalette.primary,
    // 全局主题主色（hover 联动等需与全局主题对齐的场景）：读 document root --primary 真值，
    // 取不到回落 reader palette 主色
    globalPrimary: docRootStyles?.getPropertyValue("--primary").trim() || defaultPalette.primary,
    palette: defaultPalette,
    isDarkMode,
    texture: currentTheme!.texture,
    backgroundImage,
    videoWallpaper,
    solidAlpha,
  } as ThemeCode;
};

/**
 * 构造应用侧阅读背景的两层 background-image 值（上层 bg 色遮罩 + 下层场景图）
 * 用于 foliate-view 外层容器（React 侧），纯色模式返回 null
 */
export const getReaderBackgroundLayers = (themeCode: ThemeCode): string | null => {
  const { bg, backgroundImage } = themeCode;
  if (!backgroundImage) return null;
  const scrimColor = tinycolor(bg).setAlpha(backgroundImage.scrim).toRgbString();
  return `linear-gradient(${scrimColor}, ${scrimColor}), ${backgroundImage.image}`;
};

const getScrollbarStyles = (themeCode: ThemeCode) => {
  const scrollbarStyles = `
    /* 自定义滚动条样式 - 应用到iframe内容 */
    ::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }
    
    ::-webkit-scrollbar-thumb {
      background: #afb0b3;
      border-radius: 10px;
    }
    
    ::-webkit-scrollbar-thumb:hover {
      background: #9ca0a5;
    }
    
    ::-webkit-scrollbar-track {
      background: transparent;
    }
    
    /* 针对滚动模式优化 */
    html[data-flow="scrolled"] ::-webkit-scrollbar {
      width: 8px;
    }
    
    html[data-flow="scrolled"] ::-webkit-scrollbar-thumb {
      background: ${themeCode.isDarkMode ? "#555" : "#afb0b3"};
      border-radius: 4px;
    }
    
    html[data-flow="scrolled"] ::-webkit-scrollbar-thumb:hover {
      background: ${themeCode.isDarkMode ? "#666" : "#9ca0a5"};
    }

    /* 公式/表格导轨的滑块颜色：按主题给真值（勿用 currentColor 百分比混合——
       浅底上≈隐形，实测像素仅比背景深 10%，用户不可见） */
    math[display="block"][data-sr-overflowx]:hover,
    .sageread-rawmath[data-sr-overflowx]:hover {
      scrollbar-color: ${themeCode.isDarkMode ? "#888" : "#9ca0a5"} transparent;
    }
    math[display="block"][data-sr-overflowx]:hover::-webkit-scrollbar-thumb,
    .sageread-rawmath[data-sr-overflowx]:hover::-webkit-scrollbar-thumb {
      background: ${themeCode.isDarkMode ? "#888" : "#9ca0a5"};
    }
    .sr-table-scroll {
      scrollbar-color: ${themeCode.isDarkMode ? "#666" : "#afb0b3"} transparent;
    }
    .sr-table-scroll:hover {
      scrollbar-color: ${themeCode.isDarkMode ? "#888" : "#9ca0a5"} transparent;
    }
    .sr-table-scroll::-webkit-scrollbar-thumb {
      background: ${themeCode.isDarkMode ? "#666" : "#afb0b3"};
      border-radius: 10px;
    }
    .sr-table-scroll:hover::-webkit-scrollbar-thumb {
      background: ${themeCode.isDarkMode ? "#888" : "#9ca0a5"};
    }
  `;
  return scrollbarStyles;
};

export const getStyles = (viewSettings: ViewSettings, themeCode?: ThemeCode) => {
  if (!themeCode) {
    themeCode = getThemeCode();
  }
  const layoutStyles = getLayoutStyles(
    viewSettings.overrideLayout!,
    viewSettings.paragraphMargin!,
    viewSettings.lineHeight!,
    viewSettings.wordSpacing!,
    viewSettings.letterSpacing!,
    viewSettings.textIndent!,
    viewSettings.fullJustification!,
    viewSettings.hyphenation!,
    viewSettings.zoomLevel! / 100.0,
    viewSettings.writingMode!,
    viewSettings.vertical!,
  );
  const fontStyles = getFontStyles(
    viewSettings.serifFont!,
    viewSettings.sansSerifFont!,
    viewSettings.monospaceFont!,
    viewSettings.defaultFont!,
    viewSettings.defaultCJKFont!,
    viewSettings.defaultFontSize!,
    viewSettings.minimumFontSize!,
    viewSettings.fontWeight!,
    viewSettings.overrideFont!,
  );
  const colorStyles = getColorStyles(viewSettings.overrideColor!, viewSettings.invertImgColorInDark!, themeCode);
  const translationStyles = getTranslationStyles(
    resolveBookViewMode(viewSettings),
    themeCode.isDarkMode,
    themeCode.globalPrimary,
  );
  const scrollbarStyles = getScrollbarStyles(themeCode);
  const userStylesheet = viewSettings.userStylesheet!;
  return `${layoutStyles}\n${fontStyles}\n${colorStyles}\n${translationStyles}\n${scrollbarStyles}\n${userStylesheet}`;
};

export const applyTranslationStyle = (viewSettings: ViewSettings) => {
  const styleId = "translation-style";

  const existingStyle = document.getElementById(styleId);
  if (existingStyle) {
    existingStyle.remove();
  }

  const styleElement = document.createElement("style");
  styleElement.id = styleId;
  const theme = getThemeCode();
  styleElement.textContent = getTranslationStyles(
    resolveBookViewMode(viewSettings),
    theme.isDarkMode,
    theme.globalPrimary,
    // 镜像高亮注册在阅读内容 iframe 的 window 上（use-annotation-mirror），主文档里的 ::highlight 规则毫无用处，
    // 却会让主文档每次样式重算对每个元素多解析 15 次
    false,
  );

  document.head.appendChild(styleElement);
};

export const transformStylesheet = (vw: number, vh: number, css: string) => {
  const isMobile = ["ios", "android"].includes(getOSPlatform());
  const fontScale = isMobile ? 1.25 : 1;
  const ruleRegex = /([^{]+)({[^}]+})/g;
  css = css.replace(ruleRegex, (match, selector, block) => {
    const hasTextAlignCenter = /text-align\s*:\s*center\s*[;$]/.test(block);
    const hasTextIndentZero = /text-indent\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?\s*[;$]/.test(block);

    if (hasTextAlignCenter) {
      block = block.replace(/(text-align\s*:\s*center)(\s*;|\s*$)/g, "$1 !important$2");
      if (hasTextIndentZero) {
        block = block.replace(/(text-indent\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?)(\s*;|\s*$)/g, "$1 !important$2");
      }
      return selector + block;
    }
    return match;
  });
  // replace absolute font sizes with rem units
  // replace vw and vh as they cause problems with layout
  // replace hardcoded colors
  css = css
    .replace(/font-size\s*:\s*xx-small/gi, "font-size: 0.6rem")
    .replace(/font-size\s*:\s*x-small/gi, "font-size: 0.75rem")
    .replace(/font-size\s*:\s*small/gi, "font-size: 0.875rem")
    .replace(/font-size\s*:\s*medium/gi, "font-size: 1rem")
    .replace(/font-size\s*:\s*large/gi, "font-size: 1.2rem")
    .replace(/font-size\s*:\s*x-large/gi, "font-size: 1.5rem")
    .replace(/font-size\s*:\s*xx-large/gi, "font-size: 2rem")
    .replace(/font-size\s*:\s*xxx-large/gi, "font-size: 3rem")
    .replace(/font-size\s*:\s*(\d+(?:\.\d+)?)px/gi, (_, px) => {
      const rem = Number.parseFloat(px) / fontScale / 16;
      return `font-size: ${rem}rem`;
    })
    .replace(/font-size\s*:\s*(\d+(?:\.\d+)?)pt/gi, (_, pt) => {
      const rem = Number.parseFloat(pt) / fontScale / 12;
      return `font-size: ${rem}rem`;
    })
    .replace(/(\d*\.?\d+)vw/gi, (_, d) => `${(Number.parseFloat(d) * vw) / 100}px`)
    .replace(/(\d*\.?\d+)vh/gi, (_, d) => `${(Number.parseFloat(d) * vh) / 100}px`)
    .replace(/[\s;]color\s*:\s*black/gi, "color: var(--theme-fg-color)")
    .replace(/[\s;]color\s*:\s*#000000/gi, "color: var(--theme-fg-color)")
    .replace(/[\s;]color\s*:\s*#000/gi, "color: var(--theme-fg-color)")
    .replace(/[\s;]color\s*:\s*rgb\(0,\s*0,\s*0\)/gi, "color: var(--theme-fg-color)")
    .replace(/([\s;]color\s*:\s*)(#[0-9a-f]{3}(?:[0-9a-f]{3})?\b|rgba?\([^)]*\)|[a-z]+)/gi, (match, prefix, value) => {
      const color = tinycolor(value);
      return color.isValid() && color.getAlpha() === 1 && color.getBrightness() <= 128 && color.toHsl().s <= 0.15
        ? `${prefix}var(--theme-muted-fg-color)`
        : match;
    });
  return css;
};

export const applyImageStyle = (document: Document) => {
  document.querySelectorAll("img").forEach((img) => {
    const parent = img.parentNode;
    if (!parent || parent.nodeType !== Node.ELEMENT_NODE) return;
    const hasTextSiblings = Array.from(parent.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (hasTextSiblings) {
      img.classList.add("has-text-siblings");
    }
  });
};

export const applyFixedlayoutStyles = (document: Document, viewSettings: ViewSettings, themeCode?: ThemeCode) => {
  if (!themeCode) {
    themeCode = getThemeCode();
  }
  const { bg, fg, primary, isDarkMode } = themeCode;
  const overrideColor = viewSettings.overrideColor!;
  const invertImgColorInDark = viewSettings.invertImgColorInDark!;

  // 视频壁纸主题（怜烟）下纯色背景半透明化（同 getColorStyles 的 translucentSolid）
  const translucentSolid = themeCode.videoWallpaper === true;
  const solidBg = translucentSolid
    ? tinycolor(bg)
        .setAlpha(themeCode.solidAlpha ?? 0.7)
        .toRgbString()
    : bg;
  const mutedFg = tinycolor.mix(tinycolor(bg).setAlpha(1), tinycolor(fg).setAlpha(1), 70).toHexString();

  const existingStyleId = "fixed-layout-styles";
  let style = document.getElementById(existingStyleId) as HTMLStyleElement;
  if (style) {
    style.remove();
  }
  style = document.createElement("style");
  style.id = existingStyleId;
  style.textContent = `
    html {
      --theme-bg-color: ${solidBg};
      --theme-fg-color: ${fg};
      --theme-muted-fg-color: ${mutedFg};
      --theme-primary-color: ${primary};
      color-scheme: ${isDarkMode && !translucentSolid ? "dark" : "light"};
    }
    body {
      position: relative;
      background-color: var(--theme-bg-color);
    }
    img, canvas {
      ${isDarkMode && invertImgColorInDark ? "filter: invert(100%);" : ""}
      ${!isDarkMode && overrideColor ? "mix-blend-mode: multiply;" : ""}
    }
    img.singlePage {
      position: relative;
    }
  `;
  document.head.appendChild(style);
};
