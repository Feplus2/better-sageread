import { readLocalImageBytes } from "@/ai/tools/image-shared";
import {
  WEB_IMAGE_REF,
  citedImages,
  formatAnswerImages,
  relativeLibraryImage,
  validLibraryImage,
} from "@/ai/utils/answer-images";
import { sniffImageMediaTypeFromBytes } from "@/ai/utils/local-image";
import { invoke } from "@tauri-apps/api/core";
import { appDataDir } from "@tauri-apps/api/path";
import type { UIMessage } from "ai";

// 流式渲染、工具详情和 readImage 可能同时请求同一张图，只合并正在进行的读取。
const pending = new Map<string, Promise<ArrayBuffer>>();
const requested = new Set<string>();

export function readWebImage(ref: string): Promise<ArrayBuffer> {
  const id = WEB_IMAGE_REF.exec(ref)?.[1];
  if (!id) throw new Error("无效的搜图引用");
  const existing = pending.get(id);
  if (existing) return existing;
  const request = invoke<ArrayBuffer>("read_web_image", { id })
    .then((bytes) => {
      if (requested.size >= 256) requested.clear();
      requested.add(ref);
      return bytes;
    })
    .finally(() => pending.delete(id));
  pending.set(id, request);
  return request;
}

/** 切走会话时正文可能没有挂载，仍为已采用的图片触发一次本地缓存。 */
export function cacheCitedWebImages(parts: readonly unknown[]) {
  for (const [ref, image] of citedImages(parts)) {
    if ("url" in image && !requested.has(ref)) void readWebImage(ref).catch(() => {});
  }
}

async function readLibraryImage(relative: string) {
  if (!validLibraryImage(relative)) throw new Error("无效的文献图片引用");
  const base = (await appDataDir()).replace(/[\\/]+$/, "");
  const path = `${base}/${relative}`;
  const dir = relative
    .split("/")
    .slice(0, relative.startsWith("books/") ? 2 : 3)
    .join("/");
  const root = `${base}/${dir}`;
  // 原文目录本身也可能是符号链接。规范化后的文件必须同时属于 AppData 和这本文献。
  const check = (root: string) =>
    invoke<{ verdict: "in" | "out"; resolved: string; exists: boolean; isDir: boolean }>("agent_resolve_path", {
      root,
      path,
    });
  const [verdict, app] = await Promise.all([check(root), check(base)]);
  if (
    !verdict.exists ||
    verdict.isDir ||
    verdict.verdict !== "in" ||
    app.verdict !== "in" ||
    app.resolved !== verdict.resolved
  )
    throw new Error("找不到原文目录内的图片");
  return readLocalImageBytes(path, {
    roots: { root: base, additionalRoots: [] },
    grant: { path, expectedResolved: verdict.resolved, allowOutside: false },
  });
}

export async function loadAnswerImage(ref: string, path?: string) {
  if (ref.startsWith("#sr-read-")) {
    path = path && relativeLibraryImage(await appDataDir(), path);
    if (!path) throw new Error("历史图片不在本机文献库内");
  }
  const bytes = path ? await readLibraryImage(path) : await readWebImage(ref);
  const type =
    sniffImageMediaTypeFromBytes(new Uint8Array(bytes)) ??
    (path?.match(/\.svg$/i)
      ? "image/svg+xml"
      : path?.match(/\.avif$/i)
        ? "image/avif"
        : path?.match(/\.bmp$/i)
          ? "image/bmp"
          : null);
  if (!type) throw new Error("图片格式不可识别");
  return new Blob([bytes], { type });
}

function blobUrlForExport(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** 仅用于主动导出的临时副本，不改线程、模型输入或工具历史。缺图、SVG、超预算时保留图注与出处。 */
export async function messagesWithExportImages(messages: UIMessage[]): Promise<UIMessage[]> {
  const output: UIMessage[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const message of messages) {
    const parts = message.parts ?? [];
    if (message.role !== "assistant" || !parts.some((p) => p.type === "text" && p.text.includes("!["))) {
      output.push(message);
      continue;
    }
    const data = new Map<string, string>();
    for (const [ref, image] of citedImages(parts)) {
      if (!remaining) break;
      try {
        const blob = await loadAnswerImage(ref, "path" in image ? image.path : undefined);
        if (blob.type === "image/svg+xml" || blob.size > remaining) continue;
        data.set(ref, await blobUrlForExport(blob));
        remaining -= blob.size;
      } catch {
        // 原文移动、来源失效都不应阻断整份文档导出。
      }
    }
    output.push({
      ...message,
      parts: parts.map((p) => (p.type === "text" ? { ...p, text: formatAnswerImages(p.text, parts, data) } : p)),
    });
  }
  return output;
}
