import {
  type AnswerImage,
  answerImageMap,
  normalizeLocalAnswerImages,
  resolveAnswerImage,
  safeWebLink,
  validLibraryImage,
} from "@/ai/utils/answer-images";
import { ImagePreviewOverlay } from "@/components/media/image-interactions";
import { loadAnswerImage } from "@/services/answer-image-service";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, ImageOff, Loader2, ZoomIn } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";

export function createAnswerImageRenderer(parts: readonly unknown[]) {
  const images = answerImageMap(parts);
  const render = (src: string, alt?: string) => {
    const image = resolveAnswerImage(images, src);
    if (image) return <AnswerFigure key={src} image={image} alt={alt} />;
    // 兼容早期 RAG 的书库相对路径。与新引用一样，读字节前还要做真实路径检查。
    if (src.startsWith("books/")) {
      let path = src;
      try {
        path = decodeURIComponent(src);
      } catch {
        /* 原文件名可能含孤立的百分号 */
      }
      if (validLibraryImage(path)) return <AnswerFigure key={path} image={{ imageRef: path, path }} alt={alt} />;
    }
    // 不因为模型或网页写了一行任意 Markdown 就自动向第三方发请求。
    if (safeWebLink(src)) {
      return (
        <button
          type="button"
          className="text-primary hover:underline"
          title={src}
          onClick={() => void openUrl(src).catch(() => {})}
        >
          {alt || "打开外部图片"} ↗ {new URL(src).hostname}
        </button>
      );
    }
    return <span className="text-muted-foreground text-xs">{alt || "插图"}（图片引用不可用）</span>;
  };
  return Object.assign(render, { normalizeLocal: (text: string) => normalizeLocalAnswerImages(text, images) });
}

/** 可嵌在 Markdown 段落内。预览挂到 body，避免被侧栏滚动区裁切。 */
export const AnswerFigure = memo(function AnswerFigure({ image, alt }: { image: AnswerImage; alt?: string }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const path = "path" in image ? image.path : undefined;
  const source = "url" in image && safeWebLink(image.url) ? image.url : null;
  const caption = alt?.trim() || ("alt" in image && image.alt) || image.title || "插图";
  useEffect(() => {
    let disposed = false;
    let objectUrl = "";
    setOpen(false);
    setSrc("");
    setFailed(false);
    loadAnswerImage(image.imageRef, path)
      .then((blob) => {
        if (disposed) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image.imageRef, path]);

  return (
    <span
      className="not-prose my-3 block max-w-full overflow-hidden rounded-lg border bg-muted/20"
      data-region="answer-figure"
    >
      {failed ? (
        <span className="flex items-center justify-center gap-2 p-4 text-muted-foreground text-xs">
          <ImageOff className="size-4" />
          {source ? "图片暂不可用，可查看来源页" : "原图不可用，请检查文献是否仍在本机"}
        </span>
      ) : !src ? (
        <span className="flex h-20 items-center justify-center text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" />
          <span className="sr-only">正在加载图片</span>
        </span>
      ) : (
        <button
          type="button"
          aria-label={`放大查看：${caption}`}
          className="group/figure relative block w-full cursor-zoom-in bg-white"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }}
        >
          <img
            className="mx-auto my-0 block max-h-[min(55vh,30rem)] max-w-full object-contain"
            alt={caption}
            src={src}
            onError={() => setFailed(true)}
          />
          <ZoomIn className="absolute right-2 bottom-2 size-6 rounded bg-black/55 p-1 text-white opacity-0 transition-opacity group-hover/figure:opacity-100" />
        </button>
      )}
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2 text-muted-foreground text-xs leading-relaxed">
        <span className="break-words">{caption}</span>
        {source ? (
          <button
            type="button"
            title={image.title || source}
            className="inline-flex max-w-full cursor-pointer items-center gap-1 text-primary hover:underline"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void openUrl(source).catch(() => {});
            }}
          >
            <span className="truncate">{new URL(source).hostname}</span>
            <ExternalLink className="size-3 shrink-0" />
          </button>
        ) : (
          <span className="truncate" title={image.title}>
            {image.title || "文献原图"}
          </span>
        )}
      </span>
      {open &&
        src &&
        createPortal(
          <ImagePreviewOverlay image={{ src, alt: caption }} onClose={() => setOpen(false)} />,
          document.body,
        )}
    </span>
  );
});
