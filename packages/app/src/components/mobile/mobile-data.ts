import { convertBookWithStatusUrls, getBooksWithStatus } from "@/services/book-service";
import { syncGetCloudBooks } from "@/services/sync-service";
import { useLibraryStore } from "@/store/library-store";
import type { BookWithStatusAndUrls } from "@/types/simple-book";
import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useState } from "react";

export type MobilePaperMetaSummary = {
  title_zh?: string;
  venue?: string;
  hasTranslation?: boolean;
};

export type MobileLibraryItem = BookWithStatusAndUrls & {
  kind: "book" | "paper";
  isLocal: boolean;
  cloudSize?: number;
  paperMeta?: MobilePaperMetaSummary | null;
};

function absolutePath(path: string, base: string): string {
  return /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) ? path : `${base}/${path}`;
}

export async function getMobileLibraryItems(): Promise<MobileLibraryItem[]> {
  const [books, cloudBooks, base] = await Promise.all([
    getBooksWithStatus(),
    syncGetCloudBooks().catch(() => []),
    appDataDir(),
  ]);
  const cloudById = new Map(cloudBooks.map((entry) => [entry.book_id, entry]));
  return Promise.all(
    books
      .filter((book) => book.format === "EPUB" || book.format === "MARKDOWN")
      .map(async (book) => {
        const isPaper = book.format === "MARKDOWN";
        const [withUrls, pathExists, metaRaw, hasTranslation] = await Promise.all([
          convertBookWithStatusUrls(book),
          invoke<boolean>("path_exists", { path: absolutePath(book.filePath, base) }).catch(() => false),
          isPaper
            ? join(base, "books", book.id, "metadata.json")
                .then((p) => readTextFile(p))
                .catch(() => null)
            : Promise.resolve(null),
          isPaper
            ? join(base, "books", book.id, "translation-zh.json")
                .then((p) => invoke<boolean>("path_exists", { path: p }))
                .catch(() => false)
            : Promise.resolve(false),
        ]);
        const cloud = cloudById.get(book.id);
        let paperMeta: MobilePaperMetaSummary | null = null;
        if (isPaper) {
          let parsed: Record<string, any> | null = null;
          if (metaRaw) {
            try {
              parsed = JSON.parse(metaRaw);
            } catch {}
          }
          paperMeta = {
            title_zh: typeof parsed?.title_zh === "string" ? parsed.title_zh : undefined,
            venue: typeof parsed?.["container-title"] === "string" ? parsed["container-title"] : undefined,
            hasTranslation: Boolean(hasTranslation || book.status?.metadata?.translation),
          };
        }
        return {
          ...withUrls,
          kind: isPaper ? ("paper" as const) : ("book" as const),
          isLocal: pathExists || Boolean(cloud?.local_exists),
          cloudSize: cloud?.size,
          paperMeta,
        };
      }),
  );
}

export function useMobileLibraryData() {
  const books = useLibraryStore((state) => state.booksWithStatus);
  const [items, setItems] = useState<MobileLibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      setItems(await getMobileLibraryItems());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (books) void refresh();
  }, [books, refresh]);

  return { items, loading, error, refresh };
}

export function formatMobileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "大小未知";
  if (bytes === 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
