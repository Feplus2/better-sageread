import { classifyFileLink } from "./local-file-link";

/** 只有工具实际返回的引用可以触发本地读图。消息保存相对路径，便于恢复和换机。 */
export interface LibraryImage {
  imageRef: string;
  path: string;
  title?: string;
  /** 仅从本条消息成功看图的工具信封重建，供匹配误抄的路径。 */
  sourcePath?: string;
}

export interface WebImage {
  imageRef: string;
  url: string;
  originalUrl?: string | null;
  title: string;
  alt: string;
}

export const WEB_IMAGE_REF = /^#sr-web-([a-f0-9]{16})$/;
const DOC_IMAGE_REF = /^#sr-doc-[a-f0-9]{12}$/;

export function validLibraryImage(path: string): boolean {
  if (!/^(books\/[^/]+\/|image-cache\/epub\/[^/]+\/).+\.(png|jpe?g|webp|gif|img|avif|bmp|svg)$/i.test(path))
    return false;
  return (
    !/[\\:\r\n\0]/.test(path) && path.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !/[. ]$/.test(s))
  );
}

export function relativeLibraryImage(root: string, absolute: string) {
  const prefix = `${root.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  const full = absolute.replace(/\\/g, "/");
  if (!full.startsWith(prefix)) return undefined;
  const path = full.slice(prefix.length);
  return validLibraryImage(path) ? path : undefined;
}

export function libraryImageRefs(root: string, docId: string, absolutePaths: string[], title?: string | null) {
  const images: (LibraryImage & { markdown: string })[] = [];
  for (const absolute of new Set(absolutePaths)) {
    const path = relativeLibraryImage(root, absolute);
    if (
      !path ||
      !(
        path.startsWith(`books/${docId}/`) ||
        path.startsWith(`image-cache/epub/${docId.replace(/[^A-Za-z0-9_-]/g, "_")}/`)
      )
    )
      continue;
    const imageRef = `#sr-doc-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    images.push({
      imageRef,
      markdown: `![文献原图](${imageRef})`,
      path,
      title: title?.slice(0, 180),
    });
    if (images.length >= 50) break;
  }
  return images;
}

export function safeWebLink(raw: unknown): raw is string {
  if (typeof raw !== "string" || !/^https?:\/\//i.test(raw) || raw.length > 8192 || /[\\\r\n\t\0]/.test(raw))
    return false;
  try {
    const url = new URL(raw);
    return !url.username && !url.password && !!url.hostname;
  } catch {
    return false;
  }
}

export type AnswerImage = LibraryImage | WebImage;

interface ImageReadArgs {
  path?: string;
  ref?: string;
  paths?: string[];
  refs?: string[];
}
interface ImageToolPart {
  type?: string;
  state?: string;
  input?: ImageReadArgs & { tool?: string; args?: ImageReadArgs };
  output?: Record<string, unknown>;
}

/** 只配对本条消息中看图工具成功返回的信封和图片。失败、其他工具、单独的模型入参均不算。 */
function addViewedImages(map: Map<string, AnswerImage>, part: ImageToolPart, index: number) {
  const { input, output } = part;
  const args = part.type === "tool-useTool" ? input?.args : input;
  if (!args || part.state !== "output-available" || output?.type !== "content" || !Array.isArray(output.value)) return;
  const requested = new Set(
    [args.path, args.ref, args.paths, args.refs]
      .flat()
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim()),
  );
  const images = Array.isArray(output.answerImages) ? output.answerImages : [];
  for (let i = 0; i + 1 < output.value.length; i++) {
    const header = output.value[i];
    const file = output.value[i + 1];
    if (header?.type !== "text" || typeof header.text !== "string") continue;
    const match = /^(?:第 \d+\/\d+ 张：)?<path>([^<>\r\n]+)<\/path><type>image<\/type><content>image\//.exec(
      header.text,
    );
    if (!match || !requested.has(match[1])) continue;
    // 目录牌转发和落库分别用两种占位文本代替图片字节。
    if (
      !(file?.type === "file" && /^image\//.test(file.mediaType)) &&
      !(file?.type === "text" && /^\[(?:图片 #\d+ 内容已交给模型|历史图片未随本轮重发)/.test(file.text))
    )
      continue;
    const sourcePath = match[1].replace(/\\/g, "/");
    if (!/^(?:[a-z]:)?\/.+\/(?:books|image-cache\/epub)\//i.test(sourcePath)) continue;
    const registered = images.find(
      (img) =>
        DOC_IMAGE_REF.test(img?.imageRef) &&
        header.text.includes(`](${img.imageRef})`) &&
        typeof img.path === "string" &&
        validLibraryImage(img.path) &&
        sourcePath.endsWith(`/${img.path}`),
    );
    // 旧对话没有相对坐标。临时编号只在本条回答内有效，读取前再校验本机 AppData 根和真实文件路径。
    const imageRef = registered?.imageRef ?? `#sr-read-${index}-${i}`;
    map.set(imageRef, { imageRef, path: registered?.path ?? sourcePath, sourcePath });
  }
}

export function answerImageMap(parts: readonly unknown[]) {
  const map = new Map<string, AnswerImage>();
  for (const [index, item] of parts.entries()) {
    const part = item as ImageToolPart | null;
    if (!part?.type?.startsWith("tool-") || !part.output) continue;
    const name = part.type === "tool-useTool" ? part.input?.tool : part.type.slice(5);
    if (name === "readImage" || name === "viewImages") addViewedImages(map, part, index);
    if (name === "imageSearch" && Array.isArray(part.output.results)) {
      for (const image of part.output.results) {
        if (WEB_IMAGE_REF.test(image?.imageRef) && safeWebLink(image.url)) map.set(image.imageRef, image);
      }
    }
    if ((name === "readDocument" || name === "getFigures") && Array.isArray(part.output.answerImages)) {
      const title = (part.output.doc as { title?: unknown } | undefined)?.title;
      for (const image of part.output.answerImages) {
        if (DOC_IMAGE_REF.test(image?.imageRef) && typeof image.path === "string" && validLibraryImage(image.path)) {
          map.set(
            image.imageRef,
            typeof title === "string" && title.trim() ? { ...image, title: title.slice(0, 180) } : image,
          );
        }
      }
    }
  }
  return map;
}

/**
 * 模型偶尔直接抄了搜图结果的 originalUrl。只认本条消息中可唯一匹配的完整原图网址。
 * 实际读取仍使用注册的 imageRef，绝不根据回答里的网址下载图片。
 */
export function resolveAnswerImage(images: ReadonlyMap<string, AnswerImage>, target: string) {
  const direct = images.get(target);
  if (direct || !safeWebLink(target)) return direct;
  let matched: WebImage | undefined;
  for (const image of images.values()) {
    if (!("url" in image) || image.originalUrl !== target) continue;
    if (matched) return undefined;
    matched = image;
  }
  return matched;
}

// 仅把完整路径与当次工具实际看过的图片逐字比对。不按文件名猜图，不把绝对路径交给 Markdown 渲染器或导出。
const LOCAL_FIGURE =
  /!\[((?:\\.|[^\]\\\n])*)\]\([ \t]*<?((?:[a-z]:[\\/]|file:|\/(?!\/)|\\\\)(?:[^()<>\r\n]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))*)(?:>[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*')?[ \t]*)?\)/gi;

export function normalizeLocalAnswerImages(text: string, images: ReadonlyMap<string, AnswerImage>): string {
  if (!text.includes("![")) return text;
  return text.replace(LOCAL_FIGURE, (_, alt: string, target: string) => {
    const raw = target
      .trim()
      .replace(/[ \t]+(?:"[^"]*"|'[^']*')$/, "")
      .replace(/\\/g, "/");
    const link = classifyFileLink(raw);
    const path = link.kind === "local" && link.absolute ? link.path.replace(/\\/g, "/") : undefined;
    const caption = /[a-z]:[\\/]|file:\/\/|^\/|\\\\/i.test(alt) ? "插图" : alt;
    if (path) {
      // 文件名本身可能含有 %20 等字样。优先匹配原值，再考虑链接解码后的值。
      for (const source of raw === path ? [raw] : [raw, path]) {
        for (const image of images.values()) {
          if ("path" in image && image.sourcePath === source) return `![${caption}](${image.imageRef})`;
        }
      }
    }
    return `![${caption}](#sr-unavailable)`;
  });
}

const INLINE_FIGURE =
  /!\[((?:\\.|[^\]\\\n])*)\]\(\s*(#sr-(?:web-[a-f0-9]{16}|doc-[a-f0-9]{12}|read-\d+-\d+|unavailable)|https?:\/\/[^\s)<>]{1,8192})(?:\s+"[^"\n]*")?\s*\)/g;

/** DeepSeek 有时把字段名也写进括号。仅修复独立成行的内部引用，来源校验仍由本条消息的解析器负责。 */
export function normalizeAnswerImageRefs(text: string): string {
  if (!text.includes("imageRef") || !text.includes("#sr-")) return text;
  return text.replace(
    /^( {0,3}!\[(?:\\.|[^\]\\\n])*\]\()[ \t]*imageRef(?:[ \t]*[:=：][ \t]*|[ \t]+)(#sr-(?:web-[a-f0-9]{16}|doc-[a-f0-9]{12}))[ \t]*\)[ \t]*$/gm,
    "$1$2)",
  );
}

/** 只预取、导出真正插入文字的图。未采用的候选图保留来源，点击查看时才下载。 */
export function citedImages(parts: readonly unknown[]) {
  const map = answerImageMap(parts);
  const used = new Map<string, AnswerImage>();
  if (map.size === 0) return used;
  for (const part of parts) {
    const p = part as { type?: string; text?: string } | null;
    if (p?.type !== "text" || !p.text) continue;
    for (const match of normalizeAnswerImageRefs(normalizeLocalAnswerImages(p.text, map)).matchAll(INLINE_FIGURE)) {
      const image = resolveAnswerImage(map, match[2]);
      if (image) used.set(image.imageRef, image);
    }
  }
  return used;
}

/** 剪贴板和纯文本回退只含图注与出处。仅在用户选择导出时提供 data URL。 */
export function formatAnswerImages(text: string, parts: readonly unknown[], data?: Map<string, string>): string {
  if (!text.includes("![")) return text;
  const images = answerImageMap(parts);
  return normalizeAnswerImageRefs(normalizeLocalAnswerImages(text, images)).replace(
    INLINE_FIGURE,
    (raw: string, alt: string, ref: string) => {
      const image = resolveAnswerImage(images, ref);
      if (!image && !ref.startsWith("#sr-")) return raw;
      const caption = alt.trim() || "插图";
      const src = image && data?.get(image.imageRef);
      const label = src ? `![${caption}](${src})\n\n${caption}` : caption;
      if (image && "url" in image && safeWebLink(image.url)) {
        const url = new URL(image.url).href.replace(/\(/g, "%28").replace(/\)/g, "%29");
        return `${label}（[图片来源](${url})）`;
      }
      const title = image?.title?.replace(/[\r\n]/g, " ").replace(/([\\[\]\x60*<>])/g, "\\$1");
      return label + (image ? `（${title || "文献原图"}）` : "（图片不可用）");
    },
  );
}
