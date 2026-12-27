/**
 * webSearch 结构化结果查看器（E2）：标题/链接/摘要卡片列表，点击走 plugin-opener 开外链。
 * 复用聊天页右侧滑出容器，不加新依赖。
 */
import type { ImageSearchResult, WebPage } from "@/ai/tools/deepseek-web";
import { WEB_IMAGE_REF, safeWebLink } from "@/ai/utils/answer-images";
import { AnswerFigure } from "@/components/markdown/answer-image";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import { memo } from "react";

interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

interface WebSearchViewerProps {
  results: WebSearchResultItem[];
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const WebSearchViewerComponent = ({ results }: WebSearchViewerProps) => {
  if (!Array.isArray(results) || results.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <p className="text-neutral-500 text-sm dark:text-neutral-400">暂无搜索结果</p>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div className="flex-1 space-y-2 overflow-auto p-3">
        {results.map((item, index) => (
          <button
            key={`${item.url}-${index}`}
            type="button"
            onClick={() => {
              if (safeWebLink(item.url)) openUrl(item.url).catch(() => {});
            }}
            className="hover-glow block w-full rounded-lg border border-neutral-200 px-3 py-2.5 text-left transition-colors dark:border-neutral-700"
          >
            <div className="flex items-start gap-2">
              <span className="line-clamp-2 flex-1 font-medium text-neutral-800 text-sm dark:text-neutral-100">
                {item.title || item.url}
              </span>
              <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-neutral-400" />
            </div>
            <p className="mt-1 truncate text-neutral-500 text-xs dark:text-neutral-400">{hostOf(item.url)}</p>
            {item.snippet && (
              <p className="mt-1 line-clamp-3 text-neutral-600 text-xs dark:text-neutral-300">{item.snippet}</p>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

export const WebSearchViewer = memo(WebSearchViewerComponent);

export function WebToolViewer({
  output,
  imageSearch,
}: {
  output: { results?: unknown; __slimPreview?: boolean };
  imageSearch: boolean;
}) {
  if (imageSearch) {
    const items = Array.isArray(output.results) ? (output.results as ImageSearchResult[]) : [];
    return (
      <div className="h-full overflow-auto p-4">
        {!items.length && <p className="text-muted-foreground text-sm">没有可用的图片结果</p>}
        {items.map((item, index) => (
          <article key={item.imageRef ?? index} className="mb-5 space-y-2">
            {item.imageRef && WEB_IMAGE_REF.test(item.imageRef) && (
              <AnswerFigure image={{ ...item, imageRef: item.imageRef }} alt={item.alt || item.title} />
            )}
            {safeWebLink(item.url) && (
              <button
                type="button"
                className="block cursor-pointer text-left font-medium text-sm hover:underline"
                onClick={() => void openUrl(item.url).catch(() => {})}
              >
                {item.title || item.url}
              </button>
            )}
            {item.snippet && <p className="text-muted-foreground text-xs leading-relaxed">{item.snippet}</p>}
            {safeWebLink(item.originalUrl) && (
              <button
                type="button"
                className="cursor-pointer text-primary text-xs hover:underline"
                onClick={() => void openUrl(item.originalUrl!).catch(() => {})}
              >
                查看网站原图
              </button>
            )}
          </article>
        ))}
      </div>
    );
  }
  const page = output.results as (WebPage & { url: string; nextOffset?: number }) | undefined;
  if (!page?.content || !safeWebLink(page.url)) return null;
  return (
    <article className="h-full space-y-3 overflow-auto p-4">
      <button
        type="button"
        onClick={() => void openUrl(page.url).catch(() => {})}
        className="flex cursor-pointer items-center gap-2 text-left font-medium text-sm hover:underline"
      >
        {page.title || hostOf(page.url)}
        <ExternalLink className="size-3.5 shrink-0" />
      </button>
      <p className="break-all text-muted-foreground text-xs">{page.url}</p>
      {/* 外部正文按纯文本展示，避免执行嵌入内容或自动加载第三方资源。 */}
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{page.content}</p>
      {(output.__slimPreview || page.nextOffset) && (
        <p className="text-muted-foreground text-xs">仅展示部分正文，可点击标题查看原文。</p>
      )}
    </article>
  );
}
