import { uploadBook } from "@/services/book-service";
import { syncGetConfig, syncUploadBook } from "@/services/sync-service";
import { useLayoutStore } from "@/store/layout-store";
import { useLibraryStore } from "@/store/library-store";
import { isMobilePlatform } from "@/utils/mobile";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";

type OpenEpubEvent = {
  path: string;
};

function sharedFileName(path: string): string {
  const name = path.split(/[\\/]/).pop() || "shared.epub";
  return name.replace(/^[0-9a-f-]{20,}-/i, "");
}

async function importSharedEpub(path: string): Promise<void> {
  try {
    const bytes = await readFile(path);
    const name = sharedFileName(path);
    const file = new File([bytes.buffer as ArrayBuffer], name, { type: "application/epub+zip" });
    const book = await uploadBook(file);
    await useLibraryStore.getState().refreshBooks();
    useLayoutStore.getState().openBook(book.id, book.title);
    toast.success(`已导入《${book.title}》`, { description: "将随既有同步通道回传电脑" });

    void syncGetConfig()
      .then((config) => {
        if (config?.l2_enabled) return syncUploadBook(book.id);
        return undefined;
      })
      .catch((error) => console.warn("Share-In 书籍上传失败:", error));
  } catch (error) {
    const message = String(error);
    const duplicateId = message.match(/ID:\s*([0-9a-f]+)/i)?.[1];
    if (duplicateId) {
      await useLibraryStore.getState().refreshBooks();
      const existing = useLibraryStore.getState().booksWithStatus.find((book) => book.id === duplicateId);
      useLayoutStore.getState().openBook(duplicateId, existing?.title || sharedFileName(path));
      toast.info("这本书已在书库中，已直接打开");
    } else {
      console.warn("Share-In EPUB 导入失败:", error);
      toast.error("EPUB 导入失败", { description: "请重新从来源应用选择 Better SageRead 打开" });
    }
  } finally {
    await invoke("mobile_finish_open_epub_intent", { path }).catch((error) => {
      console.warn("Share-In 临时文件清理失败:", error);
    });
  }
}

export async function initMobileShareIn(): Promise<void> {
  if (!isMobilePlatform || typeof window === "undefined") return;

  let queue = Promise.resolve();
  await listen<OpenEpubEvent>("mobile://open-epub-intent", (event) => {
    queue = queue.then(() => importSharedEpub(event.payload.path));
  });

  const takePending = () => {
    void invoke<string[]>("mobile_take_pending_epub").catch((error) => {
      console.warn("读取 Share-In 待导入文件失败:", error);
    });
  };
  window.__mobileEpubIntentReady = takePending;
  takePending();
}

declare global {
  interface Window {
    __mobileEpubIntentReady?: () => void;
  }
}
